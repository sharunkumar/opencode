import { describe, expect, test } from "bun:test"
import {
  formatRelativeAge,
  groupSessionTabs,
  openSessionDescendants,
  partitionSessionTabs,
  projectBadge,
  sessionTabChildren,
} from "../../src/component/custom-session-tabs-model"

describe("custom session tabs model", () => {
  test("groups tabs by project in first-appearance order", () => {
    const tabs = ["a", "b", "c", "d"].map((sessionID) => ({ sessionID }))
    const project = { a: "web", b: "api", c: "web" } as Record<string, string>
    expect(groupSessionTabs(tabs, (id) => project[id]).map((tab) => tab.sessionID)).toEqual(["a", "c", "b", "d"])
  })

  test("partitions tabs into Pinned, Active, Working, and Settled", () => {
    const tabs = ["old", "working", "newest", "pinned-work", "settled-1"].map((sessionID) => ({ sessionID }))
    const updated: Record<string, number> = {
      old: 100,
      working: 400,
      newest: 500,
      "pinned-work": 200,
      "settled-1": 600,
    }
    const running = new Set(["working", "pinned-work"])
    const result = partitionSessionTabs({
      tabs,
      pinned: ["pinned-work"],
      settled: ["settled-1"],
      isWorking: (id) => running.has(id),
      updatedAt: (id) => updated[id] ?? 0,
    })
    expect(result.pinned.map((t) => t.sessionID)).toEqual(["pinned-work"])
    expect(result.active.map((t) => t.sessionID)).toEqual(["newest", "old"])
    expect(result.working.map((t) => t.sessionID)).toEqual(["working"])
    expect(result.settled.map((t) => t.sessionID)).toEqual(["settled-1"])
  })

  test("filters partitioned tabs by project", () => {
    const tabs = ["a", "b", "c"].map((sessionID) => ({ sessionID }))
    const projects: Record<string, string> = { a: "opencode", b: "dotfiles", c: "opencode" }
    const result = partitionSessionTabs({
      tabs,
      pinned: ["b"],
      isWorking: () => false,
      updatedAt: () => 0,
      projectFilter: "opencode",
      projectOf: (id) => projects[id],
    })
    expect(result.pinned).toEqual([])
    expect(result.active.map((t) => t.sessionID)).toEqual(["a", "c"])
  })

  test("formats project badges and relative ages", () => {
    expect(projectBadge("my-api")).toBe("MA")
    expect(projectBadge("t3Code")).toBe("T3")
    expect(projectBadge("opencode")).toBe("OP")
    expect(projectBadge("")).toBe("··")

    const now = 1_700_000_000_000
    expect(formatRelativeAge(now - 20_000, now)).toBe("now")
    expect(formatRelativeAge(now - 7 * 60_000, now)).toBe("7m")
    expect(formatRelativeAge(now - 2 * 3_600_000, now)).toBe("2h")
    expect(formatRelativeAge(now - 3 * 86_400_000, now)).toBe("3d")
    expect(formatRelativeAge(now - 65 * 86_400_000, now)).toBe("2mo")
  })

  test("drops resolved descendants and keeps the path to an open one", () => {
    const sessions = [
      { id: "root", created: 0 },
      { id: "done", parentID: "root", created: 1 },
      { id: "parent", parentID: "root", created: 2 },
      { id: "running", parentID: "parent", created: 3 },
    ]
    const open = new Set(["running"])
    expect(
      openSessionDescendants("root", sessions, (session) => open.has(session.id)).map((session) => session.id),
    ).toEqual(["root", "parent", "running"])
  })

  test("nests session descendants in creation order", () => {
    expect(
      sessionTabChildren("root", [
        { id: "root", created: 0 },
        { id: "late", parentID: "root", created: 3 },
        { id: "early", parentID: "root", created: 1 },
        { id: "grandchild", parentID: "early", created: 2 },
      ]),
    ).toEqual([
      { sessionID: "early", prefix: "├─ " },
      { sessionID: "grandchild", prefix: "│  └─ " },
      { sessionID: "late", prefix: "└─ " },
    ])
  })
})