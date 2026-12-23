import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { readJson, writeJsonAtomic } from '../../src/core/fsx'
import { hashJson } from '../../src/core/hash'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { documentHash } from '../../src/core/stage'
import { readPick } from '../../src/core/stages/motionPick'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun, runHoldMotion } from '../../src/core/stages/motionRuns'
import { findMotions, openMotion, poseReviewPath, readMotion, settingsPath } from '../../src/core/stages/motions'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { TEMPLATE_BUILD } from '../../src/shared/motions'
import type { RunWorker } from '../../src/shared/runs'
import { quarterBiped } from '../fixtures/quarterBiped'
import { requirePrereqs } from '../testPrereqs'
import { seedPartsPick } from '../fixtures/partsPick'

requirePrereqs('python')

// W56a: a 기본 동작 (made from a template with its values only) is built by the app at once, without the AI pose review
// before it; the review runs after the cuts are taken (`poseNote`) and only notes. A key-edited motion still waits on it.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
const codex: RunWorker = { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } }
const noop = (): void => {}

describe.skipIf(!pythonPath)('W56a 기본 동작: 바로 짓고 자세 검토는 알림으로', () => {
  let temp: string
  let lib: Library
  let assetId: string
  let walk: MotionDoc

  beforeAll(async () => {
    registerBuiltinMethods()
    temp = await mkdtemp(join(tmpdir(), 'aixel-w56a-'))
    lib = await createLibrary(join(temp, 'lib'), 'W56a 기본 동작')
    const made = await quarterBiped(lib, pythonPath!, { ne: false })
    assetId = made.assetId
    const template = templateById('humanoid-walk')!
    walk = templateMotion(template, defaultValues(template), basisOf(made.fit))
    lib = await openLibrary(lib.root)
  }, 600_000)
  afterAll(async () => { if (temp) await rm(temp, { recursive: true, force: true }) })

  const target = () => ({ root: lib.root, assetId })
  const stageOf = async (name: string) => {
    const asset = await openAsset(lib, assetId)
    const { stage } = (await findMotions(asset)).find(({ settings }) => settings.request.name === name)!
    return { asset, stageId: stage.stageId, stage }
  }

  it('기본 동작은 앱이 AI 없이 컷을 짓고, 옛 거절이 남아 있어도 짓기를 멈추지 않는다', async () => {
    await seedPartsPick(target(), { name: '걷기', motion: { kind: 'template', doc: walk } }, options)
    const { stage, stageId } = await stageOf('걷기')
    // W71: a new motion is drawn; this checks the app's build of a motion made by turning parts (made before W71).
    const { picture: _drawn, ...parts } = await readMotion(stage)
    await writeJsonAtomic(settingsPath(stage), parts)
    expect((await openMotion({ ...target(), stageId })).model?.template).toBe(true)
    // An old refusal (before W56a) of this very plan: the press goes on and builds instead of stopping on it.
    await writeJsonAtomic(poseReviewPath(stage, 'old-refusal'), {
      runId: 'old-refusal', at: new Date().toISOString(), tool: 'codex', note: '다리가 덩어리로 보임', task: 'stage',
      settingsHash: hashJson(await readMotion(stage)), draftHash: null
    })
    expect((await readPick(target(), '걷기'))!.steps[0]).toMatchObject({ state: 'waiting', text: '짓기 전' })

    const prepared = await prepareMotionRun({ target: { ...target(), stageId }, task: { kind: 'stage' }, worker: TEMPLATE_BUILD, seenDraftHash: null }, options)
    const { document } = await runHoldMotion(prepared, join(temp, 'build'), {})
    expect(document.frames.length).toBe(walk.cuts.length)
    await acceptMotion(prepared, document, 'build-1')
    expect((await readPick(target(), '걷기'))!.steps[0]).toMatchObject({ state: 'built', text: '지음' })
  }, 600_000)

  it('지은 뒤 자세 검토가 아니라고 해도 알림으로만 남고 작업본은 그대로다', async () => {
    const { stage, stageId } = await stageOf('걷기')
    const before = (await stage.readDraft()).document
    const note = await prepareMotionRun({ target: { ...target(), stageId }, task: { kind: 'poseNote' }, worker: codex, seenDraftHash: documentHash(before) }, options)
    const dir = join(temp, 'note')
    await mkdir(dir)
    const cli = await prepareMotionCli(note, dir)
    expect(cli?.imagesOnly).toBe(true)
    expect(cli?.images?.length).toBe(2)
    expect(await completeMotionCli(note, dir, JSON.stringify({ ok: false, note: '너무 정지해 보임' }), noop, null, 'note-1')).toBeNull()

    expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(before))
    expect((await readdir(join(stage.dir, 'pose-reviews'))).filter((name) => name !== 'old-refusal.json')).toEqual([])
    expect(await readJson(join(stage.dir, 'pose-notes', 'note-1.json'))).toMatchObject({ ok: false, of: 'build-1', note: '너무 정지해 보임' })
    const view = await openMotion({ ...target(), stageId })
    expect(view.poseNote).toMatchObject({ ok: false, tool: 'codex' })
    expect(view.poseRejected).toBeNull()
    expect((await readPick(target(), '걷기'))!.steps[0]).toMatchObject({ state: 'built', text: '자세 검토 알림 있음' })
  }, 600_000)

  it('키를 손으로 고친 판은 기본 동작이 아니라 앱이 짓지 않는다(자세 검토가 먼저)', async () => {
    const job = await seedPartsPick(target(), { name: '뛰기', motion: { kind: 'template', doc: walk } }, options)
    const id = job.motion.id
    const opened = await openLibraryDoc(lib, 'motion', id)
    const doc = opened.document as MotionDoc
    const [firstKey, key] = Object.entries(doc.keys)[0]
    const edited: MotionDoc = { ...doc, keys: { ...doc.keys, [firstKey]: { ...key, pose: { ...key.pose, 'arm_r_up.raise': 90 } } } }
    const saved = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: opened.hash, reason: '팔 들기', document: edited })
    await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash: saved.hash })
    await seedPartsPick(target(), { name: '팔 든 걷기', motion: { kind: 'library', id, version: 2 } }, options)
    const { stageId } = await stageOf('팔 든 걷기')
    expect((await openMotion({ ...target(), stageId })).model?.template).toBe(false)
    await expect(prepareMotionRun({ target: { ...target(), stageId }, task: { kind: 'stage' }, worker: TEMPLATE_BUILD, seenDraftHash: null }, options))
      .rejects.toThrow('모델을 골라 실행해 주세요')
  }, 600_000)
})
