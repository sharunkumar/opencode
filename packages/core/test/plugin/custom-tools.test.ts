import { describe, expect } from "bun:test"
import path from "path"
import { pathToFileURL } from "url"
import { Agent } from "@opencode/core/agent"
import { Location } from "@opencode/core/location"
import { Plugin } from "@opencode/core/plugin"
import { CustomCancelHintsPlugin } from "@opencode/core/plugin/custom/cancel-hints"
import { CustomDisableSessionMovePlugin } from "@opencode/core/plugin/custom/disable-session-move"
import { CustomShowPlugin } from "@opencode/core/plugin/custom/show"
import { Svg } from "@opencode/core/plugin/custom/svg"
import { Job } from "@opencode/core/job"
import { CustomSessionChildrenPlugin } from "@opencode/core/plugin/custom/session-children"
import { CustomSessionRootsPlugin } from "@opencode/core/plugin/custom/session-roots"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginHost } from "@opencode/core/plugin/host"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { Tool } from "@opencode/core/tool"
import { OpenCodeTools } from "@opencode/core/tool/plugin/opencode"
import { ShellTool } from "@opencode/core/tool/plugin/shell"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool as ToolSchema } from "@opencode/schema/tool"
import { Effect, Schema } from "effect"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { executeTool, toolIdentity } from "../lib/tool"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const host = Effect.gen(function* () {
  return yield* PluginHost.make(yield* Plugin.Service, "test")
})

const context = (sessionID: Session.ID): SessionHooks["context"] => ({
  sessionID,
  agent: Agent.ID.make("build"),
  model: Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make("model") }),
  system: [],
  messages: [],
  tools: { execute: { description: "", input: {} } },
  options: {},
})

const names = Effect.gen(function* () {
  const registry = yield* Tool.Service
  return (yield* registry.list()).map((tool) => tool.name)
})

describe("custom.tool.session-move.disable", () => {
  it.effect("removes the session move tool and its system hint", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      const plugins = yield* host
      yield* OpenCodeTools.Plugin.effect(plugins)
      expect(yield* names).toContain("move")
      const before = context(Session.ID.make("ses_missing"))
      yield* hooks.trigger("session", "context", before)
      expect(before.system.some((part) => part.text.includes("tools.opencode.session.move"))).toBe(true)

      yield* CustomDisableSessionMovePlugin.Plugin.effect(plugins)
      expect(yield* names).not.toContain("move")
      for (const hook of ["context", "compaction", "generate"] as const) {
        const after = context(Session.ID.make("ses_missing"))
        yield* hooks.trigger("session", hook, after)
        expect(after.system.some((part) => part.text.includes("tools.opencode.session.move"))).toBe(false)
      }
    }),
  )
})

describe("custom.session.roots", () => {
  it.live("adds the root tools to the opencode namespace and lists roots in the system prompt", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      const sessions = yield* Session.Service
      const location = yield* Location.Service
      const registry = yield* Tool.Service
      const root = yield* tmpdirScoped()
      const plugins = yield* host
      yield* OpenCodeTools.Plugin.effect(plugins)
      yield* CustomSessionRootsPlugin.Plugin.effect(plugins)
      const session = yield* sessions.create({ location: Location.Ref.make({ directory: location.directory }) })
      const call = (name: string, directory: string) =>
        executeTool(registry, {
          sessionID: session.id,
          ...toolIdentity,
          call: {
            type: "tool-call",
            id: `call-${name}`,
            name: "execute",
            input: { code: `return await tools.opencode.${name}(${JSON.stringify({ directory })})` },
          },
        })

      const empty = context(session.id)
      yield* hooks.trigger("session", "context", empty)
      expect(empty.system.map((part) => part.text)).toContain(CustomSessionRootsPlugin.worktreeHint)
      expect(empty.system.some((part) => part.text.includes("additional root directories"))).toBe(false)

      yield* call("session_root_add", root.path)
      expect((yield* sessions.get(session.id)).roots).toEqual([AbsolutePath.make(root.path)])
      const listed = context(session.id)
      yield* hooks.trigger("session", "context", listed)
      expect(listed.system.at(-1)?.text).toContain(`- ${root.path}`)

      yield* call("session_root_remove", path.relative(location.directory, root.path))
      expect((yield* sessions.get(session.id)).roots).toBeUndefined()
    }),
  )
})

