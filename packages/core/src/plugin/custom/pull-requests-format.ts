import { CustomPullRequests } from "@opencode/schema/custom-pull-requests"
import { Option, Schema } from "effect"
import { SessionMessage } from "../../session/message.js"

const BODY_CAP = 16_000
const COMMENT_CAP = 4_000
const MAX_TAG_LEN = 1024
const DIFF_HUNK_LINES = 4
const MAX_THREADS = 30
const MAX_COMMENTS = 10

const ANY_HOST_PR_PATTERN =
  /https?:\/\/([a-z0-9.-]+)\/([\w.-]+)\/([\w.-]+)\/(?:pull\/(\d+)|[^\s?#]*\?(?:[^\s#]*&)?pr=(\d+))/gi

export const PR_URL_PATTERN = /^https?:\/\/([^/]+)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/

export interface PullRequestRef {
  readonly url: string
  readonly host: string
  readonly label: string
}

const GhSummaryNode = Schema.Struct({
  number: Schema.Number,
  title: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  merged: Schema.Boolean,
  updatedAt: Schema.String,
})

const GhMetaResponse = Schema.fromJsonString(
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
              headRefOid: Schema.optional(Schema.NullOr(Schema.String)),
              baseRefOid: Schema.optional(Schema.NullOr(Schema.String)),
              additions: Schema.Number,
              deletions: Schema.Number,
              changedFiles: Schema.Number,
              updatedAt: Schema.String,
              comments: Schema.Struct({ totalCount: Schema.Number }),
              reviewThreads: Schema.Struct({
                nodes: Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      id: Schema.String,
                      isResolved: Schema.Boolean,
                      comments: Schema.Struct({ totalCount: Schema.Number }),
                    }),
                  ),
                ),
              }),
            }),
          ),
        }),
      ),
    }),
  }),
)

const GhThreadComment = Schema.Struct({
  id: Schema.optional(Schema.String),
  databaseId: Schema.optional(Schema.NullOr(Schema.Number)),
  author: Schema.NullOr(
    Schema.Struct({
      login: Schema.String,
      __typename: Schema.optional(Schema.String),
      avatarUrl: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  body: Schema.NullOr(Schema.String),
  url: Schema.String,
  createdAt: Schema.String,
})

const GhThreadNode = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  line: Schema.NullOr(Schema.Number),
  startLine: Schema.optional(Schema.NullOr(Schema.Number)),
  originalLine: Schema.NullOr(Schema.Number),
  originalStartLine: Schema.optional(Schema.NullOr(Schema.Number)),
  diffSide: Schema.optional(Schema.NullOr(CustomPullRequests.DiffSide)),
  startDiffSide: Schema.optional(Schema.NullOr(CustomPullRequests.DiffSide)),
  subjectType: Schema.optional(Schema.NullOr(CustomPullRequests.SubjectType)),
  isOutdated: Schema.Boolean,
  first: Schema.Struct({
    nodes: Schema.Array(Schema.NullOr(Schema.Struct({ diffHunk: Schema.NullOr(Schema.String) }))),
  }),
  comments: Schema.Struct({
    totalCount: Schema.Number,
    nodes: Schema.Array(Schema.NullOr(GhThreadComment)),
  }),
})

const GhThreadsResponse = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      nodes: Schema.Array(Schema.NullOr(GhThreadNode)),
    }),
  }),
)

const GhRestFile = Schema.Struct({
  filename: Schema.String,
  previous_filename: Schema.optional(Schema.String),
  status: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  changes: Schema.Number,
  patch: Schema.optional(Schema.String),
  sha: Schema.optional(Schema.String),
  blob_url: Schema.optional(Schema.String),
})

const GhRestFiles = Schema.fromJsonString(
  Schema.Union([Schema.Array(GhRestFile), Schema.Array(Schema.Array(GhRestFile))]),
)

