import { RGBA, TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { Plugin } from "@opencode/plugin/tui"
import { CustomPullRequests } from "@opencode/schema/custom-pull-requests"
import { openUrl } from "@opencode/util/open"
import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useConfig } from "../../config"
import { useClipboard } from "../../context/clipboard"
import { Keymap } from "../../context/keymap"
import { useTheme, useThemes } from "../../context/theme"
import { DialogHeader, DialogLayout, useDialog } from "../../ui/dialog"
import { useToast } from "../../ui/toast"
import { getScrollAcceleration } from "../../util/scroll"
import { useTerminalDimensions } from "../../util/terminal-dimensions"

const STATUS_STYLE = {
  open: { icon: "", label: "Open", dark: RGBA.fromHex("#3fb950"), light: RGBA.fromHex("#1a7f37") },
  draft: { icon: "", label: "Draft", dark: RGBA.fromHex("#8b949e"), light: RGBA.fromHex("#6e7781") },
  merged: { icon: "", label: "Merged", dark: RGBA.fromHex("#a371f7"), light: RGBA.fromHex("#8250df") },
  closed: { icon: "", label: "Closed", dark: RGBA.fromHex("#f85149"), light: RGBA.fromHex("#cf222e") },
} as const

const DESC_LINE_LIMIT = 8

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ""
  )
}

