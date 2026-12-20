import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { callTool, toolsFor } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, partsBodyStatus, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { copyPlanForCharacter, planView, usePlanForCharacter } from '../../src/core/bodyPlanCharacter'
import { prepareStageRun } from '../../src/core/stages/runs'
import { confirmStage, openStage } from '../../src/core/stages'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { documentHash } from '../../src/core/stage'
import { assetBodyPlan, sameBody } from '../../src/shared/bodyPlan'
import { cutInAir, cutPose, defaultMotions } from '../../src/shared/mannequinMotion'
import { motionForBody, motionMatch } from '../../src/shared/bodyMotion'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { modelPlan } from '../../src/core/methods/pixel/modelPose'
import { characterModel } from '../../src/core/stages/modelOffer'
import { blankImage, setPixel } from '../../src/core/png'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { importPicture } from '../../src/core/importPicture'
import { openLibrary, type Library } from '../../src/core/library'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderPart } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { StageStore } from '../../src/core/stage'
import { JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { versionRef } from '../../src/core/stages/state'
import { tempLibrary } from './helpers'
import { NO_PROFILE_DEFAULTS } from '../../src/shared/stages'

const MOUSE = join(__dirname, '..', '..', 'python', 'tests', 'fixtures', 'mouse_2')

/** The mouse fixture as a 네발 character with 04, 05 and 06 confirmed (06 on the 05 version). */
async function mouse(lib: Library): Promise<string> {
  const { assetId } = await importPicture(lib, join(MOUSE, 'base.png'), { name: '생쥐' })
  const meta = join(lib.root, 'assets', assetId, 'meta.json')
  await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'quadruped' }))
  const asset = await openAsset(lib, assetId)
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  const { palette } = (await touch.readDraft()).document
  await touch.commitVersion('human')
  const rig = JSON.parse(await readFile(join(MOUSE, 'rig.json'), 'utf8'))
  const parts: Record<string, RigFolderPart> = {}
  for (const f of await readdir(join(MOUSE, 'parts'))) parts[f.replace(/\.json$/, '')] = JSON.parse(await readFile(join(MOUSE, 'parts', f), 'utf8'))
  const { layer } = await readRigFolder({ rig, parts }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: rig.canvas[0], height: rig.canvas[1], palette, frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
  const joints = new StageStore<PixelDocument>(asset, JOINTS)
  await joints.createDraft(doc, 'tool:test')
  const five = await joints.commitVersion('human')
  const six = new StageStore<PixelDocument>(asset, PARTS)
  await six.createDraft(doc, 'tool:test')
  await six.commitVersion('human', [versionRef(asset, five)])
  return assetId
}

