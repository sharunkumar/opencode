import { expect } from "bun:test"
import { Agent } from "@opencode/core/agent"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Plugin } from "@opencode/core/plugin"
import { InstructionDiscovery } from "@opencode/core/instruction-discovery"
import { Instructions } from "@opencode/core/instructions/index"
import { CustomAutoLoadSkillsPlugin } from "@opencode/core/plugin/custom/auto-load-skills"
import { CustomContextPlugin } from "@opencode/core/plugin/custom/context"
import { CustomPullRequestsPlugin } from "@opencode/core/plugin/custom/pull-requests"
import { CustomTaskResumePlugin } from "@opencode/core/plugin/custom/task-resume"
import { CustomTimeoutsPlugin } from "@opencode/core/plugin/custom/timeouts"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginHost } from "@opencode/core/plugin/host"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { Skill } from "@opencode/schema/skill"
import { Tool } from "@opencode/schema/tool"
import { SessionMessage } from "@opencode/schema/session-message"
import { DateTime, Effect } from "effect"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const before = (tool: string, sessionID: Session.ID, input: unknown) => ({
  tool,
  codemode: false,
  sessionID,
  agent: Agent.ID.make("build"),
  messageID: SessionMessage.ID.make("msg_custom"),
  id: Tool.CallID.make("call_custom"),
  input,
})

it.effect("drops a subagent sessionID that is not a child session", () =>
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.Service
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    yield* CustomTaskResumePlugin.Plugin.effect(host)
    const sessionID = Session.ID.make("ses_custom_parent")
    const invalid = before("subagent", sessionID, { agent: "explore", sessionID: "not-a-session" })
    yield* hooks.trigger("tool", "execute.before", invalid)
    expect(invalid.input).toEqual({ agent: "explore" })
    const missing = before("subagent", sessionID, { agent: "explore", sessionID: "ses_custom_missing" })
    yield* hooks.trigger("tool", "execute.before", missing)
    expect(missing.input).toEqual({ agent: "explore" })
    const other = before("shell", sessionID, { sessionID: "not-a-session" })
    yield* hooks.trigger("tool", "execute.before", other)
    expect(other.input).toEqual({ sessionID: "not-a-session" })
  }),
)

it.effect("disables the default shell timeout until a session opts in", () =>
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.Service
    const host = yield* PluginHost.make(yield* Plugin.Service, "test")
    yield* CustomTimeoutsPlugin.Plugin.effect(host)
    const sessionID = Session.ID.make("ses_custom_timeouts")
    const off = before("shell", sessionID, { command: "sleep 1" })
    yield* hooks.trigger("tool", "execute.before", off)
    expect(off.input).toEqual({ command: "sleep 1", timeout: 0 })
    const explicit = before("shell", sessionID, { command: "sleep 1", timeout: 5000 })
    yield* hooks.trigger("tool", "execute.before", explicit)
    expect(explicit.input).toEqual({ command: "sleep 1", timeout: 5000 })
    const background = before("shell", sessionID, { command: "sleep 1", background: true })
    yield* hooks.trigger("tool", "execute.before", background)
    expect(background.input).toEqual({ command: "sleep 1", background: true })
  }),
)

it.effect("collects context files without duplicates and flags unavailable discovery", () =>
  Effect.sync(() => {
    const project = AbsolutePath.make("/repo")
    const history = [
      SessionMessage.Synthetic.make({
        id: SessionMessage.ID.make("msg_nested"),
        type: "synthetic",
        text: "nested",
        metadata: { instruction: { paths: [`${project}/AGENTS.md`, `${project}/packages/web/AGENTS.md`] } },
        time: { created: DateTime.makeUnsafe(0) },
      }),
    ]
    const ambient = [
      new InstructionDiscovery.File({ path: AbsolutePath.make(`${project}/AGENTS.md`), content: "root" }),
    ]
    const home = "/home/user"
    const config = `${home}/.config/opencode`
    expect(CustomContextPlugin.contextFiles(project, home, config, config, ambient, history)).toEqual({
      unavailable: false,
      files: ["AGENTS.md", "packages/web/AGENTS.md"],
    })
    expect(CustomContextPlugin.contextFiles(project, home, config, config, Instructions.unavailable, history)).toEqual({
      unavailable: true,
      files: ["AGENTS.md", "packages/web/AGENTS.md"],
    })
    expect(CustomContextPlugin.contextFiles(project, home, config, config, [], [])).toEqual({
      unavailable: false,
      files: [],
    })
    const linked = `${home}/dotfiles/.config/opencode`
    const global = [
      new InstructionDiscovery.File({
        path: AbsolutePath.make(`${linked}/AGENTS.md`),
        content: "global",
      }),
    ]
    expect(CustomContextPlugin.contextFiles(project, home, config, linked, global, [])).toEqual({
      unavailable: false,
      files: ["~/.config/opencode/AGENTS.md"],
    })
  }),
)

