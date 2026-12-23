/**
 * M6a: reading and changing the finishing values of a pixel document (`PixelDocument.finish`, m6a-kinds.md 1-3, 2-5, 4).
 * Every change is one value edit on `['finish']`, so the edit history, undo and the document hash work as for cells.
 *
 * Callers:
 * - `finish_read` and `finish_set` (M6a-tools, `src/core/ai/finishTools.ts`): `readFinish`, then `finishProblem` and
 *   `finishScopeProblem` before `StageStore.saveEdit` with `[finishEdit(doc, next)]`.
 * - Accepting an AI run (`src/core/aiDraft.ts` `compareRun`, `takeRun`): `compareFinish` fills `RunResult.finish`; `finishTake` gives
 *   the change to add to the run's edit bundle, or null.
 * - `setFinish` from the screen (`AixelStagesApi.setFinish` → `stages/state.ts` `setFinish`): `finishProblem`, then `finishEdit`.
 */

import { canonicalJson } from '../hash'
import type { ValueChange } from '../edits'
import { asArray, asBool, asInt, asRecord, asString, type JsonValue } from '../../shared/json'
import type { PixelDocument } from '../methods/pixel/document'
import { isHexColor } from '../png'
import { isItemHold, PROP_STATES, WEAPON_POSES, WEAPON_POSE_LABELS, type EdgeBox, type FinishChange, type KindFinish, type KindPanel, type PoseCell, type RunScope, type WeaponPose } from '../../shared/kinds'
import { wordJosa } from '../../shared/korean'
import type { TileBlobRef, TileMotion, TileMotionDirection } from '../../shared/tileKinds'
import { validTerrainPictureRule, type TerrainDetailDraft } from '../../shared/terrainDetail'
import type { CellPoint } from '../../shared/stages'

/** The `finish` kind each kind panel's stage keeps. 04 프레임 keeps none. */
export const PANEL_FINISH: Readonly<Record<KindPanel, KindFinish['kind'] | null>> = {
  item: 'item', poses: 'poses', prop: 'prop', 'effect-frames': null, layers: null, effect: 'effect', states: 'states', material: 'material', tileset: 'tileset', wall: 'wall', door: 'door', 'tile-motion': 'tileset'
}

/** What a finish of each kind is called in sentences. */
const FINISH_NAMES: Readonly<Record<KindFinish['kind'], string>> = { item: '잡는 점', poses: '자세의 점', prop: '마무리 값', effect: '마무리 값', states: '상태의 컷', material: '변형', tileset: '타일 배치와 비중', wall: '벽 조각', door: '문틀' }
const KIND_NAMES: Readonly<Record<KindFinish['kind'], string>> = { item: '아이템', poses: '자세', prop: '소품', effect: '이펙트', states: '상태', material: '재질', tileset: '타일셋', wall: '벽 세트', door: '문틀 벌' }

const point = (value: unknown, what: string): CellPoint => {
  const raw = asRecord(value, what)
  return { x: asInt(raw.x, `${what}.x`), y: asInt(raw.y, `${what}.y`) }
}
const maybePoint = (value: unknown, what: string): CellPoint | null => (value === null ? null : point(value, what))

function propLight(value: unknown): { color: string; radius: number; at: CellPoint } {
  const light = asRecord(value, 'finish.light')
  if (typeof light.radius !== 'number' || !Number.isFinite(light.radius)) throw new Error('finish.light.radius: 수가 아닙니다')
  return { color: asString(light.color, 'finish.light.color'), radius: light.radius, at: point(light.at, 'finish.light.at') }
}

/**
 * Reads a document's `finish` (m6a-kinds.md 1-3) for `parsePixelDocument`: the shape only, and pose cuts that are in
 * the document. Whether points sit inside the picture is `finishProblem`'s job, when a value is set.
 */
