/** The first colours used in a body sketch. Grey is reserved for the far side. */
export const SKETCH_COLOURS = [
  '#e6194b', '#3cb44b', '#ffe119', '#0082c8', '#f58230', '#911eb4', '#46f0f0', '#f032e6',
  '#d2f53c', '#fabebe', '#008080', '#aa6e28', '#800000', '#808000', '#000080'
] as const

/** Additional colours stay chromatic and do not repeat the fixed colours. */
export function sketchColours(count: number): string[] {
  const colours: string[] = SKETCH_COLOURS.slice(0, count)
  for (let n = 0; colours.length < count; n++) {
    const h = ((n * 137.508) % 360) / 60
    const c = 0.72, x = c * (1 - Math.abs((h % 2) - 1)), m = 0.14
    const rgb = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x]
      : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x]
    const colour = `#${rgb.map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`
    if (!colours.includes(colour)) colours.push(colour)
  }
  return colours
}
