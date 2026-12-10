export * as CustomShowPlugin from "./show.js"

import { ToolFailure } from "@opencode/ai/effect"
import { define } from "@opencode/plugin/effect/plugin"
import type { Context } from "@opencode/schema/tool"
import { Global } from "@opencode/util/global"
import { AppProcess } from "@opencode/util/process"
import { Effect, Result, Schema } from "effect"
import { ChildProcess } from "effect/process"
import { createHash } from "node:crypto"
import { mkdir } from "node:fs/promises"
import path from "path"
import { fileURLToPath, pathToFileURL } from "url"
import resvgWasm from "#resvg-wasm"
import { FileAccess } from "../../file-access.js"
import { Mime } from "../../mime.js"

const MEDIA_HEAD_BYTES = 4096
const MAX_SVG_BYTES = 5 * 1024 * 1024

const SYSTEM_FONTS = [
  { path: "/System/Library/Fonts/Helvetica.ttc", family: "Helvetica" },
  { path: "/System/Library/Fonts/Supplemental/Arial.ttf", family: "Arial" },
  { path: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", family: "DejaVu Sans" },
  { path: "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", family: "Liberation Sans" },
  { path: "/usr/share/fonts/TTF/DejaVuSans.ttf", family: "DejaVu Sans" },
  { path: "C:\\Windows\\Fonts\\arial.ttf", family: "Arial" },
] as const

const Input = (what: string) =>
  Schema.Struct({
    path: Schema.String.annotate({ description: `${what} file to show the user.` }),
    caption: Schema.optionalKey(Schema.String).annotate({
      description: "Text shown with it. Defaults to the file's path.",
    }),
  })

const SvgInput = Schema.Struct({
  svg: Schema.optionalKey(Schema.String).annotate({
    description: "Inline SVG markup to rasterize and show to the user. Pass either svg or path, not both.",
  }),
  path: Schema.optionalKey(Schema.String).annotate({
    description: "SVG file on this server or machine to rasterize and show to the user. Pass either svg or path, not both.",
  }),
  caption: Schema.optionalKey(Schema.String).annotate({
    description: "Text shown with it. Defaults to the file's path or 'SVG'.",
  }),
  width: Schema.optionalKey(Schema.Number.pipe(Schema.check(Schema.isGreaterThan(0)))).annotate({
    description: "Optional output width in pixels. Preserves aspect ratio.",
  }),
})

const Output = Schema.Struct({
  path: Schema.String,
  mime: Schema.String,
  caption: Schema.String,
})

const imageDescription = [
  "Show an image file to the user in the conversation, as a preview they can open.",
  "Use it when the user should see the picture without spending model context on it: the file is not read and its bytes are not sent to you.",
  "Only a file already on this server or machine can be shown.",
].join(" ")

const videoDescription = [
  "Show a video file to the user in the conversation, where they can play it.",
  "Use it when the user should watch the video without spending model context on it: the file is not read and its bytes are not sent to you.",
  "A container the viewer cannot play is converted to MP4 first, so the user may wait for that on the first show.",
  "Only a file already on this server or machine can be shown.",
].join(" ")

const svgDescription = [
  "Render an SVG (inline markup or a local .svg file) to PNG and show it to the user in the conversation, as a preview they can open.",
  "Pass either `svg` (inline `<svg>...</svg>`) or `path` (an existing .svg file).",
].join(" ")

const kinds = {
  image: { description: imageDescription, matches: (mime: string) => mime.startsWith("image/") },
  video: { description: videoDescription, matches: (mime: string) => mime.startsWith("video/") },
} as const

type Kind = keyof typeof kinds

type Services = {
  readonly access: FileAccess.Interface
  readonly processes: AppProcess.Interface
  readonly global: Global.Interface
}

type Probe = {
  readonly format?: { readonly format_name?: string }
  readonly streams?: ReadonlyArray<{ readonly codec_type?: string; readonly codec_name?: string }>
}

type ResvgRuntime = {
  readonly Resvg: typeof import("@resvg/resvg-wasm").Resvg
  readonly fontBuffers: ReadonlyArray<Uint8Array>
  readonly defaultFontFamily?: string
}

let resvgRuntime: Promise<ResvgRuntime> | undefined

async function loadResvg(): Promise<ResvgRuntime> {
  if (!resvgWasm) throw new Error("resvg wasm is unavailable in this runtime")
  const { initWasm, Resvg } = await import("@resvg/resvg-wasm")
  const wasmFile = path.isAbsolute(resvgWasm) ? resvgWasm : fileURLToPath(new URL(resvgWasm, import.meta.url))
  await initWasm(await Bun.file(wasmFile).arrayBuffer())
  for (const candidate of SYSTEM_FONTS) {
    const file = Bun.file(candidate.path)
    if (await file.exists()) {
      const bytes = await file.bytes().catch(() => undefined)
      if (bytes && bytes.length > 0) {
        return { Resvg, fontBuffers: [bytes], defaultFontFamily: candidate.family }
      }
    }
  }
  return { Resvg, fontBuffers: [] }
}

function getResvg() {
  resvgRuntime ??= loadResvg().catch((error) => {
    resvgRuntime = undefined
    throw error
  })
  return resvgRuntime
}

/**
 * Whether the viewer's decoder reads this file: the built-in FFmpeg has a MOV demuxer and H.264 and AAC decoders, so
 * the file is asked for what it actually holds rather than matched against a list of containers that may carry
 * anything. `undefined` means no probe was possible, and the file is left to the client.
 */
const playable = Effect.fn("CustomShowPlugin.playable")(function* (processes: AppProcess.Interface, file: string) {
  const probed = yield* processes
    .run(
      ChildProcess.make(
        "ffprobe",
        ["-v", "error", "-show_entries", "stream=codec_type,codec_name:format=format_name", "-of", "json", file],
        { stdin: "ignore", stdout: "pipe", stderr: "ignore" },
      ),
      { timeout: "30 seconds" },
    )
    .pipe(Effect.catch(() => Effect.undefined))
  if (probed === undefined || probed.exitCode !== 0) return undefined
  const info = yield* Effect.try(() => JSON.parse(probed.stdout.toString()) as Probe).pipe(
    Effect.orElseSucceed(() => undefined),
  )
  if (info === undefined) return undefined
  const streams = info.streams ?? []
  const video = streams.find((stream) => stream.codec_type === "video")
  const audio = streams.filter((stream) => stream.codec_type === "audio")
  if (video?.codec_name !== "h264") return false
  if (audio.some((stream) => stream.codec_name !== "aac")) return false
  return /(^|,)mov(,|$)/.test(info.format?.format_name ?? "")
})

/**
 * Converts a video the viewer cannot read into H.264/AAC MP4 beside the other temporary files, keyed by the source and
 * its size and mtime so showing it again reuses one encode. Only local files can be converted.
 */
const transcode = Effect.fn("CustomShowPlugin.transcode")(function* (
  services: Services,
  target: FileAccess.Target,
  size: number,
  mtimeMs: number,
) {
  if (!target.environment.local || target.machine !== undefined)
    return yield* new ToolFailure({ message: `${target.resource} cannot be converted on a remote machine` })
  const key = createHash("sha1").update(`${target.absolute}|${size}|${mtimeMs}`).digest("hex")
  const directory = path.join(services.global.tmp, "show-media")
  const output = path.join(directory, `${key}.mp4`)
  const exists = yield* Effect.promise(() =>
    Bun.file(output)
      .stat()
      .then((info) => info.size > 0)
      .catch(() => false),
  )
  if (exists) return output
  yield* Effect.promise(() => mkdir(directory, { recursive: true }))
  const result = yield* services.processes
    .run(
      ChildProcess.make(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-i",
          target.absolute,
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-movflags",
          "+faststart",
          output,
        ],
        { stdin: "ignore", stdout: "ignore", stderr: "pipe" },
      ),
      { timeout: "10 minutes" },
    )
    .pipe(Effect.catch(() => Effect.undefined))
  if (result === undefined || result.exitCode !== 0)
    return yield* new ToolFailure({
      message: `${target.resource} is not a video the viewer plays, and ffmpeg could not convert it to MP4`,
      ...(result === undefined ? {} : { error: result.stderr.toString() }),
    })
  return output
})

