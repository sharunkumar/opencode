export * as CustomPullRequests from "./custom-pull-requests.js"

import { Schema } from "effect"
import { Rpc } from "./rpc.js"
import { Session } from "./session.js"

export const Status = Schema.Literals(["open", "draft", "merged", "closed"])
export type Status = typeof Status.Type

const Input = Schema.toStandardSchemaV1(Schema.Struct({ sessionID: Session.ID }))
const Output = Schema.toStandardSchemaV1(
  Schema.Struct({
    pullRequests: Schema.Array(
      Schema.Struct({ url: Schema.String, label: Schema.String, status: Schema.optional(Status) }),
    ),
  }),
)

export const Contract = Rpc.define({
  id: "custom-pull-requests",
  methods: {
    list: { input: Input, output: Output },
  },
  events: {},
})
