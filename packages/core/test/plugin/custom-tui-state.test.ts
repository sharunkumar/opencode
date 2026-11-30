import { describe, expect, test } from "bun:test"
import path from "path"
import { run } from "@opencode/core/plugin/custom/tui-state"
import { tmpdir } from "../fixture/tmpdir"

describe("custom.tool.tui-state", () => {
  test("lists, reads and replaces state keys", async () => {
    await using tmp = await tmpdir()
    await Bun.write(path.join(tmp.path, "dev", "tui", "tabs.json"), JSON.stringify({ global: { tabs: [] } }))

    expect(await run(tmp.path, { action: "list" })).toEqual({ channels: ["dev"] })
    expect(await run(tmp.path, { action: "list", channel: "dev" })).toEqual({ keys: ["tabs"] })
    expect(await run(tmp.path, { action: "get", channel: "dev", key: "tabs" })).toEqual({
      value: { global: { tabs: [] } },
    })

    await Bun.write(path.join(tmp.path, "latest", "tui", "tabs.json"), JSON.stringify({ tabs: ["ses_other"] }))
    expect(await run(tmp.path, { action: "get", key: "tabs" }, "ses_other")).toEqual({ value: { tabs: ["ses_other"] } })
    await expect(run(tmp.path, { action: "get", key: "tabs" }, "ses_none")).rejects.toThrow("Could not detect")

    await run(tmp.path, { action: "set", channel: "dev", key: "layout", value: { open: true } })
    expect(await Bun.file(path.join(tmp.path, "dev", "tui", "layout.json")).json()).toEqual({ open: true })
    expect(await run(tmp.path, { action: "get", channel: "dev", key: "missing" })).toEqual({ value: undefined })
  })

  test("rejects unsafe segments and non-object values", async () => {
    await using tmp = await tmpdir()
    await expect(run(tmp.path, { action: "get", channel: "..", key: "tabs" })).rejects.toThrow("Invalid channel")
    await expect(run(tmp.path, { action: "get", channel: "dev", key: "../x" })).rejects.toThrow("Invalid key")
    await expect(run(tmp.path, { action: "set", channel: "dev", key: "tabs", value: [] })).rejects.toThrow("JSON object")
  })
})