const rasterizeSvg = Effect.fn("CustomShowPlugin.rasterizeSvg")(function* (
  services: Services,
  svg: string,
  width: number | undefined,
) {
  const key = createHash("sha1")
    .update(`svg|${width ?? ""}|${svg}`)
    .digest("hex")
  const directory = path.join(services.global.tmp, "show-media")
  const output = path.join(directory, `${key}.png`)
  const exists = yield* Effect.promise(() =>
    Bun.file(output)
      .stat()
      .then((info) => info.size > 0)
      .catch(() => false),
  )
  if (exists) return output
  const png = yield* Effect.tryPromise({
    try: async () => {
      const runtime = await getResvg()
      const options = {
        ...(width !== undefined ? { fitTo: { mode: "width" as const, value: Math.round(width) } } : {}),
        font: {
          fontBuffers: [...runtime.fontBuffers],
          ...(runtime.defaultFontFamily ? { defaultFontFamily: runtime.defaultFontFamily } : {}),
        },
      }
      const instance = new runtime.Resvg(svg, options)
      try {
        return instance.render().asPng()
      } finally {
        instance.free()
      }
    },
    catch: (error) =>
      new ToolFailure({
        message: "Unable to render SVG",
        error,
      }),
  })
  yield* Effect.promise(() => mkdir(directory, { recursive: true }))
  yield* Effect.promise(() => Bun.write(output, png))
  return output
})

