import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assetPaths, openAsset } from '../../src/core/asset'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, openLibrary } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, paste, setPixel } from '../../src/core/png'
import { readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { changeTrail, openTrail, trailSendIssues } from '../../src/core/trail'
import { FINISH_OFF, type FinishSettings } from '../../src/shared/finish'
import { TRAIL_PARTS, turnsToRight, type SnakeDoc, type TrailAction, type TrailBox, type TrailPartId, type TrailTurns, type TrailView } from '../../src/shared/trail'
import { snakeCharacter, snakePicture, SNAKE_COLORS } from '../fixtures/snake'
import { confirmSnakeParts, type SnakePartsOptions } from '../fixtures/snakeParts'
import { tempLibrary } from './helpers'

const BOXES: Record<TrailPartId, TrailBox> = {
  tail: { x: 2, y: 22, width: 22, height: 20 }, body: { x: 20, y: 22, width: 24, height: 20 }, head: { x: 40, y: 18, width: 24, height: 28 }
}
const PICKS: Record<TrailPartId, string> = { head: 'head.base', body: 'body_1.base', tail: 'tail_fin.base' }
type Change = TrailAction extends infer A ? A extends { hash: string } ? Omit<A, 'hash'> : never : never

type SnakeView = TrailView & { doc: SnakeDoc }

async function snake(parts?: SnakePartsOptions) {
  const lib = await tempLibrary()
  const asset = await snakeCharacter(lib)
  if (parts) await confirmSnakeParts(asset, parts)
  const { assetId } = asset.meta
  const target = { root: lib.root, assetId }
  const open = () => openTrail(target)
  const act = async (change: Change): Promise<SnakeView> =>
    await changeTrail(target, { ...change, hash: (await open()).hash } as TrailAction) as SnakeView
  const cut = (boxes: Partial<Record<TrailPartId, TrailBox>> = BOXES) => act({ kind: 'cut', source: { stageId: '04-touch', frameId: 'f1', turns: 3 }, boxes })
  const reuse = (picks: Partial<Record<TrailPartId, string>> = PICKS, stageId = '06-parts', turns: TrailTurns = 3) => act({ kind: 'reuse', source: { stageId, turns }, parts: picks })
  const join2 = (points: Extract<TrailAction, { kind: 'edit' }>['doc']['points'] = {}) => act({ kind: 'edit', doc: { count: 9, joined: { head: true, tail: true }, points } })
  const finish = async (settings: FinishSettings) => {
    const path = assetPaths.meta(asset.dir)
    await writeJsonAtomic(path, { ...await readJson(path) as object, finish: settings })
  }
  const touchAgain = async (skin: string) => {
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const draft = await touch.readDraft()
    await touch.replaceDraft(pixelDocument(64, 64, [...SNAKE_COLORS], await asset.blobs.put(encodePng(snakePicture(skin)), 'png')), 'human', draft.origin ?? { inputs: [], startedFrom: null }, draft)
    await touch.commitVersion('human')
  }
  const sendIssues = async () => trailSendIssues(await openAsset(await openLibrary(lib.root), assetId))
  return { lib, asset, assetId, target, open, act, cut, reuse, join2, finish, touchAgain, sendIssues }
}

const joints = ({ doc: { parts } }: TrailView) => ({ head: parts.head!.back, front: parts.body!.front, back: parts.body!.back, tail: parts.tail!.front })
const STRAIGHT = { head: [2, 5], front: [16, 4], back: [2, 4], tail: [14, 2] }
const ids = ({ issues }: Pick<TrailView, 'issues'>) => issues.map(({ id, block }) => `${id}${block ? '!' : ''}`)

describe('W221 06/08 부위 재사용', () => {
  it('확정한 부위의 그림과 점을 가져와 바로 붙이고, 게임에 보낸다', async () => {
    const { reuse, act, open, asset, lib, assetId } = await snake({})
    const [rig] = (await open()).rigs
    expect(rig).toMatchObject({ stageId: '06-parts', version: 1, turns: 3, width: 64, height: 64 })
    expect(rig.parts.map(({ shapeId, partId, box }) => [shapeId, partId, box])).toEqual([
      ['tail_fin.base', 'tail_fin', { x: 29, y: 2, width: 6, height: 16 }], ['body_2.base', 'body_2', { x: 28, y: 14, width: 8, height: 18 }],
      ['body_1.base', 'body_1', { x: 27, y: 28, width: 10, height: 18 }], ['head.base', 'head', { x: 26, y: 42, width: 12, height: 16 }]
    ])
    const view = await reuse()
    expect(joints(view)).toEqual(STRAIGHT)
    expect(view.doc.joined).toEqual({ head: true, tail: true })
    expect([view.issues, view.behind]).toEqual([[], []])
    expect(view.doc.parts.head).toMatchObject({ width: 16, height: 12, from: { stageId: '06-parts', version: 1, shapeId: 'head.base', turns: 3 } })
    expect(view.doc.parts.head!.box).toBeUndefined()
    const picture = decodePng(await asset.blobs.get(view.doc.parts.body!.image))
    expect([picture.width, picture.height]).toEqual([18, 10])
    expect((await act({ kind: 'confirm' })).version).toBe(1)
    const fresh = await openLibrary(lib.root)
    const { baseVersion, expectedVersions } = await readExportPreview(fresh, assetId)
    await sendToGame(fresh, assetId, baseVersion!, { expectedVersions })
    const { trail } = JSON.parse(await readFile(join(libraryPaths.export(lib.root, assetId), 'asset.json'), 'utf8'))
    expect(trail.body).toEqual({ width: 18, height: 10, front: [16, 4], back: [2, 4] })
  })

  it('머리가 몸통의 부모여도, 08의 어느 방향이어도 같은 점이 나온다', async () => {
    const first = await snake({ headFirst: true })
    expect(joints(await first.reuse())).toEqual(STRAIGHT)
    for (const facing of ['e', 'n', 'w'] as const) {
      const { reuse, open } = await snake({ facing })
      const [rig] = (await open()).rigs
      expect([rig.stageId, rig.turns]).toEqual([`08-parts-${facing}`, turnsToRight(facing)])
      expect(joints(await reuse(PICKS, rig.stageId, rig.turns))).toEqual(STRAIGHT)
    }
  })

  it('쓸 수 없는 점은 옮기고 그 연결만 떼어 알린다', async () => {
    const butt = await snake({ overlap: 0 })
    const touching = await butt.reuse()
    expect(joints(touching)).toEqual({ head: [0, 5], front: [13, 4], back: [0, 4], tail: [13, 2] })
    expect(touching.doc.joined).toEqual({ head: false, tail: false })
    expect(ids(touching)).toEqual(['apart-head!', 'apart-tail!', 'joint-head', 'joint-tail'])
    expect(ids(await butt.join2()).filter((id) => id.startsWith('joint'))).toEqual([])

    const bent = await (await snake({ aside: 1 })).reuse()
    const { front, back } = joints(bent)
    expect(front![1]).toBe(back![1])
    // Only the side that had to move is left apart.
    expect(Object.values(bent.doc.joined).sort()).toEqual([false, true])
  })

  it('하나씩 골라도 마지막에는 한 번에 고른 것과 같고, 손으로 옮긴 점은 지킨다', async () => {
    const { reuse, act } = await snake({})
    await reuse({ body: PICKS.body })
    await reuse({ head: PICKS.head })
    const all = await reuse({ tail: PICKS.tail })
    expect(joints(all)).toEqual(STRAIGHT)
    expect(all.doc.joined.tail).toBe(true)
    await act({ kind: 'edit', doc: { count: 9, joined: all.doc.joined, points: { body: { front: [15, 6], back: [2, 6] } } } })
    const again = await reuse({ head: PICKS.head })
    expect(joints(again)).toEqual({ ...STRAIGHT, front: [15, 6], back: [2, 6] })
  })

  it('06을 새로 확정하면 바뀐 부위만 다시 만들고, 옮긴 점은 남긴다', async () => {
    const { reuse, act, open, asset, sendIssues, join2 } = await snake({})
    await reuse()
    await join2({ head: { back: [3, 7] } })
    await act({ kind: 'confirm' })
    await confirmSnakeParts(asset)
    // The same pictures and joints: nothing to do.
    expect((await open()).behind).toEqual([])
    await confirmSnakeParts(asset, { head: '#ff8800' })
    expect((await open()).behind).toEqual([{ part: 'head', reason: 'version' }])
    expect((await sendIssues()).filter(({ block }) => block).map(({ id }) => id)).toEqual(['behind-head'])
    await expect(act({ kind: 'confirm' })).rejects.toThrow('원본이 바뀌었습니다')
    const view = await act({ kind: 'refresh' })
    expect([view.behind, view.doc.parts.head!.back, view.doc.joined]).toEqual([[], [3, 7], { head: true, tail: true }])
    expect(view.doc.parts.head!.from).toMatchObject({ version: 3 })
    await act({ kind: 'confirm' })
    expect(await sendIssues()).toEqual([])
  })

  it('06의 관절이 옮겨지면 손대지 않은 점은 따라가고, 고른 부위가 사라지면 다시 고르게 한다', async () => {
    const { reuse, act, open, asset } = await snake({ overlap: 2 })
    await reuse()
    await confirmSnakeParts(asset, { overlap: 3 })
    expect((await open()).behind.map(({ part }) => part)).toEqual(['tail', 'body', 'head'])
    const view = await act({ kind: 'refresh' })
    expect(joints(view)).toEqual({ head: [3, 5], front: [17, 4], back: [3, 4], tail: [14, 2] })
    expect(view.doc.joined).toEqual({ head: true, tail: true })

    const stage = new StageStore<PixelDocument>(asset, '06-parts')
    const draft = await stage.readDraft()
    const layers = draft.document.layers.map((layer) => layer.kind !== 'rig-part' ? layer : {
      ...layer, parts: layer.parts.filter(({ id }) => id !== 'head'), shapes: layer.shapes.filter(({ partId }) => partId !== 'head'),
      frames: { f1: layer.frames.f1.filter(({ partId }) => partId !== 'head') }
    })
    await stage.replaceDraft({ ...draft.document, layers }, 'human', draft.origin ?? { inputs: [], startedFrom: null }, draft)
    await stage.commitVersion('human')
    const gone = await open()
    expect(gone.behind).toEqual([{ part: 'head', reason: 'gone' }])
    expect(ids(gone)).toContain('behind-head!')
  })

  it('06에서 부위 그림의 위와 왼쪽이 넓어져도 손으로 옮긴 점은 같은 칸에 남는다', async () => {
    const { reuse, act, asset, open, join2 } = await snake({})
    await reuse()
    await join2({ head: { back: [4, 8] } })
    const stage = new StageStore<PixelDocument>(asset, '06-parts')
    const draft = await stage.readDraft()
    const old = draft.document.layers[0]
    if (old.kind !== 'rig-part') throw new Error('부위가 없습니다')
    const shape = old.shapes.find(({ id }) => id === 'head.base')!
    const image = decodePng(await asset.blobs.get(shape.image))
    const wide = blankImage(image.width + 1, image.height + 2)
    paste(wide, image, 1, 2)
    const grown = { ...shape, image: await asset.blobs.put(encodePng(wide), 'png'), pivot: { x: shape.pivot!.x + 1, y: shape.pivot!.y + 2 }, grown: { x: 1, y: 2 } }
    await stage.replaceDraft({ ...draft.document, layers: [{ ...old, shapes: old.shapes.map((s) => s === shape ? grown : s),
      frames: { f1: old.frames.f1.map((p) => p.partId === 'head' ? { ...p, x: p.x - 1, y: p.y - 2 } : p) } }] }, 'human', draft.origin ?? { inputs: [], startedFrom: null }, draft)
    await stage.commitVersion('human')
    expect((await open()).behind).toEqual([{ part: 'head', reason: 'version' }])
    const view = await act({ kind: 'refresh' })
    // Turned to face right, 2 more on top is 2 more at the left; 1 more on the left is below it.
    expect(view.doc.parts.head).toMatchObject({ width: 18, height: 13, back: [6, 8] })
    expect(view.doc.joined).toEqual({ head: true, tail: true })
  })

  it('없는 부위와 회전용 모양은 고를 수 없고, 마무리가 켜져 있으면 빠졌다고 알린다', async () => {
    const { reuse, finish } = await snake({})
    await expect(reuse({ head: 'arm.base' })).rejects.toThrow('부위')
    await expect(reuse(PICKS, '08-parts-e')).rejects.toThrow('확정')
    await finish({ ...FINISH_OFF, outline: { neighbors: 4, color: '#14121a' } })
    expect(ids(await reuse())).toEqual(['finish-tail'])
  })
})

describe('W221 오래된 부위', () => {
  it('손질을 새로 확정한 뒤 하나만 다시 잘라도 나머지는 계속 알리고 확정과 전송을 막는다', async () => {
    const { cut, join2, act, touchAgain, sendIssues, open } = await snake()
    await cut()
    await join2({ head: { back: [4, 12] } })
    await act({ kind: 'confirm' })
    await touchAgain('#8bd450')
    expect((await open()).behind.map(({ part, reason }) => [part, reason])).toEqual(TRAIL_PARTS.map((id) => [id, 'version']))
    expect((await sendIssues()).filter(({ block }) => block)).toHaveLength(3)
    const mixed = await cut({ head: { ...BOXES.head, x: 39 } })
    expect(mixed.behind.map(({ part }) => part)).toEqual(['tail', 'body'])
    await expect(act({ kind: 'confirm' })).rejects.toThrow('원본이 바뀌었습니다')
    const view = await act({ kind: 'refresh' })
    expect([view.behind, view.doc.joined, view.doc.parts.head!.back]).toEqual([[], { head: true, tail: true }, [5, 12]])
    await act({ kind: 'confirm' })
    expect(await sendIssues()).toEqual([])
  })

  it('마무리를 바꾸면 자른 부위를 다시 만들라고 하고, 되돌리면 안내가 사라진다', async () => {
    const { cut, join2, act, finish, open } = await snake()
    await cut()
    const before = await join2()
    await finish({ ...FINISH_OFF, outline: { neighbors: 4, color: '#f4e04d' } })
    expect(new Set((await open()).behind.map(({ reason }) => reason))).toEqual(new Set(['finish']))
    await finish(FINISH_OFF)
    expect((await open()).behind).toEqual([])
    await finish({ ...FINISH_OFF, outline: { neighbors: 4, color: '#f4e04d' } })
    const { behind } = await open()
    const view = await act({ kind: 'refresh' })
    expect(view.behind).toEqual([])
    expect(joints(view)).toEqual(joints(before))
    for (const { part } of behind) expect(view.doc.parts[part]!.image).not.toEqual(before.doc.parts[part]!.image)
  })

  it('W221 전에 저장한 부위도 그림으로 견주어 알아낸다', async () => {
    const { cut, join2, asset, open, touchAgain } = await snake()
    await cut()
    await join2()
    const path = join(asset.dir, 'stages', 'trail', 'work.json')
    const work = JSON.parse(await readFile(path, 'utf8'))
    for (const id of TRAIL_PARTS) delete work.document.parts[id].from
    await writeJsonAtomic(path, work)
    expect((await open()).behind).toEqual([])
    await touchAgain('#8bd450')
    await cut({ head: BOXES.head })
    expect((await open()).behind.map(({ part }) => part)).toEqual(['tail', 'body'])
  })

  it('원본 단계가 없으면 막지 않고 알리기만 한다', async () => {
    const { reuse, asset, open } = await snake({})
    await reuse()
    const path = join(asset.dir, 'stages', 'trail', 'work.json')
    const work = JSON.parse((await readFile(path, 'utf8')).replaceAll('06-parts', '08-parts-e'))
    await writeJsonAtomic(path, work)
    const view = await open()
    expect(view.behind.map(({ reason }) => reason)).toEqual(['gone', 'gone', 'gone'])
    expect(view.issues.some(({ block }) => block)).toBe(false)
  })

  it('반투명한 PNG는 넣지 않고, 이미 넣은 것은 확정을 막는다', async () => {
    const { cut, act, join2, asset, open } = await snake()
    await cut()
    const image = blankImage(24, 20)
    for (let x = 0; x < 24; x++) for (let y = 4; y < 16; y++) setPixel(image, x, y, SNAKE_COLORS[1])
    await act({ kind: 'picture', part: 'body', png: encodePng(image) })
    await join2()
    image.data[(5 * 24 + 5) * 4 + 3] = 128
    const png = encodePng(image)
    await expect(act({ kind: 'picture', part: 'body', png })).rejects.toThrow('반투명')
    const path = join(asset.dir, 'stages', 'trail', 'work.json')
    const work = JSON.parse(await readFile(path, 'utf8'))
    work.document.parts.body.image = await asset.blobs.put(png, 'png')
    await writeJsonAtomic(path, work)
    expect(ids(await open())).toEqual(['alpha-body!'])
    await expect(act({ kind: 'confirm' })).rejects.toThrow('반투명')
  })
})