const GhCheckRunNode = Schema.Struct({
  __typename: Schema.Literal("CheckRun"),
  id: Schema.String,
  name: Schema.String,
  status: Schema.String,
  conclusion: Schema.optional(Schema.NullOr(Schema.String)),
  isRequired: Schema.optional(Schema.Boolean),
  detailsUrl: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  startedAt: Schema.optional(Schema.NullOr(Schema.String)),
  completedAt: Schema.optional(Schema.NullOr(Schema.String)),
  checkSuite: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        app: Schema.optional(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
        workflowRun: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              workflow: Schema.optional(Schema.NullOr(Schema.Struct({ name: Schema.String }))),
            }),
          ),
        ),
      }),
    ),
  ),
})

const GhStatusContextNode = Schema.Struct({
  __typename: Schema.Literal("StatusContext"),
  id: Schema.String,
  context: Schema.String,
  state: Schema.String,
  isRequired: Schema.optional(Schema.Boolean),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  targetUrl: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: Schema.optional(Schema.NullOr(Schema.String)),
})

const GhCheckContextNode = Schema.Union([GhCheckRunNode, GhStatusContextNode])

const GhChecksResponse = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.NullOr(
        Schema.Struct({
          pullRequest: Schema.NullOr(
            Schema.Struct({
              headRefOid: Schema.optional(Schema.NullOr(Schema.String)),
              commits: Schema.Struct({
                nodes: Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      commit: Schema.Struct({
                        oid: Schema.optional(Schema.NullOr(Schema.String)),
                        statusCheckRollup: Schema.NullOr(
                          Schema.Struct({
                            state: Schema.String,
                            contexts: Schema.Struct({
                              totalCount: Schema.Number,
                              nodes: Schema.Array(Schema.NullOr(GhCheckContextNode)),
                            }),
                          }),
                        ),
                      }),
                    }),
                  ),
                ),
              }),
            }),
          ),
        }),
      ),
    }),
  }),
)

export interface ParsedMeta {
  readonly number: number
  readonly title: string
  readonly status: CustomPullRequests.Status
  readonly author: string
  readonly headRef: string
  readonly baseRef: string
  readonly headSha?: string
  readonly baseSha?: string
  readonly body: string
  readonly additions: number
  readonly deletions: number
  readonly changedFiles: number
  readonly comments: number
  readonly updatedAt: string
  readonly unresolved: number
  readonly unresolvedIDs: readonly string[]
}

export function resolveStatus(state: string, draft?: boolean, merged?: boolean): CustomPullRequests.Status | undefined {
  const normalized = state.toLowerCase()
  if (merged || normalized === "merged") return "merged"
  if (normalized === "closed") return "closed"
  if (normalized === "open") return draft ? "draft" : "open"
  return undefined
}

export function parsePullRequestUrl(url: string) {
  const match = PR_URL_PATTERN.exec(url)
  if (!match) return undefined
  return { host: match[1]!, owner: match[2]!, repo: match[3]!, number: Number(match[4]) }
}

export function extractPullRequestsFromText(text: string): PullRequestRef[] {
  const found: PullRequestRef[] = []
  for (const match of text.matchAll(ANY_HOST_PR_PATTERN)) {
    const host = match[1]!.toLowerCase()
    const owner = match[2]!
    const repo = match[3]!
    const number = match[4] ?? match[5]
    if (!number) continue
    found.push({ url: `https://${host}/${owner}/${repo}/pull/${number}`, host, label: `${owner}/${repo}#${number}` })
  }
  return found
}

export function messageTexts(message: SessionMessage.Info): string[] {
  if (message.type === "user") return [message.text]
  if (message.type !== "assistant") return []
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
}

export function summaryQuery(urls: readonly string[]) {
  const entries: Array<{ alias: string; url: string; label: string }> = []
  const fields: string[] = []
  urls.forEach((url, index) => {
    const parsed = parsePullRequestUrl(url)
    if (!parsed) return
    const alias = `p${index}`
    entries.push({ alias, url, label: `${parsed.owner}/${parsed.repo}#${parsed.number}` })
    fields.push(
      `${alias}: repository(owner: ${JSON.stringify(parsed.owner)}, name: ${JSON.stringify(parsed.repo)}) { pullRequest(number: ${parsed.number}) { ...S } }`,
    )
  })
  if (fields.length === 0) return undefined
  return {
    entries,
    query: `query { ${fields.join(" ")} } fragment S on PullRequest { number title state isDraft merged updatedAt }`,
  }
}

