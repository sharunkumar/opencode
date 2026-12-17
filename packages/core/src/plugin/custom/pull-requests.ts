export * as CustomPullRequestsPlugin from "./pull-requests.js"

import { define } from "@opencode/plugin/effect/plugin"
import { CustomPullRequests } from "@opencode/schema/custom-pull-requests"
import { Session as SessionSchema } from "@opencode/schema/session"
import { SessionMessage as SessionMessageSchema } from "@opencode/schema/session-message"
import { AppProcess } from "@opencode/util/process"
import { Clock, Deferred, Effect, Option, Schema, Semaphore } from "effect"
import { ChildProcess } from "effect/process"
import { Session } from "../../session.js"
import { SessionMessage } from "../../session/message.js"
import {
  cleanMarkdown,
  detailMetaQuery,
  detailThreadsQuery,
  excerptOf,
  extractPullRequestsFromText,
  messageTexts,
  parseDetailMeta,
  parseDetailThreads,
  parsePullRequestUrl,
  parseSummaries,
  resolveStatus,
  summaryQuery,
  tailPatch,
} from "./pull-requests-format.js"

export {
  cleanMarkdown,
  detailMetaQuery,
  detailThreadsQuery,
  excerptOf,
  extractPullRequestsFromText,
  parseDetailMeta,
  parseDetailThreads,
  parseSummaries,
  summaryQuery,
  tailPatch,
}

const Options = Schema.Struct({ hosts: Schema.optional(Schema.Array(Schema.String)) })

const GhPull = Schema.fromJsonString(
  Schema.Struct({
    state: Schema.String,
    draft: Schema.optional(Schema.Boolean),
    merged: Schema.optional(Schema.Boolean),
  }),
)

const OPEN_TTL_MS = 2 * 60_000
const CLOSED_TTL_MS = 30 * 60_000
const FAIL_BASE_MS = 5 * 60_000
const FAIL_CAP_MS = 30 * 60_000
const BATCH_SIZE = 50
const PRELOAD_COUNT = 5
const SESSION_LRU = 200
const SUMMARY_LRU = 1000
const DETAIL_LRU = 100
const PAGE_SIZE = 200

type Cached<A> = { readonly value?: A; readonly at: number; readonly failures: number }
type SessionIndex = {
  watermark?: SessionMessageSchema.ID
  seq: number
  readonly prs: Map<string, { readonly host: string; readonly label: string; seen: number }>
}

export type GhRunner = (
  host: string,
  query: string,
  kind: "summaries" | "meta" | "threads",
) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string } | undefined>

export type SessionReader = Pick<Session.Interface, "messages">

function touchLru<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  map.delete(key)
  map.set(key, value)
  if (map.size <= limit) return
  const oldest = map.keys().next().value
  if (oldest !== undefined) map.delete(oldest)
}

function getLru<K, V>(map: Map<K, V>, key: K): V | undefined {
  const value = map.get(key)
  if (value === undefined) return undefined
  map.delete(key)
  map.set(key, value)
  return value
}

function failureBackoff(failures: number): number {
  return Math.min(FAIL_CAP_MS, FAIL_BASE_MS * 2 ** Math.max(0, failures - 1))
}

function isSummaryDue(entry: Cached<CustomPullRequests.Summary> | undefined, now: number): boolean {
  if (!entry) return true
  if (!entry.value) return now - entry.at >= failureBackoff(entry.failures)
  if (entry.value.status === "merged") return false
  if (entry.value.status === "closed") return now - entry.at >= CLOSED_TTL_MS
  return now - entry.at >= OPEN_TTL_MS
}

function isDetailStale(
  entry: Cached<CustomPullRequests.Detail> | undefined,
  summary: CustomPullRequests.Summary | undefined,
  now: number,
): boolean {
  if (!entry?.value) return true
  if (entry.value.status === "merged") return false
  if (summary?.updatedAt && summary.updatedAt > entry.value.updatedAt) return true
  return now - entry.at >= OPEN_TTL_MS
}

