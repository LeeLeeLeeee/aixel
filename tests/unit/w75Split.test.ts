/// <reference path="../../src/renderer/env.d.ts" />
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RigQualityCard } from '../../src/renderer/stage/Cards'
import type { StageView } from '../../src/shared/stages'
import { brokenPartsCheck, readRigChecks, rigCheck } from '../../src/core/stages/rigStages'
import { partsReasonChecks, partsReasonText } from '../../src/core/stages/state'
import { poseReasonText } from '../../src/renderer/stage/tasks/PoseTask'
import type { RigPartLayer } from '../../src/core/methods/pixel/document'
import type { Rgba } from '../../src/core/png'

// W75 split: the 태엽 쥐's near lower foreleg showed no cell (its cells went to the foot) and nothing stopped
// 확정; the seal's far front flipper held its whole head, which only 「모형보다 넓은 부위」 sees.

const square = (w: number, h: number, filled: boolean): Rgba => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(filled ? 255 : 0) })
const part = (id: string, name: string, parent: string | null) => ({ id, name, parent, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 }, role: 'body' as const })
const bone = (id: string, parent: string | null, side: 'near' | 'far' | 'centre') => ({ id, parent, pivot: { x: 0, y: 0 }, radius: 1, partId: id, side })
const images = new Map([['full', square(4, 4, true)], ['small', square(1, 1, true)], ['empty', square(1, 1, false)]])

function layer(places: [string, number, number, number][], drawnWithout = ''): RigPartLayer {
  return {
    id: 'rig', name: '부위', visible: true, kind: 'rig-part',
    parts: [part('torso', '몸통', null), part('head', '머리', 'torso'), part('fl_r_up', '오른 앞다리 위', 'torso'),
      part('fl_r_lo', '오른 앞다리 아래', 'fl_r_up'), part('fl_l_up', '왼 앞다리 위', 'torso'), part('fl_l_lo', '왼 앞다리 아래', 'fl_l_up')],
    shapes: places.map(([partId]) => ({ id: `s-${partId}`, partId, name: partId, image: { hash: partId === 'torso' ? 'full' : partId === drawnWithout ? 'empty' : 'small', ext: 'png' } })),
    frames: { f1: places.map(([partId, x, y, z]) => ({ partId, shapeId: `s-${partId}`, x, y, z, swap: {} })) },
    skeleton: {
      body: 'quadruped', groundY: 15, height: 15, ik: {}, tips: {}, rest: null, slots: [],
      bones: [bone('torso', null, 'centre'), bone('head', 'torso', 'centre'), bone('fl_r_up', 'torso', 'near'),
        bone('fl_r_lo', 'fl_r_up', 'near'), bone('fl_l_up', 'torso', 'far'), bone('fl_l_lo', 'fl_l_up', 'far')]
    }
  } as unknown as RigPartLayer
}

describe('W75 split: a near limb part that shows no cell stops 확정', () => {
  it('blocks the near lower foreleg hidden whole under the torso, with a reason to pass', () => {
    const rig = layer([['fl_l_up', 1, 1, 0], ['fl_l_lo', 2, 2, 0], ['fl_r_lo', 1, 2, 0], ['torso', 0, 0, 6], ['head', 6, 0, 2], ['fl_r_up', 7, 0, 2]])
    const check = brokenPartsCheck(rig, 'f1', images, 16, 16)!
    expect(check).toMatchObject({ ok: false, level: 'block' })
    expect(check.text).toMatch(/^가까운 쪽 오른 앞다리 아래 보이는 픽셀 0개/)
    expect(check.text).not.toMatch(/왼 앞다리/)
  })

  it('lets the far legs hide behind the body (a side view hides them)', () => {
    const rig = layer([['fl_l_up', 1, 1, 0], ['fl_l_lo', 2, 2, 0], ['torso', 0, 0, 6], ['head', 6, 0, 2], ['fl_r_up', 7, 0, 2], ['fl_r_lo', 8, 0, 2]])
    expect(brokenPartsCheck(rig, 'f1', images, 16, 16)).toMatchObject({ ok: true })
  })

  it('lets a shield cover the near hand whole (equipment in front is the picture, not a lost limb)', () => {
    const rig = layer([['fl_l_up', 1, 1, 0], ['fl_l_lo', 2, 2, 0], ['torso', 0, 0, 0], ['head', 6, 0, 2], ['fl_r_up', 7, 0, 2], ['fl_r_lo', 8, 0, 2]])
    rig.parts.push({ ...part('shield', '방패', 'fl_r_lo'), role: 'equip' } as unknown as RigPartLayer['parts'][number])
    rig.shapes.push({ id: 's-shield', partId: 'shield', name: 'shield', image: { hash: 'full', ext: 'png' } } as RigPartLayer['shapes'][number])
    rig.frames.f1.push({ partId: 'shield', shapeId: 's-shield', x: 6, y: 0, z: 9, swap: {} } as RigPartLayer['frames'][string][number])
    expect(brokenPartsCheck(rig, 'f1', images, 16, 16)).toMatchObject({ ok: true })
  })

  it('leaves a near part with no cell at all to the 빈 부위 notice (a body drawn without it, like a folded wing)', () => {
    const rig = layer([['fl_l_up', 1, 1, 0], ['fl_l_lo', 2, 2, 0], ['torso', 0, 0, 6], ['head', 6, 0, 2], ['fl_r_up', 7, 0, 2], ['fl_r_lo', 8, 0, 2]], 'fl_r_lo')
    expect(brokenPartsCheck(rig, 'f1', images, 16, 16)).toMatchObject({ ok: true })
  })
})

