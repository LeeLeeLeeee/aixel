import type { MotionView } from '../../../shared/motions'

export function paintedCutIndex(frames: MotionView['frames'], frameId: string | undefined): number {
  return frames.findIndex(({ id }) => id === frameId)
}
