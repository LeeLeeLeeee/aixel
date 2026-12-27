import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { BODY_EXAMPLES, builtInBodyPlanSource, readBodyPlan } from '../../src/shared/bodyPlan'
import { editStructure, partShape, toParts, type BodyPlanStructureEdit } from '../../src/shared/bodyPlanEdit'
import { exprValue, templateGeometry } from '../../src/shared/mannequinModel'
import type { Vec3Expr } from '../../src/shared/mannequin'

// M31: 몸 틀 편집기에서 이미 있는 부위의 모양을 바꾼다. 길이, 굵기, 붙는 자리, 자식은 그대로이고, 상자가 되면 폭(깊이)을 고칠 수 있다.
type Raw = Record<string, unknown>

const example = (id: string): Raw => structuredClone(BODY_EXAMPLES.find((e) => e.id === id)!.plan)
const edit = (doc: Raw, e: BodyPlanStructureEdit): Raw => editStructure(doc, e).document
const written = (doc: Raw, id: string): Raw => (doc.parts as Raw[]).find((p) => p.id === id)!
const values = (doc: Raw): Record<string, number> => Object.fromEntries((doc.body as Raw[]).map((b) => [String(b.id), Number(b.value)]))
const at = (doc: Raw, v: Vec3Expr): number[] => [v.x, v.y, v.z].map((e) => exprValue(e, values(doc)))
/** The part's main shape at the plan's default body values. */
const main = (doc: Raw, id: string): Raw => (written(doc, id).shapes as Raw[]).find((s) => s.mark !== true)!
/** Every part's joint and tip but the one given, at the default body values (what reshaping must not move). */
const frame = (doc: Raw): number[] => (doc.parts as Raw[]).flatMap((p) => [...at(doc, p.joint as Vec3Expr), ...at(doc, p.tip as Vec3Expr)])

