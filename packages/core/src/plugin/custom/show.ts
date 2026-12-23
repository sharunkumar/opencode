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
import { pathToFileURL } from "url"
import { FileAccess } from "../../file-access.js"
import { Mime } from "../../mime.js"
import { Svg } from "./svg.js"

const MEDIA_HEAD_BYTES = 4096
const MAX_SVG_BYTES = 5 * 1024 * 1024
const MAX_GROUP_DEPTH = 6

const Layout = Schema.Literals(["row", "column"])
const StackDirection = Schema.Literals(["horizontal", "vertical"])
const Stack = Schema.Union([Schema.Boolean, StackDirection])

type StackInput = boolean | "horizontal" | "vertical"
type StackValue = "horizontal" | "vertical"

function resolveStack(value: StackInput | undefined): StackValue | undefined {
  if (value === true) return "horizontal"
  if (value === "horizontal" || value === "vertical") return value
  return undefined
}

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
    description:
      "SVG file on this server or machine to rasterize and show to the user. Pass either svg or path, not both.",
  }),
  caption: Schema.optionalKey(Schema.String).annotate({
    description: "Text shown with it. Defaults to the file's path or 'SVG'.",
  }),
  width: Schema.optionalKey(Schema.Number.pipe(Schema.check(Schema.isGreaterThan(0)))).annotate({
    description: "Optional output width in pixels. Preserves aspect ratio.",
  }),
})

type GroupItemInput =
  | { readonly kind: "image"; readonly path: string; readonly caption?: string }
  | { readonly kind: "video"; readonly path: string; readonly caption?: string }
  | {
      readonly kind: "svg"
      readonly svg?: string
      readonly path?: string
      readonly caption?: string
      readonly width?: number
    }
  | {
      readonly kind: "group"
      readonly title?: string
      readonly layout?: "row" | "column"
      readonly stack?: StackInput
      readonly items: ReadonlyArray<GroupItemInput>
    }

const stackDescription =
  'View this group\'s images together on a single fullscreen gallery slide instead of one by one. Pass true or "horizontal" to stack side by side (default), or "vertical" to stack top to bottom. For a gallery of before/after pairs, set stack on each pair subgroup.'

const GroupItem: Schema.Codec<GroupItemInput> = Schema.suspend(() =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("image"), ...Input("image").fields }),
    Schema.Struct({ kind: Schema.Literal("video"), ...Input("video").fields }),
    Schema.Struct({ kind: Schema.Literal("svg"), ...SvgInput.fields }),
    Schema.Struct({
      kind: Schema.Literal("group"),
      title: Schema.optionalKey(Schema.String).annotate({
        description: "Optional heading shown above the nested group.",
      }),
      layout: Schema.optionalKey(Layout).annotate({
        description:
          'How items are arranged ("row" or "column"). Defaults to "column" when any item is a nested group or stack is "vertical", otherwise "row".',
      }),
      stack: Schema.optionalKey(Stack).annotate({
        description: stackDescription,
      }),
      items: Schema.Array(GroupItem)
        .pipe(Schema.check(Schema.isMinLength(1)))
        .annotate({
          description: "Nested images, videos, SVGs, or groups.",
        }),
    }),
  ]),
).annotate({ identifier: "ShowGroupItem" })

const GroupInput = Schema.Struct({
  title: Schema.optionalKey(Schema.String).annotate({ description: "Optional heading shown above the group." }),
  layout: Schema.optionalKey(Layout).annotate({
    description:
      'How items are arranged ("row" or "column"). Defaults to "column" when any item is a nested group or stack is "vertical", otherwise "row".',
  }),
  stack: Schema.optionalKey(Stack).annotate({
    description: stackDescription,
  }),
  items: Schema.Array(GroupItem)
    .pipe(Schema.check(Schema.isMinLength(1)))
    .annotate({
      description: "Images, videos, SVGs, or nested groups to display.",
    }),
})

const Output = Schema.Struct({
  path: Schema.String,
  mime: Schema.String,
  caption: Schema.String,
})

