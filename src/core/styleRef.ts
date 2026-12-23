import type { StyleRef } from '../shared/styles'
import { asInt, asRecord } from '../shared/json'

export function parseStyleId(value: unknown): string {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}-]{0,79}$/u.test(value)) {
    throw new Error('화풍 ID가 올바르지 않습니다.')
  }
  return value
}

export function parseStyleRef(value: unknown): StyleRef {
  const raw = asRecord(value, '화풍 참조')
  return { styleId: parseStyleId(raw.styleId), version: asInt(raw.version, '화풍 판 번호', 1) }
}
