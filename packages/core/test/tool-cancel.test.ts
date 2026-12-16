import { describe, expect } from "bun:test"
import { DateTime, Effect, Layer, Option } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { Flag } from "@opencode/core/flag"
import { Job } from "@opencode/core/job"
import { Session } from "@opencode/core/session"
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

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Tool.node, Job.node, Database.node, Global.node, cancelToolNode]), [
    ...toolNodeReplacements(),
    Session.node.replace(session),
    flags,
  ]),
)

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
        output: "No running background work with id shell_done.",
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

const info = (id: SessionID, parentID?: SessionID) =>
  ({
    id,
    parentID,
    title: id,
    agent: undefined,
    metadata: {},
  }) as unknown as SessionSchema.Info

const makeSessions = (pending: Map<SessionID, SessionInbox.Info[]>) => {
  const sessions = new Map<SessionID, SessionSchema.Info>([
    [parent, info(parent)],
    [child, info(child, parent)],
    [grandchild, info(grandchild, child)],
  ])
  const cancelledItems: Array<{ sessionID: SessionID; inboxID: SessionMessage.ID }> = []
  const service = {
    get: (id: SessionID) => {
      const value = sessions.get(id)
      return value ? Effect.succeed(value) : Effect.succeed(undefined)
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
      Effect.provide(Flag.testLayer([], { overrides: "full_codemode,subagent_join" })),
    )
    if (!captured.tool) return yield* Effect.die("cancel tool was not registered")
    const result = (yield* captured.tool.execute({ ids: [...ids] }, { sessionID: parent })) as { output: string }
    return result.output
  })

describe("CancelTool under subagent_join", () => {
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
})