function terrainSide(value: unknown): NonNullable<TerrainDetailDraft['upper']> {
  const side = asRecord(value, '지형 그림')
  return {
    weights: asArray(side.weights, '변형 비중').map((n) => asInt(n, '변형 비중', 0)),
    pictures: asArray(side.pictures, '지형 그림').map((value) => {
      const { id, name, picture, rule } = asRecord(value, '지형 그림')
      const { hash, ext } = asRecord(picture, '지형 그림 PNG')
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || ext !== 'png' || !validTerrainPictureRule(rule)) {
        throw new Error('지형 그림 기록이 올바르지 않습니다.')
      }
      return { id: asString(id, '지형 그림 ID'), name: asString(name, '지형 그림 이름'), picture: { hash, ext }, rule }
    })
  }
}

export function parseFinish(value: unknown, frameIds: Set<string>): KindFinish {
  const raw = asRecord(value, 'finish')
  if (raw.kind === 'item') {
    if (raw.hold !== undefined && !isItemHold(raw.hold)) throw new Error('아이템의 쥐는 손과 그리는 순서를 확인해 주세요.')
    return {
      kind: 'item', grip: maybePoint(raw.grip, 'finish.grip'),
      ...(raw.anchor !== undefined && { anchor: maybePoint(raw.anchor, 'finish.anchor') }),
      ...(raw.hold !== undefined && { hold: raw.hold })
    }
  }
  if (raw.kind === 'effect') return { kind: 'effect', anchor: point(raw.anchor, 'finish.anchor'), loop: asBool(raw.loop, 'finish.loop') }
  if (raw.kind === 'prop') {
    const box = asRecord(raw.collision, 'finish.collision')
    return {
      kind: 'prop',
      anchor: point(raw.anchor, 'finish.anchor'),
      collision: { x: asInt(box.x, 'finish.collision.x'), y: asInt(box.y, 'finish.collision.y'), width: asInt(box.width, 'finish.collision.width', 1), height: asInt(box.height, 'finish.collision.height', 1) },
      light: raw.light === null ? null : propLight(raw.light)
    }
  }
  const cut = (value: unknown) => {
    const id = asString(value, '컷 ID')
    if (!frameIds.has(id)) throw new Error(`마무리 값이 문서에 없는 컷을 가리킵니다. ${id}`)
    return id
  }
  if (raw.kind === 'material') {
    if (raw.route === 'drafts' && raw.swatch === null) return { kind: 'material', route: 'drafts', swatch: null,
      ...(raw.terrainPack !== undefined && { terrainPack: terrainSide(raw.terrainPack) }) }
    if (raw.route !== 'swatch') throw new Error('재질 변형의 출처를 확인해 주세요.')
    const swatch = asArray(raw.swatch, '견본 위치').map((value) => {
      const at = asRecord(value, '견본 위치')
      return { cut: cut(at.cut), x: asInt(at.x, '견본 x', 0), y: asInt(at.y, '견본 y', 0) }
    })
    if (!swatch.length || new Set(swatch.map(({ cut }) => cut)).size !== swatch.length) throw new Error('견본에서 가져온 컷을 확인해 주세요.')
    return { kind: 'material', route: 'swatch', swatch }
  }
  if (raw.kind === 'tileset') {
    const sides = asRecord(raw.variants, '변형')
    const tiles = asArray(raw.tiles, '타일 컷').map(cut)
    const lower = raw.lower === null ? null : cut(raw.lower)
    const variants = { upper: asArray(sides.upper, '위 변형').map(cut), lower: asArray(sides.lower, '아래 변형').map(cut) }
    const ids = [...tiles, ...(lower ? [lower] : []), ...variants.upper, ...variants.lower]
    if ((tiles.length !== 16 && tiles.length !== 47) || !!lower !== (tiles.length === 47) || new Set(ids).size !== ids.length) {
      throw new Error('타일 배치와 컷을 확인해 주세요.')
    }
    const weights = raw.weights === null ? null : asRecord(raw.weights, '변형 비중')
    const weight = (side: 'upper' | 'lower') => {
      const values = asArray(weights?.[side], '변형 비중').map((n) => asInt(n, '변형 비중', 0))
      if (values.length !== variants[side].length + 1) throw new Error('변형 수와 비중 수가 다릅니다.')
      const sum = values.reduce((total, value) => total + value, 0)
      if (sum < 1 || sum > 0xffffffff) throw new Error('재질별 비율 합은 1–4,294,967,295여야 합니다.')
      return values
    }
    const harmonized = raw.harmonized === null ? null : asRecord(raw.harmonized, '경계 정리')
    const detail = raw.terrainDetail === undefined ? null : asRecord(raw.terrainDetail, '지형 그림')
    return { kind: 'tileset', tiles, lower, variants,
      ...(detail && { terrainDetail: {
        ...(detail.upper !== undefined && { upper: terrainSide(detail.upper) }),
        ...(detail.lower !== undefined && { lower: terrainSide(detail.lower) })
      } }),
      weights: weights ? { upper: weight('upper'), lower: weight('lower') } : null,
      harmonized: harmonized ? { changedPixels: asInt(harmonized.changedPixels, '정리한 칸 수', 0) } : null,
      ...(raw.contactsPrepared === true && { contactsPrepared: true }),
      ...(raw.motion !== undefined && { motion: raw.motion === null ? null : parseTileMotion(raw.motion) }) }
  }
  if (raw.kind === 'wall') {
    if (raw.pieces === null) return { kind: 'wall', pieces: null }
    const pieces = asRecord(raw.pieces, '벽 조각')
    const png = (value: unknown) => {
      const { hash, ext } = asRecord(value, '벽 조각 PNG')
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || ext !== 'png') throw new Error('벽 조각 PNG의 기록이 올바르지 않습니다.')
      return { hash, ext: 'png' as const }
    }
    return { kind: 'wall', pieces: { high: png(pieces.high), ...(pieces.low !== undefined && { low: png(pieces.low) }), ...(pieces.shade !== undefined && { shade: png(pieces.shade) }) } }
  }
  if (raw.kind === 'door') return { kind: 'door' }
  if (raw.kind === 'states') {
    const states = asRecord(raw.states, 'finish.states')
    if (Object.keys(states).some((name) => !PROP_STATES.some((state) => state === name))) throw new Error('모르는 상태 이름이 있습니다.')
    const cuts = PROP_STATES.flatMap((state) => states[state] === undefined ? [] : [[state, cut(states[state])] as const])
    if (new Set(cuts.map(([, id]) => id)).size !== cuts.length) throw new Error('상태마다 서로 다른 컷을 써야 합니다.')
    return { kind: 'states', states: Object.fromEntries(cuts) }
  }
  if (raw.kind !== 'poses') throw new Error(`finish: 모르는 종류 ${String(raw.kind)}`)
  const poses = asRecord(raw.poses, 'finish.poses')
  const cell = (pose: WeaponPose): PoseCell => {
    const what = `finish.poses.${pose}`
    const one = asRecord(poses[pose], what)
    const frameId = asString(one.frameId, `${what}.frameId`)
    if (!frameIds.has(frameId)) throw new Error(`${what}.frameId: 문서에 없는 컷 ${frameId}`)
    return { frameId, grip: maybePoint(one.grip, `${what}.grip`), tip: maybePoint(one.tip, `${what}.tip`) }
  }
  return { kind: 'poses', poses: { held: cell('held'), raised: cell('raised'), swing_a: cell('swing_a'), swing_b: cell('swing_b') } }
}