describe('M12d 몸 틀 도구 (D2)', () => {
  it('06에서 시작한 몸 틀: 규칙 초안, AI 초안은 되돌리기 한 번, 거절은 아무것도 안 바꿈, 다시 누르면 같은 몸 틀', async () => {
    const lib = await tempLibrary()
    const assetId = await mouse(lib)
    const id = await startBodyPlan(lib, { parts: assetId }, '')
    const start = await openBodyPlan(lib, id)
    expect(start.forAsset).toEqual({ assetId })
    expect(start.draft.label).toBe('생쥐 몸')
    expect(start.from).toEqual({ id: 'quadruped', version: 1 })

    const ring = new KeyRing()
    const key = ring.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: PARTS, permission: 'edit', bodyPlan: { id, assetId } })
    const ctx = { key, isLive: () => ring.isLive(key.token) }
    expect(toolsFor(key).map((t) => t.name)).toEqual(['body_read_parts', 'body_propose', 'body_edit', 'body_preview'])
    expect(toolsFor({ ...key, permission: 'read' }).map((t) => t.name)).toEqual(['body_read_parts', 'body_preview'])

    const read = await callTool(ctx, 'body_read_parts', {})
    expect(read.text).toContain(`baseHash): ${start.hash}`)
    expect(read.text).toContain('hl_far_shin → hl_l_shin')
    expect(read.text).toMatch(/지금 치수 배율\(적지 않은 부위는 1\): /)
    expect(read.images).toHaveLength(2)

    // Refused: nothing changes.
    const refused = [
      { label: '쥐 몸', parts: { wing: { kind: 'wing' } } },
      { label: '쥐 몸', parts: { hl_l_shin: { kind: 'bend', bend: 'back', range: { min: -40, max: 90 } } } },
      { label: '쥐 몸', parts: { head: { oneSide: true } } }
    ]
    for (const choices of refused) await expect(callTool(ctx, 'body_propose', { baseHash: start.hash, choices, reason: '시험' })).rejects.toThrow()
    await expect(callTool(ctx, 'body_propose', { baseHash: 'old', choices: { label: '쥐' }, reason: '시험' })).rejects.toThrow('그사이 몸 틀이 바뀌었습니다')
    expect((await openBodyPlan(lib, id)).hash).toBe(start.hash)

    const proposed = await callTool(ctx, 'body_propose', { baseHash: start.hash, choices: { label: '쥐 몸 둘' }, reason: '이름' })
    expect(proposed.text).toContain('초안: 부위')
    const after = await openBodyPlan(lib, id)
    expect(after.undoReason).toBe('AI 초안: 이름')
    expect(after.draft.label).toBe('쥐 몸 둘')
    expect(after.forAsset).toEqual({ assetId })
    const back = await actBodyPlan(lib, id, { type: 'undo', hash: after.hash })
    expect(back.hash).toBe(start.hash)

    const edited = await callTool(ctx, 'body_edit', { baseHash: back.hash, edit: { type: 'size', part: 'head', length: 1.2, thick: 1 } })
    expect(edited.text).toContain('치수')
    await expect(callTool(ctx, 'body_edit', { baseHash: (await openBodyPlan(lib, id)).hash, edit: { type: 'size', part: 'head', length: 9, thick: 1 } })).rejects.toThrow('치수 배율')

    const preview = await callTool(ctx, 'body_preview', {})
    expect(preview.text).toMatch(/overlap: 모형 칸의 \d+%/)
    expect(preview.images.length).toBe(3)

    // Pressed again for the same character: the same plan, one more undo step.
    expect(await startBodyPlan(lib, { parts: assetId }, '')).toBe(id)
    expect((await openBodyPlan(lib, id)).undoReason).toBe('규칙 초안(부위에서 다시)')

    // Another plan (not started from this 06) is refused; a cut key is refused.
    const other = await startBodyPlan(lib, { example: 'gorilla' }, '고릴라')
    const wrong = ring.issue({ runId: 'r2', libraryRoot: lib.root, assets: [assetId], stageId: PARTS, permission: 'edit', bodyPlan: { id: other, assetId } })
    await expect(callTool({ key: wrong, isLive: () => true }, 'body_read_parts', {})).rejects.toThrow('06에서 시작한 몸 틀이 아닙니다')
    await ring.revoke(key.token)
    await expect(callTool(ctx, 'body_preview', {})).rejects.toThrow('끊긴 열쇠')
    expect(() => ring.issue({ runId: 'r3', libraryRoot: lib.root, assets: ['other'], stageId: PARTS, permission: 'edit', bodyPlan: { id, assetId } })).toThrow('몸 틀 열쇠')
  })
})

