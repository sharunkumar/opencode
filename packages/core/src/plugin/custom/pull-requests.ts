export * as CustomPullRequestsPlugin from "./pull-requests.js"

import { define } from "@opencode/plugin/effect/plugin"
import { CustomPullRequests } from "@opencode/schema/custom-pull-requests"
import { Session as SessionSchema } from "@opencode/schema/session"
import { SessionMessage as SessionMessageSchema } from "@opencode/schema/session-message"
import { AppProcess } from "@opencode/util/process"
import { Clock, Deferred, Effect, Option, Schema, Semaphore } from "effect"
import { ChildProcess } from "effect/process"
import { KeyedMutex } from "../../effect/keyed-mutex.js"
import { Session } from "../../session.js"
import { SessionMessage } from "../../session/message.js"
import { toolFailure } from "../../tool/runtime.js"
import {
  cleanMarkdown,
  detailChecksQuery,
  detailMetaQuery,
  detailThreadsQuery,
  excerptOf,
  extractPullRequestsFromText,
  messageTexts,
  parseDetailChecks,
  parseDetailMeta,
  parseDetailThreads,
  parsePullRequestFiles,
  parsePullRequestUrl,
  parseSummaries,
  resolveStatus,
  summaryQuery,
  tailPatch,
} from "./pull-requests-format.js"

export {
  cleanMarkdown,
  detailChecksQuery,
  detailMetaQuery,
  detailThreadsQuery,
  excerptOf,
  extractPullRequestsFromText,
  parseDetailChecks,
  parseDetailMeta,
  parseDetailThreads,
  parsePullRequestFiles,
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

const SessionOverrides = Schema.Struct({
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
})
type SessionOverrides = typeof SessionOverrides.Type
const decodeOverrides = Schema.decodeUnknownOption(SessionOverrides)
const EMPTY_OVERRIDES: SessionOverrides = { added: [], removed: [] }
const STORAGE_PREFIX = "session:"

const OPEN_TTL_MS = 2 * 60_000
const CHECKS_TTL_MS = 30_000
const CLOSED_TTL_MS = 30 * 60_000
const FAIL_BASE_MS = 5 * 60_000
const FAIL_CAP_MS = 30 * 60_000
const BATCH_SIZE = 50
const PRELOAD_COUNT = 5
const SESSION_LRU = 200
const SUMMARY_LRU = 1000
const DETAIL_LRU = 100
const FILES_LRU = 50
const CHECKS_LRU = 50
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
  kind: "summaries" | "meta" | "threads" | "checks",
) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string } | undefined>

export type GhFilesRunner = (
  host: string,
  owner: string,
  repo: string,
  number: number,
) => Effect.Effect<{ readonly exitCode: number; readonly stdout: string } | undefined>

export type SessionReader = Pick<Session.Interface, "messages">

export interface OverrideStore {
  readonly read: (sessionID: SessionSchema.ID) => Effect.Effect<SessionOverrides>
  readonly write: (sessionID: SessionSchema.ID, next: SessionOverrides) => Effect.Effect<void>
}

export function createMemoryOverrideStore(): OverrideStore {
  const data = new Map<string, SessionOverrides>()
  return {
    read: (sessionID) => Effect.sync(() => data.get(sessionID) ?? EMPTY_OVERRIDES),
    write: (sessionID, next) =>
      Effect.sync(() => {
        if (next.added.length === 0 && next.removed.length === 0) data.delete(sessionID)
        else data.set(sessionID, next)
      }),
  }
}

export function normalizePullRequestUrl(input: string) {
  return extractPullRequestsFromText(input)[0]
}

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

