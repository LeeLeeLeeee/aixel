import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { colorVariant } from '../../src/core/colorVariant'
import { writeExportBundle } from '../../src/core/exportBundle'
import { sha256 } from '../../src/core/hash'
import { libraryPaths, openLibrary } from '../../src/core/library'
import { decodePng, encodePng, type Rgba } from '../../src/core/png'
import { lastSentParts, readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { changeTrail, latestTrail, openTrail, parseTrailDoc } from '../../src/core/trail'
import { firstJoints } from '../../src/core/trailPicture'
import { layLeg } from '../../src/renderer/workspace/assets/trail/walkGeometry'
import { applyVariantColors } from '../../src/shared/colorVariant'
import { EMPTY_TRAIL, legLengths, legsOf, walkTrail, type TrailAction, type TrailBox, type TrailPartId, type TrailView, type WalkDoc, type WalkEdit, type WalkLeg } from '../../src/shared/trail'
import { snakeCharacter, SNAKE_COLORS } from '../fixtures/snake'
import { confirmWalkerParts, limb, walkerBody } from '../fixtures/walker'
import { tempLibrary } from './helpers'

type Change = TrailAction extends infer A ? A extends { hash: string } ? Omit<A, 'hash'> : never : never
type WalkView = TrailView & { doc: WalkDoc }
const SNAKE_BOXES: Record<TrailPartId, TrailBox> = {
  tail: { x: 2, y: 22, width: 22, height: 20 }, body: { x: 20, y: 22, width: 24, height: 20 }, head: { x: 40, y: 18, width: 24, height: 28 }
}
/** Drawn slanted and lying: the parts may point any way. */
const PICTURES: Record<TrailPartId, Rgba> = { body: walkerBody(), head: limb(18, 14, [2, 11], [15, 2]), tail: limb(22, 6, [2, 2], [19, 3]) }

async function walker(kind: 'snake' | 'walk' = 'walk') {
  const lib = await tempLibrary()
  const asset = await snakeCharacter(lib)
  const { assetId } = asset.meta
  const target = { root: lib.root, assetId }
  const open = () => openTrail(target)
  const act = async (change: Change): Promise<WalkView> => await changeTrail(target, { ...change, hash: (await open()).hash } as TrailAction) as WalkView
  const put = async (parts: readonly TrailPartId[] = ['head', 'body', 'tail']) => {
    for (const part of parts) await act({ kind: 'picture', part, png: encodePng(PICTURES[part]) })
    return await open() as WalkView
  }
  const edit = async (change: Partial<WalkEdit>) => {
    const { doc: { legs, stride } } = await open() as WalkView
    return act({ kind: 'edit', doc: { kind: 'walk', legs, stride, points: {}, ...change } })
  }
  const send = async () => {
    const fresh = await openLibrary(lib.root)
    const { baseVersion, expectedVersions } = await readExportPreview(fresh, assetId)
    return sendToGame(fresh, assetId, baseVersion!, { expectedVersions })
  }
  const dir = libraryPaths.export(lib.root, assetId)
  const json = async (name: string) => JSON.parse(await readFile(join(dir, name), 'utf8'))
  if (kind === 'walk') await act({ kind: 'kind', to: 'walk' })
  return { lib, asset, assetId, target, open, act, put, edit, send, dir, json }
}
const ids = ({ issues }: Pick<TrailView, 'issues'>) => issues.map(({ id, block }) => `${id}${block ? '!' : ''}`)

describe('W222 보행 부위', () => {
  it('세 그림이 모이면 네 다리를 몸통 가장자리에 붙이고, 바로 확정할 수 있다', async () => {
    const { put, act, open } = await walker()
    expect(ids(await open())).toEqual(['missing-tail!', 'missing-body!', 'missing-head!'])
    expect((await put(['head', 'body'])).doc.legs).toEqual([])
    const { doc, issues } = await put(['tail'])
    expect(issues).toEqual([])
    expect(doc.legs).toHaveLength(4)
    const [frontLeft, frontRight, hindLeft, hindRight] = doc.legs
    expect(frontLeft.hip[0]).toBeGreaterThan(hindLeft.hip[0])
    expect([frontLeft.hip[0], hindLeft.hip[0]]).toEqual([frontRight.hip[0], hindRight.hip[0]])
    expect(frontLeft.foot[1]).toBeLessThan(0)
    expect(frontRight.foot[1]).toBeGreaterThan(19)
    // The front knees go ahead, the hind ones back, the same on both sides.
    expect(doc.legs.map(({ bend }) => bend)).toEqual([1, -1, -1, 1])
    for (const { hip: [x, y] } of doc.legs) expect(PICTURES.body.data[(y * 28 + x) * 4 + 3]).toBe(255)
    expect((await act({ kind: 'confirm' })).version).toBe(1)
    expect((await act({ kind: 'undo' })).doc.legs).toEqual([])
    expect((await act({ kind: 'redo' })).confirmed).toBe(true)
  })

  it('관절은 어느 쪽으로 그린 다리든 칠한 두 끝에 놓이고, 몸통에 가까운 끝이 앞이다', () => {
    const near = (a: readonly number[], b: readonly number[]) => expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(3)
    for (const [from, to] of [[[2, 2], [27, 27]], [[27, 2], [2, 27]], [[2, 15], [27, 15]], [[15, 2], [15, 27]]] as [[number, number], [number, number]][]) {
      const image = limb(30, 30, from, to)
      for (const [start, end] of [[from, to], [to, from]]) {
        const { front, back } = firstJoints('head', image, 'walk', start)
        near(front!, start)
        near(back!, end)
      }
    }
    const dot = firstJoints('tail', limb(4, 4, [1, 1], [1, 2]), 'walk')
    expect(dot.front).not.toEqual(dot.back)
    expect(firstJoints('body', walkerBody(), 'walk')).toEqual({})
  })

  it('게임이 읽지 못하는 값은 저장하지 않는다', async () => {
    const { put, edit, act, open } = await walker()
    const { doc } = await put()
    const leg = (change: object): WalkLeg[] => doc.legs.map((one, i) => i ? one : { ...one, ...change })
    await expect(edit({ legs: doc.legs.slice(0, 3) })).rejects.toThrow('2, 4, 6, 8')
    await expect(edit({ legs: leg({ hip: [28, 3] }) })).rejects.toThrow('몸통 그림 밖')
    await expect(edit({ legs: leg({ hip: [-1, 3] }) })).rejects.toThrow('몸통 그림 밖')
    await expect(edit({ legs: leg({ foot: [0, -1025] }) })).rejects.toThrow('1024')
    await expect(edit({ legs: leg({ foot: [0.5, 1] }) })).rejects.toThrow('정수')
    await expect(edit({ legs: leg({ bend: 0 }) })).rejects.toThrow('굽히는')
    await expect(edit({ stride: 0 })).rejects.toThrow()
    await expect(edit({ stride: 257 })).rejects.toThrow('1~256')
    await expect(edit({ points: { head: { front: [3, 3], back: [3, 3] } } })).rejects.toThrow('서로 다른')
    await expect(edit({ points: { tail: { back: [22, 3] } } })).rejects.toThrow('그림 밖')
    await expect(act({ kind: 'edit', doc: { count: 9, joined: { head: true, tail: true }, points: {} } })).rejects.toThrow('그사이')
    expect(() => parseTrailDoc({ ...doc, kind: 'hop' })).toThrow('모르는 이동 방식')
    expect((await open()).doc).toEqual(doc)
    const kept = await edit({ legs: leg({ foot: [-1024, 1024], bend: -1, extra: 1 }), stride: 256 })
    expect(kept.doc.legs[0]).toEqual({ hip: doc.legs[0].hip, foot: [-1024, 1024], bend: -1 })
  })

  it('닿지 않는 발과 큰 보폭, 틈은 알리기만 한다', async () => {
    const { put, edit, act } = await walker()
    const { doc } = await put()
    const far = await edit({ legs: doc.legs.map((leg, i) => i === 3 ? { ...leg, foot: [leg.hip[0], leg.hip[1] + 60] } : leg) })
    expect(ids(far)).toContain('leg-3')
    expect(far.issues.find(({ id }) => id === 'leg-3')).toMatchObject({ leg: 3, text: expect.stringContaining('오른쪽 2번째') })
    await act({ kind: 'undo' })
    expect(ids(await edit({ stride: 200 }))).toEqual(['stride'])
    await act({ kind: 'undo' })
    expect(ids(await edit({ legs: doc.legs.map((leg, i) => i ? leg : { ...leg, hip: [0, 0] }) }))).toContain('gap-head')
    expect((await act({ kind: 'confirm' })).version).toBe(1)
  })

  it('다리 수를 바꿔도 맨 앞과 맨 뒤 쌍은 그대로다', async () => {
    const { put, edit } = await walker()
    const { doc: { legs } } = await put()
    const body = PICTURES.body
    for (const count of [6, 8] as const) {
      const more = legsOf(legs, count, body)
      expect([...more.slice(0, 2), ...more.slice(-2)]).toEqual(legs)
      const x = more.map(({ hip }) => hip[0])
      expect(x).toEqual([...x].sort((a, b) => b - a))
      expect((await edit({ legs: more })).doc.legs).toEqual(more)
      expect(legsOf(more, 4, body)).toEqual(legs)
    }
    const two = legsOf(legs, 2, body)
    expect((await edit({ legs: two })).issues).toEqual([])
    expect((await edit({ legs: legsOf(two, 8, body) })).doc.legs).toHaveLength(8)
  })

  it('새로 끼운 쌍은 앞쪽이면 앞으로, 뒤쪽이면 뒤로 굽어 무릎이 겹치지 않는다', async () => {
    const { put } = await walker()
    const { doc } = await put()
    const lengths = legLengths(doc.parts)
    const spot = ([x, y]: readonly number[]) => ({ x, y })
    const knees = (legs: WalkLeg[], side: 0 | 1) => legs.filter((_, i) => i % 2 === side)
      .map(({ hip, foot, bend }) => layLeg(spot(hip), spot(foot), lengths, bend).knee.x)
    const bends = (legs: WalkLeg[]) => legs.map(({ bend }) => bend)
    const flipped = doc.legs.map((leg) => ({ ...leg, bend: -leg.bend as 1 | -1 }))
    expect(bends(legsOf(doc.legs, 6, PICTURES.body))).toEqual([1, -1, 1, -1, -1, 1])
    expect(bends(legsOf(doc.legs, 8, PICTURES.body))).toEqual([1, -1, 1, -1, -1, 1, -1, 1])
    // The knees a person turned at the two ends stay; only the new pairs are set.
    expect(bends(legsOf(flipped, 8, PICTURES.body))).toEqual([-1, 1, 1, -1, -1, 1, 1, -1])
    expect(bends(legsOf(legsOf(doc.legs, 2, PICTURES.body), 8, PICTURES.body))).toEqual([1, -1, 1, -1, -1, 1, -1, 1])
    for (const side of [0, 1] as const) {
      const x = knees(legsOf(doc.legs, 8, PICTURES.body), side)
      for (let i = 1; i < x.length; i++) expect(x[i - 1] - x[i]).toBeGreaterThan(1)
    }
  })

  it('몸통 상자를 옮겨도 엉덩이와 발은 원본의 같은 픽셀에 남고, 나간 엉덩이는 가장자리로 당긴다', async () => {
    const { act } = await walker()
    const source = { stageId: '04-touch', frameId: 'f1', turns: 3 as const }
    const { doc } = await act({ kind: 'cut', source, boxes: SNAKE_BOXES })
    expect(doc.legs).toHaveLength(4)
    // Both leg pictures have the end nearer the part before them as the front.
    expect(doc.parts.head!.front![0]).toBeLessThan(doc.parts.head!.back![0])
    expect(doc.parts.tail!.front![0]).toBeGreaterThan(doc.parts.tail!.back![0])
    const wider = await act({ kind: 'cut', source, boxes: { body: { x: 17, y: 20, width: 30, height: 24 } } })
    expect(wider.doc.legs).toEqual(doc.legs.map(({ hip, foot, bend }) => ({ hip: [hip[0] + 3, hip[1] + 2], foot: [foot[0] + 3, foot[1] + 2], bend })))
    const small = await act({ kind: 'cut', source, boxes: { body: { x: 28, y: 28, width: 6, height: 6 } } })
    for (const { hip: [x, y] } of small.doc.legs) expect(x >= 0 && y >= 0 && x < 6 && y < 6).toBe(true)
  })
})

describe('W222 이동 방식 바꾸기', () => {
  it('뱀에서 바꾸면 몸통만 남고, 돌아가면 만들던 뱀이 그대로다', async () => {
    const { act, open } = await walker('snake')
    await act({ kind: 'cut', source: { stageId: '04-touch', frameId: 'f1', turns: 3 }, boxes: SNAKE_BOXES })
    const snake = await act({ kind: 'edit', doc: { count: 7, joined: { head: true, tail: true }, points: {} } })
    const walk = await act({ kind: 'kind', to: 'walk' })
    expect(walk.doc).toMatchObject({ kind: 'walk', source: snake.doc.source, legs: [] })
    expect(Object.keys(walk.doc.parts)).toEqual(['body'])
    expect(walk.doc.parts.body).toEqual({ ...snake.doc.parts.body, front: undefined, back: undefined })
    expect((await act({ kind: 'undo' })).doc).toEqual(snake.doc)
    await act({ kind: 'redo' })
    expect((await act({ kind: 'kind', to: 'snake' })).doc).toEqual(snake.doc)
    expect((await act({ kind: 'kind', to: 'walk' })).doc).toEqual(walk.doc)
    expect((await open()).undo).toBe(true)
  })

  it('빈 작업과 옛 뱀 파일의 모양은 그대로다', async () => {
    const { open } = await walker('snake')
    expect((await open()).doc).toEqual(EMPTY_TRAIL)
    expect(Object.keys(parseTrailDoc(EMPTY_TRAIL)).sort()).toEqual(['count', 'joined', 'kind', 'parts', 'source'])
  })
})

describe('W222 06 부위 재사용', () => {
  const reuse = { kind: 'reuse', source: { stageId: '06-parts', turns: 3 }, parts: { body: 'body.base', head: 'thigh_l.base', tail: 'shin_l.base' } } as const

  it('부위 나무의 엉덩이와 무릎을 쓰고, 발은 아랫다리의 먼 끝에 둔다', async () => {
    const { act, asset } = await walker()
    await confirmWalkerParts(asset)
    const { doc, issues } = await act(reuse)
    // Turned 270°: a cell (x, y) of a w-wide shape goes to (y, w − 1 − x). Thigh 14 × 5 at (36, 24), shin 16 × 4 at (46, 24).
    expect([doc.parts.head!.front, doc.parts.head!.back]).toEqual([[2, 11], [2, 1]])
    expect(doc.parts.tail!.front).toEqual([2, 13])
    expect(doc.parts.tail!.back![1]).toBeLessThan(4)
    // The body carries the thigh at (38, 26): in its own 18 × 28 picture (15, 8), turned (8, 2).
    expect(doc.legs.filter(({ hip }) => hip[0] === 8).map(({ hip }) => hip[1])).toEqual([2, 15])
    expect(issues.filter(({ block }) => block)).toEqual([])
    expect((await act({ kind: 'confirm' })).version).toBe(1)
  })

  it('06을 새로 확정하면 바뀐 부위만 알리고, 다시 만들어도 옮긴 관절과 다리가 남는다', async () => {
    const { act, edit, open, asset } = await walker()
    await confirmWalkerParts(asset)
    const { doc } = await act(reuse)
    const legs = doc.legs.map((leg, i) => i ? leg : { ...leg, foot: [leg.foot[0] + 3, leg.foot[1] - 1] as [number, number] })
    await edit({ legs, points: { head: { front: [1, 10], back: doc.parts.head!.back } } })
    await confirmWalkerParts(asset)
    expect((await open()).behind).toEqual([])
    await confirmWalkerParts(asset, { thigh: '1' })
    expect((await open()).behind).toEqual([{ part: 'head', reason: 'version' }])
    await expect(act({ kind: 'confirm' })).rejects.toThrow('윗다리')
    const view = await act({ kind: 'refresh' })
    expect([view.behind, view.doc.parts.head!.front, view.doc.legs]).toEqual([[], [1, 10], legs])
    await confirmWalkerParts(asset, { thigh: '1', grow: 4 })
    const grown = await act({ kind: 'refresh' })
    expect(grown.doc.parts.body!.width).toBe(32)
    expect(grown.doc.legs[0].foot[0] - grown.doc.legs[0].hip[0]).toBe(legs[0].foot[0] - legs[0].hip[0])
  })
})

describe('W222 보행 묶음', () => {
  it('v4 묶음의 trail과 세 그림으로 보내고, 판과 이름을 구별한다', async () => {
    const { put, edit, act, send, json, dir, lib, assetId, target } = await walker()
    const { doc } = await put()
    await act({ kind: 'confirm' })
    const preview = await readExportPreview(lib, assetId)
    expect([preview.trail, preview.blockers]).toEqual([{ kind: 'walk', version: 1, count: 4, basicOnly: false }, []])
    await send()
    const [manifest, sent] = [await json('export.json'), await json('asset.json')]
    expect(manifest.version).toBe(4)
    expect(sent.trail).toEqual(walkTrail(doc))
    expect(Object.keys(sent.trail).sort()).toEqual(['body', 'count', 'head', 'kind', 'legs', 'stride', 'tail'])
    expect(Object.keys(sent.trail.body).sort()).toEqual(['height', 'width'])
    for (const id of ['head', 'body', 'tail'] as const) {
      const bytes = await readFile(join(dir, `trail-${id}.png`))
      expect(manifest.files[`trail-${id}.png`]).toBe(sha256(bytes))
      expect(Buffer.from(decodePng(bytes).data).equals(Buffer.from(PICTURES[id].data))).toBe(true)
    }
    expect((await readExportPreview(lib, assetId)).blockers).toMatchObject([expect.stringContaining('이미 게임에 보냈습니다')])
    await edit({ stride: doc.stride + 1 })
    await act({ kind: 'confirm' })
    const asset = await openAsset(await openLibrary(lib.root), assetId)
    expect(await lastSentParts(asset, manifest.exportVersion)).toMatchObject({ parts: expect.arrayContaining([{ label: '다리로 걷기', version: 1 }]), newer: ['다리로 걷기'] })
    await changeTrail(target, { kind: 'basicOnly', on: true })
    await send()
    expect([(await json('export.json')).version, (await readdir(dir)).filter((name) => name.startsWith('trail-'))]).toEqual([2, []])
  })

  it('색 변형은 다리 그림의 색만 바꾸고 관절과 다리를 옮긴다', async () => {
    const { put, act, lib, asset, assetId } = await walker()
    const { doc } = await put()
    await act({ kind: 'confirm' })
    const [, SKIN, STRIPE] = SNAKE_COLORS
    const colors = { [SKIN]: STRIPE, [STRIPE]: SKIN }
    const { view } = await colorVariant(lib.root, assetId, { kind: 'open' })
    expect(view!.sheets.map(({ name }) => name)).toEqual(expect.arrayContaining(['보행 윗다리', '보행 몸통', '보행 아랫다리']))
    const made = (await colorVariant(lib.root, assetId, { kind: 'create', name: '노란 걸음', snapshot: view!.snapshot, colors, kept: {} })).assetId!
    const variant = await openAsset(lib, made)
    const copy = (await latestTrail(variant))!.document as WalkDoc
    expect([copy.legs, copy.stride]).toEqual([doc.legs, doc.stride])
    for (const id of ['head', 'body', 'tail'] as const) {
      const picture = decodePng(await asset.blobs.get(doc.parts[id]!.image))
      applyVariantColors(picture.data, colors, new Set())
      expect(Buffer.from(decodePng(await variant.blobs.get(copy.parts[id]!.image)).data).equals(Buffer.from(picture.data))).toBe(true)
      expect({ ...copy.parts[id], image: null }).toEqual({ ...doc.parts[id], image: null })
    }
    expect((await writeExportBundle(lib, made)).exportJson.version).toBe(4)
  })
})
