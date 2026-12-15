/** @jsxImportSource @opentui/solid */
import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { testRender } from "@opentui/solid"
import { ConfigProvider } from "../../src/config"
import { Keymap } from "../../src/context/keymap"
import { ThemeProvider } from "../../src/context/theme"
import {
  CustomVerticalSessionTabs,
  EMPTY_CUSTOM_SESSION_TAB_STATUS,
  formatRelativeAge,
  groupSessionTabs,
  openSessionDescendants,
  partitionSessionTabs,
  projectBadge,
  sessionTabChildren,
  type CustomSessionTabsController,
} from "../../src/component/custom-session-tabs"
import { SPINNER_FRAMES } from "../../src/component/spinner-frames"
import { moveSessionTab, type SessionTab } from "../../src/context/session-tabs-model"
import { emptyThemeSource } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

describe("custom session tabs model", () => {
  test("groups tabs by project in first-appearance order", () => {
    const tabs = ["a", "b", "c", "d"].map((sessionID) => ({ sessionID }))
    const project = { a: "web", b: "api", c: "web" } as Record<string, string>
    expect(groupSessionTabs(tabs, (id) => project[id]).map((tab) => tab.sessionID)).toEqual(["a", "c", "b", "d"])
  })

  test("partitions tabs into Pinned, Active, and Working sorted recent-first", () => {
    const tabs = ["old", "working", "newest", "pinned-work", "attention"].map((sessionID) => ({ sessionID }))
    const updated: Record<string, number> = {
      old: 100,
      working: 400,
      newest: 500,
      "pinned-work": 200,
      attention: 600,
    }
    const running = new Set(["working", "pinned-work"])
    const result = partitionSessionTabs({
      tabs,
      pinned: ["pinned-work"],
      isWorking: (id) => running.has(id),
      updatedAt: (id) => updated[id] ?? 0,
    })
    expect(result.pinned.map((t) => t.sessionID)).toEqual(["pinned-work"])
    expect(result.active.map((t) => t.sessionID)).toEqual(["attention", "newest", "old"])
    expect(result.working.map((t) => t.sessionID)).toEqual(["working"])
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

test("renders compact 1-line project-grouped rows with Active, collapsible Working, and Settled sections", async () => {
  const now = 1_700_000_000_000
  const reopened: string[] = []
  let searches = 0
  let adds = 0
  const controller = {
    tabs: () => [
      { sessionID: "idle", title: "Fix sidebar layout" },
      { sessionID: "busy", title: "Run full test suite" },
    ],
    current: () => "idle",
    add() {
      adds += 1
    },
    search() {
      searches += 1
    },
    select() {},
    close() {},
    move() {},
    recentlyClosed: () => [{ sessionID: "closed-1", title: "Old settled task", closedAt: now - 3_600_000 }],
    reopen: (id: string) => reopened.push(id),
    group: (id: string) => (id === "idle" ? "opencode" : "my-api"),
    branch: (id: string) => (id === "idle" ? { name: "dev", worktree: false } : { name: "wt/tests", worktree: true }),
    updatedAt: (id: string) => (id === "idle" ? now - 7 * 60_000 : now - 10_000),
    status: (id: string) =>
      id === "busy" ? { ...EMPTY_CUSTOM_SESSION_TAB_STATUS, busy: true } : EMPTY_CUSTOM_SESSION_TAB_STATUS,
  } satisfies CustomSessionTabsController

  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig({ tabs: { indicators: "status" } })}>
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <box width="100%" height="100%" flexDirection="row">
                <CustomVerticalSessionTabs controller={controller} animations={false} width={30} now={() => now} />
              </box>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 40, height: 22 },
  )

  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes("SETTLED (1)"))
    const frame = app.captureCharFrame()
    expect(frame).toContain("⌕ Search")
    expect(frame).toContain("ACTIVE")
    expect(frame).toContain("opencode")
    expect(frame).toContain("7m")
    expect(frame).toContain("Fix sidebar layout")
    expect(frame).not.toContain("⎇")
    expect(frame).toContain("▾ WORKING (1)")
    expect(frame).toContain("my-api")
    expect(frame).toContain("now")
    expect(frame).not.toContain("wt/tests")
    expect(frame).toContain(SPINNER_FRAMES[0])
    expect(frame).toContain("▸ SETTLED (1)")
    expect(frame).not.toContain("Old settled task")

    // Clicking Search and + in the top toolbar
    await app.mockMouse.click(2, 1)
    expect(searches).toBe(1)
    await app.mockMouse.click(28, 1)
    expect(adds).toBe(1)

    // Clicking SETTLED header expands it and clicking row reopens
    const settledRow = frame.split("\n").findIndex((line) => line.includes("▸ SETTLED (1)"))
    await app.mockMouse.click(3, settledRow)
    await app.waitForFrame((f) => f.includes("Old settled task"))
    const reopenedRow = app
      .captureCharFrame()
      .split("\n")
      .findIndex((line) => line.includes("Old settled task"))
    await app.mockMouse.click(3, reopenedRow)
    expect(reopened).toEqual(["closed-1"])
  } finally {
    app.renderer.destroy()
  }
})

