import { BoxRenderable, TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { Portal, useRenderer } from "@opentui/solid"
import { useTerminalDimensions } from "../util/terminal-dimensions"
import { isShellNotFoundError, type LocationRef, type ShellInfo } from "@opencode/client"
import { createContext, createEffect, createMemo, createSignal, onCleanup, Show, untrack, useContext } from "solid-js"
import stripAnsi from "strip-ansi"
import { TextBoundary } from "@opencode/util/text-boundary"
import { useNewDesigns } from "../config"
import { useClient } from "../context/client"
import { useClipboard } from "../context/clipboard"
import { Keymap } from "../context/keymap"
import { ThemeContextProvider, useTheme } from "../context/theme"
import { DialogFooter, DialogHeader, DialogLayout, useDialog } from "../ui/dialog"
import { useToast } from "../ui/toast"

const PAGE_BYTES = 64 * 1024
const SHELL_PREVIEW_Z_INDEX = 2000

export const ShellOutputPollInterval = createContext(1_000)

function formatShellStatus(info: ShellInfo) {
  if (info.status === "running") return "Running"
  if (info.status === "timeout") return "Timed out"
  if (info.status === "killed") return "Killed"
  return info.exit === undefined ? "Exited" : `Exited · code ${info.exit}`
}

export function DialogShellOutput(props: { shell: ShellInfo; location: LocationRef }) {
  const pollInterval = useContext(ShellOutputPollInterval)
  const client = useClient()
  const dialog = useDialog()
  const theme = useTheme().surface("dialog")
  const dimensions = useTerminalDimensions()
  const clipboard = useClipboard()
  const toast = useToast()
  const newDesigns = useNewDesigns()
  const [copied, setCopied] = createSignal<"command" | "output">()
  const [info, setInfo] = createSignal(props.shell)
  const [output, setOutput] = createSignal<string>()
  const [omitted, setOmitted] = createSignal(false)
  const [error, setError] = createSignal("")
  const text = createMemo(() => stripAnsi(output() ?? "").replace(/\r\n?/g, "\n"))
  const height = () => Math.max(3, Math.floor(dimensions().height * 0.6) - 6)
  let scroll: ScrollBoxRenderable | undefined

  dialog.setSize("xlarge")
  dialog.setCentered(true)

  createEffect(() => {
    // The running-shell inventory drops exited commands. Keep this view tied to
    // the opened ID and its original Location, not the list's current selection.
    const id = props.shell.id
    const location = { directory: props.location.directory }
    let cursor: number | undefined
    let disposed = false
    let missing = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const load = async () => {
      if (untrack(info).status === "running") {
        const current = await client.api.shell.get({ id, location })
        if (disposed) return false
        setInfo(current.data)
      }
      if (cursor === undefined) {
        const head = await client.api.shell.output({ id, location, cursor: Number.MAX_SAFE_INTEGER })
        if (disposed) return false
        cursor = Math.max(0, head.data.size - PAGE_BYTES)
        setOmitted(cursor > 0)
      }
      const page = await client.api.shell.output({ id, location, cursor, limit: PAGE_BYTES })
      if (disposed) return false
      const advanced = page.data.cursor > cursor
      cursor = page.data.cursor
      setOutput((previous) => {
        const next = (previous ?? "") + page.data.output
        if (next.length > PAGE_BYTES) setOmitted(true)
        return TextBoundary.tail(next, PAGE_BYTES)
      })
      setError("")
      return advanced && cursor < page.data.size
    }

    const poll = () => {
      void load()
        .catch((cause: unknown) => {
          if (disposed) return
          missing = isShellNotFoundError(cause)
          setError(missing ? "Shell output is no longer available." : "Unable to read shell output. Retrying…")
        })
        .then((more) => {
          // Poll only while the viewer is open, including after exit so the final
          // file flush is observed. Never overlap reads or reload earlier pages.
          if (!disposed && !missing) timer = setTimeout(poll, more ? 0 : pollInterval)
        })
    }
    poll()
    onCleanup(() => {
      disposed = true
      clearTimeout(timer)
    })
  })

  const status = () => formatShellStatus(info())

  const copy = (kind: "command" | "output") => {
    const value = kind === "command" ? props.shell.command : text()
    if (!value) return
    void clipboard
      .write(value)
      .then(() => setCopied(kind))
      .catch(toast.error)
  }

  const copyAction = (kind: "command" | "output", key: string) =>
    copied() === kind
      ? { title: "✓ copied", color: theme.text.feedback.success.base, onTrigger: () => copy(kind) }
      : { title: `copy ${kind}`, key, onTrigger: () => copy(kind) }

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      ...(newDesigns()
        ? [
            { bind: "c", title: "Copy command", group: "Shell", run: () => copy("command") },
            { bind: "o", title: "Copy output", group: "Shell", run: () => copy("output") },
          ]
        : []),
      { bind: "up", title: "Scroll output up", group: "Shell", run: () => scroll?.scrollBy(-1) },
      { bind: "down", title: "Scroll output down", group: "Shell", run: () => scroll?.scrollBy(1) },
      { bind: "pageup", title: "Previous output page", group: "Shell", run: () => scroll?.scrollBy(-height()) },
      { bind: "pagedown", title: "Next output page", group: "Shell", run: () => scroll?.scrollBy(height()) },
      { bind: "home", title: "First loaded output", group: "Shell", run: () => scroll?.scrollTo(0) },
      { bind: "end", title: "Follow shell output", group: "Shell", run: () => scroll?.scrollTo(Infinity) },
    ],
  }))

  return (
    <DialogLayout
      header={
        <DialogHeader
          gap={dimensions().width < 60 ? 1 : 2}
          titleView={
            <text fg={theme.text.base} attributes={TextAttributes.BOLD} flexGrow={1}>
              Shell output
            </text>
          }
        >
          <text fg={theme.text.muted}>{status()}</text>
        </DialogHeader>
      }
      footer={{
        actions: {
          primary: [
            { title: "follow", key: "end", onTrigger: () => scroll?.scrollTo(Infinity) },
            copyAction("command", "c"),
            copyAction("output", "o"),
          ],
        },
      }}
      legacyFooter={
        <DialogFooter
          actions={{
            secondary: [
              { title: "scroll", key: "↑/↓" },
              { title: "follow", key: "end" },
              { title: "back", key: "esc" },
            ],
          }}
        />
      }
    >
      <box gap={1}>
        <text fg={theme.text.muted} maxHeight={3} wrapMode="word">
          {props.shell.command}
        </text>
        <Show when={omitted()}>
          <text fg={theme.text.muted}>Earlier output omitted · showing recent output</text>
        </Show>
        <scrollbox
          id="shell-output-scroll"
          ref={(value: ScrollBoxRenderable) => (scroll = value)}
          height={height()}
          stickyScroll
          stickyStart="bottom"
          scrollbarOptions={{ visible: false }}
        >
          <text fg={theme.text.base} wrapMode="word">
            {text() ||
              (output() === undefined
                ? "Loading output…"
                : "No captured output. Output redirected to files is not shown here.")}
          </text>
        </scrollbox>
        <Show when={error()}>
          <text fg={theme.text.feedback.error.base}>{error()}</text>
        </Show>
      </box>
    </DialogLayout>
  )
}

