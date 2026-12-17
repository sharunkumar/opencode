import { describe, expect, test } from "bun:test"
import { latestReasoningTitle, reasoningSummary } from "../../../src/context/thinking"

describe("reasoningSummary", () => {
  test("extracts a leading summary title and leaves markdown body", () => {
    expect(reasoningSummary("**Continuing Quality Review**\n\nDetails.\n\n**Next section**\n\nMore.")).toEqual({
      title: "Continuing Quality Review",
      body: "Details.\n\n**Next section**\n\nMore.",
    })
  })

  test("extracts a completed title before its streamed body arrives", () => {
    expect(reasoningSummary("**Continuing Quality Review**")).toEqual({
      title: "Continuing Quality Review",
      body: "",
    })
  })

  test("preserves markdown-significant indentation in the extracted body", () => {
    expect(reasoningSummary("**Continuing Quality Review**\n\n    const value = true\n")).toEqual({
      title: "Continuing Quality Review",
      body: "    const value = true",
    })
  })

  test("does not consume ordinary leading bold content", () => {
    expect(reasoningSummary("**Important:** keep this in the body.")).toEqual({
      title: null,
      body: "**Important:** keep this in the body.",
    })
  })

  test("leaves content without a leading title in its body", () => {
    expect(reasoningSummary("Details only.")).toEqual({ title: null, body: "Details only." })
  })
})

describe("latestReasoningTitle", () => {
  test("returns the last standalone bold section header across multi-section thoughts", () => {
    expect(
      latestReasoningTitle(
        "**Discovering GitHub Enterprise**\n\nFirst details.\n\n**Refining Schema**\n\nMore.\n\n**Returning Fresh Diff Data**\n\nFinal.",
      ),
    ).toBe("Returning Fresh Diff Data")
  })

  test("holds the previous header while the next header is mid-stream", () => {
    expect(latestReasoningTitle("**Discovering GitHub Enterprise**\n\nBody.\n\n**Refining")).toBe(
      "Discovering GitHub Enterprise",
    )
  })

  test("ignores bold lines inside fenced code blocks and inline bold", () => {
    expect(
      latestReasoningTitle("**Real Header**\n\n```md\n**Fake Code Header**\n```\n\n**Important:** keep inline."),
    ).toBe("Real Header")
  })
})
