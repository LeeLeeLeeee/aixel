import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Vector3 } from 'three'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodePng, type Rgba } from '../../src/core/png'
import { flipNotes, prepareSketchDraw } from '../../src/core/stages/motionSketch'
import { poseCuts } from '../../src/core/stages/poseMotion'
import { bodyPlanFor } from '../../src/shared/bodyPlan'
import { sidesWords, turnedBy, type FlipTurn } from '../../src/shared/bodySides'
import type { BodyTurn } from '../../src/shared/bodyTurn'
import { defaultView, type MannequinFit, type MannequinPose } from '../../src/shared/mannequin'
import { cameraFor, posedModel } from '../../src/shared/mannequinModel'
import { sketchMotion } from '../../src/shared/motionSketch'
import { projectMotion } from '../../src/shared/motionPoseChecks'

const fitOf = (template: string, templateVersion: number, base = 'e'): MannequinFit =>
  ({ template, templateVersion, body: {}, joints: {}, extras: [], rest: {}, view: defaultView('side', base), scale: 60, ground: { x: 48, y: 84 } })
const person = bodyPlanFor({ template: 'humanoid', templateVersion: 2 })
const seen = (base: string) => cameraFor(defaultView('side', base))
let temp: string
beforeAll(async () => { temp = await mkdtemp(join(tmpdir(), 'aixel-w232-sides-')) })
afterAll(() => rm(temp, { recursive: true, force: true }))

/** The way a world direction goes on the screen, as a word, worked out from the model alone. */
function word(base: string, to: Vector3): string {
  const { r, u } = seen(base)
  const [x, y] = [to.dot(r), to.dot(u)]
  return Math.abs(x) > Math.abs(y) ? (x > 0 ? '오른쪽' : '왼쪽') : y > 0 ? '위' : '아래'
}

describe('W232 도는 몸의 머리와 등', () => {
  it.each<[FlipTurn, string, number, string]>([
    ['forward', 'e', 90, '머리는 화면 오른쪽, 배와 무릎은 아래, 등은 위'],
    ['forward', 'e', 180, '머리는 화면 아래, 배와 무릎은 왼쪽, 등은 오른쪽'],
    ['forward', 'e', 270, '머리는 화면 왼쪽, 배와 무릎은 위, 등은 아래'],
    ['back', 'e', 90, '머리는 화면 왼쪽, 배와 무릎은 위, 등은 아래'],
    ['back', 'e', 180, '머리는 화면 아래, 배와 무릎은 왼쪽, 등은 오른쪽'],
    ['back', 'e', 270, '머리는 화면 오른쪽, 배와 무릎은 아래, 등은 위'],
    ['forward', 'w', 90, '머리는 화면 왼쪽, 배와 무릎은 아래, 등은 위'],
    ['forward', 'w', 180, '머리는 화면 아래, 배와 무릎은 오른쪽, 등은 왼쪽'],
    ['forward', 'w', 270, '머리는 화면 오른쪽, 배와 무릎은 위, 등은 아래'],
    ['back', 'w', 90, '머리는 화면 오른쪽, 배와 무릎은 위, 등은 아래'],
    ['back', 'w', 270, '머리는 화면 왼쪽, 배와 무릎은 아래, 등은 위']
  ])('%s 돌기를 %s 방향에서 보면 %d°에서 「%s」', (turn, base, turned, words) => {
    expect(sidesWords(person, turn, turned, seen(base))).toBe(words)
    // The model itself, turned that far, agrees.
    const fit = fitOf('humanoid', 2, base)
    const pose: MannequinPose = { 'root.pitch': turn === 'forward' ? (turned > 180 ? turned - 360 : turned) : (turned > 180 ? 360 - turned : -turned) }
    const model = posedModel(fit, pose)
    expect(turnedBy(model, pose, turn)).toBeCloseTo(turned, 3)
    const trunk = model.world.get('torso')!
    const way = (x: number, y: number, z: number) => word(base, new Vector3(x, y, z).transformDirection(trunk))
    expect(words).toBe(`머리는 화면 ${way(0, 1, 0)}, 배와 무릎은 ${way(0, 0, 1)}, 등은 ${way(0, 0, -1)}`)
  })

  it('왼쪽을 보는 방향을 뒤집어 그려도 같은 말이 나온다', () => {
    for (const turned of [45, 90, 200, 270]) expect(sidesWords(person, 'forward', turned, seen('e'), true)).toBe(sidesWords(person, 'forward', turned, seen('w')))
  })

  it('네발짐승은 머리가 앞, 등이 위에서 시작한다', () => {
    const plan = bodyPlanFor({ template: 'quadruped', templateVersion: 1 })
    expect(sidesWords(plan, 'forward', 90, seen('e'))).toBe('머리는 화면 아래, 배와 발은 왼쪽, 등은 오른쪽')
  })

  it('벤드와 굽히기가 머리를 돌린 만큼도 센다', () => {
    const fit = fitOf('humanoid', 2)
    const at = (pose: MannequinPose): number => turnedBy(posedModel(fit, pose), pose, 'forward')
    expect(at({ 'root.pitch': 90, 'torso.curl': 120 })).toBeGreaterThan(130)
    expect(at({ 'root.pitch': 90, 'root.yaw': 40 })).toBeCloseTo(90, 3)
  })
})

