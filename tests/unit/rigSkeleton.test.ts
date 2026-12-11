import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { callTool } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { parsePixelDocument, PIXEL_SCHEMA_VERSION, type PixelDocument, type RigPartLayer, type RigSkeleton } from '../../src/core/methods/pixel/document'
import { writeRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { documentHash, StageStore } from '../../src/core/stage'
import { prepareStageRun } from '../../src/core/stages/runs'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const LIGHT = '#f0c09a'

const W = 24
const H = 16

/** A 05 draft with the 직접 구성 starter skeleton (one 몸통 bone), or a 두발 one. */
async function joints(body: RigSkeleton['body']) {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '게', palette: [DARK, RED, LIGHT] })
  const meta = join(lib.root, 'assets', assetId, 'meta.json')
  await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: body }))
  const asset = await openAsset(lib, assetId)
  const layer: RigPartLayer = {
    id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {},
    skeleton: {
      body, groundY: H - 1, height: H, bones: [{ id: 'torso', parent: null, pivot: { x: 12, y: 10 }, radius: 2, partId: 'torso' }], ik: {},
      tips: { torso: { x: 12, y: 3 } }, rest: null, slots: [{ id: 'torso', bone: 'torso', bones: ['torso'], shown: true }]
    }
  }
  const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: W, height: H, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
  const stage = new StageStore<PixelDocument>(asset, '05-joints')
  await stage.createDraft(doc, 'tool:test')
  const ring = new KeyRing()
  const key = ring.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: '05-joints', permission: 'edit' })
  return { stage, asset, ctx: { key, isLive: () => ring.isLive(key.token) } }
}

const leg = (side: 'near' | 'far', n: number, x: number) => [
  { id: `leg_${side}_${n}_up`, parent: 'body', pivot: { x, y: 9 }, side },
  { id: `leg_${side}_${n}_lo`, parent: `leg_${side}_${n}_up`, pivot: { x: x + (side === 'near' ? -2 : 2), y: 11 }, side }
]

/** 게: a body, two claws and two legs a side, eyes with end cells. */
const CRAB = {
  bones: [
    { id: 'body', parent: null, pivot: { x: 12, y: 9 }, side: 'centre' },
    { id: 'eye', parent: 'body', pivot: { x: 13, y: 6 }, tip: { x: 13, y: 4 }, side: 'centre' },
    { id: 'claw_near_up', parent: 'body', pivot: { x: 8, y: 8 }, side: 'near' },
    { id: 'claw_near_lo', parent: 'claw_near_up', pivot: { x: 5, y: 6 }, side: 'near' },
    { id: 'claw_far_up', parent: 'body', pivot: { x: 16, y: 8 }, side: 'far' },
    { id: 'claw_far_lo', parent: 'claw_far_up', pivot: { x: 19, y: 6 }, side: 'far' },
    ...leg('near', 1, 9), ...leg('near', 2, 11), ...leg('far', 1, 14), ...leg('far', 2, 16)
  ],
  ik: {
    claw_near: { upper: 'claw_near_up', lower: 'claw_near_lo', end: { x: 3, y: 4 }, bend: 1 },
    claw_far: { upper: 'claw_far_up', lower: 'claw_far_lo', end: { x: 21, y: 4 }, bend: -1 },
    leg_near_1: { upper: 'leg_near_1_up', lower: 'leg_near_1_lo', end: { x: 6, y: 15 }, bend: 1 },
    leg_far_1: { upper: 'leg_far_1_up', lower: 'leg_far_1_lo', end: { x: 18, y: 15 }, bend: -1 }
  }
}

