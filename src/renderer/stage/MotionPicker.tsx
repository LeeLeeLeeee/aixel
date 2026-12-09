/**
 * M11d-2 「동작 고르기」 (design v4 6-2, 6-3, 6-6, 리뷰 8): at the top of the character's motion screen, pick a 동작 틀
 * or a confirmed library motion, see this character's 모형 play it (fixed boxes, one 1× guide per drawn direction),
 * slide a template's values, try one cut, and build it on every drawn direction with one press.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { samePlan } from '../../shared/bodyPlan'
import { motionForBody, motionGround, motionPose } from '../../shared/bodyMotion'
import { guideRgba, partMask, posedModel } from '../../shared/mannequinModel'
import { motionLength, type MotionDoc } from '../../shared/mannequinMotion'
import {
  basisOf, clampValue, defaultValues, followsValues, matchedParts, templateMotion, templatesFor, type MotionTemplate
} from '../../shared/motionTemplates'
import type { MotionSummary, PickInfo, PickStep, PickTry } from '../../shared/motions'
import { DIRECTION_WORDS, type Direction } from '../../shared/rig'
import type { RunView } from '../../shared/runs'
import { RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { runAccountText, runLoginText } from '../common/runLogin'
import { useStageSettings } from '../common/StageSettings'

type Choice = { kind: 'template'; id: string } | { kind: 'library'; id: string }

interface Card {
  choice: Choice
  title: string
  kind: string
  doc: MotionDoc
  parts: { match: number; total: number }
  problem?: string
  template: MotionTemplate | null
}

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
const sameChoice = (a: Choice | null, b: Choice): boolean => !!a && a.kind === b.kind && a.id === b.id
const seconds = (ms: number): string => `${(ms / 1000).toFixed(2).replace(/\.?0+$/, '')}초`

/** The name a motion gets here: its own name, numbered when the character has one already. */
function freeName(base: string, motions: MotionSummary[]): string {
  const used = new Set(motions.map(({ name }) => name.toLowerCase()))
  let name = base.slice(0, 80)
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 80 - ` ${n}`.length)} ${n}`
  return name
}

function drawGuide(canvas: HTMLCanvasElement | null, fit: PickInfo['directions'][number]['fit'], doc: MotionDoc | null, cut: number, ground: 'floor' | 'none' | undefined, size: { width: number; height: number }): void {
  if (!canvas) return
  const pose = doc ? motionPose(fit, doc, cut) : fit.rest
  const mask = partMask(fit, posedModel(fit, pose, ground), size.width, size.height)
  const rgba = guideRgba(mask, null)
  canvas.width = size.width
  canvas.height = size.height
  const image = new ImageData(size.width, size.height)
  image.data.set(rgba)
  canvas.getContext('2d')?.putImageData(image, 0, 0)
}

const STEP_WORDS: Record<PickStep['state'], string> = { built: '지음', waiting: '짓기 전', queued: '대기 중', running: '짓는 중', stopped: '멈춤' }

export function MotionPicker({ root, assetId, pick, motions, runs, onStage, onOpen, onOpenDoc, onChanged }: {
  root: string
  assetId: string
  pick: PickInfo
  motions: MotionSummary[]
  runs: RunView[]
  onStage: (stageId: string) => void
  onOpen: (stageId: string) => void
  onOpenDoc: (id: string) => void
  onChanged: () => void
}): React.JSX.Element {
  const { fit, canvas } = pick
  const templates = useMemo(() => (fit ? templatesFor(fit) : []), [fit])
  const [choice, setChoice] = useState<Choice | null>(null)
  const [values, setValues] = useState<Record<string, Record<string, number>>>({})
  const [nameOverride, setNameOverride] = useState<string | null>(null)
  const [cutIndex, setCutIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [skipCutCleanup, setSkipCutCleanup] = useState(false)
  const [dirIndex, setDirIndex] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [tried, setTried] = useState<(PickTry & { label: string }) | null>(null)
  const runChoice = useRunChoice()

  const cards: Card[] = useMemo(() => {
    if (!fit) return []
    const basis = basisOf(fit)
    return [
      ...templates.map((template): Card => {
        const doc = templateMotion(template, values[template.id] ?? defaultValues(template), basis)
        return { choice: { kind: 'template', id: template.id }, title: template.label, kind: `동작 틀 v${template.version}`, doc, parts: matchedParts(doc, fit), template }
      }),
      ...pick.options.map((option): Card => ({
        choice: { kind: 'library', id: option.id }, title: option.name, kind: `내 동작 v${option.version}${option.fromTemplate ? ' · 동작 틀 값' : ''}`,
        doc: option.doc, parts: option.parts, problem: option.problem, template: null
      }))
    ]
  }, [fit, templates, values, pick.options])
  const card = cards.find((c) => sameChoice(choice, c.choice)) ?? cards[0] ?? null
  const doc = card?.doc ?? null
  const count = doc?.cuts.length ?? 0
  const cut = Math.min(cutIndex, Math.max(0, count - 1))
  const name = nameOverride ?? (card ? freeName(card.doc.name, motions) : '')
  const job = pick.jobs.find((j) => j.name.toLowerCase() === name.trim().toLowerCase()) ?? null
  const going = pick.jobs.some((j) => j.running)
  // 리뷰 1: a press of this card's motion that did not finish is gone on with by its own 「이어서 짓기」, not by this name.
  const unfinished = card ? pick.jobs.find((j) => !j.running && j.name.toLowerCase() === card.doc.name.toLowerCase() && (j.stop || j.later.length || j.steps?.some((st) => st.state !== 'built'))) ?? null : null
  const direction = pick.directions[Math.min(dirIndex, pick.directions.length - 1)] ?? null
  const parts = pick.ready.find(({ stageId }) => stageId === '06-parts')
  const dirReady = (dir: Direction | null): boolean => dir === null ? !!parts?.version : !!pick.ready.find(({ stageId }) => stageId === `08-parts-${dir}`)?.version

  // Play by each cut's own time; the boxes keep their size, so nothing on the screen moves.
  const duration = doc?.cuts[cut]?.ms
  useEffect(() => {
    if (!playing || !duration || !count) return
    const timer = setTimeout(() => setCutIndex((cut + 1) % count), duration)
    return () => clearTimeout(timer)
  }, [playing, duration, cut, count])

  const main = useRef<HTMLCanvasElement | null>(null)
  const small = useRef<(HTMLCanvasElement | null)[]>([])
  const adapted = useMemo(() => fit && doc && !card?.problem ? motionForBody(doc, fit) : null, [fit, doc, card?.problem])
  const ground = adapted && doc ? motionGround(doc) : undefined
  useEffect(() => {
    if (!canvas || !direction) return
    drawGuide(main.current, direction.fit, adapted, cut, ground, canvas)
    pick.directions.forEach((d, i) => drawGuide(small.current[i] ?? null, d.fit, adapted, cut, ground, canvas))
  }, [adapted, cut, ground, direction, pick.directions, canvas])

  // While a press goes on, its steps are read again now and then (a step can end without a run change).
  const changed = useRef(onChanged)
  changed.current = onChanged
  useEffect(() => {
    if (!going) return
    const timer = setInterval(() => changed.current(), 2000)
    return () => clearInterval(timer)
  }, [going])
  const runKey = runs.map((run) => `${run.runId}:${run.state}:${run.decision}`).join(',')
  const firstRuns = useRef(true)
  useEffect(() => {
    if (firstRuns.current) { firstRuns.current = false; return }
    changed.current()
  }, [runKey])

  const pickCard = (next: Card): void => {
    setChoice(next.choice)
    setNameOverride(null)
    setCutIndex(0)
    setTried(null)
    setStatus(null)
  }
  const setValue = (template: MotionTemplate, id: string, n: number): void => {
    const def = template.values.find((v) => v.id === id)!
    setValues({ ...values, [template.id]: { ...(values[template.id] ?? defaultValues(template)), [id]: clampValue(def, n) } })
    setTried(null)
  }
  const act = async (what: string, job: () => Promise<void>): Promise<void> => {
    setBusy(what)
    setStatus(null)
    try { await job() }
    catch (error) { setStatus(messageOf(error)) }
    finally { setBusy(null) }
  }

  // M12d 이어서: a body with no 동작 틀 (게) gets its motions from the library's default motions; say where.
  const none = '고를 동작이 없습니다. 라이브러리 「몸, 자세, 동작」에서 이 몸 틀의 기본 동작을 골라 「기본 동작에서 시작」을 누르고 판을 확정하면 여기에 나옵니다.'
  const buildWhy = pick.why ?? card?.problem ?? (busy ? `${busy} 중입니다…` : !card ? none
    : !name.trim() ? '만들 동작 이름을 적어 주세요.'
      : job?.running ? '이 동작을 짓는 중입니다.'
        : going ? '다른 동작을 짓는 중입니다. 끝난 뒤 눌러 주세요.' : runChoice.why)
  const tryWhy = card?.problem ?? (busy ? `${busy} 중입니다…` : !card ? none
    : !dirReady(direction?.dir ?? null) ? `${direction?.label ?? '이 방향'}의 ${direction?.dir ? '08' : '06'} 부위를 확정하면 지어 볼 수 있습니다.` : null)
  const travelCells = doc && fit ? Math.round(doc.travel * fit.scale * 10) / 10 : 0
  const total = doc ? motionLength(doc.cuts) : 0

  if (!fit || !canvas) {
    return (
      <section className="motion-card motion-pick" aria-label="동작 고르기">
        <h1>동작 고르기</h1>
        <p className="hint">{pick.why}</p>
        <ReadyList ready={pick.ready} onStage={onStage} />
      </section>
    )
  }
  return (
    <section className="motion-card motion-pick" aria-label="동작 고르기">
      <h1>동작 고르기</h1>
      <div className="pick-layout">
        <div className="pick-cards" role="listbox" aria-label="고를 동작">
          {cards.map((c) => {
            const on = card ? sameChoice(card.choice, c.choice) : false
            return (
              <button key={`${c.choice.kind}:${c.choice.id}`} type="button" role="option" aria-selected={on} className="btn pick-card" onClick={() => pickCard(c)}>
                <strong>{c.title}</strong>
                <span className="hint">{c.kind}</span>
                <span className="hint">
                  {c.problem ? `적용할 수 없음 · ${c.problem}` : fit && samePlan(c.doc, fit) ? '이 몸의 동작' : `맞음 ${c.parts.match}/${c.parts.total} 부위`}
                  {!c.problem && ` · ${c.doc.cuts.length}컷 · ${seconds(motionLength(c.doc.cuts))}`}
                </span>
                <span className={on ? 'motion-picked' : 'motion-picked motion-unpicked'} aria-hidden="true">고름</span>
              </button>
            )
          })}
          {pick.options.length === 0 ? <p className="hint">라이브러리에서 확정한 내 동작이 여기에 함께 나옵니다.</p> : null}
        </div>
        <div className="pick-preview">
          <div className="pick-stage">
            <canvas ref={main} className="pick-main" aria-label={`${direction?.label ?? ''} 모형 미리보기 · 컷 ${cut + 1}`} />
            {tried ? (
              <figure className="pick-try">
                {tried.image ? <img src={tried.image} alt={`${tried.label} 짓기 전 미리보기`} /> : <div className="pick-try-empty" />}
                <figcaption>짓기 전 미리보기 · {tried.label}{tried.cleanedCells !== undefined && ` · 자동 정리 ${tried.cleanedCells}칸`}</figcaption>
              </figure>
            ) : (
              <figure className="pick-try">
                <div className="pick-try-empty" />
                <figcaption>「이 컷만 지어 보기」를 누르면 여기에 나옵니다</figcaption>
              </figure>
            )}
          </div>
          <div className="pick-dirs" role="group" aria-label="그린 방향마다 가이드 1배">
            {pick.directions.map((d, i) => (
              <button key={d.dir ?? 'base'} type="button" className="pick-dir" aria-pressed={i === dirIndex} onClick={() => { setDirIndex(i); setTried(null) }}>
                <span className="pick-small-frame" style={{ inlineSize: Math.min(canvas.width, 96), blockSize: Math.min(canvas.height, 96) }}>
                  <canvas ref={(el) => { small.current[i] = el }} className="pick-small" style={{ width: canvas.width, height: canvas.height }} aria-label={`${d.label} 가이드 1배`} />
                </span>
                <span>{d.label}{dirReady(d.dir) ? '' : ' · 부위 확정 전'}</span>
                <span className={i === dirIndex ? 'motion-picked' : 'motion-picked motion-unpicked'} aria-hidden="true">크게 봄</span>
              </button>
            ))}
          </div>
          <div className="motion-actions pick-play">
            <button type="button" className="btn btn-sm" disabled={!count} onClick={() => setPlaying(!playing)}>{playing ? '정지' : '재생'}</button>
            <input type="range" min={1} max={Math.max(1, count)} value={cut + 1} aria-label="컷" onChange={(e) => { setPlaying(false); setCutIndex(e.target.valueAsNumber - 1); setTried(null) }} />
            <span className="hint pick-cut-word">컷 {cut + 1}/{count} · {doc?.cuts[cut]?.ms ?? 0}ms</span>
          </div>
          <p className="hint pick-travel">한 바퀴 {seconds(total)} · 컷마다 앞으로 {travelCells}칸(몸 높이 {doc?.travel ?? 0})</p>
          <div className="motion-actions">
            <button type="button" className="btn btn-sm" disabled={tryWhy !== null} aria-describedby="pick-try-why" onClick={() => void act('컷 하나를 짓는', async () => {
              const label = `${direction?.label ?? ''} 컷 ${cut + 1}`
              setPlaying(false)
              const answer = await window.aixelMotions.tryCut({ root, assetId }, doc!, cut, direction?.dir ?? null, skipCutCleanup)
              setTried({ ...answer, label })
            })}>이 컷만 지어 보기</button>
          </div>
          <p id="pick-try-why" className="hint why-slot pick-slot">{tryWhy ?? tried?.text ?? ''}</p>
        </div>
        <div className="pick-controls">
          {card?.template ? (
            <fieldset className="pick-values" disabled={busy !== null}>
              <legend>밀어서 정하는 값</legend>
              {card.template.values.map((v) => {
                const now = (values[card.template!.id] ?? defaultValues(card.template!))[v.id] ?? v.value
                return (
                  <label key={v.id} className="pick-value" title={v.hint}>
                    <span>{v.label}</span>
                    <input type="range" min={v.min} max={v.max} step={v.step} value={now} onChange={(e) => setValue(card.template!, v.id, e.target.valueAsNumber)} />
                    <span className="hint pick-value-word">{now} {v.unit}</span>
                  </label>
                )
              })}
              <button type="button" className="btn btn-sm" onClick={() => setValues({ ...values, [card.template!.id]: defaultValues(card.template!) })}>기본값으로</button>
            </fieldset>
          ) : (
            <p className="hint pick-values">{card ? `내 동작은 키가 곧 설계라 값으로 바꾸지 않습니다${card.doc.from && !followsValues(card.doc) ? '(키를 손으로 고쳐 값 조절을 껐습니다)' : ''}. 키를 고치려면 「키 편집으로 열기」를 눌러 주세요.` : ''}</p>
          )}
          <label>만들 동작 이름<input className="input" maxLength={80} value={name} onChange={(e) => setNameOverride(e.target.value)} /></label>
          <RunChoiceFields pick={runChoice} />
          <label><input type="checkbox" checked={skipCutCleanup} disabled={busy !== null || !!job} onChange={(e) => setSkipCutCleanup(e.currentTarget.checked)} /> 자동 정리 안 함</label>
          <div className="motion-actions">
            <button type="button" className="btn" disabled={buildWhy !== null} aria-describedby="pick-build-why" onClick={() => void act('짓기를 시작하는', async () => {
              saveTool(runChoice.choice.tool)
              // 리뷰 4: a library motion is built from the 판 its card shows, not whatever is newest by then.
              const option = pick.options.find(({ id }) => card!.choice.kind === 'library' && id === card!.choice.id)
              const request = card!.choice.kind === 'template' ? { name, motion: { kind: 'template' as const, doc: card!.doc } } : { name, motion: { kind: 'library' as const, id: card!.choice.id, version: option!.version } }
              const started = await window.aixelMotions.pick({ root, assetId }, { ...request, skipCutCleanup }, { type: 'cli', choice: runChoice.choice })
              setStatus(started.resumed ? `「${started.job.name}」을 이어서 짓습니다. 지은 방향은 그대로 두고 남은 방향만 돌립니다.`
                : `「${started.job.name}」을 짓기 시작했습니다. 방향마다 자세 검토와 짓기를 차례로 돌립니다.`)
              onChanged()
            })}>이 캐릭터에 짓기</button>
            <button type="button" className="btn" disabled={busy !== null || !card} onClick={() => void act('키 편집기를 여는', async () => {
              const id = card!.choice.kind === 'template' ? await window.aixelMotions.keyEdit({ root, assetId }, { ...card!.doc, name }) : card!.choice.id
              onOpenDoc(id)
            })}>키 편집으로 열기</button>
          </div>
          <p id="pick-build-why" className="hint hint-warn why-slot pick-slot" role="status">{status ?? buildWhy ?? (job ? '이미 시작한 동작입니다. 지은 방향은 그대로 두고 남은 방향만 짓습니다.'
            : unfinished ? `「${unfinished.name}」이 다 지어지지 않았습니다. 이 단추는 새 동작 「${name}」을 만듭니다. 이어 지으려면 아래 「이어서 짓기」를 눌러 주세요.` : '')}</p>
          <ReadyList ready={pick.ready} onStage={onStage} />
        </div>
      </div>
      {pick.jobs.length ? (
        <div className="pick-jobs" aria-label="지은 동작">
          {pick.jobs.map((j) => (
            <div key={j.name} className="pick-job">
              <strong>{j.name}</strong>
              <span className="hint">{j.motion.template ? `동작 틀 값` : '내 동작'} v{j.motion.version}에서 · {j.running ? '짓는 중' : j.stop ? '멈춤' : j.later.length ? '남은 방향 있음' : j.steps?.every((s) => s.state === 'built') ? '모든 방향 지음' : '멈춤'}</span>
              {j.stop ? <span className="hint hint-warn pick-stop">{j.stop.text}</span> : null}
              {j.stop && !j.running && j.steps?.find(({ stageId }) => stageId === j.stop!.stageId)?.retry ? <StopHelp run={runs.find(({ runId }) => runId === j.stop!.runId) ?? null} /> : null}
              {!j.running && (j.steps?.some((s) => s.state === 'waiting' || (s.state === 'stopped' && s.retry)) || j.later.some(dirReady)) ? (
                <button type="button" className="btn btn-sm" disabled={busy !== null || going || !!runChoice.why} onClick={() => void act('이어서 짓기를 시작하는', async () => {
                  saveTool(runChoice.choice.tool)
                  await window.aixelMotions.resumePick({ root, assetId }, j.name, { type: 'cli', choice: runChoice.choice })
                  setStatus(`「${j.name}」을 이어서 짓습니다. 지은 방향은 그대로 두고 남은 방향만 돌립니다.`)
                  onChanged()
                })}>이어서 짓기</button>
              ) : null}
              <ul>
                {j.steps?.map((s) => (
                  <li key={s.stageId}>
                    <button type="button" className="btn btn-sm" onClick={() => onOpen(s.stageId)}>{s.label} · {STEP_WORDS[s.state]}</button>
                    {s.state === 'stopped' || s.state === 'built' ? null : <span className="hint"> {s.text}</span>}
                  </li>
                ))}
                {j.later.map((dir) => <li key={dir} className="hint">{DIRECTION_WORDS[dir]} · {dirReady(dir) ? '08 부위를 확정했습니다. 「이어서 짓기」로 이 방향을 더합니다' : '08 부위를 확정하면 이 방향 동작을 만들 수 있습니다'}</li>)}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

/** 리뷰 8: what 「이 캐릭터에 짓기」 stands on, said in words, each with the way to its stage. */
function ReadyList({ ready, onStage }: { ready: PickInfo['ready']; onStage: (stageId: string) => void }): React.JSX.Element {
  return (
    <ul className="pick-ready" aria-label="준비 상태">
      {ready.map(({ stageId, label, version }) => (
        <li key={stageId}>
          <span>{label} · {version === null ? '확정 전' : `v${version} 확정`}</span>
          <button type="button" className="btn btn-sm" onClick={() => onStage(stageId)}>{version === null ? '가서 확정하기' : '열기'}</button>
        </li>
      ))}
    </ul>
  )
}

/**
 * 리뷰 5: why the run of a stopped press failed, beside the stop: which tool and account ran it and, for a login
 * error, where to log in (the words of the 할 일 list). 「이어서 짓기」 then goes on with the same press.
 */
function StopHelp({ run }: { run: RunView | null }): React.JSX.Element | null {
  const { setSettingsOpen } = useStageSettings()
  if (!run || run.state !== 'failed' || run.worker.type !== 'cli') return null
  const login = runLoginText(run)
  return (
    <span className="pick-stop-help">
      <span className="hint" tabIndex={0} aria-label="실행 계정과 로그인 안내">{login || `${runAccountText(run)} 원인을 확인한 뒤 「이어서 짓기」를 눌러 주세요.`}</span>
      {login ? <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>설정 열기</button> : null}
    </span>
  )
}