export function parseSummaries(
  entries: ReadonlyArray<{ readonly alias: string; readonly url: string; readonly label: string }>,
  stdout: string,
): Map<string, CustomPullRequests.Summary | undefined> | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(stdout))
  if (typeof parsed !== "object" || parsed === null || !("data" in parsed)) return undefined
  const data = (parsed as { data: unknown }).data
  if (typeof data !== "object" || data === null) return undefined
  const record = data as Record<string, unknown>
  const out = new Map<string, CustomPullRequests.Summary | undefined>()
  for (const entry of entries) {
    const repo = record[entry.alias]
    if (typeof repo !== "object" || repo === null || !("pullRequest" in repo)) {
      out.set(entry.url, undefined)
      continue
    }
    const pr = Option.getOrUndefined(
      Schema.decodeUnknownOption(GhSummaryNode)((repo as { pullRequest: unknown }).pullRequest),
    )
    if (!pr) {
      out.set(entry.url, undefined)
      continue
    }
    const status = resolveStatus(pr.state, pr.isDraft, pr.merged)
    out.set(entry.url, {
      url: entry.url,
      label: entry.label,
      ...(status ? { status } : {}),
      title: pr.title,
      updatedAt: pr.updatedAt,
    })
  }
  return out
}

export function detailMetaQuery(owner: string, repo: string, number: number): string {
  return `query {
  repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) {
    pullRequest(number: ${number}) {
      number
      title
      state
      isDraft
      merged
      body
      author { login }
      headRefName
      baseRefName
      headRefOid
      baseRefOid
      additions
      deletions
      changedFiles
      updatedAt
      comments { totalCount }
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          comments { totalCount }
        }
      }
    }
  }
}`
}

export function detailThreadsQuery(ids: readonly string[]): string {
  return `query {
  nodes(ids: ${JSON.stringify(ids)}) {
    ... on PullRequestReviewThread {
      id
      path
      line
      startLine
      originalLine
      originalStartLine
      diffSide
      startDiffSide
      subjectType
      isOutdated
      first: comments(first: 1) {
        nodes { diffHunk }
      }
      comments(first: ${MAX_COMMENTS}) {
        totalCount
        nodes {
          id
          databaseId
          author { login __typename avatarUrl(size: 48) }
          body
          url
          createdAt
        }
      }
    }
  }
}`
}

export function parseDetailMeta(stdout: string): ParsedMeta | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(GhMetaResponse)(stdout))
  const pr = parsed?.data.repository?.pullRequest
  if (!pr) return undefined
  const status = resolveStatus(pr.state, pr.isDraft, pr.merged)
  if (!status) return undefined
  const nodes = pr.reviewThreads.nodes.filter((node): node is NonNullable<typeof node> => node !== null)
  const reviewCommentCount = nodes.reduce((sum, node) => sum + node.comments.totalCount, 0)
  const unresolvedNodes = nodes.filter((node) => !node.isResolved)
  return {
    number: pr.number,
    title: pr.title,
    status,
    author: pr.author?.login ?? "",
    headRef: pr.headRefName,
    baseRef: pr.baseRefName,
    ...(pr.headRefOid ? { headSha: pr.headRefOid } : {}),
    ...(pr.baseRefOid ? { baseSha: pr.baseRefOid } : {}),
    body: cleanMarkdown(pr.body ?? "", BODY_CAP),
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    comments: pr.comments.totalCount + reviewCommentCount,
    updatedAt: pr.updatedAt,
    unresolved: unresolvedNodes.length,
    unresolvedIDs: unresolvedNodes.slice(0, MAX_THREADS).map((node) => node.id),
  }
}

