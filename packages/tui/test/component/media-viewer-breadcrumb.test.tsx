/** @jsxImportSource @opentui/solid */
import { ImageRenderable, TextRenderable, type Renderable } from "@opentui/core"
import { expect, test } from "bun:test"
import { descendants, image, renderMedia } from "../fixture/media"

function texts(node: Renderable | undefined) {
  return (node ? descendants(node) : []).flatMap((child) => (child instanceof TextRenderable ? [child.plainText] : []))
}

test("shows the show_group breadcrumb in the viewer and updates it while navigating", async () => {
  await using viewer = await renderMedia(() => null)
  viewer.app.resize(100, 30)
  const root = "PR #8596 review comments — baseline vs branch screenshots"
  const first = { ...image("before", { name: "baseline" }), breadcrumb: [root, "Comment 1 — ASRS Summary card"] }
  const second = { ...image("after", { name: "branch" }), breadcrumb: [root, "Comment 2 — Settings card"] }
  viewer.media().openViewer([first, second], 0)

  await viewer.until(() => texts(viewer.find("media-viewer-breadcrumb")).join(" ").includes("Comment 1"))
  expect(texts(viewer.find("media-viewer-breadcrumb")).join("\n")).toBe(`${root} › Comment 1 — ASRS Summary card`)
  const frame = viewer.frame()
  const lines = frame.split("\n")
  const breadcrumbLine = lines.findIndex((line) => line.includes("Comment 1"))
  const nameLine = lines.findIndex((line) => line.trimStart().startsWith("baseline"))
  expect(breadcrumbLine).toBeGreaterThanOrEqual(0)
  expect(nameLine).toBeGreaterThan(breadcrumbLine)
  expect(frame).toContain("1 of 2")

  await viewer.press("]")
  await viewer.until(() => texts(viewer.find("media-viewer-breadcrumb")).join(" ").includes("Comment 2"))
  expect(texts(viewer.find("media-viewer-breadcrumb")).join("\n")).toBe(`${root} › Comment 2 — Settings card`)
  expect(viewer.frame()).toContain("branch")
  expect(viewer.frame()).toContain("2 of 2")
})

test("omits the breadcrumb when the viewer has no show_group hierarchy", async () => {
  await using viewer = await renderMedia(() => null)
  viewer.media().openViewer([image("plain", { name: "plain" })], 0)
  await viewer.until(() => texts(viewer.find("media-viewer")).join(" ").includes("plain"))
  expect(viewer.find("media-viewer-breadcrumb")).toBeUndefined()
})

test("renders stacked images side-by-side or vertically with synced zoom and direction flip", async () => {
  await using viewer = await renderMedia(() => null)
  viewer.app.resize(120, 34)
  const before = image("before", { name: "Before (prod)" })
  const after = image("after", { name: "After (branch)" })
  const pair1 = {
    ...before,
    id: "stack-1",
    name: "1. Main Grid — Before / After (0/2)",
    breadcrumb: ["Full Gallery"],
    stack: { direction: "horizontal" as const, items: [before, after] },
  }
  const pair2 = {
    ...before,
    id: "stack-2",
    name: "2. Settings Drawer",
    breadcrumb: ["Full Gallery"],
    stack: { direction: "vertical" as const, items: [image("top", { name: "Top" }), image("bot", { name: "Bottom" })] },
  }

  viewer.media().openViewer([pair1, pair2], 0)

  const stageImages = () =>
    descendants(viewer.find("media-viewer-stage")!).filter((node) => node instanceof ImageRenderable)
  await viewer.until(() => stageImages().length === 2 && stageImages().every((node) => node.crop !== undefined))

  const frame = viewer.frame()
  expect(frame).toContain("Full Gallery")
  expect(frame).toContain("1. Main Grid — Before / After (0/2)")
  expect(frame).toContain("Before (prod)")
  expect(frame).toContain("After (branch)")
  expect(frame).toContain("1 of 2")

  const pane0 = viewer.find("media-viewer-stack-pane-0")!
  const pane1 = viewer.find("media-viewer-stack-pane-1")!
  expect(pane0.y).toBe(pane1.y)
  expect(pane1.x).toBeGreaterThan(pane0.x)

  // Zooming crops both panes in sync.
  const initialCrop = stageImages()[0]!.crop!
  await viewer.press("+")
  await viewer.press("+")
  await viewer.until(() => stageImages().every((node) => (node.crop?.width ?? 96) < initialCrop.width))
  expect(stageImages()[0]!.crop).toEqual(stageImages()[1]!.crop)

  // Pressing s flips horizontal -> vertical and resets zoom.
  await viewer.press("s")
  await viewer.until(() => viewer.find("media-viewer-stack-pane-1")!.y > viewer.find("media-viewer-stack-pane-0")!.y)
  expect(viewer.find("media-viewer-stack-pane-0")!.x).toBe(viewer.find("media-viewer-stack-pane-1")!.x)
  expect(viewer.frame()).toContain("Stacked vertical")
  expect(stageImages()[0]!.crop?.width).toBe(96)

  // Details panel reports stacked count and direction, and c copies both paths.
  await viewer.press("i")
  await viewer.until(() => texts(viewer.find("media-viewer-info")).join(" ").includes("2 images · vertical"))
  await viewer.press("c")
  await viewer.until(() => viewer.copied.length === 1)
  expect(viewer.copied[0]!.split("\n")).toHaveLength(2)
  viewer.toast().dismiss()

  // Navigating to slide 2 shows the vertical stack with its own captions.
  await viewer.press("]")
  await viewer.until(() => texts(viewer.find("media-viewer")).join(" ").includes("2. Settings Drawer"))
  expect(viewer.frame()).toContain("2 of 2")
  expect(viewer.frame()).toContain("Top")
  expect(viewer.frame()).toContain("Bottom")
  expect(viewer.find("media-viewer-stack-pane-1")!.y).toBeGreaterThan(viewer.find("media-viewer-stack-pane-0")!.y)
})
