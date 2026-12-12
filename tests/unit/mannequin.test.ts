import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import { bodyPlanFor, bodyPlanIds } from '../../src/shared/bodyPlan'
import { clampPoseValue, defaultView, poseKeys, poseValueProblem, type MannequinFit, type MannequinTemplateId } from '../../src/shared/mannequin'
import { fitToBox, partMask, posedModel, projectJoints, screenBounds, templateGeometry } from '../../src/shared/mannequinModel'

const v1 = (template: string) => bodyPlanFor({ template, templateVersion: 1 })

function fit(template: MannequinTemplateId, over: Partial<MannequinFit> = {}): MannequinFit {
  return {
    template, templateVersion: 1, body: {}, joints: {}, extras: [], rest: {},
    view: defaultView('side', 'e'), scale: 40, ground: { x: 24, y: 46 }, ...over
  }
}

function worldOf(f: MannequinFit, part: string, local = new Vector3()): Vector3 {
  const model = posedModel(f)
  return local.applyMatrix4(model.world.get(part)!)
}

describe('mannequin templates', () => {
  it('names every part once, parents first, and every pose value has a range', () => {
    for (const template of bodyPlanIds().map(v1)) {
      const seen = new Set<string>()
      for (const part of template.parts) {
        expect(seen.has(part.id)).toBe(false)
        if (part.parent) expect(seen.has(part.parent)).toBe(true)
        seen.add(part.id)
      }
      for (const key of poseKeys(template)) expect(key.min).toBeLessThan(key.max)
      for (const [upper, lower] of Object.values(template.chains)) expect(template.parts.find((p) => p.id === lower)?.parent).toBe(upper)
    }
  })

  it('stands 1 high in the zero pose whatever the body values (다시 맞추기)', () => {
    for (const id of ['humanoid', 'quadruped'] as const) {
      for (const body of [{}, { head: 0.2 }, { head: 0.125, leg: 0.6 }] as Record<string, number>[]) {
        const model = posedModel(fit(id, { body }))
        let min = Infinity, max = -Infinity
        for (const part of model.parts) {
          for (const corner of [new Vector3()]) {
            const p = corner.applyMatrix4(model.world.get(part.id)!)
            min = Math.min(min, p.y)
            max = Math.max(max, p.y)
          }
        }
        expect(min).toBeGreaterThanOrEqual(-1e-9)
        expect(max).toBeLessThanOrEqual(1 + 1e-9)
        expect(templateGeometry(v1(id), body).length).toBe(v1(id).parts.length)
      }
    }
    // A bigger head leaves less of the height for the legs.
    const hip = (head: number) => worldOf(fit('humanoid', { body: { head } }), 'leg_l_up').y
    expect(hip(0.3)).toBeLessThan(hip(0.18))
  })

  it('turns each angle the way its name says (left side; the right side mirrors)', () => {
    const tip = (rest: Record<string, number>, part: string) => {
      const f = fit('humanoid', { rest })
      const model = posedModel(f)
      const geometry = model.parts.find((p) => p.id === part)!
      return geometry.tip.clone().applyMatrix4(model.world.get(part)!).sub(worldOf(f, part))
    }
    expect(tip({ 'arm_l_up.raise': 90 }, 'arm_l_up').z).toBeGreaterThan(0.1)
    expect(tip({ 'arm_r_up.raise': 90 }, 'arm_r_up').z).toBeGreaterThan(0.1)
    expect(tip({ 'arm_l_up.spread': 90 }, 'arm_l_up').x).toBeGreaterThan(0.1)
    expect(tip({ 'arm_r_up.spread': 90 }, 'arm_r_up').x).toBeLessThan(-0.1)
    expect(tip({ 'leg_l_up.raise': 60 }, 'leg_l_up').z).toBeGreaterThan(0.1)
    // Elbow folds the forearm forward, knee folds the shin back.
    expect(tip({ 'arm_l_lo.bend': 90 }, 'arm_l_lo').z).toBeGreaterThan(0.05)
    expect(tip({ 'leg_l_lo.bend': 90 }, 'leg_l_lo').z).toBeLessThan(-0.05)
    expect(tip({ 'torso.bend': 60 }, 'torso').z).toBeGreaterThan(0.05)
    expect(tip({ 'torso.side': 30 }, 'torso').x).toBeGreaterThan(0.02)
    // Quadruped: front knee (foot) folds back, hind foot folds forward.
    const q = (rest: Record<string, number>, part: string) => {
      const f = fit('quadruped', { rest })
      const model = posedModel(f)
      const geometry = model.parts.find((p) => p.id === part)!
      return geometry.tip.clone().applyMatrix4(model.world.get(part)!).sub(worldOf(f, part))
    }
    expect(q({ 'fl_l_lo.bend': 90 }, 'fl_l_lo').z).toBeGreaterThan(0.05)
    expect(q({ 'hl_l_shin.bend': 90 }, 'hl_l_shin').z).toBeLessThan(-0.05)
    expect(q({ 'tail_1.raise': 60 }, 'tail_1').y).toBeGreaterThan(0.01)
  })

  it('keeps the lowest point on the floor, lifted by root.y', () => {
    const low = (rest: Record<string, number>) => {
      const f = fit('humanoid', { rest, view: { azimuth: 270, elevation: 0 }, scale: 100, ground: { x: 0, y: 0 } })
      return -screenBounds(f, posedModel(f)).bottom / 100
    }
    expect(low({})).toBeCloseTo(0, 6)
    expect(low({ 'leg_l_up.raise': 60, 'leg_l_lo.bend': 90 })).toBeCloseTo(0, 6)
    expect(low({ 'root.y': 0.25 })).toBeCloseTo(0.25, 6)
  })

  it('refuses values out of range with the range in words, and clamps for handles', () => {
    const t = v1('humanoid')
    expect(poseValueProblem(t, 'leg_l_lo.bend', 30)).toBeNull()
    expect(poseValueProblem(t, 'leg_l_lo.bend', 170)).toBe('왼 정강이 굽히기는 0–150°입니다')
    expect(poseValueProblem(t, 'leg_l_lo.spread', 10)).toContain('값이 없습니다')
    expect(poseValueProblem(t, 'hand_l.x', 0.2)).toBe('왼손 바깥으로 옮기기는 ±0.03 키입니다')
    expect(clampPoseValue(t, 'leg_l_lo.bend', 170)).toBe(150)
  })
})

