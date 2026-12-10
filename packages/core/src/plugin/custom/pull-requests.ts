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
      })
      .pipe(Effect.orDie)
  }),
})

export function parseStatus(json: string): CustomPullRequests.Status | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(GhPull)(json))
  if (!parsed) return undefined
  if (parsed.merged) return "merged"
  if (parsed.state === "closed") return "closed"
  if (parsed.state === "open") return parsed.draft ? "draft" : "open"
  return undefined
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
