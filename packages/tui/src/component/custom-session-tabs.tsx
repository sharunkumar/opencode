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
import { SESSION_SIDEBAR_WIDTH, SESSION_TABS_COMPACT_BREAKPOINT } from "../ui/layout"
import { projectName } from "../util/project"
import { stringWidth } from "../util/string-width"
import { marqueeOverflows } from "../util/marquee"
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
  fadeTitleColor,
  TAB_SPINNERS,
  TAB_UNREAD_MARKERS,
  type SessionTabsController,
  type SessionTabsStatus,
  type TabSpinner,
  type TabUnreadMarker,
} from "./session-tabs"

const FADE_WIDTH = 4
const CONTEXT_MENU_WIDTH = 20
const MIDDLE_MOUSE_BUTTON = 1
const RIGHT_MOUSE_BUTTON = 2

type TabContextMenuState = {
  x: number
  y: number
  sessionID?: string
  title?: string
}

export type SessionTabChild = { sessionID: string; prefix: string }

/** Keeps each group's tabs contiguous, ordering groups by their first tab and tabs by their stored order. */
export function groupSessionTabs(tabs: SessionTab[], groupOf: (sessionID: string) => string | undefined) {
  return [...Map.groupBy(tabs, (tab) => groupOf(tab.sessionID) ?? "").values()].flat()
}

/** Sessions that are open, plus ancestors needed to reach them from the root. */
export function openSessionDescendants<T extends { id: string; parentID?: string }>(
  rootID: string,
  sessions: readonly T[],
  open: (session: T) => boolean,
) {
  const byID = new Map(sessions.map((session) => [session.id, session]))
  const keep = new Set<string>()
  for (const session of sessions) {
    if (!open(session)) continue
    let current: string | undefined = session.id
    while (current && current !== rootID) {
      if (!keep.add(current)) break
      current = byID.get(current)?.parentID
    }
  }
  return sessions.filter((session) => session.id === rootID || keep.has(session.id))
}