describe('M31 부위 모양 바꾸기', () => {
  it('상자 → 캡슐 → 상자: 관절과 끝, 자식은 그대로, 상자의 폭은 굵기에서 다시 시작한다', () => {
    const whale = toParts(example('whale'))
    const box = main(whale, 'body_1')
    expect(box.kind).toBe('box')
    const wide = edit(whale, { type: 'place', part: 'body_1', depth: 2 })
    const capsule = edit(wide, { type: 'shape', part: 'body_1', shape: 'capsule' })
    expect(editStructure(wide, { type: 'shape', part: 'body_1', shape: 'capsule' }).reason).toBe('모양 바꾸기: 몸 앞 상자 → 캡슐')
    expect(main(capsule, 'body_1').kind).toBe('capsule')
    // 폭 ×2 moved the side fins out with the body; the shape change moves nothing.
    expect(frame(capsule)).toEqual(frame(wide))
    // A capsule has no 폭: the depth edit is refused in words.
    expect(() => editStructure(capsule, { type: 'place', part: 'body_1', depth: 1.5 })).toThrow('상자나 납작 모양이 없어 깊이를 바꿀 수 없습니다')
    const back = edit(capsule, { type: 'shape', part: 'body_1', shape: 'box' })
    const [w0, h0, l0] = at(whale, box.size as Vec3Expr)
    const [w1, h1, l1] = at(back, main(back, 'body_1').size as Vec3Expr)
    // The length runs as before; across it the box is square at the 굵기 (the 폭 ×2 was dropped with the capsule).
    expect(l1).toBeCloseTo(l0, 9)
    expect(h1).toBeCloseTo(h0, 9)
    expect(w1).toBeCloseTo(h0, 9)
    expect(w1).toBeLessThan(w0 * 2)
    expect(frame(back)).toEqual(frame(wide))
    // 폭 works on the box again.
    const wider = edit(back, { type: 'place', part: 'body_1', depth: 1.5 })
    expect(at(wider, main(wider, 'body_1').size as Vec3Expr)[0]).toBeCloseTo(w1 * 1.5, 9)
  })

  it('캡슐 → 상자, 공, 원통, 납작 모양: 모두 틀로 읽히고, 같은 모양은 글로 거절한다', () => {
    const dragon = toParts(example('dragon'))
    expect(main(dragon, 'tail_1').kind).toBe('capsule')
    const r = exprValue(main(dragon, 'tail_1').r as never, values(dragon))
    for (const shape of ['box', 'sphere', 'cylinder', 'flat'] as const) {
      const doc = edit(dragon, { type: 'shape', part: 'tail_1', shape })
      expect(main(doc, 'tail_1').kind).toBe(shape)
      expect(frame(doc)).toEqual(frame(dragon))
      readBodyPlan(doc, '시험')
    }
    const box = edit(dragon, { type: 'shape', part: 'tail_1', shape: 'box' })
    const size = at(box, main(box, 'tail_1').size as Vec3Expr)
    // The 굵기 (capsule 2r) sits across the tail; its length runs back along the tail.
    expect(size[0]).toBeCloseTo(2 * r, 9)
    expect(Math.max(...size)).toBeGreaterThan(2 * r)
    expect(() => editStructure(dragon, { type: 'shape', part: 'tail_1', shape: 'capsule' })).toThrow('모양을 바꿀 수 없습니다: 꼬리 1은 이미 캡슐입니다')
  })

  it('좌우 짝은 함께 바뀌고, 오른쪽 이름으로 골라도 적힌 왼쪽을 바꾼다', () => {
    const dragon = toParts(example('dragon'))
    const doc = edit(dragon, { type: 'shape', part: 'fl_r_up', shape: 'box' })
    expect(main(doc, 'fl_l_up').kind).toBe('box')
    expect(editStructure(dragon, { type: 'shape', part: 'fl_r_up', shape: 'box' }).reason).toMatch(/^모양 바꾸기: .+ \(좌우\) 캡슐 → 상자$/)
    const plan = readBodyPlan({ ...doc, id: 'shape-pair', version: 1 }, '시험')
    const parts = templateGeometry(plan, {})
    for (const id of ['fl_l_up', 'fl_r_up']) expect(parts.find((p) => p.id === id)!.prims[0].kind).toBe('box')
    expect(partShape(doc, 'fl_r_up')).toBe('box')
  })

  it('앱이 계산하는 틀(네발 v1)은 부위 틀로 바꾼 뒤 모양을 바꾸고, 다른 부위는 그대로다', () => {
    const doc = structuredClone(builtInBodyPlanSource('quadruped', 1)!)
    expect(doc.geometry).not.toBe('parts')
    expect(partShape(doc, 'chest')).toBe('box')
    const changed = edit(doc, { type: 'shape', part: 'chest', shape: 'cylinder' })
    expect(changed.geometry).toBe('parts')
    expect(partShape(changed, 'chest')).toBe('cylinder')
    const expanded = toParts(doc)
    for (const p of expanded.parts as Raw[]) if (p.id !== 'chest') expect(written(changed, String(p.id))).toEqual(p)
  })

  describe('라이브러리에서', () => {
    let lib: Library
    beforeAll(async () => {
      registerBuiltinMethods()
      const root = await mkdtemp(join(tmpdir(), 'aixel-m31-shape-'))
      await createLibrary(root)
      lib = await openLibrary(root)
    })
    afterAll(async () => {
      if (lib) await rm(lib.root, { recursive: true, force: true })
    })

    it('모양 바꾸기는 편집 기록 한 걸음이고, 저장 뒤 다시 열어도 남고, 되돌리면 앞 모양으로 간다', async () => {
      const id = await startBodyPlan(lib, { example: 'whale' }, '상자 고래')
      const start = await openBodyPlan(lib, id)
      const changed = await actBodyPlan(lib, id, { type: 'edit', hash: start.hash, edit: { type: 'shape', part: 'body_1', shape: 'capsule' } })
      expect(changed.undoReason).toBe('모양 바꾸기: 몸 앞 상자 → 캡슐')
      const reopened = await openBodyPlan(await openLibrary(lib.root), id)
      expect(reopened.hash).toBe(changed.hash)
      expect(partShape(reopened.document, 'body_1')).toBe('capsule')
      const back = await actBodyPlan(lib, id, { type: 'undo', hash: reopened.hash })
      expect(partShape(back.document, 'body_1')).toBe('box')
      expect(back.hash).toBe(start.hash)
      const again = await actBodyPlan(lib, id, { type: 'redo', hash: back.hash })
      expect(partShape(again.document, 'body_1')).toBe('capsule')
    })
  })

  it('M32: 옆으로 뻗은 상자와 납작 모양의 폭은 길이가 아니라 앞뒤 가로 두께를 바꾼다', () => {
    const dragon = toParts(example('dragon'))
    const out = edit(dragon, { type: 'place', part: 'tail_1', way: 'out' })
    const tip = at(out, written(out, 'tail_1').tip as Vec3Expr)
    expect(Math.abs(tip[0])).toBeGreaterThan(Math.abs(tip[2]))
    const box = edit(out, { type: 'shape', part: 'tail_1', shape: 'box' })
    const [x0, y0, z0] = at(box, main(box, 'tail_1').size as Vec3Expr)
    const wide = edit(box, { type: 'place', part: 'tail_1', depth: 2 })
    const [x1, y1, z1] = at(wide, main(wide, 'tail_1').size as Vec3Expr)
    expect(x1).toBeCloseTo(x0, 9)
    expect(y1).toBeCloseTo(y0, 9)
    expect(z1).toBeCloseTo(z0 * 2, 9)
    expect(frame(wide)).toEqual(frame(box))
    const flat = edit(out, { type: 'shape', part: 'tail_1', shape: 'flat' })
    const span = (doc: Raw, axis: number): number => {
      const values = (main(doc, 'tail_1').points as Vec3Expr[]).map((p) => at(doc, p)[axis])
      return Math.max(...values) - Math.min(...values)
    }
    const flatWide = edit(flat, { type: 'place', part: 'tail_1', depth: 2 })
    expect(span(flatWide, 0)).toBeCloseTo(span(flat, 0), 9)
    expect(span(flatWide, 2)).toBeCloseTo(span(flat, 2) * 2, 9)
  })
})

it('부위를 빼면 그 부위에만 쓰던 값이 사라지고 공으로 바꾼 등 짐의 크기에는 새 이름이 붙는다', () => {
  const noTail = edit(example('fish'), { type: 'removePart', part: 'tail_fin', children: false })
  expect(values(noTail)).not.toHaveProperty('tail')
  const named = edit(noTail, { type: 'partDetails', part: 'dorsal', label: '실타래' })
  const ball = edit(named, { type: 'shape', part: 'dorsal', shape: 'sphere' })
  const fin = (doc: Raw) => readBodyPlan(doc, '사본').body.find(({ id }) => id === 'fin')
  expect(fin(ball)?.label).toBe('지느러미 크기')
  const one = edit(ball, { type: 'removePart', part: 'fin_l', children: false })
  expect(fin(one)).toEqual({ ...fin(ball), label: '실타래 크기' })
  expect(fin(edit(one, { type: 'partDetails', part: 'dorsal', label: '등 짐' }))?.label).toBe('등 짐 크기')
})