describe('M12d 06에서 몸 틀까지 (D4)', () => {
  const claude = { type: 'cli' as const, choice: { tool: 'claude' as const, account: null, model: null, effort: null } }

  it('06의 실행은 몸 틀만 고치고, 확정하고 캐릭터에 쓰면 모형 작업본이 그 몸 틀을 읽음', async () => {
    const lib = await tempLibrary()
    const assetId = await mouse(lib)
    const target = { root: lib.root, assetId, stageId: PARTS }
    const before = await partsBodyStatus(await openAsset(lib, assetId))
    expect(before.why).toBeNull()
    expect(before.parts).toBeGreaterThan(5)
    expect(before.plan).toBeNull()

    await expect(prepareStageRun({ target, task: { kind: 'body' }, worker: { type: 'app', job: 'script', name: '시험' }, seenDraftHash: null }))
      .rejects.toThrow('부위 단계에서 AI로')
    await expect(prepareStageRun({ target: { ...target, stageId: TOUCH }, task: { kind: 'body' }, worker: claude, seenDraftHash: null }))
      .rejects.toThrow('부위 단계에서 AI로')
    const prepared = await prepareStageRun({ target, task: { kind: 'body' }, worker: claude, seenDraftHash: null })
    expect(prepared.aiDraft).toBeNull()
    expect(prepared.bodyPlan).toBeTruthy()
    expect(prepared.prompt).toContain('# 부위로 몸 틀 초안 만들기')
    expect(prepared.prompt).toContain('hl_far_shin → hl_l_shin')
    const id = prepared.bodyPlan!
    // Pressed again: the same plan, its draft back at the rules as one more undo step.
    expect((await prepareStageRun({ target, task: { kind: 'body' }, worker: claude, seenDraftHash: null })).bodyPlan).toBe(id)

    const status = await partsBodyStatus(await openAsset(lib, assetId))
    expect(status.plan).toMatchObject({ id, label: '생쥐 몸' })
    expect(status.plan?.summary).toMatch(/^초안: 부위 \d+개/)

    const message = await usePlanForCharacter(lib, id)
    expect(message).toBe('몸 틀 1판을 확정하고 생쥐 모형 작업본을 만들었습니다. 모형 단계에서 손질 그림 위 겹침을 확인하고 확정하면 캐릭터가 이 몸 틀을 씁니다')
    // 리뷰 중간 1: only the 모형 draft moves (one undo step); the character names the plan when the 모형 is confirmed.
    const asset = await openAsset(lib, assetId)
    expect(asset.meta.bodyPlan).toBeUndefined()
    expect(asset.meta.mannequin).toBe(true)
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const fitOf = async () => mannequinLayer((await model.readDraft()).document)!.layer.mannequin
    expect([(await fitOf()).template, (await fitOf()).templateVersion]).toEqual([id, 1])
    expect(Object.keys((await fitOf()).rest).length).toBeGreaterThan(0)
    // Undone in the 모형: back on 네발, the character still on 네발.
    expect((await model.undo())?.reason).toMatch(/^부위로 지은 몸 틀/)
    expect((await fitOf()).template).toBe('quadruped')
    expect(assetBodyPlan((await openAsset(lib, assetId)).meta)?.template).toBe('quadruped')
    // Again, then the 모형 confirmed: the character takes the plan.
    await usePlanForCharacter(lib, id)
    expect((await openBodyPlan(lib, id)).version).toBe(1)
    const stage = { root: lib.root, assetId, stageId: MANNEQUIN_STAGE }
    // M50: this model's legs do not lie on the mouse picture (the plan made from parts is the subject here), so it is
    // confirmed with a reason.
    const opened = await openStage(stage)
    await confirmStage(stage, opened.draft!.documentHash, opened.confirmReason && { reason: '몸 틀 흐름 시험', checks: opened.confirmReason.checks })
    const after = await openAsset(lib, assetId)
    expect(after.meta.bodyPlan).toEqual({ id, version: 1 })
    expect(assetBodyPlan(after.meta)).toEqual({ template: id, templateVersion: 1 })
  })

  it('06을 확정하지 않은 캐릭터는 까닭을 말하고 실행하지 않음', async () => {
    const lib = await tempLibrary()
    const { assetId } = await importPicture(lib, join(MOUSE, 'base.png'), { name: '생쥐' })
    const meta = join(lib.root, 'assets', assetId, 'meta.json')
    await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'quadruped' }))
    expect((await partsBodyStatus(await openAsset(lib, assetId))).why).toBe('부위를 확정하면 만들 수 있습니다')
    await expect(prepareStageRun({ target: { root: lib.root, assetId, stageId: PARTS }, task: { kind: 'body' }, worker: claude, seenDraftHash: null }))
      .rejects.toThrow('부위를 확정하면 만들 수 있습니다')
  })
})

