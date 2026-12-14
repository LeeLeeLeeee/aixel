/**
 * M11d-2 「동작 고르기」 (design v4 6-2, 6-3, 6-6, 리뷰 8): at the top of the character's motion screen, pick a 동작 틀
 * or a confirmed library motion, see this character's 모형 play it (fixed boxes, one 1× guide per drawn direction),
 * slide a template's values, try one cut, and build it on every drawn direction with one press.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { sameBody } from '../../shared/bodyPlan'
import { motionForBody, motionGround, motionPose } from '../../shared/bodyMotion'
import { cameraFor, guideRgba, partMask, posedModel, toScreen, type PosedModel } from '../../shared/mannequinModel'
import type { MannequinFit } from '../../shared/mannequin'
import { motionLength, type MotionDoc } from '../../shared/mannequinMotion'
import {
  basisOf, clampValue, defaultValues, followsValues, matchedParts, templateMotion, templatesFor, templateValues, type MotionTemplate, type TemplateValue
} from '../../shared/motionTemplates'
import { groupIssues } from './motionChecks'
import { libraryCardLine, PICK_AI_LINE, PICK_BUILD_LINE, pickedName, pickGroups, pickPhaseWords, pickStepWords, startedLine, tryingLine } from './pickCards'
import { HELD_ARMS, HELD_ARM_WORDS, heldArmLine, holdModelPose, holdsArmIn, type HeldArm } from '../../shared/heldArm'
import type { MotionSummary, PickInfo, PickRequest, PickStep, PickTry } from '../../shared/motions'
import { wordJosa } from '../../shared/korean'
import { DIRECTION_WORDS, type Direction } from '../../shared/rig'
import type { RunView } from '../../shared/runs'
import { RunChoiceFields, saveTool, useRunChoice } from '../common/RunChoice'
import { runAccountText, runLoginText } from '../common/runLogin'
import { RunLoginDetails } from '../common/RunLoginHelp'
import { failureWords } from './todoRows'
import { WorkProgress } from './WorkProgress'
import { useStageSettings } from '../common/StageSettings'
import { StepChips, uniqueSteps, type Step } from '../common/StepChips'
import { RigRefreshNotice, usePoseTask } from './RigRefreshNotice'
import './motionPick.css'

type Choice = { kind: 'template' | 'default' | 'library'; id: string }

/** U1 (13): the usual way in, named for what it does; 「동작 직접 설계하기」 below is folded under it. */
const PICK_TITLE = '기본 동작으로 만들기'
const PICK_LINE = '몸에 맞는 기본 동작이나 내 동작을 골라 이 캐릭터에 짓습니다.'

const RIG_REFRESH_ID = 'pick-rig-refresh'
const TRY_RULE_LABELS: Record<string, string> = {
  placement: '발과 몸의 위치', ground: '바닥 닿음', height: '키', reach: '팔다리 길이',
  joints: '관절 위치', shape: '부위 모양', rigid: '고정 부위 색', turned: '돌린 부위 색', outline: '외곽선'
}

interface Card {
  choice: Choice
  title: string
  kind: string
  doc: MotionDoc
  parts: ReturnType<typeof matchedParts>
  otherBody: boolean
  problem?: string
  template: MotionTemplate | null
}

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
const sameChoice = (a: Choice | null, b: Choice): boolean => !!a && a.kind === b.kind && a.id === b.id
const seconds = (ms: number): string => `${(ms / 1000).toFixed(2).replace(/\.?0+$/, '')}초`

function drawGuide(canvas: HTMLCanvasElement | null, fit: PickInfo['directions'][number]['fit'], doc: MotionDoc | null, cut: number, ground: 'floor' | 'none' | undefined, size: { width: number; height: number }, held: HeldArm = 'none'): void {
  if (!canvas) return
  // M51: the held arm stays at rest here too, as the built motion leaves it.
  const pose = doc ? holdModelPose(motionPose(fit, doc, cut), fit.rest, held) : fit.rest
  const mask = partMask(fit, posedModel(fit, pose, ground), size.width, size.height)
  const rgba = guideRgba(mask, null)
  canvas.width = size.width
  canvas.height = size.height
  const image = new ImageData(size.width, size.height)
  image.data.set(rgba)
  canvas.getContext('2d')?.putImageData(image, 0, 0)
}

/**
 * M47: a card's own small guide. It shows the first cut and plays its cuts while the pointer is over the card; the box
 * keeps its size, so nothing moves.
 */
