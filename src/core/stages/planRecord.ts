import { join } from 'node:path'
import type { AiMotionPlan } from '../../shared/motionPlan'
import type { PixelDocument } from '../methods/pixel/document'
import type { StageStore } from '../stage'
import type { PlanCheckFile } from './plannedMotion'

export const runRecordPath = (stage: StageStore<PixelDocument>, runId: string): string => join(stage.dir, 'plan-runs', `${runId}.json`)
/** What a drawing run found, kept with the motion for 「받기」. */
export type RunRecord = {
  checks: PlanCheckFile
  drawn?: string[]
  hands?: AiMotionPlan['hands']
  /** What could not be measured, told with the result. */
  warnings?: string[]
}
