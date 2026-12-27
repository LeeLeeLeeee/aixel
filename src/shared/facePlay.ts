import type { FaceCut } from './face'

export const playMs = (cuts: readonly FaceCut[]): number => cuts.reduce((sum, { ms }) => sum + ms, 0)
/** The drawn cut shown at `time`; past the end the last one stays. */
export function cutAt(cuts: readonly FaceCut[], time: number): string {
  let end = 0
  const cut = cuts.find(({ ms }) => (end += ms) > time) ?? cuts[cuts.length - 1]
  return cut.same ?? cut.id
}