describe("custom.tool.show", () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

  it.live("hands the client a preview and gives the model a line of text", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const plugins = yield* host
      const root = yield* tmpdirScoped()
      const file = path.join(root.path, "shot.png")
      yield* Effect.promise(() => Bun.write(file, png))
      yield* CustomShowPlugin.Plugin.effect(plugins)

      const result = yield* executeTool(registry, {
        sessionID: Session.ID.make("ses_show_image"),
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-show-image",
          name: "show_image",
          input: { path: file, caption: "Pair 1" },
        },
      })
      expect(result.status).toBe("completed")
      expect(result.metadata).toMatchObject({
        showMedia: { mime: "image/png", name: "Pair 1", kind: "image" },
      })
      expect(String((result.metadata as { showMedia?: { uri?: string } }).showMedia?.uri)).toBe(
        pathToFileURL(file).href,
      )
      // The model gets one line and no file part, so the image never enters its context.
      expect(result.content).toEqual([{ type: "text", text: "Shown to the user: Pair 1" }])
    }),
  )

  it.live("refuses a file that is not the media kind it was asked for", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const plugins = yield* host
      const root = yield* tmpdirScoped()
      const file = path.join(root.path, "notes.txt")
      yield* Effect.promise(() => Bun.write(file, "plain text"))
      yield* CustomShowPlugin.Plugin.effect(plugins)

      expect(
        yield* executeTool(registry, {
          sessionID: Session.ID.make("ses_show_text"),
          ...toolIdentity,
          call: { type: "tool-call", id: "call-show-text", name: "show_image", input: { path: file } },
        }),
      ).toMatchObject({ status: "error" })
      expect(
        yield* executeTool(registry, {
          sessionID: Session.ID.make("ses_show_text"),
          ...toolIdentity,
          call: { type: "tool-call", id: "call-show-video", name: "show_video", input: { path: file } },
        }),
      ).toMatchObject({ status: "error" })
    }),
  )

  it.live("rasterizes inline SVG and .svg files to PNG via show_svg", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const plugins = yield* host
      const root = yield* tmpdirScoped()
      const markup =
        '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#336699"/><text x="40" y="25" font-size="14" fill="#fff" text-anchor="middle">OK</text></svg>'
      const file = path.join(root.path, "badge.svg")
      yield* Effect.promise(() => Bun.write(file, markup))
      yield* CustomShowPlugin.Plugin.effect(plugins)

      const inline = yield* executeTool(registry, {
        sessionID: Session.ID.make("ses_show_svg_inline"),
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-show-svg-inline",
          name: "show_svg",
          input: { svg: markup, caption: "Inline Badge", width: 160 },
        },
      })
      expect(inline.status).toBe("completed")
      expect(inline.metadata).toMatchObject({
        showMedia: { mime: "image/png", name: "Inline Badge", kind: "image" },
      })
      const inlineSvgUri = String((inline.metadata as { showMedia?: { svg?: string } }).showMedia?.svg)
      expect(inlineSvgUri.startsWith("file://")).toBe(true)
      expect(inlineSvgUri.endsWith(".svg")).toBe(true)
      expect(inline.content).toEqual([{ type: "text", text: "Shown to the user: Inline Badge" }])
      const renderedPath = (inline.output as { path?: string }).path!
      const renderedBytes = yield* Effect.promise(() => Bun.file(renderedPath).bytes())
      expect(Array.from(renderedBytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

      const fromFile = yield* executeTool(registry, {
        sessionID: Session.ID.make("ses_show_svg_file"),
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-show-svg-file",
          name: "show_svg",
          input: { path: file },
        },
      })
      expect(fromFile.status).toBe("completed")
      expect(fromFile.metadata).toMatchObject({
        showMedia: { mime: "image/png", kind: "image", svg: pathToFileURL(file).href },
      })

      const croppedPng = yield* Effect.promise(() =>
        Svg.rasterize(markup, {
          width: 320,
          crop: { left: 20, top: 10, width: 40, height: 20 },
          source: { width: 80, height: 40 },
        }),
      )
      expect(Array.from(croppedPng.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

      expect(
        yield* executeTool(registry, {
          sessionID: Session.ID.make("ses_show_svg_err"),
          ...toolIdentity,
          call: { type: "tool-call", id: "call-show-svg-empty", name: "show_svg", input: {} },
        }),
      ).toMatchObject({ status: "error" })
      expect(
        yield* executeTool(registry, {
          sessionID: Session.ID.make("ses_show_svg_err"),
          ...toolIdentity,
          call: { type: "tool-call", id: "call-show-svg-both", name: "show_svg", input: { svg: markup, path: file } },
        }),
      ).toMatchObject({ status: "error" })
      expect(
        yield* executeTool(registry, {
          sessionID: Session.ID.make("ses_show_svg_err"),
          ...toolIdentity,
          call: { type: "tool-call", id: "call-show-svg-bad", name: "show_svg", input: { svg: "not svg" } },
        }),
      ).toMatchObject({ status: "error" })
    }),
  )

  it.live("resolves nested groups via show_group with default layouts", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const before = path.join(dir.path, "before.png")
      const after = path.join(dir.path, "after.png")
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
      yield* Effect.promise(() => Promise.all([Bun.write(before, png), Bun.write(after, png)]))

      const registry = yield* Tool.Service
      const plugins = yield* host
      yield* CustomShowPlugin.Plugin.effect(plugins)
      const result = yield* executeTool(registry, {
        sessionID: Session.ID.make("ses_show_group"),
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-show-group",
          name: "show_group",
          input: {
            title: "Visual diff",
            items: [
              {
                kind: "group",
                title: "fre-01",
                items: [
                  { kind: "image", path: before, caption: "BEFORE" },
                  { kind: "image", path: after, caption: "AFTER" },
                ],
              },
              {
                kind: "svg",
                svg: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>',
                caption: "Delta",
              },
            ],
          },
        },
      })
      expect(result).toMatchObject({
        status: "completed",
        output: { count: 3, title: "Visual diff" },
        content: [{ type: "text", text: "Shown group to the user: Visual diff (3 items)" }],
        metadata: {
          showGroup: {
            title: "Visual diff",
            layout: "column",
            items: [
              {
                kind: "group",
                group: {
                  title: "fre-01",
                  layout: "row",
                  items: [
                    { kind: "media", media: { mime: "image/png", name: "BEFORE", kind: "image" } },
                    { kind: "media", media: { mime: "image/png", name: "AFTER", kind: "image" } },
                  ],
                },
              },
              {
                kind: "media",
                media: {
                  mime: "image/png",
                  name: "Delta",
                  kind: "image",
                  svg: expect.stringMatching(/^file:.*\.svg$/),
                },
              },
            ],
          },
        },
      })
    }),
  )

  it.live("normalizes stack options on show_group and rejects videos in stacked groups", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const before = path.join(dir.path, "before.png")
      const after = path.join(dir.path, "after.png")
      const clip = path.join(dir.path, "clip.mp4")
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
      const mp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])
      yield* Effect.promise(() => Promise.all([Bun.write(before, png), Bun.write(after, png), Bun.write(clip, mp4)]))

      const registry = yield* Tool.Service
      const plugins = yield* host
      yield* CustomShowPlugin.Plugin.effect(plugins)

      const stacked = yield* executeTool(registry, {
        sessionID: Session.ID.make("ses_show_group_stack"),
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-show-group-stack",
          name: "show_group",
          input: {
            title: "Before / After Gallery",
            items: [
              {
                kind: "group",
                title: "Pair 1",
                stack: true,
                items: [
                  { kind: "image", path: before, caption: "Before" },
                  { kind: "image", path: after, caption: "After" },
                ],
              },
              {
                kind: "group",
                title: "Pair 2",
                stack: "vertical",
                items: [
                  { kind: "image", path: before, caption: "Top" },
                  { kind: "image", path: after, caption: "Bottom" },
                ],
              },
              {
                kind: "group",
                title: "Pair 3",
                stack: false,
                items: [{ kind: "image", path: before, caption: "Single" }],
              },
            ],
          },
        },
      })
      expect(stacked).toMatchObject({
        status: "completed",
        metadata: {
          showGroup: {
            title: "Before / After Gallery",
            layout: "column",
            items: [
              { kind: "group", group: { title: "Pair 1", layout: "row", stack: "horizontal" } },
              { kind: "group", group: { title: "Pair 2", layout: "column", stack: "vertical" } },
              { kind: "group", group: { title: "Pair 3", layout: "row" } },
            ],
          },
        },
      })
      const thirdGroup = (stacked.metadata as { showGroup: { items: Array<{ group: Record<string, unknown> }> } })
        .showGroup.items[2]!.group
      expect(thirdGroup).not.toHaveProperty("stack")

      const rejected = yield* executeTool(registry, {
        sessionID: Session.ID.make("ses_show_group_stack_video"),
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-show-group-stack-video",
          name: "show_group",
          input: {
            stack: true,
            items: [
              { kind: "image", path: before },
              { kind: "video", path: clip },
            ],
          },
        },
      })
      expect(rejected).toMatchObject({ status: "error" })
    }),
  )
})