function CardPreview({ fit, view, doc, size, playing }: {
  fit: MannequinFit
  view: PickInfo['directions'][number]['fit']
  doc: MotionDoc | null
  size: { width: number; height: number }
  playing: boolean
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
  const [cut, setCut] = useState(0)
  const adapted = useMemo(() => doc ? motionForBody(doc, fit) : null, [doc, fit])
  const count = adapted?.cuts.length ?? 0
  const at = playing ? Math.min(cut, Math.max(0, count - 1)) : 0
  const ms = adapted?.cuts[at]?.ms
  useEffect(() => {
    if (!playing || !ms || count < 2) return
    const timer = setTimeout(() => setCut((at + 1) % count), ms)
    return () => clearTimeout(timer)
  }, [playing, ms, at, count])
  useEffect(() => {
    if (!playing) setCut(0)
  }, [playing])
  useEffect(() => {
    drawGuide(ref.current, view, adapted, at, adapted && doc ? motionGround(doc) : undefined, size)
  }, [view, adapted, at, doc, size])
  return <canvas ref={ref} className="pick-card-guide" data-cut={at} aria-hidden="true" />
}

/** The preview box (CSS px); the cells are drawn into it whole (object-fit: contain). */
const PREVIEW_BOX = 200

/**
 * M15a: a template value picked from named steps around its own default (no slider). 컷 수 takes its choices; a value
 * that starts at 0 (몸 오르내림, 숙임) gets 없음 first.
 */
function valueSteps(v: TemplateValue): Step<number>[] {
  if (v.choices) return v.choices.map((c) => ({ text: `${c}${v.unit}`, value: c }))
  const at = (n: number): number => clampValue(v, n)
  const span = v.max - v.min
  if (v.id === 'speed') return uniqueSteps([{ text: '느리게', value: at(v.value * 1.4) }, { text: '보통', value: v.value }, { text: '빠르게', value: at(v.value * 0.7) }])
  if (v.id === 'stride') return uniqueSteps([{ text: '좁게', value: at(v.value * 0.75) }, { text: '보통', value: v.value }, { text: '넓게', value: at(v.value * 1.3) }])
  if (v.value === 0) return uniqueSteps([{ text: '없음', value: 0 }, { text: '조금', value: at(v.min + span / 4) }, { text: '크게', value: at(v.min + span / 2) }])
  return uniqueSteps([...(v.min === 0 ? [{ text: '없음', value: 0 }] : []), { text: '작게', value: at(v.value * 0.5) }, { text: '보통', value: v.value }, { text: '크게', value: at(v.value * 1.6) }])
}

/** The value in plain words: 「다리 길이의 0.75배」, 「한 바퀴 0.66초」, 「22.5°」. */
function valueWords(v: TemplateValue, n: number): string {
  if (v.unit === '다리 길이' || v.unit === '몸 높이') return `${v.unit}의 ${n}배`
  if (v.unit === 'ms 한 바퀴') return `한 바퀴 ${seconds(n)}`
  if (v.unit === 'ms 한 번') return `한 번 ${seconds(n)}`
  return `${n}${v.unit}`
}

/** A value's whole range in the same words: 「다리 길이의 0.3–1.3배」, 「한 바퀴 0.3–2초」, 「0–60°」. */
function rangeWords(v: TemplateValue): string {
  if (v.unit === '다리 길이' || v.unit === '몸 높이') return `${v.unit}의 ${v.min}–${v.max}배`
  if (v.unit === 'ms 한 바퀴') return `한 바퀴 ${seconds(v.min).replace('초', '')}–${seconds(v.max)}`
  if (v.unit === 'ms 한 번') return `한 번 ${seconds(v.min).replace('초', '')}–${seconds(v.max)}`
  return `${v.min}–${v.max}${v.unit}`
}

/** Which value a part of the preview pulls: a foot the 보폭, a hand the 팔 흔들기, the body's root part its 오르내림. */
interface PickHandle { part: string; label: string; value: string; tip: boolean; x: number; y: number }

function handlePoint(fit: MannequinFit, model: PosedModel, part: string, tip: boolean): { x: number; y: number } | null {
  const m = model.world.get(part)
  const geometry = model.parts.find((p) => p.id === part)
  if (!m || !geometry) return null
  const p = tip ? geometry.tip.clone().applyMatrix4(m) : geometry.tip.clone().set(0, 0, 0).applyMatrix4(m)
  const s = toScreen(fit, cameraFor(fit.view), p)
  return { x: s.x, y: s.y }
}

function previewHandles(fit: MannequinFit, model: PosedModel, ids: Set<string>): PickHandle[] {
  const parts = model.template.parts
  const out: PickHandle[] = []
  for (const def of parts) {
    const leaf = !parts.some((p) => p.parent === def.id)
    const value = !def.parent ? (ids.has('bob') ? 'bob' : ids.has('bounce') ? 'bounce' : null)
      : leaf && def.label.endsWith('발') && ids.has('stride') ? 'stride'
        : leaf && def.label.endsWith('손') && ids.has('swing') ? 'swing' : null
    if (!value) continue
    const at = handlePoint(fit, model, def.id, !!def.parent)
    if (at) out.push({ part: def.id, label: def.label, value, tip: !!def.parent, ...at })
  }
  return out
}

const HANDLE_WORDS: Record<string, string> = { stride: '발은 보폭', swing: '손은 팔 흔들기', bob: '몸 가운데는 위아래로 오르내림', bounce: '몸 가운데는 위아래로 튀는 높이' }


export function MotionPicker({ root, assetId, pick, motions, runs, onStage, onOpen, onOpenDoc, onChanged, onActiveBuild, onStarting, onDesign }: {
  root: string
  assetId: string
  pick: PickInfo
  motions: MotionSummary[]
  runs: RunView[]
  onStage: (stageId: string) => void
  onOpen: (stageId: string) => void
  onOpenDoc: (id: string) => void
  onChanged: () => void
  onActiveBuild: (name: string) => void
  onStarting: (starting: boolean) => void
  onDesign: () => void
}): React.JSX.Element {
  const { fit, canvas } = pick
  const weapon = !!pick.weapon
  const templates = useMemo(() => (fit ? templatesFor(fit) : []), [fit])
  // A character with 자세 확인 fixes its 관절 and 부위 there (W74 B6p).
  const posing = usePoseTask(root, assetId)
  const [choice, setChoice] = useState<Choice | null>(null)
  const [values, setValues] = useState<Record<string, Record<string, number>>>({})
  const [nameOverride, setNameOverride] = useState<string | null>(null)
  const [cutIndex, setCutIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [hovered, setHovered] = useState<string | null>(null)
  const [skipCutCleanup, setSkipCutCleanup] = useState(false)
  const [dirIndex, setDirIndex] = useState(0)
  const [busy, setBusy] = useState<string | null>(null)
  const [pressingAt, setPressingAt] = useState<number | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  // W70d 26: the press 「이 캐릭터에 만들기」 (or 「이어서 만들기」) started, said from its job until it is built or stops.
  const [started, setStarted] = useState<{ name: string; text: string; at: number } | null>(null)
  // W70d 34: when the cut being tried started, and how long the last try took.
  const [tryStart, setTryStart] = useState<number | null>(null)
  const [lastTry, setLastTry] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [tried, setTried] = useState<(PickTry & { label: string }) | null>(null)
  const [othersOpen, setOthersOpen] = useState(false)
  const runChoice = useRunChoice()

  const cards: Card[] = useMemo(() => {
    if (!fit) return []
    const basis = basisOf(fit)
    return [
      ...templates.map((template): Card => {
        const doc = templateMotion(template, values[template.id] ?? defaultValues(template, weapon), basis)
        return { choice: { kind: 'template', id: template.id }, title: template.label, kind: `기본 동작 ${template.version}판`, doc, parts: matchedParts(doc, fit), otherBody: false, template }
      }),
      ...(pick.defaults ?? []).map(({ id, doc }): Card => ({
        choice: { kind: 'default', id }, title: doc.name, kind: '기본 동작', doc,
        parts: matchedParts(doc, fit), otherBody: false, template: null
      })),
      ...pick.options.map((option): Card => ({
        choice: { kind: 'library', id: option.id }, title: option.name, kind: libraryCardLine(option),
        doc: option.doc, parts: matchedParts(option.doc, fit), otherBody: !sameBody(option.doc, fit), problem: option.problem, template: null
      }))
    ]
  }, [fit, templates, values, pick.defaults, pick.options, weapon])
  const groups = pickGroups(cards)
  const card = cards.find((c) => sameChoice(choice, c.choice)) ?? groups.templates[0] ?? groups.fits[0] ?? null
  const doc = card?.doc ?? null
  const count = doc?.cuts.length ?? 0
  const cut = Math.min(cutIndex, Math.max(0, count - 1))
  // W55b: named past this character's motions only; the game knows 「걷기」, not 「걷기 2」. The library numbers its own copy,
  // so an AI 초안 is named as it was asked (「공격」), not as the library saved it (「공격 2」).
  const asked = card?.choice.kind === 'library' ? pick.drafts?.findLast((d) => d.libraryId === card.choice.id)?.name : undefined
  const name = nameOverride ?? (card ? pickedName(asked ?? card.doc.name, motions) : '')
  const job = pick.jobs.find((j) => j.name.toLowerCase() === name.trim().toLowerCase()) ?? null
  const activePress = pick.jobs.find((j) => j.running)
  const going = !!activePress
  // 리뷰 1: a press of this card's motion that did not finish is gone on with by its own 「이어서 만들기」, not by this name.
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
  const heldArm = adapted && doc && holdsArmIn(doc) ? pick.held?.arm ?? 'none' : 'none'
  useEffect(() => {
    if (!canvas || !direction) return
    drawGuide(main.current, direction.fit, adapted, cut, ground, canvas, heldArm)
    pick.directions.forEach((d, i) => drawGuide(small.current[i] ?? null, d.fit, adapted, cut, ground, canvas, heldArm))
  }, [adapted, cut, ground, direction, pick.directions, canvas, heldArm])

  // M15a: the points on the large preview a person drags instead of sliding numbers (a foot, a hand, the body's root).
  const mainBox = useRef<HTMLDivElement | null>(null)
  const grabbing = useRef<{ handle: PickHandle; points: { value: number; x: number; y: number }[] } | null>(null)
  const [grabNote, setGrabNote] = useState<string | null>(null)
  const cells = canvas ?? { width: 1, height: 1 }
  const k = Math.min(PREVIEW_BOX / cells.width, PREVIEW_BOX / cells.height)
  const fitBox = { k, left: (PREVIEW_BOX - cells.width * k) / 2, top: (PREVIEW_BOX - cells.height * k) / 2 }
  const handleIds = card?.template && !card.problem ? card.template.values.map((v) => v.id).join(',') : ''
  const handles = useMemo(() => {
    if (!handleIds || !adapted || !direction) return []
    return previewHandles(direction.fit, posedModel(direction.fit, motionPose(direction.fit, adapted, cut), ground), new Set(handleIds.split(',')))
  }, [handleIds, adapted, direction, cut, ground])
  const grab = (h: PickHandle, event: React.PointerEvent<HTMLElement>): void => {
    const template = card?.template
    const def = template?.values.find((v) => v.id === h.value)
    if (!template || !def || !fit || !direction) return
    event.preventDefault()
    setPlaying(false)
    setTried(null)
    // Where this point goes for each value on the cut shown, worked out once; the drag then takes the nearest.
    const now = values[template.id] ?? defaultValues(template, weapon)
    const count = Math.min(41, Math.round((def.max - def.min) / def.step) + 1)
    const points: { value: number; x: number; y: number }[] = []
    for (let i = 0; i < count; i++) {
      const value = clampValue(def, def.min + ((def.max - def.min) * i) / (count - 1))
      const made = templateMotion(template, { ...now, [def.id]: value }, basisOf(fit))
      const model = posedModel(direction.fit, motionPose(direction.fit, motionForBody(made, fit), cut), motionGround(made))
      const at = handlePoint(direction.fit, model, h.part, h.tip)
      if (at) points.push({ value, ...at })
    }
    const spread = (axis: 'x' | 'y'): number => Math.max(...points.map((p) => p[axis])) - Math.min(...points.map((p) => p[axis]))
    if (!points.length || Math.max(spread('x'), spread('y')) < 1) {
      setGrabNote(`이 컷에서는 ${h.label}${wordJosa(h.label, '이', '가')} ${def.label}에 따라 움직이지 않습니다. 한 컷 앞이나 뒤에서 끌어 보세요.`)
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    grabbing.current = { handle: h, points }
    setGrabNote(`${h.label}${wordJosa(h.label, '을', '를')} 끄는 중 · ${def.label}`)
  }
  const drag = (event: React.PointerEvent<HTMLElement>): void => {
    const g = grabbing.current
    const box = mainBox.current?.getBoundingClientRect()
    const template = card?.template
    const def = template?.values.find((v) => v.id === g?.handle.value)
    if (!g || !box || !template || !def) return
    const x = (event.clientX - box.left - fitBox.left) / fitBox.k
    const y = (event.clientY - box.top - fitBox.top) / fitBox.k
    const far = (p: { x: number; y: number }): number => Math.hypot(p.x - x, p.y - y)
    const best = g.points.reduce((a, b) => (far(b) < far(a) ? b : a))
    setValue(template, def.id, best.value)
    const end = best.value === def.min || best.value === def.max
    setGrabNote(end ? `${def.label}${wordJosa(def.label, '은', '는')} ${rangeWords(def)} 안에서 멈춥니다 · 끝에서 멈췄습니다` : `${g.handle.label}${wordJosa(g.handle.label, '을', '를')} 끄는 중 · ${def.label} ${valueWords(def, best.value)}`)
  }
  const letGo = (): void => {
    grabbing.current = null
    setGrabNote(null)
  }

  const changed = useRef(onChanged)
  changed.current = onChanged
  useEffect(() => {
    if (tryStart === null) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [tryStart])
  const runKey = runs.map((run) => `${run.runId}:${run.state}:${run.decision}`).join(',')
  const firstRuns = useRef(true)
  useEffect(() => {
    if (firstRuns.current) { firstRuns.current = false; return }
    changed.current()
  }, [runKey])

  // W55b: an AI 초안 that just came in is picked, so it is the one shown and built.
  const newestDraft = pick.drafts?.at(-1)?.runId ?? null
  const seenDraft = useRef(newestDraft)
  useEffect(() => {
    if (newestDraft === seenDraft.current) return
    seenDraft.current = newestDraft
    const id = pick.drafts?.at(-1)?.libraryId
    const next = cards.find((c) => c.choice.kind === 'library' && c.choice.id === id)
    if (next) pickCard(next)
  }, [newestDraft, cards])

  const pickCard = (next: Card): void => {
    if (next.problem || next.otherBody) setOthersOpen(true)
    setChoice(next.choice)
    setNameOverride(null)
    setCutIndex(0)
    setTried(null)
    setStatus(null)
    setStarted(null)
    // M47: a picked motion plays at once in the large preview.
    setPlaying(!next.problem && next.doc.cuts.length > 1)
  }
  const setValue = (template: MotionTemplate, id: string, n: number): void => {
    const def = template.values.find((v) => v.id === id)!
    setValues({ ...values, [template.id]: { ...(values[template.id] ?? defaultValues(template, weapon)), [id]: clampValue(def, n) } })
    setTried(null)
  }
  const act = async (what: string, job: () => Promise<void>): Promise<void> => {
    setBusy(what)
    setStatus(null)
    setStarted(null)
    try { await job() }
    catch (error) { setStatus(messageOf(error)) }
    finally { setBusy(null) }
  }

  const startBuild = (what: string, job: (at: number) => Promise<void>): Promise<void> => act(what, async () => {
    const at = Date.now()
    setPressingAt(at)
    onStarting(true)
    try { await job(at) }
    finally {
      setPressingAt(null)
      onStarting(false)
    }
  })
  const progress = activePress?.progress
  const localStart = pressingAt ?? (started && (started.name === activePress?.name || !pick.jobs.some((entry) => entry.name === started.name)) ? started.at : null)
  const startTime = localStart === null ? progress?.startedAt : new Date(localStart).toISOString()

  const none = '고른 동작이 없습니다.'
  const buildWhy = pick.why ?? card?.problem ?? (busy ? `${busy} 중입니다…` : !card ? none
    : !name.trim() ? '만들 동작 이름을 적어 주세요.'
      : job?.running ? '이 동작을 만드는 중입니다.'
        : going ? '다른 동작을 만드는 중입니다. 끝난 뒤 눌러 주세요.' : runChoice.why)
  const tryWhy = card?.problem ?? (tryStart !== null ? tryingLine(Math.max(0, now - tryStart), lastTry) : busy ? `${busy} 중입니다…` : !card ? none
    : !dirReady(direction?.dir ?? null) ? `${direction?.label ?? '이 방향'}의 부위를 확정하면 지어 볼 수 있습니다.` : null)
  // The same test as the 「이어서 만들기」 button beside each press.
  const canResume = (j: PickInfo['jobs'][number]): boolean => !j.running && (!!j.steps?.some((s) => s.state === 'waiting' || (s.state === 'stopped' && s.retry)) || j.later.some(dirReady))
  const startedNow = startedLine(started, pick.jobs, canResume)
  const travelCells = doc && fit ? Math.round(doc.travel * fit.scale * 10) / 10 : 0
  const total = doc ? motionLength(doc.cuts) : 0

  const { fits, others, otherCount } = groups
  const triedGroups = groupIssues(tried?.issues ?? [], doc?.cuts ?? [])
  const missing = card && !card.problem ? card.parts.missing : []
  const otherPicked = card && (card.problem || card.otherBody)
  const cardButton = (c: Card): React.JSX.Element => {
    const on = card ? sameChoice(card.choice, c.choice) : false
    const key = `${c.choice.kind}:${c.choice.id}`
    return (
      <button key={key} type="button" role="option" aria-selected={on} className="btn pick-card" onClick={() => pickCard(c)}
        onPointerEnter={() => setHovered(key)} onPointerLeave={() => setHovered((h) => h === key ? null : h)}>
        {direction && fit && canvas ? <CardPreview fit={fit} view={direction.fit} doc={c.problem ? null : c.doc} size={canvas} playing={hovered === key} /> : null}
        <span className="pick-card-words">
          <strong>{c.title}</strong>
          <span className="hint">{c.kind}</span>
          <span className="hint">
            {/* The reason is said once above the folded group's cards. */}
            {c.problem ? '이 몸에는 적용할 수 없음' : !c.otherBody ? '이 몸의 동작' : `맞음 ${c.parts.match}/${c.parts.total} 부위`}
            {!c.problem && ` · ${c.doc.cuts.length}컷 · ${seconds(motionLength(c.doc.cuts))}`}
          </span>
          <span className={on ? 'motion-picked' : 'motion-picked motion-unpicked'} aria-hidden="true">고름</span>
        </span>
      </button>
    )
  }

  if (!fit || !canvas) {
    return (
      <section className="motion-card motion-pick" aria-label={PICK_TITLE}>
        <h1>{PICK_TITLE}</h1>
        <p className="hint">{PICK_LINE}</p>
        <p className="hint">{pick.why}</p>
        <ReadyList ready={pick.ready} onStage={onStage} />
      </section>
    )
  }
  return (
    <section className="motion-card motion-pick" aria-label={PICK_TITLE}>
      <h1>{PICK_TITLE}</h1>
      <div className="pick-intro">
        {pick.rigRefresh ? <RigRefreshNotice id={RIG_REFRESH_ID} step={pick.rigRefresh} onStage={onStage} onPose={posing ? () => onStage(pick.rigRefresh!) : undefined} /> : <p className="hint">{PICK_LINE}</p>}
      </div>
      <div className="pick-layout">
        <div className="pick-cards" role="listbox" aria-label="고를 동작">
          {groups.templates.length ? <p className="pick-group-title">기본 동작</p> : null}
          {groups.templates.map(cardButton)}
          {fits.length ? <p className="pick-group-title">내 동작 · 이 몸에 맞음</p> : null}
          {fits.map(cardButton)}
          {pick.options.length === 0 ? <p className="hint">라이브러리에서 확정한 내 동작이 여기에 함께 나옵니다.</p> : null}
          {otherCount || missing.length ? (
            <details className="pick-others" open={othersOpen} onToggle={(event) => setOthersOpen(event.currentTarget.open)}>
              <summary className="pick-group-title">더 보기 <span className="hint">{otherCount ? `다른 몸의 동작 ${otherCount}개${otherPicked ? ' · 고름' : ''}` : '동작을 옮기는 규칙'}</span></summary>
              {card && missing.length > 0 ? (
                <p className="hint">이 몸에 없는 부위 {missing.length}개({missing.slice(0, 4).join(', ')}{missing.length > 4 ? ' 등' : ''})는 움직이지 않습니다. 맞는 부위 {card.parts.match}개만 움직입니다.</p>
              ) : null}
              {others.map(({ reason, cards: list }) => (
                <div key={reason ?? 'transferable'} className="pick-other-group">
                  {reason ? <p className="hint">{reason}</p> : null}
                  {list.map(cardButton)}
                </div>
              ))}
            </details>
          ) : null}
        </div>
        <div className="pick-preview">
          <div className="pick-stage">
            <div className="pick-main-box" ref={mainBox}>
              <canvas ref={main} className="pick-main" aria-label={`${direction?.label ?? ''} 모형 미리보기${count ? ` · 컷 ${cut + 1}` : ''}`} />
              {handles.map((h) => {
                const label = card?.template?.values.find((v) => v.id === h.value)?.label ?? ''
                return (
                  <button key={h.part} type="button" className={`pick-handle${h.tip ? '' : ' pick-handle-root'}`} aria-label={`${h.label} 끌어 ${label} 바꾸기`}
                    title={`${h.label}${wordJosa(h.label, '을', '를')} 끌면 ${label}${wordJosa(label, '이', '가')} 바뀝니다`} disabled={busy !== null}
                    style={{ left: fitBox.left + h.x * fitBox.k, top: fitBox.top + h.y * fitBox.k }}
                    onPointerDown={(e) => grab(h, e)} onPointerMove={drag} onPointerUp={letGo} onPointerCancel={letGo} />
                )
              })}
            </div>
            {tried ? (
              <figure className="pick-try">
                {tried.image ? <img src={tried.image} alt={`${tried.label} 자세 그림 미리보기`} /> : <div className="pick-try-empty" />}
                <figcaption>자세 그림 미리보기 · AI가 이 그림을 보고 새로 그립니다 · {tried.label}{tried.cleanedCells !== undefined && ` · 자동 정리 ${tried.cleanedCells}칸`}</figcaption>
              </figure>
            ) : (
              <figure className="pick-try">
                <div className="pick-try-empty" />
                {count > 0 && <figcaption>「이 컷만 지어 보기」를 누르면 여기에 나옵니다</figcaption>}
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
            {count ? (
              <>
                <button type="button" className="btn btn-sm" onClick={() => setPlaying(!playing)}>{playing ? '정지' : '재생'}</button>
                <button type="button" className="btn btn-sm" disabled={cut === 0} onClick={() => { setPlaying(false); setCutIndex(cut - 1); setTried(null) }}>한 컷 뒤</button>
                <button type="button" className="btn btn-sm" disabled={cut >= count - 1} onClick={() => { setPlaying(false); setCutIndex(cut + 1); setTried(null) }}>한 컷 앞</button>
                <span className="hint pick-cut-word">컷 {cut + 1}/{count} · {doc?.cuts[cut]?.ms}ms</span>
              </>
            ) : (
              <>
                <span className="hint">이 몸에 맞는 동작이 아직 없습니다.</span>
                <button type="button" className="btn btn-sm" onClick={onDesign}>동작 직접 설계하기</button>
              </>
            )}
          </div>
          <p className="hint pick-travel">{count ? `${doc?.loop === false ? '한 번' : '한 바퀴'} ${seconds(total)} · ${doc?.travel ? `컷마다 앞으로 ${travelCells}칸(몸 높이 ${doc.travel})` : '제자리'}` : ''}</p>
          <p className="hint pick-grab">{grabNote ?? (handles.length ? `그림의 점을 끌어 바꿉니다: ${(card?.template?.values ?? []).filter((v) => handles.some((h) => h.value === v.id)).map((v) => HANDLE_WORDS[v.id]).join(', ')}.` : '')}</p>
          <div className="motion-actions">
            <button type="button" className="btn btn-sm" disabled={tryWhy !== null} aria-describedby={pick.rigRefresh ? `pick-try-why ${RIG_REFRESH_ID}` : 'pick-try-why'} onClick={() => void act('컷 하나를 짓는', async () => {
              const label = `${direction?.label ?? ''} 컷 ${cut + 1}`
              setPlaying(false)
              const at = Date.now()
              setTryStart(at)
              setNow(at)
              try {
                const answer = await window.aixelMotions.tryCut({ root, assetId }, doc!, cut, direction?.dir ?? null, skipCutCleanup)
                setLastTry(Date.now() - at)
                setTried({ ...answer, label })
              } finally {
                setTryStart(null)
              }
            })}>이 컷만 지어 보기</button>
          </div>
          <p id="pick-try-why" className="hint why-slot pick-slot">{tryWhy ?? tried?.text ?? ''}</p>
          <div className="pick-try-checks" aria-label={triedGroups.length ? '미리 짓기 검사' : undefined} tabIndex={triedGroups.length ? 0 : undefined}>
            {triedGroups.length > 0 && <>
              <p className="hint">이 검사는 짓기를 막지 않습니다. 값을 바꿔 다시 지어 보거나, 지은 뒤 편집기에서 고칩니다.</p>
              {triedGroups.map((group) => (
                <details key={group.key}>
                  <summary>{TRY_RULE_LABELS[group.items[0]?.rule ?? ''] ?? group.label} · {group.items.length}건</summary>
                  <ul className="hint">{group.items.map(({ text }, index) => <li key={index}>{text}</li>)}</ul>
                </details>
              ))}
            </>}
          </div>
        </div>
        <div className="pick-controls">
          {card?.template ? (
            <fieldset className="pick-values" disabled={busy !== null}>
              <legend>고르는 값 · 그림의 점을 끌어도 바뀝니다</legend>
              {templateValues(card.template, weapon).map((v) => {
                const now = (values[card.template!.id] ?? defaultValues(card.template!, weapon))[v.id] ?? v.value
                const steps = valueSteps(v)
                return (
                  <div key={v.id} className="pick-chips-row" title={v.hint}>
                    <StepChips label={v.label} steps={steps} value={now} original disabledWhy={busy ? `${busy} 중입니다…` : null}
                      now={v.choices ? '' : valueWords(v, now)} onPick={(n) => setValue(card.template!, v.id, n)} />
                  </div>
                )
              })}
              <button type="button" className="btn btn-sm" onClick={() => setValues({ ...values, [card.template!.id]: defaultValues(card.template!, weapon) })}>기본값으로</button>
            </fieldset>
          ) : (
            <p className="hint pick-values">{card?.choice.kind === 'default' ? '자세를 바꾸려면 「키 편집으로 열기」를 눌러 주세요.' : card ? `내 동작은 키가 곧 설계라 값으로 바꾸지 않습니다${card.doc.from && !followsValues(card.doc) ? '(키를 손으로 고쳐 값 조절을 껐습니다)' : ''}. 키를 고치려면 「키 편집으로 열기」를 눌러 주세요.` : ''}</p>
          )}
          {pick.held ? (
            <div className="pick-held">
              <div className="step-chips" role="group" aria-label="들고 있는 팔">
                <span className="step-chips-label">들고 있는 팔</span>
                {HELD_ARMS.map((arm) => (
                  <button key={arm} type="button" className="pill pill-sm" aria-pressed={pick.held!.arm === arm} disabled={busy !== null}
                    onClick={() => void act('들고 있는 팔을 바꾸는', async () => {
                      await window.aixelMotions.heldArm({ root, assetId }, arm)
                      setTried(null)
                      onChanged()
                    })}>{HELD_ARM_WORDS[arm]}</button>
                ))}
              </div>
              <p className="hint pick-held-line">{heldArmLine(pick.held)}</p>
            </div>
          ) : null}
          <label>만들 동작 이름<input className="input" maxLength={80} value={name} onChange={(e) => setNameOverride(e.target.value)} /></label>
          <p className="hint pick-ai-line">{card ? PICK_AI_LINE : ''}</p>
          <RunChoiceFields pick={runChoice} />
          <label className="check-line"><input type="checkbox" checked={skipCutCleanup} disabled={busy !== null || !!job} onChange={(e) => setSkipCutCleanup(e.currentTarget.checked)} /> 자동 정리 안 함</label>
          <div className="motion-actions">
            <button type="button" className="btn btn-primary motion-main-btn" disabled={buildWhy !== null} aria-describedby={pick.rigRefresh ? `pick-build-why ${RIG_REFRESH_ID}` : 'pick-build-why'} onClick={() => void startBuild('만들기를 시작하는', async (at) => {
              saveTool(runChoice.choice.tool)
              // 리뷰 4: a library motion is built from the 판 its card shows, not whatever is newest by then.
              const { id, kind } = card!.choice
              const motion: PickRequest['motion'] = kind === 'template' ? { kind, doc: card!.doc }
                : kind === 'default' ? { kind, id }
                  : { kind, id, version: pick.options.find((option) => option.id === id)!.version }
              const started = await window.aixelMotions.pick({ root, assetId }, { name, motion, skipCutCleanup }, { type: 'cli', choice: runChoice.choice })
              onActiveBuild(started.job.name)
              const pressed = started.job.name
              setStarted({ name: pressed, at, text: started.resumed ? `「${pressed}」${wordJosa(pressed, '을', '를')} 이어서 만듭니다. 빈 컷만 그립니다.`
                : `「${pressed}」${wordJosa(pressed, '을', '를')} 만들기 시작했습니다. ${PICK_BUILD_LINE}` })
              onChanged()
            })}>이 캐릭터에 만들기</button>
            <button type="button" className="btn" disabled={busy !== null || !card} onClick={() => void act('키 편집기를 여는', async () => {
              const { id: choiceId, kind } = card!.choice
              const id = kind === 'library' ? choiceId
                : await window.aixelMotions.keyEdit({ root, assetId }, { ...card!.doc, name }, kind === 'default' ? choiceId : undefined)
              onOpenDoc(id)
            })}>키 편집으로 열기</button>
          </div>
          <p id="pick-build-why" className={`hint${status === null && (startTime || (startedNow ? !startedNow.warn : buildWhy === null)) ? '' : ' hint-warn'} why-slot pick-slot`} role="status">{status ?? (startTime ? <WorkProgress phase={progress?.phase ? pickPhaseWords(progress.phase) : '동작 만들기 준비 중'} startedAt={startTime} /> : null) ?? startedNow?.text ?? buildWhy ?? (job ? '시작한 동작 · 남은 방향만 만들기'
            : unfinished ? `「${unfinished.name}」에 남은 방향은 아래 「이어서 만들기」에서 만듭니다. 이 단추는 새 동작 「${name}」${wordJosa(name, '을', '를')} 만듭니다.` : card ? '만들기 전' : null)}</p>
          <ReadyList ready={pick.ready} onStage={onStage} />
        </div>
      </div>
      {pick.jobs.length ? (
        <div className="pick-jobs" aria-label="만든 동작">
          {pick.jobs.map((j) => (
            <div key={j.name} className="pick-job">
              <strong>{j.name}</strong>
              <span className="hint">{j.motion.template ? '기본 동작 값' : j.motion.bodyDefault ? '기본 동작' : '내 동작'} {j.motion.version}판에서 · {j.running ? j.steps?.some(({ state }) => state === 'queued') ? '대기 중' : '만드는 중' : j.stop ? '멈춤' : j.later.length ? '남은 방향 있음' : j.steps?.every((s) => s.state === 'built') ? '모든 방향 완료' : '멈춤'}</span>
              {j.stop ? <StopHelp stop={j.stop} run={runs.find(({ runId }) => runId === j.stop?.runId)}
                step={j.steps?.find(({ stageId }) => stageId === j.stop?.stageId)}
                canRetry={!j.stop.person && !j.running} /> : null}
              {j.running ? (
                <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => void act('만들기를 멈추는', async () => {
                  await window.aixelMotions.stopPick({ root, assetId }, j.name)
                  onChanged()
                })}>만들기 멈추기</button>
              ) : null}
              {canResume(j) ? (
                <button type="button" className="btn btn-sm" disabled={busy !== null || going || !!runChoice.why} onClick={() => void startBuild('이어서 만들기를 시작하는', async (at) => {
                  saveTool(runChoice.choice.tool)
                  await window.aixelMotions.resumePick({ root, assetId }, j.name, { type: 'cli', choice: runChoice.choice })
                  onActiveBuild(j.name)
                  setStarted({ name: j.name, at, text: `「${j.name}」${wordJosa(j.name, '을', '를')} 이어서 만듭니다. 빈 컷만 그립니다.` })
                  onChanged()
                })}>이어서 만들기</button>
              ) : null}
              <ul>
                {j.steps?.map((s) => {
                  const words = pickStepWords(s)
                  const phase = pickPhaseWords(s.text)
                  const detail = s.drawn && s.state === 'stopped' ? `${s.drawn.done}/${s.drawn.total}컷 그림`
                    : s.state !== 'stopped' && s.text !== '지음' && phase !== words ? phase : null
                  return <li key={s.stageId}>
                    <button type="button" className="btn btn-sm" onClick={() => onOpen(s.stageId)}>{s.label} · {words}</button>
                    {detail ? <span className="hint"> {detail}</span> : null}
                    {s.refused ? <span className="hint"> 이 방향 열기 → 컷 계획 고치기 또는 그래도 만들기</span> : null}
                  </li>
                })}
                {j.later.map((dir) => <li key={dir} className="hint">{DIRECTION_WORDS[dir]} · {dirReady(dir) ? '부위를 확정했습니다. 「이어서 만들기」로 이 방향을 더합니다' : '부위를 확정하면 이 방향 동작을 만들 수 있습니다'}</li>)}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

/** 리뷰 8: what 「이 캐릭터에 만들기」 stands on, said in words, each with the way to its stage. */
function ReadyList({ ready, onStage }: { ready: PickInfo['ready']; onStage: (stageId: string) => void }): React.JSX.Element {
  return (
    <ul className="pick-ready" aria-label="준비 상태">
      {ready.map(({ stageId, label, version }) => (
        <li key={stageId}>
          <span>{label} · {version === null ? '확정 전' : `${version}판 확정`}</span>
          <button type="button" className="btn btn-sm" onClick={() => onStage(stageId)}>{version === null ? '가서 확정하기' : '열기'}</button>
        </li>
      ))}
    </ul>
  )
}

/**
 * 리뷰 5: why the run of a stopped press failed, beside the stop: which tool and account ran it and, for a login
 * error, where to log in (the words of the 할 일 list). 「이어서 만들기」 then goes on with the same press.
 */
function StopHelp({ stop, step, run, canRetry }: {
  stop: NonNullable<PickInfo['jobs'][number]['stop']>; step?: PickStep; run?: RunView; canRetry: boolean
}): React.JSX.Element {
  const { setSettingsOpen } = useStageSettings()
  const login = run ? runLoginText(run) : ''
  const stopped = [step?.label, step?.drawn ? '컷 그리기 멈춤' : '동작 만들기 멈춤'].filter(Boolean).join(' · ')
  const { reason, detail } = login ? { reason: stopped, detail: stop.text } : failureWords(stop.text, null, stopped)
  const canHelp = canRetry && step?.retry && run?.state === 'failed' && run.worker.type === 'cli'
  return (
    <>
      <span className="hint hint-warn pick-stop">{reason}</span>
      {run && login ? <>
        <span className="hint" tabIndex={0} aria-label="실행 계정과 로그인 안내">{login}</span>
        <RunLoginDetails run={run} />
      </> : null}
      {detail ? <details className="motion-error-detail"><summary>{login ? '실행 기록' : '자세히'}</summary>{detail}</details> : null}
      {canHelp ? <span className="pick-stop-help">
        {login ? <button type="button" className="btn btn-sm" onClick={() => setSettingsOpen(true)}>설정 열기</button>
          : <span className="hint" tabIndex={0} aria-label="실행 계정 안내">{runAccountText(run)} 원인을 확인한 뒤 「이어서 만들기」를 눌러 주세요.</span>}
      </span> : null}
    </>
  )
}
