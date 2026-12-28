import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { GameConnection } from '../../src/renderer/workspace/assets/SendStep'
import { missingBackMotions, type ExportPreview, type ExportPreviewRow } from '../../src/shared/exportPreview'
import type { Direction } from '../../src/shared/rig'

const row = (extra: Partial<ExportPreviewRow>): ExportPreviewRow => ({ id: extra.name!, stageId: '', kind: 'motion', name: '', label: extra.name!, version: 1, frameCount: 1, ...extra })
const motion = (of: string, direction?: Direction) => row({ name: direction ? `${of}-${direction}` : of, ...(direction && { direction, originalMotion: of }) })
const picture = (direction: Direction, reflectedFrom?: Direction) => row({ kind: 'direction', name: `기준그림-${direction}`, direction, reflectedFrom })
const lines = (rows: ExportPreviewRow[]) => {
  const preview = { rows, sideView: false, baseDirection: 's', gameDirections: ['s', 'e', 'n', 'w'] } as unknown as ExportPreview
  return [...renderToStaticMarkup(createElement(GameConnection, { preview })).matchAll(/<li>(.*?)<\/li>/g)].map(([, text]) => text)
}

it('뒤쪽 동작이 없을 때만 알리고, 뒤집어 쓸 수 있는 동작과 대기 그림은 빼 준다', () => {
  const rows = [motion('기어가기'), motion('대기'), picture('ne'), picture('nw', 'ne')]
  const preview = { rows, baseDirection: 'se' as const, sideView: false }
  expect(missingBackMotions(preview).map(row => row.name)).toContain('기어가기')
  expect(missingBackMotions(preview)[0].direction).toBe('ne')
  expect(missingBackMotions(preview).map(row => row.name)).not.toContain('대기')
  expect(missingBackMotions({ ...preview, sideView: true })).toEqual([])
  expect(missingBackMotions({ ...preview, rows: [motion('기어가기')] })).toEqual([])
  rows.push(motion('기어가기', 'ne'))
  expect(missingBackMotions(preview)).toEqual([])
  rows[3] = picture('nw')
  expect(missingBackMotions(preview).map(row => row.name)).toContain('기어가기')
})

// The same cases as game-workbench `tests/godot/directions.test.ts` (2aba5645).
it('W148: 왼쪽 대기 → 오른쪽 대기 뒤집기 → 왼쪽 기준 그림 순으로 안내한다', () => {
  const drawn = [picture('e'), picture('n'), picture('w')]
  expect(lines([motion('대기'), motion('대기', 'e'), motion('대기', 'w'), ...drawn])[0]).toBe('대기 · 대기 · e는 대기-e · n는 기준그림-n · w는 대기-w')
  expect(lines([motion('대기'), motion('대기', 'e'), ...drawn])[0]).toBe('대기 · 대기 · e는 대기-e · n는 기준그림-n · w는 대기-e 뒤집기')
  expect(lines([motion('대기'), ...drawn])[0]).toBe('대기 · 대기 · e는 기준그림-e · n는 기준그림-n · w는 기준그림-w')
  // A walk never falls back on a still picture.
  expect(lines([motion('걷기'), motion('걷기', 'e'), ...drawn])[1]).toBe('이동 · 걷기 · e는 걷기-e · n는 s 그림으로 대신 · w는 걷기-e 뒤집기')
})
