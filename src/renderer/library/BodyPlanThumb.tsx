import { useEffect, useRef } from 'react'
import { bodyPlan, latestBodyPlan, readBodyPlan, type BodyExample } from '../../shared/bodyPlan'
import { resolvePose } from '../../shared/mannequin'
import { guideRgba, partMask, posedModel } from '../../shared/mannequinModel'
import { guideFit, SIZE, VIEWS } from './BodyPlanEditor'
import './bodyThumb.css'

/**
 * M47: a body plan's shape, small: its rest pose seen from the side, drawn as the body plan editor draws its guide.
 * `version` null reads the newest the window knows. A plan the window cannot read leaves an empty box of the same size.
 */
export function BodyPlanThumb({ id, version, label, example }: { id: string; version: number | null; label: string; example?: BodyExample }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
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
      const pose = resolvePose(plan, {})
      const placed = guideFit(plan, pose, VIEWS.side.view)
      const image = new ImageData(SIZE, SIZE)
      image.data.set(guideRgba(partMask(placed, posedModel(placed, pose), SIZE, SIZE), null))
      context.putImageData(image, 0, 0)
    } catch { /* A plan that does not pose stays an empty box; its own editor says why. */ }
  }, [id, version, example])
  return <canvas ref={ref} className="body-thumb" data-plan={`${id}@${version ?? 'latest'}`} role="img" aria-label={`${label} 몸 틀 모양`} />
}
