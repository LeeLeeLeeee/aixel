import { readBodyPlan, registerBodyPlans } from '../../shared/bodyPlan'
import type { MotionDoc } from '../../shared/mannequinMotion'
import { cutRgba, mirrorSheetCut } from '../../shared/mannequinSheet'
import { rowCuts, type SheetRow } from '../../shared/motionSheetRows'
import type { Direction } from '../../shared/rig'

export interface BoardRender {
  id: number
  motion: MotionDoc
  rows: SheetRow[]
  plans: readonly unknown[]
  joints: boolean
  floor: boolean
}

export type BoardRow = { width: number; height: number; cuts: ArrayBuffer[] }
export type BoardMessage = { id: number } & (
  | { type: 'row'; dir: Direction; row: BoardRow }
  | { type: 'error'; message: string }
  | { type: 'done' }
)

/** One worker draws every sheet, one after another. */
self.onmessage = ({ data: { id, motion, rows, plans, joints, floor } }: MessageEvent<BoardRender>): void => {
  const send = (message: BoardMessage, transfer: Transferable[] = []): void => self.postMessage(message, { transfer })
  try {
    registerBodyPlans(plans.map((doc) => readBodyPlan(doc, '마네킹')))
    for (const sheet of rows) {
      const { cuts, ground, frame } = rowCuts(motion, sheet)
      const { width, height } = frame
      const buffers = cuts.map(({ pose, model }) => {
        const pixels = cutRgba(frame.fit, pose, width, height, joints, ground, model, floor)
        return (sheet.flip ? mirrorSheetCut(pixels, width, height) : pixels).buffer as ArrayBuffer
      })
      send({ id, type: 'row', dir: sheet.dir, row: { width, height, cuts: buffers } }, buffers)
    }
    send({ id, type: 'done' })
  } catch (error) {
    send({ id, type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
