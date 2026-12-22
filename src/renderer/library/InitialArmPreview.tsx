import { useEffect, useMemo, useRef, useState } from 'react'
import { latestBodyPlan } from '../../shared/bodyPlan'
import { initialDrawPose } from '../../shared/drawPose'
import { ARM_ENDS, initialArmAngles, readArmAngles, type ArmInitialPose } from '../../shared/initialPose'
import { modelView, type CharacterCamera, type MannequinFit, type MannequinPose } from '../../shared/mannequin'
import { cameraFor, guideRgba, partMask, posedModel, toScreen } from '../../shared/mannequinModel'
import { createMannequinReach, reachPosition } from '../../shared/mannequinReach'
import { guideFit, SIZE } from './BodyPlanEditor'

type Hand = typeof ARM_ENDS[number]
type Reach = NonNullable<ReturnType<typeof createMannequinReach>>
interface Drag {
  hand: Hand
  id: number
  x: number
  y: number
  pixelsPerUnit: number
  fit: MannequinFit
  reach: Reach
  pose: MannequinPose
  stopped: boolean
}

export function InitialArmPreview({ camera, base, angles, label, disabled, onChange }: {
  camera: CharacterCamera
  base: ArmInitialPose['base']
  angles?: ArmInitialPose['angles']
  label: string
  disabled: boolean
  onChange: (pose: ArmInitialPose) => void
}) {
  const plan = latestBodyPlan('humanoid')!
  const canvas = useRef<HTMLCanvasElement>(null)
  const [drag, setDrag] = useState<Drag>()
  const view = useMemo(() => modelView(camera, 'biped'), [camera])
  const projection = useMemo(() => cameraFor(view), [view])
  const saved = useMemo(() => angles ? initialArmAngles(plan, view, { base, angles }) : initialDrawPose(plan, view, base === 't'), [plan, view, base, angles])
  const fitted = useMemo(() => guideFit(plan, saved, view), [plan, saved, view])
  const fit = drag?.fit ?? fitted
  const pose = drag?.pose ?? saved
  const model = useMemo(() => posedModel(fit, pose), [fit, pose])

  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) return
    const image = new ImageData(SIZE, SIZE)
    image.data.set(guideRgba(partMask(fit, model, SIZE, SIZE), null))
    context.putImageData(image, 0, 0)
  }, [fit, model])

  const aim = (reach: Reach, x: number, y: number) =>
    reach.aim(reach.origin.clone().addScaledVector(projection.r, x).addScaledVector(projection.u, -y))
  const apply = (next: MannequinPose): void => {
    if (next === saved) return
    const nextAngles = readArmAngles(next)
    if (Object.entries(nextAngles).some(([key, value]) => value !== (saved[key] ?? 0))) onChange({ base, angles: nextAngles })
  }
  return <>
    <canvas ref={canvas} width={SIZE} height={SIZE} className="body-thumb" data-plan="humanoid@latest" role="img" aria-label={`${label} 몸 틀 모양`} />
    {ARM_ENDS.map(hand => {
      const at = reachPosition(model, { part: hand, at: 'tip' })
      if (!at) return null
      const point = toScreen(fit, projection, at)
      return <button key={hand} type="button" className="new-arm-handle mq-reach-handle"
        aria-label={hand === 'hand_l' ? '왼팔 끝 끌기' : '오른팔 끝 끌기'}
        data-stopped={drag?.hand === hand && drag.stopped} disabled={disabled}
        style={{ left: `${point.x / SIZE * 100}%`, top: `${point.y / SIZE * 100}%` }}
        onPointerDown={event => {
          if (event.button !== 0 || drag || !canvas.current) return
          const reach = createMannequinReach(fit, pose, { part: hand, at: 'tip' })
          if (!reach) return
          event.currentTarget.focus()
          event.currentTarget.setPointerCapture(event.pointerId)
          setDrag({ hand, id: event.pointerId, x: event.clientX, y: event.clientY, fit, reach, pose,
            pixelsPerUnit: canvas.current.getBoundingClientRect().width * fit.scale / SIZE, stopped: false })
        }}
        onPointerMove={event => {
          if (!drag || event.pointerId !== drag.id) return
          const { pose, stopped } = aim(drag.reach, (event.clientX - drag.x) / drag.pixelsPerUnit, (event.clientY - drag.y) / drag.pixelsPerUnit)
          setDrag({ ...drag, pose, stopped })
        }}
        onPointerUp={event => {
          if (!drag || event.pointerId !== drag.id) return
          apply(aim(drag.reach, (event.clientX - drag.x) / drag.pixelsPerUnit, (event.clientY - drag.y) / drag.pixelsPerUnit).pose)
          setDrag(undefined)
        }}
        onLostPointerCapture={() => setDrag(undefined)}
        onKeyDown={event => {
          if (event.key === 'Escape' && drag) {
            event.preventDefault()
            event.stopPropagation()
            setDrag(undefined)
            return
          }
          const step = event.shiftKey ? 0.07 : 0.025
          const keys: Record<string, [number, number]> = {
            ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
          }
          const delta = keys[event.key]
          if (!delta || drag) return
          event.preventDefault()
          const reach = createMannequinReach(fit, pose, { part: hand, at: 'tip' })
          if (reach) apply(aim(reach, ...delta).pose)
        }} />
    })}
  </>
}