const GroupOutput = Schema.Struct({
  count: Schema.Number,
  title: Schema.optionalKey(Schema.String),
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

const groupDescription = [
  "Show a structured group of images, videos, SVGs, and nested subgroups to the user without spending model context on their bytes.",
  "Use this for side-by-side comparisons (for example a column of titled before/after rows) or organized multi-item galleries.",
  'Each group can set an optional `title`, `layout` ("row" or "column"; defaults to "column" when a group contains nested groups or `stack: "vertical"`, otherwise "row"), and `stack` (`true` / `"horizontal"` or `"vertical"`) to view its images together in one fullscreen gallery slide.',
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
  existingSvgPath: string | undefined,
) {
  const key = createHash("sha1")
    .update(`svg|${width ?? ""}|${svg}`)
    .digest("hex")
  const directory = path.join(services.global.tmp, "show-media")
  const output = path.join(directory, `${key}.png`)
  const svgFile = existingSvgPath ?? path.join(directory, `${key}.svg`)
  const exists = yield* Effect.promise(() =>
    Bun.file(output)
      .stat()
      .then((info) => info.size > 0)
      .catch(() => false),
  )
  if (!exists) {
    const png = yield* Effect.tryPromise({
      try: () => Svg.rasterize(svg, width !== undefined ? { width } : undefined),
      catch: (error) =>
        new ToolFailure({
          message: "Unable to render SVG",
          error,
        }),
    })
    yield* Effect.promise(() => mkdir(directory, { recursive: true }))
    yield* Effect.promise(() => Bun.write(output, png))
  }
  if (existingSvgPath === undefined) {
    const svgExists = yield* Effect.promise(() =>
      Bun.file(svgFile)
        .stat()
        .then((info) => info.size > 0)
        .catch(() => false),
    )
    if (!svgExists) {
      yield* Effect.promise(() => mkdir(directory, { recursive: true }))
      yield* Effect.promise(() => Bun.write(svgFile, svg))
    }
  }
  return { output, svgFile }
})

type ResolvedMedia = {
  readonly uri: string
  readonly mime: string
  readonly name: string
  readonly kind: Kind
  readonly svg?: string
}

type ResolvedGroup = {
  readonly title?: string
  readonly layout: "row" | "column"
  readonly stack?: StackValue
  readonly items: ReadonlyArray<
    | { readonly kind: "media"; readonly media: ResolvedMedia }
    | { readonly kind: "group"; readonly group: ResolvedGroup }
  >
}

const hasNonImage = (node: ResolvedGroup["items"][number]): boolean =>
  node.kind === "media" ? node.media.kind !== "image" : node.group.items.some(hasNonImage)

const resolveFileMedia = (
  kind: Kind,
  services: Services,
  input: { readonly path: string; readonly caption?: string },
  context: Context,
) =>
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
      path: source,
      mime: shown,
      caption,
      media: { uri: pathToFileURL(source).href, mime: shown, name: caption, kind } satisfies ResolvedMedia,
    }
  }).pipe(
    Effect.mapError((error) =>
      error instanceof ToolFailure ? error : new ToolFailure({ message: `Unable to show ${input.path}`, error }),
    ),
  )

const resolveSvgMedia = (
  services: Services,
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
    if (hasInline === hasPath) return yield* new ToolFailure({ message: "Provide either `svg` or `path`, not both" })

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
            svgPath: target.environment.local && target.machine === undefined ? (target.absolute as string) : undefined,
          }
        })
      : {
          markup: input.svg!,
          fallbackCaption: "SVG",
          svgPath: undefined,
        }

    if (!loaded.markup.includes("<svg")) return yield* new ToolFailure({ message: "Input is not valid SVG markup" })

    const caption = input.caption?.trim() ? input.caption.trim() : loaded.fallbackCaption
    const rendered = yield* rasterizeSvg(services, loaded.markup, input.width, loaded.svgPath)
    return {
      path: rendered.output,
      mime: "image/png",
      caption,
      media: {
        uri: pathToFileURL(rendered.output).href,
        mime: "image/png",
        name: caption,
        kind: "image" as const,
        svg: pathToFileURL(rendered.svgFile).href,
      } satisfies ResolvedMedia,
    }
  }).pipe(
    Effect.mapError((error) =>
      error instanceof ToolFailure ? error : new ToolFailure({ message: "Unable to show SVG", error }),
    ),
  )

