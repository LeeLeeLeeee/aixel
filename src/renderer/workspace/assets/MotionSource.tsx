/**
 * W87 동작: the old 동작 고르기 (MotionPicker) on the character's work screen, at the 새 동작 place. The source is picked on
 * the second line (기본 동작, 내 동작, 다른 몸 틀 캐릭터의 동작, 만들다 멈춘 동작), the 모형 guide of the shown cut is drawn
 * over the picture, the cuts are the timeline's columns, and 「이 컷만 시험」 tries one cut before the motion is made
 * (`tryCut`: its pose picture and check notices, in that cut's place). The template's 보폭 · 빠르기 · 컷 수 and its
 * handles change only a 기본 동작.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { sameBody } from '../../../shared/bodyPlan'
import { isGameMotionName, normalizeMotionName } from '../../../shared/gameMotionNames'
import { motionForBody, motionGround, motionPose } from '../../../shared/bodyMotion'
import { posedModel } from '../../../shared/mannequinModel'
import { motionLength, type MotionDoc } from '../../../shared/mannequinMotion'
import {
  basisOf, clampValue, defaultValues, matchedParts, templateMotion, templatesFor, templateValues, type MotionTemplate
} from '../../../shared/motionTemplates'
import { HELD_ARMS, HELD_ARM_WORDS, holdsArmIn, strikingHand, type HeldArm } from '../../../shared/heldArm'
import { MODEL_FIRST, type MotionList, type MotionSummary, type PickInfo, type PickRequest, type PickTry } from '../../../shared/motions'
import { basicMotions } from '../../../shared/basicMotions'
import { useLibraryMotions } from '../../mannequin/useLibraryMotions'
import { MotionPick, type PickCard } from './MotionPick'
import { hasWorkedPoseCuts, idleCutsLocked, noIdleTemplate, poseOrigin, type PoseAction, type PoseSession } from '../../../shared/motionPose'
import type { Direction } from '../../../shared/rig'
import type { RunWorker } from '../../../shared/runs'
import { libraryCardLine, pickedName, pickGroups, twinWords } from '../../stage/pickCards'
import type { WorkspaceCheck, WorkspaceCommand } from '../contract'
import { WorkspaceTimeline } from '../timeline/WorkspaceTimeline'
import { timelineFrameIndex, timelineSpans, useTimelinePlayback } from '../timeline/playback'
import type { TimelineColumn, TimelineRow } from '../timeline/types'
import { drawGuide, handlePoint, previewHandles, seconds, TRY_RULE_LABELS, valueSteps, valueWords, type PickHandle } from './motionPickParts'
import type { CanvasAt } from './types'
import './motionSource.css'

type Choice = { kind: 'template' | 'default' | 'library'; id: string }

export interface SourceCard {
  choice: Choice
  title: string
  kind: string
  version?: number
  aiDraft?: boolean
  doc: MotionDoc
  parts: ReturnType<typeof matchedParts>
  otherBody: boolean
  /** The character whose own copy it is. */
  owner?: { assetId: string; name: string }
  problem?: string
  template: MotionTemplate | null
}

/** The values a 기본 동작 changes on the second line; the rest (몸 오르내림, 팔 흔들기) by the handles on the guide. */
const BAR_VALUES = ['stride', 'speed', 'cuts']
const TEMPLATE_ONLY = '기본 동작일 때만'
const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const keyOf = (choice: Choice): string => `${choice.kind}:${choice.id}`

/** A motion the press of its name stopped or left directions of (its 「이어서 만들기」). */
export function stoppedJobs(pick: PickInfo | undefined): PickInfo['jobs'] {
  return (pick?.jobs ?? []).filter((j) => !j.running && (!!j.stop || j.later.length > 0 || !!j.steps?.some((s) => s.state !== 'built')))
}

/** The 새 동작 place as it was left for the motion editor: its source, values and name, to come back to. */
export interface MotionMaking {
  seed: string
  dir: Direction | null
  cleanup: boolean
  choice: Choice | null
  values: Record<string, Record<string, number>>
  name: string | null
  selected: number
}

export interface MotionSourceArgs {
  sheet: boolean
  standing: boolean
  onPose: (session: PoseSession, details: boolean) => void
  onBlocks: () => void
  root: string
  assetId: string
  list: MotionList | null
  motions: MotionSummary[]
  /** The place's name: a template of that name is the first source. */
  seed: string
  dir: Direction | null
  cleanup: boolean
  busy: string | null
  buildingName: string | null
  setBusy: (busy: string | null) => void
  setNote: (text: string) => void
  /** Why nothing may be made now (자세 확정 전, 다른 동작 만드는 중, the AI's own why); null: it may. */
  makeWhy: string | null
  /** W99 k4: why a plan may not be asked now without a 모형 (another motion being made, the AI's own why); null: it may. */
  planWhy: string | null
  runWorker: () => RunWorker
  onOpenDoc: (id: string, making: MotionMaking) => void
  onBuilding: (name: string, resuming: boolean) => void
  onOpenDraft: (stageId: string) => void
  /** A stopped motion picked as the source: the place goes on with it (its 「이어서 만들기」). */
  onResume: (name: string) => void
  /** A source picked in the path's menu: the 새 동작 place opens on it. */
  onPick: (name: string) => void
  /** W99 k4 「계획 요청」: the new motion is made and waits on its plan; the place moves to it. */
  onPlanned: (stageId: string) => void
  /** The 새 동작 place is open (a source item is marked picked only there). */
  here: boolean
  /** Set when the place opens again after the motion editor. */
  making: MotionMaking | null
  reload: () => Promise<unknown>
}

