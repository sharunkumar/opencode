export * as CustomPullRequests from "./custom-pull-requests.js"

import { Schema } from "effect"
import { Rpc } from "./rpc.js"
import { optional } from "./schema.js"
import { Session } from "./session.js"

export const Status = Schema.Literals(["open", "draft", "merged", "closed"])
export type Status = typeof Status.Type

export interface Summary extends Schema.Schema.Type<typeof Summary> {}
export const Summary = Schema.Struct({
  url: Schema.String,
  label: Schema.String,
  status: Status.pipe(optional),
  title: Schema.String.pipe(optional),
  updatedAt: Schema.String.pipe(optional),
})

export interface ReviewComment extends Schema.Schema.Type<typeof ReviewComment> {}
export const ReviewComment = Schema.Struct({
  author: Schema.String,
  bot: Schema.Boolean.pipe(optional),
  avatarUrl: Schema.String.pipe(optional),
  body: Schema.String,
  url: Schema.String,
  createdAt: Schema.String,
})

export interface ReviewThread extends Schema.Schema.Type<typeof ReviewThread> {}
export const ReviewThread = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  line: Schema.Number.pipe(optional),
  outdated: Schema.Boolean,
  patch: Schema.String.pipe(optional),
  excerpt: Schema.String,
  comments: Schema.Array(ReviewComment),
  more: Schema.Number.pipe(optional),
})

export interface Detail extends Schema.Schema.Type<typeof Detail> {}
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
  unresolved: Schema.Number,
  threads: Schema.Array(ReviewThread),
})

const ListInput = Schema.toStandardSchemaV1(
  Schema.Struct({ sessionID: Session.ID, wait: Schema.Boolean.pipe(optional) }),
)
const ListOutput = Schema.toStandardSchemaV1(
  Schema.Struct({
    pullRequests: Schema.Array(Summary),
    pending: Schema.Boolean,
  }),
)

const GetInput = Schema.toStandardSchemaV1(Schema.Struct({ url: Schema.String, fresh: Schema.Boolean.pipe(optional) }))
const GetOutput = Schema.toStandardSchemaV1(
  Schema.Struct({
    pullRequest: Detail.pipe(optional),
    stale: Schema.Boolean,
  }),
)

const MutateInput = Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Session.ID, url: Schema.String }))
const AddOutput = Schema.toStandardSchemaV1(
  Schema.Struct({
    pullRequests: Schema.Array(Summary),
    added: Summary.pipe(optional),
  }),
)
const RemoveOutput = Schema.toStandardSchemaV1(
  Schema.Struct({
    pullRequests: Schema.Array(Summary),
    removed: Schema.Boolean,
  }),
)

const ChangedEvent = Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Session.ID }))

export const Contract = Rpc.define({
  id: "custom-pull-requests",
  methods: {
    list: { input: ListInput, output: ListOutput },
    get: { input: GetInput, output: GetOutput },
    add: { input: MutateInput, output: AddOutput },
    remove: { input: MutateInput, output: RemoveOutput },
  },
  events: {
    changed: { schema: ChangedEvent },
  },
})
