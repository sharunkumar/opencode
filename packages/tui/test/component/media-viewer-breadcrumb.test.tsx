/** @jsxImportSource @opentui/solid */
import { TextRenderable, type Renderable } from "@opentui/core"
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