function shouldSkipFailure(entry: Cached<unknown> | undefined, now: number): boolean {
  return Boolean(entry && !entry.value && now - entry.at < failureBackoff(entry.failures))
}

export function createPullRequestStore(runGh: GhRunner) {
  const sessions = new Map<string, SessionIndex>()
  const summaries = new Map<string, Cached<CustomPullRequests.Summary>>()
  const details = new Map<string, Cached<CustomPullRequests.Detail>>()
  const inflight = new Map<string, Deferred.Deferred<void>>()
  const gh = Semaphore.makeUnsafe(2)
  const preloadLock = Semaphore.makeUnsafe(1)

  const recordSummaryFailure = (url: string, now: number) => {
    const prev = summaries.get(url)
    touchLru(summaries, url, { value: prev?.value, at: now, failures: (prev?.failures ?? 0) + 1 }, SUMMARY_LRU)
  }

  const recordDetailFailure = (url: string, now: number) => {
    const prev = details.get(url)
    touchLru(details, url, { value: prev?.value, at: now, failures: (prev?.failures ?? 0) + 1 }, DETAIL_LRU)
  }

  const scanSession = Effect.fn("CustomPullRequests.scanSession")(function* (
    reader: SessionReader,
    sessionID: SessionSchema.ID,
  ) {
    let entry = getLru(sessions, sessionID)
    if (!entry) {
      entry = { seq: 0, prs: new Map() }
      touchLru(sessions, sessionID, entry, SESSION_LRU)
    }

    const scanPages = (startCursor?: SessionMessageSchema.ID) =>
      Effect.gen(function* () {
        let cursor = startCursor
        let hitUnsettled = false
        while (true) {
          const page = yield* reader
            .messages({
              sessionID,
              order: "asc",
              limit: PAGE_SIZE,
              ...(cursor ? { cursor: { id: cursor, direction: "next" as const } } : {}),
            })
            .pipe(Effect.catch(() => Effect.succeed([] as SessionMessage.Info[])))

          if (page.length === 0) break
          for (const message of page) {
            const settled = message.type !== "assistant" || message.time.completed !== undefined
            for (const text of messageTexts(message)) {
              for (const ref of extractPullRequestsFromText(text)) {
                entry.prs.set(ref.url, { host: ref.host, label: ref.label, seen: ++entry.seq })
              }
            }
            if (!settled) {
              hitUnsettled = true
              continue
            }
            if (!hitUnsettled) entry.watermark = message.id
          }
          if (page.length < PAGE_SIZE) break
          const lastID = page[page.length - 1]!.id
          if (lastID === cursor) break
          cursor = lastID
        }
      })

    if (entry.watermark) {
      const firstPage = yield* reader
        .messages({
          sessionID,
          order: "asc",
          limit: PAGE_SIZE,
          cursor: { id: entry.watermark, direction: "next" },
        })
        .pipe(Effect.catch(() => Effect.succeed([] as SessionMessage.Info[])))

      if (firstPage.length === 0) {
        const latest = yield* reader
          .messages({ sessionID, order: "desc", limit: 1 })
          .pipe(Effect.catch(() => Effect.succeed([] as SessionMessage.Info[])))
        if (latest[0] && latest[0].id !== entry.watermark) {
          entry.watermark = undefined
          entry.prs.clear()
          entry.seq = 0
          yield* scanPages(undefined)
        }
        return entry
      }

      let hitUnsettled = false
      for (const message of firstPage) {
        const settled = message.type !== "assistant" || message.time.completed !== undefined
        for (const text of messageTexts(message)) {
          for (const ref of extractPullRequestsFromText(text)) {
            entry.prs.set(ref.url, { host: ref.host, label: ref.label, seen: ++entry.seq })
          }
        }
        if (!settled) {
          hitUnsettled = true
          continue
        }
        if (!hitUnsettled) entry.watermark = message.id
      }
      if (firstPage.length === PAGE_SIZE) yield* scanPages(firstPage[firstPage.length - 1]!.id)
      return entry
    }

    yield* scanPages(undefined)
    return entry
  })

  const startSummaryBatch = Effect.fn("CustomPullRequests.startSummaryBatch")(function* (
    host: string,
    urls: readonly string[],
  ) {
    const claimed: Array<{ url: string; key: string; deferred: Deferred.Deferred<void> }> = []
    for (const url of urls) {
      const key = `s:${url}`
      if (inflight.has(key)) continue
      const deferred = Deferred.makeUnsafe<void>()
      inflight.set(key, deferred)
      claimed.push({ url, key, deferred })
    }
    if (claimed.length === 0) return

    const built = summaryQuery(claimed.map((c) => c.url))
    if (!built) {
      for (const item of claimed) {
        inflight.delete(item.key)
        yield* Deferred.succeed(item.deferred, undefined)
      }
      return
    }

    const work = gh
      .withPermits(1)(
        Effect.gen(function* () {
          yield* Effect.logDebug("custom.pull-requests.gh", { kind: "summaries", host, count: built.entries.length })
          const ran = yield* runGh(host, built.query, "summaries")
          const now = yield* Clock.currentTimeMillis
          const parsed = ran && ran.stdout.includes('"data"') ? parseSummaries(built.entries, ran.stdout) : undefined
          if (!parsed) {
            for (const item of claimed) recordSummaryFailure(item.url, now)
            return
          }
          for (const item of claimed) {
            const summary = parsed.get(item.url)
            if (summary) touchLru(summaries, item.url, { value: summary, at: now, failures: 0 }, SUMMARY_LRU)
            else recordSummaryFailure(item.url, now)
          }
        }),
      )
      .pipe(
        Effect.catch(() => Effect.void),
        Effect.ensuring(
          Effect.forEach(claimed, (item) => {
            inflight.delete(item.key)
            return Deferred.succeed(item.deferred, undefined)
          }),
        ),
      )

    yield* Effect.forkDetach(work, { startImmediately: true })
  })

  const startDetailFetch = Effect.fn("CustomPullRequests.startDetailFetch")(function* (
    url: string,
    isPreload: boolean,
  ) {
    const key = `d:${url}`
    const existing = inflight.get(key)
    if (existing) return existing

    const parsed = parsePullRequestUrl(url)
    if (!parsed) return undefined

    const deferred = Deferred.makeUnsafe<void>()
    inflight.set(key, deferred)

    const fetchCore = Effect.gen(function* () {
      yield* Effect.logDebug("custom.pull-requests.gh", { kind: "meta", host: parsed.host, url })
      const metaRan = yield* gh.withPermits(1)(
        runGh(parsed.host, detailMetaQuery(parsed.owner, parsed.repo, parsed.number), "meta"),
      )
      const now = yield* Clock.currentTimeMillis
      const meta = metaRan && metaRan.stdout.includes('"data"') ? parseDetailMeta(metaRan.stdout) : undefined
      if (!meta) {
        recordDetailFailure(url, now)
        return
      }

      let threads: CustomPullRequests.ReviewThread[] = []
      if (meta.unresolvedIDs.length > 0) {
        yield* Effect.logDebug("custom.pull-requests.gh", {
          kind: "threads",
          host: parsed.host,
          url,
          count: meta.unresolvedIDs.length,
        })
        const threadsRan = yield* gh.withPermits(1)(
          runGh(parsed.host, detailThreadsQuery(meta.unresolvedIDs), "threads"),
        )
        const parsedThreads =
          threadsRan && threadsRan.stdout.includes('"data"') ? parseDetailThreads(threadsRan.stdout) : undefined
        if (parsedThreads) threads = parsedThreads
      }

      const detail: CustomPullRequests.Detail = {
        url,
        number: meta.number,
        title: meta.title,
        status: meta.status,
        author: meta.author,
        headRef: meta.headRef,
        baseRef: meta.baseRef,
        body: meta.body,
        additions: meta.additions,
        deletions: meta.deletions,
        changedFiles: meta.changedFiles,
        comments: meta.comments,
        updatedAt: meta.updatedAt,
        unresolved: meta.unresolved,
        threads,
      }
      const doneAt = yield* Clock.currentTimeMillis
      touchLru(details, url, { value: detail, at: doneAt, failures: 0 }, DETAIL_LRU)
      touchLru(
        summaries,
        url,
        {
          value: {
            url,
            label: `${parsed.owner}/${parsed.repo}#${parsed.number}`,
            status: detail.status,
            title: detail.title,
            updatedAt: detail.updatedAt,
          },
          at: doneAt,
          failures: 0,
        },
        SUMMARY_LRU,
      )
    })

    const work = (isPreload ? preloadLock.withPermits(1)(fetchCore) : fetchCore).pipe(
      Effect.catch(() => Effect.void),
      Effect.ensuring(
        Effect.suspend(() => {
          inflight.delete(key)
          return Deferred.succeed(deferred, undefined)
        }),
      ),
    )

    yield* Effect.forkDetach(work, { startImmediately: true })
    return deferred
  })

  const schedulePreload = Effect.fn("CustomPullRequests.schedulePreload")(function* (urls: readonly string[]) {
    const now = yield* Clock.currentTimeMillis
    const candidates = urls.slice(0, PRELOAD_COUNT).filter((url) => {
      if (inflight.has(`d:${url}`)) return false
      const cached = details.get(url)
      if (shouldSkipFailure(cached, now)) return false
      const summary = summaries.get(url)?.value
      if (!cached?.value) return true
      if (cached.value.status === "merged") return false
      return Boolean(summary?.updatedAt && summary.updatedAt > cached.value.updatedAt)
    })
    if (candidates.length === 0) return

    const work = preloadLock
      .withPermits(1)(
        Effect.forEach(
          candidates,
          (url) =>
            Effect.gen(function* () {
              const deferred = yield* startDetailFetch(url, false)
              if (deferred) yield* Deferred.await(deferred)
            }),
          { concurrency: 1 },
        ),
      )
      .pipe(Effect.catch(() => Effect.void))

    yield* Effect.forkDetach(work, { startImmediately: true })
  })

  const list = Effect.fn("CustomPullRequests.list")(function* (
    reader: SessionReader,
    hosts: ReadonlyArray<string>,
    sessionID: SessionSchema.ID,
    wait?: boolean,
  ) {
    const index = yield* scanSession(reader, sessionID)
    const hostSet = new Set(hosts)
    const matching = [...index.prs.entries()].filter(([, meta]) => hostSet.has(meta.host))
    const now = yield* Clock.currentTimeMillis

    const byHost = new Map<string, string[]>()
    for (const [url, meta] of matching) {
      if (inflight.has(`s:${url}`)) continue
      if (!isSummaryDue(summaries.get(url), now)) continue
      const bucket = byHost.get(meta.host) ?? []
      bucket.push(url)
      byHost.set(meta.host, bucket)
    }

    for (const [host, urls] of byHost) {
      for (let i = 0; i < urls.length; i += BATCH_SIZE) {
        yield* startSummaryBatch(host, urls.slice(i, i + BATCH_SIZE))
      }
    }

    if (wait) {
      const waitables = matching
        .map(([url]) => inflight.get(`s:${url}`))
        .filter((d): d is Deferred.Deferred<void> => d !== undefined)
      if (waitables.length > 0) {
        yield* Effect.forEach(waitables, (d) => Deferred.await(d), { concurrency: "unbounded" }).pipe(
          Effect.timeoutOption("10 seconds"),
        )
      }
    }

    const recentUrls = [...matching].sort((a, b) => b[1].seen - a[1].seen).map(([url]) => url)
    yield* schedulePreload(recentUrls)

    const pullRequests: CustomPullRequests.Summary[] = matching.map(([url, meta]) => {
      const cached = getLru(summaries, url)?.value
      if (cached) return cached
      return { url, label: meta.label }
    })
    const pending = matching.some(([url]) => inflight.has(`s:${url}`))
    return { pullRequests, pending }
  })

  const get = Effect.fn("CustomPullRequests.get")(function* (url: string, fresh?: boolean) {
    const now = yield* Clock.currentTimeMillis
    const cached = getLru(details, url)
    const summary = getLru(summaries, url)?.value

    if (fresh) {
      const deferred = yield* startDetailFetch(url, false)
      if (deferred) yield* Deferred.await(deferred).pipe(Effect.timeoutOption("15 seconds"))
      const next = getLru(details, url)?.value
      return { ...(next ? { pullRequest: next } : {}), stale: false }
    }

    if (cached?.value) {
      return { pullRequest: cached.value, stale: isDetailStale(cached, summary, now) }
    }

    if (shouldSkipFailure(cached, now)) {
      return { stale: false }
    }

    yield* startDetailFetch(url, false)
    return { stale: true }
  })

  return { list, get }
}

