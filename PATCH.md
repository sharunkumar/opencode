# Fork Additions

## Skill Auto-Load

The plugin `custom.skills.auto-load` adds named local skills to the system prompts of main sessions. It removes those skills from `available_skills`. It reads inline `skill.content` only, so lazy MCP skills are not supported. Configure it with `{ "plugins": [{ "package": "custom.skills.auto-load", "options": { "skills": ["a", "b"] } }] }`.

## Home Memory Off By Default

The flag `home_memory` is opt-in only in this fork. The personal workspace reference and the daily maintenance session stay off in every build, including local and dev. Opt in with `OPENCODE_FLAGS=home_memory` or `experimental.home_memory: true`.

## Builtin Plugin Options

A `plugins` config entry enables a builtin plugin when its `package` is the plugin id. The entry passes `options` to the plugin. Wildcard entries (`custom.*`) pass no options.

## Disabled Workflows

Only `ci` runs on this fork. After you merge upstream, run `make disable-workflows`. It disables all other workflows.

## Removed Upstream Custom Tools

The fork removed `.opencode/tool/github-pr-search.ts` and `github-triage.ts`. These tools use the v1 style (`import { tool } from "@opencode/plugin"`). They fail to load on v2 and break every prompt run in this repo.

## Fork CI Workflow

`ci.yml` is the only workflow of the fork. It checks pull requests and pushes to `dev`. On a push to `dev`, it builds the CLI and publishes a datever GitHub Release.

## Makefile

- `make build-single` builds the single-file `opencode` binary.
- `make generate` regenerates the protocol, the client, and the docs.
- `make tests` runs the tests of the fork.
- `make git-setup` registers the merge drivers (see Migration Merge Drivers).

## Migration Merge Drivers

The merge drivers in `packages/core/script/merge-driver.ts` resolve `migration.gen.ts` and `schema.json`. They apply when upstream adds a migration next to the migration of the fork. Run `make git-setup` one time in each clone.

## Interrupt-and-Submit Keybind (`prompt_interrupt_submit`)

`ctrl+return` (`prompt_interrupt_submit`) stops the active run and submits the prompt as a new run. It needs the kitty keyboard protocol. It no longer inserts a newline.

## Click-to-Toggle MCPs in TUI Sidebar

Click an MCP in the sidebar to enable or disable it. A connection in progress has the status `pending` (upstream renamed `connecting` to `pending`). The web UI still shows "connecting". V1 servers that send `connecting` become `pending` when the config loads.

## Prompt Stash Defaults

`ctrl+s` stashes the current prompt. `ctrl+shift+s` restores the last stashed prompt.

## Terminal Title Without `OC |` Prefix

Terminal titles of sessions and plugins show the plain title or id. They have no `OC |` prefix.

## Bash Tool Syntax Highlighting (TUI)

The TUI highlights commands of the bash and shell tools with tree-sitter bash. The `$ ` marker renders separately, so the shell grammar sees only the command.

## Provider Colorization (TUI)

Each provider has a stable theme color in the model picker and in the prompt footer.

## Model Keyword Highlights (TUI)

The `cli.json` setting `model_keywords` holds case-insensitive regexes. The TUI colors the matching text in model names in the model picker and in the prompt footer.

## Free Badge for Zero-Cost Models (TUI)

The model picker shows a `Free` footer for each model with `cost.input === 0`. This applies to all providers, not only `opencode`.

## Agent Cycle Tab Strip (TUI)

Tab selects the next agent. Shift+Tab selects the previous agent. A colored list of agents shows for a short time. Click an agent in the list to select it.

## Per-Agent Thinking Visibility (TUI)

An agent can set `thinking: "show" | "hide"` in `opencode.json` (`agents.<id>.thinking`) or agent markdown frontmatter. It overrides `session.thinking` in the TUI for that agent's sessions and messages.

## Agent Colors (TUI)

An agent without a `color` gets a stable color from its id.

## Code Mode Shell Rows

Inside `execute`, a `tools.shell(...)` call renders like a direct `shell` call: its command, a spinner while it runs, and its output streamed by shell ID. Rows carry the shell's ID (`ExecuteCall.shellID`) from the shell's `context.progress` update. To keep that update, the durable runner in `tool.ts` no longer drops the progress a `start` phase is given; a plugin's durable `start` should report only what its caller shows.

## No Default Shell and Execute Timeout

A direct `shell` call and the `execute` call (`full_codemode`) have no default timeout. A call waits until the command or script finishes. A `timeout` set on the call still applies: a foreground call that passes it moves to the background, and a background shell command stops. For `shell`, `timeout: 0` also means no timeout.