/** Hands the client a path to preview; the model's tool result is a line of text, not the file. */
const show =
  (kind: Kind, services: Services) => (input: { readonly path: string; readonly caption?: string }, context: Context) =>
    Effect.gen(function* () {
      const target = yield* services.access.authorizeRead(input.path, context)
      const head = yield* Effect.result(
        target.environment.files.read(target.absolute, { offset: 0, length: MEDIA_HEAD_BYTES }),
      )
      if (Result.isFailure(head)) return yield* new ToolFailure({ message: `Unable to read ${input.path}` })
      const mime = Mime.detectMedia(head.success.bytes)
      if (mime === undefined || !kinds[kind].matches(mime))
        return yield* new ToolFailure({ message: `${input.path} is not a supported ${kind} file` })
      const caption = input.caption?.trim() ? input.caption.trim() : target.resource
      const source =
        kind === "video" && (yield* playable(services.processes, target.absolute)) === false
          ? yield* transcode(services, target, head.success.info.size, head.success.info.mtimeMs)
          : (target.absolute as string)
      const shown = source === target.absolute ? mime : "video/mp4"
      return {
        output: { path: source, mime: shown, caption },
        content: [{ type: "text" as const, text: `Shown to the user: ${caption}` }],
        // Only the client reads this: the model's tool result is the text above.
        metadata: { showMedia: { uri: pathToFileURL(source).href, mime: shown, name: caption, kind } },
      }
    }).pipe(
      Effect.mapError((error) =>
        error instanceof ToolFailure ? error : new ToolFailure({ message: `Unable to show ${input.path}`, error }),
      ),
    )

const showSvg =
  (services: Services) =>
  (
    input: {
      readonly svg?: string
      readonly path?: string
      readonly caption?: string
      readonly width?: number
    },
    context: Context,
  ) =>
    Effect.gen(function* () {
      const hasInline = input.svg !== undefined
      const hasPath = input.path !== undefined
      if (hasInline === hasPath)
        return yield* new ToolFailure({ message: "Provide either `svg` or `path`, not both" })

      const loaded = hasPath
        ? yield* Effect.gen(function* () {
            const target = yield* services.access.authorizeRead(input.path!, context)
            const read = yield* Effect.result(
              target.environment.files.read(target.absolute, { offset: 0, length: MAX_SVG_BYTES + 1 }),
            )
            if (Result.isFailure(read)) return yield* new ToolFailure({ message: `Unable to read ${input.path}` })
            if (read.success.bytes.length > MAX_SVG_BYTES)
              return yield* new ToolFailure({ message: `${input.path} is too large to render as SVG` })
            return {
              markup: new TextDecoder().decode(read.success.bytes),
              fallbackCaption: target.resource,
            }
          })
        : {
            markup: input.svg!,
            fallbackCaption: "SVG",
          }

      if (!loaded.markup.includes("<svg"))
        return yield* new ToolFailure({ message: "Input is not valid SVG markup" })

      const caption = input.caption?.trim() ? input.caption.trim() : loaded.fallbackCaption
      const output = yield* rasterizeSvg(services, loaded.markup, input.width)
      return {
        output: { path: output, mime: "image/png", caption },
        content: [{ type: "text" as const, text: `Shown to the user: ${caption}` }],
        metadata: { showMedia: { uri: pathToFileURL(output).href, mime: "image/png", name: caption, kind: "image" } },
      }
    }).pipe(
      Effect.mapError((error) =>
        error instanceof ToolFailure ? error : new ToolFailure({ message: "Unable to show SVG", error }),
      ),
    )

export const Plugin = define({
  id: "custom.tool.show",
  effect: Effect.fn("CustomShowPlugin")(function* (ctx) {
    const services: Services = {
      access: yield* FileAccess.Service,
      processes: yield* AppProcess.Service,
      global: yield* Global.Service,
    }
    yield* ctx.tool
      .transform((editor) => {
        editor.namespace({
          name: "show",
          description: "Show a file to the user in the conversation without reading it into the model's context.",
        })
        for (const kind of Object.keys(kinds) as Kind[]) {
          editor.add({
            name: kind,
            options: { namespace: "show" },
            description: kinds[kind].description,
            input: Input(kind),
            output: Output,
            execute: show(kind, services),
          })
        }
        editor.add({
          name: "svg",
          options: { namespace: "show" },
          description: svgDescription,
          input: SvgInput,
          output: Output,
          execute: showSvg(services),
        })
      })
      .pipe(Effect.orDie)
  }),
})