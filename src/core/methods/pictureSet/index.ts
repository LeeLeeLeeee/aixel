import { PICTURE_SET_LABEL, type PictureSet, type PictureSetDirection } from '../../../shared/assetInputs'
import { isBlobRef } from '../../blobs'
import { asArray, asBool, asInt, asRecord } from '../../../shared/json'
import type { DrawingMethod } from '../../method'
import { decodePng } from '../../png'
import { wordJosa } from '../../../shared/korean'

export const PICTURE_SET_METHOD = 'picture-set'
export const PICTURE_SET_STAGE = '01-import'
export const PICTURE_SET_SEND_WHY = '그림 세트는 다른 에셋의 입력으로만 씁니다.'

const DIRECTIONS: Record<NonNullable<PictureSet['view']>, readonly PictureSetDirection[]> = {
  side: ['single'],
  'top-down': ['e', 's', 'n', 'w'],
  quarter: ['se', 'ne', 'sw', 'nw']
}
const UNKNOWN_DIRECTIONS = new Set(['single'])

export function parsePictureSet(value: unknown): PictureSet {
  const raw = asRecord(value, '그림 세트')
  if (raw.schemaVersion !== 1) throw new Error('그림 세트의 형식 판은 1이어야 합니다.')
  const view = raw.view
  if (view !== null && view !== 'side' && view !== 'top-down' && view !== 'quarter') throw new Error('그림 세트의 시점을 확인해 주세요.')
  const required = view === null ? UNKNOWN_DIRECTIONS : new Set<string>(DIRECTIONS[view])
  const direction = (id: unknown): PictureSetDirection => {
    if (typeof id !== 'string' || !required.has(id)) throw new Error(`이 시점에서 쓸 수 없는 방향입니다 (${String(id)}).`)
    return id as PictureSetDirection
  }
  const baseDirection = direction(raw.baseDirection)
  const size = asRecord(raw.canvas, '캔버스')
  const canvas = { width: asInt(size.width, '캔버스 너비', 1), height: asInt(size.height, '캔버스 높이', 1) }
  const point = raw.anchor === null ? null : asRecord(raw.anchor, '기준점')
  const anchor = point && { x: asInt(point.x, '기준점 x', 0), y: asInt(point.y, '기준점 y', 0) }
  if (anchor && (anchor.x >= canvas.width || anchor.y >= canvas.height)) throw new Error('기준점은 캔버스 안에 있어야 합니다.')
  const directions = asArray(raw.directions, '방향').map((value) => {
    const row = asRecord(value, '방향')
    const id = direction(row.id)
    const frames = asArray(row.frames, `${id} 방향의 컷`).map((value, i) => {
      const label = `${id} ${i + 1}번째 컷`
      const frame = asRecord(value, label)
      const blob = frame.blob
      if (!isBlobRef(blob) || blob.ext !== 'png') throw new Error(`${label}의 PNG를 확인해 주세요.`)
      const durationMs = asInt(frame.durationMs, `${label} 시간`, 20)
      if (durationMs > 60000) throw new Error(`${label}의 시간은 60000ms까지입니다.`)
      return {
        blob: { hash: blob.hash, ext: 'png' as const }, durationMs,
        takenAtMs: frame.takenAtMs === null ? null : asInt(frame.takenAtMs, `${label} 찍은 시각`, 0)
      }
    })
    return { id, frames }
  })
  if (directions.length !== required.size || new Set(directions.map((row) => row.id)).size !== required.size) {
    throw new Error(`방향을 각각 한 번씩 넣어 주세요 (${[...required].join(', ')}).`)
  }
  if (!directions[0].frames.length || directions.some((row) => row.frames.length !== directions[0].frames.length)) {
    throw new Error('모든 방향에 같은 수의 컷을 한 장 이상 넣어 주세요.')
  }
  return { schemaVersion: 1, view, baseDirection, canvas, anchor, loop: asBool(raw.loop, '반복'), directions }
}

export const pictureSetMethod: DrawingMethod<PictureSet> = {
  id: PICTURE_SET_METHOD,
  label: PICTURE_SET_LABEL,
  exportStage: PICTURE_SET_STAGE,
  graph: (asset) => ({
    kind: asset.meta.kind, method: PICTURE_SET_METHOD, exportStage: PICTURE_SET_STAGE,
    stages: [{ id: PICTURE_SET_STAGE, label: '가져오기', branch: 'base', runner: 'human', inputs: [], candidates: false, editable: false, autoNext: null }]
  }),
  parseDocument: parsePictureSet,
  async applyChange() {
    throw new Error('그림 세트는 그림을 다시 넣어 바꿀 수 있습니다.')
  },
  async commitBlockers(set, { blobs }) {
    const blockers: string[] = []
    for (const { id, frames } of set.directions) {
      for (const [index, frame] of frames.entries()) {
        const label = `${id} ${index + 1}번째 컷`
        try {
          const image = decodePng(await blobs.get(frame.blob))
          if (image.width !== set.canvas.width || image.height !== set.canvas.height) blockers.push(`${label}의 캔버스 크기가 다릅니다.`)
          if (!image.data.some((alpha, i) => i % 4 === 3 && alpha > 0)) blockers.push(`${label}${wordJosa(label, '이', '가')} 비어 있습니다.`)
        } catch {
          blockers.push(`${label}의 PNG를 읽을 수 없습니다.`)
        }
      }
    }
    return blockers
  },
  async output(set) {
    return { shape: 'picture-set', set }
  },
  // W66 At1-8: the stage's 작업본 card names what was brought in instead of 「빈 그림에서 시작 · 고친 칸 없음」.
  stageView(set) {
    return { pictureSetSize: { directions: set.directions.length, cuts: set.directions.reduce((sum, { frames }) => sum + frames.length, 0) } }
  },
  renderPreview(set, { blobs }) {
    const base = set.directions.find(({ id }) => id === set.baseDirection)!
    return blobs.get(base.frames[0].blob)
  },
  placeMarks: () => [],
  async exportFiles() {
    throw new Error(PICTURE_SET_SEND_WHY)
  }
}
