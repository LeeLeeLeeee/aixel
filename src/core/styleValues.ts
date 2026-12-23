import {
  STYLE_IMAGE_LIMIT, type LibraryStyle, type StyleEdit, type StyleFields,
  type StyleImageRef, type StylePixelization, type StyleTarget
} from '../shared/styles'
import { isBlobRef } from './blobs'
import { asArray, asBool, asInt, asRecord, asString } from '../shared/json'
import { parsePaletteRef } from './paletteRef'
import { isHexColor } from './png'
import { parseStyleId, parseStyleRef } from './styleRef'

function choice<const T extends string>(value: unknown, options: readonly T[], label: string): T {
  const selected = options.find((option) => option === value)
  if (selected === undefined) throw new Error(`「${label}」 값을 알 수 없습니다.`)
  return selected
}

export function styleName(value: unknown): string {
  const name = asString(value, '화풍 이름').trim()
  if (!name) throw new Error('화풍 이름을 적어 주세요.')
  return name
}

function parseOutline(value: unknown, legacyDrawing: unknown): StylePixelization['outline'] {
  if (value === undefined) {
    if (!legacyDrawing || typeof legacyDrawing !== 'object' || !('outline' in legacyDrawing)) return { mode: 'keep' }
    const legacy = legacyDrawing.outline
    if (!legacy || typeof legacy !== 'object' || !('mode' in legacy) || legacy.mode !== 'one-color') return { mode: 'keep' }
    value = legacy
  }

  const outline = asRecord(value, '외곽선')
  const mode = choice(outline.mode, ['keep', 'none', 'one-color'], '외곽선')
  if (mode !== 'one-color') return { mode }
  const color = typeof outline.color === 'string' ? outline.color.toLowerCase() : null
  if (!isHexColor(color)) throw new Error('외곽선 색은 #rrggbb 꼴로 넣어 주세요.')
  return { mode, color }
}

export function parseStyleFields(value: unknown, { allowEmptyName = false } = {}): StyleFields {
  const raw = asRecord(value, '화풍 값')
  const pixel = asRecord(raw.pixelization, '픽셀화 값')
  if (typeof raw.description !== 'string') throw new Error('설명 글을 읽을 수 없습니다.')
  return {
    name: allowEmptyName && typeof raw.name === 'string' ? raw.name.trim() : styleName(raw.name),
    description: raw.description,
    pixelization: {
      outline: parseOutline(pixel.outline, raw.drawing),
      dithering: choice(pixel.dithering, ['off', 'shadow-edge', 'on'], '디더링'),
      edgeMidtones: asBool(pixel.edgeMidtones, '경계 중간색')
    },
    paletteRef: raw.paletteRef === null || raw.paletteRef === undefined ? null : parsePaletteRef(raw.paletteRef)
  }
}

export function parseStyleImage(value: unknown): StyleImageRef {
  const raw = asRecord(value, '그림 참조')
  if (!isBlobRef(raw) || raw.ext !== 'png') throw new Error('그림 참조를 읽을 수 없습니다.')
  return {
    hash: raw.hash, ext: 'png', name: asString(raw.name, '그림 이름'),
    width: asInt(raw.width, '그림 너비', 1), height: asInt(raw.height, '그림 높이', 1)
  }
}

export function parseStyleImages(value: unknown): StyleImageRef[] {
  const images = asArray(value, '대표 그림').map(parseStyleImage)
  if (images.length > STYLE_IMAGE_LIMIT) throw new Error(`대표 그림은 ${STYLE_IMAGE_LIMIT}장까지 넣을 수 있습니다.`)
  return images
}

export function parseStyleEdit(value: unknown, options?: Parameters<typeof parseStyleFields>[1]): StyleEdit {
  const raw = asRecord(value, '화풍 값')
  return { ...parseStyleFields(raw, options), representativeImages: parseStyleImages(raw.representativeImages) }
}

export function parseLibraryStyle(value: unknown): LibraryStyle {
  const raw = asRecord(value, '화풍')
  if (raw.schemaVersion !== 1) throw new Error('화풍의 저장 형식 판을 읽을 수 없습니다.')
  return { schemaVersion: 1, ...parseStyleRef(raw), ...parseStyleEdit(raw), updatedAt: asString(raw.updatedAt, '화풍 저장 시각') }
}

export function parseStyleTarget(value: unknown): StyleTarget {
  const raw = asRecord(value, '화풍 또는 초안')
  if (raw.draftId === undefined) return { styleId: parseStyleId(raw.styleId) }
  if (raw.styleId !== undefined) throw new Error('화풍이나 초안 하나를 골라 주세요.')
  return { draftId: parseStyleUuid(raw.draftId) }
}

export function parseStyleUuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    throw new Error('화풍 저장 경로를 읽을 수 없습니다.')
  }
  return value
}
