import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { GameConnection } from '../../src/renderer/workspace/assets/SendStep'
import type { ExportPreview, ExportPreviewRow } from '../../src/shared/exportPreview'
import type { Direction } from '../../src/shared/rig'

const row = (extra: Partial<ExportPreviewRow>): ExportPreviewRow => ({ id: extra.name!, stageId: '', kind: 'motion', name: '', label: extra.name!, version: 1, frameCount: 1, ...extra })
const motion = (of: string, direction?: Direction) => row({ name: direction ? `${of}-${direction}` : of, ...(direction && { direction, originalMotion: of }) })
const picture = (direction: Direction, reflectedFrom?: Direction) => row({ kind: 'direction', name: `기준그림-${direction}`, direction, reflectedFrom })
const lines = (rows: ExportPreviewRow[]) => {
  const preview = { rows, sideView: false, baseDirection: 's', gameDirections: ['s', 'e', 'n', 'w'] } as unknown as ExportPreview
  return [...renderToStaticMarkup(createElement(GameConnection, { preview })).matchAll(/<li>(.*?)<\/li>/g)].map(([, text]) => text)
}

// The same cases as game-workbench `tests/godot/directions.test.ts` (2aba5645).
it('W148: 왼쪽 대기 → 오른쪽 대기 뒤집기 → 왼쪽 기준 그림 순으로 안내한다', () => {
  const drawn = [picture('e'), picture('n'), picture('w')]
  expect(lines([motion('대기'), motion('대기', 'e'), motion('대기', 'w'), ...drawn])[0]).toBe('대기 · 대기 · e는 대기-e · n는 기준그림-n · w는 대기-w')
  expect(lines([motion('대기'), motion('대기', 'e'), ...drawn])[0]).toBe('대기 · 대기 · e는 대기-e · n는 기준그림-n · w는 대기-e 뒤집기')
  expect(lines([motion('대기'), ...drawn])[0]).toBe('대기 · 대기 · e는 기준그림-e · n는 기준그림-n · w는 기준그림-w')
  // A walk never falls back on a still picture.
  expect(lines([motion('걷기'), motion('걷기', 'e'), ...drawn])[1]).toBe('이동 · 걷기 · e는 걷기-e · n는 s 그림으로 대신 · w는 걷기-e 뒤집기')
})