/** M41 `finish.motion` (m41-tile-motion.md 1-2): the shape only; ranges are `tileMotionProblem`'s, with the tileset's view. */
function parseTileMotion(value: unknown): TileMotion {
  const raw = asRecord(value, '움직임 값')
  const blob = (ref: unknown): TileBlobRef | null => {
    if (ref === null) return null
    const { hash, ext } = asRecord(ref, '움직임 그림')
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || ext !== 'png') throw new Error('움직임 그림의 기록이 올바르지 않습니다.')
    return { hash, ext: 'png' }
  }
  const material = raw.material === null ? null : asRecord(raw.material, '무늬 재질')
  const side = asString(raw.side, '움직일 쪽')
  const patternFrom = asString(raw.patternFrom, '무늬 출처')
  const cuts = asInt(raw.cuts, '컷 수', 4)
  if (raw.version !== 1 || (side !== 'upper' && side !== 'lower') || !['material', 'codex', 'drawn'].includes(patternFrom) || ![4, 8, 16].includes(cuts)) {
    throw new Error('움직임 값을 확인해 주세요.')
  }
  return {
    version: 1, side, pattern: blob(raw.pattern), patternFrom: patternFrom as TileMotion['patternFrom'],
    material: material ? { assetId: asString(material.assetId, '무늬 재질'), version: asInt(material.version, '무늬 재질 판', 1) } : null,
    direction: asString(raw.direction, '흐름 방향') as TileMotionDirection, cuts: cuts as TileMotion['cuts'],
    loopMs: asInt(raw.loopMs, '한 바퀴 시간', 1), mask: blob(raw.mask)
  }
}

