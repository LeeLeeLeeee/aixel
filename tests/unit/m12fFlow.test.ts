import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { parsePixelDocument, type PixelDocument, type RigPartLayer } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, PARTS } from '../../src/core/stages/character'
import { pixelDocument } from '../../src/core/stages/pictures'
import { listCharacterTodos } from '../../src/core/stages/characterTodos'
import { notePickStop, pickInfo, readPick, resumePick } from '../../src/core/stages/motionPick'
import { confirmMotion, createMotion, findMotions, openMotion, poseOverridesPath, recordMotionReview, recordRigMotionChecks, settingsPath } from '../../src/core/stages/motions'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { quarterBiped } from '../fixtures/quarterBiped'
import { tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'
import { seedPartsPick } from '../fixtures/partsPick'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

it('저장된 끝 보임 알림은 그 동작의 기준에서 보이던 부위와 컷만 남긴다', async () => {
  const lib = await tempLibrary()
  const seal = await startBodyPlan(lib, { example: 'seal' }, '')
  const { hash } = await openBodyPlan(lib, seal)
  await actBodyPlan(lib, seal, { type: 'confirm', hash })
  const { asset } = await createCharacter(lib.root, {
    name: '시험 물개', request: '옆에서 보는 물개', gameId: null,
    bodyPlan: { id: seal, version: 1 }, mannequin: true
  })
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const cell = blankImage(1, 1)
  setPixel(cell, 0, 0, '#c0602e')
  const blob = await asset.blobs.put(encodePng(cell), 'png')
  const base = pixelDocument(16, 16, ['#c0602e'], blob)
  const f1 = base.frames[0].id
  const ids = ['hflip_l', 'hflip_r', 'body_1']
  const point = { x: 4, y: 4 }
  const rig: RigPartLayer = {
    id: 'rig', name: '부위', visible: true, kind: 'rig-part',
    parts: ids.map((id) => ({ id, name: id, parent: id === 'body_1' ? null : 'body_1', anchor: point, pivot: point })),
    shapes: ids.map((id) => ({ id, partId: id, name: '기본', image: blob })),
    frames: { [f1]: ids.map((id, index) => ({ partId: id, shapeId: id, x: index === 1 ? 5 : 4, y: 4, z: 0, swap: {} })) },
    skeleton: {
      body: 'biped', groundY: 15, height: 12, ik: {}, tips: {}, rest: null,
      bones: ids.map((id) => ({ id, parent: id === 'body_1' ? null : 'body_1', partId: id, pivot: point, radius: 1 }))
    }
  }
  const setup = parsePixelDocument({ ...base, layers: [rig] })
  const parts = new StageStore<PixelDocument>(asset, PARTS)
  await parts.createDraft(setup, 'human')
  await parts.commitVersion('human')
  const { stageId } = await createMotion(target, { name: '기어가기', description: '두 컷', frameCount: 2, loop: false })
  const { stage, settings } = (await findMotions(await openAsset(lib, target.assetId))).find((motion) => motion.stage.stageId === stageId)!
  const exposed = rig.frames[f1].map((place) => place.partId === 'hflip_l' ? { ...place, x: 3 } : place)
  const newer = parsePixelDocument({ ...setup, layers: [{ ...rig, frames: { [f1]: exposed } }] })
  await parts.replaceDraft(newer, 'human', { inputs: [], startedFrom: null }, await parts.readDraft())
  await parts.commitVersion('human')
  const second = { ...setup.frames[0], id: 'second' }
  const draft = parsePixelDocument({ ...newer, frames: [...setup.frames, second] })
  await stage.createDraft(draft, 'run:old', { inputs: [settings.source], startedFrom: settings.source, runId: 'old' })
  const title = '부위 끝이 덜 보이거나(앞 숫자: 보이는 양, 50% 미만) 윤곽이 배경에 덜 닿음(뒤 숫자, 60% 미만). 다른 부위에 붙거나 숨어 끝이 안 읽힘'
  const issue = { rule: 'end', check: 'plan', notice: true, frameId: f1 } as const
  await recordRigMotionChecks(stage, draft, settings.source, [
    { ...issue, text: `1, 2번: ${title} — 왼 뒤 지느러미 1번 0%·0% / 오른 뒤 지느러미 2번 10%·20%` },
    { ...issue, text: `1번: ${title} — hflip_l 1번 0%·0%` }
  ])
  const text = `2번: ${title} — 오른 뒤 지느러미 2번 10%·20%`
  expect((await openMotion({ ...target, stageId })).rigFailures).toEqual([{ ...issue, text, frameId: second.id }])
  expect((await listCharacterTodos(target)).rows.filter((row) => row.stageId === stageId && row.group?.label.startsWith('부위 끝')))
    .toMatchObject([{ problem: text, cut: '2' }])
})

describe.skipIf(!pythonPath)('M12f: 나중 방향과 그림 지적을 남기는 확정', () => {
  it('할 일의 부위 끝 제목은 두 기준을 모두 쓴다', async () => {
    const lib = await tempLibrary()
    const made = await quarterBiped(lib, pythonPath!, { late: true })
    const target = { root: lib.root, assetId: made.assetId }
    const asset = await openAsset(lib, made.assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const stageTarget = await createMotion(target, { name: '끝 보기', description: '두 기준', frameCount: 1, loop: false })
    const { stage, settings } = (await findMotions(await openAsset(lib, made.assetId))).find(({ stage }) => stage.stageId === stageTarget.stageId)!
    const origin = { inputs: [settings.source], startedFrom: settings.source }
    const text = '1, 2, 3, 4번: 부위 끝이 덜 보이거나(앞 숫자: 보이는 양, 50% 미만) 윤곽이 배경에 덜 닿음(뒤 숫자, 60% 미만). 다른 부위에 붙거나 숨어 끝이 안 읽힘 — 왼 뒤 지느러미 1번 0%·0%'
    await stage.createDraft(parts.document, 'run:override', { ...origin, runId: 'override' })
    await recordRigMotionChecks(stage, parts.document, settings.source, [{ text, rule: 'end', check: 'plan', notice: true }])
    expect((await listCharacterTodos(target)).rows).toContainEqual(expect.objectContaining({
      problem: text,
      group: expect.objectContaining({ label: '부위 끝이 덜 보이거나 윤곽이 배경에 덜 닿음' })
    }))
  }, 180_000)

  it('자세 검토 넘김은 확정 후에도 지은 실행에 붙고 같은 기준으로 다시 지으면 바뀐다', async () => {
    const lib = await tempLibrary()
    const made = await quarterBiped(lib, pythonPath!, { late: true })
    const target = { root: lib.root, assetId: made.assetId }
    const asset = await openAsset(lib, made.assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const stageTarget = await createMotion(target, { name: '검토 다시 받기', description: '두 번 짓기', frameCount: 1, loop: false })
    const { stage, settings } = (await findMotions(await openAsset(lib, made.assetId))).find(({ stage }) => stage.stageId === stageTarget.stageId)!
    const origin = { inputs: [settings.source], startedFrom: settings.source }
    const record = { runId: 'override', at: '2026-12-14T11:00:00Z', tool: 'codex', note: '이번에만 넘기기', by: 'human', builtAt: '2026-12-14T11:01:00Z' }
    await writeJsonAtomic(poseOverridesPath(stage), [record])
    await stage.createDraft(parts.document, 'run:override', { ...origin, runId: 'override' })
    expect((await openMotion({ ...target, stageId: stage.stageId })).poseOverrides).toEqual([record])
    await stage.commitVersion('human')
    expect((await openMotion({ ...target, stageId: stage.stageId })).poseOverrides).toEqual([record])
    await stage.replaceDraft(parts.document, 'run:pass', { ...origin, runId: 'pass' }, await stage.readDraft())
    expect((await openMotion({ ...target, stageId: stage.stageId })).poseOverrides).toEqual([])
  }, 180_000)

  it('기준 동작이 확정됐거나 작업본이어도 나중 방향을 같은 동작 판으로 더하고, 계획 지적은 넘기지 않는다', async () => {
    const lib = await tempLibrary()
    const made = await quarterBiped(lib, pythonPath!, { late: true })
    const target = { root: lib.root, assetId: made.assetId }
    const template = templateById('humanoid-walk')!
    const doc = templateMotion(template, defaultValues(template), basisOf(made.fit))
    const pending = await seedPartsPick(target, { name: '작업본 걷기', motion: { kind: 'template', doc } }, options)
    const confirmed = await seedPartsPick(target, { name: '확정 걷기', motion: { kind: 'template', doc } }, options)
    await seedPartsPick(target, { name: '이름 충돌 걷기', motion: { kind: 'template', doc } }, options)
    await createMotion(target, { name: '이름 충돌 걷기-ne', description: '다른 동작', frameCount: 1, loop: false })
    expect(pending.later).toEqual([])
    await notePickStop(target, '작업본 걷기', { stageId: pending.stages[0].stageId, text: '자세 검토 거절', at: new Date().toISOString() })
    expect((await readPick(target, '작업본 걷기'))!.stop?.text).toBe('자세 검토 거절')
    const asset = await openAsset(lib, made.assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const motions = await findMotions(asset)
    for (const name of ['작업본 걷기', '확정 걷기']) {
      const { stage, settings } = motions.find((entry) => entry.settings.request.name === name)!
      // W71: the parts picture stands for built cuts only on a motion made by turning parts (made before W71).
      const { picture: _drawn, ...turned } = settings
      await writeJsonAtomic(settingsPath(stage), turned)
      await stage.createDraft(parts.document, 'human', { inputs: [settings.source], startedFrom: settings.source })
      if (name === '확정 걷기') await stage.commitVersion('human')
    }
    expect((await readPick(target, '작업본 걷기'))).toMatchObject({ stop: null, steps: [{ state: 'built' }] })
    const base = motions.find((entry) => entry.settings.request.name === '확정 걷기')!
    const originalHash = (await base.stage.latestVersion())!.documentHash

    await made.addLateDirections()
    const info = await pickInfo(await openAsset(lib, made.assetId))
    for (const job of info!.jobs) expect(job.later).toEqual(['ne', 'sw', 'nw'])
    await expect(resumePick(target, '이름 충돌 걷기', options)).rejects.toThrow('같은 이름의 다른 동작이 있습니다: 이름 충돌 걷기-ne')
    for (const [name, pinned] of [['작업본 걷기', pending.motion], ['확정 걷기', confirmed.motion]] as const) {
      const resumed = await resumePick(target, name, options)
      expect(resumed.job.stages.map(({ dir }) => dir)).toEqual([null, 'ne', 'sw', 'nw'])
      expect(resumed.job.later).toEqual([])
      const all = await findMotions(await openAsset(lib, made.assetId))
      for (const dir of ['ne', 'sw', 'nw']) {
        expect(all.find((entry) => entry.settings.request.name === `${name}-${dir}`)!.settings)
          .toMatchObject({ of: name, dir, model: { motionId: pinned.id, version: pinned.version } })
      }
    }
    const pendingBase = motions.find((entry) => entry.settings.request.name === '작업본 걷기')!
    const stages = (await readPick(target, '작업본 걷기'))!.stages
    // An interrupted attempt can leave created direction stages before pick.json is updated.
    await writeJsonAtomic(join(dirname(settingsPath(pendingBase.stage)), 'pick.json'), pending)
    expect((await resumePick(target, '작업본 걷기', options)).job.stages).toEqual(stages)
    expect((await base.stage.latestVersion())!.documentHash).toBe(originalHash)

    const unconfirmed = motions.find((entry) => entry.settings.request.name === '작업본 걷기')!
    const stageTarget = { ...target, stageId: unconfirmed.stage.stageId }
    const draft = (await unconfirmed.stage.readDraft()).document
    const hash = documentHash(draft)
    const issues = [{ text: '외곽선', rule: 'outline' }, { text: '관절', rule: 'joints' }]
    await recordRigMotionChecks(unconfirmed.stage, draft, unconfirmed.settings.source, issues)
    expect((await openMotion(stageTarget)).canConfirmWithIssues).toBe(false)
    await recordMotionReview(unconfirmed.stage, hash, unconfirmed.settings.source, 'codex', '그림 검토', [{ top: 1, bottom: 60, areaPercent: 100 }])
    let view = await openMotion(stageTarget)
    expect(view).toMatchObject({ canConfirm: false, canConfirmWithIssues: true, pictureIssueCount: 2 })
    await expect(confirmMotion(stageTarget, hash)).rejects.toThrow()
    await expect(confirmMotion(stageTarget, 'stale', true)).rejects.toThrow()
    await recordRigMotionChecks(unconfirmed.stage, draft, unconfirmed.settings.source, [...issues, { text: '그림 바닥', rule: 'ground', check: 'drawn' }])
    view = await openMotion(stageTarget)
    expect(view).toMatchObject({ canConfirm: false, canConfirmWithIssues: true, pictureIssueCount: 3 })
    await recordRigMotionChecks(unconfirmed.stage, draft, unconfirmed.settings.source, [...issues, { text: '3번: 가장 낮은 칸이 58행 (바닥 59행)', rule: 'ground' }])
    expect((await openMotion(stageTarget))).toMatchObject({ canConfirmWithIssues: true, pictureIssueCount: 3 })
    await recordRigMotionChecks(unconfirmed.stage, draft, unconfirmed.settings.source, [...issues, { text: '3번: 가장 낮은 칸이 58행 (바닥 59행). 떠 있으면 air: true', rule: 'ground' }])
    expect((await openMotion(stageTarget))).toMatchObject({ canConfirmWithIssues: false, pictureIssueCount: 2 })
    for (const issue of [{ text: '계획 바닥', rule: 'ground', check: 'plan' }, { text: '계획 모양', rule: 'shape', check: 'plan' }] as const) {
      await recordRigMotionChecks(unconfirmed.stage, draft, unconfirmed.settings.source, [...issues, issue])
      view = await openMotion(stageTarget)
      expect(view).toMatchObject({ canConfirmWithIssues: false, pictureIssueCount: 2 })
      await expect(confirmMotion(stageTarget, hash, true)).rejects.toThrow()
    }
    for (const rule of ['reach', 'ground', 'contact', 'weight', 'arc', 'empty', 'unknown']) {
      await recordRigMotionChecks(unconfirmed.stage, draft, unconfirmed.settings.source, [...issues, { text: '계획 막힘', rule }])
      view = await openMotion(stageTarget)
      expect(view.canConfirmWithIssues, rule).toBe(false)
      await expect(confirmMotion(stageTarget, hash, true)).rejects.toThrow()
    }
    await recordRigMotionChecks(unconfirmed.stage, draft, unconfirmed.settings.source, issues)
    await confirmMotion(stageTarget, hash, true)
    expect((await unconfirmed.stage.latestVersion())!.pictureIssueOverride).toEqual({ accepted: true, count: 2 })
    expect((await listCharacterTodos(target)).rows).toContainEqual(expect.objectContaining({
      stageId: unconfirmed.stage.stageId, problem: '1판에 그림 검사 지적 2건을 남긴 채 확정했습니다.'
    }))
  }, 600_000)
})