export function parseDetailThreads(stdout: string): CustomPullRequests.ReviewThread[] | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(GhThreadsResponse)(stdout))
  if (!parsed) return undefined
  return parsed.data.nodes
    .filter((node): node is NonNullable<typeof node> => node !== null)
    .map((node) => {
      const line = node.line ?? node.originalLine ?? undefined
      const startLine = node.startLine ?? node.originalStartLine ?? undefined
      const originalLine = node.originalLine ?? undefined
      const originalStartLine = node.originalStartLine ?? undefined
      const side = node.diffSide ?? undefined
      const startSide = node.startDiffSide ?? undefined
      const subjectType = node.subjectType ?? undefined
      const diffHunk = node.first.nodes[0]?.diffHunk ?? undefined
      const hunkLines =
        startLine !== undefined && line !== undefined && line > startLine
          ? Math.min(16, Math.max(DIFF_HUNK_LINES, line - startLine + 2))
          : DIFF_HUNK_LINES
      const patch = diffHunk ? tailPatch(node.path, diffHunk, hunkLines) : undefined
      const comments = node.comments.nodes
        .filter((comment): comment is NonNullable<typeof comment> => comment !== null)
        .map((comment) => ({
          ...(comment.id ? { id: comment.id } : {}),
          ...(comment.databaseId !== null && comment.databaseId !== undefined
            ? { databaseId: comment.databaseId }
            : {}),
          author: comment.author?.login ?? "ghost",
          ...(comment.author?.__typename === "Bot" ? { bot: true } : {}),
          ...(comment.author?.avatarUrl ? { avatarUrl: comment.author.avatarUrl } : {}),
          body: cleanMarkdown(comment.body ?? "", COMMENT_CAP),
          url: comment.url,
          createdAt: comment.createdAt,
        }))
      const more = node.comments.totalCount > comments.length ? node.comments.totalCount - comments.length : undefined
      return {
        id: node.id,
        path: node.path,
        ...(line !== undefined ? { line } : {}),
        ...(startLine !== undefined ? { startLine } : {}),
        ...(originalLine !== undefined ? { originalLine } : {}),
        ...(originalStartLine !== undefined ? { originalStartLine } : {}),
        ...(side ? { side } : {}),
        ...(startSide ? { startSide } : {}),
        ...(subjectType ? { subjectType } : {}),
        outdated: node.isOutdated,
        ...(patch ? { patch } : {}),
        ...(diffHunk ? { diffHunk } : {}),
        excerpt: excerptOf(comments[0]?.body ?? ""),
        comments,
        ...(more !== undefined ? { more } : {}),
      }
    })
}

export function tailPatch(filePath: string, hunk: string, maxLines = DIFF_HUNK_LINES): string | undefined {
  const lines = hunk.replace(/\r\n/g, "\n").split("\n")
  const headerIndex = lines.findIndex((line) => line.startsWith("@@ "))
  if (headerIndex === -1) return undefined
  const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(lines[headerIndex]!)
  if (!match) return undefined
  let oldLine = Number(match[1])
  let newLine = Number(match[2])
  const body = lines.slice(headerIndex + 1).filter((line) => line.length > 0 && !line.startsWith("\\"))
  if (body.length === 0) return undefined
  const skip = Math.max(0, body.length - maxLines)
  for (let i = 0; i < skip; i++) {
    const ch = body[i]![0]
    if (ch === " ") {
      oldLine++
      newLine++
    } else if (ch === "-") {
      oldLine++
    } else if (ch === "+") {
      newLine++
    }
  }
  const kept = body.slice(skip)
  const oldCount = kept.filter((line) => line[0] === " " || line[0] === "-").length
  const newCount = kept.filter((line) => line[0] === " " || line[0] === "+").length
  return `--- a/${filePath}\n+++ b/${filePath}\n@@ -${oldLine},${oldCount} +${newLine},${newCount} @@\n${kept.join("\n")}\n`
}

