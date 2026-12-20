import { useEffect, useMemo, useState } from 'react'
import { sameBody } from '../../../shared/bodyPlan'
import type { MotionDoc } from '../../../shared/mannequinMotion'
import { basisOf, defaultValues, matchedParts, templateMotion, templatesFor, type MotionTemplate } from '../../../shared/motionTemplates'
import { HELD_ARMS, HELD_ARM_WORDS, type HeldArm } from '../../../shared/heldArm'
import type { MotionList, PickInfo } from '../../../shared/motions'
import type { PoseAction, PoseSession } from '../../../shared/motionPose'
import type { Direction } from '../../../shared/rig'
import { libraryCardLine, pickGroups, twinWords } from '../../stage/pickCards'
import type { WorkspaceCommand } from '../contract'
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
  problem?: string
  template: MotionTemplate | null
}

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '')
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
  root: string
  assetId: string
  list: MotionList | null
  seed: string
  busy: string | null
  setBusy: (busy: string | null) => void
  setNote: (text: string) => void
  onPose: (session: PoseSession) => void
  onBlocks: () => void
  onResume: (name: string) => void
  onPick: (name: string) => void
  here: boolean
  making: MotionMaking | null
  reload: () => Promise<unknown>
}

export function useMotionSource(a: MotionSourceArgs) {
  const { root, assetId, list } = a
  const [context, setContext] = useState<PoseSession | null>(null)
  const [why, setWhy] = useState('')
  useEffect(() => {
    let active = true
    if (list) void window.aixelMotions.pose({ root, assetId }, { type: 'list' }).then(
      data => { if (active) { setContext(data); setWhy('') } },
      error => { if (active) { setContext(null); setWhy(messageOf(error)) } })
    return () => { active = false }
  }, [root, assetId, list])
  const pick = list?.pick
  const fit = context?.fit
  const weapon = context?.weapon ?? false
  const [request, setRequest] = useState('')
  const templates = useMemo(() => (fit ? templatesFor(fit) : []), [fit])
  const [choice, setChoice] = useState<Choice | null>(a.making?.choice ?? null)
  const [values] = useState<Record<string, Record<string, number>>>(a.making?.values ?? {})
  const [nameOverride, setNameOverride] = useState<string | null>(a.making?.name ?? null)
  const cards: SourceCard[] = useMemo(() => {
    if (!fit) return []
    const basis = basisOf(fit)
    return [
      ...templates.map((template): SourceCard => {
        const doc = templateMotion(template, values[template.id] ?? defaultValues(template, weapon), basis)
        return { choice: { kind: 'template', id: template.id }, title: template.label, kind: '기본 동작', doc, parts: matchedParts(doc, fit), otherBody: false, template }
      }),
      ...(pick?.defaults ?? []).map(({ id, doc }): SourceCard => ({
        choice: { kind: 'default', id }, title: doc.name, kind: '기본 동작', doc, parts: matchedParts(doc, fit), otherBody: false, template: null
      })),
      ...(pick?.options ?? []).map((option): SourceCard => ({
        choice: { kind: 'library', id: option.id }, title: option.name, kind: libraryCardLine(option), version: option.version, aiDraft: option.aiDraft,
        doc: option.doc, parts: matchedParts(option.doc, fit), otherBody: !sameBody(option.doc, fit), problem: option.problem, template: null
      }))
    ]
  }, [fit, pick, templates, values, weapon])
  const groups = pickGroups(cards)
  const card = cards.find(c => choice && keyOf(c.choice) === keyOf(choice))
  const name = nameOverride ?? card?.doc.name ?? a.seed
  const pickCard = (c: SourceCard) => { setChoice(c.choice); setNameOverride(null) }
  const open = async (action: PoseAction) => {
    if (a.busy) return
    a.setBusy('자세 여는 중')
    try {
      a.onPose(await window.aixelMotions.pose({ root, assetId }, action))
    } catch (e) {
      a.setNote(messageOf(e))
    } finally {
      a.setBusy(null)
    }
  }
  const setHeld = async (arm: HeldArm): Promise<void> => {
    if (a.busy) return
    a.setBusy('잡는 팔 바꾸는 중')
    try {
      await window.aixelMotions.heldArm({ root: a.root, assetId: a.assetId }, arm)
      await a.reload()
    } catch (e) {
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
    option: c.choice.kind === 'library' ? pick?.options.find((option) => option.id === c.choice.id) : undefined })))
  const items: WorkspaceCommand[] = [
    ...listed.map(([, c], i): WorkspaceCommand => ({
      id: `source-${keyOf(c.choice)}`, on: !!card && keyOf(card.choice) === keyOf(c.choice) && a.here,
      label: twins[i] ? `${labels[i]} · ${twins[i]}` : labels[i],
      disabledWhy: c.problem ?? null, run: () => { pickCard(c); a.onPick(c.doc.name) }
    })),
    ...(context?.copies ?? []).map((c): WorkspaceCommand => ({ id: `pose-${c.id}`, label: `자세 · ${c.name}${c.version ? ' · 키 확정' : ''}`, run: () => void open({ type: 'open', id: c.id }) })),
    ...stopped.map((j): WorkspaceCommand => ({ id: `job-${j.name}`, label: `만들다 멈춘 동작 · ${j.name}`, run: () => a.onResume(j.name) }))
  ]
  const heldItems: WorkspaceCommand[] = pick?.held ? HELD_ARMS.map((arm) => ({
    id: `held-${arm}`, label: `잡는 팔 · ${HELD_ARM_WORDS[arm]}`, on: pick.held!.arm === arm, disabledWhy: a.busy, run: () => void setHeld(arm)
  })) : []

  const copy = context?.copies.find(c => c.name === name.trim())
  const template = card?.template ?? templates.find(t => t.name === name.trim())
  const next: WorkspaceCommand = context ? {
    id: 'make', label: copy ? '자세 열기' : '자세 만들기',
    disabledWhy: a.busy ?? (!name.trim() ? '이름을 입력하세요' : card?.problem),
    run: () => void open(copy ? { type: 'open', id: copy.id } : {
      type: 'create', name, request, template: template?.id, values: template && (values[template.id] ?? defaultValues(template, weapon)),
      source: card?.version ? { id: card.choice.id, version: card.version } : undefined,
      preset: card?.choice.kind === 'default' ? card.choice.id : undefined
    })
  } : { id: 'blocks', label: '모형 맞추기', run: a.onBlocks, disabledWhy: a.busy }
  return { context, items, heldItems, name, next, words: template ? ` · ${template.label}` : '',
    state: context ? copy ? '저장된 사본' : template || card ? '캐릭터용 사본으로 시작' : '빈 키 두 개로 시작' : why || '모형 읽는 중',
    values: <>
      <input className="ws-input" aria-label="동작 이름" value={name} onChange={e => setNameOverride(e.target.value)} />
      <input className="ws-input" aria-label="자세 요청" placeholder="AI에게 부탁할 자세 (선택)" value={request} onChange={e => setRequest(e.target.value)} />
    </>
  }
}
