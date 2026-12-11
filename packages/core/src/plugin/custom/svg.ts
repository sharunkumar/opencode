export * as Svg from "./svg.js"

import loadResvg from "./resvg-binding.js"

export type Size = Readonly<{ width: number; height: number }>
export type Crop = Readonly<{ left: number; top: number; width: number; height: number }>

// Caps the internal full-canvas width when resvg scales before cropping, preventing multi-GB allocations at 32x zoom.
const MAX_SCALED_WIDTH = 12_000

export async function rasterize(
  svg: string,
  options?: { readonly width?: number; readonly crop?: Crop; readonly source?: Size },
): Promise<Uint8Array> {
  const binding = await loadResvg()
  if (!binding) throw new Error("resvg is unavailable in this runtime")

  if (options?.crop && options?.source && options.crop.width > 0 && options.source.width > 0) {
    const targetWidth = options.width ?? options.source.width
    const scale = Math.min(targetWidth / options.crop.width, MAX_SCALED_WIDTH / options.source.width)
    const scaledWidth = Math.max(1, Math.round(options.source.width * scale))
    const left = Math.max(0, Math.round(options.crop.left * scale))
    const top = Math.max(0, Math.round(options.crop.top * scale))
    const right = Math.max(left + 1, Math.round((options.crop.left + options.crop.width) * scale))
    const bottom = Math.max(top + 1, Math.round((options.crop.top + options.crop.height) * scale))
    const rendered = await binding.renderAsync(svg, {
      fitTo: { mode: "width", value: scaledWidth },
      crop: { left, top, right, bottom },
      font: { loadSystemFonts: true },
    })
    return rendered.asPng()
  }

  const rendered = await binding.renderAsync(svg, {
    ...(options?.width !== undefined ? { fitTo: { mode: "width", value: Math.round(options.width) } } : {}),
    font: { loadSystemFonts: true },
  })
  return rendered.asPng()
}