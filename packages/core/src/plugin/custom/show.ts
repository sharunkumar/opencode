export * as CustomShowPlugin from "./show.js"

import { ToolFailure } from "@opencode/ai/effect"
import { define } from "@opencode/plugin/effect/plugin"
import type { Context } from "@opencode/schema/tool"
import { Effect, Result, Schema } from "effect"
import { pathToFileURL } from "url"
import { FileAccess } from "../../file-access.js"
import { Mime } from "../../mime.js"

const MEDIA_HEAD_BYTES = 4096

const Input = (what: string) =>
  Schema.Struct({
    path: Schema.String.annotate({ description: `${what} file to show the user.` }),
    caption: Schema.optionalKey(Schema.String).annotate({
      description: "Text shown with it. Defaults to the file's path.",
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
  "Only a file already on this server or machine can be shown.",
].join(" ")

const kinds = {
  image: { description: imageDescription, matches: (mime: string) => mime.startsWith("image/") },
  video: { description: videoDescription, matches: (mime: string) => mime.startsWith("video/") },
} as const

type Kind = keyof typeof kinds

/** Hands the client a path to preview; the model's tool result is a line of text, not the file. */
const show =
  (kind: Kind, access: FileAccess.Interface) =>
  (input: { readonly path: string; readonly caption?: string }, context: Context) =>
    Effect.gen(function* () {
      const target = yield* access.authorizeRead(input.path, context)
      const head = yield* Effect.result(
        target.environment.files.read(target.absolute, { offset: 0, length: MEDIA_HEAD_BYTES }),
      )
      if (Result.isFailure(head)) return yield* new ToolFailure({ message: `Unable to read ${input.path}` })
      const mime = Mime.detectMedia(head.success.bytes)
      if (mime === undefined || !kinds[kind].matches(mime))
        return yield* new ToolFailure({ message: `${input.path} is not a supported ${kind} file` })
      const caption = input.caption?.trim() ? input.caption.trim() : target.resource
      return {
        output: { path: target.absolute, mime, caption },
        content: [{ type: "text" as const, text: `Shown to the user: ${caption}` }],
        // Only the client reads this: the model's tool result is the text above.
        metadata: { showMedia: { uri: pathToFileURL(target.absolute).href, mime, name: caption, kind } },
      }
    }).pipe(
      Effect.mapError((error) =>
        error instanceof ToolFailure ? error : new ToolFailure({ message: `Unable to show ${input.path}`, error }),
      ),
    )

export const Plugin = define({
  id: "custom.tool.show",
  effect: Effect.fn("CustomShowPlugin")(function* (ctx) {
    const access = yield* FileAccess.Service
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
            execute: show(kind, access),
          })
        }
      })
      .pipe(Effect.orDie)
  }),
})
