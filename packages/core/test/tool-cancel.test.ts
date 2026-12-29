import { describe, expect } from "bun:test"
import { DateTime, Effect, Layer, Option } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { Flag } from "@opencode/core/flag"
import { Job } from "@opencode/core/job"
import { CodeModeAgents } from "@opencode/core/codemode/agents"
import { Session } from "@opencode/core/session"
import { SessionErrors } from "@opencode/core/session/error"
import { SessionInbox } from "@opencode/core/session/inbox"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionSchema } from "@opencode/core/session/schema"
import { Tool } from "@opencode/core/tool"
import { CancelTool } from "@opencode/core/tool/plugin/cancel"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import type { Context as PluginContext } from "@opencode/plugin/effect/plugin"
import { host } from "./plugin/host"
import { testEffect } from "./lib/effect"
import { executeTool, registerToolPlugin, toolIdentity, toolNodeReplacements } from "./lib/tool"

const sessionID = SessionSchema.ID.make("ses_cancel_tool")
const cancelled: SessionSchema.ID[] = []
const unused = () => Effect.die("unused")
const session = Layer.mock(Session.Service, {
  inbox: () => Effect.succeed([]),
  interrupt: (id: SessionSchema.ID) =>
    Effect.sync(() => {
      cancelled.push(id)
      return true
    }),
  revert: { stage: unused, clear: unused, commit: unused },
})
const flags = Flag.node.replace(Flag.testLayer([], { overrides: "full_codemode" }))
const cancelToolNode = makeLocationNode({
  name: "test/cancel-tool-plugin",
  layer: Layer.effectDiscard(registerToolPlugin(CancelTool.Plugin)),
  deps: [Tool.node, Job.node, Session.node, Flag.node],
})

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Tool.node, Job.node, Database.node, Global.node, cancelToolNode]), [
  ...toolNodeReplacements(),
  Session.node.replace(session),
  flags,
]))

const call = (ids: string[], target = sessionID) =>
  Effect.gen(function* () {
    const registry = yield* Tool.Service
    return yield* executeTool(registry, {
      sessionID: target,
      ...toolIdentity,
      call: { type: "tool-call", id: `call-${ids.join("_")}`, name: CancelTool.name, input: { ids } },
    })
  })

describe("CancelTool", () => {
  it.live("cancels a background shell owned by this session without a notice", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      yield* jobs.start({
        id: "shell_cancel",
        type: "shell",
        title: "sleep 60",
        metadata: { sessionID, shellID: "shell_cancel" },
        recovery: { kind: "shell", sessionID, shellID: "shell_cancel", command: "sleep 60" },
        background: true,
        run: Effect.never,
      })

      expect(yield* call(["shell_cancel"])).toMatchObject({
        status: "completed",
        output: "Cancelled shell_cancel.",
      })
      // A quiet cancel: the caller's own result is the last word, so no <background-result> follows and the
      // cancelled entry leaves no row behind.
      expect(yield* jobs.get("shell_cancel")).toBeUndefined()
    }),
  )

  it.live("reads another session's job as missing and leaves it running", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      const other = SessionSchema.ID.make("ses_other")
      yield* jobs.start({
        id: "shell_other",
        type: "shell",
        title: "sleep 60",
        metadata: { sessionID: other, shellID: "shell_other" },
        recovery: { kind: "shell", sessionID: other, shellID: "shell_other", command: "sleep 60" },
        background: true,
        run: Effect.never,
      })

      expect(yield* call(["shell_other"])).toMatchObject({
        status: "completed",
        output: "No running background work with id shell_other.",
      })
      expect(yield* jobs.get("shell_other")).toMatchObject({ status: "running" })
      yield* jobs.cancel("shell_other", { source: "user" })
    }),
  )

  it.live("leaves a finished job alone", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      yield* jobs.start({
        id: "shell_done",
        type: "shell",
        title: "true",
        metadata: { sessionID, shellID: "shell_done" },
        recovery: { kind: "shell", sessionID, shellID: "shell_done", command: "true" },
        background: true,
        run: Effect.succeed("done"),
      })
      expect(Option.isSome(yield* Effect.option(jobs.wait({ id: "shell_done" })))).toBe(true)

      expect(yield* call(["shell_done"])).toMatchObject({
        status: "completed",
        output: "shell_done had already finished.",
      })
      expect(yield* jobs.get("shell_done")).toMatchObject({ status: "completed" })
    }),
  )
})