A `shell` command inside `execute` matches upstream: it takes no `timeout` and runs until it exits. Only the `execute` call's own `timeout` moves the script, with its commands, to the background.

Upstream's defaults (2 minutes for a direct `shell`, 2 minutes for `execute`) are removed in `tool/plugin/shell.ts` and `codemode/job.ts`.

## Direct Shell with `full_codemode`

With `full_codemode`, `shell` is a direct tool and also stays in the `execute` catalog (`direct` in `tool/model-policy.ts`, applied in `Tool.snapshot`). A model can call it on its own or as `tools.shell(...)` in a script.

## Direct Search Tools with `full_codemode`

With `full_codemode`, `glob`, `grep`, and `webfetch` stay direct tools. Upstream hides them in `tool/model-policy.ts`.

## `/timeouts` Command

The plugins `custom.shell.timeouts` and `custom.timeouts` (TUI) toggle a `timeout: 0` for foreground shell commands per session. Since shell calls have no default timeout, the toggle has no effect. The contract is in `packages/schema/src/custom-timeouts.ts`.

## Task Tool Invalid `task_id`

The plugin `custom.tool.subagent.resume` starts a new subagent when the `sessionID` is not a child of the current session. Before, the call failed.

## Vertical Tabs Default

Session tabs are vertical by default in the TUI (`tabs.layout`) and in the desktop app (`appearance.tabLayout`).

## Custom Vertical Sidebar (T3-Style, TUI)

The expanded vertical rail (`packages/tui/src/component/custom-session-tabs.tsx`) replaces upstream's vertical tab list with a T3 Code–style sidebar while leaving upstream's `session-tabs.tsx` untouched for horizontal tabs:

- **Action bar at bottom of threads**: wide `+ New` button with a compact `⌕` search button on the right.
- **Compact 1-line rows**: Threads in the TUI's starting project render flat at the top with no header; threads from other projects group below under colored project headers. Each 1-line row shows the status indicator, single-line truncated title (with rename shimmer and unread glow), and live relative age (`now`, `7m`, `2h`, `3d`; swaps to `✕` on hover for idle tabs).
- **Lifecycle sections**: optional `PINNED` at the top (persisted via TUI storage, toggled from the right-click menu), main open threads grouped by project (active recent-first with working/shell tabs sunk to the bottom), and a bottom-docked `SETTLED` section (always open; middle-clicking or clicking `✕` settles a thread, clicking a settled thread views it without moving it back, and it automatically returns only if it starts working again; middle-click or `✕` in `SETTLED` closes it).

## Tab Background Job Markers (TUI)

In the vertical tab rail (`custom-session-tabs.tsx`), background/persistent jobs from `data.job.list` (not one-off foreground shell commands) render Octicon Nerd Font markers when nothing else (busy, attention, unread) takes the indicator: `\uf489` for a background shell and `\uf44f` for a background Code Mode job. In the expanded vertical rail, a subagent with a running background job stays visible in the subtree and carries the marker on its own row instead of the parent tab (compact vertical tabs still roll it up to the parent).

## Subagent List Order (TUI)

The vertical tab subtree lists these sessions, oldest first by `time.created`:

- unresolved children (running, pending, permission, or question)
- the child that you view
- the ancestors of these sessions

The subagent picker lists all children, oldest first by `time.created`.

## Auto Unified Diff for One-Sided Patches (TUI)

`PatchDiff` (`packages/tui/src/component/patch-diff.tsx`) automatically falls back from `split` to `unified` view when a patch only adds or only removes lines (created/deleted files), matching Sublime Merge's auto diff mode instead of rendering an empty half.

## Diff Line Comments (TUI)

Drag down the line numbers of an edit, patch, or write block in the chat to select lines, as on GitHub. The TUI sends a comment on the selected lines to the session as a prompt.

## Message Actions Jump (TUI)

When you click a message, Message Actions does not show Jump to. The timeline still shows it.

## Session List Preview (TUI) [NOT MIGRATED]

On terminals that are 128 columns or wider, the session list (`<leader>l`) previews the latest messages of the highlighted session.

## Retitle After Compaction

The plugin `custom.session.retitle` writes a new title for a top-level session from the compaction summary. It runs after each compaction. It does not run when you renamed the session by hand.

## Skill Mentions Use `/`

Type `/skill-id` to mention a skill. The `/` menu in the TUI and in the app composer completes it. This replaces `@skill-id`. `@` still mentions files, agents, and references.

## Directory Links Open in Sublime Merge (TUI)

Click a markdown link to a directory (the path ends with `/`, for example `[core](packages/core/)`). The TUI copies the absolute path and runs `smerge` on it. If the path does not exist, the TUI shows an error toast.

## Context Sidebar

