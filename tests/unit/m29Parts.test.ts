// M29 부위 단계 막힘 (M27 A ①③): 부위 편집기의 모양 「복제」가 늘 거절되던 것, 지적 하나를 고치면 남은 부위 검토 지적이
// 모두 「지난 결과」가 되던 것.
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { hashJson } from '../../src/core/hash'
import { PIXEL_SCHEMA_VERSION, type PixelDocument, type RigPartLayer } from '../../src/core/methods/pixel/document'
import { duplicateShape, reorderParts } from '../../src/core/methods/pixel/rigChanges'
import { currentLookProblems, lookPartHashes, rigLookChecks } from '../../src/core/stages/rigLook'
import { shapeCopyName } from '../../src/shared/rig'
import { tempDir } from './helpers'

const part = (id: string) => ({ id, name: id, parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } })
const shape = (id: string, partId: string, name: string) => ({ id, partId, name, image: { hash: 'x' } as unknown as RigPartLayer['shapes'][number]['image'] })

function doc(layer: RigPartLayer): PixelDocument {
  return { schemaVersion: PIXEL_SCHEMA_VERSION, width: 4, height: 4, palette: [], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] } as PixelDocument
}

function rig(): RigPartLayer {
  return {
    id: 'rig', name: '부위', kind: 'rig-part', visible: true,
    parts: [part('arm'), part('head')],
    shapes: [shape('arm.base', 'arm', 'base'), shape('head.base', 'head', 'base')],
    frames: { f1: [
      { partId: 'arm', shapeId: 'arm.base', x: 0, y: 0, z: 0, swap: {} },
      { partId: 'head', shapeId: 'head.base', x: 1, y: 0, z: 0, swap: {} }
    ] }
  }
}

describe('모양 복제 이름', () => {
  it.each([
    { name: 'base', id: 'arm.base', taken: [], copy: 'base_copy' },
    { name: 'base', id: 'arm.base', taken: ['arm.base_copy'], copy: 'base_copy2' },
    // 옛 데이터나 손으로 지은 한글 이름: 모양 ID의 뒷부분에서 쓸 수 있는 글자만.
    { name: '팔 모양', id: 'arm-shape', taken: [], copy: 'arm_shape_copy' },
    { name: '모양', id: 'arm.모양', taken: [], copy: 'shape_copy' },
    { name: 'x', id: `arm.${'a'.repeat(32)}`, taken: [], copy: `${'a'.repeat(27)}_copy` }
  ])('$id → $copy', ({ name, id, taken, copy }) => {
    const made = shapeCopyName({ id, name }, 'arm', [id, ...taken])
    expect(made).toBe(copy)
    expect(made).toMatch(/^[a-z0-9_]{1,32}$/)
  })

  it('복제 이름을 rigChanges가 받아 새 모양을 만든다', () => {
    const layer = rig()
    const name = shapeCopyName(layer.shapes[0], 'arm', layer.shapes.map((s) => s.id))
    const made = duplicateShape(doc(layer), 'rig', 'arm.base', name)
    expect(made.shapeId).toBe('arm.base_copy')
  })
})

describe('부위 검토 지적은 고친 부위만 지난 결과', () => {
  it('팔을 고쳐도 머리 지적은 그대로 쓸 수 있다', async () => {
    const stageDir = await tempDir()
    await mkdir(stageDir, { recursive: true })
    const before = rig()
    const problem = (p: string) => ({ part: p, kind: '빠진 곳', pose: 'rest', severity: 'visible', note: `${p} 지적`, both: true })
    await writeJsonAtomic(join(stageDir, 'look.json'), {
      rigHash: hashJson(before), partHashes: lookPartHashes(before), asks: [], problems: [problem('arm'), problem('head')], accepted: []
    })
    const after = rig()
    after.shapes = [...after.shapes, shape('arm.base_copy', 'arm', 'base_copy')]
    const checks = await rigLookChecks(stageDir, doc(after))
    expect(checks.map(({ text, amount }) => [text.split(' · ')[0], amount])).toEqual([['arm', '지난 결과'], ['head', '']])
  })
})

describe('부위 검토 지적과 앞뒤 순서 (M29 리뷰 2)', () => {
  it('모든 컷에서 팔을 머리 앞으로 옮기면 두 부위의 지적은 지난 결과, 그 뒤의 다리 지적은 그대로', () => {
    const before = rig()
    before.frames.f1[1].x = 0
    before.parts = [part('leg'), ...before.parts]
    before.shapes = [shape('leg.base', 'leg', 'base'), ...before.shapes]
    before.frames.f1 = [{ partId: 'leg', shapeId: 'leg.base', x: 0, y: 2, z: 0, swap: {} }, ...before.frames.f1]
    const change = reorderParts(doc(before), 'rig', 'f1', 'arm', 2, 'all')[0]
    if (!('after' in change)) throw new Error('레이어 바꾸기가 아닙니다')
    const after = change.after as unknown as RigPartLayer
    expect(after.parts.map((p) => p.id)).toEqual(['leg', 'head', 'arm'])
    const problem = (p: string) => ({ part: p, kind: '관절 겹침', pose: 'rest', severity: 'visible' as const, note: `${p} 지적`, both: true })
    const look = { rigHash: hashJson(before), partHashes: lookPartHashes(before), asks: [], problems: [problem('arm'), problem('head'), problem('leg')], accepted: [] }
    expect(currentLookProblems(look, after).map(({ part: p }) => p)).toEqual(['leg'])
  })
})