const itJoin = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, Bus.node, Job.node])))

type SessionID = SessionSchema.ID
const makeSessionID = (value: string) => SessionSchema.ID.make(value)
const parent = makeSessionID("ses_cancel_parent")
const child = makeSessionID("ses_cancel_child")
const grandchild = makeSessionID("ses_cancel_grandchild")

const other = makeSessionID("ses_cancel_other")
const otherChild = makeSessionID("ses_cancel_other_child")
const automationChild = makeSessionID("ses_aut_cancel_child")
const workerChild = makeSessionID("ses_cancel_worker")

const info = (id: SessionID, parentID?: SessionID, metadata: Record<string, unknown> = {}) =>
  ({
    id,
    parentID,
    title: id,
    agent: undefined,
    metadata,
  }) as unknown as SessionSchema.Info

const synthetic = (sessionID: SessionID, metadata: Record<string, unknown>): SessionInbox.Info => ({
  id: SessionMessage.ID.create(),
  sessionID,
  type: "synthetic",
  payload: { text: "<background-result />", metadata },
  delivery: "steer",
  time: { created: DateTime.makeUnsafe(0) },
})

const makeSessions = (pending: Map<SessionID, SessionInbox.Info[]>, extra: ReadonlyArray<SessionSchema.Info> = []) => {
  const sessions = new Map<SessionID, SessionSchema.Info>([
    [parent, info(parent)],
    [child, info(child, parent)],
    [grandchild, info(grandchild, child)],
    ...extra.map((session) => [session.id, session] as const),
  ])
  const cancelledItems: Array<{ sessionID: SessionID; inboxID: SessionMessage.ID }> = []
  const service = {
    get: (id: SessionID) => {
      const value = sessions.get(id)
      return value ? Effect.succeed(value) : Effect.fail(new SessionErrors.NotFoundError({ sessionID: id }))
    },
    list: (input?: { readonly parentID?: SessionID | null }) =>
      Effect.succeed({
        data: [...sessions.values()].filter((session) => session.parentID === (input?.parentID ?? null)),
      }),
    inbox: (id: SessionID) => Effect.succeed(pending.get(id) ?? []),
    cancelInbox: (input: { readonly sessionID: SessionID; readonly inboxID: SessionMessage.ID }) =>
      Effect.sync(() => {
        cancelledItems.push(input)
        const items = pending.get(input.sessionID) ?? []
        pending.set(
          input.sessionID,
          items.filter((item) => item.id !== input.inboxID),
        )
      }),
    interrupt: () => Effect.succeed(false),
    wait: () => Effect.void,
    active: Effect.succeed(new Set<SessionID>()),
  }
  return { service: service as unknown as Session.Interface, cancelled: cancelledItems }
}

const register = (captured: { tool?: { execute: (input: unknown, context: unknown) => Effect.Effect<unknown> } }) =>
  Effect.gen(function* () {
    const context = host({
      tool: {
        transform: ((callback: (editor: { add: (tool: unknown) => void }) => void) =>
          Effect.sync(() => {
            callback({ add: (tool) => void (captured.tool = tool as never) })
            return { dispose: Effect.void }
          })) as unknown as PluginContext["tool"]["transform"],
        reload: () => Effect.void,
        list: () => Effect.succeed([]),
        hook: () => Effect.die("unused tool.hook"),
      },
    })
    yield* CancelTool.Plugin.effect(context as PluginContext)
  })

const runCancel = (
  captured: { tool?: { execute: (input: unknown, context: unknown) => Effect.Effect<unknown> } },
  sessions: Session.Interface,
  ids: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const jobs = yield* Job.Service
    yield* register(captured).pipe(
      Effect.provideService(Job.Service, jobs),
      Effect.provideService(Session.Service, sessions),
      Effect.provide(Flag.testLayer([], { overrides: "full_codemode" })),
    )
    if (!captured.tool) return yield* Effect.die("cancel tool was not registered")
    const result = (yield* captured.tool.execute({ ids: [...ids] }, { sessionID: parent })) as { output: string }
    return result.output
  })

