/**
 * The save line of one asset's map, kept outside the screen: leaving the screen and opening it again while a save is
 * on its way joins the same line, so every stroke is saved in the order it was drawn, from the revision the last save
 * gave back.
 */
export interface MapSaves<F> {
  queue: Promise<void>
  /** The map as painted, which can be ahead of the last saved revision. */
  latest: F | null
  /** The revision on disk after the last save that came back. */
  saved: number
}

const lines = new Map<string, MapSaves<unknown>>()

export function mapSavesOf<F>(kind: string, root: string, assetId: string): MapSaves<F> {
  const key = `${kind}\n${root}\n${assetId}`
  let line = lines.get(key)
  if (!line) {
    line = { queue: Promise.resolve(), latest: null, saved: 0 }
    lines.set(key, line)
  }
  return line as MapSaves<F>
}
