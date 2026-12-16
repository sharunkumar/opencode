/** @jsxImportSource @opentui/solid */
import { TextAttributes } from "@opentui/core"
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { useTheme, useThemes } from "../context/theme"
import { usePlugin } from "../plugin/context"
import { tint } from "../theme/color"
import { SplitBorder } from "../ui/border"

export type MarkdownDiffMode = "raw" | "render"
export type MarkdownDiffLayout = "inline" | "split"
export type RichDiffFormat = "markdown" | "jira"

const ICON_INLINE = "\ueb57"
const ICON_SPLIT = "\ueb56"
const ICON_MARKDOWN = "\uf48a"
const ICON_JIRA = "\ue75c"
const ICON_RAW = "\uf44f"

export type MarkdownDiffBlock =
  | { readonly kind: "context" | "add" | "remove"; readonly content: string }
  | { readonly kind: "pair"; readonly removed: string; readonly added: string }
  | { readonly kind: "separator" }

export function isMarkdownFile(filePath: string | undefined): boolean {
  if (!filePath) return false
  return /\.(md|mdx|markdown)$/i.test(filePath)
}

const JIRA_WIKI_SIGNAL =
  /(?:^h[1-6]\.\s|\{(?:code(?::[^}\n]*)?|noformat|quote|panel(?::[^}\n]*)?)\}|\{\{[^}\n]+\}\}|^\|\|[^|\n]+\|\||\[[^\]|\n]+\|https?:\/\/[^\]\n]+\])/m

export function richDiffFormat(filePath: string | undefined, text?: string): RichDiffFormat | undefined {
  if (!filePath) return undefined
  if (isMarkdownFile(filePath)) return "markdown"
  if (/\.(jira|wiki)$/i.test(filePath)) return "jira"
  if (/\.txt$/i.test(filePath) && text) {
    const sample = text
      .split("\n")
      .map((line) => (/^[+ -]/.test(line) ? line.slice(1) : line))
      .join("\n")
    if (JIRA_WIKI_SIGNAL.test(sample)) return "jira"
  }
  return undefined
}

/** Converts common Jira wiki markup into GitHub-flavored Markdown for OpenTUI rendering. */
export function jiraWikiToMarkdown(input: string): string {
  const codeBlocks: string[] = []
  const stash = (block: string) => {
    const id = codeBlocks.push(block) - 1
    return `\u0000CODE_${id}\u0000`
  }

  let text = input.replace(
    /\{code(?::([^}\n]+))?\}\r?\n?([\s\S]*?)\r?\n?\{code\}/g,
    (_, lang: string | undefined, body: string) => {
      const cleanLang = (lang ?? "")
        .split("|")[0]
        .replace(/^language=/, "")
        .trim()
      return stash(`\`\`\`${cleanLang}\n${body}\n\`\`\``)
    },
  )
  text = text.replace(/\{noformat\}\r?\n?([\s\S]*?)\r?\n?\{noformat\}/g, (_, body: string) =>
    stash(`\`\`\`\n${body}\n\`\`\``),
  )
  text = text.replace(/\{quote\}\r?\n?([\s\S]*?)\r?\n?\{quote\}/g, (_, body: string) =>
    body
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n"),
  )
  text = text.replace(
    /\{panel(?::[^}\n]*title=([^|}\n]+)[^}\n]*)?\}\r?\n?([\s\S]*?)\r?\n?\{panel\}/g,
    (_, title, body) => (title ? `**${String(title).trim()}**\n\n${String(body)}` : String(body)),
  )

  const lines = text.split("\n")
  const out: string[] = []
  for (const rawLine of lines) {
    if (rawLine.includes("\u0000CODE_")) {
      out.push(rawLine)
      continue
    }
    const heading = /^h([1-6])\.\s+(.*)$/.exec(rawLine)
    if (heading) {
      out.push(`${"#".repeat(Number(heading[1]))} ${convertInlineJira(heading[2])}`)
      continue
    }
    const tableHeader = /^\|\|(.+)\|\|\s*$/.exec(rawLine)
    if (tableHeader) {
      const cols = tableHeader[1].split("||").map((c) => convertInlineJira(c.trim()))
      out.push(`| ${cols.join(" | ")} |`)
      out.push(`| ${cols.map(() => "---").join(" | ")} |`)
      continue
    }
    const tableRow = /^\|(.+)\|\s*$/.exec(rawLine)
    if (tableRow) {
      const cols = tableRow[1].split("|").map((c) => convertInlineJira(c.trim()))
      out.push(`| ${cols.join(" | ")} |`)
      continue
    }
    const bullet = /^(\*{1,4})\s+(.*)$/.exec(rawLine)
    if (bullet) {
      out.push(`${"  ".repeat(bullet[1].length - 1)}- ${convertInlineJira(bullet[2])}`)
      continue
    }
    const numbered = /^(#{1,4})\s+(.*)$/.exec(rawLine)
    if (numbered) {
      out.push(`${"  ".repeat(numbered[1].length - 1)}1. ${convertInlineJira(numbered[2])}`)
      continue
    }
    out.push(convertInlineJira(rawLine))
  }

  return out.join("\n").replace(/\u0000CODE_(\d+)\u0000/g, (_, idx) => codeBlocks[Number(idx)] ?? "")
}

