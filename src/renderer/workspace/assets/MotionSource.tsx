/**
 * The 새 동작 place on the character's work screen: the motion to start from is picked as a picture (기본 동작, 내 동작,
 * 다른 몸 틀 캐릭터의 동작), and its poses open as this character's own copy, which the cuts are drawn from (W125).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { sameBody } from '../../../shared/bodyPlan'
import { isGameMotionName, normalizeMotionName } from '../../../shared/gameMotionNames'
import { type MotionDoc } from '../../../shared/mannequinMotion'
import {
  basisOf, defaultValues, matchedParts, templateMotion, templatesFor, type MotionTemplate
} from '../../../shared/motionTemplates'
import { HELD_ARMS, HELD_ARM_WORDS, strikingHand, type HeldArm } from '../../../shared/heldArm'
import { type MotionList, type PickInfo } from '../../../shared/motions'
import type { AssetViewpoint } from '../../../shared/mannequin'
import { viewWords } from '../../mannequin/ViewFilter'
import { basicMotions, basicViewpoints } from '../../../shared/basicMotions'
import { useLibraryMotions } from '../../mannequin/useLibraryMotions'
import { MotionPick, type PickCard } from './MotionPick'
import { hasWorkedPoseCuts, idleCutsLocked, noIdleTemplate, poseOrigin, type PoseAction, type PoseSession } from '../../../shared/motionPose'
import { libraryCardLine, pickedName, pickGroups, twinWords } from '../../stage/pickCards'
import { bodyPlanFor } from '../../../shared/bodyPlan'
import type { RunView } from '../../../shared/runs'
import type { useRunChoice } from '../../common/RunChoice'
import { useMotionSketch, type MotionSketchWork } from './MotionSketchWork'
import type { WorkspaceCommand } from '../contract'
import './motionSource.css'

type Choice = { kind: 'template' | 'default' | 'library'; id: string }

export interface SourceCard {
  viewpoints: AssetViewpoint[]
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

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const keyOf = (choice: Choice): string => `${choice.kind}:${choice.id}`

/** A motion the press of its name stopped or left directions of (its 「이어서 만들기」). */
export function stoppedJobs(pick: PickInfo | undefined): PickInfo['jobs'] {
  return (pick?.jobs ?? []).filter((j) => !j.running && (!!j.stop || j.later.length > 0 || !!j.steps?.some((s) => s.state !== 'built')))
}

export interface MotionSourceArgs {
  standing: boolean
  onPose: (session: PoseSession, details: boolean) => void
  onBlocks: () => void
  root: string
  assetId: string
  list: MotionList | null
  /** The place's name, which a new motion starts with. */
  seed: string
  busy: string | null
  buildingName: string | null
  setBusy: (busy: string | null) => void
  setNote: (text: string) => void
  /** A stopped motion picked as the source: the place goes on with it (its 「이어서 만들기」). */
  onResume: (name: string) => void
  /** A source picked in the path's menu: the 새 동작 place opens on it. */
  onPick: (name: string) => void
  /** The 새 동작 place is open (a source item is marked picked only there). */
  here: boolean
  reload: () => Promise<unknown>
  runs: RunView[]
  pickAI: ReturnType<typeof useRunChoice>
}

