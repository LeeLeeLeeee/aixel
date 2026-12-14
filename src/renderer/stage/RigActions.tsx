import { useEffect, useRef, useState } from 'react'
import { partLabel } from '../../core/methods/pixel/rigNames'
import { bodyPartNames } from '../../shared/bodyWords'
import { WEAPON_POSES } from '../../shared/kinds'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { settingByKey } from '../../shared/checkSettings'
import type { RigRunJob, RunView } from '../../shared/runs'
import type { StageGraph, StageResult, StageTarget, StageView } from '../../shared/stages'
import { RunLoginHelp } from '../common/RunLoginHelp'
import { RunChoiceFields, saveTool, type useRunChoice } from '../common/RunChoice'
import { AiNote, cleanAiNote } from './AiNote'
import { RigQualityCard } from './Cards'
import type { useCheckSettings } from './CheckSettings'
import type { StageTraits } from './stageModel'
import type { StageChecks } from './useStageChecks'
import { isEnded, runLockWhy, workerLabel, workerScope } from './words'

/**
 * The rig stages' own actions beside the checks: the other model's review (06 부위, 07 방향, 06 자세) or, with it off,
 * 07's checks without a model; 06's 가려진 곳 그리기, 이 부위만 다시 and 넘기기 on a picked look row; 부위로 몸 틀 초안
 * (M12d); and 05's AI joints for a 직접 구성 body. `cards` holds their buttons; the joints go up to 「할 일」 too.
 */