function convertInlineJira(line: string): string {
  const inlineCode: string[] = []
  let s = line.replace(/\{\{([^}\n]+)\}\}/g, (_, code: string) => {
    const id = inlineCode.push(`\`${code}\``) - 1
    return `\u0000INLINE_${id}\u0000`
  })
  s = s.replace(/\[([^\]|\n]+)\|([^\]\n]+)\]/g, "[$1]($2)")
  s = s.replace(/(^|[\s(])\*([^*\s](?:[^*\n]*?[^*\s])?)\*(?=$|[\s.,;:!?)])/g, "$1**$2**")
  s = s.replace(/(^|[\s(])_([^_\s](?:[^_\n]*?[^_\s])?)_(?=$|[\s.,;:!?)])/g, "$1*$2*")
  return s.replace(/\u0000INLINE_(\d+)\u0000/g, (_, idx) => inlineCode[Number(idx)] ?? "")
}

/** Splits a unified diff patch into contiguous context, removed, and added markdown blocks. */
export function markdownDiffBlocks(patch: string, layout: MarkdownDiffLayout = "inline"): MarkdownDiffBlock[] {
  const raw: MarkdownDiffBlock[] = []
  let current: { kind: "context" | "add" | "remove"; lines: string[] } | undefined
  let hunkCount = 0

  const flush = () => {
    if (!current) return
    const content = current.lines.join("\n").replace(/^\n+|\n+$/g, "")
    if (content.trim().length > 0) {
      raw.push({ kind: current.kind, content })
    }
    current = undefined
  }

  for (const line of patch.split("\n")) {
    if (line.startsWith("@@ ")) {
      flush()
      if (hunkCount > 0) raw.push({ kind: "separator" })
      hunkCount++
      continue
    }
    if (hunkCount === 0) continue
    if (line.startsWith("\\")) continue
    const kind = line.startsWith("+")
      ? "add"
      : line.startsWith("-")
        ? "remove"
        : line.startsWith(" ")
          ? "context"
          : undefined
    if (!kind) continue
    if (current?.kind !== kind) {
      flush()
      current = { kind, lines: [] }
    }
    current.lines.push(line.slice(1))
  }
  flush()

  if (layout !== "split") return raw

  const paired: MarkdownDiffBlock[] = []
  for (let i = 0; i < raw.length; i++) {
    const block = raw[i]
    const next = raw[i + 1]
    if (block.kind === "remove" && next?.kind === "add") {
      paired.push({ kind: "pair", removed: block.content, added: next.content })
      i++
      continue
    }
    paired.push(block)
  }
  return paired
}