describe("custom.tool.cancel-hints", () => {
  const background = (shellID: string): PluginHooks.Domains["tool"]["execute.after"] => ({
    tool: ShellTool.name,
    codemode: false,
    sessionID: Session.ID.make("ses_cancel_hints"),
    agent: Agent.ID.make("build"),
    messageID: SessionMessage.ID.make("msg_cancel_hints"),
    id: ToolSchema.CallID.make("call_cancel_hints"),
    input: { command: "sleep 60", background: true },
    status: "completed",
    result: {
      content: [
        {
          type: "text",
          text: `Command moved to the background (shell ID: ${shellID}).\nOutput is streaming to: /tmp/x`,
        },
        { type: "text", text: "You will be notified automatically when the command finishes." },
      ],
      metadata: { status: "running", shellID },
    },
  })

  it.effect("keeps upstream's shell texts that the plugin rewrites", () =>
    Effect.promise(async () => {
      const source = await Bun.file(path.join(import.meta.dir, "../../src/tool/plugin/shell.ts")).text()
      expect(source).toContain(CustomCancelHintsPlugin.backgroundSentence)
      expect(source).toContain("Command moved to the background (shell ID: ${info.id})")
    }),
  )

  it.effect("tells the model to cancel background shells with the cancel tool", () =>
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      const registry = yield* Tool.Service
      const plugins = yield* host
      yield* plugins.tool.transform((editor) =>
        editor.add({
          name: ShellTool.name,
          description: `Run a command. ${CustomCancelHintsPlugin.backgroundSentence}`,
          input: Schema.Struct({}),
          execute: () => Effect.succeed({ content: "ok" }),
        }),
      )
      yield* CustomCancelHintsPlugin.Plugin.effect(plugins)
      const shell = (yield* registry.list()).find((tool) => tool.name === ShellTool.name)
      expect(shell?.description).toBe(`Run a command. ${CustomCancelHintsPlugin.cancelSentence}`)

      const event = background("sh_1")
      yield* hooks.trigger("tool", "execute.after", event)
      if (event.status !== "completed") throw new Error("expected a completed event")
      expect(event.result.content).toEqual([
        {
          type: "text",
          text: `Command moved to the background (shell ID: sh_1).\nOutput is streaming to: /tmp/x\n${CustomCancelHintsPlugin.cancelHint("sh_1")}`,
        },
        { type: "text", text: "You will be notified automatically when the command finishes." },
      ])

      const finished = background("sh_2")
      if (finished.status !== "completed") throw new Error("expected a completed event")
      finished.result = { ...finished.result, metadata: { status: "exited", shellID: "sh_2" } }
      const content = finished.result.content
      yield* hooks.trigger("tool", "execute.after", finished)
      expect(finished.result.content).toEqual(content)
    }),
  )
})

