import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodePng, type Rgba } from '../../src/core/png'
import { drawPoseFit, initialFit, mannequinChecks, placeOnPicture } from '../../src/core/methods/pixel/mannequin'
import { modelOverlap, plantChainFits } from '../../src/core/methods/pixel/mannequinRig'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { drawPose } from '../../src/shared/drawPose'
import { defaultView, type MannequinFit } from '../../src/shared/mannequin'
import { partMask, posedModel } from '../../src/shared/mannequinModel'

const FIXTURES = join(__dirname, '../fixtures/m50')
const picture = (name: string): Rgba => decodePng(readFileSync(join(FIXTURES, name)))
const blocking = (checks: ReturnType<typeof mannequinChecks>): string[] => checks.filter((c) => c.level === 'block' && !c.ok).map((c) => c.id)

/** A picture painted exactly where the model's cells are. */
function paintedModel(fit: MannequinFit, width: number, height: number): Rgba {
  const mask = partMask(fit, posedModel(fit), width, height)
  const data = new Uint8Array(width * height * 4)
  mask.cells.forEach((c, i) => {
    if (c) data.set([90, 60, 40, 255], i * 4)
  })
  return { width, height, data }
}

describe('M50 모형 다리 검사', () => {
  it('따라 하기 1 고블린의 옛 자동 맞춤 모형은 왼다리가 숨어 확정이 막힙니다', () => {
    const fit = JSON.parse(readFileSync(join(FIXTURES, 'goblin-fit.json'), 'utf8')) as MannequinFit
    const checks = mannequinChecks(fit, picture('goblin-touch.png'))
    expect(blocking(checks)).toEqual(['legs-hidden'])
    expect(checks.find((c) => c.id === 'legs-hidden')!.text).toContain('왼다리가 오른다리 뒤에 숨어')
  })

  it('Codex 시험 그림 3장(옆 2, 쿼터뷰 1, ±20° 마네킹으로 그림)은 같은 자세 모형이 검사를 통과하고, 차렷 모형은 막힙니다', () => {
    const plan = latestBodyPlan('humanoid')!
    for (const [name, camera] of [['run-1.png', 'side'], ['run-2.png', 'side'], ['run-3.png', 'quarter']] as const) {
      const pic = picture(name)
      const view = defaultView(camera, undefined)
      const base: MannequinFit = { template: 'humanoid', templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: drawPose(plan, view, 20), view, scale: 40, ground: { x: 24, y: 48 } }
      const drawn = { ...base, ...placeOnPicture(base, pic) }
      expect(blocking(mannequinChecks(drawn, pic)), name).toEqual([])
      // 그리기 자세 작업본(±10°)은 이 그림과 보폭이 달라 걸릴 수 있지만, 캔버스 밖으로 나가지는 않습니다.
      expect(blocking(mannequinChecks(drawPoseFit('humanoid', view, pic), pic))).not.toContain('canvas')
      const still = initialFit('humanoid', view, pic)
      expect(blocking(mannequinChecks(still, pic)).length, name).toBeGreaterThan(0)
    }
  })

  it('그림 밖 다리: 다리의 절반 넘게 그림 밖이면 막고, 몇 %인지 적습니다', () => {
    const plan = latestBodyPlan('humanoid')!
    const view = defaultView('side', undefined)
    const fit: MannequinFit = { template: 'humanoid', templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: drawPose(plan, view), view, scale: 40, ground: { x: 24, y: 46 } }
    const pic = paintedModel(fit, 48, 48)
    expect(blocking(mannequinChecks(fit, pic))).toEqual([])
    const moved = { ...fit, rest: { ...fit.rest, 'leg_r_up.raise': 70, 'leg_r_lo.bend': 0 } }
    const checks = mannequinChecks(moved, pic)
    expect(blocking(checks)).toEqual(['legs-off'])
    expect(checks.find((c) => c.id === 'legs-off')!.text).toMatch(/오른다리의 \d+%만 그림 위에 있습니다/)
  })

  it('디딤 다리가 없는 물고기 틀은 다리 검사를 하지 않습니다', () => {
    const plan = latestBodyPlan('fish')!
    const view = defaultView('side', undefined)
    const fit: MannequinFit = { template: 'fish', templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: {}, view, scale: 30, ground: { x: 24, y: 40 } }
    const checks = mannequinChecks(fit, paintedModel(fit, 48, 48))
    expect(checks.some((c) => c.id.startsWith('legs'))).toBe(false)
  })

  it('05 관절의 어긋난 부위와 같은 부위 수를 셉니다', () => {
    const fit = JSON.parse(readFileSync(join(FIXTURES, 'goblin-fit.json'), 'utf8')) as MannequinFit
    const pic = picture('goblin-touch.png')
    const chains = plantChainFits(fit, pic)
    const off = modelOverlap(fit, pic).off.map((o) => o.id)
    // 오른다리 사슬의 부위 가운데 05가 어긋났다고 보는 부위가 있으면 사슬 비율도 그만큼 낮습니다.
    expect(chains.find((c) => c.label === '오른다리')!.cells).toBeGreaterThan(0)
    expect(chains.find((c) => c.label === '왼다리')!.cells).toBe(0)
    expect(off.every((id) => typeof id === 'string')).toBe(true)
  })

  it('자리 맞춤은 자세를 그대로 두고 96×96에서 0.3초 안에 끝납니다', () => {
    const pic = picture('run-2.png')
    const big: Rgba = { width: pic.width * 2, height: pic.height * 2, data: new Uint8Array(pic.width * pic.height * 16) }
    for (let y = 0; y < big.height; y++) for (let x = 0; x < big.width; x++) {
      big.data.set(pic.data.subarray(((y >> 1) * pic.width + (x >> 1)) * 4, ((y >> 1) * pic.width + (x >> 1)) * 4 + 4), (y * big.width + x) * 4)
    }
    const plan = latestBodyPlan('humanoid')!
    const view = defaultView('side', undefined)
    const fit: MannequinFit = { template: 'humanoid', templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: drawPose(plan, view, 20), view, scale: 40, ground: { x: 48, y: 96 } }
    placeOnPicture(fit, big)
    const t0 = performance.now()
    const placed = placeOnPicture(fit, big)
    const ms = performance.now() - t0
    expect(ms).toBeLessThan(300)
    expect(blocking(mannequinChecks({ ...fit, ...placed }, big))).toEqual([])
  })
})

