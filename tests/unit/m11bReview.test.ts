import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { actBodyPlan, listBodyPlans, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { versionPath } from '../../src/core/bodyPlanStore'
import { createLibrary, openLibrary } from '../../src/core/library'
import { guidePng, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage } from '../../src/core/png'
import { BODY_EXAMPLES, bodyPlan, readBodyPlan } from '../../src/shared/bodyPlan'
import { hashJson } from '../../src/core/hash'

// M11b 리뷰(codex-b) 고침: 라이브러리마다 몸 틀(1), 읽지 못하는 확정판(2), 모양 계산과 사슬 검사(3),
// 확정판 이름(7), 여러 번 복사한 틀의 id(8).
describe('M11b 리뷰 고침', () => {
  const roots: string[] = []
  afterAll(async () => {
    for (const root of roots) await rm(root, { recursive: true, force: true })
  })
  const library = async (): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), 'aixel-m11b-review-'))
    roots.push(root)
    await createLibrary(root)
    return root
  }
  /** A library with a confirmed `dragon` v1 named `label` (neck 1 as long as `neck`). */
  const dragonLibrary = async (label: string, neck: number): Promise<string> => {
    const root = await library()
    const lib = await openLibrary(root)
    const id = await startBodyPlan(lib, { example: 'dragon' }, label)
    expect(id).toBe('dragon')
    let view = await openBodyPlan(lib, id)
    if (neck !== 1) view = await actBodyPlan(lib, id, { type: 'edit', hash: view.hash, edit: { type: 'size', part: 'neck_1', length: neck, thick: 1 } })
    await actBodyPlan(lib, id, { type: 'confirm', hash: view.hash })
    return root
  }
  const guideHash = (): string => {
    const fit = initialFit({ template: 'dragon', templateVersion: 1 }, { azimuth: 315, elevation: 30 }, blankImage(96, 96))
    return hashJson(guidePng(fit, {}, 96, 96, { joints: true }).toString('base64'))
  }

  it('1 A → B → A, A → B → C: 같은 id와 판의 몸 틀을 지금 라이브러리 것으로 읽는다', async () => {
    const a = await dragonLibrary('A 용', 1)
    const b = await dragonLibrary('B 용', 1.8)
    const c = await library()

    await openLibrary(a)
    expect(bodyPlan('dragon', 1)?.label).toBe('A 용')
    const hashA = guideHash()
    await openLibrary(b)
    expect(bodyPlan('dragon', 1)?.label).toBe('B 용')
    expect(guideHash()).not.toBe(hashA)
    await openLibrary(a)
    expect(bodyPlan('dragon', 1)?.label).toBe('A 용')
    expect(guideHash()).toBe(hashA)
    await openLibrary(b)
    await openLibrary(c)
    expect(bodyPlan('dragon', 1)).toBeNull()
    expect((await listBodyPlans(await openLibrary(c))).items.some((item) => item.id === 'dragon')).toBe(false)

    // A task in A that goes on after another opened B (a run finishing after the window changed library) reads A's.
    let release!: () => void
    const gate = new Promise<void>((done) => { release = done })
    const inA = (async () => {
      await openLibrary(a)
      await gate
      return bodyPlan('dragon', 1)?.label
    })()
    const inB = (async () => {
      await openLibrary(b)
      return bodyPlan('dragon', 1)?.label
    })()
    expect(await inB).toBe('B 용')
    release()
    expect(await inA).toBe('A 용')
  })

  it('2 읽지 못하는 확정판은 목록에 까닭과 함께 적고 고를 판으로 내지 않는다', async () => {
    const root = await dragonLibrary('용', 1)
    const lib = await openLibrary(root)
    const path = versionPath(lib, 'dragon', 1)
    const file = JSON.parse(await readFile(path, 'utf8'))
    file.document.parts.find((p: { kind?: string }) => p.kind).kind = 'unknown-kind'
    await writeFile(path, JSON.stringify(file))
    const list = await listBodyPlans(await openLibrary(root))
    const item = list.items.find((i) => i.id === 'dragon')!
    expect(item).toMatchObject({ version: null, confirmed: null, problem: null })
    expect(item.broken).toEqual([expect.stringMatching(/^v1\.json: .*모르는 관절 종류 unknown-kind/)])
    expect(list.documents).toEqual([])
    expect(bodyPlan('dragon', 1)).toBeNull()
  })

  it('3 모르는 모양 계산과 종류에 맞지 않는 사슬은 읽을 때 거절한다', () => {
    const dragon = BODY_EXAMPLES.find((e) => e.id === 'dragon')!.plan
    const humanoid = BODY_EXAMPLES.find((e) => e.id === 'gorilla')!.plan
    const read = (raw: Record<string, unknown>): unknown => readBodyPlan({ ...raw, id: 'x', version: 1 }, '시험')
    expect(() => read({ ...humanoid, geometry: 'missing-geometry' })).toThrow('모양 계산 missing-geometry를 이 앱이 모릅니다')
    const withChain = (name: string, change: Record<string, unknown>): Record<string, unknown> => ({
      ...dragon,
      chains: (dragon.chains as { name: string }[]).map((c) => (c.name === name ? { ...c, ...change } : c))
    })
    expect(() => read(withChain('wing_l', { parts: [], web: [] }))).toThrow('사슬 wing_l: 날개 마디는 2–3개입니다')
    expect(() => read(withChain('wing_l', { web: [] }))).toThrow('사슬 wing_l: 날개 막는 1–2개입니다')
    expect(() => read(withChain('wing_l', { web: ['neck_1'] }))).toThrow('날개 wing_l의 막은 날개 마디에 붙습니다')
    expect(() => read(withChain('wing_l', { parts: ['wing_l_1', 'wing_l_3'] }))).toThrow('날개 wing_l의 마디는 앞 마디의 자식으로 이어집니다')
    expect(() => read(withChain('tail', { parts: ['tail_1', 'tail_3', 'tail_5'] }))).toThrow('여러 마디 tail의 마디는 앞 마디의 자식으로 이어집니다')
    const fish = BODY_EXAMPLES.find((e) => e.id === 'fish')!.plan
    expect(() => read({ ...fish, chains: (fish.chains as { kind: string }[]).map((c) => (c.kind === 'fin' ? { ...c, parts: [] } : c)) })).toThrow('지느러미 부위는 1–2개입니다')
    // The six examples still read.
    for (const e of BODY_EXAMPLES) expect(() => read(e.plan), e.id).not.toThrow()
  })

  it('7 새 캐릭터의 선택지에는 확정판의 이름을 쓴다', async () => {
    const root = await dragonLibrary('확정한 이름', 1)
    const lib = await openLibrary(root)
    const view = await openBodyPlan(lib, 'dragon')
    await actBodyPlan(lib, 'dragon', { type: 'edit', hash: view.hash, edit: { type: 'label', label: '새 작업본 이름' } })
    const item = (await listBodyPlans(await openLibrary(root))).items.find((i) => i.id === 'dragon')!
    expect(item).toMatchObject({ label: '새 작업본 이름', version: 1, confirmed: { label: '확정한 이름' } })
    expect(bodyPlan('dragon', 1)?.label).toBe('확정한 이름')
  })

  it('8 틀을 여러 번 이어 복사해도 id가 길어지지 않고 모두 목록에 남는다', async () => {
    const root = await library()
    const lib = await openLibrary(root)
    let id = await startBodyPlan(lib, { example: 'seal' }, '')
    const ids = [id]
    for (let n = 0; n < 20; n++) {
      await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
      id = await startBodyPlan(lib, { plan: { id, version: 1 } }, '')
      ids.push(id)
    }
    expect(ids.slice(0, 4)).toEqual(['seal', 'seal-2', 'seal-3', 'seal-4'])
    const listed = (await listBodyPlans(await openLibrary(root))).items.map((i) => i.id)
    expect(listed).toEqual(expect.arrayContaining(ids))
  }, 120_000)
})