describe('W232 도는 동작의 시안 요청', () => {
  const ask = (turn: BodyTurn) => ({ name: '공중제비', request: '한 바퀴 돈다', ms: 800, turn })
  const run = async (turn: BodyTurn, fit = fitOf('humanoid', 2)) => {
    const dir = await mkdtemp(join(temp, 'ask-'))
    const { prompt, images } = await prepareSketchDraw(fit, ask(turn), resolve(__dirname, '../..'), dir)
    return { prompt, curled: images[2] ? decodePng(await readFile(images[2])) : null }
  }
  /** Where the ink of one cell of the curled picture lies. */
  const cell = ({ width, height, data }: Rgba, n: number) => {
    const ink: { x: number; y: number }[] = []
    for (let y = 0; y < height; y++) for (let x = n * 384; x < (n + 1) * 384; x++) {
      const i = (y * width + x) * 4
      if (data[i] + data[i + 1] + data[i + 2] < 760) ink.push({ x: x - n * 384, y })
    }
    const mean = (k: 'x' | 'y') => ink.reduce((sum, p) => sum + p[k], 0) / ink.length
    return { left: Math.min(...ink.map(({ x }) => x)), right: Math.max(...ink.map(({ x }) => x)), middle: { x: mean('x'), y: mean('y') } }
  }

  it('앞돌기와 뒤돌기는 각도마다 등과 배의 방향을 적고, 말린 참조를 그 각도로 돌려 준다', async () => {
    const [forward, back] = [await run('forward'), await run('back')]
    expect(forward.prompt).toContain('270°: 머리는 화면 왼쪽, 배와 무릎은 위, 등은 아래')
    expect(back.prompt).toContain('270°: 머리는 화면 오른쪽, 배와 무릎은 아래, 등은 위')
    for (const { prompt, curled } of [forward, back]) {
      expect(prompt).toContain('"turned"')
      expect(curled!.width).toBe(1152)
      for (const n of [0, 1, 2]) {
        const { left, right } = cell(curled!, n)
        expect(left).toBeGreaterThan(5)
        expect(right).toBeLessThan(379)
      }
    }
    // Backward by 90° is forward by 270°: the same picture in the other cell.
    expect(cell(back.curled!, 0).middle.x).toBeCloseTo(cell(forward.curled!, 2).middle.x, 0)
    expect(cell(back.curled!, 0).middle.y).toBeCloseTo(cell(forward.curled!, 2).middle.y, 0)
  })

  it('돌지 않거나 선 채로 도는 요청에는 넣지 않는다', async () => {
    for (const turn of ['none', 'left', 'right'] as const) {
      const { prompt, curled } = await run(turn)
      expect(prompt).not.toMatch(/turned|270°/)
      expect(curled!.width).toBe(768)
    }
  })
})

describe('W232 도는 컷을 읽고 그릴 때', () => {
  const fit = fitOf('humanoid', 2)
  const doc = (poses: MannequinPose[], turn: BodyTurn = 'forward') => {
    const cuts = poses.map((_, i) => ({ id: `c${i + 1}`, label: '', ms: 100, air: true as const }))
    return { ...sketchMotion({ name: '돌기', turn, cuts }, fit), keys: Object.fromEntries(poses.map((pose, i) => [`c${i + 1}`, { pose: { 'root.y': 0.4, ...pose }, ease: 'linear' as const }])) }
  }

  it('미리보기는 모형이 돈 각도를 말하고, 정한 각도와 다르면 고칠 값을 준다', () => {
    const cuts = [0, 90, 270, 360].map((turned, i) => ({ id: `c${i + 1}`, label: '', ms: 100, turned }))
    const [first, second, ...rest] = flipNotes(fit, doc([{}, { 'root.pitch': 90 }, { 'root.pitch': -40 }, { 'torso.bend': 50 }]), cuts)
    expect(first).toBe('c2 90° 돎 · 머리는 화면 오른쪽, 배와 무릎은 아래, 등은 위')
    expect(second).toContain('정한 270°와 다릅니다. root.pitch를 50만큼 빼세요')
    // A landing crouch is a lean, not a wrong turn.
    expect(rest).toEqual([])
    expect(flipNotes(fit, doc([{}, { 'root.pitch': 90 }], 'none'), cuts)).toEqual([])
    expect(flipNotes(fit, doc([{}, { 'root.pitch': -50 }], 'back'), cuts)[0]).toContain('root.pitch를 40만큼 빼세요')
  })

  it('그리기 요청도 크게 돈 컷은 숙임 대신 머리와 등의 방향을 말한다', () => {
    const words = (turn: BodyTurn, base: string): string[] => {
      const facing = fitOf('humanoid', 2, base)
      const motion = doc([{ 'root.pitch': 20 }, { 'root.pitch': -90 }], turn)
      return poseCuts({ fit: facing, amount: 1 } as Parameters<typeof poseCuts>[0], motion, projectMotion(facing, motion) as unknown as Parameters<typeof poseCuts>[2]).map(({ poseText }) => poseText)
    }
    expect(words('forward', 'e')[0]).toContain('몸을 앞으로 숙임')
    expect(words('forward', 'e')[1]).toContain('머리는 화면 왼쪽, 배와 무릎은 위, 등은 아래')
    expect(words('forward', 'w')[1]).toContain('머리는 화면 오른쪽, 배와 무릎은 위, 등은 아래')
    expect(words('none', 'e')[1]).toContain('몸을 뒤로 젖힘')
  })
})