export function excerptOf(markdown: string): string {
  return (
    markdown
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ""
  )
}

function readAttr(tag: string, name: string): string | undefined {
  const lower = tag.toLowerCase()
  const needle = name.toLowerCase() + "="
  let pos = 0
  while (pos < lower.length) {
    const idx = lower.indexOf(needle, pos)
    if (idx === -1) return undefined
    const prev = idx > 0 ? lower[idx - 1]! : " "
    if (prev !== " " && prev !== "\t" && prev !== "\n" && prev !== "\r") {
      pos = idx + needle.length
      continue
    }
    const start = idx + needle.length
    const quote = tag[start]
    if (quote === '"' || quote === "'") {
      const end = tag.indexOf(quote, start + 1)
      if (end === -1) return undefined
      return tag.slice(start + 1, end)
    }
    let end = start
    while (end < tag.length && !/[\s>]/.test(tag[end]!)) end++
    return tag.slice(start, end)
  }
  return undefined
}

function stripTagsPlain(input: string): string {
  let out = ""
  let i = 0
  while (i < input.length) {
    if (input[i] === "<") {
      const close = input.indexOf(">", i + 1)
      if (close !== -1 && close - i <= MAX_TAG_LEN) {
        i = close + 1
        continue
      }
    }
    out += input[i]!
    i++
  }
  return out.replace(/\s+/g, " ").trim()
}

function findTagClose(text: string, start: number): number {
  const limit = Math.min(text.length, start + MAX_TAG_LEN)
  let quote = ""
  for (let i = start; i < limit; i++) {
    const ch = text[i]!
    if (quote) {
      if (ch === quote) quote = ""
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === "<") return -1
    if (ch === ">") return i
  }
  return -1
}

function findClosingDetails(text: string, lower: string, start: number): { end: number; summary?: string } {
  let depth = 1
  let i = start
  let summary: string | undefined
  while (i < lower.length && depth > 0) {
    const nextOpen = lower.indexOf("<details", i)
    const nextClose = lower.indexOf("</details", i)
    if (nextClose === -1) return { end: text.length, summary }
    if (summary === undefined && depth === 1) {
      const sumOpen = lower.indexOf("<summary", i)
      if (sumOpen !== -1 && sumOpen < nextClose && (nextOpen === -1 || sumOpen < nextOpen)) {
        const openEnd = findTagClose(text, sumOpen + 8)
        const sumClose = openEnd === -1 ? -1 : lower.indexOf("</summary", openEnd + 1)
        if (openEnd !== -1 && sumClose !== -1 && sumClose < nextClose) {
          summary = stripTagsPlain(text.slice(openEnd + 1, sumClose))
        }
      }
    }
    if (nextOpen !== -1 && nextOpen < nextClose) {
      const after = lower[nextOpen + 8] ?? ""
      if (after === ">" || after === " " || after === "\t" || after === "\n" || after === "\r" || after === "/") {
        depth++
      }
      i = nextOpen + 8
      continue
    }
    depth--
    const closeEnd = findTagClose(text, nextClose + 9)
    i = closeEnd === -1 ? nextClose + 9 : closeEnd + 1
  }
  return { end: i, summary }
}

