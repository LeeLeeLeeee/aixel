import { useEffect, useRef } from 'react'
import { bodyPlan, latestBodyPlan, readBodyPlan, type BodyExample } from '../../shared/bodyPlan'
import { initialDrawPose } from '../../shared/drawPose'
import { portraitView, type CharacterComposition, type PoseChoice } from '../../shared/initialPose'
import { modelView, resolvePose } from '../../shared/mannequin'
import { guideRgba, partMask, posedModel, screenBounds } from '../../shared/mannequinModel'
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
  preview?: { camera: 'side' | 'quarter' | 'top-down'; rig?: string; pose: PoseChoice | 'reference'; composition?: CharacterComposition }
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
  const { camera, rig, pose: choice, composition } = preview ?? {}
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
      const view = portraitView(composition)?.view ?? (camera ? modelView(camera, rig) : VIEWS.side.view)
      const pose = resolvePose(plan, camera ? initialDrawPose(plan, view, choice === 't') : {})
      let placed = guideFit(plan, pose, view)
      let model = posedModel(placed, pose)
      if (composition?.range === 'face') {
        const facialPart = /^(head|muzzle|snout|ear|eye|jaw|beak|horn)(_|$)/
        model = { ...model, parts: model.parts.filter(({ id }) => facialPart.test(id)) }
        if (!model.parts.length) return
        const { left, right, top, bottom } = screenBounds(placed, model)
        const factor = (SIZE * 0.74) / Math.max(right - left, bottom - top)
        if (!Number.isFinite(factor)) return
        placed = {
          ...placed,
          scale: placed.scale * factor,
          ground: {
            x: SIZE / 2 + (placed.ground.x - (left + right) / 2) * factor,
            y: SIZE / 2 + (placed.ground.y - (top + bottom) / 2) * factor
          }
        }
      }
      const image = new ImageData(SIZE, SIZE)
      image.data.set(guideRgba(partMask(placed, model, SIZE, SIZE), null))
      context.putImageData(image, 0, 0)
    } catch { /* A plan that does not pose stays an empty box; its own editor says why. */ }
  }, [id, version, example, camera, rig, choice, composition])
  return <canvas ref={ref} className="body-thumb" data-plan={`${id}@${version ?? 'latest'}`} role="img" aria-label={`${label} 몸 틀 모양`} />
}
