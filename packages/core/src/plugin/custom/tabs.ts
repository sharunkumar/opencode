export * as CustomTabsPlugin from "./tabs.js"

import { readdir, rename, rm } from "fs/promises"
import path from "path"
import { Flock } from "@opencode/util/flock"
import { Global } from "@opencode/util/global"
import { define } from "@opencode/plugin/effect/plugin"
import { Session } from "@opencode/schema/session"
import { Effect, Option, Schema } from "effect"
import { toolFailure } from "../../tool/runtime.js"

export const Input = Schema.Struct({
  action: Schema.Literals(["list", "open", "close", "move"]).annotate({
    description:
      "list: open tabs. open: add tabs at the end. close: remove tabs. move: put one tab at a zero-based index.",
  }),
  sessionIDs: Schema.optionalKey(Schema.Array(Session.ID)).annotate({ description: "Sessions to open or close." }),
  sessionID: Schema.optionalKey(Session.ID).annotate({ description: "Session to move." }),
  index: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: "Target position for move.",
  }),
})

const Tab = Schema.Struct({ sessionID: Schema.String, title: Schema.optionalKey(Schema.String) })
const Scope = Schema.Struct({ tabs: Schema.Array(Tab), unread: Schema.optionalKey(Schema.Unknown) })
const File = Schema.Struct({ global: Scope, cwd: Schema.Record(Schema.String, Scope) })
const decodeFile = Schema.decodeUnknownSync(Schema.fromJsonString(File))

type Tab = typeof Tab.Type
type Scope = typeof Scope.Type
type File = typeof File.Type
type Where = { readonly channel: string; readonly cwd: string | undefined }

const Output = Schema.Struct({ tabs: Schema.Array(Tab) })

export const Plugin = define({
  id: "custom.tool.tabs",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.tool.transform((editor) => {
      editor.add({
        name: "tabs",
        description:
          "List, open, close and move the open session tabs of the TUI that has the current session open. Running TUIs reload the change. It does not select a tab.",
        input: Input,
        output: Output,
        options: { namespace: "opencode", codemode: true },
        execute: (input, context) =>
          Effect.gen(function* () {
            const titles = new Map<string, string>()
            if (input.action === "open")
              yield* Effect.forEach(input.sessionIDs ?? [], (sessionID) =>
                ctx.session.get({ sessionID }).pipe(
                  Effect.option,
                  Effect.map((session) => {
                    const title = Option.getOrUndefined(session)?.title
                    if (title) titles.set(sessionID, title)
                  }),
                ),
              )
            return yield* Effect.tryPromise(() => run(Global.Path.state, input, context.sessionID, titles))
          }).pipe(
            Effect.map((output) => ({ output, content: JSON.stringify(output.tabs) })),
            Effect.mapError(toolFailure("tabs failed")),
          ),
      })
    })
  }),
})

export async function run(
  root: string,
  input: Schema.Schema.Type<typeof Input>,
  sessionID: string,
  titles: ReadonlyMap<string, string> = new Map(),
) {
  const where = await locate(root, sessionID)
  const file = path.join(root, where.channel, "tui", "tabs.json")
  if (input.action === "list") return { tabs: scope(await read(file), where).tabs }

  const change = mutation(input, titles)
  return Flock.withLock(
    file,
    async () => {
      const state = await read(file)
      const current = scope(state, where)
      const next = { ...current, tabs: change(current.tabs) }
      const updated: File =
        where.cwd === undefined ? { ...state, global: next } : { ...state, cwd: { ...state.cwd, [where.cwd]: next } }
      const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
      await Bun.write(temporary, JSON.stringify(updated))
      await rename(temporary, file).catch(async (error) => {
        await rm(temporary, { force: true })
        throw error
      })
      return { tabs: next.tabs }
    },
    { dir: path.join(root, where.channel, "locks") },
  )
}

function mutation(input: Schema.Schema.Type<typeof Input>, titles: ReadonlyMap<string, string>) {
  if (input.action === "open") {
    const ids = required(input.sessionIDs, "sessionIDs")
    return (tabs: ReadonlyArray<Tab>) => [
      ...tabs,
      ...ids
        .filter((id, position) => !tabs.some((tab) => tab.sessionID === id) && ids.indexOf(id) === position)
        .map((id): Tab => (titles.has(id) ? { sessionID: id, title: titles.get(id) } : { sessionID: id })),
    ]
  }
  if (input.action === "close") {
    const ids = required(input.sessionIDs, "sessionIDs")
    return (tabs: ReadonlyArray<Tab>) => tabs.filter((tab) => !ids.some((id) => id === tab.sessionID))
  }
  const id = required(input.sessionID, "sessionID")
  const index = required(input.index, "index")
  return (tabs: ReadonlyArray<Tab>) => {
    const tab = tabs.find((item) => item.sessionID === id)
    if (!tab) throw new Error(`Session ${id} has no open tab`)
    const rest = tabs.filter((item) => item !== tab)
    return [...rest.slice(0, index), tab, ...rest.slice(index)]
  }
}

function required<Value>(value: Value | undefined, name: string) {
  if (value === undefined) throw new Error(`${name} is required`)
  return value
}

async function read(file: string) {
  return decodeFile(await Bun.file(file).text())
}

function scope(state: File, where: Where): Scope {
  return where.cwd === undefined ? state.global : (state.cwd[where.cwd] ?? { tabs: [] })
}

async function locate(root: string, sessionID: string): Promise<Where> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const found = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(async (entry): Promise<Where[]> => {
        const state = await read(path.join(root, entry.name, "tui", "tabs.json")).catch(() => undefined)
        if (!state) return []
        const has = (item: Scope) => item.tabs.some((tab) => tab.sessionID === sessionID)
        return [
          ...(has(state.global) ? [{ channel: entry.name, cwd: undefined }] : []),
          ...Object.entries(state.cwd)
            .filter(([, item]) => has(item))
            .map(([cwd]) => ({ channel: entry.name, cwd })),
        ]
      }),
  )
  const matches = found.flat()
  if (matches.length === 1) return matches[0]
  throw new Error(
    matches.length === 0
      ? "Could not find the TUI: no channel has this session open as a tab."
      : `Ambiguous TUI: this session is open in ${matches.map((item) => item.cwd ?? `${item.channel} (global)`).join(", ")}.`,
  )
}
