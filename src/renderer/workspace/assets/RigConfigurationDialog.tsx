import { useEffect, useRef, useState } from 'react'
import { rigForPlan } from '../../../shared/bodyPlan'
import { characterViewpoint } from '../../../shared/mannequin'
import { isArmPose, POSE_LABELS, type ArmInitialPose, type InitialPose, type PoseChoice } from '../../../shared/initialPose'
import type { RigBody, RigConfigurationChange, RigConfigurationView } from '../../../shared/stageSetup'
import { useBodyPlans } from '../../library/bodyPlans'

const rigLabels: Record<RigBody, string> = { biped: '사람형', quadruped: '네발', custom: '직접 구성' }

export function RigConfigurationDialog({ root, assetId, close, changed }: {
  root: string; assetId: string; close: () => void; changed: (stageId: string) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [view, setView] = useState<RigConfigurationView | null>(null)
  const [mode, setMode] = useState('new')
  const [rig, setRig] = useState<RigBody>('biped')
  const [planId, setPlanId] = useState('')
  const [pose, setPose] = useState<PoseChoice | 'arms'>('t')
  const [armPose, setArmPose] = useState<ArmInitialPose>()
  const [description, setDescription] = useState('')
  const [reuse, setReuse] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const plans = useBodyPlans(root, 0)
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    let reading = true
    void window.aixelStageSetup.listRigConfigurations({ root, assetId }).then(result => {
      if (!reading) return
      if (!result.ok) return setError(result.error)
      setView(result.view)
      const current = result.view.configurations.find(config => config.number === result.view.active)
      if (current?.partRig) setRig(current.partRig)
      if (current?.bodyPlan) setPlanId(current.bodyPlan.id)
      const initial = current?.initialPose
      const side = result.view.camera === 'side'
      if (typeof initial === 'string') setPose(initial === 'stride' && !side ? 't' : initial)
      else if (side) setPose('stride')
      if (isArmPose(initial)) {
        setArmPose(initial)
        setPose('arms')
      } else if (initial && typeof initial === 'object') {
        setPose('custom')
        setDescription(initial.description)
      }
    }, (cause: unknown) => { if (reading) setError(String(cause)) })
    return () => { reading = false }
  }, [root, assetId])

  const confirmedPlans = plans.list?.items.filter(item => item.confirmed && rigForPlan(item.id) === 'custom') ?? []
  const plan = confirmedPlans.find(item => item.id === planId)
  const canReuse = !!view?.basis && characterViewpoint({ camera: view.camera }, { partRig: rig }).base === view.basis
  const reuseBasis = canReuse && reuse
  const save = async (): Promise<void> => {
    if (!view) return
    const initialPose: InitialPose = rig !== 'biped' || pose === 'custom' ? { description }
      : pose === 'arms' ? armPose ?? 'down' : pose
    const bodyPlan = rig === 'custom' && plan?.version ? { id: plan.id, version: plan.version } : undefined
    const change: RigConfigurationChange = mode === 'new'
      ? { expected: view.active, expectedRevision: view.revision, body: { partRig: rig, bodyPlan }, initialPose, reuseBasis }
      : { expected: view.active, expectedRevision: view.revision, restore: Number(mode) }
    setError('')
    setSaving(true)
    try {
      const result = await window.aixelStageSetup.switchRigConfiguration({ root, assetId }, change)
      if (!result.ok) return setError(result.error)
      changed(result.stageId)
    } catch (cause) {
      setError(String(cause))
    } finally {
      setSaving(false)
    }
  }

  return <dialog ref={dialog} className="card pixel-size-dialog" aria-label="몸 종류·시작 자세 바꾸기" onCancel={event => {
    event.preventDefault()
    if (!saving) close()
  }}>
    <h2>몸 종류·시작 자세 바꾸기</h2>
    {view && <fieldset disabled={saving}>
      <legend>쓸 설정 · 현재 {view.active}번</legend>
      <label>설정 <select aria-label="설정" value={mode} onChange={event => setMode(event.target.value)}>
        <option value="new">새 설정으로 시작</option>
        {view.configurations.filter(config => config.number !== view.active).map(config =>
          <option key={config.number} value={config.number}>{config.number}번 설정 · {config.partRig ? rigLabels[config.partRig] : '몸 틀 없음'}{config.initialPose && ` · ${typeof config.initialPose === 'string' ? POSE_LABELS[config.initialPose] : isArmPose(config.initialPose) ? '끌어 정한 팔 자세' : config.initialPose.description}`}</option>)}
      </select></label>
      {mode === 'new' && <>
        <label>몸 종류 <select value={rig} onChange={event => setRig(event.target.value as RigBody)}>
          {Object.entries(rigLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        {rig === 'custom' && <label>몸 틀 <select value={planId} onChange={event => setPlanId(event.target.value)}>
          <option value="">확정한 몸 틀 고르기</option>
          {confirmedPlans.map(item => <option key={item.id} value={item.id}>{item.confirmed?.label}</option>)}
        </select></label>}
        {rig === 'biped' && <label>시작 자세 <select value={pose} onChange={event => setPose(event.target.value as PoseChoice | 'arms')}>
          {armPose && <option value="arms">끌어 정한 팔 자세</option>}
          {view.camera === 'side' && <option value="stride">{POSE_LABELS.stride}</option>}
          <option value="t">팔 벌리기</option><option value="down">팔 내리기</option><option value="custom">직접 설명</option>
        </select></label>}
        {(rig !== 'biped' || pose === 'custom') && <label>시작 자세 설명 <input value={description} onChange={event => setDescription(event.target.value)} /></label>}
        {canReuse && <label><input type="checkbox" checked={reuse} onChange={event => setReuse(event.target.checked)} /> 현재 기준 그림과 시안·픽셀화·정리·손질 쓰기</label>}
        {view.basis && !canReuse && <p>기존 기준 그림과 새 몸 설정의 기준 방향이 다릅니다.</p>}
        <p>{reuseBasis ? '모형부터' : '시안부터'} 새로 작업합니다. 모형·관절·부위·다른 방향·동작을 다시 만듭니다.</p>
      </>}
      <p>현재 작업본과 확정 판, 손수정, 보낸 묶음을 보존합니다. 이 창에서 이전 설정으로 돌아가 그때의 판과 작업본을 다시 쓸 수 있습니다.</p>
    </fieldset>}
    {error && <p role="alert">{error}</p>}
    <div className="pixel-size-actions">
      <button type="button" className="btn" disabled={saving} onClick={close}>취소</button>
      <button type="button" className="btn btn-primary" disabled={saving || !view || mode === 'new' && rig === 'custom' && !plan} onClick={() => void save()}>
        {mode === 'new' ? '새 설정으로 바꾸기' : '이전 설정으로 돌아가기'}
      </button>
    </div>
  </dialog>
}
