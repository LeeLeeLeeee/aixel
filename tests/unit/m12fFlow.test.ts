import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { listCharacterTodos } from '../../src/core/stages/characterTodos'
import { notePickStop, pickInfo, readPick, resumePick, startPick } from '../../src/core/stages/motionPick'
import { confirmMotion, createMotion, findMotions, openMotion, recordMotionReview, recordRigMotionChecks, settingsPath } from '../../src/core/stages/motions'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { quarterBiped } from '../fixtures/quarterBiped'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

describe.skipIf(!pythonPath)('M12f: 나중 방향과 그림 지적을 남기는 확정', () => {
  let temp: string
  afterAll(async () => { if (temp) await rm(temp, { recursive: true, force: true }) })

  it('기준 동작이 확정됐거나 작업본이어도 나중 방향을 같은 동작 판으로 더하고, 계획 지적은 넘기지 않는다', async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-m12f-'))
    const lib = await createLibrary(join(temp, 'lib'), 'M12f 시험')
    const made = await quarterBiped(lib, pythonPath!, { late: true })
    const target = { root: lib.root, assetId: made.assetId }
    const template = templateById('humanoid-walk')!
    const doc = templateMotion(template, defaultValues(template), basisOf(made.fit))
    const pending = await startPick(target, { name: '작업본 걷기', motion: { kind: 'template', doc } }, options)
    const confirmed = await startPick(target, { name: '확정 걷기', motion: { kind: 'template', doc } }, options)
    await startPick(target, { name: '이름 충돌 걷기', motion: { kind: 'template', doc } }, options)
    await createMotion(target, { name: '이름 충돌 걷기-ne', description: '다른 동작', frameCount: 1, loop: false })
    expect(pending.job.later).toEqual([])
    await notePickStop(target, '작업본 걷기', { stageId: pending.job.stages[0].stageId, text: '자세 검토 거절', at: new Date().toISOString() })
    expect((await readPick(target, '작업본 걷기'))!.stop?.text).toBe('자세 검토 거절')
    const asset = await openAsset(lib, made.assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const motions = await findMotions(asset)
    for (const name of ['작업본 걷기', '확정 걷기']) {
      const { stage, settings } = motions.find((entry) => entry.settings.request.name === name)!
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
    for (const [name, pinned] of [['작업본 걷기', pending.job.motion], ['확정 걷기', confirmed.job.motion]] as const) {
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
    await writeJsonAtomic(join(dirname(settingsPath(pendingBase.stage)), 'pick.json'), pending.job)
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
      stageId: unconfirmed.stage.stageId, problem: 'v1에 그림 검사 지적 2건을 남긴 채 확정했습니다.'
    }))
  }, 600_000)
})