/** O(n) single-pass GitHub Markdown/HTML cleaner run once on the server per fetched PR/comment. */
export function cleanMarkdown(input: string, maxLength = BODY_CAP): string {
  const text = input.replace(/\r\n/g, "\n")
  const lower = text.toLowerCase()
  const out: string[] = []
  let i = 0
  let lineStart = true

  while (i < text.length) {
    const ch = text[i]!

    // Fenced code blocks (``` or ~~~) at line start (up to 3 leading spaces)
    if (lineStart) {
      let sp = i
      while (sp < text.length && sp - i < 3 && text[sp] === " ") sp++
      const fenceChar = text[sp]
      if (fenceChar === "`" || fenceChar === "~") {
        let len = 0
        while (sp + len < text.length && text[sp + len] === fenceChar) len++
        if (len >= 3) {
          const fence = fenceChar.repeat(len)
          let cursor = text.indexOf("\n", sp + len)
          if (cursor === -1) {
            out.push(text.slice(i))
            break
          }
          cursor++
          let end = text.length
          while (cursor < text.length) {
            const nl = text.indexOf("\n", cursor)
            const lineEnd = nl === -1 ? text.length : nl
            const trimmed = text.slice(cursor, lineEnd).trim()
            if (trimmed.startsWith(fence) && trimmed.replaceAll(fenceChar, "") === "") {
              end = nl === -1 ? text.length : nl + 1
              break
            }
            if (nl === -1) break
            cursor = nl + 1
          }
          out.push(text.slice(i, end))
          i = end
          lineStart = true
          continue
        }
      }
    }

    // Inline code spans
    if (ch === "`") {
      let ticks = 0
      while (i + ticks < text.length && text[i + ticks] === "`") ticks++
      const delim = "`".repeat(ticks)
      const close = text.indexOf(delim, i + ticks)
      if (close !== -1) {
        const span = text.slice(i, close + ticks)
        if (!span.includes("\n\n")) {
          out.push(span)
          i = close + ticks
          lineStart = false
          continue
        }
      }
      out.push(delim)
      i += ticks
      lineStart = false
      continue
    }

    // Markdown image badges: ![alt](url) -> `alt`
    if (ch === "!" && text[i + 1] === "[") {
      const altEnd = text.indexOf("]", i + 2)
      if (altEnd !== -1 && altEnd - i <= MAX_TAG_LEN && text[altEnd + 1] === "(") {
        const urlEnd = text.indexOf(")", altEnd + 2)
        if (urlEnd !== -1 && urlEnd - altEnd <= MAX_TAG_LEN && !text.slice(i, urlEnd).includes("\n")) {
          const alt = text.slice(i + 2, altEnd).trim()
          if (alt) out.push(`\`${alt}\``)
          i = urlEnd + 1
          lineStart = false
          continue
        }
      }
    }

    // HTML comments and tags
    if (ch === "<") {
      if (text.startsWith("<!--", i)) {
        const end = text.indexOf("-->", i + 4)
        if (end === -1) break
        i = end + 3
        continue
      }

      const next = text[i + 1] ?? ""
      if (/[a-zA-Z/]/.test(next)) {
        const close = findTagClose(text, i + 1)
        if (close !== -1) {
          const rawTag = text.slice(i, close + 1)
          const tagLower = lower.slice(i + 1, close).trim()
          const closing = tagLower.startsWith("/")
          const name = (closing ? tagLower.slice(1) : tagLower).split(/[\s/]/)[0] ?? ""

          if (!closing && name === "details") {
            const collapsed = findClosingDetails(text, lower, close + 1)
            if (collapsed.summary) out.push(`\n▸ ${collapsed.summary}\n`)
            i = collapsed.end
            lineStart = true
            continue
          }

          if (!closing && name === "a") {
            const closeA = lower.indexOf("</a>", close + 1)
            if (closeA !== -1 && closeA - close <= MAX_TAG_LEN * 4) {
              const href = readAttr(rawTag, "href")
              const label = stripTagsPlain(text.slice(close + 1, closeA))
              if (href && label) out.push(`[${label}](${href})`)
              else if (label) out.push(label)
              else if (href) out.push(href)
              i = closeA + 4
              lineStart = false
              continue
            }
          }

          if (!closing && name === "img") {
            const alt = readAttr(rawTag, "alt")?.trim()
            if (alt) out.push(`\`${alt}\``)
            i = close + 1
            lineStart = false
            continue
          }

          if (name === "br") {
            out.push("\n")
            i = close + 1
            lineStart = true
            continue
          }

          if (name === "hr") {
            out.push("\n---\n")
            i = close + 1
            lineStart = true
            continue
          }

          if (name === "strong" || name === "b") {
            out.push("**")
            i = close + 1
            lineStart = false
            continue
          }

          if (name === "em" || name === "i" || name === "sub" || name === "sup") {
            out.push("*")
            i = close + 1
            lineStart = false
            continue
          }

          if (name === "code") {
            out.push("`")
            i = close + 1
            lineStart = false
            continue
          }

          if (closing && (name === "p" || name === "div" || name === "tr" || name === "li")) {
            out.push("\n")
            i = close + 1
            lineStart = true
            continue
          }

          // Strip other HTML tags, preserving inner text
          i = close + 1
          continue
        }
      }
    }

    out.push(ch)
    lineStart = ch === "\n"
    i++
  }

  const normalized = out
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  if (normalized.length <= maxLength) return normalized
  return normalized.slice(0, maxLength - 1).trimEnd() + "…"
}

