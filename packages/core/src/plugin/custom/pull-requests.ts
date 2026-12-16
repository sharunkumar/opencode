export * as CustomPullRequestsPlugin from "./pull-requests.js"

import { define } from "@opencode/plugin/effect/plugin"
import { CustomPullRequests } from "@opencode/schema/custom-pull-requests"
import { AppProcess } from "@opencode/util/process"
import { Clock, Effect, Option, Schema } from "effect"
import { ChildProcess } from "effect/process"
import { SessionMessage } from "../../session/message.js"

const Options = Schema.Struct({ hosts: Schema.optional(Schema.Array(Schema.String)) })

const GhPull = Schema.fromJsonString(
  Schema.Struct({
    state: Schema.String,
    draft: Schema.optional(Schema.Boolean),
    merged: Schema.optional(Schema.Boolean),
  }),
)

const GhGraphqlComment = Schema.Struct({
  author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
  body: Schema.NullOr(Schema.String),
  url: Schema.String,
  createdAt: Schema.String,
})

const GhGraphqlThread = Schema.Struct({
  id: Schema.String,
  isResolved: Schema.Boolean,
  isOutdated: Schema.Boolean,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  originalLine: Schema.NullOr(Schema.Number),
  comments: Schema.Struct({
    totalCount: Schema.Number,
    nodes: Schema.Array(Schema.NullOr(GhGraphqlComment)),
  }),
})

const GhGraphqlDetail = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(
        Schema.Struct({
          pullRequest: Schema.NullOr(
            Schema.Struct({
              number: Schema.Number,
              title: Schema.String,
              state: Schema.String,
              isDraft: Schema.Boolean,
              merged: Schema.Boolean,
              body: Schema.NullOr(Schema.String),
              author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
              headRefName: Schema.String,
              baseRefName: Schema.String,
              additions: Schema.Number,
              deletions: Schema.Number,
              changedFiles: Schema.Number,
              updatedAt: Schema.String,
              comments: Schema.Struct({ totalCount: Schema.Number }),
              reviewThreads: Schema.Struct({
                nodes: Schema.Array(Schema.NullOr(GhGraphqlThread)),
              }),
            }),
          ),
        }),
      ),
    }),
  }),
)

