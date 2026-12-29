# Fork Additions

## Skill Auto-Load

The plugin `custom.skills.auto-load` adds named local skills to the system prompts of main sessions and removes them from `available_skills`. It reads inline `skill.content` only, so lazy MCP skills are not supported. Configure it with `{ "plugins": [{ "package": "custom.skills.auto-load", "options": { "skills": ["a", "b"] } }] }`.

## Home Memory Off By Default

The flag `home_memory` is opt-in only in this fork. The personal workspace reference and daily maintenance session stay off in every build, including local and dev. Opt in with `OPENCODE_FLAGS=home_memory` or `experimental.home_memory: true`.

## Builtin Plugin Options

A `plugins` config entry enables a builtin plugin when its `package` is the plugin id and passes `options` to it. Wildcard entries (`custom.*`) pass no options.

## Disabled Workflows

Only the fork's `ci` workflow runs. After merging upstream, run `make disable-workflows` to disable all other workflows.

## Removed Upstream Custom Tools

Upstream's legacy v1 GitHub custom tools were removed because they fail to load on v2 and break prompt runs in this repo.

## Fork CI Workflow

The fork CI workflow checks pull requests and pushes to `dev`. On a push to `dev`, it builds the CLI and publishes a datever GitHub Release.

## Makefile

- `make build-single` builds the single-file `opencode` binary.
- `make generate` regenerates the protocol, client, and docs.
- `make tests` runs the fork's test suite.
- `make git-setup` registers the custom git merge drivers.

## Merge Drivers

Custom git merge drivers automatically resolve migration registry, schema snapshot, and generated protocol/client/Rust-host conflicts during upstream merges (regenerated afterward via `make generate`). Run `make git-setup` once in each clone.

## Interrupt-and-Submit Keybind (`prompt_interrupt_submit`)

`ctrl+return` (`prompt_interrupt_submit`) stops the active run and submits the prompt as a new run instead of inserting a newline. Requires the kitty keyboard protocol.

## Click-to-Toggle MCPs in TUI Sidebar

Click an MCP in the sidebar to enable or disable it. A connection in progress has status `pending` (v1 servers sending `connecting` normalize to `pending` on load; the web UI still displays "connecting").

## Prompt Stash Defaults

`ctrl+s` stashes the current prompt. `ctrl+shift+s` restores the last stashed prompt.

## Terminal Title Without `OC |` Prefix

Terminal titles of sessions and plugins show the plain title or id without an `OC |` prefix.

## Bash Tool Syntax Highlighting (TUI)

The TUI highlights bash and shell tool commands with tree-sitter bash, rendering the `$ ` marker separately so the grammar sees only the command.

## Provider Colorization (TUI)

Each provider gets a stable theme color in the model picker and prompt footer.

## Model Keyword Highlights (TUI)

The `cli.json` setting `model_keywords` holds case-insensitive regexes. The TUI colors matching text in model names in the model picker and prompt footer.

## Free Badge for Zero-Cost Models (TUI)

The model picker shows a `Free` footer for any model with `cost.input === 0`, across all providers.

## Agent Cycle Tab Strip (TUI)

`Tab` selects the next agent and `Shift+Tab` selects the previous agent. A colored list of agents appears briefly; click an agent to select it.

## Dynamic Latest Thinking Header (TUI)

Collapsed reasoning summaries display the latest standalone bolded section header as multi-section thoughts stream (such as Gemini thinking blocks) with a smooth shimmer and feathered wipe transition on each header switch, rather than staying pinned to the first header.

## Per-Agent Thinking Visibility (TUI)

An agent can set `thinking: "show" | "hide"` in `opencode.json` (`agents.<id>.thinking`) or agent markdown frontmatter. It overrides `session.thinking` in the TUI for that agent's sessions and messages.

## Agent Colors (TUI)

An agent without an explicit `color` gets a stable color derived from its id.

## Code Mode Shell Rows & Generic Tool Grouping

Inside `execute`, a `tools.shell(...)` call renders like a direct `shell` call: its command, a spinner while it runs, and streamed output by shell ID. The durable tool runner preserves `context.progress` updates emitted during the `start` phase.

Any tool called more than 3 times inside an `execute` script (`read`, `shell`, `grep`, etc.) folds into a single collapsible summary row (e.g. `42 reads · click to show`) at its first appearance.

## No Default Shell and Execute Timeout