export interface MotionSource {
  context?: PoseSession | null
  prepareStanding?: () => void
  /** W125: the motions to start a pose copy from, as pictures on this character's model. */
  picker?: React.ReactNode
  /** The 원본 list for the path's 「동작 ▾」 menu, and the held arm's choices (a body with arms). */
  items: WorkspaceCommand[]
  heldItems: WorkspaceCommand[]
  /** The template's values, the held arm and the name (after the source). */
  values: React.ReactNode
  timeline: React.ReactNode
  overlay: ((at: CanvasAt) => React.ReactNode) | undefined
  checks: WorkspaceCheck[]
  next: WorkspaceCommand
  state: string
  stateDetail?: string
  name: string
  /** A cut is being tried: nothing else is made meanwhile, whatever source is shown. */
  trying: boolean
  /** The motion's cut count and loop for the path (「· 6컷 · 반복」). */
  words: string
  /** 「동작 편집기에서 열기」: the picked motion as a key motion in the motion editor. */
  openEditor?: WorkspaceCommand
  /** W99 k4: a 기본 동작 built from the 모형's own cuts (the path before the AI plan), kept in the 「동작 ▾」 menu as 「모형 자세 그대로 만들기(예전 방식)」. */
  buildModel: WorkspaceCommand | null
}

/** One cut's small 모형 guide in the timeline. */
function GuideThumb({ fit, doc, cut, ground, size, held }: {
  fit: PickInfo['directions'][number]['fit']; doc: MotionDoc | null; cut: number; ground: 'floor' | 'none' | undefined
  size: { width: number; height: number }; held: HeldArm
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => { drawGuide(ref.current, fit, doc, cut, ground, size, held) }, [fit, doc, cut, ground, size, held])
  return <canvas ref={ref} className="ms-thumb" aria-hidden="true" />
}

