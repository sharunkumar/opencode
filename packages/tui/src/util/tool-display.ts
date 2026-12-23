export function canonicalToolName(name: string) {
  if (name === "bash") return "shell"
  if (name === "task") return "subagent"
  if (name === "apply_patch") return "patch"
  return name
}

export function finiteNumber(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return
  return value
}

function primitiveEntries(input: Record<string, unknown>, omit: readonly string[] = []) {
  return Object.entries(input).filter(
    ([key, value]) =>
      !omit.includes(key) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean"),
  )
}

export function primitiveInputSummary(input: Record<string, unknown>, omit: readonly string[] = []) {
  const entries = primitiveEntries(input, omit)
  if (entries.length === 0) return ""
  return `[${entries.map(([key, value]) => `${key}=${String(value)}`).join(", ")}]`
}

export type ExecuteCall = {
  tool: string
  status: "running" | "completed" | "error" | "interrupted"
  input?: Record<string, unknown>
  shellID?: string
  metadata?: Record<string, unknown>
}

export function executeCalls(value: unknown): ExecuteCall[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((call) => {
    if (!isRecord(call)) return []
    const tool = call.tool
    const status = call.status
    if (
      typeof tool !== "string" ||
      (status !== "running" && status !== "completed" && status !== "error" && status !== "interrupted")
    )
      return []
    return [
      {
        tool,
        status,
        input: isRecord(call.input) ? call.input : undefined,
        ...(typeof call.shellID === "string" ? { shellID: call.shellID } : {}),
        ...(isRecord(call.metadata) ? { metadata: call.metadata } : {}),
      },
    ]
  })
}

export type ShowMedia = {
  uri: string
  mime: string
  name: string
  kind: "image" | "video"
  svg?: string
}

/** A `show.image`, `show.video`, or `show.svg` result: a preview path the client opens, never model content. */
export function parseShowMedia(value: unknown): ShowMedia | undefined {
  if (!isRecord(value)) return
  const item = value
  const uri = item.uri
  const mime = item.mime
  const name = item.name
  const kind = item.kind
  if (typeof uri !== "string" || typeof mime !== "string" || typeof name !== "string") return
  if (kind !== "image" && kind !== "video") return
  const svg = typeof item.svg === "string" ? item.svg : undefined
  return svg ? { uri, mime, name, kind, svg } : { uri, mime, name, kind }
}

export type ShowGroupStack = "horizontal" | "vertical"

export type ShowGroupNode = { kind: "media"; media: ShowMedia } | { kind: "group"; group: ShowGroup }

export type ShowGroup = {
  title?: string
  layout: "row" | "column"
  stack?: ShowGroupStack
  items: readonly ShowGroupNode[]
}

/** A `show.group` result: a nested tree of titled rows/columns of media previews. */
export function parseShowGroup(value: unknown, depth = 0): ShowGroup | undefined {
  if (depth > 8 || !isRecord(value)) return
  const layout = value.layout
  if (layout !== "row" && layout !== "column") return
  if (!Array.isArray(value.items)) return
  const items: ShowGroupNode[] = []
  for (const entry of value.items) {
    if (!isRecord(entry)) continue
    if (entry.kind === "media") {
      const media = parseShowMedia(entry.media)
      if (media) items.push({ kind: "media", media })
      continue
    }
    if (entry.kind === "group") {
      const group = parseShowGroup(entry.group, depth + 1)
      if (group) items.push({ kind: "group", group })
    }
  }
  if (items.length === 0) return
  const title = typeof value.title === "string" && value.title.trim() ? value.title.trim() : undefined
  const stack = value.stack === "horizontal" || value.stack === "vertical" ? value.stack : undefined
  return {
    ...(title ? { title } : {}),
    layout,
    ...(stack ? { stack } : {}),
    items,
  }
}

export type ShowGroupEntry = {
  readonly media: ShowMedia
  /** Titles from the outermost group to the immediate parent group. */
  readonly breadcrumb: readonly string[]
}