describe('M12d 뼈 목록 쓰기 (D3)', () => {
  it('직접 구성 05에 게 뼈 목록을 쓰면 읽히고 리그 폴더로 나가며, 틀린 목록은 아무것도 안 바꾼다', async () => {
    const { stage, asset, ctx } = await joints('custom')
    const base = documentHash((await stage.readDraft()).document)
    const out = await callTool(ctx, 'rig_set_skeleton', { baseHash: base, reason: '게 뼈', ...CRAB })
    expect(out.text).toContain('뼈 14개, IK 4개')
    const doc = (await stage.readDraft()).document
    const layer = parsePixelDocument(JSON.parse(JSON.stringify(doc))).layers[0] as RigPartLayer
    const skeleton = layer.skeleton!
    expect(skeleton.body).toBe('custom')
    expect(skeleton.bones.map((b) => b.id)).toEqual(CRAB.bones.map((b) => b.id))
    expect(skeleton.tips).toEqual({ eye: { x: 13, y: 4 } })
    expect(skeleton.slots!.map((s) => s.id).slice(0, 6)).toEqual(['claw_far_up', 'claw_far_lo', 'leg_far_1_up', 'leg_far_1_lo', 'leg_far_2_up', 'leg_far_2_lo'])
    expect(skeleton.rest!.ends.claw_near).toEqual({ x: 3, y: 4 })
    const files = await writeRigFolder(doc, layer, { blobs: asset.blobs }, { char: '게', frameId: 'f1', moves: [] })
    expect(files.rig.bones.map((b) => b.name)).toEqual(CRAB.bones.map((b) => b.id))

    const now = documentHash(doc)
    const bad = [
      { bones: [...CRAB.bones.slice(0, 1), { ...CRAB.bones[1], tip: { x: 13, y: -1 } }], err: '캔버스' },
      { bones: [{ ...CRAB.bones[2], parent: 'nobody' }, ...CRAB.bones], err: '앞에 없습니다' },
      { bones: [...CRAB.bones, { id: 'tail', parent: null, pivot: { x: 1, y: 1 } }], err: '뿌리 뼈는 하나' },
      // 이어서: the 05 check refuses a tip where an IK end already ends the bone.
      { bones: CRAB.bones.map((b) => (b.id === 'claw_near_lo' ? { ...b, tip: { x: 3, y: 4 } } : b)), ik: CRAB.ik, err: 'IK 사슬의 아래 뼈에는 끝 칸을' }
    ]
    for (const { bones, err, ik } of bad as { bones: unknown[]; err: string; ik?: unknown }[]) {
      await expect(callTool(ctx, 'rig_set_skeleton', { baseHash: now, reason: '틀림', bones, ...(ik ? { ik } : {}) })).rejects.toThrow(err)
    }
    expect(documentHash((await stage.readDraft()).document)).toBe(now)
  })

  it('짝 없는 한쪽 뼈 둘(가까운 더듬이, 먼 집게)은 짝으로 보지 않고 받음 (리뷰 중간 3)', async () => {
    const { stage, ctx } = await joints('custom')
    const base = documentHash((await stage.readDraft()).document)
    const bones = [
      { id: 'body', parent: null, pivot: { x: 12, y: 9 }, side: 'centre' },
      { id: 'antenna_near', parent: 'body', pivot: { x: 10, y: 6 }, tip: { x: 9, y: 3 }, side: 'near' },
      { id: 'claw_far', parent: 'body', pivot: { x: 15, y: 8 }, tip: { x: 19, y: 6 }, side: 'far' }
    ]
    const out = await callTool(ctx, 'rig_set_skeleton', { baseHash: base, reason: '한쪽 부위', bones })
    expect(out.text).toContain('뼈 3개')
  })

  it('직접 구성 05의 AI 실행은 AI 작업본에 뼈 목록 쓰기 안내를 받는다 (이어서: 05 카드 「AI로 관절 놓기」)', async () => {
    const { stage } = await joints('custom')
    const asset = (stage as unknown as { asset: { lib: { root: string }; meta: { assetId: string } } }).asset
    const prepared = await prepareStageRun({
      target: { root: asset.lib.root, assetId: asset.meta.assetId, stageId: '05-joints' }, task: { kind: 'stage' },
      worker: { type: 'cli', choice: { tool: 'claude', account: null, model: null, effort: null } }, seenDraftHash: documentHash((await stage.readDraft()).document)
    })
    expect(prepared.aiDraft).toBeTruthy()
    expect(prepared.prompt).toContain('rig_set_skeleton')
  })

  it('두발과 네발의 05는 뼈 목록을 쓰지 않는다', async () => {
    const { stage, ctx } = await joints('biped')
    const base = documentHash((await stage.readDraft()).document)
    await expect(callTool(ctx, 'rig_set_skeleton', { baseHash: base, reason: '게 뼈', ...CRAB })).rejects.toThrow('직접 구성 몸의 관절 단계에서만')
  })
})
