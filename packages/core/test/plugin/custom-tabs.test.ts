import { describe, expect, test } from "bun:test"
import path from "path"
import { run } from "@opencode/core/plugin/custom/tabs"
import { Session } from "@opencode/schema/session"
import { tmpdir } from "../fixture/tmpdir"

const id = (value: string) => Session.ID.make(value)
const tab = (sessionID: string) => ({ sessionID })

describe("custom.tool.tabs", () => {
  test("lists, opens, moves and closes tabs in the scope of the current session", async () => {
    await using tmp = await tmpdir()
    const file = path.join(tmp.path, "dev", "tui", "tabs.json")
    await Bun.write(
      file,
      JSON.stringify({
        global: { tabs: [], unread: {} },
        cwd: { "/repo": { tabs: [tab("ses_a"), tab("ses_b")], unread: {} }, "/other": { tabs: [tab("ses_z")] } },
      }),
    )
    await Bun.write(path.join(tmp.path, "latest", "tui", "tabs.json"), JSON.stringify({ global: { tabs: [] }, cwd: {} }))

    expect(await run(tmp.path, { action: "list" }, "ses_a")).toEqual({ tabs: [tab("ses_a"), tab("ses_b")] })

    await run(tmp.path, { action: "open", sessionIDs: [id("ses_c"), id("ses_a"), id("ses_c")] }, "ses_a", new Map([["ses_c", "Third"]]))
    expect((await run(tmp.path, { action: "list" }, "ses_a")).tabs).toEqual([
      tab("ses_a"),
      tab("ses_b"),
      { sessionID: "ses_c", title: "Third" },
    ])

    await run(tmp.path, { action: "move", sessionID: id("ses_c"), index: 0 }, "ses_a")
    await run(tmp.path, { action: "close", sessionIDs: [id("ses_b")] }, "ses_a")
    const saved = await Bun.file(file).json()
    expect(saved.cwd["/repo"].tabs.map((item: { sessionID: string }) => item.sessionID)).toEqual(["ses_c", "ses_a"])
    expect(saved.cwd["/repo"].unread).toEqual({})
    expect(saved.cwd["/other"].tabs).toEqual([tab("ses_z")])
  })

  test("uses the global scope", async () => {
    await using tmp = await tmpdir()
    await Bun.write(
      path.join(tmp.path, "dev", "tui", "tabs.json"),
      JSON.stringify({ global: { tabs: [tab("ses_a")] }, cwd: {} }),
    )
    await run(tmp.path, { action: "open", sessionIDs: [id("ses_b")] }, "ses_a")
    expect((await run(tmp.path, { action: "list" }, "ses_a")).tabs).toEqual([tab("ses_a"), tab("ses_b")])
  })

  test("fails when the TUI is unknown or the arguments are incomplete", async () => {
    await using tmp = await tmpdir()
    await Bun.write(
      path.join(tmp.path, "dev", "tui", "tabs.json"),
      JSON.stringify({ global: { tabs: [tab("ses_a")] }, cwd: {} }),
    )
    await expect(run(tmp.path, { action: "list" }, "ses_none")).rejects.toThrow("Could not find")
    await expect(run(tmp.path, { action: "close" }, "ses_a")).rejects.toThrow("sessionIDs is required")
    await expect(run(tmp.path, { action: "move", sessionID: id("ses_x"), index: 0 }, "ses_a")).rejects.toThrow("no open tab")
  })
})
