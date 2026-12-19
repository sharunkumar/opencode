import { expect, test } from "bun:test"
import { DiffRenderable, LineNumberRenderable, TextareaRenderable, type Renderable } from "@opentui/core"
import type { SessionMessageInfo } from "@opencode/client"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

const firstPatch = `Index: src/file.txt
===================================================================
--- src/file.txt
+++ src/file.txt
@@ -0,0 +1,3 @@
+const first = true
+const newFirst = true
+const last = true`

const secondPatch = `Index: src/file.txt
===================================================================
--- src/file.txt
+++ src/file.txt
@@ -0,0 +1,2 @@
+alpha
+beta`

const session = {
  id: "ses_execute_comment",
  title: "Execute comment",
  projectID: "proj_test",
  location: { directory },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0, updated: 0 },
}

const messages = [
  { type: "user", id: "user-1", text: "change it", time: { created: 0 } },
  {
    type: "assistant",
    id: "assistant-1",
    agent: "build",
    model: { providerID: "fixture", id: "fixture" },
    finish: "stop",
    time: { created: 1, completed: 3 },
    content: [
      {
        type: "tool",
        id: "call_execute",
        name: "execute",
        time: { created: 1, completed: 2 },
        state: {
          status: "completed",
          input: { code: "await tools.edit({})" },
          content: [{ type: "text", text: '{"ok":true}' }],
          metadata: {
            toolCalls: [],
            // The same file changed twice in one script: each block keeps its own comment slot.
            files: [
              { file: "src/file.txt", status: "added", additions: 3, deletions: 0, patch: firstPatch },
              { file: "src/file.txt", status: "added", additions: 2, deletions: 0, patch: secondPatch },
            ],
          },
        },
      },
      { type: "text", text: "Done" },
    ],
  },
] as SessionMessageInfo[]

test("execute file changes to the same path can each be line-commented", async () => {
  await using setup = await createAppFixture({
    width: 160,
    height: 40,
    config: { animations: false, tabs: { enabled: false }, session: { verbosity: "high" } },
    args: { sessionID: session.id },
    fetch: (url) => {
      if (url.pathname === "/api/session") return json({ data: [session], cursor: {} })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname === `/api/session/${session.id}/inbox`) return json({ data: [] })
      if (url.pathname === `/api/session/${session.id}/permission`) return json({ data: [] })
      if (url.pathname === `/api/session/${session.id}/message`) return json({ data: messages.toReversed(), cursor: {} })
      if (url.pathname.startsWith("/api/rpc/")) return json({ output: null })
    },
  })
  await setup.waitForFrame((frame) => frame.includes("const newFirst"))
  const frame = setup.captureCharFrame()
  const side = diffSides(setup.renderer.root)[0]
  const row = frame.split("\n").findIndex((line) => line.includes("const newFirst"))
  expect(side).toBeDefined()
  expect(row).toBeGreaterThanOrEqual(0)

  await setup.mockMouse.drag(side!.x + 1, row, side!.x + 1, row)
  await setup.waitForFrame((frame) => frame.includes("Leave a comment"))
  expect(setup.renderer.currentFocusedRenderable).toBeInstanceOf(TextareaRenderable)
})

function diffSides(root: Renderable): LineNumberRenderable[] {
  if (root instanceof DiffRenderable)
    return root.getChildren().filter((child): child is LineNumberRenderable => child instanceof LineNumberRenderable)
  return root.getChildren().flatMap(diffSides)
}
