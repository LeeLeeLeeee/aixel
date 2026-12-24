import type { SequenceCut, SequenceMotion } from '../../../shared/sequence'

/** One motion put in the line. The same motion may be there more than once. */
export interface Block { key: number; stageId: string }
/** What of the line plays: around one boundary (`at`: the block after it), or all of it. */
export interface Loop { at: number; before: number; after: number; all: boolean }
/** `block`: its place in the line, `n`: the cut's place in the motion. */
export interface LineCut { block: number; n: number; motion: SequenceMotion; cut: SequenceCut }

export const FIRST_LOOP: Omit<Loop, 'at'> = { before: 2, after: 1, all: false }

/** 대기, the motion shown, 대기; a motion with no 대기 to go to follows itself. */
export function firstLine(motions: SequenceMotion[], stageId: string, standing: string | undefined): Block[] {
  const idle = motions.find(({ name }) => name === standing)?.stageId
  const stages = idle && idle !== stageId ? [idle, stageId, idle] : [stageId, stageId]
  return stages.map((id, key) => ({ key, stageId: id }))
}

export function lineCuts(line: Block[], motions: SequenceMotion[]): LineCut[] {
  return line.flatMap(({ stageId }, block) => {
    const motion = motions.find((one) => one.stageId === stageId)
    return motion ? motion.cuts.map((cut, n) => ({ block, n, motion, cut })) : []
  })
}

/** The first cut after the boundary before block `at`; -1 for none. */
export const boundaryCut = (cuts: LineCut[], at: number): number => at > 0 ? cuts.findIndex(({ block }) => block === at) : -1

/** The cuts that play, `to` left out; each side keeps one cut and stays within its own motion. */
export function loopRange(cuts: LineCut[], loop: Loop): { from: number; to: number } {
  const first = boundaryCut(cuts, loop.at)
  if (loop.all || first < 0) return { from: 0, to: cuts.length }
  const size = (block: number): number => cuts.filter((cut) => cut.block === block).length
  const within = (count: number, block: number): number => Math.max(1, Math.min(size(block), count))
  return { from: first - within(loop.before, loop.at - 1), to: first + within(loop.after, loop.at) }
}

/** The two cuts compared when `picked` is fixed: a motion's last cut with the next motion, any other with the cut before it. */
export function pickedPair(cuts: LineCut[], picked: number): [number, number] | null {
  if (cuts[picked + 1] && cuts[picked + 1].block !== cuts[picked].block) return [picked, picked + 1]
  return picked > 0 ? [picked - 1, picked] : null
}

/** `from` goes to stand before the block now at `to`. */
export function moveBlock(line: Block[], from: number, to: number): Block[] {
  const rest = line.filter((_, i) => i !== from)
  rest.splice(to > from ? to - 1 : to, 0, line[from])
  return rest
}
