import { motionGround, motionPose } from '../../shared/bodyMotion'
import { readBodyPlan, registerBodyPlans } from '../../shared/bodyPlan'
import { defaultView, type CharacterCamera } from '../../shared/mannequin'
import type { PreviewModel } from '../../shared/mannequinLibrary'
import { previewFit, type MotionDoc } from '../../shared/mannequinMotion'
import { cutRgba, mirrorSheetCut, motionForSheet, sheetFrame } from '../../shared/mannequinSheet'
import type { Direction } from '../../shared/rig'
import { boardDirections } from './motionBoardDirections'

export interface BoardRender {
  motion: MotionDoc
  model: PreviewModel | null
  plans: readonly unknown[]
  camera: CharacterCamera
  joints: boolean
  floor: boolean
}

export type BoardFrame = { width: number; height: number; outside: number[] }
export type BoardMessage =
  | { type: 'frame'; dir: Direction; frame: BoardFrame }
  | { type: 'cut'; dir: Direction; index: number; pixels: ArrayBuffer }
  | { type: 'error'; message: string }

self.onmessage = ({ data }: MessageEvent<BoardRender>): void => {
  const send = (message: BoardMessage, transfer: Transferable[] = []): void => self.postMessage(message, { transfer })
  try {
    registerBodyPlans(data.plans.map((doc) => readBodyPlan(doc, '마네킹')))
    const { motion, model, camera, joints, floor } = data
    const canvas = model?.canvas ?? null
    const ground = motionGround(motion)
    const directions = boardDirections(camera)
    for (const { dir, flip } of directions) {
      if (flip) continue
      const reflected = directions.find((row) => row.flip === dir)
      const view = defaultView(camera, dir)
      const fit = model ? { ...model.fit, view } : previewFit(motion, view)
      const onSheet = motionForSheet(motion, fit, canvas)
      const poses = onSheet.cuts.map((_, i) => motionPose(fit, onSheet, i))
      const frame = sheetFrame(fit, poses, canvas, ground)
      const { width, height, outside } = frame
      send({ type: 'frame', dir, frame: { width, height, outside } })
      if (reflected) send({ type: 'frame', dir: reflected.dir, frame: { width, height, outside } })
      poses.forEach((pose, index) => {
        const pixels = cutRgba(frame.fit, pose, width, height, joints, ground, undefined, floor)
        const mirrored = reflected ? mirrorSheetCut(pixels, width, height) : null
        const buffer = pixels.buffer as ArrayBuffer
        send({ type: 'cut', dir, index, pixels: buffer }, [buffer])
        if (reflected && mirrored) {
          const buffer = mirrored.buffer as ArrayBuffer
          send({ type: 'cut', dir: reflected.dir, index, pixels: buffer }, [buffer])
        }
      })
    }
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
