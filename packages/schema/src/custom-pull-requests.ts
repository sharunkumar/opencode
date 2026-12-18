export * as CustomPullRequests from "./custom-pull-requests.js"

import { Schema } from "effect"
import { Rpc } from "./rpc.js"
import { optional } from "./schema.js"
import { Session } from "./session.js"

export const Status = Schema.Literals(["open", "draft", "merged", "closed"])
export type Status = typeof Status.Type

export const DiffSide = Schema.Literals(["LEFT", "RIGHT"])
export type DiffSide = typeof DiffSide.Type

export const SubjectType = Schema.Literals(["LINE", "FILE"])
export type SubjectType = typeof SubjectType.Type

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
  id: Schema.String.pipe(optional),
  databaseId: Schema.Number.pipe(optional),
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
  startLine: Schema.Number.pipe(optional),
  originalLine: Schema.Number.pipe(optional),
  originalStartLine: Schema.Number.pipe(optional),
  side: DiffSide.pipe(optional),
  startSide: DiffSide.pipe(optional),
  subjectType: SubjectType.pipe(optional),
  outdated: Schema.Boolean,
  patch: Schema.String.pipe(optional),
  diffHunk: Schema.String.pipe(optional),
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
  headSha: Schema.String.pipe(optional),
  baseSha: Schema.String.pipe(optional),
  body: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  changedFiles: Schema.Number,
  comments: Schema.Number,
  updatedAt: Schema.String,
  unresolved: Schema.Number,
  threads: Schema.Array(ReviewThread),
})

export interface DiffFile extends Schema.Schema.Type<typeof DiffFile> {}
export const DiffFile = Schema.Struct({
  path: Schema.String,
  previousPath: Schema.String.pipe(optional),
  status: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  changes: Schema.Number,
  patch: Schema.String.pipe(optional),
  sha: Schema.String.pipe(optional),
  blobUrl: Schema.String.pipe(optional),
})

export interface FileDiffs extends Schema.Schema.Type<typeof FileDiffs> {}
export const FileDiffs = Schema.Struct({
  url: Schema.String,
  baseSha: Schema.String.pipe(optional),
  headSha: Schema.String.pipe(optional),
  files: Schema.Array(DiffFile),
})

export const CheckState = Schema.Literals(["failed", "pending", "passed", "skipped", "cancelled"])
export type CheckState = typeof CheckState.Type

export const RollupState = Schema.Literals(["failed", "pending", "passed", "neutral"])
export type RollupState = typeof RollupState.Type

export interface CheckItem extends Schema.Schema.Type<typeof CheckItem> {}
export const CheckItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  workflow: Schema.String.pipe(optional),
  state: CheckState,
  conclusion: Schema.String.pipe(optional),
  required: Schema.Boolean.pipe(optional),
  url: Schema.String.pipe(optional),
  description: Schema.String.pipe(optional),
  startedAt: Schema.String.pipe(optional),
  completedAt: Schema.String.pipe(optional),
})

export interface Checks extends Schema.Schema.Type<typeof Checks> {}
export const Checks = Schema.Struct({
  url: Schema.String,
  headSha: Schema.String.pipe(optional),
  state: RollupState,
  total: Schema.Number,
  passed: Schema.Number,
  failed: Schema.Number,
  pending: Schema.Number,
  skipped: Schema.Number,
  cancelled: Schema.Number,
  checks: Schema.Array(CheckItem),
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

const FilesOutput = Schema.toStandardSchemaV1(
  Schema.Struct({
    diff: FileDiffs.pipe(optional),
    stale: Schema.Boolean,
  }),
)

const ChecksOutput = Schema.toStandardSchemaV1(
  Schema.Struct({
    checks: Checks.pipe(optional),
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
    files: { input: GetInput, output: FilesOutput },
    checks: { input: GetInput, output: ChecksOutput },
    add: { input: MutateInput, output: AddOutput },
    remove: { input: MutateInput, output: RemoveOutput },
  },
  events: {
    changed: { schema: ChangedEvent },
  },
})