export function MarkdownViewToggle(props: {
  format?: RichDiffFormat
  mode: MarkdownDiffMode
  onChange: (mode: MarkdownDiffMode) => void
  layout?: MarkdownDiffLayout
  onLayoutChange?: (layout: MarkdownDiffLayout) => void
}) {
  const theme = useTheme()
  const [hovered, setHovered] = createSignal<string>()
  const activeBg = () => theme.background.raised.high
  const idleBg = () => tint(theme.background.raised.base, theme.background.raised.high, 0.35)

  const Tab = (tab: { id: string; active: boolean; label: string; onSelect: () => void }) => {
    const hover = () => hovered() === tab.id
    return (
      <box
        height={1}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={tab.active ? activeBg() : hover() ? idleBg() : undefined}
        onMouseOver={() => setHovered(tab.id)}
        onMouseOut={() => setHovered(undefined)}
        onMouseDown={(event) => {
          event.stopPropagation()
        }}
        onMouseUp={(event) => {
          event.stopPropagation()
          tab.onSelect()
        }}
      >
        <text
          fg={tab.active || hover() ? theme.text.base : theme.text.muted}
          selectable={false}
          wrapMode="none"
          attributes={tab.active ? TextAttributes.BOLD : undefined}
        >
          {tab.label}
        </text>
      </box>
    )
  }

  return (
    <box flexDirection="row" flexShrink={0} gap={1}>
      <Show when={props.mode === "render" && props.layout && props.onLayoutChange}>
        <box flexDirection="row" flexShrink={0} backgroundColor={idleBg()}>
          <Tab
            id="layout-inline"
            active={props.layout === "inline"}
            label={ICON_INLINE}
            onSelect={() => props.onLayoutChange?.("inline")}
          />
          <Tab
            id="layout-split"
            active={props.layout === "split"}
            label={ICON_SPLIT}
            onSelect={() => props.onLayoutChange?.("split")}
          />
        </box>
      </Show>
      <box flexDirection="row" flexShrink={0} backgroundColor={idleBg()}>
        <Tab
          id="mode-render"
          active={props.mode === "render"}
          label={props.format === "jira" ? ICON_JIRA : ICON_MARKDOWN}
          onSelect={() => props.onChange("render")}
        />
        <Tab id="mode-raw" active={props.mode === "raw"} label={ICON_RAW} onSelect={() => props.onChange("raw")} />
      </box>
    </box>
  )
}

export function MarkdownDiffPreview(props: {
  format?: RichDiffFormat
  content?: string
  patch?: string
  layout?: MarkdownDiffLayout
}) {
  const theme = useTheme()
  const { currentSyntax: syntax } = useThemes()
  const plugins = usePlugin()
  const toMarkdown = (text: string) => (props.format === "jira" ? jiraWikiToMarkdown(text) : text)
  const blocks = createMemo((): MarkdownDiffBlock[] => {
    if (props.patch !== undefined) return markdownDiffBlocks(props.patch, props.layout ?? "inline")
    return props.content ? [{ kind: "context", content: props.content }] : []
  })

  const renderMarkdown = (content: string, bg: typeof theme.background.raised.base) => (
    <markdown
      syntaxStyle={syntax()}
      renderBlock={plugins.markdown()}
      content={toMarkdown(content)}
      tableOptions={{ style: "grid", cellPaddingX: 1, borderColor: theme.border.base }}
      conceal={true}
      fg={theme.markdown.text}
      bg={bg}
    />
  )

  const removedBox = (content: string, split = false) => (
    <box
      flexGrow={split ? 1 : undefined}
      flexBasis={split ? 0 : undefined}
      minWidth={split ? 0 : undefined}
      border={["left"]}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.diff.highlight.removed}
      backgroundColor={theme.diff.background.removed}
      paddingLeft={1}
      paddingRight={1}
    >
      {renderMarkdown(content, theme.diff.background.removed)}
    </box>
  )

  const addedBox = (content: string, split = false) => (
    <box
      flexGrow={split ? 1 : undefined}
      flexBasis={split ? 0 : undefined}
      minWidth={split ? 0 : undefined}
      border={["left"]}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.diff.highlight.added}
      backgroundColor={theme.diff.background.added}
      paddingLeft={1}
      paddingRight={1}
    >
      {renderMarkdown(content, theme.diff.background.added)}
    </box>
  )

  return (
    <box flexDirection="column" gap={1} paddingLeft={1} paddingRight={1}>
      <For each={blocks()}>
        {(block) => (
          <Switch>
            <Match when={block.kind === "separator"}>
              <text fg={theme.text.muted} selectable={false}>
                ···
              </text>
            </Match>
            <Match when={block.kind === "pair" ? block : undefined}>
              {(item) => (
                <box flexDirection="row" gap={1} width="100%">
                  {removedBox(item().removed, true)}
                  {addedBox(item().added, true)}
                </box>
              )}
            </Match>
            <Match when={block.kind === "remove" ? block : undefined}>{(item) => removedBox(item().content)}</Match>
            <Match when={block.kind === "add" ? block : undefined}>{(item) => addedBox(item().content)}</Match>
            <Match when={block.kind === "context" ? block : undefined}>
              {(item) => renderMarkdown(item().content, theme.background.raised.base)}
            </Match>
          </Switch>
        )}
      </For>
    </box>
  )
}
