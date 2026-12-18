import { RGBA, TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { CustomPullRequests } from "@opencode/schema/custom-pull-requests"
import { openUrl } from "@opencode/util/open"
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { PatchDiff } from "../../component/patch-diff"
import { useConfig } from "../../config"
import { useClipboard } from "../../context/clipboard"
import { Keymap } from "../../context/keymap"
import { useTheme, useThemes } from "../../context/theme"
import { providerColor } from "../../theme/provider-color"
import { DialogHeader, DialogLayout, useDialog } from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { filetype } from "../../util/filetype"
import { getScrollAcceleration } from "../../util/scroll"
import { useTerminalDimensions } from "../../util/terminal-dimensions"

export const PR_STATUS_STYLE = {
  open: { icon: "", label: "Open", dark: RGBA.fromHex("#3fb950"), light: RGBA.fromHex("#1a7f37") },
  draft: { icon: "", label: "Draft", dark: RGBA.fromHex("#8b949e"), light: RGBA.fromHex("#6e7781") },
  merged: { icon: "", label: "Merged", dark: RGBA.fromHex("#a371f7"), light: RGBA.fromHex("#8250df") },
  closed: { icon: "", label: "Closed", dark: RGBA.fromHex("#f85149"), light: RGBA.fromHex("#cf222e") },
} as const

const DESC_LINE_LIMIT = 8
const LOADING_DELAY_MS = 150
const AVATAR_CACHE_LIMIT = 200
const ICON_BOT = "\udb81\udea9"
const ICON_USER = "\uf415"

const avatarCache = new Map<string, Uint8Array | "failed">()
const avatarInflight = new Map<string, Promise<Uint8Array | "failed">>()

function loadAvatar(url: string): Promise<Uint8Array | "failed"> {
  const cached = avatarCache.get(url)
  if (cached) return Promise.resolve(cached)
  const pending = avatarInflight.get(url)
  if (pending) return pending
  const run = fetch(url, { signal: AbortSignal.timeout(5000) })
    .then(async (res) => {
      if (!res.ok || !res.headers.get("content-type")?.startsWith("image/")) return "failed" as const
      return new Uint8Array(await res.arrayBuffer())
    })
    .catch(() => "failed" as const)
    .then((result) => {
      if (avatarCache.size >= AVATAR_CACHE_LIMIT) {
        const oldest = avatarCache.keys().next().value
        if (oldest !== undefined) avatarCache.delete(oldest)
      }
      avatarCache.set(url, result)
      avatarInflight.delete(url)
      return result
    })
  avatarInflight.set(url, run)
  return run
}

function CommentAvatar(props: { author: string; bot?: boolean; url?: string }) {
  const contentTheme = useTheme()
  const initial = () => (props.url ? avatarCache.get(props.url) : undefined)
  const [bytes, setBytes] = createSignal<Uint8Array | undefined>(
    initial() instanceof Uint8Array ? (initial() as Uint8Array) : undefined,
  )
  const [failed, setFailed] = createSignal(initial() === "failed")

  onMount(() => {
    const url = props.url
    if (!url || bytes() || failed()) return
    let active = true
    onCleanup(() => {
      active = false
    })
    void loadAvatar(url).then((result) => {
      if (!active) return
      if (result === "failed") setFailed(true)
      else setBytes(result)
    })
  })

  return (
    <Show
      when={!failed() && bytes()}
      fallback={
        <text flexShrink={0} fg={providerColor(contentTheme, props.author)}>
          {props.bot ? ICON_BOT : ICON_USER}
        </text>
      }
    >
      {(source) => (
        <box width={2} height={1} flexShrink={0}>
          <image
            source={source()}
            fit="cover"
            protocol="auto"
            width={2}
            height={1}
            onError={() => {
              if (props.url) avatarCache.set(props.url, "failed")
              setFailed(true)
            }}
          />
        </box>
      )}
    </Show>
  )
}

export interface PullRequestDialogStore {
  readonly summary: (url: string) => CustomPullRequests.Summary | undefined
  readonly detail: (url: string) => CustomPullRequests.Detail | undefined
  readonly fileDiffs: (url: string) => CustomPullRequests.FileDiffs | undefined
  readonly refreshing: (url: string) => boolean
  readonly loadDetail: (url: string, directory: string | undefined, fresh: boolean) => Promise<void>
  readonly loadFiles: (url: string, directory: string | undefined, fresh: boolean) => Promise<void>
  readonly removeFromSession: (sessionID: string, url: string, directory: string | undefined) => Promise<void>
}

function relativeTime(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return ""
  const seconds = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (seconds < 60) return "now"
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return iso.slice(0, 10)
}

export function DialogPullRequest(props: {
  store: PullRequestDialogStore
  sessionID: string
  url: string
  label: string
  directory?: string
}) {
  const dialog = useDialog()
  const clipboard = useClipboard()
  const toast = useToast()
  const theme = useTheme().surface("dialog")
  const contentTheme = useTheme()
  const themes = useThemes()
  const dimensions = useTerminalDimensions()
  const config = useConfig().data
  const [settled, setSettled] = createSignal(Boolean(props.store.detail(props.url)))
  const [showLoading, setShowLoading] = createSignal(false)
  const [copied, setCopied] = createSignal(false)
  const [descExpanded, setDescExpanded] = createSignal(false)
  const [allExpanded, setAllExpanded] = createSignal<boolean | undefined>(undefined)
  const [overrides, setOverrides] = createStore<Record<string, boolean>>({})
  const [fullFileDiff, setFullFileDiff] = createStore<Record<string, boolean>>({})
  let scroll: ScrollBoxRenderable | undefined

  dialog.setSize("xlarge")
  dialog.setCentered(true)

  const maxHeight = createMemo(() => Math.max(10, Math.floor(dimensions().height * 0.8) - 8))
  const summary = createMemo(() => props.store.summary(props.url))
  const detail = createMemo(() => props.store.detail(props.url))
  const fileDiffMap = createMemo(() => new Map((props.store.fileDiffs(props.url)?.files ?? []).map((f) => [f.path, f])))
  const refreshing = createMemo(() => props.store.refreshing(props.url))

  onMount(() => {
    let active = true
    const timer = detail() ? undefined : setTimeout(() => active && setShowLoading(true), LOADING_DELAY_MS)
    onCleanup(() => {
      active = false
      if (timer) clearTimeout(timer)
    })
    void props.store.loadDetail(props.url, props.directory, false).finally(() => {
      if (!active) return
      if (timer) clearTimeout(timer)
      setShowLoading(false)
      setSettled(true)
    })
  })

  const status = createMemo(() => detail()?.status ?? summary()?.status)
  const badge = createMemo(() => (status() ? PR_STATUS_STYLE[status()!] : undefined))
  const badgeColor = createMemo(() => (badge() ? badge()![themes.mode()] : theme.text.muted))

  const bodyLines = createMemo(() => {
    const body = detail()?.body ?? ""
    return body.length > 0 ? body.split("\n") : []
  })
  const descTruncated = createMemo(() => bodyLines().length > DESC_LINE_LIMIT)
  const visibleDescription = createMemo(() => {
    const lines = bodyLines()
    if (lines.length === 0) return ""
    if (descExpanded() || lines.length <= DESC_LINE_LIMIT) return lines.join("\n")
    return lines.slice(0, DESC_LINE_LIMIT).join("\n")
  })
  const hiddenLineCount = createMemo(() => Math.max(0, bodyLines().length - DESC_LINE_LIMIT))

  const isThreadExpanded = (id: string): boolean => {
    if (overrides[id] !== undefined) return overrides[id]!
    return allExpanded() ?? true
  }

  const toggleThread = (id: string) => {
    setOverrides(id, !isThreadExpanded(id))
  }

  const toggleAllThreads = () => {
    const threads = detail()?.threads ?? []
    if (threads.length === 0) return
    const anyCollapsed = threads.some((thread) => !isThreadExpanded(thread.id))
    setAllExpanded(anyCollapsed)
    threads.forEach((thread) => setOverrides(thread.id, undefined as unknown as boolean))
  }

  const toggleDesc = () => {
    if (!descTruncated()) return
    setDescExpanded((v) => !v)
  }

  const openInBrowser = () => {
    void openUrl(props.url).catch(toast.error)
  }

  const copyUrl = () => {
    void clipboard
      .write(props.url)
      .then(() => {
        setCopied(true)
        toast.show({ message: "PR URL copied", variant: "info" })
      })
      .catch(toast.error)
  }

  const refresh = () => {
    void props.store.loadDetail(props.url, props.directory, true).finally(() => setSettled(true))
    if (props.store.fileDiffs(props.url)) void props.store.loadFiles(props.url, props.directory, true)
  }

  const toggleFileDiff = (id: string) => {
    const next = !fullFileDiff[id]
    setFullFileDiff(id, next)
    if (next) void props.store.loadFiles(props.url, props.directory, false)
  }

  const removePr = () => {
    void props.store.removeFromSession(props.sessionID, props.url, props.directory).then(() => {
      toast.show({ message: `Removed ${props.label} from PR list`, variant: "info" })
      dialog.clear()
    })
  }

  Keymap.createLayer(() => ({
    mode: "modal",
    commands: [
      { bind: "up", title: "Scroll up", group: "Pull Request", run: () => scroll?.scrollBy(-1) },
      { bind: "down", title: "Scroll down", group: "Pull Request", run: () => scroll?.scrollBy(1) },
      { bind: "k", title: "Scroll up", group: "Pull Request", run: () => scroll?.scrollBy(-1) },
      { bind: "j", title: "Scroll down", group: "Pull Request", run: () => scroll?.scrollBy(1) },
      { bind: "pageup", title: "Previous page", group: "Pull Request", run: () => scroll?.scrollBy(-maxHeight()) },
      { bind: "pagedown", title: "Next page", group: "Pull Request", run: () => scroll?.scrollBy(maxHeight()) },
      { bind: "d", title: "Toggle description", group: "Pull Request", run: toggleDesc },
      { bind: "e", title: "Expand/collapse threads", group: "Pull Request", run: toggleAllThreads },
      { bind: "o", title: "Open in browser", group: "Pull Request", run: openInBrowser },
      { bind: "return", title: "Open in browser", group: "Pull Request", run: openInBrowser },
      { bind: "y", title: "Copy URL", group: "Pull Request", run: copyUrl },
      { bind: "r", title: "Refresh", group: "Pull Request", run: refresh },
      { bind: "x", title: "Remove from list", group: "Pull Request", run: removePr },
    ],
  }))

  const hasThreads = createMemo(() => (detail()?.threads.length ?? 0) > 0)
  const footerActions = createMemo(() => ({
    secondary: [
      ...(descTruncated()
        ? [{ title: descExpanded() ? "less desc" : "more desc", key: "d", onTrigger: toggleDesc }]
        : []),
      ...(hasThreads() ? [{ title: "threads", key: "e", onTrigger: toggleAllThreads }] : []),
      { title: copied() ? "copied ✓" : "copy url", key: "y", onTrigger: copyUrl },
      { title: refreshing() ? "refreshing…" : "refresh", key: "r", onTrigger: refresh },
      { title: "remove", key: "x", onTrigger: removePr },
    ],
    primary: [{ title: "open in browser", key: "o", onTrigger: openInBrowser }],
  }))

  return (
    <DialogLayout
      header={
        <DialogHeader
          titleView={
            <box flexDirection="row" gap={1} minWidth={0}>
              <text flexShrink={0} fg={badgeColor()}>
                {badge()?.icon ?? "•"}
              </text>
              <text attributes={TextAttributes.BOLD} fg={theme.text.base} wrapMode="none" truncate>
                {props.label}
              </text>
              <Show when={badge()}>
                {(b) => (
                  <text flexShrink={0} fg={badgeColor()}>
                    {b().label}
                  </text>
                )}
              </Show>
            </box>
          }
        />
      }
      footer={{ actions: footerActions() }}
      legacyFooter={
        <box flexDirection="row" justifyContent="space-between" gap={2}>
          <box flexDirection="row" gap={2}>
            <Show when={descTruncated()}>
              <text fg={theme.text.muted} onMouseUp={toggleDesc}>
                <span style={{ fg: theme.text.base }}>d</span> {descExpanded() ? "less desc" : "more desc"}
              </text>
            </Show>
            <Show when={hasThreads()}>
              <text fg={theme.text.muted} onMouseUp={toggleAllThreads}>
                <span style={{ fg: theme.text.base }}>e</span> threads
              </text>
            </Show>
            <text fg={theme.text.muted} onMouseUp={copyUrl}>
              <span style={{ fg: theme.text.base }}>y</span> {copied() ? "copied ✓" : "copy url"}
            </text>
            <text fg={theme.text.muted} onMouseUp={refresh}>
              <span style={{ fg: theme.text.base }}>r</span> {refreshing() ? "refreshing…" : "refresh"}
            </text>
            <text fg={theme.text.muted} onMouseUp={removePr}>
              <span style={{ fg: theme.text.base }}>x</span> remove
            </text>
          </box>
          <text fg={theme.text.muted} onMouseUp={openInBrowser}>
            <span style={{ fg: theme.text.base }}>o</span> open in browser
          </text>
        </box>
      }
    >
      <Show
        when={detail()}
        fallback={
          <Show
            when={settled()}
            fallback={
              <Show when={showLoading()} fallback={<box height={1} />}>
                <text fg={theme.text.muted}>Loading pull request…</text>
              </Show>
            }
          >
            <box gap={1}>
              <Show when={summary()?.title}>
                {(title) => (
                  <text attributes={TextAttributes.BOLD} fg={theme.text.base} wrapMode="word">
                    {title()}
                  </text>
                )}
              </Show>
              <text fg={theme.text.muted}>
                Unable to load pull request details — press r to retry or o for browser.
              </text>
              <text fg={theme.text.muted} wrapMode="word">
                {props.url}
              </text>
            </box>
          </Show>
        }
      >
        {(pr) => (
          <box gap={1}>
            <box>
              <text attributes={TextAttributes.BOLD} fg={theme.text.base} wrapMode="word">
                {pr().title}
              </text>
              <text fg={theme.text.muted} wrapMode="none" truncate>
                <Show when={pr().author}>@{pr().author} · </Show>
                <span style={{ fg: PR_STATUS_STYLE.open[themes.mode()] }}>+{pr().additions}</span>{" "}
                <span style={{ fg: PR_STATUS_STYLE.closed[themes.mode()] }}>-{pr().deletions}</span> (
                {pr().changedFiles} {pr().changedFiles === 1 ? "file" : "files"})
                <Show when={pr().comments > 0}>
                  {" "}
                  · {pr().comments} {pr().comments === 1 ? "comment" : "comments"}
                </Show>
              </text>
              <Show when={pr().headRef || pr().baseRef}>
                <text fg={theme.text.muted} wrapMode="none" truncate>
                  {pr().headRef} → {pr().baseRef}
                </text>
              </Show>
            </box>
            <scrollbox
              ref={(el: ScrollBoxRenderable) => {
                scroll = el
              }}
              maxHeight={maxHeight()}
              scrollAcceleration={getScrollAcceleration(config)}
            >
              <box gap={1}>
                <box>
                  <Show
                    when={visibleDescription().length > 0}
                    fallback={<text fg={theme.text.muted}>No description provided.</text>}
                  >
                    <markdown
                      syntaxStyle={themes.currentSyntax()}
                      content={visibleDescription()}
                      tableOptions={{ style: "grid", cellPaddingX: 1, borderColor: theme.border.base }}
                      conceal={true}
                      fg={theme.text.base}
                    />
                  </Show>
                  <Show when={descTruncated()}>
                    <box onMouseUp={toggleDesc}>
                      <text fg={theme.text.muted}>
                        {descExpanded()
                          ? "▾ Show less"
                          : `▸ Show more (+${hiddenLineCount()} ${hiddenLineCount() === 1 ? "line" : "lines"})`}
                      </text>
                    </box>
                  </Show>
                </box>
                <Show when={pr().threads.length > 0}>
                  <box gap={1}>
                    <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
                      Unresolved Review Threads
                      <span style={{ fg: theme.text.muted }}>
                        {" "}
                        (
                        {pr().unresolved > pr().threads.length
                          ? `showing ${pr().threads.length} of ${pr().unresolved}`
                          : pr().unresolved}
                        )
                      </span>
                    </text>
                    <box gap={1}>
                      <For each={pr().threads}>
                        {(thread) => {
                          const expanded = () => isThreadExpanded(thread.id)
                          const first = () => thread.comments[0]
                          const location = () => {
                            if (thread.line === undefined) return thread.path
                            if (thread.startLine !== undefined && thread.startLine !== thread.line)
                              return `${thread.path}:${thread.startLine}-${thread.line}`
                            return `${thread.path}:${thread.line}`
                          }
                          const showFullDiff = () => Boolean(fullFileDiff[thread.id])
                          const threadPatch = createMemo(() => {
                            if (!showFullDiff()) return thread.patch
                            const filePatch = fileDiffMap().get(thread.path)?.patch
                            if (!filePatch) return thread.patch
                            return `--- a/${thread.path}\n+++ b/${thread.path}\n${filePatch}\n`
                          })
                          return (
                            <box border={true} borderStyle="rounded" borderColor={theme.border.base}>
                              <box
                                flexDirection="row"
                                justifyContent="space-between"
                                gap={1}
                                paddingLeft={1}
                                paddingRight={1}
                                backgroundColor={theme.background.raised.base}
                                onMouseUp={(event) => {
                                  event.stopPropagation()
                                  toggleThread(thread.id)
                                }}
                              >
                                <text fg={theme.text.base} wrapMode="none" truncate>
                                  <span style={{ fg: theme.text.muted }}>{expanded() ? "▾ " : "▸ "}</span>
                                  {location()}
                                  <Show when={thread.outdated}>
                                    <span style={{ fg: theme.text.feedback.warning.base }}> Outdated</span>
                                  </Show>
                                </text>
                                <box flexDirection="row" gap={1} flexShrink={0}>
                                  <Show when={expanded()}>
                                    <text
                                      fg={theme.text.muted}
                                      onMouseUp={(event) => {
                                        event.stopPropagation()
                                        toggleFileDiff(thread.id)
                                      }}
                                    >
                                      {showFullDiff() ? "hunk" : "file diff"}
                                    </text>
                                  </Show>
                                  <Show when={first()?.url}>
                                    {(url) => (
                                      <text
                                        fg={theme.text.muted}
                                        onMouseUp={(event) => {
                                          event.stopPropagation()
                                          void openUrl(url()).catch(toast.error)
                                        }}
                                      >
                                        ↗
                                      </text>
                                    )}
                                  </Show>
                                </box>
                              </box>
                              <Show
                                when={expanded()}
                                fallback={
                                  <Show when={first()}>
                                    {(c) => (
                                      <text
                                        fg={theme.text.muted}
                                        paddingLeft={2}
                                        paddingRight={1}
                                        wrapMode="none"
                                        truncate
                                      >
                                        @{c().author}: {thread.excerpt}
                                      </text>
                                    )}
                                  </Show>
                                }
                              >
                                <Show when={threadPatch()}>
                                  {(diff) => (
                                    <box border={["top"]} borderColor={theme.border.base}>
                                      <PatchDiff
                                        diff={diff()}
                                        hunkFg={contentTheme.diff.text.hunkHeader}
                                        view="unified"
                                        filetype={filetype(thread.path)}
                                        syntaxStyle={themes.currentSyntax()}
                                        showLineNumbers={true}
                                        width="100%"
                                        wrapMode="none"
                                        fg={contentTheme.text.base}
                                        addedBg={contentTheme.diff.background.added}
                                        removedBg={contentTheme.diff.background.removed}
                                        contextBg={contentTheme.diff.background.context}
                                        addedSignColor={contentTheme.diff.highlight.added}
                                        removedSignColor={contentTheme.diff.highlight.removed}
                                        lineNumberFg={contentTheme.diff.lineNumber.text}
                                        lineNumberBg={contentTheme.diff.background.context}
                                        addedLineNumberBg={contentTheme.diff.lineNumber.background.added}
                                        removedLineNumberBg={contentTheme.diff.lineNumber.background.removed}
                                      />
                                    </box>
                                  )}
                                </Show>
                                <For each={thread.comments}>
                                  {(comment) => {
                                    const age = () => relativeTime(comment.createdAt)
                                    return (
                                      <box
                                        border={["top"]}
                                        borderColor={theme.border.base}
                                        paddingLeft={1}
                                        paddingRight={1}
                                        gap={1}
                                      >
                                        <box flexDirection="row" justifyContent="space-between" gap={1}>
                                          <box flexDirection="row" gap={1} minWidth={0}>
                                            <CommentAvatar
                                              author={comment.author}
                                              bot={comment.bot}
                                              url={comment.avatarUrl}
                                            />
                                            <text fg={theme.text.base} wrapMode="none" truncate>
                                              <b>{comment.author}</b>
                                              <Show when={comment.bot}>
                                                <span style={{ fg: theme.text.muted }}> [bot]</span>
                                              </Show>
                                              <Show when={age()}>
                                                <span style={{ fg: theme.text.muted }}> · {age()}</span>
                                              </Show>
                                            </text>
                                          </box>
                                          <text
                                            flexShrink={0}
                                            fg={theme.text.muted}
                                            onMouseUp={(event) => {
                                              event.stopPropagation()
                                              void openUrl(comment.url).catch(toast.error)
                                            }}
                                          >
                                            ↗
                                          </text>
                                        </box>
                                        <markdown
                                          syntaxStyle={themes.currentSyntax()}
                                          content={comment.body}
                                          tableOptions={{
                                            style: "grid",
                                            cellPaddingX: 1,
                                            borderColor: theme.border.base,
                                          }}
                                          conceal={true}
                                          fg={theme.text.base}
                                        />
                                      </box>
                                    )
                                  }}
                                </For>
                                <Show when={thread.more}>
                                  {(more) => (
                                    <box
                                      border={["top"]}
                                      borderColor={theme.border.base}
                                      paddingLeft={1}
                                      paddingRight={1}
                                    >
                                      <text fg={theme.text.muted}>
                                        +{more()} more {more() === 1 ? "reply" : "replies"} on GitHub
                                      </text>
                                    </box>
                                  )}
                                </Show>
                              </Show>
                            </box>
                          )
                        }}
                      </For>
                    </box>
                  </box>
                </Show>
              </box>
            </scrollbox>
          </box>
        )}
      </Show>
    </DialogLayout>
  )
}
