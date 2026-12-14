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

export function primitiveInputSummary(input: Record<string, unknown>, omit: readonly string[] = []) {
  const entries = Object.entries(input).filter(([key, value]) => {
    if (omit.includes(key)) return false
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
  })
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

export type ShowGroupNode = { kind: "media"; media: ShowMedia } | { kind: "group"; group: ShowGroup }

export type ShowGroup = {
  title?: string
  layout: "row" | "column"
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
  return title ? { title, layout, items } : { layout, items }
}

export function flattenShowGroup(group: ShowGroup): ShowMedia[] {
  const out: ShowMedia[] = []
  for (const item of group.items) {
    if (item.kind === "media") out.push(item.media)
    else out.push(...flattenShowGroup(item.group))
  }
  return out
}

/** A script that ran more shells than this shows them as one group, expanded on click. */
export const SHELL_GROUP_THRESHOLD = 3

export function groupShellCalls(calls: readonly ExecuteCall[]) {
  const shells = calls.filter((call) => canonicalToolName(call.tool) === "shell")
  return { shells, grouped: shells.length > SHELL_GROUP_THRESHOLD }
}

export function executeCallSummary(call: ExecuteCall) {
  const args = primitiveInputSummary(call.input ?? {}).replace(/\s+/g, " ")
  return `${call.tool}${args ? ` ${args}` : ""}`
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
import { isRecord } from "./record"