it.effect("groups a root's instructions and skills under its own directory", () =>
  Effect.sync(() => {
    const home = "/home/user"
    const config = `${home}/.config/opencode`
    expect(
      CustomContextPlugin.contextRoot(
        "/repo",
        `${home}/src/cmux`,
        home,
        config,
        config,
        [
          `${home}/src/cmux/AGENTS.md`,
          `${home}/src/cmux/web/AGENTS.md`,
          `${home}/src/AGENTS.md`,
          `${home}/src/cmux/AGENTS.md`,
        ],
        ["review", "deploy"],
      ),
    ).toEqual({
      path: `${home}/src/cmux`,
      directory: "~/src/cmux",
      temp: false,
      files: ["AGENTS.md", "web/AGENTS.md", "~/src/AGENTS.md"],
      skills: ["review", "deploy"],
    })
    expect(CustomContextPlugin.contextRoot("/repo", "/opt/shared", home, config, config, [], [])).toEqual({
      path: "/opt/shared",
      directory: "/opt/shared",
      temp: false,
      files: [],
      skills: [],
    })
    expect(CustomContextPlugin.contextRoot("/repo", "/repo/packages/web", home, config, config, [], [])).toEqual({
      path: "/repo/packages/web",
      directory: "packages/web",
      temp: false,
      files: [],
      skills: [],
    })
  }),
)

it.effect("marks roots inside a known temp directory instead of spelling out the temp path", () =>
  Effect.sync(() => {
    const home = "/home/user"
    const config = `${home}/.config/opencode`
    const temps = ["/var/folders/ab/T", "/private/var/folders/ab/T"]
    const root = (directory: string, project = "/repo") =>
      CustomContextPlugin.contextRoot(project, directory, home, config, config, [], [], temps)
    expect(root("/private/var/folders/ab/T/opencode/work")).toMatchObject({
      path: "/private/var/folders/ab/T/opencode/work",
      directory: "opencode/work",
      temp: true,
    })
    expect(root("/var/folders/ab/T/opencode")).toMatchObject({ directory: "opencode", temp: true })
    expect(root("/var/folders/ab/T")).toMatchObject({ directory: "", temp: true })
    expect(root("/var/folders/ab/T-other")).toMatchObject({ directory: "/var/folders/ab/T-other", temp: false })
    expect(root("/repo/tmp")).toMatchObject({ directory: "tmp", temp: false })
    expect(root("/var/folders/ab/T/work", "/var/folders/ab/T")).toMatchObject({ directory: "work", temp: false })
  }),
)