/** Hands the client a path to preview; the model's tool result is a line of text, not the file. */
const show =
  (kind: Kind, services: Services) => (input: { readonly path: string; readonly caption?: string }, context: Context) =>
    resolveFileMedia(kind, services, input, context).pipe(
      Effect.map((resolved) => ({
        output: { path: resolved.path, mime: resolved.mime, caption: resolved.caption },
        content: [{ type: "text" as const, text: `Shown to the user: ${resolved.caption}` }],
        // Only the client reads this: the model's tool result is the text above.
        metadata: { showMedia: resolved.media },
      })),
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
    resolveSvgMedia(services, input, context).pipe(
      Effect.map((resolved) => ({
        output: { path: resolved.path, mime: resolved.mime, caption: resolved.caption },
        content: [{ type: "text" as const, text: `Shown to the user: ${resolved.caption}` }],
        metadata: { showMedia: resolved.media },
      })),
    )

const resolveGroup = (
  services: Services,
  input: {
    readonly title?: string
    readonly layout?: "row" | "column"
    readonly stack?: StackInput
    readonly items: ReadonlyArray<GroupItemInput>
  },
  context: Context,
  depth: number,
): Effect.Effect<{ readonly group: ResolvedGroup; readonly count: number }, ToolFailure> =>
  Effect.gen(function* () {
    if (depth > MAX_GROUP_DEPTH)
      return yield* new ToolFailure({ message: `show.group nesting exceeds maximum depth of ${MAX_GROUP_DEPTH}` })
    const stack = resolveStack(input.stack)
    const resolved = yield* Effect.forEach(
      input.items,
      (
        item,
      ): Effect.Effect<
        {
          readonly node:
            | { readonly kind: "media"; readonly media: ResolvedMedia }
            | { readonly kind: "group"; readonly group: ResolvedGroup }
          readonly count: number
        },
        ToolFailure
      > => {
        if (item.kind === "group") {
          return resolveGroup(services, item, context, depth + 1).pipe(
            Effect.map((nested) => ({
              node: { kind: "group" as const, group: nested.group },
              count: nested.count,
            })),
          )
        }
        if (item.kind === "svg") {
          return resolveSvgMedia(services, item, context).pipe(
            Effect.map((svg) => ({
              node: { kind: "media" as const, media: svg.media },
              count: 1,
            })),
          )
        }
        return resolveFileMedia(item.kind, services, item, context).pipe(
          Effect.map((file) => ({
            node: { kind: "media" as const, media: file.media },
            count: 1,
          })),
        )
      },
      { concurrency: 4 },
    )
    if (stack && resolved.some((entry) => hasNonImage(entry.node)))
      return yield* new ToolFailure({ message: "show.group `stack` only supports images and SVGs" })
    const title = input.title?.trim() || undefined
    const layout =
      input.layout ?? (stack === "vertical" || input.items.some((item) => item.kind === "group") ? "column" : "row")
    return {
      group: {
        ...(title ? { title } : {}),
        layout,
        ...(stack ? { stack } : {}),
        items: resolved.map((entry) => entry.node),
      },
      count: resolved.reduce((total, entry) => total + entry.count, 0),
    }
  })

const showGroup =
  (services: Services) =>
  (
    input: {
      readonly title?: string
      readonly layout?: "row" | "column"
      readonly stack?: StackInput
      readonly items: ReadonlyArray<GroupItemInput>
    },
    context: Context,
  ) =>
    resolveGroup(services, input, context, 0).pipe(
      Effect.map(({ group, count }) => ({
        output: { count, ...(group.title ? { title: group.title } : {}) },
        content: [
          {
            type: "text" as const,
            text: `Shown group to the user${group.title ? `: ${group.title}` : ""} (${count} item${count === 1 ? "" : "s"})`,
          },
        ],
        metadata: { showGroup: group },
      })),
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
        editor.add({
          name: "group",
          options: { namespace: "show" },
          description: groupDescription,
          input: GroupInput,
          output: GroupOutput,
          execute: showGroup(services),
        })
      })
      .pipe(Effect.orDie)
  }),
})