/** Descendants of a tab's root session in creation order, with tree-guide prefixes such as "│  └─ ". */
export function sessionTabChildren(
  rootID: string,
  sessions: readonly { id: string; parentID?: string; created: number }[],
) {
  const byParent = Map.groupBy(
    sessions.filter((session) => session.parentID).toSorted((a, b) => a.created - b.created),
    (session) => session.parentID,
  )
  const walk = (parentID: string, indent: string): SessionTabChild[] =>
    (byParent.get(parentID) ?? []).flatMap((child, index, siblings) => {
      const last = index === siblings.length - 1
      return [
        { sessionID: child.id, prefix: indent + (last ? "└─ " : "├─ ") },
        ...walk(child.id, indent + (last ? "   " : "│  ")),
      ]
    })
  return walk(rootID, "")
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
      width={props.width + (props.centered ? 0 : 1)}
      height={props.centered ? 1 : undefined}
      flexShrink={0}
      flexDirection="row"
      justifyContent={props.centered ? "center" : "flex-end"}
      paddingRight={props.centered ? 0 : 1}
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

function TabContextMenu(props: { state: TabContextMenuState; tabs: CustomSessionTabsController; onClose: () => void }) {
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
            { title: "Close", run: () => props.tabs.close(sessionID) },
          ]
        : []),
      ...(!sessionID && props.tabs.reopen
        ? [
            { title: "Recently closed tabs" },
            ...closed.map((tab) => ({
              title: tab.title || "Untitled session",
              run: () => props.tabs.reopen?.(tab.sessionID),
            })),
            ...(closed.length === 0 ? [{ title: "No recently closed tabs" }] : []),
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

export function CustomVerticalSessionTabs(
  props: {
    controller?: CustomSessionTabsController
    animations?: boolean
    spinner?: TabSpinner
    unreadMarker?: TabUnreadMarker
    indicators?: "status" | "numbers"
    width?: number
  } = {},
) {
  const tabs: CustomSessionTabsController = props.controller ?? useSessionTabs()
  const data = props.controller ? undefined : useData()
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
  const separatorUpperPulseColor = createMemo(() => tint(background(), theme.text.base, 0.04))
  const separatorLowerPulseColor = createMemo(() => tint(background(), theme.text.base, 0.05))
  const [addHovered, setAddHovered] = createSignal(false)
  const marquee = createTabMarquee(animations)
  const hovered = marquee.hovered
  createEffect(() => {
    compact()
    untrack(marquee.reset)
  })
  const [hoverY, setHoverY] = createSignal(0)
  const [scrollTop, setScrollTop] = createSignal(0)
  const detail = (sessionID: string, includeProject = true) => {
    const fixture = tabs.detail?.(sessionID)
    if (fixture !== undefined) return fixture
    const session = data?.session.get(sessionID)
    const project = session ? data?.project.get(session.projectID) : undefined
    const vcs = session ? data?.location.vcs.info(session.location) : undefined
    const location = session ? data?.location.info(session.location) : undefined
    return sessionTabDetail(
      (includeProject ? projectName(project, session?.location.directory) : undefined) ?? "",
      vcs?.branch.current,
      vcs?.branch.default,
      !!location && location.project.directory !== location.project.canonical,
    )
  }
  const [dragging, setDragging] = createSignal<string>()
  const [contextMenu, setContextMenu] = createSignal<TabContextMenuState>()
  const group = (sessionID: string) => {
    const fixture = tabs.group?.(sessionID)
    if (fixture !== undefined) return fixture
    const session = data?.session.get(sessionID)
    return session ? projectName(data?.project.get(session.projectID), session.location.directory) : undefined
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
  const items = () => tabs.tabs()
  const boxes = new Map<string, BoxRenderable>()
  let addRow: BoxRenderable | undefined
  const highlightColor = createMemo(() => tint(background(), actionHovered(), actionHovered().a))
  const highlighted = (sessionID: string | undefined) =>
    sessionID !== undefined && (activeID() === sessionID || hovered() === sessionID || dragging() === sessionID)
  const addHighlighted = () => newTab() || addHovered()
  const belowHighlighted = createMemo(() => {
    const tab = items()[Math.floor(scrollTop() / 2)]
    return tab ? highlighted(tab.sessionID) : addHighlighted()
  })
  createEffect(() => {
    const active = marquee.active()
    if (active && !items().some((tab) => tab.sessionID === active)) marquee.reset()
  })
  const statuses = createMemo(
    () =>
      new Map(
        items().map((tab) => {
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
    const index = newTab() ? items().length : items().findIndex((tab) => tab.sessionID === activeID())
    if (index === -1) return
    const reveal = () => {
      if (!scroll) return
      const box = newTab() ? addRow : boxes.get(activeID()!)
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
      <Show when={compact()}>
        <SessionTabsRailControls width={width()} tabs={tabs} belowHighlighted={belowHighlighted()} />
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
          <For each={items()}>
            {(tab, index) => {
              const selected = () => activeID() === tab.sessionID
              const status = createMemo(() => itemStatus(tab))
              const closable = () =>
                hovered() === tab.sessionID && !numbers() && !status().busy && !status().attention && !status().unread
              const [sweepLevel, setSweepLevel] = createSignal(0)
              const session = createMemo(() => data?.session.get(tab.sessionID))
              const numberWidth = () => Math.max(2, String(items().length).length)
              const prefixWidth = () => numberWidth() + 1
              const restingTitleWidth = () => Math.max(1, width() - prefixWidth() - 1)
              const hoveredTitleWidth = () => Math.max(1, restingTitleWidth() - 1)
              const titleWidth = () => (hovered() === tab.sessionID ? hoveredTitleWidth() : restingTitleWidth())
              const title = () => (props.controller ? undefined : session()?.title) ?? tab.title ?? "Untitled session"
              const titleParts = createMemo(() => Locale.graphemes(title()))
              const tabDetail = createMemo(() => detail(tab.sessionID, compact() || !group(tab.sessionID)))
              const visibleDetail = createMemo(() => Locale.takeWidth(tabDetail(), titleWidth()))
              const visibleDetailParts = createMemo(() => Locale.graphemes(visibleDetail()))
              const detailFades = createMemo(
                () => marqueeOverflows(tabDetail(), titleWidth()) && titleWidth() > FADE_WIDTH,
              )
              const tabBackground = createMemo(() => {
                if (selected() && !compact()) return actionSelected()
                if ((compact() && selected()) || hovered() === tab.sessionID || dragging() === tab.sessionID)
                  return actionHovered()
                return background()
              })
              const pulseBackground = createMemo(() => tint(background(), tabBackground(), tabBackground().a))
              const runs = () => status().runs
              const numberIgnition = createNumberIgnition(runs, () => status().promptPulse, animations)
              const numberColor = () => {
                const base =
                  hovered() === tab.sessionID && !selected()
                    ? foreground()
                    : tint(idleNumber(), tint(theme.text.base, pulseBackground(), 0.25), Number(selected()))
                const color = tabFeedbackColor(status(), theme) ?? tint(base, glowHue(), numberGlow.value().level)
                const runningColor = runs() ? activeNumber() : color
                return sweepLevel() === 0
                  ? tint(runningColor, theme.text.base, numberIgnition.value().level)
                  : tint(runningColor, theme.text.base, Math.max(numberIgnition.value().level, 0.35 * sweepLevel()))
              }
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
              const pulseColor = createMemo(() => tint(pulseBackground(), theme.text.base, 0.25))
              const flashColor = createMemo(() => tint(pulseBackground(), theme.text.base, 0.7))
              const glowLevel = createGlowLevel(() => selected() && Boolean(status().attention), animations)
              const glowColor = createMemo(() => tint(pulseBackground(), glowHue(), 0.45 * glowLevel()))
              const detailPulseColor = createMemo(() => tint(pulseBackground(), theme.text.base, 0.13))
              const detailFlashColor = createMemo(() => tint(pulseBackground(), theme.text.base, 0.42))
              const detailGlowColor = createMemo(() => tint(pulseBackground(), glowHue(), 0.25 * glowLevel()))
              const detailColor = createMemo(() => tint(theme.text.muted, pulseBackground(), 0.35))
              const detailTextColor = (index: number) =>
                detailFades()
                  ? fadeTitleColor(detailColor(), pulseBackground(), index, visibleDetailParts().length, 0)
                  : detailColor()
              const glows = () => status().glows
              const titleGlow = createAnimatable(
                { level: 0 },
                { enabled: animations, transition: tween({ duration: 0.4 }) },
              )
              createEffect(() => titleGlow.animate({ level: glows() ? 1 : 0 }))
              const numberGlow = createAnimatable(
                { level: 0 },
                { enabled: animations, transition: tween({ duration: 0.4 }) },
              )
              createEffect(() =>
                numberGlow.animate({
                  level: status().attention || status().unread === "error" || complete() ? 1 : 0,
                }),
              )
              const previous = createMemo(() => items()[index() - 1])
              const previousStatus = createMemo(() => {
                const tab = previous()
                return tab
                  ? itemStatus(tab)
                  : { ...EMPTY_CUSTOM_SESSION_TAB_STATUS, complete: false, runs: false, glows: false }
              })
              const previousGlows = () => previousStatus().glows
              const previousRuns = () => previousStatus().runs
              const previousGlowLevel = createGlowLevel(
                () => previous()?.sessionID === activeID() && Boolean(previousStatus().attention),
                animations,
              )
              let lastPreviousGlowHue: RGBA | undefined
              const previousGlowHue = () => {
                const feedback = tabFeedbackColor(previousStatus(), theme)
                if (feedback) return (lastPreviousGlowHue = feedback)
                if (previousStatus().unread !== undefined) return (lastPreviousGlowHue = unreadColor())
                return lastPreviousGlowHue ?? unreadColor()
              }
              const separatorUpperColor = createMemo(() =>
                tint(background(), previousGlowHue(), 0.1 * previousGlowLevel()),
              )
              const separatorLowerColor = createMemo(() => tint(background(), glowHue(), 0.12 * glowLevel()))
              const titleColor = (index: number) => {
                const level = titleGlow.value().level
                return level === 0
                  ? foreground()
                  : glowTextColor(foreground(), glowColor(), 1 + numberWidth() + index, width(), level)
              }
              onCleanup(() => boxes.delete(tab.sessionID))
              const header = createMemo(() => {
                const label = group(tab.sessionID)
                const before = previous()
                return label && label !== (before ? group(before.sessionID) : undefined) ? label : undefined
              })
              const childRows = createMemo(() => children(tab.sessionID))
              const sameGroup = createMemo(() => {
                const before = previous()
                const label = group(tab.sessionID)
                return !compact() && !!before && !!label && label === group(before.sessionID)
              })
              return (
                <box flexDirection="column" width="100%" marginTop={index() > 0 && !sameGroup() ? 1 : 0}>
                  <Show when={!compact() && header()}>
                    {(label) => (
                      <box paddingLeft={1} paddingRight={1} marginBottom={1}>
                        <text fg={theme.text.muted} wrapMode="none" selectable={false} attributes={TextAttributes.BOLD}>
                          {Locale.truncateWidth(label(), width() - 2)}
                        </text>
                      </box>
                    )}
                  </Show>
                  <box
                    ref={(element: BoxRenderable) => boxes.set(tab.sessionID, element)}
                    height={compact() ? 1 : undefined}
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
                    <Show when={compact()}>
                      <Show when={highlighted(tab.sessionID)}>
                        <SessionTabHalfRow
                          top={-1}
                          edge="top"
                          width={width()}
                          color={pulseBackground()}
                          background={highlighted(items()[index() - 1]?.sessionID) ? highlightColor() : background()}
                        />
                        <SessionTabHalfRow
                          top={1}
                          edge="bottom"
                          width={width()}
                          color={pulseBackground()}
                          background={
                            (
                              index() === items().length - 1
                                ? addHighlighted()
                                : highlighted(items()[index() + 1]?.sessionID)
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
                                ? numberColor()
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
                    </Show>
                    <Show when={!compact()}>
                      <Show when={!sameGroup()}>
                        <TabPulse
                          top={-1}
                          edge="above"
                          enabled={animations()}
                          active={runs()}
                          outerActive={previousRuns()}
                          promptPulse={status().promptPulse}
                          outerPromptPulse={previousStatus().promptPulse}
                          complete={complete() && !status().attention}
                          outerComplete={previousStatus().complete && !previousStatus().attention}
                          glow={glows()}
                          outerGlow={previousGlows()}
                          color={separatorLowerPulseColor()}
                          outerColor={separatorUpperPulseColor()}
                          flashColor={tint(background(), theme.text.base, 0.22)}
                          outerFlashColor={tint(background(), theme.text.base, 0.18)}
                          flashTail={8}
                          glowColor={separatorLowerColor()}
                          outerGlowColor={separatorUpperColor()}
                          glowTail={8}
                          outerGlowTail={5}
                          completionColor={separatorLowerColor()}
                          outerCompletionColor={separatorUpperColor()}
                          backgroundColor={background()}
                        />
                      </Show>
                      <Show when={index() === items().length - 1 && childRows().length === 0}>
                        <box position="absolute" bottom={-1} left={0} width="100%" height={1} zIndex={0}>
                          <TabPulse
                            top={0}
                            edge="below"
                            enabled={animations()}
                            active={runs()}
                            outerActive={false}
                            promptPulse={status().promptPulse}
                            outerPromptPulse={0}
                            complete={complete() && !status().attention}
                            outerComplete={false}
                            glow={glows()}
                            outerGlow={false}
                            color={tint(background(), theme.text.base, 0.04)}
                            outerColor={tint(background(), theme.text.base, 0.006)}
                            flashColor={tint(background(), theme.text.base, 0.18)}
                            flashTail={8}
                            glowColor={tint(background(), glowHue(), 0.1 * glowLevel())}
                            outerGlowColor={background()}
                            glowTail={8}
                            outerGlowTail={5}
                            completionColor={tint(background(), glowHue(), 0.1 * glowLevel())}
                            outerCompletionColor={background()}
                            backgroundColor={background()}
                          />
                        </box>
                      </Show>
                      <box width="100%" flexDirection="row" position="relative">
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
                        <box zIndex={1} width="100%" flexDirection="row" paddingRight={1}>
                          <box
                            flexShrink={0}
                            onMouseDown={(event) => {
                              if (event.button === RIGHT_MOUSE_BUTTON || !closable()) return
                              didDrag = false
                              event.stopPropagation()
                            }}
                            onMouseUp={(event) => {
                              if (event.button === RIGHT_MOUSE_BUTTON || suppressClick || !closable()) return
                              event.stopPropagation()
                              tabs.close(tab.sessionID)
                            }}
                          >
                            <TabIndicator
                              status={
                                childRows().some((child) => hasRunningShell(child.sessionID))
                                  ? { ...status(), shell: hasRunningShell(tab.sessionID) }
                                  : status()
                              }
                              label={sessionTabNumberLabel(index())}
                              idleLabel={closable() ? "✕" : "•"}
                              width={numberWidth()}
                              color={numberColor()}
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
                          <title_shimmer
                            width={hoveredTitleWidth()}
                            fg={foreground()}
                            rename={{ pending: status().renaming, title: title() }}
                            enabled={animations()}
                            backdrop={pulseBackground()}
                            wrapMode="word"
                            selectable={false}
                            attributes={
                              status().renaming && !animations()
                                ? TextAttributes.DIM
                                : selected()
                                  ? TextAttributes.BOLD
                                  : undefined
                            }
                          >
                            <Show when={titleGlow.value().level > 0} fallback={title()}>
                              <Index each={titleParts()}>
                                {(part, index) => <span style={{ fg: titleColor(index) }}>{part()}</span>}
                              </Index>
                            </Show>
                          </title_shimmer>
                        </box>
                      </box>
                      <Show when={tabDetail()}>
                        <box height={1} width="100%" position="relative" flexDirection="row">
                          <TabPulse
                            enabled={animations()}
                            active={runs()}
                            promptPulse={status().promptPulse}
                            complete={complete() && !status().attention}
                            glow={glows()}
                            color={detailPulseColor()}
                            glowColor={detailGlowColor()}
                            glowTail={10}
                            flashColor={detailFlashColor()}
                            flashTail={8}
                            completionColor={detailGlowColor()}
                            backgroundColor={pulseBackground()}
                          />
                          <box zIndex={1} width="100%" flexDirection="row" paddingLeft={prefixWidth()} paddingRight={2}>
                            <text fg={detailColor()} wrapMode="none" selectable={false}>
                              <Show when={detailFades()} fallback={visibleDetail()}>
                                <For each={visibleDetailParts()}>
                                  {(character, index) => (
                                    <span style={{ fg: detailTextColor(index()) }}>{character}</span>
                                  )}
                                </For>
                              </Show>
                            </text>
                          </box>
                        </box>
                      </Show>
                    </Show>
                  </box>
                  <Show when={!compact()}>
                    <For each={childRows()}>
                      {(child) => {
                        const viewing = () => tabs.viewing?.() === child.sessionID
                        const childShell = () => hasRunningShell(child.sessionID)
                        const childTitle = () =>
                          tabs.childTitle?.(child.sessionID) ??
                          data?.session.get(child.sessionID)?.title ??
                          "Untitled session"
                        return (
                          <box
                            width="100%"
                            flexDirection="row"
                            paddingLeft={childShell() ? 0 : prefixWidth()}
                            paddingRight={1}
                            backgroundColor={viewing() ? actionSelected() : background()}
                            onMouseUp={(event) => {
                              if (event.button === RIGHT_MOUSE_BUTTON || suppressClick) return
                              tabs.selectChild?.(child.sessionID)
                            }}
                          >
                            <Show when={childShell()}>
                              <box
                                width={prefixWidth()}
                                flexShrink={0}
                                flexDirection="row"
                                justifyContent="flex-end"
                                paddingRight={1}
                              >
                                <text fg={viewing() ? theme.text.base : theme.text.muted} selectable={false}>
                                  $
                                </text>
                              </box>
                            </Show>
                            <text
                              fg={viewing() ? theme.text.base : theme.text.muted}
                              wrapMode="none"
                              selectable={false}
                              attributes={viewing() ? TextAttributes.BOLD : undefined}
                            >
                              {Locale.truncateWidth(child.prefix + childTitle(), width() - prefixWidth() - 1)}
                            </text>
                          </box>
                        )
                      }}
                    </For>
                  </Show>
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
              paddingLeft={compact() ? 0 : 1}
              justifyContent={compact() ? "center" : "flex-start"}
              alignItems="center"
              backgroundColor={
                newTab() && !compact()
                  ? actionSelected()
                  : addHovered() || (compact() && newTab())
                    ? actionHovered()
                    : background()
              }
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
                if (suppressClick) return
                if (!addPressed) return
                addPressed = false
                if (!newTab()) tabs.add?.()
              }}
              onMouseDragEnd={() => (addPressed = false)}
            >
              <Show when={compact() && addHighlighted()}>
                <SessionTabHalfRow
                  top={-1}
                  edge="top"
                  width={width()}
                  color={highlightColor()}
                  background={highlighted(items().at(-1)?.sessionID) ? highlightColor() : background()}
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
                width={compact() ? 1 : 2}
                fg={newTab() || addHovered() ? theme.text.base : idleNumber()}
                selectable={false}
                attributes={newTab() ? TextAttributes.BOLD : undefined}
              >
                +
              </text>
              <Show when={!compact()}>
                <text
                  fg={newTab() || addHovered() ? theme.text.base : theme.text.muted}
                  wrapMode="none"
                  selectable={false}
                  attributes={newTab() ? TextAttributes.BOLD : undefined}
                >
                  {NEW_SESSION_TAB_TITLE}
                </text>
              </Show>
              <Show when={newTab() && !compact()}>
                <text
                  position="absolute"
                  right={1}
                  zIndex={2}
                  width={1}
                  fg={theme.text.muted}
                  selectable={false}
                  onMouseUp={(event) => {
                    if (event.button === RIGHT_MOUSE_BUTTON) return
                    if (suppressClick) return
                    if (!addHovered()) return
                    event.stopPropagation()
                    tabs.close()
                  }}
                >
                  {addHovered() ? "×" : ""}
                </text>
              </Show>
            </box>
          </Show>
        </box>
      </scrollbox>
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
                    items().find((tab) => tab.sessionID === sessionID())?.title ??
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
      <Show when={contextMenu()}>
        {(state) => <TabContextMenu state={state()} tabs={tabs} onClose={() => setContextMenu(undefined)} />}
      </Show>
    </box>
  )
}