it.effect("collects loaded skills from mentions, skill messages, and completed skill tool calls", () =>
  Effect.sync(() => {
    const time = { created: DateTime.makeUnsafe(0) }
    const tool = (id: string, status: "completed" | "error", name?: string) =>
      SessionMessage.AssistantTool.make({
        type: "tool",
        id,
        name: "skill",
        state:
          status === "completed"
            ? SessionMessage.ToolStateCompleted.make({
                status,
                input: {},
                content: [{ type: "text", text: "ok" }],
                metadata: name === undefined ? undefined : { name },
              })
            : SessionMessage.ToolStateError.make({
                status,
                input: {},
                error: { type: "tool", message: "failed" },
              }),
        time,
      })
    const history = [
      SessionMessage.User.make({
        id: SessionMessage.ID.make("msg_user"),
        type: "user",
        text: "use it",
        skills: [{ id: Skill.ID.make("alpha"), name: Skill.Name.make("alpha") }],
        time,
      }),
      SessionMessage.Skill.make({
        id: SessionMessage.ID.make("msg_skill"),
        type: "skill",
        skill: Skill.ID.make("beta"),
        name: Skill.Name.make("beta"),
        text: "beta body",
        time,
      }),
      SessionMessage.Assistant.make({
        id: SessionMessage.ID.make("msg_assistant"),
        type: "assistant",
        agent: Agent.ID.make("build"),
        model: { id: Model.ID.make("sonnet"), providerID: Provider.ID.make("anthropic") },
        content: [tool("call_1", "completed", "gamma"), tool("call_2", "error"), tool("call_3", "completed", "alpha")],
        time,
      }),
    ]
    const compacted = SessionMessage.CompactionCompleted.make({
      id: SessionMessage.ID.make("msg_compaction"),
      type: "compaction",
      status: "completed",
      reason: "auto",
      summary: "[Skill activated: ignored]",
      metadata: { recent: "[Skill activated: delta]\ndelta body\n\n[User]: hi\n[Skill activated: alpha]\nalpha body" },
      time,
    })
    expect(CustomContextPlugin.contextSkills(history)).toEqual(["alpha", "beta", "gamma"])
    expect(CustomContextPlugin.contextSkills([compacted, ...history])).toEqual(["delta", "alpha", "beta", "gamma"])
    expect(CustomContextPlugin.contextSkills([])).toEqual([])
  }),
)

it.effect("normalizes pull request hosts and always includes github.com", () =>
  Effect.sync(() => {
    expect(CustomPullRequestsPlugin.hostList(undefined)).toEqual(["github.com"])
    expect(
      CustomPullRequestsPlugin.hostList({ hosts: ["https://GHE.example.com/", " ghe.example.com ", "github.com", ""] }),
    ).toEqual(["github.com", "ghe.example.com"])
    expect(CustomPullRequestsPlugin.hostList({ hosts: "nope" })).toEqual(["github.com"])
  }),
)

