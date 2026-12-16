export * as CustomPullRequests from "./custom-pull-requests.js"

import { Schema } from "effect"
import { Rpc } from "./rpc.js"
import { Session } from "./session.js"

export const Status = Schema.Literals(["open", "draft", "merged", "closed"])
export type Status = typeof Status.Type

export const ReviewComment = Schema.Struct({
  author: Schema.String,
  body: Schema.String,
  url: Schema.String,
  createdAt: Schema.String,
})
export type ReviewComment = typeof ReviewComment.Type

export const ReviewThread = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  line: Schema.optional(Schema.Number),
  outdated: Schema.Boolean,
  comments: Schema.Array(ReviewComment),
})
export type ReviewThread = typeof ReviewThread.Type

export const Detail = Schema.Struct({
  url: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  status: Status,
  author: Schema.String,
  headRef: Schema.String,
  baseRef: Schema.String,
  body: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  changedFiles: Schema.Number,
  comments: Schema.Number,
  updatedAt: Schema.String,
  unresolvedThreads: Schema.Array(ReviewThread),
})
export type Detail = typeof Detail.Type

const ListInput = Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Session.ID }))
const ListOutput = Schema.toStandardSchemaV1(
  Schema.Struct({
    pullRequests: Schema.Array(
      Schema.Struct({ url: Schema.String, label: Schema.String, status: Schema.optional(Status) }),
    ),
  }),
)

const GetInput = Schema.toStandardSchemaV1(
  Schema.Struct({ url: Schema.String, force: Schema.optional(Schema.Boolean) }),
)
const GetOutput = Schema.toStandardSchemaV1(Schema.Struct({ pullRequest: Schema.optional(Detail) }))

export const Contract = Rpc.define({
  id: "custom-pull-requests",
  methods: {
    list: { input: ListInput, output: ListOutput },
    get: { input: GetInput, output: GetOutput },
  },
  events: {},
})