export function useRigActions({
  stage, graph, traits, stages, runs, target, pickedWorker, once, busy, going, waiting, checks, checkSettings,
  setMessage, applyStage, onGraphChanged, onStage, onOpenBody, onEditor = null, onPartHover
}: {
  stage: StageView
  graph: StageGraph
  traits: StageTraits
  stages: StageView[]
  runs: RunView[]
  target: StageTarget
  pickedWorker: ReturnType<typeof useRunChoice>
  once: (job: () => Promise<void>) => Promise<void>
  busy: boolean
  going: boolean
  waiting: boolean
  checks: StageChecks
  checkSettings: ReturnType<typeof useCheckSettings>
  setMessage: (message: string | null) => void
  applyStage: (result: StageResult, on: string) => void
  onGraphChanged: () => void
  onStage: (stageId: string) => void
  onOpenBody: (id: string, stageId: string) => void
  onPartHover: (id: string | null) => void
  /** Opens the editor showing the selected hidden part; null when the stage is not editable. */
  onEditor?: ((hiddenPartId: string | null) => void) | null
}) {
  // U5 뒤 사용성 20: the parts to draw are picked by name; the run still gets their ids.
  const [hiddenParts, setHiddenParts] = useState<string[]>([])
  const [request, setRequest] = useState<{ job: 'draw-hidden' | 'fix-look'; hash: string; checkId?: string } | null>(null)
  const [passReason, setPassReason] = useState('')
  // 06 자세: the model that drew the poses (the first run, or a later 정한 컷만 다시 or 처음부터 다시) may not review them.
  const posesStage = stage.kindPanel?.panel === 'poses'
  const names = bodyPartNames(stage.body)
  const drawn = runs.filter((item) => item.target.stageId === stage.def.id && item.task.kind !== 'check' &&
    item.worker.type === 'cli' && item.decision === 'accepted').sort((a, b) => b.number - a.number)
  const reviewer = traits.directions || traits.parts ? drawn[0]?.worker
    : posesStage ? (drawn.find((item) => item.task.kind === 'redo' && (item.task.redo.kind === 'cuts' || item.task.redo.kind === 'restart')) ??
        drawn.filter((item) => item.task.kind === 'stage').at(-1))?.worker
      : undefined
  // The other model's review (06 부위 검토, 07 방향 검토) runs as a check; when it fails, why stays beside its button.
  const reviewRun = runs.filter((item) => item.target.stageId === stage.def.id && item.task.kind === 'check' && item.worker.type === 'cli')
    .sort((a, b) => b.number - a.number)[0] ?? null
  const reviewFailed = reviewRun?.state === 'failed'
    ? `실행 ${reviewRun.number} 검토 실패 · ${reviewRun.failure?.reason ?? '까닭을 남기지 않았습니다.'}${reviewRun.failure?.detail ? ` · ${reviewRun.failure.detail}` : ''}`
    : null
  const pickedTool = pickedWorker.choice.tool
  // agy does not review: with agy picked, the review goes to the model that did not draw (Codex unless Codex drew).
  const reviewTool = pickedTool === 'agy' ? reviewer?.type === 'cli' && reviewer.choice.tool === 'codex' ? 'claude' : 'codex'
    : reviewer?.type === 'cli' && reviewer.choice.tool === pickedTool
    ? pickedTool === 'claude' ? 'codex' : 'claude'
    : pickedTool
  // The account and model picked here belong to the picked tool; the other model reviews with its own CLI defaults.
  const reviewChoice = reviewTool === pickedTool ? pickedWorker.choice : { tool: reviewTool, account: null, model: null, effort: null }
  const pickedLook = checks.chosen?.check.id.startsWith('look-') && checks.chosen.check.amount !== '지난 결과' ? checks.chosen.check : null
  const partsToDraw = hiddenParts.filter((id) => stage.partIds?.includes(id))
  // Each 06 action keeps one line under it: why it is off, otherwise what it does (the line never comes and goes).
  const rigBusyWhy = runLockWhy(going, waiting, '단계') ?? (busy ? '처리하는 중입니다…' : null)
  const poseFinish = stage.kindPanel?.finish?.kind === 'poses' ? stage.kindPanel.finish : null
  const poseLookWhy = rigBusyWhy ?? (!poseFinish || WEAPON_POSES.some((pose) => !poseFinish.poses[pose].grip || !poseFinish.poses[pose].tip)
    ? '네 자세에 잡는 점과 끝점을 모두 찍은 뒤 검토를 요청할 수 있습니다' : null)
  const drawWhy = rigBusyWhy ?? (!partsToDraw.length ? '그릴 부위를 골라 주세요' : partsToDraw.length > 9 ? '한 번에 9개 부위까지 그릴 수 있습니다' : null)
  const lookPart = pickedLook?.text.split(' · ')[0] ?? ''
  // M19 (review 5): the AI review is what 「다른 모델의 검토」 and 「방향 그림」 turn off; the app's own checks still run.
  // Read from the asset's setting, not the stage's checksOff: that lists only rows the stage left out, none before a review.
  const reviewKey = traits.parts ? 'look' : traits.directions ? 'directions' : null
  const reviewOffWhy = reviewKey && checkSettings.view?.off.includes(reviewKey)
    ? `${settingByKey(reviewKey)?.label ?? reviewKey} 검사를 꺼 두어 요청하지 않습니다. 위 「검사」에서 켜면 요청할 수 있습니다` : null
  // Until the setting is read the review may be off: hold the button (M19b review 1).
  const reviewReadWhy = reviewKey && !checkSettings.view
    ? checkSettings.error ? `검사 설정을 읽지 못해 요청하지 않습니다: ${checkSettings.error}` : '검사 설정 읽는 중입니다…' : null
  const reviewWhy = rigBusyWhy ?? reviewOffWhy ?? reviewReadWhy
  const fixWhy = rigBusyWhy ?? reviewOffWhy ?? reviewReadWhy
  const currentRequest = request && request.hash === stage.draft?.documentHash
    && (request.job === 'draw-hidden' || pickedLook?.id === request.checkId && !reviewOffWhy) ? request : null
  const requestWhy = pickedWorker.why ?? (currentRequest?.job === 'draw-hidden' ? drawWhy : fixWhy)
  // M19c review 1: 07 has no 다시 검사, so with its AI review off the review's place runs the app's own direction checks
  // (size, floor, palette) without a model.
  const directionRecheck = traits.directions && reviewOffWhy !== null
  const directionRecheckWhy = rigBusyWhy ?? (checks.checking ? '검사하는 중입니다…' : null)
  const directionRecheckFailed = !checks.checking && checks.checkRun?.state === 'failed'
    ? `실행 ${checks.checkRun.number} 검사 실패 · ${checks.checkRun.failure?.reason ?? '까닭을 남기지 않았습니다.'}` : null
  const passWhy = rigBusyWhy ?? (!passReason.trim() ? '넘어가는 까닭을 적어 주세요' : null)
  // M12d (design-m12d 1-3): 「부위로 몸 틀 초안 만들기」 runs on the confirmed 06 and edits the character's 몸 틀 only.
  // 2판 2-12: a character jointed from the 모형 makes its 몸 틀 in the 모형 editor; with no draft the card would be a dead end.
  const partsBody = traits.parts && !(graph.partsBody?.fromModel && !graph.partsBody.plan) ? graph.partsBody ?? null : null
  const bodyRun = runs.filter((item) => item.target.stageId === stage.def.id && item.task.kind === 'body').sort((a, b) => b.number - a.number)[0] ?? null
  const bodyGoing = bodyRun !== null && !isEnded(bodyRun)
  const bodyEnded = bodyRun && isEnded(bodyRun) ? `${bodyRun.runId}:${bodyRun.state}` : null
  const graphChanged = useRef(onGraphChanged)
  graphChanged.current = onGraphChanged
  // The draft's line is read again once the run ends (the run changes the library plan, not this stage).
  useEffect(() => {
    if (bodyEnded) graphChanged.current()
  }, [bodyEnded])
  const bodyWhy = partsBody?.why ?? (bodyGoing ? `AI가 부위 ${partsBody?.parts ?? 0}개를 읽고 몸 틀 초안을 만드는 중입니다`
    : busy ? '처리하는 중입니다…' : pickedWorker.why)
  const bodyFailed = bodyRun && (bodyRun.state === 'failed' || bodyRun.state === 'canceled')
    ? `실행 ${bodyRun.number} ${bodyRun.state === 'failed' ? '실패' : '취소'} · ${bodyRun.failure?.reason ?? bodyRun.cancelReason ?? '까닭을 남기지 않았습니다.'}` : null
  const runBody = async (): Promise<void> => {
    if (bodyWhy) return
    await once(async () => {
      saveTool(pickedTool)
      const started = await window.aixelRuns.startRun({
        target, task: { kind: 'body' }, worker: { type: 'cli', choice: pickedWorker.choice }, seenDraftHash: stage.draft?.documentHash ?? null
      })
      setMessage(started.ok ? started.message : started.error)
    })
  }
  // M12d 이어서: a 직접 구성 05 is jointed by AI (`rig_set_skeleton`); 05 runs the app's script, so the card picks the AI.
  const jointsRun = traits.aiJoints ? runs.filter((item) => item.target.stageId === stage.def.id && item.worker.type === 'cli').sort((a, b) => b.number - a.number)[0] ?? null : null
  const jointsWhy = !traits.aiJoints ? null : !stage.draft ? '먼저 「실행」으로 관절 작업본을 만든 뒤 AI로 관절을 놓습니다'
    : jointsRun && !isEnded(jointsRun) ? 'AI가 손질 그림을 보고 관절을 놓는 중입니다' : busy ? '처리하는 중입니다…' : pickedWorker.why
  const runJoints = async (): Promise<void> => {
    if (!stage.draft || jointsWhy) return
    const seenDraftHash = stage.draft.documentHash
    await once(async () => {
      saveTool(pickedTool)
      const started = await window.aixelRuns.startRun({
        target, task: { kind: 'stage' }, worker: { type: 'cli', choice: pickedWorker.choice }, seenDraftHash
      })
      setMessage(started.ok ? started.message : started.error)
    })
  }
  const runRigJob = async (rig: RigRunJob): Promise<void> => {
    if (!stage.draft || requestWhy) return
    const seenDraftHash = stage.draft.documentHash
    await once(async () => {
      saveTool(pickedTool)
      const started = await window.aixelRuns.startRun({
        target, task: { kind: 'stage', rig }, worker: { type: 'cli', choice: pickedWorker.choice }, seenDraftHash
      })
      if (started.ok) setRequest(null)
      setMessage(started.ok ? started.message : started.error)
    })
  }
  const chooseRequest = (job: 'draw-hidden' | 'fix-look'): void => {
    if (!stage.draft) return
    setRequest({ job, hash: stage.draft.documentHash, checkId: pickedLook?.id })
  }
  // W56b: 05's 「무기」 row (only on a character with a held item or one named in the request) and its one button.
  const weaponRow = traits.joints && stage.draft ? stage.checks?.checks.find(({ id }) => id === 'weapon') ?? null : null
  const setWeapon = async (add: boolean): Promise<void> => {
    if (!stage.draft || rigBusyWhy) return
    const documentHash = stage.draft.documentHash
    await once(async () => applyStage(await window.aixelStages.setRigWeapon(target, { documentHash, add }), stage.def.id))
  }
  const passLook = async (): Promise<void> => {
    if (!stage.draft || !pickedLook) return
    const documentHash = stage.draft.documentHash
    const checkId = pickedLook.id
    await once(async () => {
      const result = await window.aixelStages.passRigLook(target, { documentHash, checkId, reason: passReason })
      applyStage(result, stage.def.id)
      if (result.ok) {
        checks.select(null)
        setPassReason('')
      }
    })
  }

  const cards = (
    <>
      {posesStage && stage.draft ? (
        <div className="rig-actions">
          <button type="button" className="btn btn-sm" disabled={poseLookWhy !== null} onClick={() => void checks.runCheck(reviewChoice)}>
            자세 검토 요청 · {workerLabel({ type: 'cli', choice: { tool: reviewTool, account: null, model: null, effort: null } })}
          </button>
          <p tabIndex={reviewFailed ? 0 : undefined} className={!poseLookWhy && reviewFailed ? 'hint hint-warn stage-review-status' : 'hint stage-review-status'}>{poseLookWhy ?? reviewFailed ?? '그리지 않은 다른 모델이 네 자세의 그림과 점만 보고 판단합니다'}</p>
          <div className="stage-review-login">{reviewRun && <RunLoginHelp key={reviewRun.runId} run={reviewRun} />}</div>
          {reviewRun?.state === 'done' && reviewRun.message ? (
            <section className="card pose-review">
              <h3>자세 검토 답 · 실행 {reviewRun.number}</h3>
              <div className="pose-review-text"><AiNote text={cleanAiNote(reviewRun.message)} /></div>
            </section>
          ) : null}
        </div>
      ) : null}
      {directionRecheck && stage.draft ? (
        <div className="rig-actions">
          <button type="button" className="btn btn-sm" disabled={directionRecheckWhy !== null} onClick={() => void checks.runCheck()}>방향 다시 검사 · AI 없이</button>
          <p className={!directionRecheckWhy && directionRecheckFailed ? 'hint hint-warn stage-review-status' : 'hint stage-review-status'}>
            {directionRecheckWhy ?? directionRecheckFailed ?? '방향 그림 AI 검토를 꺼 두어, 모델 없이 앱의 방향 그림 검사만 돌립니다'}
          </p>
          <div className="stage-review-login" />
        </div>
      ) : (traits.parts || traits.directions) && stage.draft ? (
        <div className="rig-actions">
          <button type="button" className="btn btn-sm" disabled={reviewWhy !== null} onClick={() => void checks.runCheck(reviewChoice)}>
            {traits.parts ? '부위 검토 요청' : '방향 검토 요청'} · {workerLabel({ type: 'cli', choice: { tool: reviewTool, account: null, model: null, effort: null } })}
          </button>
          <p tabIndex={reviewFailed ? 0 : undefined} className={!reviewWhy && reviewFailed ? 'hint hint-warn stage-review-status' : 'hint stage-review-status'}>{reviewWhy ?? reviewFailed ?? '다른 모델이 그림만 보고 판단합니다'}</p>
          <div className="stage-review-login">{reviewRun && <RunLoginHelp key={reviewRun.runId} run={reviewRun} />}</div>
        </div>
      ) : null}
      {(traits.parts || traits.directionParts || traits.joints) && stage.draft ? (
        <RigQualityCard stage={stage} model={stages.some((s) => s.def.id === MANNEQUIN_STAGE)} onModel={() => onStage(MANNEQUIN_STAGE)} />
      ) : null}
      {weaponRow ? (
        <section className="card rig-actions" aria-label="무기">
          <h3>무기</h3>
          <p className="hint">{weaponRow.text}</p>
          <button type="button" className="btn btn-sm" disabled={rigBusyWhy !== null} onClick={() => void setWeapon(!weaponRow.ok)}>
            {weaponRow.ok ? '무기 빼기' : '무기 더하기'}
          </button>
          <p className="hint">{rigBusyWhy ?? (weaponRow.ok ? '무기 뼈와 무기 끝을 지우고 손 끝 칸을 되살립니다. 든 물건은 부위 단계에서 손 부위에 붙습니다'
            : '손 끝에 무기 뼈를 만듭니다. 든 물건을 찾았으면 그 끝에, 못 찾았으면 손 아래로 둡니다')}</p>
        </section>
      ) : null}
      {traits.parts && stage.draft ? (
        <section className="card rig-actions">
          <div className="field-label" id="hidden-parts">가려진 곳을 그릴 부위</div>
          <div className="pill-row hidden-parts" role="group" aria-labelledby="hidden-parts">
            {(stage.partIds ?? []).map((id) => {
              const color = stage.partGuide?.find((part) => part.id === id)?.color
              return (
                <button key={id} type="button" className="pill" aria-pressed={hiddenParts.includes(id)}
                  onPointerEnter={() => onPartHover(id)} onPointerLeave={() => onPartHover(null)}
                  onFocus={() => onPartHover(id)} onBlur={() => onPartHover(null)}
                  onClick={() => {
                    setRequest(null)
                    setHiddenParts((list) => list.includes(id) ? list.filter((item) => item !== id) : [...list, id])
                  }}>
                  {color ? <span aria-hidden="true" className="part-guide-dot" style={{ backgroundColor: color }} /> : null}
                  {partLabel(id, names)}
                </button>
              )
            })}
          </div>
          <button type="button" className="btn btn-sm" disabled={drawWhy !== null}
            aria-pressed={currentRequest?.job === 'draw-hidden'} onClick={() => chooseRequest('draw-hidden')}>가려진 곳 그리기</button>
          <p className="hint">{drawWhy ?? `부위 ${partsToDraw.length}개의 가려진 곳을 AI가 이어 그립니다`}</p>
          {/* W66 T2-b: the stage picture shows the parts together, so a hidden range is seen in the editor's 가려진 곳 보기. */}
          {onEditor ? (
            <button type="button" className="btn btn-sm" onClick={() => onEditor(partsToDraw.at(-1) ?? null)}>
              편집기에서 가려진 곳 보기
            </button>
          ) : null}
          {pickedLook ? (
            <>
              <button type="button" className="btn btn-sm" disabled={fixWhy !== null}
                aria-pressed={currentRequest?.job === 'fix-look'} onClick={() => chooseRequest('fix-look')}>이 부위만 다시</button>
              <p className="hint">{fixWhy ?? `「${partLabel(lookPart, names)}」 부위만 AI가 다시 그립니다`}</p>
              <label htmlFor="pass-rig-look">지적을 넘어가는 까닭</label>
              <input id="pass-rig-look" value={passReason} maxLength={400} onChange={(event) => setPassReason(event.target.value)} />
              <button type="button" className="btn btn-sm" disabled={passWhy !== null} onClick={() => void passLook()}>넘기기</button>
              <p className="hint">{passWhy ?? '지적과 까닭을 기록하고 넘어갑니다'}</p>
            </>
          ) : null}
          {currentRequest ? (
            <fieldset aria-label="부위 AI 요청 확인">
              <legend>{currentRequest.job === 'draw-hidden' ? '가려진 곳 그리기' : '검토 지적 고치기'} 요청 확인</legend>
              <p className="hint">{(currentRequest.job === 'draw-hidden' ? partsToDraw : [lookPart]).map((id) => partLabel(id, names)).join(', ')}</p>
              <RunChoiceFields pick={pickedWorker} />
              <p className="hint">{workerScope({ type: 'cli', choice: pickedWorker.choice })}</p>
              <div className="run-actions">
                <button type="button" className="btn" disabled={requestWhy !== null}
                  onClick={() => void runRigJob({ job: currentRequest.job, parts: currentRequest.job === 'draw-hidden' ? partsToDraw : [lookPart] })}>
                  {workerLabel({ type: 'cli', choice: pickedWorker.choice })}에 요청 보내기
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setRequest(null)}>취소</button>
              </div>
              {requestWhy ? <p className="hint hint-warn">{requestWhy}</p> : null}
            </fieldset>
          ) : null}
        </section>
      ) : null}
      {partsBody ? (
        <section className="card rig-actions" aria-label="부위로 몸 틀">
          {/* 06 runs the app's script, so the stage card shows no AI choice: the body run picks its AI here. */}
          <RunChoiceFields pick={pickedWorker} />
          <div>
            <button type="button" className="btn btn-sm" disabled={bodyWhy !== null} onClick={() => void runBody()}>부위로 몸 틀 초안 만들기</button>
            {' '}
            <button type="button" className="btn btn-sm" disabled={!partsBody.plan || bodyGoing}
              onClick={() => partsBody.plan && onOpenBody(partsBody.plan.id, stage.def.id)}>몸 틀 열기</button>
          </div>
          <p className={!bodyWhy && bodyFailed ? 'hint hint-warn' : 'hint'} role="status">{bodyWhy ?? bodyFailed ?? '이 캐릭터 그림에 맞춘 몸 틀을 새로 만듭니다(꼬리, 무기 같은 부위 포함)'}</p>
          <p className="hint">{partsBody.plan ? `${partsBody.plan.label} · ${partsBody.plan.summary}` : '아직 몸 틀 초안이 없습니다'}</p>
        </section>
      ) : null}
    </>
  )
  return {
    /** Why the rig actions (and the stage's other edits beside them) wait now, or null. */
    busyWhy: rigBusyWhy,
    jointsRun, jointsWhy, runJoints,
    /** Picking another check row starts the 넘기기 reason again. */
    clearPass: () => {
      setPassReason('')
      setRequest((previous) => previous?.job === 'fix-look' ? null : previous)
    },
    cards
  }
}