// Process-wide store so caches and singleflight state are shared across every Location, worktree, and thread.
let sharedStore: ReturnType<typeof createPullRequestStore> | undefined

function getSharedStore(processes: AppProcess.Interface) {
  if (sharedStore) return sharedStore
  sharedStore = createPullRequestStore((host, query) =>
    processes
      .run(
        ChildProcess.make("gh", ["api", "graphql", "-f", `query=${query}`], {
          env: { GH_HOST: host },
          extendEnv: true,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
        }),
        { timeout: "10 seconds" },
      )
      .pipe(
        Effect.map((ran) => ({ exitCode: ran.exitCode, stdout: ran.stdout.toString() })),
        Effect.catch(() => Effect.undefined),
      ),
  )
  return sharedStore
}

// Lists pull request URLs written by the user or in an assistant reply. Tool calls, reasoning,
// and other transcript noise are ignored. `hosts` adds GitHub Enterprise hosts; github.com is always recognized.
export const Plugin = define({
  id: "custom.pull-requests",
  effect: Effect.fn("CustomPullRequestsPlugin")(function* (ctx) {
    const hosts = hostList(ctx.options)
    const processes = yield* AppProcess.Service
    const sessions = yield* Session.Service
    const store = getSharedStore(processes)

    yield* ctx.rpc
      .register(CustomPullRequests.Contract, {
        list: (input) => store.list(sessions, hosts, input.sessionID, input.wait).pipe(Effect.orDie),
        get: (input) => store.get(input.url, input.fresh).pipe(Effect.orDie),
      })
      .pipe(Effect.orDie)
  }),
})

export function parseStatus(json: string): CustomPullRequests.Status | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(GhPull)(json))
  if (!parsed) return undefined
  return resolveStatus(parsed.state, parsed.draft, parsed.merged)
}

export function hostList(options: unknown) {
  const configured = Option.getOrUndefined(Schema.decodeUnknownOption(Options)(options))?.hosts ?? []
  const hosts = ["github.com", ...configured.map(normalizeHost)].filter((host) => host !== "")
  return [...new Set(hosts)]
}

export function pullRequests(hosts: ReadonlyArray<string>, history: ReadonlyArray<SessionMessage.Info>) {
  const allowed = new Set(hosts)
  const found = new Map<string, { url: string; label: string }>()
  for (const message of history) {
    for (const text of messageTexts(message)) {
      for (const ref of extractPullRequestsFromText(text)) {
        if (allowed.has(ref.host) && !found.has(ref.url)) found.set(ref.url, { url: ref.url, label: ref.label })
      }
    }
  }
  return [...found.values()]
}

// Accepts a bare host or a URL, since enterprise hosts are often copied from a browser address bar.
function normalizeHost(value: string) {
  return value
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase()
}
