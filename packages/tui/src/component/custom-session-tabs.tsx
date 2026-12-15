import {
  BoxRenderable,
  CliRenderEvents,
  RGBA,
  ScrollBoxRenderable,
  TextAttributes,
  type MouseEvent,
} from "@opentui/core"
import { For, Index, Show, createComputed, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { Portal, useRenderer } from "@opentui/solid"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import { useConfig } from "../config"
import { useSessionTabs } from "../context/session-tabs"
import { useData } from "../context/data"
import { useClipboard } from "../context/clipboard"
import { useTheme } from "../context/theme"
import { useStorageOptional } from "../context/storage"
import {
  NEW_SESSION_TAB_TITLE,
  sessionTabComplete,
  sessionTabDetail,
  sessionTabNumberLabel,
  type SessionTab,
} from "../context/session-tabs-model"
import { createAnimatable, tween } from "../ui/animation"
import { Locale } from "../util/locale"
import { TabPulse, unreadGlowIntensity } from "./tab-pulse"
import { tint } from "../theme/color"
import { providerColor } from "../theme/provider-color"
import { SESSION_SIDEBAR_WIDTH, SESSION_TABS_COMPACT_BREAKPOINT } from "../ui/layout"
import { projectName } from "../util/project"
import { stringWidth } from "../util/string-width"
import { useDialog } from "../ui/dialog"
import { useToast } from "../ui/toast"
import { DialogSessionRename } from "./dialog-session-rename"
import { Keymap } from "../context/keymap"
import "./spinner-renderable"
import { SessionTabsRailControls, SessionTabHalfRow } from "./session-tabs-rail"
import "./title-shimmer"
import {
  createTabMarquee,
  EMPTY_SESSION_TAB_STATUS,
  TAB_SPINNERS,
  TAB_UNREAD_MARKERS,
  type SessionTabsController,
  type SessionTabsStatus,
  type TabSpinner,
  type TabUnreadMarker,
} from "./session-tabs"
import {
  formatRelativeAge,
  groupSessionTabs,
  openSessionDescendants,
  partitionSessionTabs,
  projectBadge,
  sessionTabChildren,
  type SessionTabChild,
  type SessionTabSections,
} from "./custom-session-tabs-model"

export {
  formatRelativeAge,
  groupSessionTabs,
  openSessionDescendants,
  partitionSessionTabs,
  projectBadge,
  sessionTabChildren,
  type SessionTabChild,
  type SessionTabSections,
}

const CONTEXT_MENU_WIDTH = 20
const MIDDLE_MOUSE_BUTTON = 1
const RIGHT_MOUSE_BUTTON = 2
const AGE_TICK_MS = 30_000

type TabContextMenuState = {
  x: number
  y: number
  sessionID?: string
  title?: string
}

type CustomTabsPrefs = {
  pinned: string[]
  settled: string[]
}

type ContextController = ReturnType<typeof useSessionTabs>

export type CustomSessionTabsStatus = SessionTabsStatus & {
  shell?: boolean
}

export const EMPTY_CUSTOM_SESSION_TAB_STATUS: CustomSessionTabsStatus = {
  ...EMPTY_SESSION_TAB_STATUS,
  shell: false,
}

export type CustomSessionTabsController = Omit<SessionTabsController, "status"> & {
  group?: (sessionID: string) => string | undefined
  branch?: (sessionID: string) => { name?: string; worktree?: boolean } | undefined
  updatedAt?: (sessionID: string) => number | undefined
  children?: (sessionID: string) => SessionTabChild[]
  viewing?: ContextController["viewing"]
  selectChild?: ContextController["selectChild"]
  childTitle?: (sessionID: string) => string | undefined
  childShell?: (sessionID: string) => boolean
  status(sessionID: string): CustomSessionTabsStatus
}

const glowTextColor = (base: RGBA, glow: RGBA, index: number, width: number, level = 1) =>
  tint(base, glow, 0.12 * unreadGlowIntensity(index, width) * level)

function tabFeedbackColor(status: CustomSessionTabsStatus, theme: ReturnType<typeof useTheme>) {
  if (status.attention) return theme.hue.accent[200]
  if (status.unread === "error") return theme.text.feedback.error.base
  return undefined
}

function TabIndicator(props: {
  status: CustomSessionTabsStatus
  label: string
  idleLabel?: string
  width: number
  centered?: boolean
  color: RGBA
  unreadColor: RGBA
  backgroundColor: RGBA
  flashColor: RGBA
  animations: boolean
  numbers: boolean
  selected?: boolean
  spinner?: TabSpinner
  unreadMarker?: TabUnreadMarker
  attributes?: number
}) {
  const runs = () => props.status.busy && !props.status.attention
  const pending = createMemo(() => props.status.busy || Boolean(props.status.attention))
  const unread = createMemo(() => Boolean(props.status.unread) && !pending())
  const unreadColor = createMemo<RGBA>((previous) => (unread() ? props.unreadColor : previous), props.unreadColor)
  const fade = createAnimatable(
    { opacity: unread() ? 1 : 0 },
    { enabled: () => props.animations, transition: tween({ duration: 0.18 }) },
  )
  createComputed(() => {
    if (unread()) return fade.jump({ opacity: 1 })
    if (pending()) return fade.jump({ opacity: 0 })
    fade.animate({ opacity: 0 })
  })
  const fading = () => !props.status.unread && fade.value().opacity > 0
  const color = () => {
    if (props.numbers || props.selected) return props.color
    if (unread()) return props.unreadColor
    if (!fading()) return props.color
    const opacity = fade.value().opacity
    const flash = Math.max(0, 1 - Math.abs(opacity - 0.8) / 0.2)
    return tint(props.backgroundColor, tint(unreadColor(), props.flashColor, flash * 0.3), Math.min(1, opacity / 0.8))
  }
  const spinner = () => TAB_SPINNERS[props.spinner ?? "dots"]
  const label = () => {
    if (props.numbers) return props.label
    if (props.status.attention === "permission") return "!"
    if (props.status.attention === "question") return "?"
    if (runs()) return spinner().frames[0]
    if (props.label === "+") return "+"
    if (props.status.unread || fading()) return TAB_UNREAD_MARKERS[props.unreadMarker ?? "small-dot"]
    if (props.status.shell) return "$"
    return props.idleLabel ?? ""
  }
  return (
    <box
      width={props.width}
      height={1}
      flexShrink={0}
      flexDirection="row"
      justifyContent={props.centered ? "center" : "flex-end"}
    >
      <Show
        when={runs() && props.animations && !props.numbers}
        fallback={
          <text fg={color()} selectable={false} attributes={props.attributes}>
            {label()}
          </text>
        }
      >
        <spinner frames={spinner().frames} interval={spinner().interval} color={props.color} />
      </Show>
    </box>
  )
}

function createGlowLevel(dimmed: () => boolean, animations: () => boolean) {
  const motion = createAnimatable(
    { level: dimmed() ? 0.7 : 1 },
    { enabled: animations, transition: tween({ duration: 0.2 }) },
  )
  createEffect(() => motion.animate({ level: dimmed() ? 0.7 : 1 }))
  return () => motion.value().level
}

function createNumberIgnition(runs: () => boolean, prompt: () => number, animations: () => boolean) {
  const ignition = createAnimatable({ level: 0 }, { enabled: animations, transition: tween({ duration: 0.7 }) })
  let wasRunning = runs()
  let promptPulse = prompt()
  createEffect(() => {
    const running = runs()
    const nextPromptPulse = prompt()
    if (running !== wasRunning || nextPromptPulse !== promptPulse) {
      ignition.jump({ level: 0.85 })
      ignition.animate({ level: 0 })
    }
    wasRunning = running
    promptPulse = nextPromptPulse
  })
  return ignition
}

function TabContextMenu(props: {
  state: TabContextMenuState
  tabs: CustomSessionTabsController
  pinned: boolean
  settled: boolean
  onTogglePin: (sessionID: string) => void
  onToggleSettle: (sessionID: string) => void
  onCloseTab: (sessionID: string) => void
  onClose: () => void
}) {
  const dimensions = useTerminalDimensions()
  const theme = useTheme()
  const background = () => theme.background.raised.base
  const actionHovered = () => theme.background.raised.high
  const dialog = useDialog()
  const clipboard = useClipboard()
  const toast = useToast()
  onCleanup(Keymap.use().mode.push("menu"))
  Keymap.createLayer(() => ({
    mode: "menu",
    commands: [{ bind: "escape,ctrl+c", title: "Close tab menu", group: "Tabs", run: props.onClose }],
  }))
  const actions = createMemo<Array<{ title: string; run?: () => void }>>(() => {
    const sessionID = props.state.sessionID
    const title = props.state.title
    const closed = (props.tabs.recentlyClosed?.() ?? []).slice(0, 10)
    return [
      ...(sessionID
        ? [
            {
              title: props.pinned ? "Unpin" : "Pin",
              run: () => props.onTogglePin(sessionID),
            },
            {
              title: props.settled ? "Move to Threads" : "Settle",
              run: () => props.onToggleSettle(sessionID),
            },
          ]
        : []),
      ...(sessionID && props.tabs.add ? [{ title: NEW_SESSION_TAB_TITLE, run: () => props.tabs.add?.() }] : []),
      ...(sessionID
        ? [
            {
              title: "Rename",
              run: () =>
                props.tabs.rename ? props.tabs.rename(sessionID) : DialogSessionRename.show(dialog, sessionID, title),
            },
            {
              title: "Copy session ID",
              run: () =>
                void clipboard
                  .write(sessionID)
                  .then(() => toast.show({ message: "Session ID copied to clipboard", variant: "info" }))
                  .catch(toast.error),
            },
            { title: "Close", run: () => props.onCloseTab(sessionID) },
          ]
        : []),
      ...(!sessionID && props.tabs.reopen
        ? [
            { title: "Settled tabs" },
            ...closed.map((tab) => ({
              title: tab.title || "Untitled session",
              run: () => props.tabs.reopen?.(tab.sessionID),
            })),
            ...(closed.length === 0 ? [{ title: "No settled tabs" }] : []),
          ]
        : []),
    ]
  })
  const [selected, setSelected] = createSignal<number>()
  const width = () =>
    Math.min(
      dimensions().width,
      Math.max(CONTEXT_MENU_WIDTH, ...actions().map((action) => Math.min(50, stringWidth(action.title) + 2))),
    )
  const height = () => Math.min(actions().length, dimensions().height)
  const top = () => Math.max(0, Math.min(props.state.y + 1, dimensions().height - height()))
  const left = () => Math.max(0, Math.min(props.state.x, dimensions().width - width()))
  const run = (index: number) => {
    const action = actions()[index]
    if (!action?.run) return
    props.onClose()
    action.run()
  }

  return (
    <Portal
      ref={(container) => {
        if (!(container instanceof BoxRenderable)) return
        container.position = "absolute"
        container.left = 0
        container.top = 0
        container.zIndex = 2500
      }}
    >
      <box
        position="absolute"
        left={0}
        top={0}
        width={dimensions().width}
        height={dimensions().height}
        zIndex={2500}
        onMouseDown={(event) => {
          props.onClose()
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        <scrollbox
          position="absolute"
          left={left()}
          top={top()}
          height={height()}
          width={width()}
          scrollX={false}
          scrollbarOptions={{ visible: false }}
          backgroundColor={background()}
          onMouseDown={(event) => {
            if (event.button === RIGHT_MOUSE_BUTTON) props.onClose()
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          <For each={actions()}>
            {(action, index) => (
              <box
                width="100%"
                paddingLeft={1}
                paddingRight={1}
                height={1}
                flexShrink={0}
                backgroundColor={action.run && selected() === index() ? actionHovered() : undefined}
                onMouseOver={() => setSelected(action.run ? index() : undefined)}
                onMouseOut={() => setSelected(undefined)}
                onMouseUp={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  if (event.button === RIGHT_MOUSE_BUTTON) return
                  run(index())
                }}
              >
                <text fg={action.run ? theme.text.base : theme.text.muted} selectable={false} truncate>
                  {action.title}
                </text>
              </box>
            )}
          </For>
        </scrollbox>
      </box>
    </Portal>
  )
}

function createPrefs() {
  const storage = useStorageOptional()
  if (storage) {
    const [store, update] = storage.store<CustomTabsPrefs>("custom-tabs", {
      initial: { pinned: [], settled: [] },
      perServer: true,
    })
    return {
      pinned: () => store.pinned ?? [],
      settled: () => store.settled ?? [],
      togglePin(sessionID: string) {
        void update((draft) => {
          draft.pinned ??= []
          draft.settled ??= []
          const i = draft.pinned.indexOf(sessionID)
          if (i >= 0) {
            draft.pinned.splice(i, 1)
            return
          }
          const s = draft.settled.indexOf(sessionID)
          if (s >= 0) draft.settled.splice(s, 1)
          draft.pinned.push(sessionID)
        })
      },
      settle(sessionID: string) {
        void update((draft) => {
          draft.pinned ??= []
          draft.settled ??= []
          const p = draft.pinned.indexOf(sessionID)
          if (p >= 0) draft.pinned.splice(p, 1)
          if (!draft.settled.includes(sessionID)) draft.settled.unshift(sessionID)
        })
      },
      unsettle(sessionID: string) {
        void update((draft) => {
          draft.settled ??= []
          const s = draft.settled.indexOf(sessionID)
          if (s >= 0) draft.settled.splice(s, 1)
        })
      },
    }
  }

  const [pinned, setPinned] = createSignal<string[]>([])
  const [settled, setSettled] = createSignal<string[]>([])
  return {
    pinned,
    settled,
    togglePin(sessionID: string) {
      if (pinned().includes(sessionID)) {
        setPinned((list) => list.filter((id) => id !== sessionID))
        return
      }
      setSettled((list) => list.filter((id) => id !== sessionID))
      setPinned((list) => [...list, sessionID])
    },
    settle(sessionID: string) {
      setPinned((list) => list.filter((id) => id !== sessionID))
      setSettled((list) => (list.includes(sessionID) ? list : [sessionID, ...list]))
    },
    unsettle(sessionID: string) {
      setSettled((list) => list.filter((id) => id !== sessionID))
    },
  }
}

export function CustomVerticalSessionTabs(
  props: {
    controller?: CustomSessionTabsController
    animations?: boolean
    spinner?: TabSpinner
    unreadMarker?: TabUnreadMarker
    indicators?: "status" | "numbers"
    width?: number
    now?: () => number
  } = {},
) {
  const tabs: CustomSessionTabsController = props.controller ?? useSessionTabs()
  const data = props.controller ? undefined : useData()
  const keymap = Keymap.use()
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  const theme = useTheme()
  const background = () => theme.background.raised.base
  const actionSelected = () => theme.background.action.primary.selected
  const actionHovered = () => theme.background.raised.high
  const base = useTheme()
  const config = useConfig().data
  const numbers = () => (props.indicators ?? config.tabs.indicators) === "numbers"
  const animations = () => props.animations ?? config.animations ?? true
  const width = () => props.width ?? SESSION_SIDEBAR_WIDTH
  const compact = createMemo(() => width() < SESSION_TABS_COMPACT_BREAKPOINT)
  const tooltipWidth = () => Math.min(54, dimensions().width - width())
  const unreadColor = () => theme.hue.accent[200]
  const activeNumber = () => theme.hue.interactive[200]
  const idleNumber = () => tint(theme.text.formfield.base, background(), 0.55)

  const prefs = createPrefs()
  const [projectFilter, setProjectFilter] = createSignal<string>()
  const [filterOpen, setFilterOpen] = createSignal(false)
  const [searchHovered, setSearchHovered] = createSignal(false)
  const [filterHovered, setFilterHovered] = createSignal(false)
  const [addHovered, setAddHovered] = createSignal(false)
  const [now, setNow] = createSignal(props.now ? props.now() : Date.now())
  if (!props.now) {
    const timer = setInterval(() => setNow(Date.now()), AGE_TICK_MS)
    onCleanup(() => clearInterval(timer))
  }
  const currentNow = () => (props.now ? props.now() : now())

  const marquee = createTabMarquee(animations)
  const hovered = marquee.hovered
  createEffect(() => {
    compact()
    untrack(marquee.reset)
  })
  const [hoverY, setHoverY] = createSignal(0)
  const [scrollTop, setScrollTop] = createSignal(0)
  const [dragging, setDragging] = createSignal<string>()
  const [contextMenu, setContextMenu] = createSignal<TabContextMenuState>()

  const group = (sessionID: string) => {
    const fixture = tabs.group?.(sessionID)
    if (fixture !== undefined) return fixture
    const session = data?.session.get(sessionID)
    return session ? projectName(data?.project.get(session.projectID), session.location.directory) : undefined
  }
  const detail = (sessionID: string) => {
    const fixture = tabs.detail?.(sessionID)
    if (fixture !== undefined) return fixture
    const session = data?.session.get(sessionID)
    const project = session ? data?.project.get(session.projectID) : undefined
    const vcs = session ? data?.location.vcs.info(session.location) : undefined
    const location = session ? data?.location.info(session.location) : undefined
    return sessionTabDetail(
      projectName(project, session?.location.directory) ?? "",
      vcs?.branch.current,
      vcs?.branch.default,
      !!location && location.project.directory !== location.project.canonical,
    )
  }
  const updatedAt = (sessionID: string) => {
    const fixture = tabs.updatedAt?.(sessionID)
    if (fixture !== undefined) return fixture
    const session = data?.session.get(sessionID)
    return session?.time.updated ?? session?.time.created ?? 0
  }
  const hasRunningShell = (sessionID: string) => {
    const fixture = tabs.childShell?.(sessionID)
    if (fixture !== undefined) return fixture
    return data?.shell.listBySession(sessionID).some((shell) => shell.status === "running") ?? false
  }
  const children = (sessionID: string) => {
    const fixture = tabs.children?.(sessionID)
    if (fixture) return fixture
    const listed =
      data?.session
        .family(sessionID)
        .flatMap((id) => data.session.get(id) ?? [])
        .map((session) => ({ id: session.id, parentID: session.parentID, created: session.time.created })) ?? []
    const viewing = tabs.viewing?.()
    return sessionTabChildren(
      sessionID,
      openSessionDescendants(sessionID, listed, (session) => {
        if (session.id === viewing) return true
        if (!data) return false
        if (data.session.status(session.id) === "running") return true
        if (data.session.pending.list(session.id).some((item) => item.type !== "synthetic")) return true
        if (hasRunningShell(session.id)) return true
        if ((data.session.permission.list(session.id)?.length ?? 0) > 0) return true
        return (data.session.form.list(session.id)?.length ?? 0) > 0
      }),
    )
  }

  const newTab = () => tabs.newTab?.() ?? false
  const activeID = createMemo(() => (newTab() ? undefined : tabs.current()))
  const rawItems = () => tabs.tabs()

  const statuses = createMemo(
    () =>
      new Map(
        rawItems().map((tab) => {
          const status = tabs.status(tab.sessionID)
          return [
            tab.sessionID,
            {
              ...status,
              complete: sessionTabComplete(status.unread, status.busy),
              runs: status.busy && !status.attention,
              glows: Boolean(
                status.attention || (tab.sessionID !== activeID() && !status.busy && status.unread !== undefined),
              ),
            },
          ] as const
        }),
      ),
  )
  const itemStatus = (tab: SessionTab) => statuses().get(tab.sessionID)!

  const availableProjects = createMemo(() => {
    const seen = new Set<string>()
    const list: string[] = []
    for (const tab of rawItems()) {
      const name = group(tab.sessionID)
      if (!name || seen.has(name)) continue
      seen.add(name)
      list.push(name)
    }
    return list
  })

  createEffect(() => {
    const active = projectFilter()
    if (active && !availableProjects().includes(active)) setProjectFilter(undefined)
  })

  const isWorking = (sessionID: string) => {
    const s = statuses().get(sessionID)
    if (!s) return false
    return Boolean(s.runs || (s.shell && !s.attention))
  }

  // Automatically bring a settled thread back to Threads if it starts working again.
  createEffect(() => {
    for (const id of prefs.settled()) {
      if (isWorking(id)) prefs.unsettle(id)
    }
  })

  const sections = createMemo(() =>
    partitionSessionTabs({
      tabs: rawItems(),
      pinned: prefs.pinned(),
      settled: prefs.settled(),
      isWorking,
      updatedAt,
      projectFilter: projectFilter(),
      projectOf: group,
    }),
  )

  const orderedVisible = createMemo(() => [...sections().pinned, ...sections().active, ...sections().working])
  const ordinalByID = createMemo(() => new Map(orderedVisible().map((tab, i) => [tab.sessionID, i])))
  const settledTabs = createMemo(() => sections().settled)

  const settleTab = (sessionID: string) => {
    const wasActive = activeID() === sessionID
    const remaining = orderedVisible().filter((t) => t.sessionID !== sessionID)
    prefs.settle(sessionID)
    if (wasActive && remaining.length > 0) tabs.select(remaining[0].sessionID)
  }

  const closeTab = (sessionID: string) => {
    prefs.unsettle(sessionID)
    tabs.close(sessionID)
  }

  const boxes = new Map<string, BoxRenderable>()
  let addRow: BoxRenderable | undefined
  const highlightColor = createMemo(() => tint(background(), actionHovered(), actionHovered().a))
  const highlighted = (sessionID: string | undefined) =>
    sessionID !== undefined && (activeID() === sessionID || hovered() === sessionID || dragging() === sessionID)
  const addHighlighted = () => newTab() || addHovered()
  const belowHighlighted = createMemo(() => {
    const tab = orderedVisible()[Math.floor(scrollTop() / 2)]
    return tab ? highlighted(tab.sessionID) : addHighlighted()
  })
  createEffect(() => {
    const active = marquee.active()
    if (active && !rawItems().some((tab) => tab.sessionID === active)) marquee.reset()
  })

  let rail: { screenX: number; screenY: number } | undefined
  let scroll: ScrollBoxRenderable | undefined
  const updateScroll = () => setScrollTop(scroll?.scrollTop ?? 0)
  onCleanup(() => scroll?.verticalScrollBar.off("change", updateScroll))
  let didDrag = false
  let addPressed = false
  let suppressClick = false

  createEffect(() => {
    if (!scroll) return
    dimensions()
    const id = activeID()
    if (!id && !newTab()) return
    const reveal = () => {
      if (!scroll) return
      const box = newTab() ? addRow : boxes.get(id!)
      if (!box) return
      const top = box.screenY - scroll.content.screenY - (compact() ? 1 : 0)
      const height = compact() ? 3 : box.height
      if (top < scroll.scrollTop) return scroll.scrollTo(top)
      if (top + height > scroll.scrollTop + scroll.viewport.height) {
        scroll.scrollTo(top + height - scroll.viewport.height)
      }
    }
    renderer.once(CliRenderEvents.FRAME, reveal)
    renderer.requestRender()
    onCleanup(() => renderer.off(CliRenderEvents.FRAME, reveal))
  })

  const release = () => {
    const source = dragging()
    if (!source) return
    if (didDrag) suppressClick = true
    setDragging(undefined)
    tabs.select(source)
  }

  const triggerSearch = () => (tabs.search ? tabs.search() : keymap.dispatch("session.list"))

  const renderExpandedCard = (tab: SessionTab) => {
    const index = () => ordinalByID().get(tab.sessionID) ?? 0
    const selected = () => activeID() === tab.sessionID
    const status = createMemo(() => itemStatus(tab))
    const closable = () =>
      hovered() === tab.sessionID && !numbers() && !status().busy && !status().attention && !status().unread
    const [sweepLevel, setSweepLevel] = createSignal(0)
    const session = createMemo(() => data?.session.get(tab.sessionID))
    const title = () => (props.controller ? undefined : session()?.title) ?? tab.title ?? "Untitled session"
    const age = createMemo(() => formatRelativeAge(updatedAt(tab.sessionID), currentNow()))
    const childRows = createMemo(() => children(tab.sessionID))

    const tabBackground = createMemo(() => {
      if (selected()) return actionHovered()
      if (hovered() === tab.sessionID || dragging() === tab.sessionID) return tint(background(), actionHovered(), 0.6)
      return background()
    })
    const pulseBackground = createMemo(() => tint(background(), tabBackground(), tabBackground().a))
    const runs = () => status().runs
    const numberIgnition = createNumberIgnition(runs, () => status().promptPulse, animations)
    const foreground = () => {
      if (hovered() === tab.sessionID) return theme.text.base
      return selected() ? theme.text.base : theme.text.muted
    }
    const complete = () => status().complete
    let lastGlowHue: RGBA | undefined
    const glowHue = () => {
      const feedback = tabFeedbackColor(status(), theme)
      if (feedback) return (lastGlowHue = feedback)
      if (status().unread !== undefined) return (lastGlowHue = unreadColor())
      return lastGlowHue ?? unreadColor()
    }
    const pulseColor = createMemo(() => tint(pulseBackground(), theme.text.base, 0.22))
    const flashColor = createMemo(() => tint(pulseBackground(), theme.text.base, 0.65))
    const glowLevel = createGlowLevel(() => selected() && Boolean(status().attention), animations)
    const glowColor = createMemo(() => tint(pulseBackground(), glowHue(), 0.45 * glowLevel()))
    const glows = () => status().glows
    const titleGlow = createAnimatable({ level: 0 }, { enabled: animations, transition: tween({ duration: 0.4 }) })
    createEffect(() => titleGlow.animate({ level: glows() ? 1 : 0 }))
    const numberGlow = createAnimatable({ level: 0 }, { enabled: animations, transition: tween({ duration: 0.4 }) })
    createEffect(() =>
      numberGlow.animate({
        level: status().attention || status().unread === "error" || complete() ? 1 : 0,
      }),
    )
    const indicatorColor = () => {
      const baseColor =
        hovered() === tab.sessionID && !selected()
          ? foreground()
          : tint(idleNumber(), tint(theme.text.base, pulseBackground(), 0.25), Number(selected()))
      const color = tabFeedbackColor(status(), theme) ?? tint(baseColor, glowHue(), numberGlow.value().level)
      const runningColor = runs() ? activeNumber() : color
      return sweepLevel() === 0
        ? tint(runningColor, theme.text.base, numberIgnition.value().level)
        : tint(runningColor, theme.text.base, Math.max(numberIgnition.value().level, 0.35 * sweepLevel()))
    }

    const indicatorWidth = () => (numbers() ? Math.max(2, String(orderedVisible().length).length) : 1)
    const rightText = () => (closable() ? "✕" : age())
    const rightWidth = () => (rightText() ? stringWidth(rightText()) + 1 : 0)
    const titleWidth = () => Math.max(4, width() - 1 - indicatorWidth() - 1 - rightWidth())
    const truncatedTitle = createMemo(() => Locale.truncateWidth(title(), titleWidth()))
    const titleParts = createMemo(() => Locale.graphemes(truncatedTitle()))
    const titleColor = (charIndex: number) => {
      const level = titleGlow.value().level
      return level === 0 ? foreground() : glowTextColor(foreground(), glowColor(), charIndex, titleWidth(), level)
    }

    const indicatorStatus = createMemo(() =>
      childRows().some((child) => hasRunningShell(child.sessionID))
        ? { ...status(), shell: hasRunningShell(tab.sessionID) }
        : status(),
    )

    onCleanup(() => boxes.delete(tab.sessionID))

    return (
      <box flexDirection="column" width="100%">
        <box
          ref={(element: BoxRenderable) => boxes.set(tab.sessionID, element)}
          width="100%"
          height={1}
          position="relative"
          flexDirection="row"
          paddingLeft={0}
          paddingRight={1}
          backgroundColor={tabBackground()}
          onMouseOver={(event) => {
            setHoverY(event.y)
            marquee.enter(tab.sessionID, title(), Infinity)
          }}
          onMouseOut={() => marquee.leave(tab.sessionID)}
          onMouseDown={(event) => {
            if (event.button === MIDDLE_MOUSE_BUTTON) {
              didDrag = false
              setDragging(undefined)
              settleTab(tab.sessionID)
              event.preventDefault()
              event.stopPropagation()
              return
            }
            if (event.button === RIGHT_MOUSE_BUTTON) {
              didDrag = false
              setDragging(undefined)
              if (!rail) return
              setContextMenu({
                x: event.x,
                y: event.y,
                sessionID: tab.sessionID,
                title: tab.title,
              })
              event.preventDefault()
              event.stopPropagation()
              return
            }
            didDrag = false
            marquee.enter(tab.sessionID, title(), Infinity)
            setDragging(tab.sessionID)
          }}
        >
          <TabPulse
            enabled={animations()}
            active={runs()}
            promptPulse={status().promptPulse}
            complete={complete() && !status().attention}
            glow={glows()}
            color={pulseColor()}
            glowColor={glowColor()}
            flashColor={flashColor()}
            flashTail={8}
            completionColor={glowColor()}
            backgroundColor={pulseBackground()}
            onLevel={setSweepLevel}
          />
          <box zIndex={1} width="100%" flexDirection="row" justifyContent="space-between">
            <box flexDirection="row" flexGrow={1} minWidth={0}>
              <TabIndicator
                status={indicatorStatus()}
                label={sessionTabNumberLabel(index())}
                idleLabel=""
                width={indicatorWidth()}
                color={indicatorColor()}
                unreadColor={tabFeedbackColor(status(), theme) ?? unreadColor()}
                backgroundColor={pulseBackground()}
                flashColor={theme.text.base}
                animations={animations()}
                numbers={numbers()}
                spinner={props.spinner}
                unreadMarker={props.unreadMarker}
                attributes={selected() ? TextAttributes.BOLD : undefined}
              />
              <text selectable={false}> </text>
              <title_shimmer
                width={titleWidth()}
                fg={foreground()}
                rename={{ pending: status().renaming, title: truncatedTitle() }}
                enabled={animations()}
                backdrop={pulseBackground()}
                wrapMode="none"
                selectable={false}
                attributes={
                  status().renaming && !animations() ? TextAttributes.DIM : selected() ? TextAttributes.BOLD : undefined
                }
              >
                <Show when={titleGlow.value().level > 0} fallback={truncatedTitle()}>
                  <Index each={titleParts()}>
                    {(part, charIndex) => <span style={{ fg: titleColor(charIndex) }}>{part()}</span>}
                  </Index>
                </Show>
              </title_shimmer>
            </box>
            <Show
              when={closable()}
              fallback={
                <Show when={age()}>
                  <text fg={theme.text.muted} wrapMode="none" selectable={false}>
                    {" " + age()}
                  </text>
                </Show>
              }
            >
              <box
                flexShrink={0}
                onMouseDown={(event) => {
                  if (event.button === RIGHT_MOUSE_BUTTON) return
                  didDrag = false
                  event.stopPropagation()
                }}
                onMouseUp={(event) => {
                  if (event.button === RIGHT_MOUSE_BUTTON || suppressClick) return
                  event.stopPropagation()
                  settleTab(tab.sessionID)
                }}
              >
                <text fg={theme.text.base} selectable={false}>
                  {" ✕"}
                </text>
              </box>
            </Show>
          </box>
        </box>

        {/* Subagent rows */}
        <For each={childRows()}>
          {(child) => {
            const viewing = () => tabs.viewing?.() === child.sessionID
            const childShell = () => hasRunningShell(child.sessionID)
            const childTitle = () =>
              tabs.childTitle?.(child.sessionID) ?? data?.session.get(child.sessionID)?.title ?? "Untitled session"
            return (
              <box
                width="100%"
                height={1}
                flexDirection="row"
                paddingLeft={childShell() ? 1 : 3}
                paddingRight={1}
                backgroundColor={viewing() ? actionHovered() : background()}
                onMouseUp={(event) => {
                  if (event.button === RIGHT_MOUSE_BUTTON || suppressClick) return
                  tabs.selectChild?.(child.sessionID)
                }}
              >
                <Show when={childShell()}>
                  <text fg={viewing() ? theme.text.base : theme.text.muted} selectable={false}>
                    {"$ "}
                  </text>
                </Show>
                <text
                  fg={viewing() ? theme.text.base : theme.text.muted}
                  wrapMode="none"
                  selectable={false}
                  attributes={viewing() ? TextAttributes.BOLD : undefined}
                >
                  {Locale.truncateWidth(child.prefix + childTitle(), Math.max(4, width() - 4))}
                </text>
              </box>
            )
          }}
        </For>
      </box>
    )
  }

  const renderGroupedList = (list: SessionTab[]) => {
    const grouped = groupSessionTabs(list, group)
    return (
      <For each={grouped}>
        {(tab, idx) => {
          const label = () => group(tab.sessionID)
          const showHeader = () => {
            const currentLabel = label()
            if (!currentLabel) return false
            const prev = grouped[idx() - 1]
            return currentLabel !== (prev ? group(prev.sessionID) : undefined)
          }
          return (
            <box flexDirection="column" width="100%">
              <Show when={showHeader()}>
                <box width="100%" height={1} paddingLeft={1} paddingRight={1} marginTop={idx() > 0 ? 1 : 0}>
                  <text
                    fg={providerColor(theme, label()!)}
                    wrapMode="none"
                    selectable={false}
                    attributes={TextAttributes.BOLD}
                  >
                    {Locale.truncateWidth(label()!, Math.max(4, width() - 2))}
                  </text>
                </box>
              </Show>
              {renderExpandedCard(tab)}
            </box>
          )
        }}
      </For>
    )
  }

  const renderSectionHeader = (label: string, onClick?: () => void, first = false) => (
    <box
      width="100%"
      height={1}
      paddingLeft={1}
      paddingRight={1}
      marginTop={first ? 0 : 1}
      flexDirection="row"
      onMouseUp={(event) => {
        if (event.button === RIGHT_MOUSE_BUTTON || !onClick) return
        event.stopPropagation()
        onClick()
      }}
    >
      <text fg={theme.text.muted} wrapMode="none" selectable={false} attributes={TextAttributes.BOLD}>
        {Locale.truncateWidth(label, Math.max(4, width() - 2))}
      </text>
    </box>
  )

  return (
    <box
      ref={(element) => (rail = element)}
      width={width()}
      height="100%"
      flexShrink={0}
      flexDirection="column"
      position="relative"
      paddingTop={1}
      backgroundColor={background()}
      onMouseOut={marquee.leaveHovered}
      onMouseUp={(event) => {
        if (event.button === RIGHT_MOUSE_BUTTON) return
        release()
        if (!didDrag) return
        didDrag = false
        queueMicrotask(() => (suppressClick = false))
      }}
      onMouseDrag={() => {
        if (dragging()) didDrag = true
      }}
      onMouseDragEnd={release}
    >
      {/* Compact rail controls */}
      <Show when={compact()}>
        <SessionTabsRailControls width={width()} tabs={tabs} belowHighlighted={belowHighlighted()} />
      </Show>

      {/* Expanded T3 top toolbar: Search | Filter | + New */}
      <Show when={!compact()}>
        <box
          height={1}
          width="100%"
          flexShrink={0}
          flexDirection="row"
          justifyContent="space-between"
          paddingLeft={1}
          paddingRight={1}
          marginBottom={1}
        >
          <box
            flexGrow={1}
            minWidth={0}
            flexDirection="row"
            backgroundColor={searchHovered() ? actionHovered() : undefined}
            onMouseOver={() => setSearchHovered(true)}
            onMouseOut={() => setSearchHovered(false)}
            onMouseUp={(event) => {
              if (event.button === RIGHT_MOUSE_BUTTON) return
              event.stopPropagation()
              triggerSearch()
            }}
          >
            <text fg={searchHovered() ? theme.text.base : theme.text.muted} wrapMode="none" selectable={false}>
              ⌕ Search
            </text>
          </box>
          <box flexDirection="row" flexShrink={0} gap={1}>
            <Show when={availableProjects().length > 1 || projectFilter()}>
              <box
                backgroundColor={filterHovered() || filterOpen() ? actionHovered() : undefined}
                onMouseOver={() => setFilterHovered(true)}
                onMouseOut={() => setFilterHovered(false)}
                onMouseUp={(event) => {
                  if (event.button === RIGHT_MOUSE_BUTTON) return
                  event.stopPropagation()
                  setFilterOpen((open) => !open)
                }}
              >
                <text
                  fg={projectFilter() ? theme.hue.accent[200] : filterHovered() ? theme.text.base : theme.text.muted}
                  selectable={false}
                >
                  ▽
                </text>
              </box>
            </Show>
            <Show when={tabs.add || newTab()}>
              <box
                ref={(element: BoxRenderable) => (addRow = element)}
                backgroundColor={newTab() ? actionSelected() : addHovered() ? actionHovered() : undefined}
                onMouseOver={() => setAddHovered(true)}
                onMouseOut={() => setAddHovered(false)}
                onMouseDown={(event: MouseEvent) => {
                  didDrag = false
                  setDragging(undefined)
                  addPressed = event.button !== RIGHT_MOUSE_BUTTON
                  if (addPressed) return
                  if (!rail) return
                  setContextMenu({ x: event.x, y: event.y })
                  event.preventDefault()
                  event.stopPropagation()
                }}
                onMouseUp={(event: MouseEvent) => {
                  if (event.button === RIGHT_MOUSE_BUTTON) return
                  if (suppressClick || !addPressed) return
                  addPressed = false
                  event.stopPropagation()
                  if (!newTab()) tabs.add?.()
                }}
                onMouseDragEnd={() => (addPressed = false)}
              >
                <text
                  fg={newTab() || addHovered() ? theme.text.base : theme.text.muted}
                  selectable={false}
                  attributes={newTab() ? TextAttributes.BOLD : undefined}
                >
                  +
                </text>
              </box>
            </Show>
          </box>
        </box>

        {/* Active filter pill or project picker */}
        <Show when={filterOpen()}>
          <box flexDirection="column" width="100%" paddingLeft={1} paddingRight={1} marginBottom={1}>
            <box
              height={1}
              backgroundColor={!projectFilter() ? actionSelected() : undefined}
              onMouseUp={(event) => {
                if (event.button === RIGHT_MOUSE_BUTTON) return
                event.stopPropagation()
                setProjectFilter(undefined)
                setFilterOpen(false)
              }}
            >
              <text fg={!projectFilter() ? theme.text.base : theme.text.muted} wrapMode="none" selectable={false}>
                All projects
              </text>
            </box>
            <For each={availableProjects()}>
              {(name) => {
                const selected = () => projectFilter() === name
                const color = () => providerColor(theme, name)
                return (
                  <box
                    height={1}
                    flexDirection="row"
                    backgroundColor={selected() ? actionSelected() : undefined}
                    onMouseUp={(event) => {
                      if (event.button === RIGHT_MOUSE_BUTTON) return
                      event.stopPropagation()
                      setProjectFilter(name)
                      setFilterOpen(false)
                    }}
                  >
                    <text fg={color()} wrapMode="none" selectable={false} attributes={TextAttributes.BOLD}>
                      {projectBadge(name)}
                    </text>
                    <text fg={selected() ? theme.text.base : theme.text.muted} wrapMode="none" selectable={false}>
                      {" " + Locale.truncateWidth(name, Math.max(4, width() - 6))}
                    </text>
                  </box>
                )
              }}
            </For>
          </box>
        </Show>

        <Show when={!filterOpen() && projectFilter()}>
          {(name) => (
            <box
              height={1}
              width="100%"
              paddingLeft={1}
              paddingRight={1}
              marginBottom={1}
              flexDirection="row"
              justifyContent="space-between"
              backgroundColor={actionHovered()}
              onMouseUp={(event) => {
                if (event.button === RIGHT_MOUSE_BUTTON) return
                event.stopPropagation()
                setProjectFilter(undefined)
              }}
            >
              <text fg={theme.text.base} wrapMode="none" selectable={false}>
                {Locale.truncateWidth(`Filter: ${name()}`, Math.max(4, width() - 4))}
              </text>
              <text fg={theme.text.muted} selectable={false}>
                ✕
              </text>
            </box>
          )}
        </Show>
      </Show>

      <scrollbox
        ref={(element) => {
          scroll = element
          scroll.verticalScrollBar.on("change", updateScroll)
          updateScroll()
        }}
        flexGrow={1}
        minHeight={0}
        backgroundColor={background()}
        scrollbarOptions={{ visible: false }}
      >
        <box flexShrink={0} flexDirection="column" paddingY={compact() ? 1 : 0}>
          {/* Compact rail mode */}
          <Show when={compact()}>
            <For each={orderedVisible()}>
              {(tab, index) => {
                const selected = () => activeID() === tab.sessionID
                const status = createMemo(() => itemStatus(tab))
                const session = createMemo(() => data?.session.get(tab.sessionID))
                const title = () => (props.controller ? undefined : session()?.title) ?? tab.title ?? "Untitled session"
                const tabBackground = createMemo(() => {
                  if (selected() || hovered() === tab.sessionID || dragging() === tab.sessionID) return actionHovered()
                  return background()
                })
                const pulseBackground = createMemo(() => tint(background(), tabBackground(), tabBackground().a))
                const runs = () => status().runs
                const foreground = () => {
                  if (hovered() === tab.sessionID) return theme.text.base
                  return selected() ? theme.text.base : theme.text.muted
                }
                onCleanup(() => boxes.delete(tab.sessionID))
                return (
                  <box flexDirection="column" width="100%" marginTop={index() > 0 ? 1 : 0}>
                    <box
                      ref={(element: BoxRenderable) => boxes.set(tab.sessionID, element)}
                      height={1}
                      width="100%"
                      position="relative"
                      flexDirection="column"
                      backgroundColor={tabBackground()}
                      onMouseOver={(event) => {
                        setHoverY(event.y)
                        marquee.enter(tab.sessionID, title(), Infinity)
                      }}
                      onMouseOut={() => marquee.leave(tab.sessionID)}
                      onMouseDown={(event) => {
                        if (event.button === MIDDLE_MOUSE_BUTTON) {
                          didDrag = false
                          setDragging(undefined)
                          tabs.close(tab.sessionID)
                          event.preventDefault()
                          event.stopPropagation()
                          return
                        }
                        if (event.button === RIGHT_MOUSE_BUTTON) {
                          didDrag = false
                          setDragging(undefined)
                          if (!rail) return
                          setContextMenu({ x: event.x, y: event.y, sessionID: tab.sessionID, title: tab.title })
                          event.preventDefault()
                          event.stopPropagation()
                          return
                        }
                        didDrag = false
                        marquee.enter(tab.sessionID, title(), Infinity)
                        setDragging(tab.sessionID)
                      }}
                    >
                      <Show when={highlighted(tab.sessionID)}>
                        <SessionTabHalfRow
                          top={-1}
                          edge="top"
                          width={width()}
                          color={pulseBackground()}
                          background={
                            highlighted(orderedVisible()[index() - 1]?.sessionID) ? highlightColor() : background()
                          }
                        />
                        <SessionTabHalfRow
                          top={1}
                          edge="bottom"
                          width={width()}
                          color={pulseBackground()}
                          background={
                            (
                              index() === orderedVisible().length - 1
                                ? addHighlighted()
                                : highlighted(orderedVisible()[index() + 1]?.sessionID)
                            )
                              ? highlightColor()
                              : background()
                          }
                        />
                      </Show>
                      <box height={1} flexDirection="row" justifyContent="center">
                        <TabIndicator
                          centered
                          selected={selected()}
                          width={width()}
                          status={status()}
                          label={sessionTabNumberLabel(index())}
                          idleLabel={Locale.graphemes(title().trimStart())[0] ?? "U"}
                          color={
                            selected()
                              ? theme.text.base
                              : numbers()
                                ? idleNumber()
                                : (tabFeedbackColor(status(), theme) ?? (runs() ? activeNumber() : foreground()))
                          }
                          unreadColor={tabFeedbackColor(status(), theme) ?? unreadColor()}
                          backgroundColor={pulseBackground()}
                          flashColor={theme.text.base}
                          animations={animations()}
                          numbers={numbers()}
                          spinner={props.spinner}
                          unreadMarker={props.unreadMarker}
                          attributes={selected() ? TextAttributes.BOLD : undefined}
                        />
                      </box>
                    </box>
                  </box>
                )
              }}
            </For>
            <Show when={tabs.add || newTab()}>
              <box
                ref={(element: BoxRenderable) => (addRow = element)}
                height={1}
                marginTop={1}
                width="100%"
                position="relative"
                flexDirection="row"
                justifyContent="center"
                alignItems="center"
                backgroundColor={addHovered() || newTab() ? actionHovered() : background()}
                onMouseOver={() => setAddHovered(true)}
                onMouseOut={() => setAddHovered(false)}
                onMouseDown={(event: MouseEvent) => {
                  didDrag = false
                  setDragging(undefined)
                  addPressed = event.button !== RIGHT_MOUSE_BUTTON
                  if (addPressed) return
                  if (!rail) return
                  setContextMenu({ x: event.x, y: event.y })
                  event.preventDefault()
                  event.stopPropagation()
                }}
                onMouseUp={(event: MouseEvent) => {
                  if (event.button === RIGHT_MOUSE_BUTTON || suppressClick || !addPressed) return
                  addPressed = false
                  if (!newTab()) tabs.add?.()
                }}
                onMouseDragEnd={() => (addPressed = false)}
              >
                <Show when={addHighlighted()}>
                  <SessionTabHalfRow
                    top={-1}
                    edge="top"
                    width={width()}
                    color={highlightColor()}
                    background={highlighted(orderedVisible().at(-1)?.sessionID) ? highlightColor() : background()}
                  />
                  <SessionTabHalfRow
                    top={1}
                    edge="bottom"
                    width={width()}
                    color={highlightColor()}
                    background={background()}
                  />
                </Show>
                <text
                  width={1}
                  fg={newTab() || addHovered() ? theme.text.base : idleNumber()}
                  selectable={false}
                  attributes={newTab() ? TextAttributes.BOLD : undefined}
                >
                  +
                </text>
              </box>
            </Show>
          </Show>

          {/* Expanded T3 lifecycle sections */}
          <Show when={!compact()}>
            <Show when={sections().pinned.length > 0}>
              {renderSectionHeader("PINNED", undefined, true)}
              {renderGroupedList(sections().pinned)}
            </Show>

            <Show when={sections().active.length + sections().working.length > 0}>
              <box flexDirection="column" width="100%" marginTop={sections().pinned.length > 0 ? 1 : 0}>
                {renderGroupedList([...sections().active, ...sections().working])}
              </box>
            </Show>
          </Show>
        </box>
      </scrollbox>

      {/* Bottom-docked Settled section */}
      <Show when={!compact() && settledTabs().length > 0}>
        <box flexShrink={0} flexDirection="column" width="100%" paddingBottom={1}>
          {renderSectionHeader("SETTLED")}
          <For each={settledTabs().slice(0, 8)}>
            {(tab) => {
              const [rowHovered, setRowHovered] = createSignal(false)
              const selected = () => activeID() === tab.sessionID
              const title = () =>
                (props.controller ? undefined : data?.session.get(tab.sessionID)?.title) ??
                tab.title ??
                "Untitled session"
              return (
                <box
                  width="100%"
                  height={1}
                  paddingLeft={1}
                  paddingRight={1}
                  flexDirection="row"
                  justifyContent="space-between"
                  backgroundColor={
                    selected()
                      ? actionHovered()
                      : rowHovered()
                        ? tint(background(), actionHovered(), 0.6)
                        : background()
                  }
                  onMouseOver={() => setRowHovered(true)}
                  onMouseOut={() => setRowHovered(false)}
                  onMouseDown={(event) => {
                    if (event.button === MIDDLE_MOUSE_BUTTON) {
                      didDrag = false
                      setDragging(undefined)
                      closeTab(tab.sessionID)
                      event.preventDefault()
                      event.stopPropagation()
                      return
                    }
                    if (event.button === RIGHT_MOUSE_BUTTON) {
                      didDrag = false
                      setDragging(undefined)
                      if (!rail) return
                      setContextMenu({ x: event.x, y: event.y, sessionID: tab.sessionID, title: tab.title })
                      event.preventDefault()
                      event.stopPropagation()
                      return
                    }
                  }}
                  onMouseUp={(event) => {
                    if (event.button === RIGHT_MOUSE_BUTTON || event.button === MIDDLE_MOUSE_BUTTON || suppressClick)
                      return
                    event.stopPropagation()
                    tabs.select(tab.sessionID)
                  }}
                >
                  <text
                    fg={selected() || rowHovered() ? theme.text.base : theme.text.muted}
                    wrapMode="none"
                    selectable={false}
                    attributes={selected() ? TextAttributes.BOLD : undefined}
                  >
                    {Locale.truncateWidth(title(), Math.max(4, width() - 4))}
                  </text>
                  <Show when={rowHovered()}>
                    <box
                      flexShrink={0}
                      onMouseDown={(event) => {
                        if (event.button === RIGHT_MOUSE_BUTTON) return
                        event.stopPropagation()
                      }}
                      onMouseUp={(event) => {
                        if (event.button === RIGHT_MOUSE_BUTTON) return
                        event.stopPropagation()
                        closeTab(tab.sessionID)
                      }}
                    >
                      <text fg={theme.text.muted} selectable={false}>
                        ✕
                      </text>
                    </box>
                  </Show>
                </box>
              )
            }}
          </For>
        </box>
      </Show>

      {/* Compact rail hover tooltip */}
      <Show when={compact() && !dragging() && !contextMenu() && hovered()}>
        {(sessionID) => (
          <box
            position="absolute"
            left={width()}
            top={Math.max(0, Math.min(hoverY() - 1, dimensions().height - 4) - (rail?.screenY ?? 0))}
            width={tooltipWidth()}
            height={4}
            paddingY={1}
            zIndex={2000}
          >
            <SessionTabHalfRow
              top={0}
              edge="top"
              width={tooltipWidth()}
              color={background()}
              background={base.background.base}
            />
            <box height={2} paddingX={1} backgroundColor={background()}>
              <text fg={theme.text.base} wrapMode="none" selectable={false}>
                {Locale.truncateWidth(
                  data?.session.get(sessionID())?.title ??
                    rawItems().find((tab) => tab.sessionID === sessionID())?.title ??
                    "Untitled session",
                  tooltipWidth() - 2,
                )}
              </text>
              <text fg={theme.text.muted} wrapMode="none" selectable={false}>
                {Locale.takeWidth(detail(sessionID()), tooltipWidth() - 2)}
              </text>
            </box>
            <SessionTabHalfRow
              top={3}
              edge="bottom"
              width={tooltipWidth()}
              color={background()}
              background={base.background.base}
            />
          </box>
        )}
      </Show>

      {/* Context menu */}
      <Show when={contextMenu()}>
        {(state) => (
          <TabContextMenu
            state={state()}
            tabs={tabs}
            pinned={Boolean(state().sessionID && prefs.pinned().includes(state().sessionID!))}
            settled={Boolean(state().sessionID && prefs.settled().includes(state().sessionID!))}
            onTogglePin={prefs.togglePin}
            onToggleSettle={(id) => (prefs.settled().includes(id) ? prefs.unsettle(id) : settleTab(id))}
            onCloseTab={closeTab}
            onClose={() => setContextMenu(undefined)}
          />
        )}
      </Show>
    </box>
  )
}