export function flattenShowGroupEntries(group: ShowGroup, breadcrumb: readonly string[] = []): ShowGroupEntry[] {
  const trail = group.title ? [...breadcrumb, group.title] : breadcrumb
  return group.items.flatMap((item) =>
    item.kind === "media"
      ? [{ media: item.media, breadcrumb: trail }]
      : flattenShowGroupEntries(item.group, trail),
  )
}

export function flattenShowGroup(group: ShowGroup): ShowMedia[] {
  return flattenShowGroupEntries(group).map((entry) => entry.media)
}

export type ShowGroupSlide =
  | {
      readonly kind: "single"
      readonly media: ShowMedia
      readonly breadcrumb: readonly string[]
    }
  | {
      readonly kind: "stack"
      readonly direction: ShowGroupStack
      readonly title?: string
      readonly items: readonly ShowMedia[]
      readonly breadcrumb: readonly string[]
    }

export function isStackedShowGroup(group: ShowGroup): boolean {
  if (!group.stack) return false
  const items = flattenShowGroup(group)
  return items.length > 1 && items.every((item) => item.kind === "image")
}

export function showGroupSlides(group: ShowGroup, breadcrumb: readonly string[] = []): ShowGroupSlide[] {
  if (isStackedShowGroup(group)) {
    return [
      {
        kind: "stack",
        direction: group.stack!,
        ...(group.title ? { title: group.title } : {}),
        items: flattenShowGroup(group),
        breadcrumb,
      },
    ]
  }
  const trail = group.title ? [...breadcrumb, group.title] : breadcrumb
  return group.items.flatMap((item) =>
    item.kind === "media"
      ? [{ kind: "single" as const, media: item.media, breadcrumb: trail }]
      : showGroupSlides(item.group, trail),
  )
}

/** A script that ran more calls of the same tool than this shows them as one group, expanded on click. */
export const EXECUTE_GROUP_THRESHOLD = 3
export const SHELL_GROUP_THRESHOLD = EXECUTE_GROUP_THRESHOLD

export type ExecuteCallItem =
  | { readonly kind: "call"; readonly call: ExecuteCall }
  | { readonly kind: "group"; readonly tool: string; readonly calls: readonly ExecuteCall[] }

export function groupExecuteCalls(
  calls: readonly ExecuteCall[],
  threshold = EXECUTE_GROUP_THRESHOLD,
): ExecuteCallItem[] {
  const byTool = new Map<string, ExecuteCall[]>()
  for (const call of calls) {
    const key = canonicalToolName(call.tool)
    const bucket = byTool.get(key)
    if (bucket) bucket.push(call)
    else byTool.set(key, [call])
  }
  const emitted = new Set<string>()
  const result: ExecuteCallItem[] = []
  for (const call of calls) {
    const key = canonicalToolName(call.tool)
    const bucket = byTool.get(key)!
    if (bucket.length <= threshold) {
      result.push({ kind: "call", call })
      continue
    }
    if (emitted.has(key)) continue
    emitted.add(key)
    result.push({ kind: "group", tool: key, calls: bucket })
  }
  return result
}

export function groupShellCalls(calls: readonly ExecuteCall[]) {
  const shells = calls.filter((call) => canonicalToolName(call.tool) === "shell")
  return { shells, grouped: shells.length > SHELL_GROUP_THRESHOLD }
}

export function executeCallSummary(call: ExecuteCall) {
  const args = primitiveInputSummary(call.input ?? {}).replace(/\s+/g, " ")
  return `${call.tool}${args ? ` ${args}` : ""}`
}

type HttpUrl = { head: string; rest: string }

