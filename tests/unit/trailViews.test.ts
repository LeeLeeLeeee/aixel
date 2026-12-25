import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { libraryPaths, openLibrary } from '../../src/core/library'
import { decodePng, encodePng, type Rgba } from '../../src/core/png'
import { readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { changeTrail, openTrail, trailStatus } from '../../src/core/trail'
import type { TrailAction, TrailBox, TrailPartId, TrailView, WalkDoc } from '../../src/shared/trail'
import { movedLegs, raisedLegs } from '../../src/renderer/workspace/assets/trail/walkGeometry'
import { snakeCharacter } from '../fixtures/snake'
import { limb, walkerBody } from '../fixtures/walker'
import { confirmSnakeParts } from '../fixtures/snakeParts'
import { walkerCharacter } from '../fixtures/walkerCharacter'
import { tempLibrary } from './helpers'

type Change = TrailAction extends infer A ? A extends { hash: string } ? Omit<A, 'hash'> : never : never
const PICTURES: Record<TrailPartId, Rgba> = { body: walkerBody(), head: limb(18, 14, [2, 11], [15, 2]), tail: limb(22, 6, [2, 2], [19, 3]) }

async function made(camera: 'quarter' | 'side', make = snakeCharacter) {
  const lib = await tempLibrary()
  const asset = await make(lib, camera)
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const act = async (change: Change): Promise<TrailView> => changeTrail(target, { ...change, hash: (await openTrail(target)).hash } as TrailAction)
  const send = async () => {
    const fresh = await openLibrary(lib.root)
    const { baseVersion, expectedVersions } = await readExportPreview(fresh, target.assetId)
    await sendToGame(fresh, target.assetId, baseVersion!, { expectedVersions })
    const json = async (name: string) => JSON.parse(await readFile(join(libraryPaths.export(lib.root, target.assetId), name), 'utf8'))
    return { version: (await json('export.json')).version, trail: (await json('asset.json')).trail }
  }
  return { asset, target, act, send }
}

describe.each(['quarter', 'side'] as const)('W223 %s 이동 방식', (camera) => {
  it('시점을 알리며 열린다', async () => {
    const { target, asset } = await made(camera)
    expect(await trailStatus(asset)).toMatchObject({ version: null, draft: false })
    expect((await openTrail(target)).camera).toBe(camera)
  })

  it('왼쪽을 보는 부위는 돌리면 거꾸로 서므로, 오른쪽을 보는 것이 있으면 내놓지 않는다', async () => {
    const { target, asset } = await made(camera)
    const offered = async () => (await openTrail(target)).rigs.map(({ stageId }) => stageId)
    await confirmSnakeParts(asset, { facing: 'w' })
    expect(await offered()).toEqual(['08-parts-w'])
    await confirmSnakeParts(asset, { facing: 'e' })
    expect(await offered()).toEqual(['08-parts-e'])
  })

  it('다리로 걷는 몸을 만들어 v4로 보낸다', async () => {
    const { act, send } = await made(camera)
    await act({ kind: 'kind', to: 'walk' })
    for (const part of ['head', 'body', 'tail'] as const) await act({ kind: 'picture', part, png: encodePng(PICTURES[part]) })
    const view = await act({ kind: 'confirm' })
    expect(view.issues).toEqual([])
    const { legs } = view.doc as WalkDoc
    // Every foot is under the body: it stands on the floor below it.
    for (const { hip, foot } of legs) expect(foot[1]).toBeGreaterThan(hip[1])
    const sent = await send()
    expect(sent.version).toBe(4)
    expect(Object.keys(sent.trail).sort()).toEqual(['body', 'count', 'head', 'kind', 'legs', 'stride', 'tail'])
    expect(sent.trail.legs).toEqual(legs)
  })

  it('뱀도 만들어 v4로 보낸다', async () => {
    const { act, send } = await made(camera)
    const boxes: Record<TrailPartId, TrailBox> = { tail: { x: 2, y: 22, width: 20, height: 20 }, body: { x: 20, y: 22, width: 20, height: 20 }, head: { x: 40, y: 18, width: 22, height: 28 } }
    await act({ kind: 'cut', source: { stageId: '04-touch', frameId: 'f1', turns: 0, ...(camera === 'quarter' && { tilt: -2 }) }, boxes })
    await act({ kind: 'edit', doc: { count: 7, joined: { head: true, tail: true }, points: {} } })
    await act({ kind: 'confirm' })
    expect(await send()).toMatchObject({ version: 4, trail: { kind: 'snake', count: 7 } })
  })
})

describe('W223 쿼터뷰의 비스듬한 그림', () => {
  const PARTS = { body: 'shell.base', head: 'upper_front_right.base', tail: 'lower_front_right.base' }
  const walker = async () => {
    const all = await made('quarter', walkerCharacter)
    await all.act({ kind: 'kind', to: 'walk' })
    return { ...all, reuse: (tilt?: -1) => all.act({ kind: 'reuse', source: { stageId: '06-parts', turns: 0, ...(tilt && { tilt }) }, parts: PARTS }) }
  }

  it('원본과 부위를 편 것과 그린 그대로인 것 둘로 내놓고, 뱀은 다 펴고 걷는 몸은 절반만 편다', async () => {
    const { act, target } = await made('quarter', walkerCharacter)
    const tilts = ({ sources, rigs }: TrailView) => [sources.map(({ tilt }) => tilt), rigs.map(({ tilt }) => tilt)]
    expect(tilts(await openTrail(target))).toEqual([[-2, undefined], [-2, undefined]])
    expect(tilts(await act({ kind: 'kind', to: 'walk' }))).toEqual([[-1, undefined], [-1, undefined]])
  })

  it('편 부위의 관절은 그림 위에 있고, 몸통이 수평이 된다', async () => {
    const { reuse, asset } = await walker()
    const [asDrawn, level] = [await reuse(), await reuse(-1)]
    /** How much lower the right end of the shell is than its left end. */
    const slope = async ({ doc }: TrailView): Promise<number> => {
      const { width, height, data } = decodePng(await asset.blobs.get(doc.parts.body!.image))
      const end = (x: number): number => {
        const rows = Array.from({ length: height }, (_, y) => y).filter((y) => data[(y * width + x) * 4 + 3])
        return rows.reduce((sum, y) => sum + y, 0) / rows.length
      }
      return end(width - 1) - end(0)
    }
    expect(await slope(asDrawn)).toBeGreaterThan(4)
    expect(Math.abs(await slope(level))).toBeLessThanOrEqual(1.5)
    for (const id of ['head', 'tail'] as const) {
      const { image, front, back, from } = level.doc.parts[id]!
      expect(from).toMatchObject({ tilt: -1 })
      const { width, data } = decodePng(await asset.blobs.get(image))
      for (const [x, y] of [front!, back!]) expect(data[(y * width + x) * 4 + 3]).toBe(255)
    }
    expect((level.doc as WalkDoc).legs).toHaveLength(4)
    expect([level.issues, level.behind]).toEqual([[], []])
  })

  it('편 그림으로 만든 것은 방식을 바꾸면 새로 고른다: 뱀과 걷는 몸은 펴는 각도가 다르다', async () => {
    const { reuse, act } = await walker()
    await reuse(-1)
    expect((await act({ kind: 'kind', to: 'snake' })).doc).toMatchObject({ kind: 'snake', source: null, parts: {} })
    expect((await act({ kind: 'undo' })).doc).toMatchObject({ kind: 'walk', parts: { body: { from: { tilt: -1 } } } })
  })
})

describe('W223 다리 놓기', () => {
  const doc = (feet: number[]): WalkDoc => ({
    kind: 'walk', source: null, stride: 12,
    parts: { body: { image: { hash: '', ext: 'png' }, width: 30, height: 20 }, head: { image: { hash: '', ext: 'png' }, width: 20, height: 6, front: [2, 3], back: [17, 3] }, tail: { image: { hash: '', ext: 'png' }, width: 20, height: 6, front: [2, 3], back: [17, 3] } },
    legs: feet.map((y, i) => ({ hip: [i < 2 ? 24 : 5, 15], foot: [i < 2 ? 24 : 5, y], bend: 1 }))
  })
  const heights = (legs: WalkDoc['legs']) => legs.map(({ foot }) => foot[1])

  it('옆뷰에서 발 하나를 내리면 모든 발이 한 바닥에 서고, 다리가 닿는 곳까지만 간다', () => {
    const start = doc([36, 36, 36, 36])
    expect(heights(movedLegs(start, 0, 'foot', 0, 3, false, 'side'))).toEqual([39, 39, 39, 39])
    expect(heights(movedLegs(start, 0, 'foot', 0, 99, false, 'side'))).toEqual([43, 43, 43, 43])
    const wide = movedLegs(start, 0, 'foot', 5, 0, true, 'side')
    expect(wide.map(({ foot }) => foot)).toEqual([[29, 36], [29, 36], [5, 36], [5, 36]])
  })

  it('몸을 올리고 내려도 발끼리의 높이는 그대로이고, 쿼터뷰의 다리는 0.85까지만 편다', () => {
    const start = doc([30, 36, 30, 36])
    expect(heights(raisedLegs(start, 4, 'quarter').legs)).toEqual([26, 32, 26, 32])
    expect(raisedLegs(start, -99, 'quarter')).toMatchObject({ dy: -4 })
    expect(heights(raisedLegs(start, -99, 'quarter').legs)).toEqual([34, 40, 34, 40])
    expect(raisedLegs(start, 99, 'quarter').dy).toBe(14)
  })
})