const DETAIL_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      number
      title
      state
      isDraft
      merged
      body
      author { login }
      headRefName
      baseRefName
      additions
      deletions
      changedFiles
      updatedAt
      comments { totalCount }
      reviewThreads(first: 50) {
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first: 10) {
            totalCount
            nodes {
              author { login }
              body
              url
              createdAt
            }
          }
        }
      }
    }
  }
}`

const STATUS_TTL_MS = 60_000
const MERGED_TTL_MS = 10 * 60_000
const PR_URL_PATTERN = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)$/

// Lists pull request URLs written by the user or in an assistant reply. Tool calls, reasoning,
// and other transcript noise are ignored. `hosts` adds GitHub Enterprise hosts; github.com is always recognized.
export const Plugin = define({
  id: "custom.pull-requests",
  effect: Effect.fn("CustomPullRequestsPlugin")(function* (ctx) {
    const hosts = hostList(ctx.options)
    const processes = yield* AppProcess.Service
    const cache = new Map<
      string,
      { readonly status: CustomPullRequests.Status | undefined; readonly expires: number }
    >()
    const detailCache = new Map<
      string,
      { readonly detail: CustomPullRequests.Detail | undefined; readonly expires: number }
    >()

    const lookupStatus = Effect.fn("CustomPullRequestsPlugin.lookupStatus")(function* (url: string) {
      const now = yield* Clock.currentTimeMillis
      const cached = cache.get(url)
      if (cached && cached.expires > now) return cached.status
      const match = PR_URL_PATTERN.exec(url)
      if (!match) return undefined
      const [, host, owner, repo, number] = match
      const ran = yield* processes
        .run(
          ChildProcess.make("gh", ["api", `repos/${owner}/${repo}/pulls/${number}`, "--jq", "{state,draft,merged}"], {
            env: { GH_HOST: host },
            extendEnv: true,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "ignore",
          }),
          { timeout: "5 seconds" },
        )
        .pipe(Effect.catch(() => Effect.undefined))
      const status = ran?.exitCode === 0 ? parseStatus(ran.stdout.toString()) : undefined
      cache.set(url, { status, expires: now + (status === "merged" ? MERGED_TTL_MS : STATUS_TTL_MS) })
      return status
    })

    const lookupDetail = Effect.fn("CustomPullRequestsPlugin.lookupDetail")(function* (url: string, force?: boolean) {
      const now = yield* Clock.currentTimeMillis
      if (!force) {
        const cached = detailCache.get(url)
        if (cached && cached.expires > now) return cached.detail
      }
      const match = PR_URL_PATTERN.exec(url)
      if (!match) return undefined
      const [, host, owner, repo, number] = match
      const ran = yield* processes
        .run(
          ChildProcess.make(
            "gh",
            [
              "api",
              "graphql",
              "-f",
              `owner=${owner}`,
              "-f",
              `repo=${repo}`,
              "-F",
              `number=${number}`,
              "-f",
              `query=${DETAIL_QUERY}`,
            ],
            {
              env: { GH_HOST: host },
              extendEnv: true,
              stdin: "ignore",
              stdout: "pipe",
              stderr: "ignore",
            },
          ),
          { timeout: "10 seconds" },
        )
        .pipe(Effect.catch(() => Effect.undefined))
      const detail = ran?.exitCode === 0 ? parseDetail(url, ran.stdout.toString()) : undefined
      const ttl = detail?.status === "merged" ? MERGED_TTL_MS : STATUS_TTL_MS
      detailCache.set(url, { detail, expires: now + ttl })
      if (detail) cache.set(url, { status: detail.status, expires: now + ttl })
      return detail
    })

    yield* ctx.rpc
      .register(CustomPullRequests.Contract, {
        list: (input) =>
          ctx.session.context({ sessionID: input.sessionID }).pipe(
            Effect.flatMap((history) =>
              Effect.forEach(
                pullRequests(hosts, history),
                (pr) => lookupStatus(pr.url).pipe(Effect.map((status) => (status ? { ...pr, status } : pr))),
                { concurrency: 4 },
              ),
            ),
            Effect.map((items) => ({ pullRequests: items })),
            Effect.orDie,
          ),
        get: (input) =>
          lookupDetail(input.url, input.force).pipe(
            Effect.map((pullRequest) => (pullRequest ? { pullRequest } : {})),
            Effect.orDie,
          ),
      })
      .pipe(Effect.orDie)
  }),
})

function resolveStatus(state: string, draft?: boolean, merged?: boolean): CustomPullRequests.Status | undefined {
  const normalized = state.toLowerCase()
  if (merged || normalized === "merged") return "merged"
  if (normalized === "closed") return "closed"
  if (normalized === "open") return draft ? "draft" : "open"
  return undefined
}

export function parseStatus(json: string): CustomPullRequests.Status | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(GhPull)(json))
  if (!parsed) return undefined
  return resolveStatus(parsed.state, parsed.draft, parsed.merged)
}

export function parseDetail(url: string, json: string): CustomPullRequests.Detail | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(GhGraphqlDetail)(json))
  const pr = parsed?.data.repository?.pullRequest
  if (!pr) return undefined
  const status = resolveStatus(pr.state, pr.isDraft, pr.merged)
  if (!status) return undefined
  const threads = pr.reviewThreads.nodes.filter((node): node is NonNullable<typeof node> => node !== null)
  const reviewCommentCount = threads.reduce((sum, thread) => sum + thread.comments.totalCount, 0)
  const unresolvedThreads = threads
    .filter((thread) => !thread.isResolved)
    .map((thread) => {
      const line = thread.line ?? thread.originalLine ?? undefined
      const comments = thread.comments.nodes
        .filter((comment): comment is NonNullable<typeof comment> => comment !== null)
        .map((comment) => ({
          author: comment.author?.login ?? "ghost",
          body: comment.body ?? "",
          url: comment.url,
          createdAt: comment.createdAt,
        }))
      return {
        id: thread.id,
        path: thread.path,
        ...(line !== undefined ? { line } : {}),
        outdated: thread.isOutdated,
        comments,
      }
    })
  return {
    url,
    number: pr.number,
    title: pr.title,
    status,
    author: pr.author?.login ?? "",
    headRef: pr.headRefName,
    baseRef: pr.baseRefName,
    body: pr.body ?? "",
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    comments: pr.comments.totalCount + reviewCommentCount,
    updatedAt: pr.updatedAt,
    unresolvedThreads,
  }
}

export function hostList(options: unknown) {
  const configured = Option.getOrUndefined(Schema.decodeUnknownOption(Options)(options))?.hosts ?? []
  const hosts = ["github.com", ...configured.map(normalizeHost)].filter((host) => host !== "")
  return [...new Set(hosts)]
}

export function pullRequests(hosts: ReadonlyArray<string>, history: ReadonlyArray<SessionMessage.Info>) {
  const hostPattern = hosts.map((host) => host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")
  const pattern = new RegExp(
    `https?://(${hostPattern})/([\\w.-]+)/([\\w.-]+)/(?:pull/(\\d+)|[^\\s?#]*\\?(?:[^\\s#]*&)?pr=(\\d+))`,
    "gi",
  )
  const found = new Map<string, { url: string; label: string }>()
  history
    .flatMap(messageText)
    .flatMap((text) => [...text.matchAll(pattern)])
    .forEach((match) => {
      const number = match[4] ?? match[5]
      const url = `https://${match[1].toLowerCase()}/${match[2]}/${match[3]}/pull/${number}`
      if (!found.has(url)) found.set(url, { url, label: `${match[2]}/${match[3]}#${number}` })
    })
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

function messageText(message: SessionMessage.Info): string[] {
  if (message.type === "user") return [message.text]
  if (message.type !== "assistant") return []
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
}