export function readFinish(doc: PixelDocument): KindFinish | null {
  return doc.finish ?? null
}

/** The value edit that sets the document's finish to `next` (null clears it). */
export function finishEdit(doc: PixelDocument, next: KindFinish | null): ValueChange {
  return { type: 'value', path: ['finish'], before: json(readFinish(doc)), after: json(next) }
}

function json(finish: KindFinish | null): JsonValue | null {
  return finish as unknown as JsonValue | null // KindFinish is plain JSON data: numbers, strings, booleans, nulls.
}

const same = (a: KindFinish | null, b: KindFinish | null): boolean => canonicalJson(a) === canonicalJson(b)

const at = (p: CellPoint): string => `(${p.x}, ${p.y})`

function cellProblem(doc: PixelDocument, point: CellPoint | null, name: string): string | null {
  if (point === null) return null
  if (!Number.isInteger(point.x) || !Number.isInteger(point.y)) return `${name}${wordJosa(name, '은', '는')} 정수 칸이어야 합니다`
  if (point.x < 0 || point.y < 0 || point.x >= doc.width || point.y >= doc.height) {
    return `${name} ${at(point)}${wordJosa(at(point), '이', '가')} 그림 밖입니다(0–${doc.width - 1}, 0–${doc.height - 1})`
  }
  return null
}

function edgeProblem(doc: PixelDocument, point: CellPoint, name: string): string | null {
  if (!Number.isInteger(point.x) || !Number.isInteger(point.y)) return `${name}${wordJosa(name, '은', '는')} 정수 칸 경계여야 합니다`
  if (point.x < 0 || point.y < 0 || point.x > doc.width || point.y > doc.height) {
    return `${name} ${at(point)}${wordJosa(at(point), '이', '가')} 그림 밖입니다(0–${doc.width}, 0–${doc.height})`
  }
  return null
}

function boxProblem(doc: PixelDocument, box: EdgeBox): string | null {
  const whole = [box.x, box.y, box.width, box.height].every(Number.isInteger)
  if (!whole || box.width < 1 || box.height < 1) return '부딪히는 영역은 너비와 높이가 1칸 이상인 정수여야 합니다'
  if (box.x < 0 || box.y < 0 || box.x + box.width > doc.width || box.y + box.height > doc.height) return '부딪히는 영역이 그림 밖으로 나갑니다'
  return null
}

/**
 * Why `finish` cannot be put in this stage's document, or null: the wrong kind for the stage, a point outside the
 * picture, a pose bound to a cut the document lacks. Whether points sit on opaque cells is the finishing check's job.
 */
