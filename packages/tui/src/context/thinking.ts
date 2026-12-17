export type ThinkingMode = "show" | "hide"

const MODES: readonly ThinkingMode[] = ["show", "hide"] as const

// OpenAI's Responses API surfaces reasoning summaries that start with a bolded
// title block: "**Inspecting PR workflow**\n\n<body>". Treat that first block,
// or a complete title still awaiting its body while streaming, as disclosure
// metadata so the TUI can style its header independently from the markdown body.
export function reasoningSummary(text: string) {
  const content = text.trim()
  const match = content.match(/^\*\*([^*\n]+)\*\*(?:\r?\n\r?\n|$)/)
  if (!match) return { title: null, body: content }
  return { title: match[1].trim(), body: content.slice(match[0].length).trimEnd() }
}

// Tracks the latest standalone bolded section header ("**Step**") as multi-section
// reasoning streams (e.g. Gemini thinking summaries), ignoring fenced code blocks.
export function latestReasoningTitle(text: string): string | null {
  const lines = text.trim().split(/\r?\n/)
  let latest: string | null = null
  let fence: string | null = null

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim()
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      if (!fence) fence = marker[0]!
      else if (marker[0] === fence && trimmed.replaceAll(fence, "") === "") fence = null
      continue
    }
    if (fence) continue

    const headerMatch = trimmed.match(/^\*\*([^*\n]+)\*\*$/)
    if (!headerMatch) continue
    const prevBlank = i === 0 || lines[i - 1]!.trim() === ""
    const nextBlank = i === lines.length - 1 || lines[i + 1]!.trim() === ""
    if (!prevBlank || !nextBlank) continue
    const candidate = headerMatch[1]!.trim()
    if (candidate) latest = candidate
  }

  return latest
}

// Cycle order matches the slash command: show → hide → show.
export function nextThinkingMode(current: ThinkingMode): ThinkingMode {
  const idx = MODES.indexOf(current)
  return MODES[(idx + 1) % MODES.length] ?? "show"
}
