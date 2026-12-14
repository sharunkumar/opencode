import { describe, expect, test } from "bun:test"
import {
  canonicalToolName,
  executeCalls,
  finiteNumber,
  flattenShowGroup,
  groupShellCalls,
  parseShowGroup,
  parseShowMedia,
  primitiveInputSummary,
  toolDisplayMetadata,
  webSearchProviderLabel,
} from "../../src/util/tool-display"

test("normalizes shared tool primitives", () => {
  expect(["bash", "task", "apply_patch", "plugin_tool"].map(canonicalToolName)).toEqual([
    "shell",
    "subagent",
    "patch",
    "plugin_tool",
  ])
  expect([finiteNumber(-1.5), finiteNumber(Number.NaN), finiteNumber("1")]).toEqual([-1.5, undefined, undefined])
  expect(primitiveInputSummary({ command: "pwd", count: 2, nested: {} })).toBe("[command=pwd, count=2]")
  expect(primitiveInputSummary({ path: "src/a.ts", line: 2 }, ["path"])).toBe("[line=2]")
})

describe("executeCalls", () => {
  test("keeps the shell ID a script's running shell reported", () => {
    expect(
      executeCalls([
        { tool: "read", status: "completed", input: { path: "a.ts" } },
        { tool: "shell", status: "running", input: { command: "bun test" }, shellID: "sh_1" },
        { tool: "shell", status: "completed", input: { command: "pwd" }, shellID: 2 },
        { tool: "shell", status: "paused" },
        "nope",
      ]),
    ).toEqual([
      { tool: "read", status: "completed", input: { path: "a.ts" } },
      { tool: "shell", status: "running", input: { command: "bun test" }, shellID: "sh_1" },
      { tool: "shell", status: "completed", input: { command: "pwd" } },
    ])
  })
})

describe("parseShowMedia", () => {
  test("reads the preview a show call leaves for the client, and nothing else", () => {
    expect(parseShowMedia({ uri: "file:///tmp/a.png", mime: "image/png", name: "Pair 1", kind: "image" })).toEqual({
      uri: "file:///tmp/a.png",
      mime: "image/png",
      name: "Pair 1",
      kind: "image",
    })
    expect(
      parseShowMedia({
        uri: "file:///tmp/a.png",
        mime: "image/png",
        name: "Chart",
        kind: "image",
        svg: "file:///tmp/a.svg",
      }),
    ).toEqual({
      uri: "file:///tmp/a.png",
      mime: "image/png",
      name: "Chart",
      kind: "image",
      svg: "file:///tmp/a.svg",
    })
    expect(parseShowMedia({ uri: "file:///tmp/a.mp4", mime: "video/mp4", name: "clip", kind: "video" })).toMatchObject({
      kind: "video",
    })
    expect(parseShowMedia({ uri: "file:///tmp/a.png", mime: "image/png", name: "x", kind: "audio" })).toBeUndefined()
    expect(parseShowMedia({ mime: "image/png", name: "x", kind: "image" })).toBeUndefined()
    expect(parseShowMedia(undefined)).toBeUndefined()
  })
})

describe("groupShellCalls", () => {
  test("groups a script's shells once it ran more than the threshold", () => {
    const shell = (index: number) => ({ tool: "shell", status: "completed" as const, shellID: `sh_${index}` })
    const read = { tool: "read", status: "completed" as const, input: { path: "a.ts" } }
    expect(groupShellCalls([shell(1), read, shell(2), shell(3)])).toMatchObject({ grouped: false })
    expect(groupShellCalls([shell(1), read, shell(2), shell(3), shell(4)])).toMatchObject({
      grouped: true,
      shells: [shell(1), shell(2), shell(3), shell(4)],
    })
    // A bash call is a shell call: the fork renders both the same way.
    expect(groupShellCalls([{ tool: "bash", status: "completed" }, shell(1), shell(2), shell(3)])).toMatchObject({
      grouped: true,
    })
  })
})

describe("webSearchProviderLabel", () => {
  test("labels known providers", () => {
    expect(webSearchProviderLabel("parallel")).toBe("Web Search via Parallel")
    expect(webSearchProviderLabel("exa")).toBe("Web Search via Exa")
    expect(webSearchProviderLabel("firecrawl")).toBe("Web Search via Firecrawl")
    expect(webSearchProviderLabel("tavily")).toBe("Web Search via Tavily")
    expect(webSearchProviderLabel("opencode")).toBe("Web Search via OpenCode")
  })

  test("labels providers dynamically", () => {
    expect(webSearchProviderLabel("other")).toBe("Web Search via Other")
  })

  for (const [name, provider] of [
    ["undefined", undefined],
    ["null", null],
    ["an object", {}],
    ["an array", []],
    ["a number", 1],
    ["an empty string", ""],
  ] as const) {
    test(`uses the generic label for ${name}`, () => {
      expect(webSearchProviderLabel(provider)).toBe("Web Search")
    })
  }
})

describe("toolDisplayMetadata", () => {
  test("returns tool metadata for non-pending states", () => {
    const metadata = { provider: "parallel", numResults: 3 }

    expect(toolDisplayMetadata({ status: "running", metadata })).toBe(metadata)
    expect(toolDisplayMetadata({ status: "completed", metadata })).toBe(metadata)
    expect(toolDisplayMetadata({ status: "error", metadata })).toBe(metadata)
  })

  test("does not expose pending or malformed metadata", () => {
    expect(toolDisplayMetadata({ status: "streaming", metadata: { provider: "exa" } })).toEqual({})
    expect(toolDisplayMetadata({ status: "completed" })).toEqual({})
    expect(toolDisplayMetadata({ status: "completed", metadata: null })).toEqual({})
    expect(toolDisplayMetadata({ status: "completed", metadata: [] })).toEqual({})
    expect(toolDisplayMetadata(undefined)).toEqual({})
  })
})

describe("parseShowGroup", () => {
  const media = (name: string) => ({
    uri: `file:///tmp/${name}.png`,
    mime: "image/png",
    name,
    kind: "image" as const,
  })

  test("parses nested groups and flattens media in document order", () => {
    const parsed = parseShowGroup({
      title: "Visual diff",
      layout: "column",
      items: [
        {
          kind: "group",
          group: {
            title: "Pair 1",
            layout: "row",
            items: [
              { kind: "media", media: media("before-1") },
              { kind: "media", media: media("after-1") },
            ],
          },
        },
        { kind: "media", media: media("summary") },
      ],
    })
    expect(parsed?.title).toBe("Visual diff")
    expect(parsed?.layout).toBe("column")
    expect(parsed ? flattenShowGroup(parsed).map((m) => m.name) : []).toEqual(["before-1", "after-1", "summary"])
  })

  test("ignores invalid or empty groups", () => {
    expect(parseShowGroup(null)).toBeUndefined()
    expect(parseShowGroup({ layout: "grid", items: [] })).toBeUndefined()
    expect(parseShowGroup({ layout: "row", items: [] })).toBeUndefined()
  })
})
