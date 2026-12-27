import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { EffectTiming } from '../../shared/effectStage'
import type { PixelDocument } from '../methods/pixel/document'
import { effectTimeLocked } from './effectBetween'

const proposal = z.object({
  durations: z.array(z.int()),
  peak: z.int().positive().nullable(),
  reasons: z.array(z.string().trim().min(1)).length(3)
})

export function lockedTimes(draft?: PixelDocument): Map<number, number> {
  return new Map(draft?.frames.flatMap(({ id, durationMs }, i) => effectTimeLocked(draft, id) ? [[i, durationMs] as const] : []))
}

export function parseTiming(value: unknown, count: number, locked: Map<number, number>): EffectTiming | null {
  const timing = proposal.safeParse(value).data
  if (!timing || timing.durations.length !== count || (timing.peak && timing.peak > count)) return null
  for (const [i, ms] of locked) if (timing.durations[i] !== ms) return null
  const suggested = timing.durations.filter((_, i) => !locked.has(i))
  if (suggested.some(ms => ms < 20 || ms > 500) || suggested.reduce((sum, ms) => sum + ms, 0) > 2000) return null
  return timing
}

export async function readTiming(folder: string, count: number, draft?: PixelDocument): Promise<EffectTiming | null> {
  const raw = await readFile(join(folder, 'out', 'timing.json'), 'utf8').then(text => JSON.parse(text)).catch(() => null)
  return parseTiming(raw, count, lockedTimes(draft))
}