export function finishProblem(doc: PixelDocument, finish: KindFinish, panel: KindPanel): string | null {
  const expected = PANEL_FINISH[panel]
  if (finish.kind !== expected) return expected ? `이 단계에는 ${KIND_NAMES[expected]}의 마무리 값만 넣습니다` : '이 단계에는 마무리 값이 없습니다'
  if (finish.kind === 'item') {
    if (finish.hold !== undefined && !isItemHold(finish.hold)) return '아이템의 쥐는 손과 그리는 순서를 확인해 주세요.'
    return cellProblem(doc, finish.grip, '잡는 점')
      ?? (finish.anchor ? edgeProblem(doc, finish.anchor, '기준점') : null)
  }
  if (finish.kind === 'poses') {
    const frames = new Set(doc.frames.map(({ id }) => id))
    for (const pose of WEAPON_POSES) {
      const cell = finish.poses[pose]
      const name = WEAPON_POSE_LABELS[pose]
      if (!cell) return `${name} 자세가 없습니다`
      if (!frames.has(cell.frameId)) return `${name} 자세의 컷 ${cell.frameId}${wordJosa(cell.frameId, '이', '가')} 문서에 없습니다`
      const problem = cellProblem(doc, cell.grip, `${name}의 잡는 점`) ?? cellProblem(doc, cell.tip, `${name}의 끝점`)
      if (problem) return problem
    }
    return null
  }
  if (finish.kind === 'prop') {
    const problem = edgeProblem(doc, finish.anchor, '기준점') ?? boxProblem(doc, finish.collision)
    if (problem || !finish.light) return problem
    if (!isHexColor(finish.light.color)) return '빛 색은 #rrggbb(소문자) 꼴이어야 합니다'
    if (!Number.isFinite(finish.light.radius) || finish.light.radius <= 0) return '빛 반지름은 0보다 커야 합니다'
    return edgeProblem(doc, finish.light.at, '빛 자리')
  }
  if (finish.kind === 'effect') return edgeProblem(doc, finish.anchor, '기준점')
  try {
    parseFinish(finish, new Set(doc.frames.map(({ id }) => id)))
    return null
  } catch (error) {
    return error instanceof Error ? error.message : '마무리 값을 확인해 주세요.'
  }
}

/**
 * Why an AI run with this key scope may not change `current` into `next`, or null (4절). `grip`: only the item's points.
 * `poses`: only the grip and tip of the listed poses; the cut each pose is bound to stays.
 */
export function finishScopeProblem(current: KindFinish | null, next: KindFinish, scope: RunScope): string | null {
  const allowed = scope.finish
  if (!allowed) return '이 실행은 마무리 값을 바꿀 수 없습니다'
  if (allowed.kind === 'grip') {
    if (next.kind !== 'item' || (current && current.kind !== 'item') ||
        canonicalJson(current?.hold ?? null) !== canonicalJson(next.hold ?? null)) return '이 실행은 아이템의 점만 바꿀 수 있습니다'
    return null
  }
  if (next.kind !== 'poses' || current?.kind !== 'poses') return '이 실행은 자세의 점만 바꿀 수 있습니다'
  for (const pose of WEAPON_POSES) {
    const before = current.poses[pose]
    const after = next.poses[pose]
    if (after?.frameId !== before?.frameId) return `${WEAPON_POSE_LABELS[pose]} 자세의 컷은 바꿀 수 없습니다`
    if (!allowed.poses.includes(pose) && canonicalJson(after) !== canonicalJson(before)) return `${WEAPON_POSE_LABELS[pose]} 자세는 이 실행의 범위가 아닙니다`
  }
  return null
}

/** 「잡는 점 (7, 20) → (8, 21)」, 「자세 2개의 점이 바뀜」, 「기준점 (8, 16) · 반복 함」, 「기준점 (8, 16) → (9, 16)」. */
function changeText(from: KindFinish | null, to: KindFinish | null): string {
  if (to?.kind === 'item' && (from === null || from.kind === 'item')) {
    const points = [['잡는 점', from?.grip, to.grip], ['기준점', from?.anchor, to.anchor]] as const
    return points.flatMap(([label, before, after]) => {
      const old = before ? at(before) : '없음'
      const next = after ? at(after) : '없음'
      return old === next ? [] : [`${label} ${old} → ${next}`]
    }).join(' · ') || '마무리 값을 새로 정함'
  }
  if (to?.kind === 'poses' && from?.kind === 'poses') {
    const moved = posesChanged(from, to)
    const emptied = moved.filter((pose) => !to.poses[pose].grip && !to.poses[pose].tip && (from.poses[pose].grip || from.poses[pose].tip))
    return emptied.length === moved.length ? `자세 ${moved.length}개의 점을 비움(${moved.map((pose) => WEAPON_POSE_LABELS[pose]).join(', ')})` : `자세 ${moved.length}개의 점이 바뀜`
  }
  if (to === null || (to.kind !== 'prop' && to.kind !== 'effect')) return '마무리 값을 새로 정함'
  // Prop and effect values in words, before → after (흠 11), as the grip is: the script's result card shows them.
  const values = finishValues(to)
  const old = from?.kind === to.kind ? finishValues(from) : null
  return values.flatMap(([name, value], i) => {
    if (!old) return [`${name} ${value}`]
    return old[i][1] === value ? [] : [`${name} ${old[i][1]} → ${value}`]
  }).join(' · ')
}

