import { describe, expect } from "bun:test"
import { Effect, Layer, Option } from "effect"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Job } from "@opencode/core/job"
import { Database } from "@opencode/core/database/database"
import { Flag } from "@opencode/core/flag"
import { Session } from "@opencode/core/session"
import { SessionSchema } from "@opencode/core/session/schema"
import { Tool } from "@opencode/core/tool"
import { CancelTool } from "@opencode/core/tool/plugin/cancel"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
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