export function parsePullRequestFiles(
  url: string,
  stdout: string,
  shas?: { readonly baseSha?: string; readonly headSha?: string },
): CustomPullRequests.FileDiffs | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(GhRestFiles)(stdout))
  if (!parsed) return undefined
  const raw = Array.isArray(parsed[0])
    ? (parsed as ReadonlyArray<ReadonlyArray<typeof GhRestFile.Type>>).flat()
    : (parsed as ReadonlyArray<typeof GhRestFile.Type>)
  const files: CustomPullRequests.DiffFile[] = raw.map((file) => ({
    path: file.filename,
    ...(file.previous_filename ? { previousPath: file.previous_filename } : {}),
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.changes,
    ...(file.patch !== undefined ? { patch: file.patch } : {}),
    ...(file.sha ? { sha: file.sha } : {}),
    ...(file.blob_url ? { blobUrl: file.blob_url } : {}),
  }))
  return {
    url,
    ...(shas?.baseSha ? { baseSha: shas.baseSha } : {}),
    ...(shas?.headSha ? { headSha: shas.headSha } : {}),
    files,
  }
}

const CHECK_STATE_ORDER: Record<CustomPullRequests.CheckState, number> = {
  failed: 0,
  pending: 1,
  cancelled: 2,
  passed: 3,
  skipped: 4,
}

function normalizeCheckRunState(status: string, conclusion?: string | null): CustomPullRequests.CheckState {
  if (status.toUpperCase() !== "COMPLETED") return "pending"
  switch ((conclusion ?? "").toUpperCase()) {
    case "SUCCESS":
      return "passed"
    case "FAILURE":
    case "TIMED_OUT":
    case "ACTION_REQUIRED":
    case "STARTUP_FAILURE":
      return "failed"
    case "CANCELLED":
      return "cancelled"
    case "SKIPPED":
    case "NEUTRAL":
    case "STALE":
      return "skipped"
    default:
      return "pending"
  }
}

function normalizeStatusContextState(state: string): CustomPullRequests.CheckState {
  switch (state.toUpperCase()) {
    case "SUCCESS":
      return "passed"
    case "FAILURE":
    case "ERROR":
      return "failed"
    default:
      return "pending"
  }
}

function normalizeRollupState(
  raw: string,
  counts: { failed: number; pending: number; passed: number; total: number },
): CustomPullRequests.RollupState {
  if (counts.total === 0) return "neutral"
  switch (raw.toUpperCase()) {
    case "FAILURE":
    case "ERROR":
      return "failed"
    case "PENDING":
    case "EXPECTED":
      return "pending"
    case "SUCCESS":
      return "passed"
    default:
      if (counts.failed > 0) return "failed"
      if (counts.pending > 0) return "pending"
      if (counts.passed > 0) return "passed"
      return "neutral"
  }
}

function cleanSingleLine(value: string | null | undefined, max = 160): string | undefined {
  if (!value) return undefined
  const line = value.replace(/s+/g, " ").trim()
  if (!line) return undefined
  return line.length <= max ? line : line.slice(0, max - 1).trimEnd() + "…"
}

