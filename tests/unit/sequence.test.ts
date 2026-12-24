import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { movedSince } from '../../src/core/stages/sequence'
import { cutJump, jumpPx, movedJump, type PlacedCut, type SequenceMotion } from '../../src/shared/sequence'
import { boundaryCut, firstLine, lineCuts, loopRange, moveBlock, pickedPair } from '../../src/renderer/workspace/sequence/line'

vi.mock('electron', () => ({ app: { getPath: () => '' }, ipcMain: { handle: () => undefined } }))
const { gameScreenOf, sequenceGame } = await import('../../src/main/sequence')

/** A figure 14 wide: head, chest and one standing foot, each cell its own colour so only the true place matches. */
function figure(by: { foot?: number; body?: [number, number]; head?: [number, number] } = {}, width = 64, seed = 0): PlacedCut {
  const picture = blankImage(width, 64)
  const middle = (width - 64) / 2
  const paint = (left: number, top: number, w: number, h: number, salt: number): void => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const n = (x * 73 + y * 151 + salt * 37) * 2654435761 >>> 8
      setPixel(picture, left + x, top + y, `#${(n & 0xffffff).toString(16).padStart(6, '0')}`)
    }
  }
  const [head, body, foot] = [by.head ?? [0, 0], by.body ?? [0, 0], by.foot ?? 0]
  paint(middle + 26 + head[0], 14 + head[1], 12, 12, 1 + seed)
  paint(middle + 25 + body[0], 30 + body[1], 14, 14, 2 + seed)
  paint(middle + 27 + foot, 50, 10, 12, 3)
  return { picture, floor: 61, places: {
    feet: { foot_l: middle + 31.5 + foot },
    head: { left: middle + 26 + head[0], top: 14 + head[1], right: middle + 37 + head[0], bottom: 25 + head[1] },
    body: { left: middle + 25 + body[0], top: 30 + body[1], right: middle + 38 + body[0], bottom: 43 + body[1] }
  } }
}
const px = (a: PlacedCut, b: PlacedCut) => {
  const { foot, body, head } = cutJump(a, b)
  return [foot, body, head].map((part) => part && { x: part.x, y: part.y })
}

describe('컷 사이 거리', () => {
  it('발, 몸통, 머리가 그림에서 움직인 만큼 잰다', () => {
    expect(px(figure(), figure({ foot: 3, body: [-2, 1], head: [4, -5] }))).toEqual([{ x: 3, y: 0 }, { x: -2, y: 1 }, { x: 4, y: -5 }])
    expect(jumpPx({ x: 3, y: 4 })).toBe(5)
  })

  it('캔버스 폭이 달라도 가운데를 맞추어 잰다', () => {
    expect(px(figure(), figure({ foot: 3, head: [2, 0] }, 96))).toEqual([{ x: 3, y: 0 }, { x: 0, y: 0 }, { x: 2, y: 0 }])
  })

  it('모형보다 그림을 믿는다: 모형 자리가 어긋나도 그림의 거리를 낸다', () => {
    const next = figure({ head: [4, 0] })
    next.places!.head = { ...next.places!.head!, left: 26, right: 37 }
    expect(cutJump(figure(), next).head).toMatchObject({ x: 4, y: 0 })
  })

  it('다시 찾을 수 없는 곳과 모형이 없는 컷은 숫자를 내지 않는다', () => {
    expect(px(figure(), figure({}, 64, 50))).toEqual([{ x: 0, y: 0 }, null, null])
    expect(px(figure(), { ...figure(), places: null })).toEqual([null, null, null])
  })

  it('끌어 옮긴 만큼 세 거리가 함께 바뀐다', () => {
    const { foot, body, head } = movedJump(cutJump(figure(), figure({ foot: 3 })), { x: -3, y: 1 })
    expect([foot, body, head]).toMatchObject([{ x: 0, y: 1 }, { x: -3, y: 1 }, { x: -3, y: 1 }])
  })
})

