import { describe, expect, test } from "bun:test"
import { stringWidth } from "../../src/util/string-width"
import {
  canonicalToolName,
  executeCalls,
  finiteNumber,
  flattenShowGroup,
  flattenShowGroupEntries,
  groupExecuteCalls,
  groupShellCalls,
  isStackedShowGroup,
  parseShowGroup,
  parseShowMedia,
  showGroupSlides,
  fitExecuteCallSummary,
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

describe("groupExecuteCalls", () => {
  test("folds any tool called more than 3 times into one group at its first position", () => {
    const glob = { tool: "glob", status: "completed" as const }
    const read = (i: number) => ({ tool: "read", status: "completed" as const, input: { path: `f${i}.ts` } })
    const grep = { tool: "grep", status: "completed" as const }
    const items = groupExecuteCalls([glob, read(1), read(2), grep, read(3), read(4)])
    expect(items).toEqual([
      { kind: "call", call: glob },
      { kind: "group", tool: "read", calls: [read(1), read(2), read(3), read(4)] },
      { kind: "call", call: grep },
    ])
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
    expect(parsed ? flattenShowGroupEntries(parsed).map((entry) => entry.breadcrumb) : []).toEqual([
      ["Visual diff", "Pair 1"],
      ["Visual diff", "Pair 1"],
      ["Visual diff"],
    ])
  })

  test("omits untitled groups from breadcrumb trails", () => {
    const parsed = parseShowGroup({
      layout: "column",
      items: [
        {
          kind: "group",
          group: {
            title: "Outer",
            layout: "column",
            items: [
              {
                kind: "group",
                group: { layout: "row", items: [{ kind: "media", media: media("a") }] },
              },
            ],
          },
        },
        { kind: "media", media: media("b") },
      ],
    })
    expect(parsed ? flattenShowGroupEntries(parsed).map((entry) => entry.breadcrumb) : []).toEqual([["Outer"], []])
  })

  test("parses stack and collapses stacked subgroups into combined viewer slides", () => {
    const parsed = parseShowGroup({
      title: "Gallery",
      layout: "column",
      items: [
        {
          kind: "group",
          group: {
            title: "1. Before / After",
            layout: "row",
            stack: "horizontal",
            items: [
              { kind: "media", media: media("before-1") },
              { kind: "media", media: media("after-1") },
            ],
          },
        },
        {
          kind: "group",
          group: {
            title: "2. Vertical",
            layout: "column",
            stack: "vertical",
            items: [
              { kind: "media", media: media("top-2") },
              { kind: "media", media: media("bottom-2") },
            ],
          },
        },
        {
          kind: "group",
          group: {
            title: "3. Single",
            layout: "row",
            stack: "horizontal",
            items: [{ kind: "media", media: media("only-3") }],
          },
        },
      ],
    })
    expect(parsed).toBeDefined()
    expect(parsed!.items[0]?.kind === "group" && isStackedShowGroup(parsed!.items[0].group)).toBe(true)
    expect(parsed!.items[2]?.kind === "group" && isStackedShowGroup(parsed!.items[2].group)).toBe(false)
    expect(showGroupSlides(parsed!)).toEqual([
      {
        kind: "stack",
        direction: "horizontal",
        title: "1. Before / After",
        items: [media("before-1"), media("after-1")],
        breadcrumb: ["Gallery"],
      },
      {
        kind: "stack",
        direction: "vertical",
        title: "2. Vertical",
        items: [media("top-2"), media("bottom-2")],
        breadcrumb: ["Gallery"],
      },
      {
        kind: "single",
        media: media("only-3"),
        breadcrumb: ["Gallery", "3. Single"],
      },
    ])
  })

  test("ignores invalid or empty groups", () => {
    expect(parseShowGroup(null)).toBeUndefined()
    expect(parseShowGroup({ layout: "grid", items: [] })).toBeUndefined()
    expect(parseShowGroup({ layout: "row", items: [] })).toBeUndefined()
    const invalidStack = parseShowGroup({
      layout: "row",
      stack: "diagonal",
      items: [{ kind: "media", media: media("a") }],
    })
    expect(invalidStack?.stack).toBeUndefined()
  })
})
describe("fitExecuteCallSummary", () => {
  const host = "https://raw.githubusercontent.com"
  const raw = `${host}/opencode-ai/opencode/v1.0.0/code/lib/cli/src/generate.ts`

  test.each([
    ["fits unchanged", { method: "GET", url: raw }, 120, `fetch [method=GET, url=${raw}]`],
    ["keeps host and final segment", { method: "GET", url: raw }, 71, `fetch [method=GET, url=${host}/…/generate.ts]`],
    ["keeps host when path segment does not fit", { method: "GET", url: raw }, 59, `fetch [method=GET, url=${host}/…]`],
    [
      "leaves non-HTTP schemes unchanged",
      { url: "ftp://files.example.com/a/b/c.tgz" },
      30,
      "fetch [url=ftp://files.example.com/a/b/c.tgz]",
    ],
    [
      "elides userinfo to keep the hostname",
      { url: "https://very-long-username:very-long-password@example.com/v1/items/report.json" },
      48,
      "fetch [url=https://…@example.com/…/report.json]",
    ],
    [
      "truncates competing sibling args before the hostname",
      { method: "POST", body: "x".repeat(80), url: raw },
      71,
      `fetch [method=POST, body=xxx…, url=${host}/…]`,
    ],
  ] as const)("%s", (_name, input, width, expected) => {
    expect(fitExecuteCallSummary({ tool: "fetch", status: "completed", input }, width)).toBe(expected)
  })

  test("respects terminal cell width for wide characters", () => {
    const actual = fitExecuteCallSummary(
      { tool: "fetch", status: "completed", input: { url: "https://例え.jp/ディレクトリ/サブ/ファイル.txt" } },
      34,
    )
    expect(actual).toBe("fetch [url=https://例え.jp/ディ…]")
    expect(stringWidth(actual)).toBeLessThanOrEqual(34)
  })
})
