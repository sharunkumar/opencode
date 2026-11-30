export * as CustomTuiStatePlugin from "./tui-state.js"

import { mkdir, readdir, readFile, rename, rm } from "fs/promises"
import path from "path"
import { Flock } from "@opencode/util/flock"
import { Global } from "@opencode/util/global"
import { define } from "@opencode/plugin/effect/plugin"
import { Effect, Schema } from "effect"
import { toolFailure } from "../../tool/runtime.js"

export const Input = Schema.Struct({
  action: Schema.Literals(["list", "get", "set"]).annotate({
    description:
      "list: channels, or keys of a channel. get: read a key. set: replace a key's whole value (get it first, change it, then set it).",
  }),
  channel: Schema.optionalKey(Schema.String).annotate({
    description:
      "TUI storage channel, such as dev or latest. Omit to use the channel whose open tabs include the current session.",
  }),
  key: Schema.optionalKey(Schema.String).annotate({ description: "State key, such as tabs or layout." }),
  value: Schema.optionalKey(Schema.Unknown).annotate({ description: "New JSON object for set." }),
})

const Output = Schema.Struct({
  channels: Schema.optionalKey(Schema.Array(Schema.String)),
  keys: Schema.optionalKey(Schema.Array(Schema.String)),
  value: Schema.optionalKey(Schema.Unknown),
})

export const Plugin = define({
  id: "custom.tool.tui-state",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.tool.transform((editor) => {
      editor.add({
        name: "tui_state",
        description:
          "Read and write the client-local state of the TUI (open tabs, layout, sidebar views), stored as JSON under the state directory. Running TUIs on the same channel reload the change. Always get a key before you set it.",
        input: Input,
        output: Output,
        options: { namespace: "opencode", codemode: true },
        execute: (input, context) =>
          Effect.tryPromise(() => run(Global.Path.state, input, context.sessionID)).pipe(
            Effect.map((output) => ({ output, content: JSON.stringify(output) })),
            Effect.mapError(toolFailure("tui_state failed")),
          ),
      })
    })
  }),
})

export async function run(root: string, input: Schema.Schema.Type<typeof Input>, sessionID?: string) {
  if (input.action === "list" && input.channel === undefined) {
    return { channels: await names(root, true) }
  }
  const channel = segment(input.channel ?? (await detectChannel(root, sessionID)), "channel")
  const directory = path.join(root, channel, "tui")
  if (input.action === "list") return { keys: (await names(directory, false)).map((name) => name.slice(0, -5)) }

  const file = path.join(directory, segment(input.key, "key") + ".json")
  if (input.action === "get") return { value: await read(file) }

  if (typeof input.value !== "object" || input.value === null || Array.isArray(input.value))
    throw new Error("set requires value to be a JSON object")
  const value = input.value
  await mkdir(directory, { recursive: true })
  await Flock.withLock(
    file,
    async () => {
      const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
      await Bun.write(temporary, JSON.stringify(value))
      await rename(temporary, file).catch(async (error) => {
        await rm(temporary, { force: true })
        throw error
      })
    },
    { dir: path.join(root, channel, "locks") },
  )
  return { value }
}

async function detectChannel(root: string, sessionID: string | undefined) {
  if (sessionID === undefined) throw new Error("channel is required")
  const found = await Promise.all(
    (await names(root, true)).map(async (channel) => {
      const text = await Bun.file(path.join(root, channel, "tui", "tabs.json")).text().catch(() => "")
      return text.includes(sessionID) ? [channel] : []
    }),
  )
  const channels = found.flat()
  if (channels.length === 1) return channels[0]
  throw new Error(
    channels.length === 0
      ? "Could not detect the channel: no channel has this session open. Pass channel."
      : `Ambiguous channel (${channels.join(", ")}). Pass channel.`,
  )
}

async function names(directory: string, directories: boolean) {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((entry) => (directories ? entry.isDirectory() : entry.isFile() && entry.name.endsWith(".json")))
    .map((entry) => entry.name)
    .sort()
}

async function read(file: string) {
  const text = await readFile(file, "utf8").catch(() => undefined)
  return text === undefined ? undefined : (JSON.parse(text) as unknown)
}

function segment(value: string | undefined, label: string) {
  if (value === undefined) throw new Error(`${label} is required`)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value) || value === "." || value === "..")
    throw new Error(`Invalid ${label}: ${value}`)
  return value
}