The plugins `custom.context` and `custom.sidebar.context` (TUI) fill the sidebar. It lists the instruction files and skills that the session loaded. It also lists one collapsible node for each session root. Click a root to copy its path.

## Pull Request Sidebar

The plugins `custom.pull-requests` and `custom.sidebar.pull-requests` (TUI) fill the sidebar. It lists the pull requests that the chat links, as `owner/repo#n`, with a GitHub-colored status icon on the left (`open`, `draft`, `merged`, `closed`, fetched via `gh` with caching). Click an entry to open it. The plugin option `hosts` adds enterprise hosts.

## Cancel Tool

The `cancel` tool stops background work that the agent started. It takes `ids`: shell IDs and subagent session IDs from the `<background-result>` tags or the calls that started them. It also stops a subagent's whole tree, as `agent.start()`'s `close()` does. Another session's work reads as missing, and a cancelled job sends no `<background-result>`; the call's own result is the last word. Upstream now ships this tool gated on `full_codemode`.

The plugin `custom.tool.cancel-hints` tells the model to use `cancel`. It adds this to the shell tool description and to the background results.

## Cancel Sources

Every job cancel names its source: `user`, `agent` (the `cancel` tool), or `session` (the owning session stopped). It is a required argument on `Job.cancel` and `Job.cancelSession`; there is no default, so upstream call sites need one added when they arrive. Shell and subagent notices share `Job.cancelledMessage` and say who cancelled them, for example "Command cancelled by the user" and "Subagent cancelled by the user". A shell that the user kills (`ctrl+d` in the shell tab) reports "cancelled", not "failed".

## Session Roots

A session has one working directory. It can also have `roots`: extra directories that are in scope like the working directory. Access to a root needs no `external_directory` approval.

- Models add and remove roots with `session_root_add` and `session_root_remove` (plugin `custom.session.roots`). The API path is `/api/session/:sessionID/root`.
- The instruction files and skills of a root load into the context of the session.
- Session move is the move of upstream. It works with roots. `session.fork` also accepts an optional `directory`.
- In the TUI workspaces dialog, `ctrl+m` moves the session. `ctrl+y` adds a root.

## Session Move Disabled for Models

The plugin `custom.tool.session-move.disable` hides the `session_move` tool from models. Users can still move sessions.

## Tabs Tool

The plugin `custom.tool.tabs` adds the `tabs` tool. It lists, opens, closes, and moves the session tabs of the TUI. It edits `<state>/<channel>/tui/tabs.json` under the lock of the TUI. It finds the channel and the scope (global or one directory) from the tab list that has the current session open. Running TUIs on that channel reload the change. The tool cannot select a tab. It has no RPC.

## Show Files

The plugin `custom.tool.show` adds `show_image`, `show_video`, `show_svg`, and `show_group` (namespace `show`: `tools.show.image(...)`, `tools.show.video(...)`, `tools.show.svg(...)`, `tools.show.group(...)`). `show_group` arranges images, videos, SVGs, and nested subgroups into titled `row` / `column` layouts (`metadata.showGroup`). `show_svg` accepts inline `svg` markup or a local `.svg` `path`, rasterizes it to PNG with `@resvg/resvg-js`, and keeps the `.svg` URI on `showMedia.svg` so the TUI viewer re-rasterizes the cropped `viewBox` at full sharpness when zoomed. They show a file to the user as a preview that opens in the media viewer, and the model gets one line of text: the file is not read, so its bytes never enter context. The client reads `metadata.showMedia` (`uri`, `mime`, `name`, `kind`). Inside `execute`, a preview is drawn under the script's call rows like a `read` image. Files must be on the session's server or machine and pass the `read` permission.

## Revert Leaves Files Alone

`/undo`, a message's Revert, and `/redo` move the conversation only; the files a revert covers are left as they are. Pass `files: true` to `session.revert.stage` to restore them.

## Session Children Tool

The plugin `custom.tool.session-children` adds `opencode.session.children` (`tools.opencode.session.children(...)`). It lists child sessions (subagents) of the current or given session with their `sessionID`, `title`, `agent`, and `running` status (including children created via API outside the transcript).

## Quiet Subagent While Background Work Runs

A subagent does not report back to its parent when it goes idle if it still has running background work (such as a background shell or nested subagent). Its subagent job stays running until the background work finishes and the child completes its final turn. Failures and user interruptions still report immediately.

## Instruction Filenames

`InstructionDiscovery.filenames(discovery)` lists the instruction files that load automatically: `AGENTS.md`, `CLAUDE.local.md`, `AGENTS.local.md`, and `PATCH.md`, plus `CLAUDE.md` when discovery allows it. Upstream's function keeps its name and signature; the fork list lives inside it, so upstream call sites work unchanged.
