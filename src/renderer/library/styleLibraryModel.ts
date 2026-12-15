import type { PaletteRef } from '../../shared/palettes'
import type { StyleEdit, StyleFields, StyleReply, StyleUsage } from '../../shared/styles'

export const OUTLINES = { none: '없음', 'one-color': '한 색', 'by-part': '부위별' }
export const LIGHTS = { 'upper-left': '왼쪽 위', above: '위', 'upper-right': '오른쪽 위' }
export const PROPORTIONS = { mannequin: '마네킹 비율', 'large-head': '큰 머리' }
export const DETAILS = { simple: '단순', normal: '보통', detailed: '자세히' }
export const DITHERING = { off: '안 씀', 'shadow-edge': '그림자 경계만', on: '씀' }

export const MANUAL_FIELDS: StyleFields = {
  name: '', description: '', paletteRef: null,
  drawing: { outline: { mode: 'none' }, shadingSteps: 2, lightDirection: 'upper-left', proportions: 'mannequin', detail: 'normal' },
  pixelization: { dithering: 'off', edgeMidtones: false }
}

export function value<T>(reply: StyleReply<T>): T {
  if (!reply.ok) throw new Error(reply.error)
  return reply.value
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '다시 시도해 주세요.'
}

export function paletteKey(ref: PaletteRef | null): string {
  return ref ? `${ref.paletteId}:${ref.version}` : ''
}

export function styleRows(fields: StyleFields) {
  const { drawing, pixelization } = fields
  const { outline } = drawing
  return [
    ['이름', fields.name.trim()],
    ['설명 글', fields.description],
    ['외곽선', OUTLINES[outline.mode]],
    ['외곽선 색', outline.mode === 'one-color' ? outline.color.toLowerCase() : ''],
    ['명암 단계', `${drawing.shadingSteps}단계`],
    ['빛 방향', LIGHTS[drawing.lightDirection]],
    ['비율', PROPORTIONS[drawing.proportions]],
    ['묘사 정도', DETAILS[drawing.detail]],
    ['디더링', DITHERING[pixelization.dithering]],
    ['경계 중간색', pixelization.edgeMidtones ? '씀' : '안 씀']
  ] as const
}

export function sameEdit(a: StyleEdit, b: StyleEdit): boolean {
  const savedRows = styleRows(b)
  return styleRows(a).every(([, field], index) => field === savedRows[index][1])
    && paletteKey(a.paletteRef) === paletteKey(b.paletteRef)
    && a.representativeImages.length === b.representativeImages.length
    && a.representativeImages.every((image, index) => {
      const other = b.representativeImages[index]
      return image.hash === other.hash && image.name === other.name && image.width === other.width && image.height === other.height
    })
}

export function styleChanges(previous: StyleEdit, next: StyleEdit): string[] {
  const previousRows = styleRows(previous)
  const changes = styleRows(next).flatMap(([label, text], index) => {
    const before = previousRows[index][1]
    if (before === text) return []
    if (label === '설명 글') return ['설명 글 고침']
    return [`${label} ${before || '없음'} → ${text || '없음'}`]
  })
  if (paletteKey(previous.paletteRef) !== paletteKey(next.paletteRef)) changes.push('어울리는 팔레트 바뀜')
  if (previous.representativeImages.map(({ hash }) => hash).join() !== next.representativeImages.map(({ hash }) => hash).join()) {
    changes.push('대표 그림 바뀜')
  }
  return changes
}

export function gameName(game: StyleUsage['profiles'][number]): string {
  return game.name || game.folderName || '이름 없는 게임'
}

export function styleUses(usage: StyleUsage): string {
  const games = new Set(usage.profiles.map(({ gameId }) => gameId)).size
  return `쓰는 에셋 ${usage.assets.length} · 게임 ${games}`
}