it.effect("collects pull request links from the transcript without duplicates", () =>
  Effect.sync(() => {
    const user = (text: string, id: string) =>
      SessionMessage.User.make({
        id: SessionMessage.ID.make(id),
        type: "user",
        text,
        files: [],
        agents: [],
        time: { created: DateTime.makeUnsafe(0) },
      })
    const history = [
      user("see https://github.com/acme/app/pull/12 and https://GHE.example.com/team/svc/pull/7/files", "msg_a"),
      user("again https://github.com/acme/app/pull/12, plus https://other.example.com/x/y/pull/1", "msg_b"),
      user("an issue https://github.com/acme/app/issues/3", "msg_c"),
      user("ci https://ghe.example.com/team/svc/actions/runs/1/job/2?pr=10266 and ?pr=7 dup", "msg_ci"),
      SessionMessage.Synthetic.make({
        id: SessionMessage.ID.make("msg_hidden"),
        type: "synthetic",
        text: "https://github.com/acme/hidden/pull/9",
        time: { created: DateTime.makeUnsafe(0) },
      }),
      SessionMessage.Assistant.make({
        id: SessionMessage.ID.make("msg_reply"),
        type: "assistant",
        agent: Agent.ID.make("build"),
        model: { id: Model.ID.make("model"), providerID: Provider.ID.make("provider") },
        content: [
          SessionMessage.AssistantReasoning.make({
            type: "reasoning",
            text: "https://github.com/acme/thought/pull/4",
          }),
          SessionMessage.AssistantText.make({
            type: "text",
            text: "opened https://github.com/acme/reply/pull/5",
          }),
          SessionMessage.AssistantTool.make({
            type: "tool",
            id: "call",
            name: "read",
            state: { status: "streaming", input: "https://github.com/acme/tool/pull/6" },
            time: { created: DateTime.makeUnsafe(0) },
          }),
        ],
        time: { created: DateTime.makeUnsafe(0) },
      }),
    ]
    expect(CustomPullRequestsPlugin.pullRequests(["github.com", "ghe.example.com"], history)).toEqual([
      { url: "https://github.com/acme/app/pull/12", label: "acme/app#12" },
      { url: "https://ghe.example.com/team/svc/pull/7", label: "team/svc#7" },
      { url: "https://ghe.example.com/team/svc/pull/10266", label: "team/svc#10266" },
      { url: "https://github.com/acme/reply/pull/5", label: "acme/reply#5" },
    ])
    expect(CustomPullRequestsPlugin.pullRequests(["github.com"], history).map((pr) => pr.label)).toEqual([
      "acme/app#12",
      "acme/reply#5",
    ])
    expect(CustomPullRequestsPlugin.parseStatus('{"state":"open","draft":false,"merged":false}')).toBe("open")
    expect(CustomPullRequestsPlugin.parseStatus('{"state":"open","draft":true,"merged":false}')).toBe("draft")
    expect(CustomPullRequestsPlugin.parseStatus('{"state":"closed","draft":false,"merged":true}')).toBe("merged")
    expect(CustomPullRequestsPlugin.parseStatus('{"state":"closed","draft":false,"merged":false}')).toBe("closed")
    expect(CustomPullRequestsPlugin.parseStatus("not json")).toBeUndefined()
    const built = CustomPullRequestsPlugin.summaryQuery([
      "https://github.com/acme/app/pull/12",
      "https://github.com/acme/app/pull/99",
    ])
    expect(built?.entries.map((e) => e.alias)).toEqual(["p0", "p1"])
    const summaries = CustomPullRequestsPlugin.parseSummaries(
      built!.entries,
      JSON.stringify({
        data: {
          p0: {
            pullRequest: {
              number: 12,
              title: "Fix sidebar preview",
              state: "OPEN",
              isDraft: false,
              merged: false,
              updatedAt: "2026-12-16T00:00:00Z",
            },
          },
          p1: { pullRequest: null },
        },
        errors: [{ message: "Could not resolve to a PullRequest with the number of 99." }],
      }),
    )
    expect(summaries?.get("https://github.com/acme/app/pull/12")).toEqual({
      url: "https://github.com/acme/app/pull/12",
      label: "acme/app#12",
      status: "open",
      title: "Fix sidebar preview",
      updatedAt: "2026-12-16T00:00:00Z",
    })
    expect(summaries?.get("https://github.com/acme/app/pull/99")).toBeUndefined()

    const meta = CustomPullRequestsPlugin.parseDetailMeta(
      JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              number: 12,
              title: "Fix sidebar preview",
              state: "OPEN",
              isDraft: false,
              merged: false,
              body: "<!-- hidden -->\n## Summary\nPreview PRs natively",
              author: { login: "sharun" },
              headRefName: "pr-preview",
              baseRefName: "dev",
              additions: 42,
              deletions: 7,
              changedFiles: 3,
              updatedAt: "2026-12-16T00:00:00Z",
              comments: { totalCount: 1 },
              reviewThreads: {
                nodes: [
                  { id: "thread_open", isResolved: false, comments: { totalCount: 2 } },
                  { id: "thread_done", isResolved: true, comments: { totalCount: 1 } },
                ],
              },
            },
          },
        },
      }),
    )
    expect(meta).toEqual({
      number: 12,
      title: "Fix sidebar preview",
      status: "open",
      author: "sharun",
      headRef: "pr-preview",
      baseRef: "dev",
      body: "## Summary\nPreview PRs natively",
      additions: 42,
      deletions: 7,
      changedFiles: 3,
      comments: 4,
      updatedAt: "2026-12-16T00:00:00Z",
      unresolved: 1,
      unresolvedIDs: ["thread_open"],
    })
    expect(CustomPullRequestsPlugin.parseDetailMeta("not json")).toBeUndefined()

    const threads = CustomPullRequestsPlugin.parseDetailThreads(
      JSON.stringify({
        data: {
          nodes: [
            {
              id: "thread_open",
              path: "src/app.tsx",
              line: 42,
              originalLine: 40,
              isOutdated: false,
              first: {
                nodes: [{ diffHunk: "@@ -37,6 +37,6 @@\n line37\n line38\n line39\n-old40\n+new40\n line41" }],
              },
              comments: {
                totalCount: 12,
                nodes: [
                  {
                    author: { login: "robodev", __typename: "Bot" },
                    body: "<!-- swt_pr_reviewer -->\n[![Design System SUGGESTION](https://img.shields.io/badge/a-b)]\nAvoid recreating handler",
                    url: "https://github.com/acme/app/pull/12#discussion_r1",
                    createdAt: "2026-12-16T01:00:00Z",
                  },
                ],
              },
            },
          ],
        },
      }),
    )
    expect(threads).toEqual([
      {
        id: "thread_open",
        path: "src/app.tsx",
        line: 42,
        originalLine: 40,
        outdated: false,
        patch: "--- a/src/app.tsx\n+++ b/src/app.tsx\n@@ -39,3 +39,3 @@\n line39\n-old40\n+new40\n line41\n",
        diffHunk: "@@ -37,6 +37,6 @@\n line37\n line38\n line39\n-old40\n+new40\n line41",
        excerpt: "[`Design System SUGGESTION`]",
        comments: [
          {
            author: "robodev",
            bot: true,
            body: "[`Design System SUGGESTION`]\nAvoid recreating handler",
            url: "https://github.com/acme/app/pull/12#discussion_r1",
            createdAt: "2026-12-16T01:00:00Z",
          },
        ],
        more: 11,
      },
    ])

    const parsedFiles = CustomPullRequestsPlugin.parsePullRequestFiles(
      "https://github.com/acme/app/pull/12",
      JSON.stringify([
        [
          {
            filename: "src/app.tsx",
            status: "modified",
            additions: 3,
            deletions: 1,
            changes: 4,
            patch: "@@ -1,2 +1,4 @@\n-old\n+new",
          },
        ],
      ]),
      { baseSha: "aaa", headSha: "bbb" },
    )
    expect(parsedFiles).toEqual({
      url: "https://github.com/acme/app/pull/12",
      baseSha: "aaa",
      headSha: "bbb",
      files: [
        {
          path: "src/app.tsx",
          status: "modified",
          additions: 3,
          deletions: 1,
          changes: 4,
          patch: "@@ -1,2 +1,4 @@\n-old\n+new",
        },
      ],
    })
  }),
)