describe('mannequin projection', () => {
  it('keeps the mask stable and projects the standing joints to their expected cells', () => {
    const f = fit('quadruped', { rest: { 'fl_l_up.raise': 20, 'tail_1.raise': 30 }, view: { azimuth: 315, elevation: 30 } })
    const a = partMask(f, posedModel(f), 48, 48)
    const b = partMask(f, posedModel(structuredClone(f)), 48, 48)
    expect(Buffer.from(a.cells).equals(Buffer.from(b.cells))).toBe(true)
    expect(a.cells.some((c) => c > 0)).toBe(true)

    const front = fit('humanoid', { view: { azimuth: 0, elevation: 0 }, scale: 32 })
    const joints = projectJoints(front, posedModel(front)).filter(({ kind }) => kind === 'joint')
    // In the v1 geometry (raw height 1.06), the pelvis is at (0, 0.48) and the shoulders at (±0.16, 0.804).
    // Scale by 32 / 1.06 and project from (24, 46), with y increasing downward, then round down to cells.
    expect(joints).toEqual(expect.arrayContaining([
      expect.objectContaining({ part: 'pelvis', x: 24, y: 31 }),
      expect.objectContaining({ part: 'arm_l_up', x: 28, y: 21 }),
      expect.objectContaining({ part: 'arm_r_up', x: 19, y: 21 })
    ]))
  })

  it('fits the rest pose over a picture box: same height, bottom on its bottom edge', () => {
    const f = fit('humanoid')
    const fitted = { ...f, ...fitToBox(f, { left: 10, top: 4, right: 30, bottom: 43 }) }
    const b = screenBounds(fitted, posedModel(fitted))
    expect(b.bottom).toBeCloseTo(44, 1)
    expect(b.top).toBeCloseTo(4, 1)
    const mask = partMask(fitted, posedModel(fitted), 48, 48)
    const rows = [...mask.cells.keys()].filter((i) => mask.cells[i]).map((i) => Math.floor(i / 48))
    expect(Math.min(...rows)).toBe(4)
    expect(Math.max(...rows)).toBe(43)
  })

  it('shows the near arm over the body from the side and the face from the front', () => {
    const f = fit('humanoid', { scale: 40, ground: { x: 24, y: 46 }, view: { azimuth: 270, elevation: 0 } })
    const mask = partMask(f, posedModel(f), 48, 48)
    const t = v1('humanoid')
    const ids = new Set([...mask.cells].filter(Boolean).map((c) => t.parts[c - 1].id))
    // Facing right (e), the camera is on the character's right: the right arm covers the left one.
    expect(ids.has('arm_r_up')).toBe(true)
    const front = { ...f, view: { azimuth: 0, elevation: 0 } }
    const m2 = partMask(front, posedModel(front), 48, 48)
    expect([...m2.marks].some(Boolean)).toBe(true)
  })
})