it('컷을 통째로 옮긴 거리는 처음 그림과 견주어 찾고, 고쳐 그린 컷은 0으로 본다', () => {
  const [first, moved, redrawn] = [blankImage(8, 8), blankImage(8, 8), blankImage(8, 8)]
  for (const [x, y, color] of [[2, 3, '#aa0000'], [3, 3, '#00aa00'], [2, 4, '#0000aa']] as const) {
    setPixel(first, x, y, color)
    setPixel(moved, x + 2, y - 1, color)
    setPixel(redrawn, x + 2, y - 1, '#ffffff')
  }
  expect([movedSince(first, moved), movedSince(first, redrawn), movedSince(first, first)]).toEqual([{ x: 2, y: -1 }, { x: 0, y: 0 }, { x: 0, y: 0 }])
})

const motion = (stageId: string, name: string, count: number): SequenceMotion => ({ stageId, name, floor: 61, width: 64, height: 64, finish: null, hash: stageId,
  cuts: Array.from({ length: count }, (_, i) => ({ id: `${stageId}-${i}`, durationMs: 100, preview: '', places: null })) })

describe('동작 줄', () => {
  const motions = [motion('idle', '대기', 4), motion('hit', '공격', 5)]
  const line = firstLine(motions, 'hit', '대기')
  const cuts = lineCuts(line, motions)

  it('대기, 지금 동작, 대기로 시작한다', () => {
    expect(line.map(({ stageId }) => stageId)).toEqual(['idle', 'hit', 'idle'])
    expect(firstLine(motions, 'idle', '대기').map(({ stageId }) => stageId)).toEqual(['idle', 'idle'])
    expect(firstLine(motions, 'hit', undefined).map(({ stageId }) => stageId)).toEqual(['hit', 'hit'])
  })

  it('고른 경계의 앞뒤만 되풀이하고 동작 밖으로 나가지 않는다', () => {
    expect(boundaryCut(cuts, 2)).toBe(9)
    expect(loopRange(cuts, { at: 2, before: 2, after: 1, all: false })).toEqual({ from: 7, to: 10 })
    expect(loopRange(cuts, { at: 2, before: 9, after: 9, all: false })).toEqual({ from: 4, to: 13 })
    expect(loopRange(cuts, { at: 2, before: 2, after: 1, all: true })).toEqual({ from: 0, to: 13 })
  })

  it('동작의 마지막 컷은 다음 동작과, 나머지는 앞 컷과 견준다', () => {
    expect([8, 9, 6, 0].map((at) => pickedPair(cuts, at))).toEqual([[8, 9], [8, 9], [5, 6], null])
  })

  it('끌어 놓은 자리로 순서를 바꾼다', () => {
    const keys = (from: number, to: number) => moveBlock(line, from, to).map(({ key }) => key)
    expect([keys(0, 3), keys(2, 0), keys(1, 2)]).toEqual([[1, 2, 0], [2, 0, 1], [0, 1, 2]])
  })
})

