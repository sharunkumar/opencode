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
  groupSessionTabs,
  openSessionDescendants,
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
    await app.waitForFrame((frame) => frame.split("\n")[5].slice(0, 5).trim() === "$")

    setIndicators("numbers")
    await app.waitForFrame((frame) => frame.split("\n")[5].slice(0, 5).trim() === "2")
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

test("expanded rail turns a hovered idle tab's bullet into a close mark", async () => {
  const closed: Array<string | undefined> = []
  const selected: string[] = []
  const controller = {
    tabs: () => [
      { sessionID: "first", title: "First" },
      { sessionID: "second", title: "Second" },
    ],
    current: () => "first",
    add() {},
    select: (sessionID: string) => selected.push(sessionID),
    close: (sessionID?: string) => closed.push(sessionID),
    move() {},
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
                <CustomVerticalSessionTabs controller={controller} animations={false} width={24} />
              </box>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 40, height: 10 },
  )
  const marker = (row: number) => app.captureCharFrame().split("\n")[row].slice(0, 3)

  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes("Second"))
    expect(marker(1)).toBe(" • ")

    await app.mockMouse.moveTo(10, 1)
    await app.waitForFrame(() => marker(1) === " ✕ ")

    await app.mockMouse.moveTo(10, 3)
    await app.waitForFrame(() => marker(1) === " • ")
    expect(marker(3)).toBe(` ${SPINNER_FRAMES[0]} `)
    await app.mockMouse.click(1, 3)
    expect(closed).toEqual([])

    await app.mockMouse.moveTo(1, 1)
    await app.waitForFrame(() => marker(1) === " ✕ ")
    await app.mockMouse.click(1, 1)
    expect(closed).toEqual(["first"])
    expect(selected).toEqual(["second"])
  } finally {
    app.renderer.destroy()
  }
})

test("expanded rail wraps long titles and ignores drags", async () => {
  const [items, setItems] = createSignal<SessionTab[]>([
    { sessionID: "first", title: "Short" },
    { sessionID: "second", title: "alpha bravo charlie delta echo foxtrot golf hotel india juliet" },
    { sessionID: "third", title: "Third" },
  ])
  const controller = {
    tabs: items,
    current: () => "first",
    add() {},
    select() {},
    close() {},
    move(sessionID: string, index: number) {
      setItems((items) => moveSessionTab(items, sessionID, index))
    },
    detail: () => "project",
    status: () => EMPTY_CUSTOM_SESSION_TAB_STATUS,
  } satisfies CustomSessionTabsController
  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig({ tabs: { indicators: "status" } })}>
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <box width="100%" height="100%" flexDirection="row">
                <CustomVerticalSessionTabs controller={controller} animations={false} width={24} />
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
    await app.waitForFrame((frame) => frame.includes("Third"))
    const rows = app.captureCharFrame().split("\n")
    expect(rows[4]).toContain("alpha bravo charlie")
    expect(rows[5]).toContain("delta echo foxtrot")
    expect(rows[6]).toContain("golf hotel india")
    expect(rows[7]).toContain("juliet")
    expect(rows[8]).toContain("project")
    expect(rows[10]).toContain("Third")

    await app.mockMouse.drag(2, 10, 2, 1)
    expect(items().map((tab) => tab.sessionID)).toEqual(["first", "second", "third"])
  } finally {
    app.renderer.destroy()
  }
})

test("expanded rail puts $ on subagent row instead of parent tab", async () => {
  const controller = {
    tabs: () => [{ sessionID: "root", title: "Parent" }],
    current: () => "root",
    add() {},
    select() {},
    close() {},
    move() {},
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
                <CustomVerticalSessionTabs controller={controller} animations={false} width={24} />
              </box>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 40, height: 8 },
  )

  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes("Worker"))
    const rows = app.captureCharFrame().split("\n")
    expect(rows[1].slice(0, 3)).toBe(" • ")
    expect(rows[2].slice(0, 3)).toBe(" $ ")
    expect(rows[2]).toContain("└─ Worker")
  } finally {
    app.renderer.destroy()
  }
})