type CachedPreview = {
  info: ShellInfo
  output?: string
  cursor?: number
  omitted: boolean
}

export function ShellOutputPreview(props: {
  shell: ShellInfo
  location: LocationRef
  index: number
  total: number
  anchor?: () => BoxRenderable | undefined
  onScrollRef?: (scroll: ScrollBoxRenderable | undefined) => void
}) {
  const pollInterval = useContext(ShellOutputPollInterval)
  const renderer = useRenderer()
  const client = useClient()
  const dimensions = useTerminalDimensions()
  const cache = new Map<string, CachedPreview>()
  const [info, setInfo] = createSignal(props.shell)
  const [output, setOutput] = createSignal<string>()
  const [omitted, setOmitted] = createSignal(false)
  const [error, setError] = createSignal("")
  const [layoutTick, setLayoutTick] = createSignal(0)
  let containerRef: BoxRenderable | undefined
  let scrollRef: ScrollBoxRenderable | undefined

  onCleanup(() => {
    props.onScrollRef?.(undefined)
    cache.clear()
  })

  createEffect(() => {
    dimensions()
    props.total
    let alive = true
    const bump = () => alive && setLayoutTick((n) => n + 1)
    renderer.requestAnimationFrame(() => {
      bump()
      renderer.requestAnimationFrame(bump)
    })
    onCleanup(() => {
      alive = false
    })
  })

  createEffect(() => {
    const shell = props.shell
    const id = shell.id
    const location = { directory: props.location.directory }
    const saved = cache.get(id)
    let cursor = saved?.cursor
    let disposed = false
    let missing = false
    let timer: ReturnType<typeof setTimeout> | undefined

    setInfo(saved?.info ?? shell)
    setOutput(saved?.output)
    setOmitted(saved?.omitted ?? false)
    setError("")
    scrollRef?.scrollTo(Infinity)

    const persist = (nextInfo: ShellInfo, nextOutput: string | undefined, nextOmitted: boolean) => {
      cache.set(id, { info: nextInfo, output: nextOutput, cursor, omitted: nextOmitted })
    }

    const load = async () => {
      let currentInfo = untrack(info)
      if (currentInfo.status === "running") {
        const current = await client.api.shell.get({ id, location })
        if (disposed) return false
        currentInfo = current.data
        setInfo(currentInfo)
      }
      if (cursor === undefined) {
        const head = await client.api.shell.output({ id, location, cursor: Number.MAX_SAFE_INTEGER })
        if (disposed) return false
        cursor = Math.max(0, head.data.size - PAGE_BYTES)
        setOmitted(cursor > 0)
      }
      const page = await client.api.shell.output({ id, location, cursor, limit: PAGE_BYTES })
      if (disposed) return false
      const advanced = page.data.cursor > cursor
      cursor = page.data.cursor
      let nextOmitted = untrack(omitted)
      let nextOutput = ""
      setOutput((previous) => {
        const combined = (previous ?? "") + page.data.output
        if (combined.length > PAGE_BYTES) nextOmitted = true
        nextOutput = TextBoundary.tail(combined, PAGE_BYTES)
        return nextOutput
      })
      if (nextOmitted !== untrack(omitted)) setOmitted(nextOmitted)
      persist(currentInfo, nextOutput, nextOmitted)
      setError("")
      return advanced && cursor < page.data.size
    }

    const poll = () => {
      void load()
        .catch((cause: unknown) => {
          if (disposed) return
          missing = isShellNotFoundError(cause)
          setError(missing ? "Shell output is no longer available." : "Unable to read shell output. Retrying…")
        })
        .then((more) => {
          if (!disposed && !missing) timer = setTimeout(poll, more ? 0 : pollInterval)
        })
    }
    poll()
    onCleanup(() => {
      disposed = true
      clearTimeout(timer)
    })
  })

  const text = createMemo(() => stripAnsi(output() ?? "").replace(/\r\n?/g, "\n"))

  const layout = createMemo(() => {
    layoutTick()
    const dims = dimensions()
    const rect = props.anchor?.()
    if (!rect || (rect.width === 0 && rect.height === 0)) return undefined
    const width = Math.max(20, Math.min(rect.width, dims.width))
    const left = Math.max(0, Math.min(rect.x, dims.width - width))
    const desired = Math.max(8, Math.min(20, Math.floor(dims.height * 0.45)))
    const above = rect.y
    if (above >= 7) {
      const gap = above >= 8 ? 1 : 0
      const height = Math.min(desired, above - gap)
      return { left, top: Math.max(0, rect.y - height - gap), width, height }
    }
    const belowStart = rect.y + rect.height + 1
    const below = dims.height - belowStart
    if (below >= 7) {
      return { left, top: belowStart, width, height: Math.min(desired, below) }
    }
    return undefined
  })

  const applyContainer = (container: BoxRenderable, box: ReturnType<typeof layout>) => {
    if (!box) {
      container.visible = false
      return
    }
    container.visible = true
    container.position = "absolute"
    container.left = box.left
    container.top = box.top
    container.width = box.width
    container.height = box.height
    container.zIndex = SHELL_PREVIEW_Z_INDEX
  }

  createEffect(() => {
    const box = layout()
    if (containerRef) applyContainer(containerRef, box)
  })

  const PreviewBox = () => {
    const theme = useTheme().surface("dialog")
    const statusColor = () =>
      info().status === "running"
        ? theme.text.feedback.success.base
        : info().status === "exited" && info().exit === 0
          ? theme.text.muted
          : theme.text.feedback.error.base
    return (
      <Show when={layout()}>
        {(box) => (
          <box
            id="shell-output-preview"
            width={box().width}
            height={box().height}
            border={true}
            borderStyle="rounded"
            borderColor={theme.border.base}
            backgroundColor={theme.background.base}
            paddingLeft={1}
            paddingRight={1}
            flexDirection="column"
          >
            <box flexDirection="row" justifyContent="space-between" gap={1} flexShrink={0}>
              <text fg={theme.text.base} attributes={TextAttributes.BOLD} wrapMode="none" truncate flexShrink={1}>
                <span style={{ fg: theme.text.muted }}>$ </span>
                {props.shell.command.split("\n", 1)[0]}
              </text>
              <box flexDirection="row" gap={1} flexShrink={0}>
                <text fg={statusColor()} wrapMode="none">
                  {formatShellStatus(info())}
                </text>
                <Show when={props.total > 1}>
                  <text fg={theme.text.muted} wrapMode="none">
                    {props.index + 1}/{props.total}
                  </text>
                </Show>
              </box>
            </box>
            <Show when={omitted()}>
              <text fg={theme.text.muted} flexShrink={0} wrapMode="none" truncate>
                Earlier output omitted · showing recent output
              </text>
            </Show>
            <scrollbox
              id="shell-output-preview-scroll"
              ref={(value: ScrollBoxRenderable) => {
                scrollRef = value
                props.onScrollRef?.(value)
              }}
              flexGrow={1}
              stickyScroll
              stickyStart="bottom"
              scrollbarOptions={{ visible: false }}
            >
              <text fg={theme.text.base} wrapMode="word">
                {text() ||
                  (output() === undefined
                    ? "Loading output…"
                    : "No captured output. Output redirected to files is not shown here.")}
              </text>
            </scrollbox>
            <Show when={error()}>
              <text fg={theme.text.feedback.error.base} flexShrink={0} wrapMode="none" truncate>
                {error()}
              </text>
            </Show>
          </box>
        )}
      </Show>
    )
  }

  return (
    <Portal
      ref={(container) => {
        if (!(container instanceof BoxRenderable)) return
        containerRef = container
        applyContainer(container, untrack(layout))
      }}
    >
      <ThemeContextProvider context="dialog">
        <PreviewBox />
      </ThemeContextProvider>
    </Portal>
  )
}
