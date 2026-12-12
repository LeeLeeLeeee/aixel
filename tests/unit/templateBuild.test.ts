import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { hashJson } from '../../src/core/hash'
import { openLibrary, type Library } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { documentHash } from '../../src/core/stage'
import { readPick, startPick } from '../../src/core/stages/motionPick'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun, runHoldMotion } from '../../src/core/stages/motionRuns'
import { findMotions, openMotion, poseReviewPath, readMotion } from '../../src/core/stages/motions'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { TEMPLATE_BUILD } from '../../src/shared/motions'
import type { RunWorker } from '../../src/shared/runs'
import { copyLibraryBaseline } from '../fixtures/libraryBaseline'
import { copyQuarterBiped } from '../fixtures/sharedQuarterBiped'
import { tempDir } from './helpers'

// W56a: a 기본 동작 (made from a template with its values only) is built by the app at once, without the AI pose review
// before it; the review runs after the cuts are taken (`poseNote`) and only notes. A key-edited motion still waits on it.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
const codex: RunWorker = { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } }
const noop = (): void => {}

async function walkingCharacter(root: string) {
  const made = await copyQuarterBiped(root, pythonPath!, { ne: false })
  const template = templateById('humanoid-walk')!
  const walk = templateMotion(template, defaultValues(template), basisOf(made.fit))
  return { lib: made.lib, assetId: made.assetId, walk }
}

async function stageOf(lib: Library, assetId: string, name: string) {
  const asset = await openAsset(lib, assetId)
  const { stage } = (await findMotions(asset)).find(({ settings }) => settings.request.name === name)!
  return { stageId: stage.stageId, stage }
}

async function buildWalk(root: string) {
  const { lib, assetId, walk } = await walkingCharacter(root)
  const target = { root, assetId }
  await startPick(target, { name: '걷기', motion: { kind: 'template', doc: walk } }, options)
  const { stage, stageId } = await stageOf(lib, assetId, '걷기')
  expect((await openMotion({ ...target, stageId })).model?.template).toBe(true)
  // An old refusal (before W56a) of this very plan: the press goes on and builds instead of stopping on it.
  await writeJsonAtomic(poseReviewPath(stage, 'old-refusal'), {
    runId: 'old-refusal', at: new Date().toISOString(), tool: 'codex', note: '다리가 덩어리로 보임', task: 'stage',
    settingsHash: hashJson(await readMotion(stage)), draftHash: null
  })
  expect((await readPick(target, '걷기'))!.steps[0]).toMatchObject({ state: 'waiting', text: '짓기 전' })

  const prepared = await prepareMotionRun({ target: { ...target, stageId }, task: { kind: 'stage' }, worker: TEMPLATE_BUILD, seenDraftHash: null }, options)
  const { document } = await runHoldMotion(prepared, await tempDir(), {})
  await acceptMotion(prepared, document, 'build-1')
  return { assetId, stageId, cuts: walk.cuts.length }
}

async function copyBuiltWalk() {
  const root = join(await tempDir(), 'lib')
  const { assetId, stageId, cuts } = await copyLibraryBaseline(['templateBuild-walk', pythonPath], root, buildWalk)
  const lib = await openLibrary(root)
  const { stage } = await stageOf(lib, assetId, '걷기')
  return { target: { root, assetId, stageId }, stage, cuts }
}

describe.skipIf(!pythonPath)('W56a 기본 동작: 바로 짓고 자세 검토는 알림으로', () => {
  it('기본 동작은 앱이 AI 없이 컷을 짓고, 옛 거절이 남아 있어도 짓기를 멈추지 않는다', async () => {
    const { target, stage, cuts } = await copyBuiltWalk()
    expect((await stage.readDraft()).document.frames.length).toBe(cuts)
    expect((await readPick(target, '걷기'))!.steps[0]).toMatchObject({ state: 'built', text: '지음' })
  }, 600_000)

  it('지은 뒤 자세 검토가 아니라고 해도 알림으로만 남고 작업본은 그대로다', async () => {
    const { target, stage } = await copyBuiltWalk()
    const before = (await stage.readDraft()).document
    const note = await prepareMotionRun({ target, task: { kind: 'poseNote' }, worker: codex, seenDraftHash: documentHash(before) }, options)
    const dir = await tempDir()
    const cli = await prepareMotionCli(note, dir)
    expect(cli?.imagesOnly).toBe(true)
    expect(cli?.images?.length).toBe(2)
    expect(await completeMotionCli(note, dir, JSON.stringify({ ok: false, note: '너무 정지해 보임' }), noop, null, 'note-1')).toBeNull()

    expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(before))
    expect((await readdir(join(stage.dir, 'pose-reviews'))).filter((name) => name !== 'old-refusal.json')).toEqual([])
    expect(await readJson(join(stage.dir, 'pose-notes', 'note-1.json'))).toMatchObject({ ok: false, of: 'build-1', note: '너무 정지해 보임' })
    const view = await openMotion(target)
    expect(view.poseNote).toMatchObject({ ok: false, tool: 'codex' })
    expect(view.poseRejected).toBeNull()
    expect((await readPick(target, '걷기'))!.steps[0]).toMatchObject({ state: 'built', text: '자세 검토 알림 있음' })
  }, 600_000)

  it('키를 손으로 고친 판은 기본 동작이 아니라 앱이 짓지 않는다(자세 검토가 먼저)', async () => {
    const root = join(await tempDir(), 'lib')
    const { lib, assetId, walk } = await walkingCharacter(root)
    const target = { root, assetId }
    const { job } = await startPick(target, { name: '뛰기', motion: { kind: 'template', doc: walk } }, options)
    const id = job.motion.id
    const opened = await openLibraryDoc(lib, 'motion', id)
    const doc = opened.document as MotionDoc
    const [firstKey, key] = Object.entries(doc.keys)[0]
    const edited: MotionDoc = { ...doc, keys: { ...doc.keys, [firstKey]: { ...key, pose: { ...key.pose, 'arm_r_up.raise': 90 } } } }
    const saved = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: opened.hash, reason: '팔 들기', document: edited })
    await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash: saved.hash })
    await startPick(target, { name: '팔 든 걷기', motion: { kind: 'library', id, version: 2 } }, options)
    const { stageId } = await stageOf(lib, assetId, '팔 든 걷기')
    expect((await openMotion({ ...target, stageId })).model?.template).toBe(false)
    await expect(prepareMotionRun({ target: { ...target, stageId }, task: { kind: 'stage' }, worker: TEMPLATE_BUILD, seenDraftHash: null }, options))
      .rejects.toThrow('모델을 골라 실행해 주세요')
  }, 600_000)
})
