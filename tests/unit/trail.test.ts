import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { applyCleanup, previewCleanup } from '../../src/core/cleanup'
import { writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { libraryPaths, openLibrary } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { changeTrail, openTrail, parseTrailDoc, trailStatus } from '../../src/core/trail'
import { layTrail, snakeTrail, turnsToRight, type SnakeDoc, type SnakeEdit, type SnakeTrail, type TrailAction, type TrailBox, type TrailPartId, type TrailView } from '../../src/shared/trail'
import { countAt, draggedBox, firstBoxes, movedJoint, previewWay, turnedBox } from '../../src/renderer/workspace/assets/trail/trailGeometry'
import { snakeCharacter, snakePicture, SNAKE_COLORS } from '../fixtures/snake'
import { tempLibrary } from './helpers'

const BOXES: Record<TrailPartId, TrailBox> = {
  tail: { x: 2, y: 22, width: 22, height: 20 }, body: { x: 20, y: 22, width: 24, height: 20 }, head: { x: 40, y: 18, width: 24, height: 28 }
}
/** An action without its hash. */
type Change = TrailAction extends infer A ? A extends { hash: string } ? Omit<A, 'hash'> : never : never

type SnakeView = TrailView & { doc: SnakeDoc }

async function snake(camera?: 'side') {
  const lib = await tempLibrary()
  const asset = await snakeCharacter(lib, camera)
  const { assetId } = asset.meta
  const target = { root: lib.root, assetId }
  const act = async (change: Change): Promise<SnakeView> =>
    await changeTrail(target, { ...change, hash: (await openTrail(target)).hash } as TrailAction) as SnakeView
  const cut = (boxes: Partial<Record<TrailPartId, TrailBox>> = BOXES, turns: 0 | 1 | 2 | 3 = 3) =>
    act({ kind: 'cut', source: { stageId: '04-touch', frameId: 'f1', turns }, boxes })
  const edit = (doc: Partial<SnakeEdit>) =>
    act({ kind: 'edit', doc: { count: 9, joined: { head: true, tail: true }, points: {}, ...doc } })
  const make = async (count = 9) => { await cut(); await edit({ count }); return act({ kind: 'confirm' }) }
  const send = async () => {
    const fresh = await openLibrary(lib.root)
    const { baseVersion, expectedVersions } = await readExportPreview(fresh, assetId)
    return sendToGame(fresh, assetId, baseVersion!, { expectedVersions })
  }
  const dir = libraryPaths.export(lib.root, assetId)
  const json = async (name: string) => JSON.parse(await readFile(join(dir, name), 'utf8'))
  return { lib, asset, assetId, target, act, cut, edit, make, send, dir, json }
}

describe('W219 뱀 부위', () => {
  it('그림을 오른쪽으로 돌려 잘라 세 부위와 연결점을 만들고, 한 단계씩 되돌린다', async () => {
    const { target, cut, edit, act, asset } = await snake()
    const start = await openTrail(target)
    expect(start).toMatchObject({ doc: { count: 9, parts: {} }, undo: false, version: null, sources: [{ label: '기준 그림', turns: 3 }] })
    const view = await cut()
    const { head, body, tail } = view.doc.parts
    expect([head!.width, head!.height, body!.width, tail!.width]).toEqual([24, 28, 24, 22])
    expect(body!.front![1]).toBe(body!.back![1])
    // The head faces right once turned: its eyes are in the right half.
    const picture = decodePng(await asset.blobs.get(head!.image))
    const eyes = Array.from({ length: 24 * 28 }, (_, i) => i).filter((i) => picture.data[i * 4] === 0xf4)
    expect(eyes.length).toBe(4)
    expect(eyes.every((i) => i % 24 > 12)).toBe(true)
    expect(view.issues.map(({ id, block }) => [id, block])).toEqual([['apart-head', true], ['apart-tail', true]])

    const joined = await edit({ joined: { head: true, tail: false } })
    expect(joined.doc.joined).toEqual({ head: true, tail: false })
    expect((await act({ kind: 'undo' })).doc.joined.head).toBe(false)
    expect((await act({ kind: 'undo' })).doc.parts).toEqual({})
    await act({ kind: 'redo' })
    const again = await act({ kind: 'redo' })
    expect([again.doc.joined.head, again.redo]).toEqual([true, false])
    await expect(changeTrail(target, { kind: 'undo', hash: view.hash })).rejects.toThrow('그사이')
  })

  it('상자를 옮겨도 연결점은 그림의 같은 자리에 남고, 다른 그림을 자르면 연결이 풀린다', async () => {
    const { cut, edit } = await snake()
    await cut()
    const before = await edit({ points: { head: { back: [3, 13] } } })
    const after = await cut({ head: { ...BOXES.head, x: 38, y: 20 } })
    expect(after.doc.parts.head!.back).toEqual([5, 11])
    expect(after.doc.parts.body).toEqual(before.doc.parts.body)
    expect(after.doc.joined).toEqual({ head: true, tail: true })
    expect((await cut(BOXES, 2)).doc.joined).toEqual({ head: false, tail: false })
  })

  it('게임이 쓸 수 없는 값은 저장하지 않는다', async () => {
    const { cut, edit, act, target } = await snake()
    await cut()
    const { doc } = await openTrail(target)
    await expect(edit({ count: 2 })).rejects.toThrow()
    await expect(edit({ count: 16 })).rejects.toThrow('3~15')
    await expect(edit({ points: { head: { back: [12, 14] } } })).rejects.toThrow('가운데보다 왼쪽')
    expect((await edit({ points: { head: { back: [11, 14] } } })).doc.parts.head!.back).toEqual([11, 14])
    await expect(edit({ points: { tail: { front: [0, 10] } } })).rejects.toThrow('1px 이상')
    expect((await edit({ points: { tail: { front: [1, 10] } } })).doc.parts.tail!.front).toEqual([1, 10])
    await expect(edit({ points: { body: { front: [20, 9], back: [2, 10] } } })).rejects.toThrow('같은 높이')
    await expect(edit({ points: { body: { front: [3, 9], back: [2, 9] } } })).rejects.toThrow('2~256')
    await expect(edit({ points: { head: { back: [2, 28] } } })).rejects.toThrow('그림 밖')
    await expect(cut({ head: { ...BOXES.head, x: 50 } })).rejects.toThrow('그림 밖')
    expect(() => parseTrailDoc({ ...doc, count: 3.5 })).toThrow()
    await expect(act({ kind: 'picture', part: 'body', png: encodePng(blankImage(16, 16)) })).rejects.toThrow('비어')
    await expect(act({ kind: 'picture', part: 'body', png: encodePng(blankImage(513, 8)) })).rejects.toThrow('512px')
    await expect(act({ kind: 'picture', part: 'body', png: new Uint8Array([1, 2]) })).rejects.toThrow('PNG')
  })

  it('비거나 떨어진 부위는 확정을 막고, 틈은 알리기만 한다', async () => {
    const { cut, edit, act, target } = await snake()
    await cut({ ...BOXES, tail: { x: 0, y: 0, width: 10, height: 10 } })
    expect((await openTrail(target)).issues).toMatchObject([{ id: 'empty-tail', block: true }])
    await cut()
    await expect(act({ kind: 'confirm' })).rejects.toThrow('몸통에 붙지')
    const gap = await edit({ points: { head: { back: [0, 0] } } })
    expect(gap.issues).toMatchObject([{ id: 'gap-head', block: false }])
    expect((await act({ kind: 'confirm' })).version).toBe(1)
  })

  it('PNG로 넣은 부위도 쓰고, 다시 자를 수 있다', async () => {
    const { cut, act } = await snake()
    await cut()
    const image = blankImage(300, 6)
    for (let x = 0; x < 300; x++) for (let y = 1; y < 5; y++) setPixel(image, x, y, SNAKE_COLORS[1])
    const { doc } = await act({ kind: 'picture', part: 'body', png: encodePng(image) })
    expect(doc.parts.body).toMatchObject({ width: 300, front: [258, 3], back: [2, 3] })
    expect(doc.parts.body!.box).toBeUndefined()
    expect((await cut({ body: BOXES.body })).doc.parts.body).toMatchObject({ width: 24, box: BOXES.body })
  })

  it('옆보기 캐릭터에는 없다', async () => {
    const { target, asset } = await snake('side')
    expect(await trailStatus(asset)).toBeNull()
    await expect(openTrail(target)).rejects.toThrow('탑뷰')
  })
})

describe('W219 v4 묶음', () => {
  it('확정한 뱀을 v4로 보내고, 같은 판은 다시 보내지 않는다', async () => {
    const { make, send, json, dir, act, edit, lib, assetId, target, asset: { dir: assetDir } } = await snake()
    const view = await make(7)
    const preview = await readExportPreview(lib, assetId)
    expect(preview.trail).toEqual({ kind: 'snake', version: 1, count: 7, basicOnly: false })
    expect(preview.blockers).toEqual([])
    await send()
    const [manifest, asset] = [await json('export.json'), await json('asset.json')]
    expect([manifest.version, asset.version]).toEqual([4, 1])
    expect(asset.trail).toEqual(snakeTrail(view.doc))
    expect(Object.keys(asset.trail).sort()).toEqual(['body', 'count', 'head', 'kind', 'tail'])
    expect(JSON.parse(await readFile(join(assetDir, 'stages', 'trail', 'exported', 'v1.json'), 'utf8'))).toMatchObject({ exportVersion: 1 })
    for (const id of ['head', 'body', 'tail'] as const) {
      const bytes = await readFile(join(dir, `trail-${id}.png`))
      expect(manifest.files[`trail-${id}.png`]).toBe(sha256(bytes))
      const { width, height } = decodePng(bytes)
      expect({ width, height }).toEqual({ width: asset.trail[id].width, height: asset.trail[id].height })
    }
    expect((await readExportPreview(lib, assetId)).blockers).toMatchObject([expect.stringContaining('이미 게임에 보냈습니다')])

    await edit({ count: 8 })
    // Unconfirmed work is not sent.
    expect((await readExportPreview(lib, assetId)).blockers).toHaveLength(1)
    await act({ kind: 'confirm' })
    expect((await readExportPreview(lib, assetId)).blockers).toEqual([])
    await send()
    expect((await json('asset.json')).trail.count).toBe(8)
    expect((await openTrail(target)).version).toBe(2)
  })

  it('기본 동작만 보내면 뱀이 없는 캐릭터와 같은 v2 묶음이다', async () => {
    const plain = await snake()
    await plain.send()
    const { make, send, json, dir, target } = await snake()
    await make()
    await send()
    await changeTrail(target, { kind: 'basicOnly', on: true })
    await send()
    expect((await readdir(dir)).sort()).toEqual((await readdir(plain.dir)).sort())
    const [mine, theirs] = [await json('export.json'), await plain.json('export.json')]
    expect([mine.version, theirs.version]).toEqual([2, 2])
    expect(Object.keys(mine).sort()).toEqual(Object.keys(theirs).sort())
    expect(mine.files).toEqual(theirs.files)
    await changeTrail(target, { kind: 'basicOnly', on: false })
    await send()
    expect((await json('export.json')).version).toBe(4)
  })

  it('게임 팔레트에 없는 부위 색을 부위 이름으로 알린다', async () => {
    const { make, act, edit, lib, assetId } = await snake()
    await make()
    const image = blankImage(24, 20)
    for (let x = 0; x < 24; x++) for (let y = 4; y < 16; y++) setPixel(image, x, y, '#ff00ff')
    await act({ kind: 'picture', part: 'body', png: encodePng(image) })
    await edit({})
    await act({ kind: 'confirm' })
    const path = join(libraryPaths.profiles(lib.root), 'garden.json')
    await writeJsonAtomic(path, { ...JSON.parse(await readFile(path, 'utf8')), palette: SNAKE_COLORS })
    const { paletteIssues } = await readExportPreview(await openLibrary(lib.root), assetId, 'garden')
    expect(paletteIssues).toMatchObject([{ path: 'trail-body.png', label: '뱀 몸통', color: '#ff00ff' }])
  })

  it('손질을 새로 확정하면 옛 판에서 잘랐다고 알리고, 정리해도 부위 그림은 남는다', async () => {
    const { make, asset, lib, assetId, target } = await snake()
    const { doc } = await make()
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const draft = await touch.readDraft()
    await touch.replaceDraft(pixelDocument(64, 64, [...SNAKE_COLORS], await asset.blobs.put(encodePng(snakePicture('#8bd450')), 'png')), 'human',
      draft.origin ?? { inputs: [], startedFrom: null }, draft)
    await touch.commitVersion('human')
    expect((await openTrail(target)).behind.map(({ part, reason }) => [part, reason])).toEqual([['tail', 'version'], ['body', 'version'], ['head', 'version']])
    const later = new Date(Date.now() + 40 * 86_400_000)
    const { preview: cleanup } = await previewCleanup(lib.root, { olderThanDays: 0, now: later })
    await applyCleanup({ previewId: cleanup.previewId, library: cleanup.library })
    const names = JSON.stringify(cleanup)
    for (const { image } of Object.values(doc.parts)) expect(names).not.toContain(image.hash)
    const fresh = await openAsset(await openLibrary(lib.root), assetId)
    for (const { image } of Object.values(doc.parts)) expect((await fresh.blobs.get(image)).length).toBeGreaterThan(0)
  })
})

const TRAIL: SnakeTrail = {
  kind: 'snake', count: 9, head: { width: 32, height: 32, back: [2, 16] }, body: { width: 20, height: 16, front: [18, 8], back: [2, 8] },
  tail: { width: 20, height: 16, front: [18, 8] }
}

describe('W219 배치 (geometry.md)', () => {
  it('직선에서는 a, L, T 간격으로 놓인다', () => {
    const { head, bodies, tail } = layTrail(TRAIL, 9, (back) => ({ x: -back, y: 0 }))
    expect([head.x, head.angle]).toEqual([expect.closeTo(0), 0])
    bodies.forEach((pose, i) => {
      expect(pose.x).toBeCloseTo(-14 - i * 16)
      expect([pose.angle, pose.stretch]).toEqual([0, 1])
    })
    expect(tail.x).toBeCloseTo(-14 - 9 * 16)
  })

  it('모퉁이에서 이웃한 연결점이 정확히 만나고 길이만 줄어든다', () => {
    // Went right to the corner, then 20 px down.
    const path = (back: number) => back <= 20 ? { x: 0, y: 20 - back } : { x: 20 - back, y: 0 }
    const trail = { ...TRAIL, head: { ...TRAIL.head, back: [2, 18] as [number, number] } }
    const { head, bodies, tail } = layTrail(trail, 5, path)
    const end = ({ x, y, angle, stretch }: (typeof bodies)[number]) => [x - Math.cos(angle) * 16 * stretch, y - Math.sin(angle) * 16 * stretch]
    bodies.forEach((pose, i) => {
      const next = bodies[i + 1] ?? tail
      expect(end(pose)[0]).toBeCloseTo(next.x)
      expect(end(pose)[1]).toBeCloseTo(next.y)
    })
    expect(bodies.every(({ stretch }) => stretch <= 1 + 1e-9)).toBe(true)
    // The head looks down, so its joint 2 px below the middle line is 2 px to the left.
    expect(head.angle).toBeCloseTo(Math.PI / 2)
    expect([bodies[0].x, bodies[0].y]).toEqual([expect.closeTo(-2), expect.closeTo(6)])
    expect(bodies[0].depth).toBeCloseTo((bodies[0].y + bodies[1].y) / 2)
    expect(head.depth).toBe(Infinity)
  })

  it('규칙 G: L보다 멀어진 연결점은 L까지 당겨 마디가 늘어나지 않는다', () => {
    // The joint far off the head's middle line leaves the way, so the first piece would be drawn longer.
    const trail = { ...TRAIL, head: { ...TRAIL.head, back: [2, 28] as [number, number] } }
    const { bodies } = layTrail(trail, 5, (back) => ({ x: -back, y: 0 }))
    expect(bodies[0]).toMatchObject({ x: expect.closeTo(-14), y: expect.closeTo(12), stretch: expect.closeTo(1) })
    expect(Math.hypot(bodies[0].x - bodies[1].x, bodies[0].y - bodies[1].y)).toBeCloseTo(16)
    expect(bodies.every(({ stretch }) => stretch <= 1 + 1e-9)).toBe(true)
  })

  it('가장자리 연결점(머리 가운데 바로 왼쪽, 꼬리 1px)에서도 방향이 있다', () => {
    const edge = { ...TRAIL, head: { ...TRAIL.head, back: [15, 16] as [number, number] }, tail: { ...TRAIL.tail, front: [1, 8] as [number, number] } }
    const { head, tail } = layTrail(edge, 3, (back) => ({ x: 0, y: -back }))
    expect([head.angle, tail.angle]).toEqual([expect.closeTo(Math.PI / 2), expect.closeTo(Math.PI / 2)])
  })

  it('꼬리를 끈 자리에서 몸통 수를 3~15로 읽는다', () => {
    const way = previewWay(TRAIL)
    expect(way.length).toBeGreaterThan(14 + 15 * 16 + 18)
    for (const count of [3, 9, 15]) expect(countAt(TRAIL, way.at, 100, way.at(100 - 14 - count * 16))).toBe(count)
  })
})

describe('W219 끌기 계산', () => {
  it('연결점은 1px씩 움직이고 게임이 쓰는 범위에 멈춘다', () => {
    const image = { hash: '', ext: 'png' }
    expect(movedJoint('body', { ...TRAIL.body, image }, 'front', 1, -2)).toEqual({ front: [19, 6], back: [2, 6] })
    expect(movedJoint('body', { ...TRAIL.body, image }, 'front', -99, 0)).toEqual({ front: [4, 8], back: [2, 8] })
    expect(movedJoint('head', { ...TRAIL.head, image }, 'back', 99, 99)).toEqual({ back: [15, 31] })
    expect(movedJoint('tail', { ...TRAIL.tail, image }, 'front', -99, 0)).toEqual({ front: [1, 8] })
  })

  it('상자는 그림 안에서 움직이고, 처음 상자는 그림을 세 부위로 나눈다', () => {
    const size = { width: 64, height: 64 }
    expect(draggedBox(BOXES.head, null, 99, -99, size)).toEqual({ ...BOXES.head, x: 40, y: 0 })
    expect(draggedBox(BOXES.head, [-1, 1], 99, 99, size)).toEqual({ x: 60, y: 18, width: 4, height: 46 })
    expect(turnedBox({ x: 1, y: 2, width: 3, height: 4 }, { width: 10, height: 20 }, 1)).toEqual({ x: 14, y: 1, width: 4, height: 3 })
    const paint = { x: 22, y: 2, width: 20, height: 60 }
    const boxes = firstBoxes({ id: '', stageId: '', version: 1, frameId: '', label: '', turns: 3, picture: '', ...size, paint }, turnsToRight('s'), 'snake')
    expect(boxes).toEqual({ tail: { x: 2, y: 22, width: 20, height: 20 }, body: { x: 22, y: 22, width: 20, height: 20 }, head: { x: 42, y: 22, width: 20, height: 20 } })
  })
})