export function detailChecksQuery(owner: string, repo: string, number: number): string {
  return `query {
  repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) {
    pullRequest(number: ${number}) {
      headRefOid
      commits(last: 1) {
        nodes {
          commit {
            oid
            statusCheckRollup {
              state
              contexts(first: 100) {
                totalCount
                nodes {
                  __typename
                  ... on CheckRun {
                    id
                    name
                    status
                    conclusion
                    isRequired(pullRequestNumber: ${number})
                    detailsUrl
                    title
                    startedAt
                    completedAt
                    checkSuite {
                      app { name }
                      workflowRun {
                        workflow { name }
                      }
                    }
                  }
                  ... on StatusContext {
                    id
                    context
                    state
                    isRequired(pullRequestNumber: ${number})
                    description
                    targetUrl
                    createdAt
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}`
}

export function parseDetailChecks(url: string, stdout: string): CustomPullRequests.Checks | undefined {
  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(GhChecksResponse)(stdout))
  const pr = parsed?.data.repository?.pullRequest
  if (!pr) return undefined
  const commit = pr.commits.nodes.find((node): node is NonNullable<typeof node> => node !== null)?.commit
  const headSha = commit?.oid ?? pr.headRefOid ?? undefined
  const rollup = commit?.statusCheckRollup
  if (!rollup) {
    return {
      url,
      ...(headSha ? { headSha } : {}),
      state: "neutral",
      total: 0,
      passed: 0,
      failed: 0,
      pending: 0,
      skipped: 0,
      cancelled: 0,
      checks: [],
    }
  }

  const checks: CustomPullRequests.CheckItem[] = rollup.contexts.nodes
    .filter((node): node is NonNullable<typeof node> => node !== null)
    .map((node) => {
      if (node.__typename === "CheckRun") {
        const state = normalizeCheckRunState(node.status, node.conclusion)
        const workflow = node.checkSuite?.workflowRun?.workflow?.name ?? node.checkSuite?.app?.name ?? undefined
        const conclusion =
          node.status.toUpperCase() === "COMPLETED" ? (node.conclusion ?? undefined) : node.status
        const description = cleanSingleLine(node.title)
        return {
          id: node.id,
          name: node.name,
          ...(workflow ? { workflow } : {}),
          state,
          ...(conclusion ? { conclusion } : {}),
          ...(node.isRequired ? { required: true } : {}),
          ...(node.detailsUrl ? { url: node.detailsUrl } : {}),
          ...(description && description !== node.name ? { description } : {}),
          ...(node.startedAt ? { startedAt: node.startedAt } : {}),
          ...(node.completedAt ? { completedAt: node.completedAt } : {}),
        }
      }
      const state = normalizeStatusContextState(node.state)
      const description = cleanSingleLine(node.description)
      return {
        id: node.id,
        name: node.context,
        state,
        conclusion: node.state,
        ...(node.isRequired ? { required: true } : {}),
        ...(node.targetUrl ? { url: node.targetUrl } : {}),
        ...(description && description !== node.context ? { description } : {}),
        ...(node.createdAt ? { startedAt: node.createdAt } : {}),
      }
    })
    .sort((a, b) => {
      const orderDiff = CHECK_STATE_ORDER[a.state] - CHECK_STATE_ORDER[b.state]
      if (orderDiff !== 0) return orderDiff
      const reqDiff = (b.required ? 1 : 0) - (a.required ? 1 : 0)
      if (reqDiff !== 0) return reqDiff
      return a.name.localeCompare(b.name)
    })

  const passed = checks.filter((c) => c.state === "passed").length
  const failed = checks.filter((c) => c.state === "failed").length
  const pending = checks.filter((c) => c.state === "pending").length
  const skipped = checks.filter((c) => c.state === "skipped").length
  const cancelled = checks.filter((c) => c.state === "cancelled").length
  const total = Math.max(rollup.contexts.totalCount, checks.length)

  return {
    url,
    ...(headSha ? { headSha } : {}),
    state: normalizeRollupState(rollup.state, { failed, pending, passed, total }),
    total,
    passed,
    failed,
    pending,
    skipped,
    cancelled,
    checks,
  }
}
