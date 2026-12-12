import { describe, expect, it } from 'vitest'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore, type InputRef } from '../../src/core/stage'
import { acceptPixelStage, chooseUpstream, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { rigChainBehind, runRigChain } from '../../src/core/stages/rigChain'
import type { RunStartRequest } from '../../src/shared/runs'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { PIXEL_CHARACTER_BASE, type StageTarget, type StageView } from '../../src/shared/stages'
import { tempDir, tempLibrary } from './helpers'
import { missingRequestedWeapon } from '../../src/renderer/stage/stageModel'

const TOUCH = PIXEL_CHARACTER_BASE[3]
const JOINTS = '05-joints'

const hash = (view: StageView): string => {
  if (!view.draft) throw new Error('작업본이 없습니다')
  return view.draft.documentHash
}

function box(color = '#c0602e') {
  const image = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, color)
  return image
}

/** A 모형 character with 손질 v1, 모형 v1 and 관절 v1 on them; then 손질 v2 and 모형 v2 fitted to it. */
async function bothMoved() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '녹 병정', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const ref = (stageId: string, v: { version: number; documentHash: string }): InputRef =>
    ({ assetId: asset.meta.assetId, stageId, version: v.version, hash: v.documentHash })
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  await touch.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box()), 'png')), 'human', { inputs: [], startedFrom: null })
  const touch1 = await touch.commitVersion('human')
  await confirmStage(target(MANNEQUIN_STAGE), hash(await openStage(target(MANNEQUIN_STAGE))))
  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const model1 = (await model.latestVersion())!
  const joints = new StageStore<PixelDocument>(asset, JOINTS)
  await joints.createDraft(touch1.document, 'run:r1', { inputs: [ref(TOUCH, touch1), ref(MANNEQUIN_STAGE, model1)], startedFrom: ref(TOUCH, touch1), runId: 'r1' })
  await joints.commitVersion('human')
  // 손질 v2: one colour changed.
  await touch.replaceDraft(pixelDocument(64, 64, ['#3a5a8a'], await asset.blobs.put(encodePng(box('#3a5a8a')), 'png')), 'human', { inputs: [], startedFrom: null }, await touch.readDraft())
  const touch2 = await touch.commitVersion('human')
  // 모형 v2: started again from 손질 v2 (the old fit goes on) and confirmed.
  await chooseUpstream(target(MANNEQUIN_STAGE), TOUCH, 'restart')
  await confirmStage(target(MANNEQUIN_STAGE), hash(await openStage(target(MANNEQUIN_STAGE))))
  return { lib, asset, target, touch2, model }
}

describe('W60l 관절 「앞 단계가 바뀜」: 손질과 모형이 둘 다 새 판일 때', () => {
  it('모형 새 판이 손질 새 판에 맞춘 것이면 모형 하나만 묻고, 다시 시작을 고르면 더 묻지 않습니다', async () => {
    const { target, touch2, model } = await bothMoved()
    const model2 = (await model.latestVersion())!
    expect(model2.inputs.find(({ stageId }) => stageId === TOUCH)?.version).toBe(touch2.version)
    const before = await openStage(target(JOINTS))
    expect(before.state).toBe('upstream-changed')
    expect(before.upstream.map(({ stageId }) => stageId)).toEqual([MANNEQUIN_STAGE])
    const after = await chooseUpstream(target(JOINTS), MANNEQUIN_STAGE, 'restart')
    expect(after.upstream).toEqual([])
    expect(after.state).not.toBe('upstream-changed')
    expect(after.restartPending).toBe(true)
    // Opening again asks nothing more (the old loop asked 손질 v2 here).
    expect((await openStage(target(JOINTS))).upstream).toEqual([])
  })
})