describe('M13e 몸 틀 버튼: 06 카드와 모형 편집기 중 하나는 켜짐', () => {
  const COPY_OFF = '두발, 네발 캐릭터는 부위 단계 카드의 「부위로 몸 틀 초안 만들기」로 이 캐릭터 그림에 맞춘 몸 틀을 만듭니다(꼬리, 무기 같은 부위 포함)'

  /** The mouse with a confirmed 모형 on 네발; with `pinned`, 05 and 06 again with 05 jointed from that 모형. */
  async function withModel(lib: Library, pinned: boolean): Promise<string> {
    const assetId = await mouse(lib)
    const meta = join(lib.root, 'assets', assetId, 'meta.json')
    await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), mannequin: true }))
    const stage = { root: lib.root, assetId, stageId: MANNEQUIN_STAGE }
    await confirmStage(stage, (await openStage(stage)).draft!.documentHash)
    if (!pinned) return assetId
    const asset = await openAsset(lib, assetId)
    const model = (await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion())!
    const touch = (await new StageStore<PixelDocument>(asset, TOUCH).latestVersion())!
    // 05 v2 pins 04 and the 모형 as a run from the 모형 does; 06 v2 is cut by it.
    const five = await new StageStore<PixelDocument>(asset, JOINTS).commitVersion('human', [versionRef(asset, touch), versionRef(asset, model)])
    await new StageStore<PixelDocument>(asset, PARTS).commitVersion('human', [versionRef(asset, five)])
    return assetId
  }
  const fitNow = async (lib: Library, assetId: string) =>
    mannequinLayer((await new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE).readDraft()).document)!.layer.mannequin

  it('관절을 손으로 놓은 네발: 06 카드가 켜지고 모형 편집기는 06 카드를 가리킴', async () => {
    const lib = await tempLibrary()
    const assetId = await withModel(lib, false)
    const asset = await openAsset(lib, assetId)
    expect((await partsBodyStatus(asset)).why).toBeNull()
    expect((await planView(asset, await fitNow(lib, assetId))).copyWhy).toBe(COPY_OFF)
  })

  it('관절을 모형에서 채운 네발: 06 카드는 모형 편집기를 가리키고, 「이 캐릭터용 몸 틀 만들기」가 켜져 캐릭터가 그 몸 틀을 씀', async () => {
    // The window opens the library before the editor's buttons run; its plans are the ones read.
    const lib = await openLibrary((await tempLibrary()).root)
    const assetId = await withModel(lib, true)
    let asset = await openAsset(lib, assetId)
    expect((await partsBodyStatus(asset)).why).toBe('이 캐릭터는 모형에서 관절을 채웠습니다. 모형 단계의 「모형 맞추기」에서 「이 캐릭터용 몸 틀 만들기」를 눌러 주세요')
    // 2판 2-12: with no draft yet the 06 card is a dead end, so the screen leaves it out.
    expect((await partsBodyStatus(asset)).fromModel).toBe(true)
    expect((await planView(asset, await fitNow(lib, assetId))).copyWhy).toBeNull()

    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const id = await copyPlanForCharacter(model, documentHash((await model.readDraft()).document))
    expect([(await fitNow(lib, assetId)).template, (await fitNow(lib, assetId)).templateVersion]).toEqual([id, 1])
    const stage = { root: lib.root, assetId, stageId: MANNEQUIN_STAGE }
    await confirmStage(stage, (await openStage(stage)).draft!.documentHash)
    asset = await openAsset(lib, assetId)
    expect(asset.meta.bodyPlan).toEqual({ id, version: 1 })
    expect(assetBodyPlan(asset.meta)).toEqual({ template: id, templateVersion: 1 })
    // Its own plan now: 「몸 틀 열기」 shows next to the button (copyWhy null) and the library editor opens it.
    expect((await planView(asset, await fitNow(lib, assetId))).copyWhy).toBeNull()
    expect((await openBodyPlan(lib, id)).version).toBe(1)

    // 리뷰 중간 1: 05 jointed again from the new 모형, and 06 cut from it comes out the same document as 06 v2. It is
    // still a new 06 to confirm (not 「게임에 보내기」 of v2), and the character's motions then read the new 모형.
    const newModel = (await model.latestVersion())!
    const touch = (await new StageStore<PixelDocument>(asset, TOUCH).latestVersion())!
    const five = await new StageStore<PixelDocument>(asset, JOINTS).commitVersion('human', [versionRef(asset, touch), versionRef(asset, newModel)])
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    const six = (await parts.latestVersion())!
    await parts.replaceDraft(six.document, 'human', { inputs: [versionRef(asset, five)], startedFrom: versionRef(asset, five) }, await parts.readDraft())
    const partsStage = { root: lib.root, assetId, stageId: PARTS }
    const view = await openStage(partsStage)
    expect(view.draft!.documentHash).toBe(six.documentHash)
    expect(view.draft!.matchesLatest).toBe(false)
    expect(view.state).toBe('review')
    // What stops it here is only the crumbs check a real run leaves under its result; not 「이미 확정한 판입니다」.
    expect(view.confirmWhy).toBe('확정을 막는 검사 문제를 고쳐 주세요.')
    const newest = await parts.commitVersion('human')
    expect(newest.version).toBe(six.version + 1)
    expect(newest.inputs).toEqual([versionRef(asset, five)])
    expect((await characterModel(asset, newest)).fit.template).toBe(id)
    expect((await openStage(partsStage)).draft!.matchesLatest).toBe(true)
  })

  // 리뷰 중간 2: the character's copy of 사람형 or 네발 is the same body, so the app's walk keeps its reading there. A
  // rest pose with the body raised (root.y 0.05, over the 2% air line) must not lift every cut into the air.
  for (const [template, rigKind] of [['humanoid', 'biped'], ['quadruped', 'quadruped']] as const) {
    it(`${template} 사본 몸 틀: 내장 걷기가 내장 틀에서와 같은 계획(공중 컷 없음)`, async () => {
      const lib = await openLibrary((await tempLibrary()).root)
      const id = await startBodyPlan(lib, { plan: { id: template, version: 1 } }, '사본')
      await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
      const picture = blankImage(96, 96)
      for (let y = 10; y < 90; y++) for (let x = 30; x < 66; x++) setPixel(picture, x, y, '#c0602e')
      const builtIn = { ...initialFit(template, { azimuth: 270, elevation: 0 }, picture), rest: { 'root.y': 0.05 } }
      const copy = { ...builtIn, template: id, templateVersion: 1 }
      expect(sameBody(builtIn, copy)).toBe(true)
      expect(sameBody({ template: 'humanoid', templateVersion: 1 }, { template: 'quadruped', templateVersion: 1 })).toBe(false)
      const walk = defaultMotions(template).find((m) => m.id === `${template}-walk`)!.doc
      expect(motionMatch(walk, copy).same).toBe(true)
      const moved = motionForBody(walk, copy)
      expect(moved).toEqual({ ...motionForBody(walk, builtIn), template: id, templateVersion: 1 })
      expect(walk.cuts.some((cut, i) => cutInAir(cut, cutPose(moved, i)))).toBe(false)
      const rigOf = (fit: typeof builtIn) => {
        const skeleton = skeletonFromModel(fit, rigKind, guideImage(fit, fit.rest, 96, 96, { joints: false }))
        return { skeleton, parts: skeleton.bones.map((b) => ({ id: b.id, parent: b.parent })) }
      }
      const onCopy = modelPlan(copy, walk, rigOf(copy))
      expect(onCopy.cuts.some(({ cut }) => cut.air)).toBe(false)
      expect(onCopy).toEqual(modelPlan(builtIn, walk, rigOf(builtIn)))
    })
  }
})

