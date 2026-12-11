import type { renderAsync, Resvg } from "@resvg/resvg-js"
import { createRequire } from "node:module"

export interface Binding {
  readonly Resvg: typeof Resvg
  readonly renderAsync: typeof renderAsync
}

const name = "@resvg/resvg-js"

// Lazy: on workerd import.meta.url is undefined, so createRequire must not run at module scope.
export default async (): Promise<Binding | undefined> => createRequire(import.meta.url)(name)