describe('W60l 하 1과 중 3', () => {
  it('아무것도 고치지 않은 모형 작업본은 손질과 다른 칸이 0개입니다(모형 겹침 그림을 세지 않음)', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '모형만', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await touch.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box()), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const view = await openStage({ root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE })
    expect(view.draft?.startedFrom?.stageId).toBe(TOUCH)
    expect(view.draft?.changedCells).toBe(0)
  })

  it('요청 글의 무기를 그림에서 못 찾은 관절은 그 물건 이름을 할 일에 넘깁니다', () => {
    const row = (text: string, ok = false) => ({ id: 'weapon', label: '무기', level: 'notice' as const, ok, text, amount: '', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null })
    const stage = (text: string, ok = false) => ({ checks: { checks: [row(text, ok)] } }) as unknown as StageView
    expect(missingRequestedWeapon(stage('요청 글에는 든 물건(녹슨 단검)이 있지만 그림에서 찾지 못했습니다. 「무기 더하기」로 무기 뼈를 만든 뒤 두 점을 끌어 맞추세요.'))).toBe('녹슨 단검')
    expect(missingRequestedWeapon(stage('오른손에 붙은 덩어리 12칸이 있습니다.'))).toBeNull()
    expect(missingRequestedWeapon(stage('요청 글에는 든 물건(단검)이 있지만 그림에서 찾지 못했습니다.', true))).toBeNull()
  })
})

