import { TextAttributes } from "@opentui/core"
import { Plugin } from "@opencode/plugin/tui"
import { CustomPullRequests } from "@opencode/schema/custom-pull-requests"
import { batch, createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { useThemes } from "../../context/theme"
import { useDialog } from "../../ui/dialog"
import { DialogPullRequest, PR_STATUS_STYLE, type PullRequestDialogStore } from "./dialog-pull-request"

type PullRequestStatus = keyof typeof PR_STATUS_STYLE
type StatusTab = "active" | "done"

const STATUS_TABS: ReadonlyArray<{
  readonly id: StatusTab
  readonly label: string
  readonly statuses: readonly PullRequestStatus[]
  readonly style: (typeof PR_STATUS_STYLE)[PullRequestStatus]
}> = [
  { id: "active", label: "Active", statuses: ["open", "draft"], style: PR_STATUS_STYLE.open },
  { id: "done", label: "Done", statuses: ["merged", "closed"], style: PR_STATUS_STYLE.merged },
]

type StoreState = {
  epoch: number
  turn: Record<string, number>
  sessions: Record<string, { key: string; urls: string[] }>
  summaries: Record<string, CustomPullRequests.Summary>
  details: Record<string, CustomPullRequests.Detail>
  fileDiffs: Record<string, CustomPullRequests.FileDiffs>
  checks: Record<string, CustomPullRequests.Checks>
  refreshing: Record<string, boolean>
  refreshingChecks: Record<string, boolean>
}

interface PullRequestStore extends PullRequestDialogStore {
  readonly keyFor: (sessionID: string) => string
  readonly urlsFor: (sessionID: string) => readonly string[]
  readonly refreshSession: (sessionID: string, directory: string | undefined) => void
  readonly prefetch: (url: string, directory: string | undefined) => void
  readonly dispose: () => void
}

function createPullRequestStore(context: Plugin.Context): PullRequestStore {
  const [state, setState] = createStore<StoreState>({
    epoch: 0,
    turn: {},
    sessions: {},
    summaries: {},
    details: {},
    fileDiffs: {},
    checks: {},
    refreshing: {},
    refreshingChecks: {},
  })
  const rpc = context.client.rpc(CustomPullRequests.Contract)
  const sessionInflight = new Map<string, string>()
  const detailInflight = new Map<string, Promise<void>>()
  const filesInflight = new Map<string, Promise<void>>()
  const checksInflight = new Map<string, Promise<void>>()

  const bump = (event: { readonly data: { readonly sessionID: string } }) => {
    setState("turn", event.data.sessionID, (n = 0) => n + 1)
  }
  const disposers = [
    context.data.on("session.execution.succeeded", bump),
    context.data.on("session.execution.failed", bump),
    context.data.on("session.execution.interrupted", bump),
    context.data.on("server.connected", () => setState("epoch", (n) => n + 1)),
    rpc.events.on("changed", (event) => setState("turn", event.data.sessionID, (n = 0) => n + 1)),
  ]

  const keyFor = (sessionID: string) => `${state.epoch}:${state.turn[sessionID] ?? 0}`

  const applyList = (sessionID: string, key: string, items: readonly CustomPullRequests.Summary[]) => {
    batch(() => {
      const urls = items.map((item) => item.url)
      items.forEach((item) => setState("summaries", item.url, reconcile(item)))
      setState("sessions", sessionID, { key, urls })
    })
  }

  const refreshSession = (sessionID: string, directory: string | undefined) => {
    const key = keyFor(sessionID)
    if (state.sessions[sessionID]?.key === key) return
    if (sessionInflight.get(sessionID) === key) return
    sessionInflight.set(sessionID, key)

    const options = directory ? { location: { directory } } : undefined
    void rpc
      .list({ sessionID }, options)
      .then((res) => {
        applyList(sessionID, key, res.pullRequests)
        if (!res.pending) {
          prefetchMany(
            res.pullRequests
              .slice(-5)
              .reverse()
              .map((item) => item.url),
            directory,
          )
          return
        }
        return rpc.list({ sessionID, wait: true }, options).then((waited) => {
          applyList(sessionID, key, waited.pullRequests)
          prefetchMany(
            waited.pullRequests
              .slice(-5)
              .reverse()
              .map((item) => item.url),
            directory,
          )
        })
      })
      .catch(() => undefined)
      .finally(() => {
        if (sessionInflight.get(sessionID) === key) sessionInflight.delete(sessionID)
      })
  }

  const applyDetail = (url: string, detail: CustomPullRequests.Detail) => {
    batch(() => {
      setState("details", url, reconcile(detail, { key: "id" }))
      const existing = state.summaries[url]
      setState(
        "summaries",
        url,
        reconcile({
          url,
          label: existing?.label ?? `#${detail.number}`,
          status: detail.status,
          title: detail.title,
          updatedAt: detail.updatedAt,
        }),
      )
    })
  }

  const loadDetail = (url: string, directory: string | undefined, fresh: boolean): Promise<void> => {
    const inflightKey = `${url}:${fresh ? "1" : "0"}`
    const existing = detailInflight.get(inflightKey)
    if (existing) return existing

    const options = directory ? { location: { directory } } : undefined
    const run = (async () => {
      if (fresh) {
        setState("refreshing", url, true)
        const res = await rpc.get({ url, fresh: true }, options).catch(() => undefined)
        if (res?.pullRequest) applyDetail(url, res.pullRequest)
        return
      }
      const res = await rpc.get({ url }, options).catch(() => undefined)
      if (!res) return
      if (res.pullRequest) applyDetail(url, res.pullRequest)
      if (!res.stale) return
      setState("refreshing", url, true)
      const next = await rpc.get({ url, fresh: true }, options).catch(() => undefined)
      if (next?.pullRequest) applyDetail(url, next.pullRequest)
    })().finally(() => {
      setState("refreshing", url, false)
      detailInflight.delete(inflightKey)
    })

    detailInflight.set(inflightKey, run)
    return run
  }

  const prefetch = (url: string, directory: string | undefined) => {
    if (state.details[url]) return
    void loadDetail(url, directory, false)
  }

  const prefetchMany = (urls: readonly string[], directory: string | undefined) => {
    void (async () => {
      for (const url of urls) {
        if (state.details[url]) continue
        await loadDetail(url, directory, false)
      }
    })()
  }

  const loadFiles = (url: string, directory: string | undefined, fresh: boolean): Promise<void> => {
    if (!fresh && state.fileDiffs[url]) return Promise.resolve()
    const key = `${url}:${fresh ? "1" : "0"}`
    const existing = filesInflight.get(key)
    if (existing) return existing
    const options = directory ? { location: { directory } } : undefined
    const run = rpc
      .files({ url, fresh: fresh || undefined }, options)
      .then((res) => {
        if (res.diff) setState("fileDiffs", url, reconcile(res.diff, { key: "path" }))
      })
      .catch(() => undefined)
      .finally(() => {
        filesInflight.delete(key)
      })
    filesInflight.set(key, run)
    return run
  }

  const loadChecks = (url: string, directory: string | undefined, fresh: boolean): Promise<void> => {
    const key = `${url}:${fresh ? "1" : "0"}`
    const existing = checksInflight.get(key)
    if (existing) return existing
    const options = directory ? { location: { directory } } : undefined
    setState("refreshingChecks", url, true)
    const run = rpc
      .checks({ url, fresh: fresh || undefined }, options)
      .then((res) => {
        if (res.checks) setState("checks", url, reconcile(res.checks, { key: "id" }))
      })
      .catch(() => undefined)
      .finally(() => {
        setState("refreshingChecks", url, false)
        checksInflight.delete(key)
      })
    checksInflight.set(key, run)
    return run
  }

  const removeFromSession = (sessionID: string, url: string, directory: string | undefined): Promise<void> => {
    const options = directory ? { location: { directory } } : undefined
    return rpc
      .remove({ sessionID, url }, options)
      .then((res) => {
        applyList(sessionID, keyFor(sessionID), res.pullRequests)
      })
      .catch(() => undefined)
  }

  return {
    keyFor,
    urlsFor: (sessionID) => state.sessions[sessionID]?.urls ?? [],
    summary: (url) => state.summaries[url],
    detail: (url) => state.details[url],
    fileDiffs: (url) => state.fileDiffs[url],
    checks: (url) => state.checks[url],
    refreshing: (url) => Boolean(state.refreshing[url]),
    refreshingChecks: (url) => Boolean(state.refreshingChecks[url]),
    refreshSession,
    prefetch,
    loadDetail,
    loadFiles,
    loadChecks,
    removeFromSession,
    dispose: () => disposers.reverse().forEach((cleanup) => cleanup()),
  }
}

export function SidebarPullRequests(props: { context: Plugin.Context; sessionID: string; store: PullRequestStore }) {
  const theme = props.context.theme
  const themes = useThemes()
  const dialog = useDialog()
  const [activeTab, setActiveTab] = createSignal<StatusTab>("active")
  const [hoveredTab, setHoveredTab] = createSignal<StatusTab>()
  const directory = createMemo(() => {
    const session = props.context.data.session.get(props.sessionID)
    return (session?.location ?? props.context.location)?.directory
  })

  createEffect(() => {
    props.store.keyFor(props.sessionID)
    props.store.refreshSession(props.sessionID, directory())
  })

  const urls = createMemo(() => props.store.urlsFor(props.sessionID))
  const visibleUrls = createMemo(() => {
    const tab = STATUS_TABS.find((item) => item.id === activeTab())!
    return urls().filter((url) => {
      const status = props.store.summary(url)?.status
      return status === undefined || tab.statuses.includes(status)
    })
  })

  return (
    <Show when={urls().length > 0}>
      <box>
        <box flexDirection="row" gap={0}>
          <For each={STATUS_TABS}>
            {(tab) => {
              const active = () => activeTab() === tab.id
              const hovered = () => hoveredTab() === tab.id
              return (
                <box
                  id={`pull-request-tab-${tab.id}`}
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={active() || hovered() ? theme.background.raised.high : undefined}
                  onMouseOver={() => setHoveredTab(tab.id)}
                  onMouseOut={() => setHoveredTab((current) => (current === tab.id ? undefined : current))}
                  onMouseUp={(event) => {
                    event.stopPropagation()
                    setActiveTab(tab.id)
                  }}
                >
                  <text
                    wrapMode="none"
                    attributes={active() ? TextAttributes.BOLD : undefined}
                    fg={active() || hovered() ? theme.text.base : theme.text.muted}
                  >
                    <span style={{ fg: active() ? tab.style[themes.mode()] : theme.text.muted }}>{tab.style.icon}</span>{" "}
                    {tab.label}
                  </text>
                </box>
              )
            }}
          </For>
        </box>
        <For each={visibleUrls()}>
          {(url) => {
            const item = () => props.store.summary(url)
            const badge = () => {
              const status = item()?.status
              return status ? PR_STATUS_STYLE[status] : undefined
            }
            return (
              <box
                flexDirection="row"
                gap={1}
                minWidth={0}
                onMouseOver={() => props.store.prefetch(url, directory())}
                onMouseUp={(event) => {
                  event.stopPropagation()
                  const label = item()?.label ?? url
                  dialog.replace(() => (
                    <DialogPullRequest
                      store={props.store}
                      sessionID={props.sessionID}
                      url={url}
                      label={label}
                      directory={directory()}
                    />
                  ))
                }}
              >
                <text flexShrink={0} fg={badge() ? badge()![themes.mode()] : theme.text.muted}>
                  {badge()?.icon ?? "•"}
                </text>
                <text fg={theme.text.muted} wrapMode="none" truncate>
                  {item()?.label ?? url}
                </text>
              </box>
            )
          }}
        </For>
      </box>
    </Show>
  )
}

export default Plugin.define({
  id: "custom.sidebar.pull-requests",
  setup(context) {
    const store = createPullRequestStore(context)
    context.ui.slot({
      append: "sidebar.content",
      render: (props) => <SidebarPullRequests context={context} sessionID={props.sessionID} store={store} />,
    })
    return () => store.dispose()
  },
})