it.effect("cleans GitHub Markdown HTML in linear time without touching code blocks", () =>
  Effect.sync(() => {
    const sample = [
      "<!-- swt_pr_reviewer -->",
      "<details><summary>Prompt for AI Agents</summary>",
      "huge nested <details><summary>inner</summary>secret</details> body",
      "</details>",
      '<sub>Focus: thermo</sub> <a href="https://example.com/apply" target="_blank">Apply fix</a>',
      "```html",
      "<!-- keep inside fence -->",
      "<details><summary>keep</summary></details>",
      "```",
      'Inline `<span>keep</span>` and <img alt="Badge" src="x.svg">',
    ].join("\n")
    const cleaned = CustomPullRequestsPlugin.cleanMarkdown(sample)
    expect(cleaned).not.toContain("swt_pr_reviewer")
    expect(cleaned).not.toContain("secret")
    expect(cleaned).toContain("▸ Prompt for AI Agents")
    expect(cleaned).toContain("*Focus: thermo* [Apply fix](https://example.com/apply)")
    expect(cleaned).toContain("<!-- keep inside fence -->")
    expect(cleaned).toContain("`<span>keep</span>`")
    expect(cleaned).toContain("`Badge`")

    const hostile = "<a href='x'".repeat(100_000)
    const start = performance.now()
    CustomPullRequestsPlugin.cleanMarkdown(hostile)
    expect(performance.now() - start).toBeLessThan(200)
  }),
)