export function useMotionSource(a: MotionSourceArgs): MotionSource | null {
  const { root, assetId, list } = a
  const [context, setContext] = useState<PoseSession | null>(null)
  const [why, setWhy] = useState('')
  useEffect(() => {
    let active = true
    if (list) void window.aixelMotions.pose({ root, assetId }, { type: 'list' }).then(
      data => { if (active) { setContext(now => now && same({ ...now, held: null }, { ...data, held: null }) ? { ...now, held: data.held } : data); setWhy('') } },
      error => { if (active) { setContext(null); setWhy(messageOf(error)) } })
    return () => { active = false }
  }, [root, assetId, list])
  const pick = list?.pick
  const canvas = pick?.canvas
  const fit = a.sheet ? pick?.fit : context?.fit
  const weapon = a.sheet ? !!pick?.weapon : context?.weapon ?? false
  const holding = pick?.held ?? context?.held
  /** W134: the arm just pressed on the 공격 card, until the held arm it is saved to (or another one) is read again. */
  const [strike, setStrike] = useState<'right' | 'left' | null>(null)
  useEffect(() => setStrike(null), [assetId, holding?.arm])
  const hand = strikingHand(strike && !a.sheet ? { arm: strike } : holding)
  const [request, setRequest] = useState('')
  const [standingCuts, setStandingCuts] = useState(1)
  const wasStanding = useRef(false)
  const { motions: library, error: libraryError } = useLibraryMotions(a.sheet ? null : root, list)
  const templates = useMemo(() => (fit ? templatesFor(fit) : []), [fit])
  const [choice, setChoice] = useState<Choice | null>(a.making?.choice ?? null)
  const [values, setValues] = useState<Record<string, Record<string, number>>>(a.making?.values ?? {})
  const [nameOverride, setNameOverride] = useState<string | null>(a.making?.name ?? null)
  const [selected, setSelected] = useState(a.making?.selected ?? 0)
  const [playing, setPlaying] = useState(false)
  const [repeat, setRepeat] = useState(true)
  /** The cut being tried: its place is kept while the request runs, whatever cut is shown. */
  const [tryRun, setTryRun] = useState<{ key: string; cut: number; at: number } | null>(null)
  const [lastTry, setLastTry] = useState<(PickTry & { key: string; cut: number; label: string }) | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [grabNote, setGrabNote] = useState<string | null>(null)

  const prepareStanding = (): void => {
    setNameOverride(null)
    setRequest('')
    setStandingCuts(1)
  }
  useLayoutEffect(() => {
    if (wasStanding.current && !a.standing) prepareStanding()
    wasStanding.current = a.standing
  }, [a.standing])

  const rightDocs = useMemo(() => fit ? templates.map((t) => templateMotion(t, values[t.id] ?? defaultValues(t, weapon), basisOf(fit), !a.sheet)) : [], [fit, templates, values, weapon, a.sheet])
  // Only the 공격 is another motion with the left arm; the others stay the same ones, so their pictures are not drawn again.
  const templateDocs = useMemo(() => !fit || !hand ? rightDocs : templates.map((t, i) => isGameMotionName(t.name, 'attack')
    ? templateMotion(t, values[t.id] ?? defaultValues(t, weapon), basisOf(fit, hand), !a.sheet) : rightDocs[i]), [rightDocs, hand])
  const cards: SourceCard[] = useMemo(() => {
    if (!fit) return []
    return [
      ...templates.map((template, i): SourceCard => {
        const doc = templateDocs[i]
        return { choice: { kind: 'template', id: template.id }, title: template.label, kind: '기본 동작', doc, parts: matchedParts(doc, fit), otherBody: false, template }
      }),
      // 「서 있기」 has its own button here.
      ...(a.sheet ? pick?.defaults ?? [] : basicMotions(fit).filter(({ id, name }) => !id.startsWith('template:') && name !== '서 있기')).map(({ id, doc }): SourceCard => ({
        choice: { kind: 'default', id }, title: doc.name, kind: '기본 동작', doc, parts: matchedParts(doc, fit), otherBody: false, template: null
      })),
      // The motion as it is now, confirmed or not (version 0). The options are the confirmed ones, once the parts are.
      ...(a.sheet ? [] : library?.items ?? []).flatMap((item): SourceCard[] => {
        const view = library!.views.get(item.id)
        if (!view || !sameBody(view.document, fit) || pick?.options.find(({ id }) => id === item.id)?.problem) return []
        const doc = view.document as MotionDoc
        return [{ choice: { kind: 'library', id: item.id }, title: doc.name, kind: '내 동작', version: view.confirmWhy ? view.version ?? 0 : 0, doc,
          parts: matchedParts(doc, fit), otherBody: false, owner: item.owner, template: null }]
      }),
      ...(pick?.options ?? []).filter((option) => a.sheet || option.problem || !sameBody(option.doc, fit)).map((option): SourceCard => ({
        choice: { kind: 'library', id: option.id }, title: option.name, kind: libraryCardLine(option), version: option.version, aiDraft: option.aiDraft,
        doc: option.doc, parts: matchedParts(option.doc, fit), otherBody: !sameBody(option.doc, fit), problem: option.problem, template: null
      }))
    ]
  }, [fit, pick, templates, templateDocs, a.sheet, library])
  const groups = pickGroups(cards)
  const card = a.standing ? cards.find(c => c.template && isGameMotionName(c.template.name, 'idle'))
    : cards.find((c) => choice && keyOf(c.choice) === keyOf(choice))
    ?? (a.sheet ? cards.find((c) => c.template?.name === a.seed) ?? groups.templates[0] ?? groups.fits[0] : null)
  const doc = card?.doc ?? null
  const adapted = useMemo(() => fit && doc && !card?.problem ? motionForBody(doc, fit) : null, [fit, doc, card?.problem])
  const ground = adapted && doc ? motionGround(doc) : undefined
  const held: HeldArm = adapted && doc && holdsArmIn(doc) ? pick?.held?.arm ?? 'none' : 'none'
  const direction = pick?.directions.find((d) => d.dir === a.dir) ?? pick?.directions[0] ?? null
  // A trial belongs to what it was asked with (원본과 값, 방향과 그 부위 판, 잡는 팔, 자동 정리); shown only while that is picked.
  const tryKey = useMemo(() => JSON.stringify([card?.choice, doc, direction?.dir, pick?.ready, pick?.held?.arm, a.cleanup]), [card?.choice.kind, card?.choice.id, doc, direction?.dir, pick?.ready, pick?.held?.arm, a.cleanup])
  const trying = tryRun?.key === tryKey ? tryRun : null
  const tried = lastTry?.key === tryKey ? lastTry : null
  const count = doc?.cuts.length ?? 0
  const sel = Math.min(selected, Math.max(0, count - 1))
  const columns: TimelineColumn[] = useMemo(() => (doc?.cuts ?? []).map((c, i) => ({ id: `cut-${i}`, label: `${i + 1}`, durationMs: c.ms, note: c.label })), [doc])
  const spans = timelineSpans(columns)
  const total = doc ? motionLength(doc.cuts) : 0
  const play = useTimelinePlayback({ startMs: 0, endMs: total, selectedMs: spans[sel]?.startMs ?? 0, playing, setPlaying, repeat, setRepeat })
  const shown = playing ? Math.max(0, timelineFrameIndex(spans, play.sceneMs)) : sel
  const asked = card?.choice.kind === 'library' ? pick?.drafts?.findLast((d) => d.libraryId === card.choice.id)?.name : undefined
  const name = a.buildingName ?? nameOverride ?? (!a.sheet ? a.standing ? a.seed : card?.doc.name ?? a.seed : card ? pickedName(asked ?? card.doc.name, a.motions) : '')

  const copy = !a.sheet ? context?.copies.findLast(c => normalizeMotionName(c.name) === normalizeMotionName(name)) : undefined
  const poseTemplate = card?.template ?? (!a.standing ? templates.find(t => t.name === name.trim()) : undefined)
  const idleCuts = poseTemplate && isGameMotionName(poseTemplate.name, 'idle') ? poseTemplate.values.find(v => v.id === 'cuts') : undefined
  const idleCopyId = a.here && idleCuts ? copy?.id : undefined
  const [copyView, setCopyView] = useState<PoseSession['view']>()
  useEffect(() => {
    let active = true
    setCopyView(undefined)
    if (idleCopyId) void window.aixelMotions.pose({ root, assetId }, { type: 'open', id: idleCopyId }).then(
      data => { if (active) setCopyView(data.view) },
      error => { if (active) setWhy(messageOf(error)) })
    return () => { active = false }
  }, [root, assetId, idleCopyId, list])

  useEffect(() => {
    if (!tryRun) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [tryRun])

  // The handles a person drags on the guide (a foot the 보폭, a hand the 팔 흔들기, the body's root its 오르내림).
  const handleIds = card?.template && !card.problem ? card.template.values.map((v) => v.id).join(',') : ''
  const handles = useMemo(() => {
    if (!handleIds || !adapted || !direction) return []
    return previewHandles(direction.fit, posedModel(direction.fit, motionPose(direction.fit, adapted, shown), ground), new Set(handleIds.split(',')))
  }, [handleIds, adapted, direction, shown, ground])
  const grabbing = useRef<{ handle: PickHandle; points: { value: number; x: number; y: number }[]; box: DOMRect; k: number } | null>(null)

  const pickCard = (next: SourceCard): void => {
    setChoice(next.choice)
    setNameOverride(null)
    setSelected(0)
    setPlaying(false)
  }
  const open = async (action: PoseAction, details = false) => {
    if (a.busy) return
    a.setBusy('자세 여는 중')
    try {
      const data = await window.aixelMotions.pose({ root, assetId }, action)
      setContext(data)
      a.onPose(data, details)
    } catch (e) {
      a.setNote(messageOf(e))
    } finally {
      a.setBusy(null)
    }
  }
  // 「없음」 and 「둘 다」 say nothing about which arm strikes: the press is for this 공격 only, and what the character holds stays.
  const strikeOnly = holding?.arm === 'none' || holding?.arm === 'both'
  const strikeWith = (arm: 'right' | 'left'): void => {
    setStrike(arm)
    if (!strikeOnly && holding?.arm !== arm) void setHeld(arm)
  }
  const setHeld = async (arm: HeldArm): Promise<void> => {
    if (a.busy) return
    a.setBusy('잡는 팔 바꾸는 중')
    try {
      await window.aixelMotions.heldArm({ root: a.root, assetId: a.assetId }, arm)
      await a.reload()
    } catch (e) {
      setStrike(null)
      a.setNote(messageOf(e))
    } finally {
      a.setBusy(null)
    }
  }
  const stopped = stoppedJobs(pick)
  const listed: [string, SourceCard][] = [
    ...groups.templates.map((c): [string, SourceCard] => ['새 동작', c]),
    ...groups.fits.map((c): [string, SourceCard] => ['내 동작', c]),
    ...groups.others.flatMap(({ reason, cards: list }) => list.map((c): [string, SourceCard] => [reason ? '쓸 수 없음' : '다른 몸 틀', c]))
  ]
  const labels = listed.map(([prefix, c]) =>
    `${prefix} · ${c.template?.name ?? c.title}${c.problem ? '' : c.otherBody ? ` · 맞음 ${c.parts.match}/${c.parts.total}` : c.template ? '' : ` · ${c.doc.cuts.length}컷`}`)
  // W91 ⑤: two lines that read the same say which 판, character or day each is.
  const twins = twinWords(listed.map(([, c], i) => ({ label: labels[i],
    option: c.choice.kind === 'library' ? pick?.options.find((option) => option.id === c.choice.id) ?? { id: c.choice.id, version: c.version!, madeFor: c.owner?.name } : undefined })))
  const items: WorkspaceCommand[] = [
    ...listed.map(([, c], i): WorkspaceCommand => ({
      id: `source-${keyOf(c.choice)}`, on: !!card && keyOf(card.choice) === keyOf(c.choice) && a.here,
      label: twins[i] ? `${labels[i]} · ${twins[i]}` : labels[i],
      disabledWhy: c.problem ?? null, run: () => { pickCard(c); a.onPick(c.doc.name) }
    })),
    // A walk being made again has two copies; the older one opens from its own 다듬기 screen.
    ...(a.sheet ? [] : context?.copies ?? []).filter((c, i, all) => !all.slice(i + 1).some(n => n.name === c.name)).map((c): WorkspaceCommand => ({ id: `pose-${c.id}`, label: `자세 · ${c.name}${c.version ? ' · 자세 정함' : ''}`, run: () => void open({ type: 'open', id: c.id }) })),
    ...stopped.map((j): WorkspaceCommand => ({ id: `job-${j.name}`, label: `만들다 멈춘 동작 · ${j.name}`, run: () => a.onResume(j.name) }))
  ]
  const heldItems: WorkspaceCommand[] = holding ? HELD_ARMS.map((arm) => ({
    id: `held-${arm}`, label: `잡는 팔 · ${HELD_ARM_WORDS[arm]}${holding.guessed && holding.arm === arm ? ' (짐작)' : ''}`, on: holding.arm === arm, disabledWhy: a.busy, run: () => void setHeld(arm)
  })) : []

  if (!a.sheet) {
    const template = poseTemplate
    const currentValues = template && (a.standing ? { ...defaultValues(template, weapon), cuts: standingCuts }
      : values[template.id] ?? defaultValues(template, weapon))
    const saved = copyView?.id === copy?.id ? copyView : undefined
    const savedDoc = saved?.document.kind === 'motion' ? saved.document : undefined
    const cutsWhy = copy && (!savedDoc ? why || '사본 읽는 중'
      : hasWorkedPoseCuts(copy, savedDoc) ? idleCutsLocked
      : savedDoc.from?.template !== template?.id ? '다른 원본에서 시작한 사본입니다' : null)
    const cutsInUse = savedDoc?.cuts.length ?? (copy ? undefined : currentValues?.cuts ?? idleCuts?.value)
    const chooseCuts = async (cuts: number) => {
      if (!copy) {
        if (a.standing) setStandingCuts(cuts)
        else if (template) setValues({ ...values, [template.id]: { ...currentValues, cuts } })
        return
      }
      if (!saved || cutsWhy || a.busy) return
      a.setBusy('컷 수 바꾸는 중')
      try {
        const data = await window.aixelMotions.pose({ root, assetId }, { type: 'resizeIdle', id: copy.id, hash: saved.hash, cuts })
        setCopyView(data.view)
      } catch (error) {
        a.setNote(messageOf(error))
      } finally {
        a.setBusy(null)
      }
    }
    const input: Extract<PoseAction, { type: 'create' }> = {
      type: 'create', name, request, template: template?.id, values: currentValues,
      source: card?.version !== undefined ? { id: card.choice.id, version: card.version } : undefined,
      preset: card?.choice.kind === 'default' ? card.choice.id : undefined,
      ...(poseTemplate && isGameMotionName(poseTemplate.name, 'attack') && { arm: hand ?? 'right' })
    }
    const start = (details: boolean) => {
      if (copy && copy.origin !== poseOrigin(input) &&
        !window.confirm('같은 이름의 사본은 다른 원본에서 시작했습니다. 저장된 사본을 열까요? 취소하면 이름을 바꿀 수 있습니다.')) return
      return open(copy ? { type: 'open', id: copy.id } : input, details)
    }
    const next: WorkspaceCommand = context ? {
      id: 'open-pose', label: copy ? '자세 열기' : '자세 만들기',
      disabledWhy: a.busy ?? (a.standing && !card?.template ? noIdleTemplate : !name.trim() ? '이름을 입력하세요' : card?.problem),
      run: () => void start(false)
    } : { id: 'blocks', label: '모형 맞추기', run: a.onBlocks, disabledWhy: a.busy }
    const groupOf = (c: SourceCard): string => c.problem ? '쓸 수 없음' : c.otherBody ? '다른 몸 틀' : c.choice.kind !== 'library' ? '기본 동작'
      : !c.owner ? '내 동작' : c.owner.assetId === assetId ? '이 캐릭터의 동작' : '다른 캐릭터의 동작'
    const order = ['내 동작', '이 캐릭터의 동작', '다른 캐릭터의 동작', '기본 동작', '다른 몸 틀', '쓸 수 없음']
    const strikeTools = (name: string): React.ReactNode => {
      const saved = context?.copies.some((c) => normalizeMotionName(c.name) === normalizeMotionName(name))
      const words = [holding?.guessed && !strikeOnly && !strike && '앱이 짐작한 팔', strikeOnly && strike && `이 공격에만 · 잡는 팔 「${HELD_ARM_WORDS[holding!.arm]}」 그대로`,
        saved && `저장된 「${name}」은 만들 때의 팔 그대로`].filter(Boolean).join(' · ')
      return <div className="mb-tools" role="group" aria-label="치는 팔">
        <span>치는 팔</span>
        {(['right', 'left'] as const).map((arm) => <button key={arm} type="button" className="btn" aria-pressed={(hand ?? 'right') === arm} disabled={!!a.busy}
          onClick={() => strikeWith(arm)}>{HELD_ARM_WORDS[arm]}</button>)}
        {words && <small>{words}</small>}
      </div>
    }
    const pickCards: PickCard[] = [
      { key: 'empty', group: '내 동작', name: '＋ 빈 동작', words: '빈 컷 두 개로 시작', motion: null },
      ...cards.map((c): PickCard => ({ key: keyOf(c.choice), group: groupOf(c), name: c.template?.name ?? c.title,
        words: [c.owner?.assetId !== assetId && c.owner?.name, c.otherBody && `맞는 부위 ${c.parts.match}/${c.parts.total}`].filter(Boolean).join(' · '), motion: c.doc, problem: c.problem,
        ...(holding && c.template && isGameMotionName(c.template.name, 'attack') && { tools: strikeTools(c.template.name) }) }))
    ].sort((x, y) => order.indexOf(x.group) - order.indexOf(y.group))
    const picked = card ? keyOf(card.choice) : template ? keyOf({ kind: 'template', id: template.id }) : 'empty'
    const picker = context && !a.standing ? <MotionPick root={root} session={context} cards={pickCards} open={picked}
      note={libraryError || (library ? '' : '동작 읽는 중…')}
      action={<button type="button" className="btn" disabled={!!next.disabledWhy} title={next.disabledWhy ?? undefined} onClick={next.run}>
        {copy ? `저장된 「${copy.name}」 자세 열기` : '이 동작으로 자세 만들기'}</button>}
      onPick={(key) => {
        const found = cards.find((c) => keyOf(c.choice) === key)
        if (found) pickCard(found)
        else {
          setChoice(null)
          setNameOverride(null)
        }
        a.onPick(found?.doc.name ?? pickedName('새 동작', context.copies))
      }} /> : undefined
    return { context, picker, items, heldItems, name, next, prepareStanding, words: template ? ` · ${template.label}` : '',
      timeline: null, checks: [], trying: false, overlay: undefined, buildModel: null,
      state: context ? copy ? '저장된 사본' : template || card ? '캐릭터용 사본으로 시작' : '빈 키 두 개로 시작' : why || '모형 읽는 중',
      values: <>
        <input className="ws-input" aria-label="동작 이름" value={name} onChange={e => setNameOverride(e.target.value)} />
        <input className="ws-input" aria-label="자세 요청" placeholder="자세 메모 (선택)" value={request} onChange={e => setRequest(e.target.value)} />
        {template && idleCuts && <details><summary>틀 ▾</summary>
          <label>컷 수 <select value={cutsInUse ?? ''} disabled={!!(a.busy || cutsWhy)} title={cutsWhy || undefined}
            onChange={e => void chooseCuts(Number(e.target.value))}>
            {cutsInUse === undefined && <option value="">{why || '사본 읽는 중'}</option>}
            {cutsInUse !== undefined && !idleCuts.choices?.includes(cutsInUse) && <option value={cutsInUse}>{cutsInUse}컷</option>}
            {idleCuts.choices?.map(cuts => <option key={cuts} value={cuts}>{cuts}컷</option>)}
          </select></label>
          {savedDoc && cutsWhy && <span>{cutsWhy}</span>}
        </details>}
        {context && <button className="ws-btn" type="button" title="동작 편집기에서 열기"
          disabled={!!next.disabledWhy} onClick={() => void start(true)}>더 보기</button>}
      </>
    }
  }
  if (pick?.planOnly && !fit) return { ...planOnlySource(a, pick.planOnly, choice, setChoice, nameOverride, setNameOverride), ...(heldItems.length && { heldItems }), prepareStanding }
  if (!pick || !fit || !canvas || !direction) return null

  const setValue = (template: MotionTemplate, id: string, n: number): void => {
    const def = template.values.find((v) => v.id === id)!
    setValues({ ...values, [template.id]: { ...(values[template.id] ?? defaultValues(template, weapon)), [id]: clampValue(def, n) } })
  }
  const grab = (h: PickHandle, k: number, event: React.PointerEvent<HTMLElement>): void => {
    const template = card?.template
    const def = template?.values.find((v) => v.id === h.value)
    const box = event.currentTarget.parentElement?.getBoundingClientRect()
    if (!template || !def || !box) return
    event.preventDefault()
    setPlaying(false)
    const current = values[template.id] ?? defaultValues(template, weapon)
    const steps = Math.min(41, Math.round((def.max - def.min) / def.step) + 1)
    const points: { value: number; x: number; y: number }[] = []
    for (let i = 0; i < steps; i++) {
      const value = clampValue(def, def.min + ((def.max - def.min) * i) / (steps - 1))
      const made = templateMotion(template, { ...current, [def.id]: value }, basisOf(fit, hand))
      const model = posedModel(direction.fit, motionPose(direction.fit, motionForBody(made, fit), shown), motionGround(made))
      const at = handlePoint(direction.fit, model, h.part, h.tip)
      if (at) points.push({ value, ...at })
    }
    const spread = (axis: 'x' | 'y'): number => Math.max(...points.map((p) => p[axis])) - Math.min(...points.map((p) => p[axis]))
    if (!points.length || Math.max(spread('x'), spread('y')) < 1) {
      setGrabNote(`컷 ${shown + 1} · ${def.label} 이동 없음`)
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    grabbing.current = { handle: h, points, box, k }
    setGrabNote(`${def.label} 조절 중`)
  }
  const drag = (event: React.PointerEvent<HTMLElement>): void => {
    const g = grabbing.current
    const template = card?.template
    const def = template?.values.find((v) => v.id === g?.handle.value)
    if (!g || !template || !def) return
    const x = (event.clientX - g.box.left) / g.k
    const y = (event.clientY - g.box.top) / g.k
    const far = (p: { x: number; y: number }): number => Math.hypot(p.x - x, p.y - y)
    const best = g.points.reduce((p, q) => (far(q) < far(p) ? q : p))
    setValue(template, def.id, best.value)
    setGrabNote(`${def.label} ${valueWords(def, best.value)}${best.value === def.min || best.value === def.max ? ' · 범위 끝' : ''}`)
  }
  const letGo = (): void => {
    grabbing.current = null
    setGrabNote(null)
  }

  const partsReady = (dir: Direction | null): boolean => dir === null
    ? !!pick.ready.find(({ stageId }) => stageId === '06-parts')?.version
    : !!pick.ready.find(({ stageId }) => stageId === `08-parts-${dir}`)?.version
  const tryWhy = card?.problem ?? (tryRun ? '시험 중' : a.busy ?? (!card ? '고른 동작 없음' : !partsReady(direction.dir) ? `${direction.label} · 부위 확정 필요` : null))
  const tryCut = async (cut: number): Promise<void> => {
    if (!card || tryWhy) return
    const label = `${direction.label} 컷 ${cut + 1}`
    setPlaying(false)
    setLastTry(null)
    setTryRun({ key: tryKey, cut, at: Date.now() })
    setNow(Date.now())
    try {
      const answer = await window.aixelMotions.tryCut({ root: a.root, assetId: a.assetId }, card.doc, cut, direction.dir, !a.cleanup)
      setLastTry({ ...answer, key: tryKey, cut, label })
    } catch (e) {
      a.setNote(`컷 ${cut + 1} 시험 실패 · ${messageOf(e)}`)
    } finally {
      setTryRun(null)
    }
  }
  const typedName = name.trim().normalize('NFC').toLowerCase()
  const existing = a.motions.find((m) => m.name.normalize('NFC').toLowerCase() === typedName)
  const job = pick.jobs.find((j) => j.name.normalize('NFC').toLowerCase() === typedName) ?? null
  const openDraft = existing?.canDiscard ? existing : null
  const buildWhy = pick.why ?? card?.problem ?? (!card ? '고른 동작 없음' : !name.trim() ? '동작 이름 필요'
    : job?.running ? '이 동작 만드는 중' : job?.steps?.some((s) => s.redo) ? '컷 재요청 결과를 받거나 버리기 먼저'
      : existing ? '이미 있는 이름' : tryRun ? '시험 중' : a.makeWhy)
  // W99 k4 ②안: a new motion (기본 동작) is planned by the AI first; the picked motion goes along as a reference only.
  // A motion of the library (내 동작, 다른 몸 틀) is still built from its own cuts as before.
  const plans = !!card && card.choice.kind !== 'library'
  // 리뷰 12: the AI plan needs the 기준 판 only, not what the 모형 ways wait on (자세 확정, 부위). 리뷰 8: a direction other
  // than the base one is made from the 모형's direction, the old way; the plan is not asked for it on the base picture.
  const planWhyNow = !card ? '고른 동작 없음' : !name.trim() ? '동작 이름 필요' : job?.running ? '이 동작 만드는 중'
    : job?.steps?.some((s) => s.redo) ? '컷 재요청 결과를 받거나 버리기 먼저'
    : existing ? '이미 있는 이름' : tryRun ? '시험 중' : a.dir ? `${direction?.label ?? '이 방향'} 동작은 「모형 자세 그대로 만들기(예전 방식)」로 만듭니다` : a.planWhy
  const requestPlan = async (): Promise<void> => {
    if (!card || planWhyNow) return
    a.setBusy(`${name} 계획 요청 중`)
    try {
      const answer = await window.aixelMotions.planMotion({ root: a.root, assetId: a.assetId }, {
        name: name.trim(), loop: card.doc.loop !== false,
        reference: { name: card.title, ...(card.version !== undefined && { motionId: card.choice.id, version: card.version }) }
      }, a.runWorker())
      await a.reload()
      a.onPlanned(answer.stageId)
      a.setNote(answer.error ? `「${name.trim()}」 계획 요청 안 됨 · ${answer.error}` : `「${name.trim()}」 계획 중`)
    } catch (e) {
      a.setNote(messageOf(e))
    } finally {
      a.setBusy(null)
    }
  }
  const build = async (fromModel = false): Promise<void> => {
    if (plans && !fromModel) return requestPlan()
    if (!card || buildWhy) return
    a.setBusy(`${name} 만드는 중`)
    try {
      const { id, kind } = card.choice
      const motion: PickRequest['motion'] = kind === 'template' ? { kind, doc: card.doc } : kind === 'default' ? { kind, id }
        : { kind, id, version: pick.options.find((option) => option.id === id)!.version }
      const started = await window.aixelMotions.pick({ root: a.root, assetId: a.assetId }, { name: name.trim(), motion, skipCutCleanup: !a.cleanup }, a.runWorker())
      a.onBuilding(started.job.name, started.resumed)
      a.setNote(`「${started.job.name}」 ${started.resumed ? '이어서 ' : ''}만드는 중`)
      await a.reload()
    } catch (e) {
      a.setNote(messageOf(e))
    } finally {
      a.setBusy(null)
    }
  }
  const openEditor: WorkspaceCommand = {
    id: 'key-edit', label: '동작 편집기에서 열기', disabledWhy: !card ? '고른 동작 없음' : a.busy,
    run: () => {
      if (!card) return
      void (async () => {
        const { id, kind } = card.choice
        const docId = kind === 'library' ? id
          : await window.aixelMotions.keyEdit({ root: a.root, assetId: a.assetId }, { ...card.doc, name }, kind === 'default' ? id : undefined)
        a.onOpenDoc(docId, { seed: a.seed, dir: a.dir, cleanup: a.cleanup, choice: card.choice, values, name: nameOverride, selected: sel })
      })().catch((e: unknown) => a.setNote(messageOf(e)))
    }
  }

  // ── 둘째 줄: 기본 동작의 값(다른 원본이면 흐림), 이름 ──
  const template = card?.template ?? null
  const now_ = template ? values[template.id] ?? defaultValues(template, weapon) : null
  const barValues = BAR_VALUES.map((id) => {
    const def = template ? templateValues(template, weapon).find((v) => v.id === id) : null
    const label = id === 'stride' ? '보폭' : id === 'speed' ? '빠르기' : '컷 수'
    if (!def || !now_) {
      return <select key={id} className={`ws-input ms-value ms-${id}`} aria-label={label} disabled title={TEMPLATE_ONLY} value=""><option value="">{label}</option></select>
    }
    const steps = valueSteps(def)
    const at = now_[id] ?? def.value
    const named = steps.find((s) => s.value === at)
    return (
      <select key={id} className={`ws-input ms-value ms-${id}`} aria-label={label} title={`${label} · ${valueWords(def, at)}`} value={named ? String(at) : ''}
        onChange={(e) => setValue(template!, id, Number(e.target.value))}>
        {named ? null : <option value="">{id === 'cuts' ? valueWords(def, at) : `${label} ${valueWords(def, at)}`}</option>}
        {steps.map((s) => <option key={s.value} value={String(s.value)}>{id === 'cuts' ? s.text : `${label} ${s.text}`}</option>)}
      </select>
    )
  })
  const valuesBar = <>
    {barValues}
    <button type="button" className="ws-btn" disabled={!template} title={template ? undefined : TEMPLATE_ONLY}
      onClick={() => { if (template) { setValues({ ...values, [template.id]: defaultValues(template, weapon) }) } }}>기본값</button>
    <input className="ws-input ms-name" aria-label="만들 동작 이름" title="만들 동작 이름" maxLength={80} value={name} readOnly={!!a.buildingName} onChange={(e) => setNameOverride(e.target.value)} />
  </>

  // ── 시간표 ──
  // 계획 검사에서 막힌 시험: no picture, only why.
  const tryBlocked = tried && !tried.image ? tried.text ?? '시험 그림 없음' : null
  const triedCell = tried ? (
    <span className="ms-tried">{tried.image ? <img src={tried.image} alt="" /> : null}
      <span className={tryBlocked || tried.issues?.length ? 'ms-word-warn' : 'ms-word'} title={tryBlocked ?? undefined}>{tryBlocked ? '막힘' : tried.issues?.length ? `알림 ${tried.issues.length}` : '알림 없음'}</span></span>
  ) : null
  const tryCells: Record<string, React.ReactNode> = {}
  columns.forEach(({ id }, i) => {
    if (trying?.cut === i) tryCells[id] = <span className="ms-word-blue">시험 중 · {Math.round((now - trying.at) / 1000)}초</span>
    else if (tried?.cut === i) tryCells[id] = triedCell
    else if (i === sel && !playing) {
      tryCells[id] = <button type="button" className="ws-btn ms-try" disabled={!!tryWhy} title={tryWhy ?? undefined} onClick={() => void tryCut(i)}>이 컷만 시험</button>
    }
  })
  const rows: TimelineRow[] = [
    { id: 'source', name: `원본 · ${card?.title ?? '없음'}`, cells: Object.fromEntries(columns.map(({ id }, i) => [id,
      <GuideThumb fit={direction.fit} doc={adapted} cut={i} ground={ground} size={canvas} held={held} />])) },
    { id: 'try', name: '시험 그림', cells: tryCells }
  ]
  const columnsWithTags = columns.map((c, i) => ({ ...c, note: trying?.cut === i ? '시험 중' : tried?.cut === i ? (tryBlocked ? '시험 막힘' : '시험함') : c.note }))
  const timeline = (
    <WorkspaceTimeline axis={{ kind: 'columns', columns: columnsWithTags }} rows={rows}
      selection={{ rowId: 'try', cutId: columns[sel]?.id ?? null }} playback={play}
      onCommand={(command) => {
        if (command.type === 'selectCut' || command.type === 'selectCell') {
          const i = columns.findIndex(({ id }) => id === command.cutId)
          if (i >= 0) { setPlaying(false); setSelected(i) }
        }
      }} />
  )

  // ── 그림 위: 고른 컷의 모형 안내(시험한 컷이면 시험 그림) ──
  const overlay = (at: CanvasAt): React.ReactNode => {
    const w = at.width * at.zoom
    const h = at.height * at.zoom
    const k = w / canvas.width
    const showTried = tried?.image && tried.cut === shown && !playing
    return (
      <div className="ms-guide" style={{ width: w, height: h }} aria-label={showTried ? '시험 그림' : '모형 안내'}>
        {showTried ? <>
          <img src={tried.image!} alt="" style={{ width: w, height: h }} />
          <span className="ms-caption">AI에 보낼 자세 그림 · {tried.label}{tried.cleanedCells !== undefined ? ` · 자동 정리 ${tried.cleanedCells}칸` : ''}</span>
        </> : <>
          <GuideBig fit={direction.fit} doc={adapted} cut={shown} ground={ground} size={canvas} held={held} width={w} height={h} />
          {!playing ? handles.map((handle) => {
            const def = card?.template?.values.find((v) => v.id === handle.value)
            return <button key={handle.part} type="button" className={`ms-handle${handle.tip ? '' : ' ms-handle-root'}`}
              aria-label={`${handle.label} 끌어 ${def?.label ?? ''} 바꾸기`} title={`${handle.label} · ${def?.label ?? ''}`} disabled={!!a.busy}
              style={{ left: handle.x * k, top: handle.y * k }}
              onPointerDown={(e) => grab(handle, k, e)} onPointerMove={drag} onPointerUp={letGo} onPointerCancel={letGo} />
          }) : null}
        </>}
      </div>
    )
  }

  const checks: WorkspaceCheck[] = [
    ...(tried?.text ? [{ id: 'try-text', level: tryBlocked ? 'block' as const : 'warn' as const, label: tried.text, where: `컷 ${tried.cut + 1}` }] : []),
    ...(tried?.issues ?? []).map((issue, i): WorkspaceCheck => ({
      id: `try-${i}`, level: 'warn', label: `${TRY_RULE_LABELS[issue.rule ?? ''] ?? '시험 검사'} · ${issue.text}`, where: `컷 ${tried!.cut + 1}`
    }))
  ]
  const missing = card && !card.problem ? card.parts.missing : []
  const state = grabNote ?? (trying ? `컷 ${trying.cut + 1} 시험 중 · ${Math.round((now - trying.at) / 1000)}초`
    : tried ? tryBlocked ? `컷 ${tried.cut + 1} 시험 막힘 · ${tryBlocked}` : `컷 ${tried.cut + 1} 시험 끝 · 알림 ${tried.issues?.length ?? 0}`
      : card?.problem ? card.problem
        : card?.otherBody ? `움직일 부위 ${card.parts.match}개 · 빠진 부위 ${missing.length}개${missing.length ? `(${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ' 등' : ''})` : ''}`
          : card ? `${card.kind} · ${count}컷 · ${seconds(total)}` : '고른 동작 없음')
  const blockedByFoot = tryBlocked?.match(/(왼발|오른발)이 바닥에 닿지 않음/)?.[1]
  const shortState = !grabNote && !trying && tried && tryBlocked ? `컷 ${tried.cut + 1} · ${blockedByFoot ? `${blockedByFoot} 뜸` : '시험 막힘 · 검사 보기'}`
    : !grabNote && !trying && !tried && card?.version !== undefined && !card.problem && !card.otherBody
      ? `${card.aiDraft ? 'AI 초안' : '내 동작'} ${card.version}판 · ${count}컷 · ${seconds(total)}` : state
  return {
    items, heldItems, prepareStanding, values: valuesBar, timeline, overlay, checks, state: shortState, stateDetail: state, name, trying: !!tryRun,
    words: card ? ` · ${count}컷${card.doc.loop === false ? '' : ' · 반복'}` : '',
    next: openDraft ? { id: 'open-draft', label: `「${openDraft.name}」 초안 열기`, run: () => a.onOpenDraft(openDraft.stageId), disabledWhy: a.busy }
      : { id: 'make', aiTask: plans ? 'motionPlan' : 'stage', label: plans ? '계획 요청' : `${name || '동작'} 만들기`, run: () => void build(), disabledWhy: plans ? planWhyNow : buildWhy },
    openEditor,
    buildModel: plans ? { id: 'build-model', label: '모형 자세 그대로 만들기(예전 방식)', run: () => void build(true), disabledWhy: openDraft ? '이미 있는 이름' : buildWhy } : null
  }
}

/** The shown cut's 모형 guide over the picture, at the canvas's size. */
function GuideBig({ fit, doc, cut, ground, size, held, width, height }: {
  fit: PickInfo['directions'][number]['fit']; doc: MotionDoc | null; cut: number; ground: 'floor' | 'none' | undefined
  size: { width: number; height: number }; held: HeldArm; width: number; height: number
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null)
  useEffect(() => { drawGuide(ref.current, fit, doc, cut, ground, size, held) }, [fit, doc, cut, ground, size, held])
  return <canvas ref={ref} className="ms-guide-canvas" data-cut={cut} style={{ width, height }} aria-hidden="true" />
}

/**
 * W99 k4: the 새 동작 place without a confirmed 모형. The person picks a 기본 동작 name (a reference only) and a name, and
 * 「계획 요청」 asks the AI for the plan from the confirmed 기준 그림; the ways that need the 모형 say so.
 */
function planOnlySource(a: MotionSourceArgs, plan: NonNullable<PickInfo['planOnly']>, choice: Choice | null, setChoice: (choice: Choice) => void,
  nameOverride: string | null, setNameOverride: (name: string) => void): MotionSource {
  const entry = plan.names.find(({ id }) => choice?.kind === 'template' && choice.id === id) ?? plan.names.find(({ name }) => name === a.seed) ?? plan.names[0]
  const name = a.buildingName ?? nameOverride ?? pickedName(entry.name, a.motions)
  const why = a.planWhy ?? (!name.trim() ? '동작 이름 필요' : a.motions.some((m) => m.name === name.trim()) ? '같은 이름의 동작이 있습니다' : null)
  const request = async (): Promise<void> => {
    if (why) return
    a.setBusy(`${name} 계획 요청 중`)
    try {
      const answer = await window.aixelMotions.planMotion({ root: a.root, assetId: a.assetId }, {
        name: name.trim(), loop: entry.loop, reference: { name: entry.label, ...(plan.body && { body: plan.body }) }
      }, a.runWorker())
      await a.reload()
      a.onPlanned(answer.stageId)
      a.setNote(answer.error ? `「${name.trim()}」 계획 요청 안 됨 · ${answer.error}` : `「${name.trim()}」 계획 중`)
    } catch (e) {
      a.setNote(messageOf(e))
    } finally {
      a.setBusy(null)
    }
  }
  const items: WorkspaceCommand[] = plan.names.map((n) => ({
    id: `source-template:${n.id}`, label: `새 동작 · ${n.name}`, on: n.id === entry.id && a.here,
    disabledWhy: null, run: () => { setChoice({ kind: 'template', id: n.id }); a.onPick(n.name) }
  }))
  const modelFirst = (id: string, label: string): WorkspaceCommand => ({ id, label, run: () => undefined, disabledWhy: MODEL_FIRST })
  const state = `모형 없이 AI 계획으로 · ${entry.name}${plan.body ? ` · ${plan.body}` : ''}`
  return {
    items, heldItems: plan.body ? HELD_ARMS.map((arm) => modelFirst(`held-${arm}`, `잡는 팔 · ${HELD_ARM_WORDS[arm]}`)) : [],
    values: <div className="wa-bar-group" role="group" aria-label="만들 동작">
      <input className="ws-input ms-name" aria-label="만들 동작 이름" title="만들 동작 이름" maxLength={80} value={name} readOnly={!!a.buildingName} onChange={(e) => setNameOverride(e.target.value)} />
    </div>,
    timeline: null, overlay: undefined, checks: [], state, name, trying: false, words: entry.loop ? ' · 반복' : '',
    next: { id: 'make', aiTask: 'motionPlan', label: '계획 요청', run: () => void request(), disabledWhy: why },
    openEditor: modelFirst('open-editor', '동작 편집기에서 열기'),
    buildModel: modelFirst('build-model', '모형 자세 그대로 만들기(예전 방식)')
  }
}
