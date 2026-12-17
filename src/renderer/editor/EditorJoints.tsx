import { useEffect, useMemo, useState } from 'react'
import type { EditorRigJoint, EditorTarget } from '../../shared/editor'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { MannequinEditorView } from '../../shared/mannequinEditor'
import { guideRgba, partMask, posedModel } from '../../shared/mannequinModel'
import { bodyPlanFor, readBodyPlan, registerBodyPlans } from '../../shared/bodyPlan'
import { WorkspaceTimeline } from '../workspace/timeline/WorkspaceTimeline'

export function JointTimeline({ joints, picked, frameId, docHash, onPick }: {
  joints: EditorRigJoint[]; picked: EditorRigJoint | null; frameId: string; docHash: string; onPick: (joint: EditorRigJoint) => void
}): React.JSX.Element {
  const idOf = (joint: EditorRigJoint): string => `${joint.kind}:${joint.name}`
  return <WorkspaceTimeline axis={{ kind: 'columns', columns: [{ id: frameId, label: '한 장' }] }}
    rows={joints.map((joint) => ({ id: idOf(joint), name: joint.label }))}
    selection={{ rowId: picked && idOf(picked), cutId: frameId }} draftHash={docHash}
    playback={{ playing: false, sceneMs: 0, speed: 1, repeat: false, canPlay: false,
      toggle: () => undefined, setSpeed: () => undefined, setRepeat: () => undefined }}
    onCommand={(command) => {
      if (command.type !== 'selectRow' && command.type !== 'selectCell') return
      const joint = joints.find((item) => idOf(item) === command.rowId)
      if (joint) onPick(joint)
    }} />
}

export function useJointModel(target: EditorTarget, enabled: boolean, width: number | undefined, height: number | undefined): {
  model: MannequinEditorView | null; picture: string | undefined
} {
  const [model, setModel] = useState<MannequinEditorView | null>(null)
  useEffect(() => {
    if (!enabled) return
    let current = true
    const read = (): void => {
      void window.aixelMannequin.open({ ...target, stageId: MANNEQUIN_STAGE }).then((reply) => {
        if (!current) return
        if (reply.ok) setModel(reply.value)
        else setModel(null)
      }, () => { if (current) setModel(null) })
    }
    read()
    const off = window.aixelStages.onStageChanged((stage) => {
      if (stage.assetId === target.assetId && stage.def.id === MANNEQUIN_STAGE) read()
    })
    return () => { current = false; off() }
  }, [target, enabled])
  const picture = useMemo(() => {
    if (!enabled || !model || !width || !height || model.canvas.width !== width || model.canvas.height !== height) return
    // The model editor supplies the exact version of a custom mannequin with the fitted pose.
    try {
      registerBodyPlans(model.plan.documents.map((doc) => readBodyPlan(doc, '마네킹')))
      bodyPlanFor(model.fit)
    } catch {
      return
    }
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return
    const image = context.createImageData(width, height)
    image.data.set(guideRgba(partMask(model.fit, posedModel(model.fit), width, height), null))
    context.putImageData(image, 0, 0)
    return canvas.toDataURL()
  }, [enabled, model, width, height])
  return { model, picture }
}