async function game(map: object, settings?: object) {
  const root = await mkdtemp(join(tmpdir(), 'aixel-sequence-'))
  const folder = join(root, 'game', 'assets/characters/ruin')
  await mkdir(join(folder, 'pictures'), { recursive: true })
  await mkdir(join(root, 'game', '.workbench'))
  await writeFile(join(root, 'game', 'project.godot'), '[display]\nwindow/size/viewport_width=960\nwindow/size/viewport_height=540\nwindow/stretch/mode="viewport"\n')
  if (settings) await writeFile(join(root, 'game', '.workbench/settings.json'), JSON.stringify(settings))
  const png = encodePng(blankImage(4, 4))
  for (const name of ['map-ground.png', 'map-preview.png', 'pictures/sky.png', 'pictures/hill.png']) await writeFile(join(folder, name), png)
  await writeFile(join(folder, 'asset.json'), JSON.stringify({ displayName: '노을 폐허' }))
  await writeFile(join(folder, 'map.json'), JSON.stringify(map))
  const config = join(root, 'config.json')
  await writeFile(config, JSON.stringify({ games: [{ id: 'g1', path: join(root, 'game'), name: '등불' }] }))
  return { root, folder, config }
}
const ROOM = { kind: 'map', view: 'side', size: [6, 4], tileSize: 16, pass: ['......', '..==..', '......', '######'],
  preview: { origin: [0, 8] }, actors: [{ tag: 'enemy', at: [8, 48] }, { tag: 'player', at: [40, 40] }],
  pictures: [{ id: 'hill', file: 'pictures/hill.png', at: [2, 3], layer: 'back', order: 1 },
    { id: 'sky', file: 'pictures/sky.png', at: [0, 0], layer: 'back', order: 0, parallax: 0.5 },
    { id: 'leaf', file: 'pictures/leaf.png', at: [0, 0], layer: 'front', order: 0 }] }

describe('게임 방 읽기', () => {
  it('뒤 그림과 바닥을 순서대로 깔고, 발판과 설 자리를 읽는다. 게임 폴더는 바꾸지 않는다', async () => {
    const { root, config } = await game(ROOM)
    const files = async () => (await readdir(join(root, 'game'), { recursive: true })).sort()
    const before = await files()
    const read = await sequenceGame(config, 'g1')
    expect(read).toMatchObject({ name: '등불', screen: { width: 960, height: 540 }, rooms: [{ id: 'ruin', name: '노을 폐허', width: 96, height: 64, start: { x: 40, y: 48 } }] })
    expect(read!.rooms[0].pictures.map(({ x, y }) => [x, y])).toEqual([[0, 0], [2, 3], [0, 0]])
    expect(read!.rooms[0].floors).toEqual([{ left: 32, right: 64, y: 16 }, { left: 0, right: 96, y: 48 }])
    expect(await files()).toEqual(before)
  })

  it('되풀이하는 그림이 있으면 방 전체를 찍어 둔 그림을 쓴다', async () => {
    const { config } = await game({ ...ROOM, pictures: [{ ...ROOM.pictures[0], repeat: 'x' }] })
    expect((await sequenceGame(config, 'g1'))!.rooms[0].pictures).toMatchObject([{ x: 0, y: -8 }])
  })

  it('방 폴더 밖의 그림을 가리키는 방은 뺀다', async () => {
    const { config } = await game({ ...ROOM, pictures: [{ ...ROOM.pictures[0], file: '../../../project.godot' }] })
    expect((await sequenceGame(config, 'g1'))!.rooms).toEqual([])
  })

  it('다른 폴더에 둔 방을 읽고, 게임이나 설정이 없으면 방 없이 쓴다', async () => {
    const moved = await game(ROOM, { characterDir: 'elsewhere' })
    expect((await sequenceGame(moved.config, 'g1'))!.rooms).toEqual([])
    expect(await sequenceGame(moved.config, 'none')).toBeNull()
    expect(await sequenceGame(moved.config, undefined)).toBeNull()
    expect(await sequenceGame(join(moved.root, 'absent.json'), 'g1')).toBeNull()
    expect(JSON.parse(await readFile(moved.config, 'utf8')).games).toHaveLength(1)
  })

  it('게임 화면 크기를 Workbench와 같게 읽는다', () => {
    const size = '[display]\nwindow/size/viewport_width=960\nwindow/size/viewport_height=540\n'
    expect(gameScreenOf(size)).toBeNull()
    expect(gameScreenOf(size + '\n[workbench_pixel_screen]\nenabled=true\n')).toEqual({ width: 480, height: 270 })
    expect(gameScreenOf(size + '\n[workbench_pixel_screen]\nenabled=true\nown_size=true\n')).toEqual({ width: 960, height: 540 })
  })
})