/** Prop and effect finishing values as [name, words] in a fixed order. */
function finishValues(finish: Extract<KindFinish, { kind: 'prop' | 'effect' }>): [string, string][] {
  if (finish.kind === 'effect') return [['기준점', at(finish.anchor)], ['반복', finish.loop ? '함' : '안 함']]
  const { x, y, width, height } = finish.collision
  const light = finish.light ? `${at(finish.light.at)} ${finish.light.color} 반지름 ${finish.light.radius}` : '없음'
  return [['기준점', at(finish.anchor)], ['부딪히는 영역', `(${x}, ${y}) ${width}×${height}`], ['빛', light]]
}

/**
 * What the run did to the finishing values (2-5): `start` is the AI draft's base, `ai` the AI draft now, `mine` the
 * stage draft now. null: the run left them as they were. Not takeable when the person changed them meanwhile.
 */
export function compareFinish(start: KindFinish | null, ai: KindFinish | null, mine: KindFinish | null): FinishChange | null {
  if (same(start, ai)) return null
  const text = changeText(start, ai)
  if (same(start, mine)) return { text, takeable: true, why: null }
  if (start?.kind === 'poses' && ai?.kind === 'poses' && mine?.kind === 'poses') {
    // Poses go in one by one: a pose the person changed meanwhile blocks only when the run changed it too.
    const both = posesChanged(start, ai).filter((pose) => posesChanged(start, mine).includes(pose))
    if (!both.length) return { text, takeable: true, why: null }
    const names = both.map((pose) => WEAPON_POSE_LABELS[pose]).join(', ')
    return { text, takeable: false, why: `실행을 시작한 뒤 ${names} 자세의 점을 옮겨서 AI가 바꾼 점을 넣지 않았습니다. 그림 칸만 받아들이거나 실행을 다시 하세요` }
  }
  const name = FINISH_NAMES[(mine ?? ai ?? start)?.kind ?? 'item']
  return {
    text,
    takeable: false,
    why: `실행을 시작한 뒤 ${name}${wordJosa(name, '을', '를')} 옮겨서 AI가 정한 값을 넣지 않았습니다. 그림 칸만 받아들이거나 실행을 다시 하세요`
  }
}

/**
 * The value edit that puts the AI's finish into the stage draft `mine` when accepting the run, or null when there is
 * nothing to take or it is not takeable. Checked again under the stage lock with the cells (one edit bundle).
 */
export function finishTake(start: KindFinish | null, ai: KindFinish | null, mine: PixelDocument): ValueChange | null {
  const now = readFinish(mine)
  const change = compareFinish(start, ai, now)
  if (!change?.takeable) return null
  if (start?.kind !== 'poses' || ai?.kind !== 'poses' || now?.kind !== 'poses') return finishEdit(mine, ai)
  // The run's poses over the person's: the person's other poses stay as they are now.
  const next = structuredClone(now)
  for (const pose of posesChanged(start, ai)) next.poses[pose] = structuredClone(ai.poses[pose])
  return finishEdit(mine, next)
}

/** The poses whose cut or points differ between two pose finishes. */
function posesChanged(a: Extract<KindFinish, { kind: 'poses' }>, b: Extract<KindFinish, { kind: 'poses' }>): WeaponPose[] {
  return WEAPON_POSES.filter((pose) => canonicalJson(a.poses[pose]) !== canonicalJson(b.poses[pose]))
}
