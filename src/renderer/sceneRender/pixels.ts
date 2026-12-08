/** Translate the target's bottom-up, premultiplied sRGB bytes into straight top-down PNG bytes. */
export function scenePixels(raw: Uint8Array, width: number, height: number, outline: boolean): Uint8Array {
  const rgba = new Uint8Array(raw.length)
  const row = width * 4
  for (let y = 0; y < height; y++) {
    const source = (height - y - 1) * row
    for (let x = 0; x < row; x += 4) {
      const offset = y * row + x
      const alpha = raw[source + x + 3]
      if (alpha === 0) continue
      rgba[offset + 3] = alpha
      for (let channel = 0; channel < 3; channel++) {
        const color = raw[source + x + channel]
        rgba[offset + channel] = alpha === 255 ? color : unpremultiply(color, alpha)
      }
    }
  }
  if (!outline) return rgba
  // Keep the geometry's own color and soften the one-pixel silhouette by its coverage.
  const source = rgba.slice()
  const alphaAt = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height ? source[(y * width + x) * 4 + 3] : 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      if (source[i + 3]) continue
      const alpha = Math.max(alphaAt(x - 1, y), alphaAt(x + 1, y), alphaAt(x, y - 1), alphaAt(x, y + 1))
      if (alpha) rgba.set([24, 22, 30, alpha], i)
    }
  }
  return rgba
}

function unpremultiply(byte: number, alpha: number) {
  const srgb = byte / 255
  const linear = srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  const straight = Math.min(1, linear * 255 / alpha)
  return Math.round(255 * (straight <= 0.0031308 ? 12.92 * straight : 1.055 * straight ** (1 / 2.4) - 0.055))
}