describe('M12d 이어서: 틀 부위 놓기, 실행 한 단계', () => {
  it('AI가 틀 부위를 돌리고 옮기고 깊게 하며, 한 실행의 편집은 되돌리기 한 단계', async () => {
    const lib = await tempLibrary()
    const assetId = await mouse(lib)
    const id = await startBodyPlan(lib, { parts: assetId }, '')
    const start = await openBodyPlan(lib, id)
    const ring = new KeyRing()
    const key = ring.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: PARTS, permission: 'edit', bodyPlan: { id, assetId } })
    const ctx = { key, isLive: () => ring.isLive(key.token) }
    const hash = async (): Promise<string> => (await openBodyPlan(lib, id)).hash
    type Part = { id: string; joint: Record<string, unknown>; tip: Record<string, unknown> }
    const part = async (pid: string): Promise<Part> => ((await openBodyPlan(lib, id)).document.parts as Part[]).find((p) => p.id === pid)!

    const read = await callTool(ctx, 'body_read_parts', {})
    expect(read.text).toMatch(/지금 뻗는 쪽.*tail_1 \(0,0\.25,-0\.97\)/)

    // The tail turns down and back, the parts below it with it.
    const turned = await callTool(ctx, 'body_edit', { baseHash: await hash(), edit: { type: 'place', part: 'tail_1', way: { x: 0, y: -1, z: -1 } } })
    expect(turned.text).toContain('부위 놓기: 꼬리')
    expect(turned.text).toMatch(/tail_1 \(0,-0\.71,-0\.71\)/)
    expect(turned.text).toMatch(/tail_3 \(0,-0\.71,-0\.71\)/)
    // A right part of a pair is written as the left one; words are per side.
    await callTool(ctx, 'body_edit', { baseHash: await hash(), edit: { type: 'place', part: 'fl_r_foot', way: 'down' } })
    const foot = (await part('fl_l_foot')).tip
    expect([foot.x, foot.z]).toEqual([0, 0])
    expect((foot.y as { leg: number }).leg).toBeLessThan(0)
    const moved = await callTool(ctx, 'body_edit', { baseHash: await hash(), edit: { type: 'place', part: 'fl_l_up', attach: 0.5 } })
    expect(moved.text).toMatch(/fl_l_up \([^)]*\) 붙는 자리 0\.5/)
    const inward = await callTool(ctx, 'body_edit', { baseHash: await hash(), edit: { type: 'place', part: 'hl_r_thigh', across: 0.5 } })
    expect(inward.text).toContain('가로 붙는 자리 ×0.5')
    const deeper = await callTool(ctx, 'body_edit', { baseHash: await hash(), edit: { type: 'place', part: 'spine', depth: 0.7 } })
    expect(deeper.text).toContain('깊이 ×0.7')

    // Out of range or wrong: refused, nothing changes.
    const before = await hash()
    for (const edit of [
      { type: 'place', part: 'spine', depth: 5 }, { type: 'place', part: 'fl_l_up', attach: 2 }, { type: 'place', part: 'wing', way: 'up' },
      { type: 'place', part: 'tail_1', depth: 0.5 }, { type: 'place', part: 'spine', attach: 0.5 }, { type: 'place', part: 'tail_1' },
      { type: 'place', part: 'tail_1', way: { x: 0, y: 0, z: 0 } }, { type: 'place', part: 'spine', depth: 1 },
      { type: 'place', part: 'tail_1', across: 0.5 }, { type: 'place', part: 'hl_l_thigh', across: 3 }
    ]) await expect(callTool(ctx, 'body_edit', { baseHash: await hash(), edit })).rejects.toThrow('부위를 놓을 수 없습니다')
    expect(await hash()).toBe(before)

    // The run's six changes are one step back to before the run; another run starts its own step.
    const view = await openBodyPlan(lib, id)
    expect(view.undoReason).toBe('AI 실행 묶음: 부위 놓기: 허리 깊이 ×0.7')
    const back = await actBodyPlan(lib, id, { type: 'undo', hash: view.hash })
    expect(back.hash).toBe(start.hash)
    const again = await actBodyPlan(lib, id, { type: 'redo', hash: back.hash })
    expect(again.hash).toBe(view.hash)
    const key2 = ring.issue({ runId: 'r2', libraryRoot: lib.root, assets: [assetId], stageId: PARTS, permission: 'edit', bodyPlan: { id, assetId } })
    await callTool({ key: key2, isLive: () => true }, 'body_edit', { baseHash: again.hash, edit: { type: 'size', part: 'head', length: 1.2, thick: 1 } })
    const second = await actBodyPlan(lib, id, { type: 'undo', hash: await hash() })
    expect(second.hash).toBe(view.hash)
  })
})