Direct `shell` calls and `execute` calls (`full_codemode`) have no default timeout and wait until the command or script finishes. An explicit `timeout` still applies: a foreground call moves to the background and a background shell stops. For `shell`, `timeout: 0` also means no timeout.

A `shell` call inside `execute` also has no default timeout and runs until exit; passing an explicit `timeout` stops the command and throws (`0` also means no timeout).

## Direct Shell with `full_codemode`

With `full_codemode`, `shell` remains a direct tool and also stays in the `execute` catalog, so models can call it either directly or as `tools.shell(...)`.

## Code Mode Reserved Globals in Catalog Instructions

The Code Mode catalog instructions dynamically list every active host global and cell binding (`tools`, `search`, `sessionID`, `inputs`, plus active extensions such as `fetch`, `path`, `Bun`, `agent`, `llm`) so models do not shadow them with top-level declarations.

## Direct Search Tools with `full_codemode`

With `full_codemode`, `glob` and `grep` remain direct tools instead of being hidden.

## `/timeouts` Command

The plugins `custom.shell.timeouts` and `custom.timeouts` (TUI) toggle a `timeout: 0` override for foreground shell commands per session. Since shell calls have no default timeout, the toggle is a no-op.

## Task Tool Invalid `task_id`

The plugin `custom.tool.subagent.resume` starts a new subagent instead of failing when `sessionID` is not a child of the current session.

## Vertical Tabs Default

Session tabs are vertical by default in the TUI (`tabs.layout`) and desktop app (`appearance.tabLayout`).

## Custom Vertical Sidebar (T3-Style, TUI)

The expanded vertical rail uses a T3 Code–style layout while horizontal tabs remain upstream:

- **Action bar below threads**: wide `+ New` button with a compact search button on the right.
- **Compact 1-line rows**: threads in the TUI's starting project render flat at the top with no header; threads from other projects group below under colored project headers. Each row shows the status indicator, single-line truncated title (with rename shimmer and unread glow), and live relative age (`now`, `7m`, `2h`, `3d`; swaps to a close button on hover for idle tabs).
- **Lifecycle sections**: optional `PINNED` at the top (persisted locally, toggled from the right-click menu), main open threads sorted recent-first with working tabs sunk to the bottom, and a bottom-docked `SETTLED` section (always open; middle-click or hover close settles a thread, clicking a settled thread views it without moving it back, and it returns automatically only if it starts working again; middle-click or hover close inside `SETTLED` closes it).

## Tab Background Job Markers (TUI)

In the vertical tab rail, persistent background jobs (not one-off foreground shell commands) render distinct Nerd Font markers for background shells and background Code Mode jobs when nothing else (busy, attention, unread) takes the indicator. In the expanded rail, a subagent with a running background job stays visible in the subtree and carries the marker on its own row instead of the parent tab (compact vertical tabs roll it up to the parent).

## Composer Picker Shell Priority & Live Preview (TUI)

Opening the composer picker (`down`) prioritizes the Shell tab whenever a shell is running, ahead of Subagents and Scripts/Jobs. While navigating shells with `up`/`down`, a floating window above the composer previews the selected shell's live output.

## Subagent List Order (TUI)

The vertical tab subtree lists these sessions, oldest first by `time.created`:

- unresolved children (running, pending, permission, question, or running background job)
- the child currently being viewed
- ancestors of those sessions

The subagent picker lists all children, oldest first by `time.created`.

## Markdown & Jira Wiki Rich Diff Toggle (TUI)

Markdown files and Jira wiki files (`.jira`, `.wiki`, or `.txt` files containing Jira wiki syntax) default to a rendered rich diff (green/red left bars and diff tints on added/removed blocks) with a rendered/raw icon toggle in the top right of the tool header, plus an inline/side-by-side toggle alongside it when viewing edits.

## Auto Unified Diff for One-Sided Patches (TUI)

Inline diffs automatically fall back from `split` to `unified` view when a patch only adds or only removes lines (created or deleted files), matching Sublime Merge's auto diff mode instead of leaving half the view empty.

## Diff Line Comments (TUI)

Drag down the line numbers of an edit, patch, write, or execute file-change block in chat to select lines, as on GitHub. The TUI sends a comment on the selected lines to the session as a prompt.

## Message Actions Jump (TUI)

Clicking a message hides "Jump to" in Message Actions; the timeline still includes it.

