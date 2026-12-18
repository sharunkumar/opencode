import type { BoxRenderable } from "@opentui/core"
import { createContext, useContext } from "solid-js"

export interface ComposerHint {
  label: string
  shortcut: string
}

export interface ComposerTab {
  id: string
  label: string
  hints?: () => ComposerHint[]
}

export const ComposerContext = createContext<{
  register: (tab: ComposerTab) => () => void
  active: (id: string) => boolean
  close: () => void
  anchor: () => BoxRenderable | undefined
}>()

export function useComposerTab() {
  const ctx = useContext(ComposerContext)
  if (!ctx) throw new Error("useComposerTab must be used within a Composer")
  return ctx
}