describe("custom.tool.session-children", () => {
  it.live("lists the descendant tree with running status and filters", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const sessions = yield* Session.Service
      const jobs = yield* Job.Service
      const plugins = yield* host
      const dir = yield* tmpdirScoped()
      yield* CustomSessionChildrenPlugin.Plugin.effect(plugins)

      const parent = yield* sessions.create({ location: Location.Ref.make({ directory: AbsolutePath.make(dir.path) }) })
      const ci = yield* sessions.create({ parentID: parent.id, title: "CI watcher" })
      const leaf = yield* sessions.create({ parentID: ci.id, title: "CI log parser" })
      const idle = yield* sessions.create({ parentID: parent.id, title: "Old helper" })

      const shell = yield* jobs.start({
        id: "sh_ci_child",
        type: "shell",
        recovery: { kind: "shell", sessionID: leaf.id, shellID: "sh_ci", command: "gh run watch" },
        background: true,
        run: Effect.never,
      })

      const full = yield* executeTool(registry, {
        sessionID: parent.id,
        ...toolIdentity,
        call: { type: "tool-call", id: "call-children-all", name: "opencode_session_children", input: {} },
      })
      expect(full).toMatchObject({
        status: "completed",
        output: {
          parentID: parent.id,
          children: expect.arrayContaining([
            expect.objectContaining({
              sessionID: ci.id,
              parentID: parent.id,
              depth: 1,
              title: "CI watcher",
              running: false,
            }),
            expect.objectContaining({
              sessionID: leaf.id,
              parentID: ci.id,
              depth: 2,
              title: "CI log parser",
              running: true,
            }),
            expect.objectContaining({
              sessionID: idle.id,
              parentID: parent.id,
              depth: 1,
              title: "Old helper",
              running: false,
            }),
          ]),
        },
      })

      const runningOnly = yield* executeTool(registry, {
        sessionID: parent.id,
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-children-running",
          name: "opencode_session_children",
          input: { running: true },
        },
      })
      expect(runningOnly).toMatchObject({
        status: "completed",
        output: {
          parentID: parent.id,
          children: [expect.objectContaining({ sessionID: leaf.id, depth: 2, running: true })],
        },
      })

      const directOnly = yield* executeTool(registry, {
        sessionID: parent.id,
        ...toolIdentity,
        call: {
          type: "tool-call",
          id: "call-children-direct",
          name: "opencode_session_children",
          input: { recursive: false },
        },
      })
      expect(
        (directOnly as { output: { children: { sessionID: string }[] } }).output.children.map((c) => c.sessionID),
      ).not.toContain(leaf.id)

      if (shell.notificationID) yield* jobs.completeBackground(shell.notificationID)
      yield* jobs.cancel(shell.id, { source: "user" })
    }),
  )
})