## Session List Preview (TUI) [NOT MIGRATED]

On terminals 128 columns or wider, the session list (`<leader>l`) previews the latest messages of the highlighted session.

## Retitle After Compaction

The plugin `custom.session.retitle` updates a top-level session's title from the compaction summary after each compaction, unless it was renamed by hand.

## Skill Mentions Use `/`

Type `/skill-id` to mention a skill. The `/` menu in the TUI and app composer completes it, replacing `@skill-id`. `@` still mentions files, agents, and references.

## Directory Links Open in Sublime Merge (TUI)

Clicking a markdown link to a directory (ending in `/`) copies the absolute path and opens it in `smerge`, or shows an error toast if the path does not exist.

## Context Sidebar

The plugins `custom.context` and `custom.sidebar.context` (TUI) list the instruction files and skills loaded by the session, plus a collapsible node for each session root (click to copy its path).

## Pull Request Sidebar

The plugins `custom.pull-requests` and `custom.sidebar.pull-requests` (TUI) track pull requests linked in a session as `owner/repo#n` (with per-session add/remove support via `opencode.pull_requests` or the UI) and look up their status via `gh`. Status tabs (icon and label, single-select) group open + draft under Active and merged + closed under Done. Click an entry to open a PR preview modal showing its description, unresolved review threads, file diffs, and an on-demand CI checks view (`c`). The plugin option `hosts` adds enterprise hosts.

## Recursive Subagent Interrupt

Interrupting a subagent from any source (`ctrl+d`, Escape, job cancel, or the interrupt API) recursively stops its child subagent sessions and their background jobs; interrupting a main thread leaves its background subagents running.

## Cancel Tool

The `cancel` tool stops background work started by the agent (`ids`: shell IDs and subagent session IDs) and recursively stops a subagent's tree. Another session's work reads as missing, and a cancelled job sends no `<background-result>`.

The plugin `custom.tool.cancel-hints` reminds the model to use `cancel` in shell descriptions and background results.

## Cancel Sources

Every job cancel requires an explicit `source` (`user`, `agent`, or `session`) with no default. Shell and subagent cancellation notices share a common message format naming who cancelled them (for example "Command cancelled by the user"). A shell killed by the user (`ctrl+d`) reports "cancelled", not "failed".

## Session Roots

A session has one working directory and optional `roots`: extra directories in scope without `external_directory` approval.

- Models add and remove roots with `session_root_add` and `session_root_remove` (plugin `custom.session.roots`, API `/api/session/:sessionID/root`).
- Instruction files and skills from each root load into session context.
- Session move works with roots, and `session.fork` accepts an optional `directory`.
- In the TUI workspaces dialog, `ctrl+m` moves the session and `ctrl+y` adds a root.

## Session Move Disabled for Models

The plugin `custom.tool.session-move.disable` hides `session_move` from models while users can still move sessions.

## Tabs Tool

The plugin `custom.tool.tabs` adds the `tabs` tool to list, open, close, and move TUI session tabs under the TUI's state lock. Running TUIs on that channel reload the change automatically. The tool cannot select a tab and has no RPC.

## Show Files

The plugin `custom.tool.show` adds `show_image`, `show_video`, `show_svg`, and `show_group` (namespace `show`). `show_group` arranges media and nested subgroups into titled `row` / `column` layouts, supports `stack` (`true` / `"horizontal"` or `"vertical"`) to view a group's images together on a single fullscreen gallery slide (with synchronized zoom/pan and `s` to flip direction), and shows the group breadcrumb in the fullscreen viewer. `show_svg` accepts inline SVG or a local `.svg` path, rasterizes to PNG, and keeps the `.svg` URI so the TUI viewer re-rasterizes cropped zoom views sharply. Files render as previews without entering model context and must pass the `read` permission.

## Revert Leaves Files Alone

`/undo`, message Revert, and `/redo` rewind only the conversation and leave files untouched. Pass `files: true` to `session.revert.stage` to restore files.

## Session Children Tool

The plugin `custom.tool.session-children` adds `opencode.session.children`, listing child sessions (subagents) of the current or given session with `sessionID`, `title`, `agent`, and `running` status.

## Instruction Filenames

Automatic instruction discovery loads `AGENTS.md`, `CLAUDE.local.md`, `AGENTS.local.md`, and `PATCH.md`, plus `CLAUDE.md` when discovery allows it.