export interface MotionSource {
  context?: PoseSession | null
  prepareStanding?: () => void
  /** W125: the motions to start a pose copy from, as pictures on this character's model. */
  picker?: React.ReactNode
  /** The 원본 list for the path's 「동작 ▾」 menu, and the held arm's choices (a body with arms). */
  items: WorkspaceCommand[]
  heldItems: WorkspaceCommand[]
  values: React.ReactNode
  next: WorkspaceCommand
  /** W228: the 할 일 line while the 8-cut sketches are open. */
  work?: MotionSketchWork['work']
  state: string
  name: string
  /** The motion's cut count and loop for the path (「· 6컷 · 반복」). */
  words: string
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
  const fit = context?.fit
  const weapon = context?.weapon ?? false
  const holding = pick?.held ?? context?.held
  /** W134: the arm just pressed on the 공격 card, until the held arm it is saved to (or another one) is read again. */
  const [strike, setStrike] = useState<'right' | 'left' | null>(null)
  useEffect(() => setStrike(null), [assetId, holding?.arm])
  const hand = strikingHand(strike ? { arm: strike } : holding)
  const [request, setRequest] = useState('')
  const [standingCuts, setStandingCuts] = useState(1)
  const wasStanding = useRef(false)
  const { motions: library, error: libraryError } = useLibraryMotions(root, list)
  const templates = useMemo(() => (fit ? templatesFor(fit, context?.camera) : []), [fit, context?.camera])
  const [choice, setChoice] = useState<Choice | null>(null)
  const [values, setValues] = useState<Record<string, Record<string, number>>>({})
  const [nameOverride, setNameOverride] = useState<string | null>(null)
  /** W228: the 8-cut sketches are open in the picker's place. */
  const [sketching, setSketching] = useState(false)
  // Closed while the pose screen is over it, so the sketches are read again after it.
  const sketch = useMotionSketch({ open: sketching && !!context && !a.standing && a.here, root, assetId, runs: a.runs, pickAI: a.pickAI,
    onPose: (session) => { setContext(session); a.onPose(session, false) }, onBack: () => setSketching(false) })

  const prepareStanding = (): void => {
    setNameOverride(null)
    setRequest('')
    setStandingCuts(1)
  }
  useLayoutEffect(() => {
    if (wasStanding.current && !a.standing) prepareStanding()
    wasStanding.current = a.standing
  }, [a.standing])

  const rightDocs = useMemo(() => fit ? templates.map((t) => templateMotion(t, values[t.id] ?? defaultValues(t, weapon), basisOf(fit), true)) : [], [fit, templates, values, weapon])
  // Only the 공격 is another motion with the left arm; the others stay the same ones, so their pictures are not drawn again.
  const templateDocs = useMemo(() => !fit || !hand ? rightDocs : templates.map((t, i) => isGameMotionName(t.name, 'attack')
    ? templateMotion(t, values[t.id] ?? defaultValues(t, weapon), basisOf(fit, hand), true) : rightDocs[i]), [rightDocs, hand])
  const cards: SourceCard[] = useMemo(() => {
    if (!fit) return []
    return [
      ...templates.map((template, i): SourceCard => {
        const doc = templateDocs[i]
        return { viewpoints: basicViewpoints({ id: `template:${template.id}`, doc, name: template.name }), choice: { kind: 'template', id: template.id }, title: template.label, kind: '기본 동작', doc, parts: matchedParts(doc, fit), otherBody: false, template }
      }),
      // 「서 있기」 has its own button here.
      ...basicMotions(fit, context?.camera).filter(({ id, name }) => !id.startsWith('template:') && name !== '서 있기').map(({ id, doc, viewpoints }): SourceCard => ({
        viewpoints, choice: { kind: 'default', id }, title: doc.name, kind: '기본 동작', doc, parts: matchedParts(doc, fit), otherBody: false, template: null
      })),
      // The motion as it is now, confirmed or not (version 0). The options are the confirmed ones, once the parts are.
      ...(library?.items ?? []).flatMap((item): SourceCard[] => {
        const view = library!.views.get(item.id)
        if (!view || !sameBody(view.document, fit) || pick?.options.find(({ id }) => id === item.id)?.problem) return []
        const doc = view.document as MotionDoc
        return [{ viewpoints: item.viewpoints, choice: { kind: 'library', id: item.id }, title: doc.name, kind: '내 동작', version: view.confirmWhy ? view.version ?? 0 : 0, doc,
          parts: matchedParts(doc, fit), otherBody: false, owner: item.owner, template: null }]
      }),
      ...(pick?.options ?? []).filter((option) => option.problem || !sameBody(option.doc, fit)).map((option): SourceCard => ({
        viewpoints: option.viewpoints, choice: { kind: 'library', id: option.id }, title: option.name, kind: libraryCardLine(option), version: option.version, aiDraft: option.aiDraft,
        doc: option.doc, parts: matchedParts(option.doc, fit), otherBody: !sameBody(option.doc, fit), problem: option.problem, template: null
      }))
    ]
  }, [fit, pick, templates, templateDocs, library, context?.camera])
  const groups = pickGroups(cards)
  const card = a.standing ? cards.find(c => c.template && isGameMotionName(c.template.name, 'idle'))
    : cards.find((c) => choice && keyOf(c.choice) === keyOf(choice))
  const name = a.buildingName ?? nameOverride ?? (a.standing ? a.seed : card?.doc.name ?? a.seed)