test("expanded card shows hover close mark for idle tabs only", async () => {
  const closed: Array<string | undefined> = []
  const controller = {
    tabs: () => [
      { sessionID: "first", title: "Idle tab" },
      { sessionID: "second", title: "Running tab" },
    ],
    current: () => "first",
    add() {},
    select() {},
    close: (sessionID?: string) => closed.push(sessionID),
    move() {},
    group: () => "opencode",
    status: (sessionID: string) =>
      sessionID === "second" ? { ...EMPTY_CUSTOM_SESSION_TAB_STATUS, busy: true } : EMPTY_CUSTOM_SESSION_TAB_STATUS,
  } satisfies CustomSessionTabsController

  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig({ tabs: { indicators: "status" } })}>
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <box width="100%" height="100%" flexDirection="row">
                <CustomVerticalSessionTabs controller={controller} animations={false} width={28} />
              </box>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 40, height: 16 },
  )

  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes("Idle tab"))
    const idleRow = app
      .captureCharFrame()
      .split("\n")
      .findIndex((line) => line.includes("Idle tab"))

    await app.mockMouse.moveTo(5, idleRow)
    await app.waitForFrame((frame) => frame.split("\n")[idleRow].includes("✕"))
    const closeCol = app.captureCharFrame().split("\n")[idleRow].indexOf("✕")
    await app.mockMouse.click(closeCol, idleRow)
    expect(closed).toEqual(["first"])
  } finally {
    app.renderer.destroy()
  }
})

test("expanded card puts $ on subagent row instead of parent card", async () => {
  const controller = {
    tabs: () => [{ sessionID: "root", title: "Parent" }],
    current: () => "root",
    add() {},
    select() {},
    close() {},
    move() {},
    group: () => "opencode",
    branch: () => ({ name: "dev", worktree: false }),
    children: (sessionID: string) => (sessionID === "root" ? [{ sessionID: "child", prefix: "└─ " }] : []),
    childTitle: (sessionID: string) => (sessionID === "child" ? "Worker" : undefined),
    childShell: (sessionID: string) => sessionID === "child",
    status: () => ({ ...EMPTY_CUSTOM_SESSION_TAB_STATUS, shell: true }),
  } satisfies CustomSessionTabsController

  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig({ tabs: { indicators: "status" } })}>
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <box width="100%" height="100%" flexDirection="row">
                <CustomVerticalSessionTabs controller={controller} animations={false} width={28} />
              </box>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 40, height: 14 },
  )

  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes("Worker"))
    const rows = app.captureCharFrame().split("\n")
    const parentRow = rows.find((line) => line.includes("Parent"))!
    const childRow = rows.find((line) => line.includes("Worker"))!
    expect(parentRow).not.toContain("$")
    expect(childRow).toContain("$ └─ Worker")
  } finally {
    app.renderer.destroy()
  }
})

test("compact rail shows $ for running shell and ignores drags", async () => {
  const [items, setItems] = createSignal<SessionTab[]>([
    { sessionID: "first", title: "First session" },
    { sessionID: "second", title: "Second session" },
    { sessionID: "third", title: "Third session" },
  ])
  const [current, setCurrent] = createSignal("first")
  const [status, setStatus] = createSignal(EMPTY_CUSTOM_SESSION_TAB_STATUS)
  const [indicators, setIndicators] = createSignal<"status" | "numbers">("status")
  const [searches, setSearches] = createSignal(0)
  const controller = {
    tabs: items,
    current,
    add() {},
    select: setCurrent,
    close() {},
    move(sessionID: string, index: number) {
      setItems((items) => moveSessionTab(items, sessionID, index))
    },
    search() {
      setSearches((count) => count + 1)
    },
    detail: () => "opencode",
    status: (sessionID: string) => (sessionID === "second" ? status() : EMPTY_CUSTOM_SESSION_TAB_STATUS),
  } satisfies CustomSessionTabsController

  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig({ tabs: { indicators: "status" } })}>
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <box width="100%" height="100%" flexDirection="row">
                <CustomVerticalSessionTabs
                  controller={controller}
                  indicators={indicators()}
                  animations={false}
                  width={5}
                />
                <box flexGrow={1}>
                  <text>transcript</text>
                </box>
              </box>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 40, height: 14 },
  )

  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes("transcript"))

    setStatus({ ...EMPTY_CUSTOM_SESSION_TAB_STATUS, shell: true })
    await app.waitForFrame((frame) => frame.split("\n").some((line) => line.slice(0, 5).trim() === "$"))

    setIndicators("numbers")
    await app.waitForFrame((frame) => frame.split("\n").some((line) => line.slice(0, 5).trim() === "2"))
    setIndicators("status")
    setStatus(EMPTY_CUSTOM_SESSION_TAB_STATUS)

    await app.mockMouse.click(2, 1)
    expect(searches()).toBe(1)

    await app.mockMouse.drag(2, 3, 2, 7)
    expect(items().map((tab) => tab.sessionID)).toEqual(["first", "second", "third"])
  } finally {
    app.renderer.destroy()
  }
})