export function createPullRequestStore(runGh: GhRunner, runGhFiles?: GhFilesRunner) {
  const sessions = new Map<string, SessionIndex>()
  const summaries = new Map<string, Cached<CustomPullRequests.Summary>>()
  const details = new Map<string, Cached<CustomPullRequests.Detail>>()
  const fileDiffs = new Map<string, Cached<CustomPullRequests.FileDiffs>>()
  const checksCache = new Map<string, Cached<CustomPullRequests.Checks>>()
  const inflight = new Map<string, Deferred.Deferred<void>>()
  const overrideLocks = KeyedMutex.makeUnsafe<string>()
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

  const recordFilesFailure = (url: string, now: number) => {
    const prev = fileDiffs.get(url)
    touchLru(fileDiffs, url, { value: prev?.value, at: now, failures: (prev?.failures ?? 0) + 1 }, FILES_LRU)
  }

  const recordChecksFailure = (url: string, now: number) => {
    const prev = checksCache.get(url)
    touchLru(checksCache, url, { value: prev?.value, at: now, failures: (prev?.failures ?? 0) + 1 }, CHECKS_LRU)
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
        ...(meta.headSha ? { headSha: meta.headSha } : {}),
        ...(meta.baseSha ? { baseSha: meta.baseSha } : {}),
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
    overrides?: OverrideStore,
  ) {
    const index = yield* scanSession(reader, sessionID)
    const custom = overrides ? yield* overrides.read(sessionID) : EMPTY_OVERRIDES
    const hostSet = new Set(hosts)
    const removedSet = new Set(custom.removed)
    const merged = new Map<string, { readonly host: string; readonly label: string; readonly seen: number }>()

    for (const [url, meta] of index.prs.entries()) {
      if (hostSet.has(meta.host) && !removedSet.has(url)) merged.set(url, meta)
    }
    let addedSeq = index.seq
    for (const rawUrl of custom.added) {
      if (removedSet.has(rawUrl) || merged.has(rawUrl)) continue
      const parsed = parsePullRequestUrl(rawUrl)
      if (!parsed) continue
      merged.set(rawUrl, {
        host: parsed.host,
        label: `${parsed.owner}/${parsed.repo}#${parsed.number}`,
        seen: ++addedSeq,
      })
    }

    const matching = [...merged.entries()]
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
    const normalized = normalizePullRequestUrl(url)?.url ?? url
    const now = yield* Clock.currentTimeMillis
    const cached = getLru(details, normalized)
    const summary = getLru(summaries, normalized)?.value

    if (fresh) {
      const deferred = yield* startDetailFetch(normalized, false)
      if (deferred) yield* Deferred.await(deferred).pipe(Effect.timeoutOption("15 seconds"))
      const next = getLru(details, normalized)?.value
      return { ...(next ? { pullRequest: next } : {}), stale: false }
    }

    if (cached?.value) {
      return { pullRequest: cached.value, stale: isDetailStale(cached, summary, now) }
    }

    if (shouldSkipFailure(cached, now)) {
      return { stale: false }
    }

    yield* startDetailFetch(normalized, false)
    return { stale: true }
  })

  const startFilesFetch = Effect.fn("CustomPullRequests.startFilesFetch")(function* (url: string) {
    const key = `f:${url}`
    const existing = inflight.get(key)
    if (existing) return existing

    const parsed = parsePullRequestUrl(url)
    if (!parsed || !runGhFiles) return undefined

    const deferred = Deferred.makeUnsafe<void>()
    inflight.set(key, deferred)

    const work = gh
      .withPermits(1)(
        Effect.gen(function* () {
          yield* Effect.logDebug("custom.pull-requests.gh", { kind: "files", host: parsed.host, url })
          const ran = yield* runGhFiles(parsed.host, parsed.owner, parsed.repo, parsed.number)
          const now = yield* Clock.currentTimeMillis
          const detail = details.get(url)?.value
          const parsedFiles =
            ran && ran.exitCode === 0
              ? parsePullRequestFiles(url, ran.stdout, { baseSha: detail?.baseSha, headSha: detail?.headSha })
              : undefined
          if (!parsedFiles) {
            recordFilesFailure(url, now)
            return
          }
          touchLru(fileDiffs, url, { value: parsedFiles, at: now, failures: 0 }, FILES_LRU)
        }),
      )
      .pipe(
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

  const files = Effect.fn("CustomPullRequests.files")(function* (url: string, fresh?: boolean) {
    const normalized = normalizePullRequestUrl(url)?.url ?? url
    const now = yield* Clock.currentTimeMillis
    const cached = getLru(fileDiffs, normalized)
    const detail = getLru(details, normalized)?.value
    const summary = getLru(summaries, normalized)?.value
    const stale =
      !cached?.value ||
      (detail?.status !== "merged" &&
        summary?.status !== "merged" &&
        (now - cached.at >= OPEN_TTL_MS ||
          Boolean(detail?.headSha && cached.value.headSha && detail.headSha !== cached.value.headSha)))

    if (!fresh && cached?.value) {
      const enriched =
        detail && (!cached.value.headSha || !cached.value.baseSha)
          ? {
              ...cached.value,
              ...(detail.baseSha ? { baseSha: detail.baseSha } : {}),
              ...(detail.headSha ? { headSha: detail.headSha } : {}),
            }
          : cached.value
      return { diff: enriched, stale }
    }

    if (!fresh && shouldSkipFailure(cached, now)) {
      return { stale: false }
    }

    const deferred = yield* startFilesFetch(normalized)
    if (deferred) yield* Deferred.await(deferred).pipe(Effect.timeoutOption("15 seconds"))
    const next = getLru(fileDiffs, normalized)?.value
    return { ...(next ? { diff: next } : {}), stale: false }
  })

  const startChecksFetch = Effect.fn("CustomPullRequests.startChecksFetch")(function* (url: string) {
    const key = `c:${url}`
    const existing = inflight.get(key)
    if (existing) return existing

    const parsed = parsePullRequestUrl(url)
    if (!parsed) return undefined

    const deferred = Deferred.makeUnsafe<void>()
    inflight.set(key, deferred)

    const work = gh
      .withPermits(1)(
        Effect.gen(function* () {
          yield* Effect.logDebug("custom.pull-requests.gh", { kind: "checks", host: parsed.host, url })
          const ran = yield* runGh(parsed.host, detailChecksQuery(parsed.owner, parsed.repo, parsed.number), "checks")
          const now = yield* Clock.currentTimeMillis
          const parsedChecks =
            ran && ran.stdout.includes('"data"') ? parseDetailChecks(url, ran.stdout) : undefined
          if (!parsedChecks) {
            recordChecksFailure(url, now)
            return
          }
          touchLru(checksCache, url, { value: parsedChecks, at: now, failures: 0 }, CHECKS_LRU)
        }),
      )
      .pipe(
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

  const checks = Effect.fn("CustomPullRequests.checks")(function* (url: string, fresh?: boolean) {
    const normalized = normalizePullRequestUrl(url)?.url ?? url
    const now = yield* Clock.currentTimeMillis
    const cached = getLru(checksCache, normalized)
    const detail = getLru(details, normalized)?.value
    const summary = getLru(summaries, normalized)?.value
    const merged = detail?.status === "merged" || summary?.status === "merged"
    const stale =
      !cached?.value ||
      (!merged &&
        (now - cached.at >= CHECKS_TTL_MS ||
          Boolean(detail?.headSha && cached.value.headSha && detail.headSha !== cached.value.headSha)))

    if (!fresh && cached?.value) {
      return { checks: cached.value, stale }
    }

    if (!fresh && shouldSkipFailure(cached, now)) {
      return { stale: false }
    }

    const deferred = yield* startChecksFetch(normalized)
    if (deferred) yield* Deferred.await(deferred).pipe(Effect.timeoutOption("15 seconds"))
    const next = getLru(checksCache, normalized)?.value
    return { ...(next ? { checks: next } : {}), stale: false }
  })

  const add = Effect.fn("CustomPullRequests.add")(function* (
    reader: SessionReader,
    hosts: ReadonlyArray<string>,
    overrides: OverrideStore,
    sessionID: SessionSchema.ID,
    rawUrl: string,
  ) {
    const ref = normalizePullRequestUrl(rawUrl)
    if (!ref) return undefined
    yield* overrideLocks.withLock(sessionID)(
      Effect.gen(function* () {
        const current = yield* overrides.read(sessionID)
        const removed = current.removed.filter((item) => item !== ref.url)
        const added = current.added.includes(ref.url) ? current.added : [...current.added, ref.url]
        yield* overrides.write(sessionID, { added, removed })
      }),
    )
    const listed = yield* list(reader, hosts, sessionID, true, overrides)
    const added = listed.pullRequests.find((item) => item.url === ref.url) ?? { url: ref.url, label: ref.label }
    return { pullRequests: listed.pullRequests, added }
  })

  const remove = Effect.fn("CustomPullRequests.remove")(function* (
    reader: SessionReader,
    hosts: ReadonlyArray<string>,
    overrides: OverrideStore,
    sessionID: SessionSchema.ID,
    rawUrl: string,
  ) {
    const ref = normalizePullRequestUrl(rawUrl)
    const target = ref?.url ?? rawUrl.trim()
    let removed = false
    yield* overrideLocks.withLock(sessionID)(
      Effect.gen(function* () {
        const current = yield* overrides.read(sessionID)
        const added = current.added.filter((item) => item !== target)
        const wasAdded = added.length !== current.added.length
        const alreadyRemoved = current.removed.includes(target)
        const nextRemoved = alreadyRemoved ? current.removed : [...current.removed, target]
        removed = wasAdded || !alreadyRemoved
        yield* overrides.write(sessionID, { added, removed: nextRemoved })
      }),
    )
    const listed = yield* list(reader, hosts, sessionID, false, overrides)
    return { pullRequests: listed.pullRequests, removed }
  })

  return { list, get, files, checks, add, remove }
}

// Process-wide store so caches and singleflight state are shared across every Location, worktree, and thread.
let sharedStore: ReturnType<typeof createPullRequestStore> | undefined

function getSharedStore(processes: AppProcess.Interface) {
  if (sharedStore) return sharedStore
  sharedStore = createPullRequestStore(
    (host, query) =>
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
    (host, owner, repo, number) =>
      processes
        .run(
          ChildProcess.make("gh", ["api", "--paginate", "--slurp", `repos/${owner}/${repo}/pulls/${number}/files`], {
            env: { GH_HOST: host },
            extendEnv: true,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "ignore",
          }),
          { timeout: "15 seconds" },
        )
        .pipe(
          Effect.map((ran) => ({ exitCode: ran.exitCode, stdout: ran.stdout.toString() })),
          Effect.catch(() => Effect.undefined),
        ),
  )
  return sharedStore
}

const ToolInput = Schema.Struct({
  action: Schema.Literals(["list", "get", "files", "checks", "add", "remove"]).annotate({
    description:
      "list: list PRs tracked for the session. get: read full PR details and unresolved review threads (including line ranges, diff side, and diff hunks) for a URL. files: read changed files and unified diff patches for a PR URL. checks: fetch CI status checks for a PR URL. add: add a PR URL to the session's sidebar list. remove: hide/remove a PR URL from the session's sidebar list.",
  }),
  sessionID: Schema.optionalKey(SessionSchema.ID).annotate({
    description: "Target session ID. Defaults to the current session.",
  }),
  url: Schema.optionalKey(Schema.String).annotate({
    description: "GitHub or GitHub Enterprise pull request URL (required for get, add, and remove).",
  }),
  fresh: Schema.optionalKey(Schema.Boolean).annotate({
    description: "For get: bypass cache and fetch latest PR details from GitHub.",
  }),
})

const ToolOutput = Schema.Struct({
  pullRequests: Schema.optionalKey(Schema.Array(CustomPullRequests.Summary)),
  pullRequest: Schema.optionalKey(CustomPullRequests.Detail),
  diff: Schema.optionalKey(CustomPullRequests.FileDiffs),
  checks: Schema.optionalKey(CustomPullRequests.Checks),
  added: Schema.optionalKey(CustomPullRequests.Summary),
  removed: Schema.optionalKey(Schema.Boolean),
})

// Lists pull request URLs written by the user or in an assistant reply. Tool calls, reasoning,
// and other transcript noise are ignored. `hosts` adds GitHub Enterprise hosts; github.com is always recognized.
export const Plugin = define({
  id: "custom.pull-requests",
  effect: Effect.fn("CustomPullRequestsPlugin")(function* (ctx) {
    const hosts = hostList(ctx.options)
    const processes = yield* AppProcess.Service
    const sessions = yield* Session.Service
    const store = getSharedStore(processes)

    const overrides: OverrideStore = {
      read: (sessionID) =>
        ctx.storage.get(STORAGE_PREFIX + sessionID).pipe(
          Effect.map((raw) => Option.getOrUndefined(decodeOverrides(raw)) ?? EMPTY_OVERRIDES),
          Effect.catch(() => Effect.succeed(EMPTY_OVERRIDES)),
        ),
      write: (sessionID, next) =>
        (next.added.length === 0 && next.removed.length === 0
          ? ctx.storage.remove(STORAGE_PREFIX + sessionID)
          : ctx.storage.set(STORAGE_PREFIX + sessionID, next)
        ).pipe(Effect.catch(() => Effect.void)),
    }

    let emitChanged: (sessionID: SessionSchema.ID) => Effect.Effect<void> = () => Effect.void

    const rpc = yield* ctx.rpc
      .register(CustomPullRequests.Contract, {
        list: (input) => store.list(sessions, hosts, input.sessionID, input.wait, overrides).pipe(Effect.orDie),
        get: (input) => store.get(input.url, input.fresh).pipe(Effect.orDie),
        files: (input) => store.files(input.url, input.fresh).pipe(Effect.orDie),
        checks: (input) => store.checks(input.url, input.fresh).pipe(Effect.orDie),
        add: (input) =>
          Effect.gen(function* () {
            const res = yield* store.add(sessions, hosts, overrides, input.sessionID, input.url)
            if (!res) {
              const listed = yield* store.list(sessions, hosts, input.sessionID, false, overrides)
              return { pullRequests: listed.pullRequests }
            }
            yield* emitChanged(input.sessionID)
            return res
          }).pipe(Effect.orDie),
        remove: (input) =>
          Effect.gen(function* () {
            const res = yield* store.remove(sessions, hosts, overrides, input.sessionID, input.url)
            yield* emitChanged(input.sessionID)
            return res
          }).pipe(Effect.orDie),
      })
      .pipe(Effect.orDie)

    emitChanged = (sessionID) => rpc.events.emit("changed", { sessionID }).pipe(Effect.ignore)

    yield* ctx.tool
      .transform((editor) => {
        editor.add({
          name: "pull_requests",
          description:
            "Manage and inspect pull requests tracked in a session's Pull Requests sidebar (per-session list with shared GitHub metadata cache): list tracked PRs, read cached PR details and unresolved review threads, or add/remove PR URLs for the session.",
          input: ToolInput,
          output: ToolOutput,
          options: { namespace: "opencode", codemode: true },
          execute: (input, context) =>
            Effect.gen(function* () {
              const sessionID = input.sessionID ?? context.sessionID
              if (input.action === "list") {
                const listed = yield* store.list(sessions, hosts, sessionID, true, overrides)
                const lines =
                  listed.pullRequests.length === 0
                    ? [`No pull requests tracked for ${sessionID}.`]
                    : listed.pullRequests.map(
                        (pr) =>
                          `- ${pr.label}${pr.status ? ` [${pr.status}]` : ""}${pr.title ? ` ${pr.title}` : ""} (${pr.url})`,
                      )
                return { output: { pullRequests: listed.pullRequests }, content: lines.join("\n") }
              }

              if (!input.url) {
                return yield* Effect.fail(new Error(`url is required for action "${input.action}"`))
              }

              if (input.action === "get") {
                const res = yield* store.get(input.url, input.fresh)
                const detail = res.pullRequest ?? (yield* store.get(input.url, true)).pullRequest
                if (!detail)
                  return yield* Effect.fail(new Error(`Unable to fetch pull request details for ${input.url}`))
                const header = `${detail.title} (#${detail.number}, ${detail.status}) by @${detail.author} (${detail.headRef} -> ${detail.baseRef}, +${detail.additions} -${detail.deletions}, ${detail.changedFiles} files, ${detail.unresolved} unresolved review threads)`
                return { output: { pullRequest: detail }, content: `${header}\n${detail.url}` }
              }

              if (input.action === "files") {
                const res = yield* store.files(input.url, input.fresh)
                if (!res.diff) return yield* Effect.fail(new Error(`Unable to fetch file diffs for ${input.url}`))
                const lines = res.diff.files.map(
                  (file) => `- ${file.path} (${file.status}, +${file.additions} -${file.deletions})`,
                )
                return { output: { diff: res.diff }, content: lines.join("\n") || "No changed files." }
              }

              if (input.action === "checks") {
                const res = yield* store.checks(input.url, input.fresh)
                if (!res.checks) return yield* Effect.fail(new Error(`Unable to fetch CI checks for ${input.url}`))
                const summary = `CI ${res.checks.state}: ${res.checks.failed} failed, ${res.checks.pending} pending, ${res.checks.passed} passed (${res.checks.total} total)`
                const lines = res.checks.checks.map(
                  (check) =>
                    `- [${check.state}] ${check.name}${check.required ? " (required)" : ""}${check.url ? ` (${check.url})` : ""}`,
                )
                return { output: { checks: res.checks }, content: [summary, ...lines].join("\n") }
              }

              if (input.action === "add") {
                const res = yield* store.add(sessions, hosts, overrides, sessionID, input.url)
                if (!res) return yield* Effect.fail(new Error(`Not a recognized pull request URL: ${input.url}`))
                yield* rpc.events.emit("changed", { sessionID }).pipe(Effect.ignore)
                return {
                  output: { pullRequests: res.pullRequests, added: res.added },
                  content: `Added ${res.added.label} (${res.added.url}) to ${sessionID}.`,
                }
              }

              const res = yield* store.remove(sessions, hosts, overrides, sessionID, input.url)
              yield* rpc.events.emit("changed", { sessionID }).pipe(Effect.ignore)
              return {
                output: { pullRequests: res.pullRequests, removed: res.removed },
                content: `Removed ${input.url} from ${sessionID}.`,
              }
            }).pipe(Effect.mapError(toolFailure("pull_requests failed"))),
        })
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