it.effect("batches per-host PR summaries, deduplicates concurrent list calls, and scans incrementally", () =>
  Effect.gen(function* () {
    const calls: Array<{ host: string; kind: string; query: string }> = []
    let messages: SessionMessage.Info[] = [
      SessionMessage.User.make({
        id: SessionMessage.ID.make("msg_001"),
        type: "user",
        text: "check https://github.com/acme/app/pull/12 and https://github.com/acme/app/pull/13",
        files: [],
        agents: [],
        time: { created: DateTime.makeUnsafe(0) },
      }),
    ]
    const reader: CustomPullRequestsPlugin.SessionReader = {
      messages: (input) =>
        Effect.sync(() => {
          const ordered = input.order === "desc" ? [...messages].reverse() : messages
          if (!input.cursor) return ordered.slice(0, input.limit ?? 200)
          const idx = ordered.findIndex((m) => m.id === input.cursor!.id)
          if (idx === -1) return []
          return ordered.slice(idx + 1, idx + 1 + (input.limit ?? 200))
        }),
    }
    const store = CustomPullRequestsPlugin.createPullRequestStore((host, query, kind) =>
      Effect.gen(function* () {
        calls.push({ host, kind, query })
        yield* Effect.yieldNow
        if (kind === "summaries") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              data: {
                p0: {
                  pullRequest: {
                    number: 12,
                    title: "PR 12",
                    state: "OPEN",
                    isDraft: false,
                    merged: false,
                    updatedAt: "2026-12-16T00:00:00Z",
                  },
                },
                p1: {
                  pullRequest: {
                    number: 13,
                    title: "PR 13",
                    state: "MERGED",
                    isDraft: false,
                    merged: true,
                    updatedAt: "2026-12-16T00:00:00Z",
                  },
                },
              },
            }),
          }
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  number: 12,
                  title: "PR 12",
                  state: "OPEN",
                  isDraft: false,
                  merged: false,
                  body: "hello",
                  author: { login: "sharun" },
                  headRefName: "feat",
                  baseRefName: "dev",
                  additions: 1,
                  deletions: 0,
                  changedFiles: 1,
                  updatedAt: "2026-12-16T00:00:00Z",
                  comments: { totalCount: 0 },
                  reviewThreads: { nodes: [] },
                },
              },
            },
          }),
        }
      }),
    )

    const sessionID = Session.ID.make("ses_pr_batch")
    const results = yield* Effect.forEach(
      Array.from({ length: 10 }, () => sessionID),
      (id) => store.list(reader, ["github.com"], id, true),
      { concurrency: "unbounded" },
    )
    expect(calls.filter((c) => c.kind === "summaries")).toHaveLength(1)
    expect(results[0]!.pullRequests.map((p) => p.status)).toEqual(["open", "merged"])

    // Revert: message msg_001 replaced with msg_002 referencing only PR 13
    messages = [
      SessionMessage.User.make({
        id: SessionMessage.ID.make("msg_002"),
        type: "user",
        text: "only https://github.com/acme/app/pull/13",
        files: [],
        agents: [],
        time: { created: DateTime.makeUnsafe(10) },
      }),
    ]
    const afterRevert = yield* store.list(reader, ["github.com"], sessionID, false)
    expect(afterRevert.pullRequests.map((p) => p.label)).toEqual(["acme/app#13"])

    const overrides = CustomPullRequestsPlugin.createMemoryOverrideStore()
    const added = yield* store.add(
      reader,
      ["github.com"],
      overrides,
      sessionID,
      "https://github.com/acme/app/pull/12/files",
    )
    expect(added?.pullRequests.map((p) => p.label)).toEqual(["acme/app#13", "acme/app#12"])

    const removed = yield* store.remove(
      reader,
      ["github.com"],
      overrides,
      sessionID,
      "https://github.com/acme/app/pull/13",
    )
    expect(removed.removed).toBe(true)
    expect(removed.pullRequests.map((p) => p.label)).toEqual(["acme/app#12"])

    // Overrides are scoped per session
    const otherSession = Session.ID.make("ses_pr_other")
    const otherList = yield* store.list(reader, ["github.com"], otherSession, false, overrides)
    expect(otherList.pullRequests.map((p) => p.label)).toEqual(["acme/app#13"])

    // CI checks are never fetched during list/get preloading
    expect(calls.filter((c) => c.kind === "checks")).toHaveLength(0)
  }),
)