describe('±10° 가이드 (설계 4-6 확인용)', () => {
  /** The view an angle is seen best from: turns about x from the left side, about z from the front, about y from above. */
  const viewFor = (axis: 'x' | 'y' | 'z'): MannequinFit['view'] => axis === 'x' ? { azimuth: 90, elevation: 0 } : axis === 'z' ? { azimuth: 0, elevation: 0 } : { azimuth: 0, elevation: 90 }
  const W = 220, H = 220

  it('관절의 각도 값마다 +10°나 −10°가 그 축이 보이는 방향에서 마스크를 바꾼다', async () => {
    const sheet = process.env.AIXEL_GUIDE_SHEET
    const rows: string[] = []
    for (const id of ['humanoid', 'quadruped'] as const) {
      const template = v1(id)
      const axisOf = (key: string): 'x' | 'y' | 'z' => {
        const [part, name] = key.split('.')
        const angles = part === 'root' ? [{ name: 'yaw', axis: 'y' as const }, { name: 'pitch', axis: 'x' as const }, { name: 'roll', axis: 'z' as const }] : template.parts.find((p) => p.id === part)!.angles
        return angles.find((a) => a.name === name)!.axis
      }
      const keys = poseKeys(template)
      const bends = keys.filter((k) => k.key.endsWith('.bend'))
      const zeroMasks = new Map<string, ReturnType<typeof partMask>['cells']>()
      const fitFor = (axis: 'x' | 'y' | 'z') => fit(id, { view: viewFor(axis), scale: id === 'humanoid' ? 150 : 70, ground: axis === 'y' ? { x: W / 2, y: H / 2 } : { x: W / 2, y: H - 30 } })
      for (const info of keys.filter((k) => k.unit === '°')) {
        // The view down the turning axis first; a limb turning about its own length (비틀기) shows only from another side.
        const own = axisOf(info.key)
        const values = [-10, 10].filter((v) => v >= info.min && v <= info.max)
        expect(values.length, info.key).toBeGreaterThan(0)
        // Every 굽히기 at 30° first: a straight limb turned about its own length looks the same from every side.
        const bent = Object.fromEntries(bends.filter((k) => k.key !== info.key).map((k) => [k.key, clampPoseValue(template, k.key, 30)]))
        const at = (value: number) => ({ ...bent, [info.key]: (bent[info.key] ?? 0) + value })
        // Within this body, the axis fixes the full fit and projection.
        const zeroPose = Object.entries(at(0))
        const shows = (axis: 'x' | 'y' | 'z'): boolean => {
          const f = fitFor(axis)
          const mask = (value: number) => partMask(f, posedModel(f, at(value)), W, H).cells
          const key = JSON.stringify([axis, zeroPose])
          const zero = zeroMasks.get(key) ?? mask(0)
          zeroMasks.set(key, zero)
          return values.every((v) => mask(v).some((c, i) => c !== zero[i]))
        }
        const axis = [own, ...(['x', 'z', 'y'] as const).filter((a) => a !== own)].find(shows)
        expect(axis, info.key).toBeDefined()
        if (!sheet || !axis) continue
        const base = fitFor(axis)
        const { guideImage } = await import('../../src/core/methods/pixel/mannequin')
        const { encodePng } = await import('../../src/core/png')
        const { writeFile } = await import('node:fs/promises')
        const { join } = await import('node:path')
        const cells = [-10, 0, 10].map((v) => v < info.min || v > info.max ? null : guideImage(base, at(v), W, H, { joints: true }))
        const strip = { width: W * 3 + 8, height: H, data: new Uint8Array((W * 3 + 8) * H * 4) }
        cells.forEach((img, k) => {
          for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            const from = img ? img.data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4) : [60, 60, 60, 255]
            strip.data.set(from, (y * strip.width + x + k * (W + 4)) * 4)
          }
        })
        const file = `${info.key}.png`
        await writeFile(join(sheet, `${id}-${file}`), encodePng(strip))
        rows.push(`<tr><td>${template.label}</td><td>${info.partLabel} ${info.label}</td><td>${rangeLabel(info.min, info.max)}</td><td>${axis === 'x' ? '왼옆' : axis === 'z' ? '앞' : '위'}</td><td><img src="${id}-${file}"></td></tr>`)
      }
    }
    if (sheet) {
      const { writeFile } = await import('node:fs/promises')
      const { join } = await import('node:path')
      await writeFile(join(sheet, 'index.html'), `<!DOCTYPE html><meta charset="utf-8"><title>±10° 가이드</title><style>body{font:13px sans-serif;background:#222;color:#eee}img{image-rendering:pixelated;width:${W * 3 + 8}px}td{padding:4px 8px;vertical-align:middle}</style><p>모든 굽히기를 30°로 둔 자세에서, 칸마다 왼쪽 −10°, 가운데 0°, 오른쪽 +10°. 회색 칸은 범위 밖. 보는 쪽은 그 축 둘레가 보이는 쪽(x축 왼옆, z축 앞, y축 위)이고, 거기서 안 보이면 바뀐 게 보이는 다른 쪽입니다.</p><table><tr><th>틀</th><th>값</th><th>범위</th><th>보는 쪽</th><th>−10 · 0 · +10</th></tr>${rows.join('')}</table>`)
    }
  }, 60_000)
})

function rangeLabel(min: number, max: number): string {
  return min === -max ? `±${max}°` : `${min}–${max}°`
}