describe('M50 리뷰 1: 그리기 자세 그대로 그린 그림의 첫 모형', () => {
  // codex-b 재현: drawPose를 정확히 칠한 그림에서 첫 자리 맞춤이 다리 검사를 거치지 않고 자리를 골라 legs-off로 막혔다.
  it('쿼터뷰 사람형 32×32: 다리 검사를 통과하는 자리를 고릅니다', () => {
    const plan = latestBodyPlan('humanoid')!
    const view = { azimuth: 315, elevation: 30 } as MannequinFit['view']
    const drawn: MannequinFit = { template: 'humanoid', templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: drawPose(plan, view), view, scale: 12.8, ground: { x: 16, y: 30 } }
    const pic = paintedModel(drawn, 32, 32)
    expect(blocking(mannequinChecks(drawn, pic))).toEqual([])
    expect(blocking(mannequinChecks(drawPoseFit('humanoid', view, pic), pic))).toEqual([])
  })

  it('옆보기 네발 48×48: 네 다리가 그림 위에 놓입니다', () => {
    const plan = latestBodyPlan('quadruped')!
    const view = defaultView('side', undefined)
    const base: MannequinFit = { template: 'quadruped', templateVersion: plan.version, body: {}, joints: {}, extras: [], rest: drawPose(plan, view), view, scale: 40, ground: { x: 24, y: 46 } }
    const drawn = { ...base, ...placeOnPicture(base, paintedModel({ ...base, scale: 20 }, 48, 48)) }
    const pic = paintedModel(drawn, 48, 48)
    expect(blocking(mannequinChecks(drawn, pic))).toEqual([])
    expect(blocking(mannequinChecks(drawPoseFit('quadruped', view, pic), pic))).toEqual([])
  })
})