  const copy = context?.copies.findLast(c => normalizeMotionName(c.name) === normalizeMotionName(name))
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

  const pickCard = (next: SourceCard): void => {
    setChoice(next.choice)
    setNameOverride(null)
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
  const otherView = (card: SourceCard): boolean => !!context && !!card.viewpoints.length && !card.viewpoints.includes(context.camera)
  listed.sort(([, a], [, b]) => Number(otherView(a)) - Number(otherView(b)))
  const labels = listed.map(([prefix, c]) =>
    `${prefix} · ${c.template?.name ?? c.title}${c.problem ? '' : c.otherBody ? ` · 맞음 ${c.parts.match}/${c.parts.total}` : c.template ? '' : ` · ${c.doc.cuts.length}컷`}`)
  // W91 ⑤: two lines that read the same say which 판, character or day each is.
  const twins = twinWords(listed.map(([, c], i) => ({ label: labels[i],
    option: c.choice.kind === 'library' ? pick?.options.find((option) => option.id === c.choice.id) ?? { id: c.choice.id, version: c.version!, madeFor: c.owner?.name } : undefined })))
  const items: WorkspaceCommand[] = [
    ...listed.map(([, c], i): WorkspaceCommand => ({
      id: `source-${keyOf(c.choice)}`, on: !!card && keyOf(card.choice) === keyOf(c.choice) && a.here,
      label: [labels[i], twins[i], otherView(c) && viewWords(c.viewpoints)].filter(Boolean).join(' · '),
      disabledWhy: c.problem ?? null, run: () => { pickCard(c); a.onPick(c.doc.name) }
    })),
    // A walk being made again has two copies; the older one opens from its own 다듬기 screen.
    ...(context?.copies ?? []).filter((c, i, all) => !all.slice(i + 1).some(n => n.name === c.name)).map((c): WorkspaceCommand => ({ id: `pose-${c.id}`, label: `자세 · ${c.name}${c.version ? ' · 자세 정함' : ''}`, run: () => void open({ type: 'open', id: c.id }) })),
    ...stopped.map((j): WorkspaceCommand => ({ id: `job-${j.name}`, label: `만들다 멈춘 동작 · ${j.name}`, run: () => a.onResume(j.name) }))
  ]
  const heldItems: WorkspaceCommand[] = holding ? HELD_ARMS.map((arm) => ({
    id: `held-${arm}`, label: `잡는 팔 · ${HELD_ARM_WORDS[arm]}${holding.guessed && holding.arm === arm ? ' (짐작)' : ''}`, on: holding.arm === arm, disabledWhy: a.busy, run: () => void setHeld(arm)
  })) : []

  const currentValues = poseTemplate && (a.standing ? { ...defaultValues(poseTemplate, weapon), cuts: standingCuts }
    : values[poseTemplate.id] ?? defaultValues(poseTemplate, weapon))
  const saved = copyView?.id === copy?.id ? copyView : undefined
  const savedDoc = saved?.document.kind === 'motion' ? saved.document : undefined
  const cutsWhy = copy && (!savedDoc ? why || '사본 읽는 중'
    : hasWorkedPoseCuts(copy, savedDoc) ? idleCutsLocked
    : savedDoc.from?.template !== poseTemplate?.id ? '다른 원본에서 시작한 사본입니다' : null)
  const cutsInUse = savedDoc?.cuts.length ?? (copy ? undefined : currentValues?.cuts ?? idleCuts?.value)
  const chooseCuts = async (cuts: number) => {
    if (!copy) {
      if (a.standing) setStandingCuts(cuts)
      else if (poseTemplate) setValues({ ...values, [poseTemplate.id]: { ...currentValues, cuts } })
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
    type: 'create', name, request, template: poseTemplate?.id, values: currentValues,
    source: card?.version !== undefined ? { id: card.choice.id, version: card.version } : undefined,
    preset: card?.choice.kind === 'default' ? card.choice.id : undefined,
    ...(poseTemplate && isGameMotionName(poseTemplate.name, 'attack') && { arm: hand ?? 'right' })
  }
  const start = (details: boolean) => {
    // Its own card is the copy itself, not another motion to start from.
    if (copy && card?.choice.id !== copy.id && copy.origin !== poseOrigin(input) &&
      !window.confirm('같은 이름의 사본은 다른 원본에서 시작했습니다. 저장된 사본을 열까요? 취소하면 이름을 바꿀 수 있습니다.')) return
    return open(copy ? { type: 'open', id: copy.id } : input, details)
  }
  const next: WorkspaceCommand = context ? {
    id: 'open-pose', label: copy ? '자세 열기' : '자세 만들기',
    disabledWhy: a.busy ?? (a.standing && context.fit.template !== 'crawler' && !card?.template ? noIdleTemplate : !name.trim() ? '이름을 입력하세요' : card?.problem),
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
  const sketchWhy = context && ['arm_l', 'arm_r', 'leg_l', 'leg_r'].some((chain) => !bodyPlanFor(context.fit).chains[chain]) ? '팔과 다리가 둘씩 있는 몸에서 씁니다' : undefined
  const pickCards: PickCard[] = [
    { key: 'empty', group: '내 동작', name: '＋ 빈 동작', words: '빈 컷 두 개로 시작', motion: null },
    { key: 'sketch', group: '내 동작', name: 'AI 그림 8컷으로 시작', words: '설명을 쓰면 AI가 그린 자세로 시작', motion: null, problem: sketchWhy },
    ...cards.map((c): PickCard => ({ viewpoints: c.viewpoints, key: keyOf(c.choice), group: groupOf(c), name: c.template?.name ?? c.title,
      words: [c.owner?.assetId !== assetId && c.owner?.name, c.otherBody && `맞는 부위 ${c.parts.match}/${c.parts.total}`].filter(Boolean).join(' · '), motion: c.doc, problem: c.problem,
      ...(holding && c.template && isGameMotionName(c.template.name, 'attack') && { tools: strikeTools(c.template.name) }) }))
  ].sort((x, y) => order.indexOf(x.group) - order.indexOf(y.group))
  const picked = card ? keyOf(card.choice) : poseTemplate ? keyOf({ kind: 'template', id: poseTemplate.id }) : 'empty'
  const picker = context && !a.standing ? <MotionPick root={root} session={context} cards={pickCards} open={picked}
    note={libraryError || (library ? '' : '동작 읽는 중…')}
    action={<button type="button" className="btn" disabled={!!next.disabledWhy} title={next.disabledWhy ?? undefined} onClick={next.run}>
      {copy ? `저장된 「${copy.name}」 자세 열기` : '이 동작으로 자세 만들기'}</button>}
    onPick={(key) => {
      if (key === 'sketch') return setSketching(true)
      const found = cards.find((c) => keyOf(c.choice) === key)
      if (found) pickCard(found)
      else {
        setChoice(null)
        setNameOverride(null)
      }
      a.onPick(found?.doc.name ?? pickedName('새 동작', context.copies))
    }} /> : undefined
  if (sketch) return { context, picker: sketch.view, items, heldItems, prepareStanding, words: '', values: null,
    name: sketch.name, work: sketch.work, state: sketch.state, next: sketch.next }
  return { context, picker, items, heldItems, name, next, prepareStanding, words: poseTemplate ? ` · ${poseTemplate.label}` : '',
    state: context ? copy ? '저장된 사본' : poseTemplate || card ? '캐릭터용 사본으로 시작' : '빈 키 두 개로 시작' : why || '모형 읽는 중',
    values: <>
      <input className="ws-input" aria-label="동작 이름" value={name} onChange={e => setNameOverride(e.target.value)} />
      <input className="ws-input" aria-label="자세 요청" placeholder="자세 메모 (선택)" value={request} onChange={e => setRequest(e.target.value)} />
      {poseTemplate && idleCuts && <details><summary>틀 ▾</summary>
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