function DialogPullRequest(props: {
  context: Plugin.Context
  url: string
  label: string
  status?: CustomPullRequests.Status
  directory?: string
}) {
  const dialog = useDialog()
  const clipboard = useClipboard()
  const toast = useToast()
  const theme = useTheme().surface("dialog")
  const themes = useThemes()
  const dimensions = useTerminalDimensions()
  const config = useConfig().data
  const [nonce, setNonce] = createSignal(0)
  const [copied, setCopied] = createSignal(false)
  const [descExpanded, setDescExpanded] = createSignal(false)
  const [openThreads, setOpenThreads] = createStore<Record<string, boolean>>({})
  let scroll: ScrollBoxRenderable | undefined

  dialog.setSize("large")
  dialog.setCentered(true)

  const maxHeight = createMemo(() => Math.max(8, Math.floor(dimensions().height * 0.72) - 8))
  const [detail] = createResource(
    () => ({ url: props.url, directory: props.directory, force: nonce() > 0, nonce: nonce() }),
    (source) =>
      props.context.client
        .rpc(CustomPullRequests.Contract)
        .get({ url: source.url, force: source.force || undefined }, { location: { directory: source.directory } })
        .then((res) => res.pullRequest)
        .catch(() => undefined),
  )

  const status = createMemo(() => detail()?.status ?? props.status)
  const badge = createMemo(() => (status() ? STATUS_STYLE[status()!] : undefined))
  const badgeColor = createMemo(() => (badge() ? badge()![themes.mode()] : theme.text.muted))

  const bodyLines = createMemo(() => {
    const trimmed = detail()?.body.trim() ?? ""
    return trimmed.length > 0 ? trimmed.split(/\r?\n/) : []
  })
  const descTruncated = createMemo(() => bodyLines().length > DESC_LINE_LIMIT)
  const visibleDescription = createMemo(() => {
    const lines = bodyLines()
    if (lines.length === 0) return ""
    if (descExpanded() || lines.length <= DESC_LINE_LIMIT) return lines.join("\n")
    return lines.slice(0, DESC_LINE_LIMIT).join("\n")
  })
  const hiddenLineCount = createMemo(() => Math.max(0, bodyLines().length - DESC_LINE_LIMIT))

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

  const refresh = () => setNonce((n) => n + 1)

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
      { bind: "o", title: "Open in browser", group: "Pull Request", run: openInBrowser },
      { bind: "return", title: "Open in browser", group: "Pull Request", run: openInBrowser },
      { bind: "y", title: "Copy URL", group: "Pull Request", run: copyUrl },
      { bind: "r", title: "Refresh", group: "Pull Request", run: refresh },
    ],
  }))

  const footerActions = createMemo(() => ({
    secondary: [
      ...(descTruncated()
        ? [{ title: descExpanded() ? "less desc" : "more desc", key: "d", onTrigger: toggleDesc }]
        : []),
      { title: copied() ? "copied ✓" : "copy url", key: "y", onTrigger: copyUrl },
      { title: "refresh", key: "r", onTrigger: refresh },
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
            <text fg={theme.text.muted} onMouseUp={copyUrl}>
              <span style={{ fg: theme.text.base }}>y</span> {copied() ? "copied ✓" : "copy url"}
            </text>
            <text fg={theme.text.muted} onMouseUp={refresh}>
              <span style={{ fg: theme.text.base }}>r</span> refresh
            </text>
          </box>
          <text fg={theme.text.muted} onMouseUp={openInBrowser}>
            <span style={{ fg: theme.text.base }}>o</span> open in browser
          </text>
        </box>
      }
    >
      <Show when={!detail.loading} fallback={<text fg={theme.text.muted}>Loading pull request…</text>}>
        <Show
          when={detail()}
          fallback={
            <box gap={1}>
              <text fg={theme.text.muted}>Unable to load pull request details.</text>
              <text fg={theme.text.muted} wrapMode="word">
                {props.url}
              </text>
            </box>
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
                  <span style={{ fg: STATUS_STYLE.open[themes.mode()] }}>+{pr().additions}</span>{" "}
                  <span style={{ fg: STATUS_STYLE.closed[themes.mode()] }}>-{pr().deletions}</span> ({pr().changedFiles}{" "}
                  {pr().changedFiles === 1 ? "file" : "files"})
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
                  <Show when={pr().unresolvedThreads.length > 0}>
                    <box gap={1}>
                      <text attributes={TextAttributes.BOLD} fg={theme.text.base}>
                        Unresolved Review Threads
                        <span style={{ fg: theme.text.muted }}> ({pr().unresolvedThreads.length})</span>
                      </text>
                      <box gap={1}>
                        <For each={pr().unresolvedThreads}>
                          {(thread) => {
                            const expanded = () => Boolean(openThreads[thread.id])
                            const first = () => thread.comments[0]
                            const replies = () => Math.max(0, thread.comments.length - 1)
                            const location = () =>
                              thread.line !== undefined ? `${thread.path}:${thread.line}` : thread.path
                            return (
                              <box>
                                <box
                                  flexDirection="row"
                                  justifyContent="space-between"
                                  gap={1}
                                  onMouseUp={(event) => {
                                    event.stopPropagation()
                                    setOpenThreads(thread.id, !expanded())
                                  }}
                                >
                                  <text fg={theme.text.base} wrapMode="none" truncate>
                                    <span style={{ fg: theme.text.muted }}>{expanded() ? "▾ " : "▸ "}</span>
                                    <b>{location()}</b>
                                    <Show when={first()}>
                                      {(c) => <span style={{ fg: theme.text.muted }}> @{c().author}</span>}
                                    </Show>
                                    <Show when={replies() > 0}>
                                      <span style={{ fg: theme.text.muted }}>
                                        {" "}
                                        · {replies()} {replies() === 1 ? "reply" : "replies"}
                                      </span>
                                    </Show>
                                    <Show when={thread.outdated}>
                                      <span style={{ fg: theme.text.muted }}> [outdated]</span>
                                    </Show>
                                  </text>
                                  <Show when={first()?.url}>
                                    {(url) => (
                                      <text
                                        flexShrink={0}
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
                                <Show
                                  when={expanded()}
                                  fallback={
                                    <Show when={first()}>
                                      {(c) => (
                                        <text fg={theme.text.muted} paddingLeft={2} wrapMode="none" truncate>
                                          {firstLine(c().body)}
                                        </text>
                                      )}
                                    </Show>
                                  }
                                >
                                  <box paddingLeft={2} gap={1}>
                                    <For each={thread.comments}>
                                      {(comment) => (
                                        <box>
                                          <text fg={theme.text.muted}>@{comment.author}</text>
                                          <markdown
                                            syntaxStyle={themes.currentSyntax()}
                                            content={comment.body.trim()}
                                            tableOptions={{
                                              style: "grid",
                                              cellPaddingX: 1,
                                              borderColor: theme.border.base,
                                            }}
                                            conceal={true}
                                            fg={theme.text.base}
                                          />
                                        </box>
                                      )}
                                    </For>
                                  </box>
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
      </Show>
    </DialogLayout>
  )
}

export function SidebarPullRequests(props: { context: Plugin.Context; sessionID: string }) {
  const [view, updateView] = props.context.storage.store("view", { initial: { open: true } })
  const theme = props.context.theme
  const themes = useThemes()
  const dialog = useDialog()
  const session = createMemo(() => props.context.data.session.get(props.sessionID))
  const directory = createMemo(() => (session()?.location ?? props.context.location)?.directory)
  // Tool output updates in place, so the idle marker that closes each turn is what surfaces new links.
  const revision = createMemo(() => props.context.data.session.message.list(props.sessionID)?.length ?? 0)
  const [result] = createResource(
    () => ({ sessionID: props.sessionID, directory: directory(), revision: revision() }),
    (source) =>
      props.context.client
        .rpc(CustomPullRequests.Contract)
        .list({ sessionID: source.sessionID }, { location: { directory: source.directory } })
        .catch(() => undefined),
  )
  const items = createMemo(() => result()?.pullRequests ?? [])

  return (
    <Show when={items().length > 0}>
      <box>
        <box
          flexDirection="row"
          gap={1}
          onMouseDown={() => {
            if (items().length <= 2) return
            void updateView((draft) => {
              draft.open = !draft.open
            }).catch((error) => console.error("Failed to persist pull requests sidebar state", error))
          }}
        >
          <Show when={items().length > 2}>
            <text fg={theme.text.base}>{view.open ? "▼" : "▶"}</text>
          </Show>
          <text fg={theme.text.base}>
            <b>Pull Requests</b>
            <Show when={items().length > 2 && !view.open}>
              <span style={{ fg: theme.text.muted }}> ({items().length})</span>
            </Show>
          </text>
        </box>
        <Show when={items().length <= 2 || view.open}>
          <For each={items()}>
            {(item) => {
              const badge = () => (item.status ? STATUS_STYLE[item.status] : undefined)
              return (
                <box
                  flexDirection="row"
                  gap={1}
                  minWidth={0}
                  onMouseUp={(event) => {
                    event.stopPropagation()
                    dialog.replace(() => (
                      <DialogPullRequest
                        context={props.context}
                        url={item.url}
                        label={item.label}
                        status={item.status}
                        directory={directory()}
                      />
                    ))
                  }}
                >
                  <text flexShrink={0} fg={badge() ? badge()![themes.mode()] : theme.text.muted}>
                    {badge()?.icon ?? "•"}
                  </text>
                  <text fg={theme.text.muted} wrapMode="none" truncate>
                    {item.label}
                  </text>
                </box>
              )
            }}
          </For>
        </Show>
      </box>
    </Show>
  )
}

export default Plugin.define({
  id: "custom.sidebar.pull-requests",
  setup(context) {
    context.ui.slot({
      append: "sidebar.content",
      render: (props) => <SidebarPullRequests context={context} sessionID={props.sessionID} />,
    })
  },
})
