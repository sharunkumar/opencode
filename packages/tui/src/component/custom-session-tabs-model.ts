import type { SessionTab } from "../context/session-tabs-model"

export type SessionTabChild = { sessionID: string; prefix: string }

/** Keeps each group's tabs contiguous, ordering groups by their first tab and tabs by their stored order. */
export function groupSessionTabs(tabs: SessionTab[], groupOf: (sessionID: string) => string | undefined) {
  return [...Map.groupBy(tabs, (tab) => groupOf(tab.sessionID) ?? "").values()].flat()
}

/** Sessions that are open, plus ancestors needed to reach them from the root. */
export function openSessionDescendants<T extends { id: string; parentID?: string }>(
  rootID: string,
  sessions: readonly T[],
  open: (session: T) => boolean,
) {
  const byID = new Map(sessions.map((session) => [session.id, session]))
  const keep = new Set<string>()
  for (const session of sessions) {
    if (!open(session)) continue
    let current: string | undefined = session.id
    while (current && current !== rootID) {
      if (!keep.add(current)) break
      current = byID.get(current)?.parentID
    }
  }
  return sessions.filter((session) => session.id === rootID || keep.has(session.id))
}

/** Descendants of a tab's root session in creation order, with tree-guide prefixes such as "│  └─ ". */
export function sessionTabChildren(
  rootID: string,
  sessions: readonly { id: string; parentID?: string; created: number }[],
) {
  const byParent = Map.groupBy(
    sessions.filter((session) => session.parentID).toSorted((a, b) => a.created - b.created),
    (session) => session.parentID,
  )
  const walk = (parentID: string, indent: string): SessionTabChild[] =>
    (byParent.get(parentID) ?? []).flatMap((child, index, siblings) => {
      const last = index === siblings.length - 1
      return [
        { sessionID: child.id, prefix: indent + (last ? "└─ " : "├─ ") },
        ...walk(child.id, indent + (last ? "   " : "│  ")),
      ]
    })
  return walk(rootID, "")
}

export type SessionTabSections = {
  pinned: SessionTab[]
  active: SessionTab[]
  working: SessionTab[]
  settled: SessionTab[]
}

/** Partitions tabs into Pinned, Active, Working, and Settled sections, sorted recent-first within Active/Working/Settled. */
export function partitionSessionTabs(input: {
  tabs: readonly SessionTab[]
  pinned: readonly string[]
  settled?: readonly string[]
  isWorking: (sessionID: string) => boolean
  updatedAt: (sessionID: string) => number
  projectFilter?: string
  projectOf?: (sessionID: string) => string | undefined
}): SessionTabSections {
  const index = new Map(input.tabs.map((tab, i) => [tab.sessionID, i]))
  const pinOrder = new Map(input.pinned.map((id, i) => [id, i]))
  const settledOrder = new Map((input.settled ?? []).map((id, i) => [id, i]))
  const visible = input.projectFilter
    ? input.tabs.filter((tab) => input.projectOf?.(tab.sessionID) === input.projectFilter)
    : [...input.tabs]

  const pinned: SessionTab[] = []
  const active: SessionTab[] = []
  const working: SessionTab[] = []
  const settled: SessionTab[] = []

  for (const tab of visible) {
    if (settledOrder.has(tab.sessionID)) {
      settled.push(tab)
      continue
    }
    if (pinOrder.has(tab.sessionID)) {
      pinned.push(tab)
      continue
    }
    if (input.isWorking(tab.sessionID)) {
      working.push(tab)
      continue
    }
    active.push(tab)
  }

  const byRecent = (a: SessionTab, b: SessionTab) => {
    const diff = input.updatedAt(b.sessionID) - input.updatedAt(a.sessionID)
    if (diff !== 0) return diff
    return (index.get(a.sessionID) ?? 0) - (index.get(b.sessionID) ?? 0)
  }

  pinned.sort((a, b) => (pinOrder.get(a.sessionID) ?? 0) - (pinOrder.get(b.sessionID) ?? 0))
  active.sort(byRecent)
  working.sort(byRecent)
  settled.sort((a, b) => (settledOrder.get(a.sessionID) ?? 0) - (settledOrder.get(b.sessionID) ?? 0))

  return { pinned, active, working, settled }
}

/** Two-character uppercase monogram for a project badge, e.g. "my-api" -> "MA", "t3code" -> "T3". */
export function projectBadge(name: string | undefined): string {
  const cleaned = (name ?? "").trim()
  if (!cleaned) return "··"
  if (/^[a-zA-Z]\d/.test(cleaned)) return cleaned.slice(0, 2).toUpperCase()
  const parts = cleaned.split(/[-_./\s]+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  const camel = cleaned.match(/^[a-z]+([A-Z])/)
  if (camel) return (cleaned[0] + camel[1]).toUpperCase()
  return cleaned.slice(0, 2).toUpperCase().padEnd(2, " ")
}

/** Compact T3-style relative age ("now", "7m", "2h", "3d", "2mo"). */
export function formatRelativeAge(timestampMs: number | undefined, nowMs: number): string {
  if (!timestampMs || timestampMs <= 0) return ""
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  if (diffSec < 60) return "now"
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  return `${months}mo`
}
