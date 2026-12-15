export * as CustomSessionChildrenPlugin from "./session-children.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Session as SessionSchema } from "@opencode/schema/session"
import { DateTime, Effect, Schema } from "effect"
import { Job } from "../../job.js"
import { Session } from "../../session.js"
import { toolFailure } from "../../tool/runtime.js"

const MAX_DEPTH = 6

const Input = Schema.Struct({
  sessionID: Schema.optionalKey(SessionSchema.ID).annotate({
    description: "Parent session ID. Defaults to the current session.",
  }),
  running: Schema.optionalKey(Schema.Boolean).annotate({
    description: "When true, return only currently running descendant sessions.",
  }),
  recursive: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "When true (default), include nested descendant sessions (the whole subtree). Set false for direct children only.",
  }),
  limit: Schema.optionalKey(
    Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)), Schema.check(Schema.isLessThanOrEqualTo(100))),
  ).annotate({
    description: "Maximum number of sessions to return (default 50, max 100).",
  }),
})

const ChildInfo = Schema.Struct({
  sessionID: SessionSchema.ID,
  parentID: SessionSchema.ID,
  depth: Schema.Int,
  title: Schema.String,
  agent: Schema.optionalKey(Schema.String),
  running: Schema.Boolean,
  created: Schema.Number,
  updated: Schema.Number,
})

const Output = Schema.Struct({
  parentID: SessionSchema.ID,
  children: Schema.Array(ChildInfo),
})

type ChildRow = typeof ChildInfo.Type

export const Plugin = define({
  id: "custom.tool.session-children",
  effect: Effect.fn("CustomSessionChildrenPlugin")(function* (ctx) {
    const sessions = yield* Session.Service
    const jobs = yield* Job.Service

    yield* ctx.tool
      .transform((editor) => {
        editor.add({
          name: "children",
          description:
            "List child and descendant sessions (subagents) of a session with their sessionID, parentID, title, agent, and whether they are currently running. Omit sessionID to list descendants of the current session.",
          input: Input,
          output: Output,
          options: { namespace: "opencode.session", codemode: { idempotent: true } },
          execute: (input, context) =>
            Effect.gen(function* () {
              const rootID = input.sessionID ?? context.sessionID
              const recursive = input.recursive ?? true
              const limit = input.limit ?? 50
              const [active, background] = yield* Effect.all([sessions.active, jobs.runningBackground])
              const runningJobs = new Set<string>()
              for (const recovery of background) {
                runningJobs.add(recovery.kind === "subagent" ? recovery.childSessionID : recovery.sessionID)
              }

              const seen = new Set<string>([rootID])
              const collected: ChildRow[] = []

              const walk = (
                parentID: SessionSchema.ID,
                depth: number,
              ): Effect.Effect<void, Session.InvalidListCursorError> =>
                Effect.gen(function* () {
                  if (depth > MAX_DEPTH || collected.length >= limit) return
                  const { data } = yield* sessions.list({ parentID, limit: limit - collected.length })
                  for (const child of data) {
                    if (seen.has(child.id) || collected.length >= limit) continue
                    seen.add(child.id)
                    collected.push({
                      sessionID: child.id,
                      parentID,
                      depth,
                      title: child.title ?? "",
                      ...(child.agent ? { agent: child.agent } : {}),
                      running: active.has(child.id) || runningJobs.has(child.id),
                      created: DateTime.toEpochMillis(child.time.created),
                      updated: DateTime.toEpochMillis(child.time.updated),
                    })
                    if (recursive) yield* walk(child.id, depth + 1)
                  }
                })

              yield* walk(rootID, 1)

              const children = input.running ? collected.filter((child) => child.running) : collected
              const lines =
                children.length === 0
                  ? [`No ${input.running ? "running " : ""}child sessions for ${rootID}.`]
                  : children.map(
                      (child) =>
                        `${"  ".repeat(child.depth - 1)}- ${child.sessionID} [${child.running ? "running" : "idle"}]${child.agent ? ` (${child.agent})` : ""}${child.title ? ` ${child.title}` : ""}`,
                    )
              return {
                output: { parentID: rootID, children },
                content: lines.join("\n"),
              }
            }).pipe(Effect.mapError(toolFailure("Unable to list child sessions"))),
        })
      })
      .pipe(Effect.orDie)
  }),
})