describe("CancelTool", () => {
  itJoin.effect("cancels an idle held subagent through stopTree even without active execution", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      const { service } = makeSessions(new Map())
      yield* jobs.start({
        id: child,
        type: "subagent",
        recovery: {
          kind: "subagent",
          parentSessionID: parent,
          childSessionID: child,
          agent: "explore",
          description: "Held child",
        },
        background: true,
        held: true,
        run: jobs.awaitHeld(child).pipe(Effect.as("")),
      })
      const captured: { tool?: { execute: (input: unknown, context: unknown) => Effect.Effect<unknown> } } = {}
      const output = yield* runCancel(captured, service, [child])
      expect(output).toContain(`Cancelled ${child}`)
      expect(yield* jobs.get(child)).toBeUndefined()
      expect(yield* jobs.pendingBackground).toEqual([])
    }),
  )

  itJoin.effect("cancels a reported subagent that still owns a persistent shell", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      const { service } = makeSessions(new Map())
      const shell = yield* jobs.start({
        id: "sh_cancel_persistent",
        type: "shell",
        recovery: {
          kind: "shell",
          sessionID: child,
          shellID: "sh_cancel_persistent",
          command: "serve",
          persistent: true,
        },
        background: true,
        run: Effect.never,
      })
      const captured: { tool?: { execute: (input: unknown, context: unknown) => Effect.Effect<unknown> } } = {}
      const output = yield* runCancel(captured, service, [child])
      expect(output).toContain(`Cancelled ${child}`)
      expect(yield* jobs.get(shell.id)).toBeUndefined()
      expect(yield* jobs.pendingBackground).toEqual([])
    }),
  )

  itJoin.effect("treats a pending notice in a grandchild subtree as busy and stops the tree", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      const pending = new Map<SessionID, SessionInbox.Info[]>([
        [
          grandchild,
          [
            {
              id: SessionMessage.ID.create(),
              sessionID: grandchild,
              type: "user",
              payload: { text: "pending notice" },
              delivery: "queue",
              time: { created: DateTime.makeUnsafe(0) },
            },
          ],
        ],
      ])
      const { service, cancelled: cancelledItems } = makeSessions(pending)
      const captured: { tool?: { execute: (input: unknown, context: unknown) => Effect.Effect<unknown> } } = {}
      const output = yield* runCancel(captured, service, [child])
      expect(output).toContain(`Cancelled ${child}`)
      expect(cancelledItems.map((item) => item.sessionID)).toContain(grandchild)
      expect(yield* jobs.pendingBackground).toEqual([])
    }),
  )

  itJoin.effect("reports non-subagent jobs as finished while settled or pending in the caller inbox", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      const completed = yield* jobs.start({
        id: "cm_cancel_done",
        type: "codemode",
        recovery: { kind: "codemode", sessionID: parent, jobID: "cm_cancel_done" },
        background: true,
        run: Effect.succeed("ok"),
      })
      const failed = yield* jobs.start({
        id: "img_cancel_failed",
        type: "generate_image",
        recovery: { kind: "image", sessionID: parent, path: "/tmp/out.png", model: "test/model" },
        background: true,
        run: Effect.fail(new Error("boom")),
      })
      const otherDone = yield* jobs.start({
        id: "cm_cancel_other_done",
        type: "codemode",
        recovery: { kind: "codemode", sessionID: other, jobID: "cm_cancel_other_done" },
        background: true,
        run: Effect.succeed("ok"),
      })
      yield* jobs.wait({ id: completed.id })
      yield* jobs.wait({ id: failed.id })
      yield* jobs.wait({ id: otherDone.id })

      const pending = new Map<SessionID, SessionInbox.Info[]>([
        [
          parent,
          [
            synthetic(parent, { source: "codemode", jobID: "cm_inbox", state: "completed" }),
            synthetic(parent, { source: "shell", jobID: "sh_inbox", shellID: "sh_inbox", state: "completed" }),
            synthetic(parent, { source: "generate_image", jobID: "img_inbox", state: "error" }),
            synthetic(parent, { source: "generate_video", jobID: "vid_inbox", state: "cancelled" }),
            synthetic(parent, { source: "shell", shellID: "sh_user_only", state: "completed" }),
          ],
        ],
        [other, [synthetic(other, { source: "codemode", jobID: "cm_other_inbox", state: "completed" })]],
      ])
      const { service } = makeSessions(pending, [info(other)])
      const output = yield* runCancel({}, service, [
        completed.id,
        failed.id,
        "cm_inbox",
        "sh_inbox",
        "img_inbox",
        "vid_inbox",
        "sh_user_only",
        otherDone.id,
        "cm_other_inbox",
      ])
      expect(output.split("\n")).toEqual([
        "cm_cancel_done had already finished.",
        "img_cancel_failed had already finished.",
        "cm_inbox had already finished.",
        "sh_inbox had already finished.",
        "img_inbox had already finished.",
        "vid_inbox had already finished.",
        "No running background work with id sh_user_only.",
        "No running background work with id cm_cancel_other_done.",
        "No running background work with id cm_other_inbox.",
      ])

      // Once acknowledged and delivered out of the inbox, the job reads as missing again.
      if (completed.notificationID) yield* jobs.completeBackground(completed.notificationID)
      if (failed.notificationID) yield* jobs.completeBackground(failed.notificationID)
      if (otherDone.notificationID) yield* jobs.completeBackground(otherDone.notificationID)
      pending.set(parent, [])
      const after = yield* runCancel({}, service, [completed.id, "cm_inbox"])
      expect(after.split("\n")).toEqual([
        "No running background work with id cm_cancel_done.",
        "No running background work with id cm_inbox.",
      ])
    }),
  )

  itJoin.effect("does not report a quietly cancelled or non-quietly cancelled outbox job as finished", () =>
    Effect.gen(function* () {
      const jobs = yield* Job.Service
      const { service } = makeSessions(new Map())
      const quiet = yield* jobs.start({
        id: "cm_cancel_quiet",
        type: "codemode",
        recovery: { kind: "codemode", sessionID: parent, jobID: "cm_cancel_quiet" },
        background: true,
        run: Effect.never,
      })
      const first = yield* runCancel({}, service, [quiet.id])
      const second = yield* runCancel({}, service, [quiet.id])
      expect(first).toBe("Cancelled cm_cancel_quiet.")
      expect(second).toBe("No running background work with id cm_cancel_quiet.")

      const cancelled = yield* jobs.start({
        id: "cm_cancel_row",
        type: "codemode",
        recovery: { kind: "codemode", sessionID: parent, jobID: "cm_cancel_row" },
        background: true,
        run: Effect.never,
      })
      yield* jobs.cancel(cancelled.id, { source: "user" })
      expect(yield* runCancel({}, service, [cancelled.id])).toBe("No running background work with id cm_cancel_row.")
      if (cancelled.notificationID) yield* jobs.completeBackground(cancelled.notificationID)
    }),
  )

  itJoin.effect("distinguishes an idle direct child subagent from pending reports and missing ids", () =>
    Effect.gen(function* () {
      const pending = new Map<SessionID, SessionInbox.Info[]>()
      const { service } = makeSessions(pending, [
        info(other),
        info(otherChild, other),
        info(automationChild, parent),
        info(workerChild, parent, {
          [CodeModeAgents.METADATA_KEY]: { childID: workerChild, structured: false, kind: "worker" },
        }),
      ])
      const output = yield* runCancel({}, service, [
        child,
        "not_a_session",
        "ses_cancel_missing",
        otherChild,
        grandchild,
        automationChild,
        workerChild,
      ])
      expect(output.split("\n")).toEqual([
        `${child} is already idle.`,
        "No running background work with id not_a_session.",
        "No running background work with id ses_cancel_missing.",
        `No running background work with id ${otherChild}.`,
        `No running background work with id ${grandchild}.`,
        `No running background work with id ${automationChild}.`,
        `No running background work with id ${workerChild}.`,
      ])

      pending.set(parent, [synthetic(parent, { source: "subagent", childID: child, state: "completed" })])
      expect(yield* runCancel({}, service, [child])).toBe(`${child} had already finished.`)
    }),
  )
})
