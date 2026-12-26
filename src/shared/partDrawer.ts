/** The part drawer (부품 서랍): layers kept in the library by name, copied into other pictures. Plain data. */

export interface PartLayer {
  name: string
  kind: 'pixel' | 'fx'
  /** One picture a cut, `width` × `height` cells each. */
  cuts: { cells: (string | null)[]; dither?: { x: number; y: number }[] }[]
}

export interface Part {
  id: string
  name: string
  savedAt: string
  width: number
  height: number
  /** Its left edge from the middle of the picture it came from, and its top edge above the ground row there. */
  fromMiddle: number
  aboveGround: number
  /** Bottom first. */
  layers: PartLayer[]
}

/** One of the part's pictures with its layers over each other. */
export function partPicture(part: Part, cut: number): (string | null)[] {
  return part.layers.reduce<(string | null)[]>((under, layer) => under.map((color, i) => layer.cuts[cut].cells[i] ?? color), Array(part.width * part.height).fill(null))
}

export type PartListReply = { ok: true; parts: Part[]; unreadable: number } | { ok: false; error: string }
export type PartReply = { ok: true } | { ok: false; error: string }
