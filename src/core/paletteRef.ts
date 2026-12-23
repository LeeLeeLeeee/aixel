import type { PaletteRef } from '../shared/palettes'
import { asInt, asRecord, asString } from '../shared/json'

export function parsePaletteId(value: unknown): string {
  const id = asString(value, '팔레트 ID')
  if (id.startsWith('.') || /[/\\\0]/.test(id)) throw new Error('팔레트 ID가 올바르지 않습니다')
  return id
}

export function parsePaletteRef(value: unknown): PaletteRef {
  const raw = asRecord(value, '팔레트 참조')
  return { paletteId: parsePaletteId(raw.paletteId), version: asInt(raw.version, '팔레트 판 번호', 1) }
}