// Each test runs the 관절 and 부위 scripts four to six times.
describe.skipIf(!process.env.AIXEL_TEST_PYTHON)('W60l 뒤 단계 이어서 다시 만들기', { timeout: 60_000 }, () => {
  const pythonPath = process.env.AIXEL_TEST_PYTHON
  const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '리그' }
  const STRIDE = { 'arm_l_up.raise': 25, 'arm_r_up.raise': -25, 'leg_l_up.raise': 20, 'leg_r_up.raise': -20, 'leg_l_lo.bend': 15, 'leg_r_lo.bend': 15 }

  /** A 모형 character made up to 부위 v1 by the app's scripts, as the person would. */
  async function madeCharacter(edit?: (joints: StageStore<PixelDocument>) => Promise<void>, mannequin = true, request = '오른쪽을 보는 사람') {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '녹 병정', request, gameId: null, partRig: 'biped', mannequin })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const fit: MannequinFit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, box()), rest: STRIDE }
    const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await touch.createDraft(pixelDocument(64, 64, colorsOf(picture), await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    if (mannequin) {
      const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      await openStage(target(MANNEQUIN_STAGE))
      const draft = await model.readDraft()
      const found = mannequinLayer(draft.document)!
      await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
      await confirmStage(target(MANNEQUIN_STAGE), hash(await openStage(target(MANNEQUIN_STAGE))))
    }
    for (const stageId of [JOINTS, '06-parts']) {
      const prepared = await prepareStageRun({ target: target(stageId), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
      await acceptPixelStage(prepared, await runPixelStage(prepared, await tempDir(), { pythonPath }), `r-${stageId}`)
      if (stageId === JOINTS && edit) {
        await edit(new StageStore<PixelDocument>(asset, JOINTS))
        // 다시 검사, as the screen asks after moving joints by hand.
        const check = await prepareStageRun({ target: target(JOINTS), worker: script, task: { kind: 'check', question: '관절 검사' }, seenDraftHash: hash(await openStage(target(JOINTS))) }, { pythonPath })
        await runPixelStage(check, await tempDir(), { pythonPath })
      }
      const view = await openStage(target(stageId))
      if (view.confirmWhy) throw new Error(`${stageId}: ${view.confirmWhy} ${JSON.stringify(view.checks?.checks.filter(({ ok, level }) => !ok && level === 'block').map(({ id, text }) => [id, text]))}`)
      await confirmStage(target(stageId), hash(view), view.confirmReason ? { reason: '시험에서 그대로 확정', checks: view.confirmReason.checks } : undefined)
    }
    // 손질 v2: the first colour of the picture becomes blue.
    const retouch = async (color: string) => {
      const from = colorsOf(picture)[0]
      const recolored = blankImage(64, 64)
      recolored.data.set(picture.data)
      for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
        const i = (y * 64 + x) * 4
        if (picture.data[i + 3] && hex(picture.data, i) === from) setPixel(recolored, x, y, color)
      }
      await touch.replaceDraft(pixelDocument(64, 64, colorsOf(recolored), await asset.blobs.put(encodePng(recolored), 'png')), 'human', { inputs: [], startedFrom: null }, await touch.readDraft())
      await touch.commitVersion('human')
    }
    await retouch('#3a5a8a')
    return { lib, asset, target, retouch }
  }

  const versionOf = async (asset: Awaited<ReturnType<typeof madeCharacter>>['asset'], stageId: string) =>
    (await new StageStore<PixelDocument>(asset, stageId).latestVersion())?.version

  it('모형과 관절을 확정하고 부위 작업본까지 새 손질 판으로 만들고, 부위 확정은 사람에게 남깁니다', async () => {
    const { lib, asset, target } = await madeCharacter()
    expect(await rigChainBehind(lib.root, asset.meta.assetId)).toEqual([MANNEQUIN_STAGE, JOINTS, '06-parts'])
    const result = await runRigChain({ root: lib.root, assetId: asset.meta.assetId }, { pythonPath })
    expect(result).toMatchObject({ kind: 'done', stageId: '06-parts' })
    expect(result.kind === 'done' && result.message).toContain('모형 2판을 확정했습니다, 관절 2판을 확정했습니다')
    expect(await versionOf(asset, MANNEQUIN_STAGE)).toBe(2)
    expect(await versionOf(asset, JOINTS)).toBe(2)
    expect(await versionOf(asset, '06-parts')).toBe(1)
    const parts = await openStage(target('06-parts'))
    expect(parts.upstream).toEqual([])
    expect(parts.draft?.matchesLatest).toBe(false)
    expect(parts.checks?.checks.find(({ id }) => id === 'recompose')).toMatchObject({ ok: true })
    expect(await rigChainBehind(lib.root, asset.meta.assetId)).toEqual(['06-parts'])
    await confirmStage(target('06-parts'), hash(parts))
    expect(await rigChainBehind(lib.root, asset.meta.assetId)).toEqual([])
  })

  it('손으로 고친 관절이 있으면 한 번 묻고, 「그대로 두고 이어 가기」는 고친 관절을 새 그림에 둡니다', async () => {
    const { lib, asset } = await madeCharacter(async (joints) => {
      const draft = await joints.readDraft()
      const index = draft.document.layers.findIndex(({ kind }) => kind === 'rig-part')
      await joints.saveEdit({ author: 'human', reason: '관절 옮김', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', index, 'name'], before: draft.document.layers[index].name as never, after: '손으로 옮긴 관절' as never }] })
    })
    const asked = await runRigChain({ root: lib.root, assetId: asset.meta.assetId }, { pythonPath })
    expect(asked).toMatchObject({ kind: 'ask', stageId: JOINTS, keep: '고친 관절 그대로 두고 이어 가기' })
    // 모형 went on before the question; asking again does not make it again.
    expect(await versionOf(asset, MANNEQUIN_STAGE)).toBe(2)
    const done = await runRigChain({ root: lib.root, assetId: asset.meta.assetId, choices: { [JOINTS]: 'keep' } }, { pythonPath })
    expect(done).toMatchObject({ kind: 'done' })
    const joints2 = (await new StageStore<PixelDocument>(asset, JOINTS).latestVersion())!
    expect(joints2.version).toBe(2)
    expect(joints2.document.layers.find(({ kind }) => kind === 'rig-part')?.name).toBe('손으로 옮긴 관절')
    expect(joints2.inputs.find(({ stageId }) => stageId === TOUCH)?.version).toBe(2)
  })

  /** Renames the 관절 rig layer by hand (as moving a joint point does: a human edit of the draft). */
  const renameRig = async (joints: StageStore<PixelDocument>, name: string) => {
    const draft = await joints.readDraft()
    const index = draft.document.layers.findIndex(({ kind }) => kind === 'rig-part')
    await joints.saveEdit({ author: 'human', reason: '관절 옮김', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', index, 'name'], before: draft.document.layers[index].name as never, after: name as never }] })
  }
  const rigName = (doc: PixelDocument | undefined) => doc?.layers.find(({ kind }) => kind === 'rig-part')?.name

  it('리뷰 1: 확정하지 않은 손 편집이 관절 작업본에 있으면 덮지 않고 묻습니다', async () => {
    const { lib, asset } = await madeCharacter()
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    await renameRig(joints, '확정 안 한 관절')
    const asked = await runRigChain({ root: lib.root, assetId: asset.meta.assetId }, { pythonPath })
    expect(asked).toMatchObject({ kind: 'ask', stageId: JOINTS })
    expect(rigName((await joints.readDraft()).document)).toBe('확정 안 한 관절')
    const done = await runRigChain({ root: lib.root, assetId: asset.meta.assetId, choices: { [JOINTS]: 'keep' } }, { pythonPath })
    expect(done).toMatchObject({ kind: 'done' })
    expect(rigName((await joints.latestVersion())?.document)).toBe('확정 안 한 관절')
  })

  it('리뷰 2: 한 번 그대로 둔 관절은 다음 이어 만들기에서도 손으로 고친 관절로 묻습니다', async () => {
    const { lib, asset, target, retouch } = await madeCharacter((joints) => renameRig(joints, '손으로 옮긴 관절'))
    const id = { root: lib.root, assetId: asset.meta.assetId }
    expect(await runRigChain({ ...id, choices: { [JOINTS]: 'keep' } }, { pythonPath })).toMatchObject({ kind: 'done' })
    await confirmStage(target('06-parts'), hash(await openStage(target('06-parts'))))
    await retouch('#7a3a8a')
    expect(await runRigChain(id, { pythonPath })).toMatchObject({ kind: 'ask', stageId: JOINTS })
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    expect((await joints.latestVersion())?.version).toBe(2)
    expect(await runRigChain({ ...id, choices: { [JOINTS]: 'keep' } }, { pythonPath })).toMatchObject({ kind: 'done' })
    expect(rigName((await joints.latestVersion())?.document)).toBe('손으로 옮긴 관절')
  })

  it('리뷰 4: 모형이 없는 캐릭터의 관절은 새로 만들지 않고, 그대로 두고 이어 갈지 묻습니다', async () => {
    const { lib, asset } = await madeCharacter(undefined, false)
    const id = { root: lib.root, assetId: asset.meta.assetId }
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    const before = (await joints.latestVersion())!
    expect(await rigChainBehind(lib.root, asset.meta.assetId)).toEqual([JOINTS, '06-parts'])
    const asked = await runRigChain(id, { pythonPath })
    expect(asked).toMatchObject({ kind: 'ask', stageId: JOINTS, fresh: null })
    expect((await joints.latestVersion())?.version).toBe(1)
    // Kept on the new picture; it is confirmed only when its checks let it (a check needing a reason stops there).
    const kept = await runRigChain({ ...id, choices: { [JOINTS]: 'keep' } }, { pythonPath })
    expect(kept.kind === 'done' || (kept.kind === 'stopped' && kept.stageId === JOINTS)).toBe(true)
    const skeleton = (doc: PixelDocument) => (doc.layers.find(({ kind }) => kind === 'rig-part') as { skeleton?: unknown } | undefined)?.skeleton
    expect(skeleton((await joints.readDraft()).document)).toEqual(skeleton(before.document))
  })

  it('끝 확인 1: 요청 글의 무기를 새 그림에서 못 찾으면 관절을 확정하지 않고 묻고, 「무기 없이 이어 가기」로 이어 갑니다', async () => {
    const { lib, asset } = await madeCharacter(undefined, true, '오른손에 단검을 든 오른쪽을 보는 사람')
    const id = { root: lib.root, assetId: asset.meta.assetId }
    const asked = await runRigChain(id, { pythonPath })
    expect(asked).toMatchObject({ kind: 'ask', stageId: JOINTS, keep: '무기 없이 이어 가기', fresh: null, weapon: { name: '단검' } })
    expect(await versionOf(asset, JOINTS)).toBe(1)
    expect(await versionOf(asset, MANNEQUIN_STAGE)).toBe(2)
    expect(await runRigChain({ ...id, withoutWeapon: true }, { pythonPath })).toMatchObject({ kind: 'done' })
    expect(await versionOf(asset, JOINTS)).toBe(2)
  })
})

function colorsOf(image: { data: Uint8Array | Uint8ClampedArray }): string[] {
  const colors = new Set<string>()
  for (let i = 0; i < image.data.length; i += 4) if (image.data[i + 3]) colors.add(hex(image.data, i))
  return [...colors]
}

function hex(data: Uint8Array | Uint8ClampedArray, i: number): string {
  return `#${[0, 1, 2].map((c) => data[i + c].toString(16).padStart(2, '0')).join('')}`
}