describe('W75 size 리뷰 6: 부위에서 만든 몸 틀과 AI 초안에 게임 크기를 잇는다', () => {
  it('몸길이로 재는 캐릭터의 부위에서 만든 몸 틀은 그 게임 크기를 가지고, AI 초안도 지우지 않고, AI가 고칠 수 있다', async () => {
    const lib = await tempLibrary()
    const assetId = await mouse(lib)
    const request = join(lib.root, 'assets', assetId, 'character-request.json')
    const bodySize = { measure: 'length', times: 0.5, cells: 24, personHeight: 48 }
    await writeFile(request, JSON.stringify({ request: '생쥐', profile: null, references: [], defaults: { ...NO_PROFILE_DEFAULTS, bodySize } }))
    const id = await startBodyPlan(lib, { parts: assetId }, '')
    expect((await openBodyPlan(lib, id)).document.gameSize).toEqual({ measure: 'length', times: 0.5 })

    const ring = new KeyRing()
    const key = ring.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: PARTS, permission: 'edit', bodyPlan: { id, assetId } })
    const ctx = { key, isLive: () => ring.isLive(key.token) }
    const choices = { label: '생쥐 몸' }
    await callTool(ctx, 'body_propose', { baseHash: (await openBodyPlan(lib, id)).hash, choices, reason: '초안' })
    expect((await openBodyPlan(lib, id)).document.gameSize).toEqual({ measure: 'length', times: 0.5 })
    await callTool(ctx, 'body_edit', { baseHash: (await openBodyPlan(lib, id)).hash, edit: { type: 'gameSize', size: { measure: 'length', times: 0.8 } } })
    expect((await openBodyPlan(lib, id)).document.gameSize).toEqual({ measure: 'length', times: 0.8 })
  })

  it('두 번째 리뷰 6: 몸 틀에서 지운 게임 크기는 AI 초안이나 부위에서 다시 짓기로 되살아나지 않는다', async () => {
    const lib = await tempLibrary()
    const assetId = await mouse(lib)
    const request = join(lib.root, 'assets', assetId, 'character-request.json')
    await writeFile(request, JSON.stringify({ request: '생쥐', profile: null, references: [], defaults: { ...NO_PROFILE_DEFAULTS, bodySize: { measure: 'length', times: 0.5, cells: 24, personHeight: 48 } } }))
    const id = await startBodyPlan(lib, { parts: assetId }, '')
    await actBodyPlan(lib, id, { type: 'edit', hash: (await openBodyPlan(lib, id)).hash, edit: { type: 'gameSize', size: null } })
    const ring = new KeyRing()
    const key = ring.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: PARTS, permission: 'edit', bodyPlan: { id, assetId } })
    await callTool({ key, isLive: () => ring.isLive(key.token) }, 'body_propose', { baseHash: (await openBodyPlan(lib, id)).hash, choices: { label: '생쥐 몸' }, reason: '초안' })
    expect((await openBodyPlan(lib, id)).document.gameSize ?? null).toBeNull()
    expect(await startBodyPlan(lib, { parts: assetId }, '')).toBe(id)
    expect((await openBodyPlan(lib, id)).document.gameSize ?? null).toBeNull()
  })

  it('게임 크기가 없는 캐릭터의 부위에서 만든 몸 틀에는 게임 크기가 없다', async () => {
    const lib = await tempLibrary()
    const id = await startBodyPlan(lib, { parts: await mouse(lib) }, '')
    expect((await openBodyPlan(lib, id)).document.gameSize).toBeUndefined()
  })
})