describe('W75 split: 「모형보다 넓은 부위」 stops 확정 like 부스러기', () => {
  it('reads a failed partReach from Python as a block with its Korean label', () => {
    const [check] = readRigChecks([{ id: 'partReach', ok: false, detail: 'fl_l_lo 가려진 칸 1604칸이 모형 윤곽 밖' }])
    expect(check).toMatchObject({ id: 'partReach', label: '모형보다 넓은 부위', level: 'block', ok: false })
    expect(check.text).toMatch(/^왼 앞다리 아래 가려진 칸 1604칸/)
  })
})

describe('W75 split: the 확정 reason line says what stops it', () => {
  it('names an empty part, a part past its model, or both', () => {
    expect(partsReasonText(['brokenParts'])).toBe('몸통이나 팔다리 칸이 비었습니다. 편집기에서 칸을 그 부위로 옮기거나, 그대로 확정하려면 까닭을 적어 주세요.')
    expect(partsReasonText(['partReach'])).toBe('모형보다 넓게 퍼진 부위가 있습니다. 「AI로 모형 맞추기」나 「모형 맞추기」로 모형을 다시 맞춘 뒤 관절과 부위를 다시 준비하거나, 그대로 확정하려면 까닭을 적어 주세요.')
    expect(partsReasonText(['brokenParts', 'partReach'])).toMatch(/^몸통이나 팔다리 칸이 비었고 모형보다 넓게 퍼진 부위가 있습니다/)
  })

  it('lets the parts of a direction pass 「모형보다 넓은 부위」 with a reason too (W75 리뷰)', () => {
    expect(partsReasonChecks('06-parts')).toEqual(['brokenParts', 'partReach'])
    expect(partsReasonChecks('08-parts-ne')).toEqual(['partReach'])
    expect(partsReasonChecks('05-joints')).toEqual([])
    expect(partsReasonText(['partReach'], '08-parts-ne')).toBe('모형보다 넓게 퍼진 부위가 있습니다. 방향 그림과 모형이 맞는지 확인하고, 그대로 확정하려면 까닭을 적어 주세요.')
  })

  it('자세 확인 names its own model buttons in the same line', () => {
    expect(poseReasonText({ text: partsReasonText(['partReach']) })).toContain('「AI로 모형 맞추기」나 「모형 다시 맞추기」로 모형을 다시 맞춘 뒤')
  })
})

describe('W75 split: the 부위 품질 card shows 「모형보다 넓은 부위」 and takes the person to the reason box', () => {
  it('lists the failed check as 확정 막음 with 「확정 까닭 적기」', () => {
    const stage = {
      def: { id: '06-parts', label: '부위', candidates: false }, draft: { documentHash: 'h' }, confirmReason: { text: '까닭' },
      checks: { subject: { kind: 'draft' }, documentHash: 'h', checkedAt: '', checks: [
        rigCheck('partReach', false, '앞 지느러미 아래 가려진 칸 1604칸이 모형 윤곽 밖(윤곽 39칸): …', 'block')] }
    } as unknown as StageView
    const text = renderToStaticMarkup(h(RigQualityCard, { stage, model: true, onModel: () => {} })).replaceAll('<!-- -->', '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    expect(text).toContain('모형보다 넓은 부위 확정 막음')
    expect(text).toContain('확정 까닭 적기')
  })
})