export function fitExecuteCallSummary(call: ExecuteCall, maxWidth: number) {
  const full = executeCallSummary(call)
  if (!Number.isFinite(maxWidth) || maxWidth <= 0) return full
  let overflow = stringWidth(full) - maxWidth
  if (overflow <= 0) return full

  const entries = primitiveEntries(call.input ?? {}).map(([key, value]) => {
    const raw = String(value).replace(/\s+/g, " ")
    return { label: key.replace(/\s+/g, " "), raw, url: parseHttpUrl(raw) }
  })
  if (!entries.some((entry) => entry.url !== undefined)) return full

  const values = entries.map((entry) => entry.raw)
  const trim = (mode: "url-path" | "other" | "url-host") => {
    entries.forEach((entry, index) => {
      if (overflow <= 0 || (mode === "other") === Boolean(entry.url)) return
      const width = stringWidth(values[index]!)
      const min =
        mode === "url-path"
          ? Math.min(
              width,
              stringWidth(entry.url!.head) + (entry.url!.rest.startsWith("/") ? 2 : entry.url!.rest ? 1 : 0),
            )
          : mode === "other"
            ? width <= 4
              ? width
              : 1
            : 1
      const limit = Math.max(min, width - overflow)
      if (limit >= width) return
      const next = entry.url ? shortenUrl(entry.url, limit) : Locale.truncateWidth(values[index]!, limit)
      values[index] = next
      overflow -= width - stringWidth(next)
    })
  }
  trim("url-path")
  trim("other")
  const urlWidth = entries.reduce((sum, entry, index) => sum + (entry.url ? stringWidth(values[index]!) : 0), 0)
  if (overflow > 0 && overflow < urlWidth) trim("url-host")

  return `${call.tool} [${entries.map((entry, index) => `${entry.label}=${values[index]!}`).join(", ")}]`
}

function parseHttpUrl(value: string): HttpUrl | undefined {
  const trimmed = value.trim()
  const match = trimmed.match(/^(https?:\/\/)([^/?#\\]+)/i)
  if (!match) return
  const parsed = URL.parse(trimmed)
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) return
  const authority = match[2]!
  const at = authority.lastIndexOf("@")
  const head = at === -1 ? `${match[1]!}${authority}` : `${match[1]!}…@${authority.slice(at + 1)}`
  return { head, rest: trimmed.slice(match[0].length) }
}

function shortenUrl(url: HttpUrl, maxWidth: number) {
  const base = `${url.head}${url.rest}`
  if (stringWidth(base) <= maxWidth) return base
  if (!url.rest.startsWith("/")) return Locale.truncateWidth(base, maxWidth)
  const cut = url.rest.search(/[?#]/)
  const pathname = cut === -1 ? url.rest : url.rest.slice(0, cut)
  const segments = pathname.split("/").filter(Boolean)
  if (segments.length < 2) return Locale.truncateWidth(base, maxWidth)
  const compact = `${url.head}/…/${segments.at(-1)!}${pathname.endsWith("/") ? "/" : ""}${cut === -1 ? "" : url.rest.slice(cut)}`
  return stringWidth(compact) <= maxWidth ? compact : Locale.truncateWidth(base, maxWidth)
}

export function webSearchProviderName(provider: unknown) {
  if (typeof provider !== "string" || !provider) return ""
  if (provider === "opencode") return "OpenCode"
  return `${provider[0].toUpperCase()}${provider.slice(1)}`
}

export function webSearchProviderLabel(provider: unknown) {
  const name = webSearchProviderName(provider)
  return name ? `Web Search via ${name}` : "Web Search"
}

export function toolDisplayMetadata(state: unknown): Record<string, unknown> {
  if (!state || typeof state !== "object" || Array.isArray(state)) return {}
  if (!("status" in state) || state.status === "streaming") return {}
  if (!("metadata" in state) || !state.metadata || typeof state.metadata !== "object") return {}
  if (Array.isArray(state.metadata)) return {}
  return state.metadata as Record<string, unknown>
}

export function toolDisplayContent(state: SessionMessageAssistantTool["state"]) {
  if (state.status === "streaming" || state.status === "running") return []
  return state.content ?? []
}

export function nonEmptyToolContent<T>(content: ReadonlyArray<T> | undefined): [T, ...T[]] | undefined {
  if (!content) return undefined
  const [first, ...rest] = content
  return first === undefined ? undefined : [first, ...rest]
}
import type { SessionMessageAssistantTool } from "@opencode/client/promise"
import { Locale } from "./locale"
import { isRecord } from "./record"
import { stringWidth } from "./string-width"
