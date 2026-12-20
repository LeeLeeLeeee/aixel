import { useEffect, useRef } from 'react'
import { bodyPlan, latestBodyPlan, readBodyPlan, type BodyExample } from '../../shared/bodyPlan'
import { drawPose } from '../../shared/drawPose'
import type { PoseChoice } from '../../shared/initialPose'
import { modelView, resolvePose } from '../../shared/mannequin'
import { guideRgba, partMask, posedModel } from '../../shared/mannequinModel'
import { guideFit, SIZE, VIEWS } from './BodyPlanEditor'
import './bodyThumb.css'

/**
 * M47: a body plan's shape, small: its rest pose seen from the side, drawn as the body plan editor draws its guide.
 * `version` null reads the newest the window knows. A plan the window cannot read leaves an empty box of the same size.
 */
export function BodyPlanThumb({ id, version, label, example, preview }: {
  id: string
  version: number | null
  label: string
  example?: BodyExample
  preview?: { camera: 'side' | 'quarter' | 'top-down'; rig?: string; pose: PoseChoice | 'reference' }
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
  const { camera, rig, pose: choice } = preview ?? {}
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    canvas.width = SIZE
    canvas.height = SIZE
    const context = canvas.getContext('2d')
    context?.clearRect(0, 0, SIZE, SIZE)
    if (!context) return
    try {
      const plan = example ? readBodyPlan({ ...example.plan, id: `~example-${example.id}`, version: 1 }, example.label)
        : version === null ? latestBodyPlan(id) : bodyPlan(id, version)
      if (!plan) return
      const view = camera ? modelView(camera, rig) : VIEWS.side.view
      const base = camera ? drawPose(plan, view) : {}
      const pose = resolvePose(plan, choice === 't' ? {
        ...base, 'arm_l_up.spread': 90, 'arm_r_up.spread': 90,
        'arm_l_up.raise': 0, 'arm_r_up.raise': 0, 'arm_l_lo.bend': 0, 'arm_r_lo.bend': 0
      } : base)
      const placed = guideFit(plan, pose, view)
      const image = new ImageData(SIZE, SIZE)
      image.data.set(guideRgba(partMask(placed, posedModel(placed, pose), SIZE, SIZE), null))
      context.putImageData(image, 0, 0)
    } catch { /* A plan that does not pose stays an empty box; its own editor says why. */ }
  }, [id, version, example, camera, rig, choice])
  return <canvas ref={ref} className="body-thumb" data-plan={`${id}@${version ?? 'latest'}`} role="img" aria-label={`${label} 몸 틀 모양`} />
}