it.effect("parses and sorts PR CI checks and fetches them lazily with singleflight caching", () =>
  Effect.gen(function* () {
    const url = "https://github.com/acme/app/pull/42"
    const payload = JSON.stringify({
      data: {
        repository: {
          pullRequest: {
            headRefOid: "abc1234567890",
            commits: {
              nodes: [
                {
                  commit: {
                    oid: "abc1234567890",
                    statusCheckRollup: {
                      state: "FAILURE",
                      contexts: {
                        totalCount: 6,
                        nodes: [
                          {
                            __typename: "CheckRun",
                            id: "cr_pass",
                            name: "lint",
                            status: "COMPLETED",
                            conclusion: "SUCCESS",
                            isRequired: true,
                            detailsUrl: "https://github.com/acme/app/runs/1",
                            startedAt: "2026-12-18T10:00:00Z",
                            completedAt: "2026-12-18T10:00:24Z",
                            checkSuite: { workflowRun: { workflow: { name: "ci" } } },
                          },
                          {
                            __typename: "CheckRun",
                            id: "cr_skip",
                            name: "deploy-preview",
                            status: "COMPLETED",
                            conclusion: "SKIPPED",
                            isRequired: false,
                          },
                          {
                            __typename: "CheckRun",
                            id: "cr_fail_opt",
                            name: "e2e",
                            status: "COMPLETED",
                            conclusion: "TIMED_OUT",
                            isRequired: false,
                            detailsUrl: "https://github.com/acme/app/runs/2",
                          },
                          {
                            __typename: "CheckRun",
                            id: "cr_fail_req",
                            name: "unit",
                            status: "COMPLETED",
                            conclusion: "FAILURE",
                            isRequired: true,
                            detailsUrl: "https://github.com/acme/app/runs/3",
                          },
                          {
                            __typename: "StatusContext",
                            id: "sc_pend",
                            context: "jenkins/build",
                            state: "PENDING",
                            isRequired: true,
                            description: "Building #4812",
                            targetUrl: "https://ci.example.com/4812",
                            createdAt: "2026-12-18T10:01:00Z",
                          },
                          {
                            __typename: "CheckRun",
                            id: "cr_cancel",
                            name: "bench",
                            status: "COMPLETED",
                            conclusion: "CANCELLED",
                            isRequired: false,
                          },
                        ],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      },
    })

    const parsed = CustomPullRequestsPlugin.parseDetailChecks(url, payload)
    expect(parsed).toMatchObject({
      url,
      headSha: "abc1234567890",
      state: "failed",
      total: 6,
      failed: 2,
      pending: 1,
      cancelled: 1,
      passed: 1,
      skipped: 1,
    })
    expect(parsed?.checks.map((c) => [c.name, c.state, Boolean(c.required)])).toEqual([
      ["unit", "failed", true],
      ["e2e", "failed", false],
      ["jenkins/build", "pending", true],
      ["bench", "cancelled", false],
      ["lint", "passed", true],
      ["deploy-preview", "skipped", false],
    ])
    expect(parsed?.checks[2]?.description).toBe("Building #4812")
    expect(parsed?.checks[4]?.workflow).toBe("ci")

    const empty = CustomPullRequestsPlugin.parseDetailChecks(
      url,
      JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              headRefOid: "def5678",
              commits: { nodes: [{ commit: { oid: "def5678", statusCheckRollup: null } }] },
            },
          },
        },
      }),
    )
    expect(empty).toEqual({
      url,
      headSha: "def5678",
      state: "neutral",
      total: 0,
      passed: 0,
      failed: 0,
      pending: 0,
      skipped: 0,
      cancelled: 0,
      checks: [],
    })
    expect(CustomPullRequestsPlugin.parseDetailChecks(url, "not json")).toBeUndefined()

    let ghCalls = 0
    let failNext = false
    const store = CustomPullRequestsPlugin.createPullRequestStore((_host, _query, kind) =>
      Effect.gen(function* () {
        if (kind !== "checks") return undefined
        ghCalls++
        yield* Effect.yieldNow
        if (failNext) return { exitCode: 1, stdout: "" }
        return { exitCode: 0, stdout: payload }
      }),
    )

    // Concurrent checks() calls deduplicate via singleflight
    const [first, second] = yield* Effect.all([store.checks(url, true), store.checks(url, true)], {
      concurrency: "unbounded",
    })
    expect(ghCalls).toBe(1)
    expect(first.checks?.failed).toBe(2)
    expect(second.checks?.failed).toBe(2)

    // Non-fresh call hits cache without another gh invocation
    const cached = yield* store.checks(url, false)
    expect(ghCalls).toBe(1)
    expect(cached.stale).toBe(false)
    expect(cached.checks?.total).toBe(6)

    // Transient failure on fresh refresh preserves cached value
    failNext = true
    const afterFailure = yield* store.checks(url, true)
    expect(ghCalls).toBe(2)
    expect(afterFailure.checks?.total).toBe(6)
  }),
)

it.effect("reads the auto-load skill list from plugin options", () =>
  Effect.sync(() => {
    expect(CustomAutoLoadSkillsPlugin.names({ skills: [" Foo ", "bar", ""] })).toEqual(["foo", "bar"])
    expect(CustomAutoLoadSkillsPlugin.names({ skills: [] })).toEqual([])
    expect(CustomAutoLoadSkillsPlugin.names({})).toEqual([])
    expect(CustomAutoLoadSkillsPlugin.names({ skills: "nope" })).toEqual([])
  }),
)
