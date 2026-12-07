/** @jsxImportSource @opentui/solid */
import { TextAttributes } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { ConfigProvider } from "../../src/config"
import { EMPTY_SESSION_TAB_STATUS, SessionTabs, type SessionTabsController } from "../../src/component/session-tabs"
import { moveSessionTab, type SessionTab } from "../../src/context/session-tabs-model"
import { Keymap } from "../../src/context/keymap"
import { ThemeProvider } from "../../src/context/theme"
import { SPINNER_FRAMES } from "../../src/component/spinner-frames"
import { SESSION_TABS_COMPACT_WIDTH } from "../../src/ui/layout"
import { emptyThemeSource } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"

test("compact rail renders and controls session tabs", async () => {
  const [active, setActive] = createSignal("first")
  const [items, setItems] = createSignal<SessionTab[]>([
    { sessionID: "first", title: "First session" },
    { sessionID: "second", title: "Second session" },
    { sessionID: "third", title: "Third session" },
  ])
  const [status, setStatus] = createSignal(EMPTY_SESSION_TAB_STATUS)
  const [indicators, setIndicators] = createSignal<"status" | "numbers">("status")
  const [searches, setSearches] = createSignal(0)
  const controller = {
    tabs: items,
    current: active,
    add() {},
    search: () => setSearches((value) => value + 1),
    select: setActive,
    close() {},
    move(sessionID: string, index: number) {
      setItems((items) => moveSessionTab(items, sessionID, index))
    },
    detail: () => "project-alpha",
    status: (sessionID: string) => (sessionID === "second" ? status() : EMPTY_SESSION_TAB_STATUS),
  } satisfies SessionTabsController
  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig({ tabs: { indicators: "status" } })}>
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <box width="100%" height="100%" flexDirection="row">
                <SessionTabs
                  controller={controller}
                  orientation="vertical"
                  animations={false}
                  indicators={indicators()}
                  width={SESSION_TABS_COMPACT_WIDTH}
                />
                <text>transcript</text>
              </box>
            </ThemeProvider>
          </Keymap.Provider>
        </ConfigProvider>
      </TestTuiContexts>
    ),
    { width: 80, height: 24, targetFps: 60 },
  )

  try {
    app.renderer.start()
    await app.waitForFrame((frame) => frame.includes("  F  ") && frame.includes("  S  "))
    expect(
      app
        .captureCharFrame()
        .split("\n")
        .slice(0, 11)
        .map((line) => line.slice(0, 5)),
    ).toEqual(["▄▄▄▄▄", "  ⌕  ", "▄▄▄▄▄", "  F  ", "▀▀▀▀▀", "  S  ", "     ", "  T  ", "     ", "  +  ", "     "])
    expect(app.captureCharFrame().split("\n")[0].indexOf("transcript")).toBe(5)
    expect(app.captureCharFrame()).not.toContain("First session")
    expect(
      app.captureSpans().lines[3].spans.find((span) => span.text.trim() === "F")!.attributes & TextAttributes.BOLD,
    ).toBe(TextAttributes.BOLD)

    setStatus({ ...EMPTY_SESSION_TAB_STATUS, busy: true })
    await app.waitForFrame((frame) => frame.split("\n")[5].slice(0, 5).trim() === SPINNER_FRAMES[0])
    setStatus({ ...EMPTY_SESSION_TAB_STATUS, busy: true, attention: "question" })
    await app.waitForFrame((frame) => frame.split("\n")[5].slice(0, 5).trim() === "?")

    setStatus({ ...EMPTY_SESSION_TAB_STATUS, shell: true })
    await app.waitForFrame((frame) => frame.split("\n")[5].slice(0, 5).trim() === "$")

    setIndicators("numbers")
    await app.waitForFrame((frame) => frame.split("\n")[5].slice(0, 5).trim() === "2")
    expect([3, 5, 7].map((row) => app.captureCharFrame().split("\n")[row].slice(0, 5).trim())).toEqual(["1", "2", "3"])
    setIndicators("status")
    setStatus(EMPTY_SESSION_TAB_STATUS)

    await app.mockMouse.moveTo(2, 5)
    await app.waitForFrame((frame) => frame.includes("Second session") && frame.includes("project-alpha"))
    expect(active()).toBe("first")
    await app.mockMouse.moveTo(10, 0)
    await app.waitForFrame((frame) => !frame.includes("Second session"))

    await app.mockMouse.click(2, 1)
    expect(searches()).toBe(1)
    // The fork groups vertical tabs by project, so dragging does not reorder them.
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
      sessionID === "second" ? { ...EMPTY_SESSION_TAB_STATUS, busy: true } : EMPTY_SESSION_TAB_STATUS,
  } satisfies SessionTabsController
  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig({ tabs: { indicators: "status" } })}>
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <box width="100%" height="100%" flexDirection="row">
                <SessionTabs controller={controller} orientation="vertical" animations={false} width={24} />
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
    // A running tab keeps its spinner on hover, so it has no close mark.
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
    status: () => EMPTY_SESSION_TAB_STATUS,
  } satisfies SessionTabsController
  const app = await testRender(
    () => (
      <TestTuiContexts>
        <ConfigProvider config={createTuiResolvedConfig({ tabs: { indicators: "status" } })}>
          <Keymap.Provider>
            <ThemeProvider mode="dark" source={emptyThemeSource}>
              <box width="100%" height="100%" flexDirection="row">
                <SessionTabs controller={controller} orientation="vertical" animations={false} width={24} />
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
