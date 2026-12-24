import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import type { BlobRef } from '../../src/core/blobs'
import { openAsset, saveAssetGoal, saveAssetMeta } from '../../src/core/asset'
import { characterPaletteFix } from '../../src/core/characterPaletteFix'
import { takeUnderlay } from '../../src/core/underlay'
import { writeExportBundle } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import { libraryPaths } from '../../src/core/library'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { assetGameState, exportedAs, readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { summarizeAssets } from '../../src/core/summary'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'
import { confirmStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { propCanvas } from '../../src/shared/kinds'
import type { HeldArm } from '../../src/shared/heldArm'
import { gwFile, requirePrereqs } from '../testPrereqs'

async function paletteFixView(...args: Parameters<typeof characterPaletteFix>) {
  const result = await characterPaletteFix(...args)
  if (!('view' in result) || !result.view) throw new Error('missing palette fix view')
  return { view: result.view, editId: result.editId }
}

async function confirmedAsset(palette = [DARK, RED]) {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '생쥐', palette })
  return { lib, assetId, png }
}

describe('export bundle', () => {
  it('refuses to export before a person confirms a version', async () => {
    const { lib, assetId } = await confirmedAsset()
    await expect(writeExportBundle(lib, assetId)).rejects.toThrow('확정한 판이 없어')
  })

  it('writes export.json, asset.json and 기준그림.png with matching hashes', async () => {
    const { lib, assetId, png } = await confirmedAsset()
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
    const { dir, exportJson } = await writeExportBundle(lib, assetId)
    expect(dir).toBe(libraryPaths.export(lib.root, assetId))
    expect((await readdir(dir)).sort()).toEqual(['asset.json', 'export.json', '기준그림.png'].sort())

    const onDisk = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8')) as typeof exportJson
    expect(onDisk).toEqual(exportJson)
    expect(onDisk).toMatchObject({ version: 2, libraryId: lib.info.libraryId, assetId, exportVersion: 1, kind: 'character', name: '생쥐', profile: null })
    // B13: a character without a saved goal and without a body or a moving motion stands; no shadow was baked.
    expect(onDisk.goal).toBe('stand')
    expect(onDisk).not.toHaveProperty('shadow')
    expect(new Date(onDisk.exportedAt).toISOString()).toBe(onDisk.exportedAt)
    expect(onDisk.rig).toEqual({ body: null, weaponPart: false, hasPartRig: false })
    expect(Object.keys(onDisk.motions)).toEqual(['기준그림'])
    expect(onDisk.motions['기준그림'].motionId).toMatch(/^[0-9a-f-]{36}$/)
    for (const [path, hash] of Object.entries(onDisk.files)) expect(sha256(await readFile(join(dir, path)))).toBe(hash)
    expect(Object.keys(onDisk.files).sort()).toEqual(['asset.json', '기준그림.png'])

    const assetJson = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8')) as Record<string, unknown>
    expect(assetJson).toEqual({
      version: 1,
      kind: 'character',
      motions: { 기준그림: { frameWidth: 6, frameHeight: 4, frameCount: 1 } },
      palette: { file: null, colors: [DARK, RED] }
    })
    // The exported picture has the same pixels as the imported one.
    const source = decodePng(await readFile(png))
    const out = decodePng(await readFile(join(dir, '기준그림.png')))
    expect(out.width).toBe(6)
    for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) expect(pixelAt(out, x, y)).toBe(pixelAt(source, x, y))
  })

  it('does not include a visible underlay in the confirmed image or the game bundle', async () => {
    const { lib, assetId, png } = await confirmedAsset()
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const draft = await stage.readDraft()
    const reference = blankImage(6, 4)
    setPixel(reference, 0, 0, '#ffffff')
    await takeUnderlay({ stage, ctx: { blobs: stage.asset.blobs }, png: encodePng(reference), draftHash: documentHash(draft.document), source: '시험', runId: 'r1' })
    await stage.commitVersion('human')
    const { dir, exportJson } = await writeExportBundle(lib, assetId)
    const original = decodePng(await readFile(png))
    const exported = decodePng(await readFile(join(dir, '기준그림.png')))
    expect(exported).toEqual(original)
    expect(Object.keys(exportJson.files).sort()).toEqual(['asset.json', '기준그림.png'])
  })

  it('raises the export version and keeps the motionId; a stop before publishing leaves the old bundle', async () => {
    const { lib, assetId } = await confirmedAsset()
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
    const first = await writeExportBundle(lib, assetId)
    await expect(
      writeExportBundle(lib, assetId, {
        beforePublish: () => {
          throw new Error('앱이 꺼짐')
        }
      })
    ).rejects.toThrow('앱이 꺼짐')
    const still = JSON.parse(await readFile(join(first.dir, 'export.json'), 'utf8')) as { exportVersion: number }
    expect(still.exportVersion).toBe(1)
    expect((await readdir(libraryPaths.exports(lib.root))).filter((n) => n.startsWith('.'))).toEqual([])

    const second = await writeExportBundle(lib, assetId)
    expect(second.exportJson.exportVersion).toBe(2)
    expect(second.exportJson.motions['기준그림'].motionId).toBe(first.exportJson.motions['기준그림'].motionId)
  })
})

async function exportTaggedRig(rig: (image: BlobRef) => RigPartLayer, heldArm?: HeldArm,
  checkPreview?: (preview: Awaited<ReturnType<typeof readExportPreview>>) => void) {
  const { lib, assetId } = await confirmedAsset()
  const asset = await openAsset(lib, assetId)
  if (heldArm) {
    asset.meta.heldArm = heldArm
    await saveAssetMeta(asset)
  }
  const stage = new StageStore<PixelDocument>(asset, '04-touch')
  const draft = await stage.readDraft()
  const doc = structuredClone(draft.document)
  const tile = blankImage(2, 2)
  setPixel(tile, 0, 0, DARK)
  setPixel(tile, 1, 0, RED)
  setPixel(tile, 1, 1, RED)
  doc.frames = [{ id: 'one', durationMs: 100 }, { id: 'two', durationMs: 120 }, { id: 'three', durationMs: 140 }]
  doc.tags = [{ name: 'attack', from: 'one', to: 'three', repeat: 1, direction: 'forward' }]
  doc.layers = [rig(await asset.blobs.put(encodePng(tile), 'png'))]
  await stage.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, draft)
  await stage.commitVersion('human')
  if (checkPreview) checkPreview(await readExportPreview(lib, assetId))
  const result = await writeExportBundle(lib, assetId)
  const assetJson = await readFile(join(result.dir, 'asset.json'))
  expect(result.exportJson.files['asset.json']).toBe(sha256(assetJson))
  expect(Object.keys(result.exportJson.files).sort()).toEqual(['asset.json', 'attack.png', '기준그림.png'])
  return JSON.parse(assetJson.toString('utf8')).motions
}

describe('rig positions in an export bundle', () => {
  it('uses the placed weapon grip and tip, names the weapon part, keeps cut order and clips part bounds', async () => {
    const motions = await exportTaggedRig((image) => ({
      id: 'rig', kind: 'rig-part', visible: true, name: '부위',
      parts: [
        { id: 'weapon', name: '검', parent: 'torso', pivot: { x: 2, y: 2 }, anchor: { x: 2, y: 2 }, role: 'equip' },
        { id: 'torso', name: '몸통', parent: null, pivot: { x: 2, y: 2 }, anchor: { x: 2, y: 2 } },
        { id: 'hand_near', name: '가까운 손', parent: 'torso', pivot: { x: 2, y: 2 }, anchor: { x: 2, y: 2 } }
      ],
      shapes: [
        { id: 'weapon.turn', partId: 'weapon', name: '돌린 검', image, pivot: { x: 1, y: 1 }, angle: 90 },
        { id: 'torso.base', partId: 'torso', name: '몸통', image },
        { id: 'hand.base', partId: 'hand_near', name: '손', image, pivot: { x: 0, y: 1 } }
      ],
      skeleton: {
        body: 'biped', height: 4, groundY: 3, ik: {}, rest: null,
        bones: [{ id: 'weapon', parent: null, pivot: { x: 2, y: 2 }, radius: 1, partId: 'weapon' }],
        tips: { weapon: { x: 4, y: 2 } }
      },
      frames: {
        one: [{ partId: 'weapon', shapeId: 'weapon.turn', x: 3, y: 1, z: 0, swap: {} },
          { partId: 'torso', shapeId: 'torso.base', x: 2, y: 1, z: 0, swap: {} }],
        two: [{ partId: 'weapon', shapeId: 'weapon.turn', x: 5, y: 2, z: 2, swap: {} }],
        three: [{ partId: 'hand_near', shapeId: 'hand.base', x: 1, y: 0, z: 0, swap: {} }]
      }
    }), 'right', preview => {
      expect(preview.blockers).toEqual([])
      expect(preview.rows.filter(row => row.sideUnknown).map(row => row.name)).toEqual(['기준그림', 'attack'])
    })
    expect(motions.attack.hand).toEqual({ version: 1, source: 'rig', hands: {}, sideUnknown: [true, false, true], frames: [
      { at: [4, 2], pose: 'raised', layer: 'back' }, null, { at: [1, 1], pose: 'held', layer: 'front' }
    ] })
    // W56b: the weapon part is named; a cut whose weapon end lies off the 6×4 cut leaves that end out.
    expect(motions.attack.partRig).toEqual({
      version: 1, groundY: 3, weapon: { partId: 'weapon', tipId: 'weapon' }, frames: [
        { parts: [
          { id: 'weapon', name: '검', box: { x: 3, y: 1, width: 2, height: 2 }, pivot: [4, 2], tips: { weapon: [4, 0] } },
          { id: 'torso', name: '몸통', box: { x: 2, y: 1, width: 2, height: 2 } }
        ] },
        { parts: [{ id: 'weapon', name: '검', box: { x: 5, y: 2, width: 1, height: 1 }, pivot: [6, 3] }] },
        { parts: [{ id: 'hand_near', name: '가까운 손', box: { x: 1, y: 0, width: 2, height: 2 }, pivot: [1, 1] }] }
      ]
    })
    expect(motions['기준그림'].hand.frames).toEqual(motions.attack.hand.frames.slice(0, 1))
    expect(motions['기준그림'].partRig.frames).toEqual(motions.attack.partRig.frames.slice(0, 1))
  })

  it.each(['hand', 'arm'] as const)('identifies a near hand by the weapon connection (%s) and fills the default cut from its IK', async connection => {
    const pivot = { x: 0, y: 0 }
    const parts = [
      { id: 'arm_near_lo', name: '앞팔', parent: null, pivot, anchor: pivot },
      { id: 'hand_near', name: '가까운 손', parent: 'arm_near_lo', pivot, anchor: pivot },
      { id: 'weapon', name: '검', parent: connection === 'hand' ? 'hand_near' : 'arm_near_lo', pivot, anchor: pivot }
    ]
    const place = (partId: string, x: number, y: number) => ({ partId, shapeId: partId, x, y, z: 0, swap: {} })
    const motions = await exportTaggedRig(image => ({
      id: 'rig', kind: 'rig-part', visible: true, name: '부위',
      parts: parts.map(part => ({ ...part, baseShape: part.id })),
      shapes: parts.map(part => ({ id: part.id, partId: part.id, name: part.name, image, pivot })),
      skeleton: {
        body: 'biped', height: 4, groundY: 3, rest: null, tips: {},
        bones: [{ id: 'arm_near_up', parent: null, partId: 'arm_near_lo', pivot, radius: 1 },
          ...parts.map(({ id, parent }) => ({ id, parent, partId: id, pivot, radius: 1 }))],
        ik: { arm_near: { bones: ['arm_near_up', 'arm_near_lo'], end: { x: 1, y: 1 }, bend: 1 } }
      },
      frames: {
        one: [place('hand_near', 2, 1)],
        two: [place('arm_near_lo', 3, 1)],
        three: [place('weapon', 4, 1)]
      }
    }), 'right')
    const expected = [[2, 1], [4, 2], [4, 1]].map(at => ({ at, pose: 'held', layer: 'front' }))
    expect(motions.attack.hand).toEqual({ version: 1, source: 'rig', frames: expected, hands: { right: expected } })
  })

  it('without a weapon part, puts the grip on the held arm\'s hand of a front view (W56b)', async () => {
    // Facing the camera both hands are `centre`; the left hand is listed first and the right one holds the item.
    const motions = await exportTaggedRig((image) => ({
      id: 'rig', kind: 'rig-part', visible: true, name: '부위',
      parts: [
        { id: 'torso', name: '몸통', parent: null, pivot: { x: 2, y: 2 }, anchor: { x: 2, y: 2 } },
        { id: 'hand_l', name: '왼 손', parent: 'torso', pivot: { x: 0, y: 0 }, anchor: { x: 0, y: 0 } },
        { id: 'hand_r', name: '오른 손', parent: 'torso', pivot: { x: 0, y: 0 }, anchor: { x: 0, y: 0 } }
      ],
      shapes: [
        { id: 'torso.base', partId: 'torso', name: '몸통', image },
        { id: 'hand_l.base', partId: 'hand_l', name: '왼 손', image, pivot: { x: 0, y: 0 } },
        { id: 'hand_r.base', partId: 'hand_r', name: '오른 손', image, pivot: { x: 0, y: 0 } }
      ],
      skeleton: {
        body: 'biped', height: 4, groundY: 3, rest: null, tips: {},
        bones: [
          { id: 'torso', parent: null, pivot: { x: 2, y: 2 }, radius: 1, partId: 'torso', side: 'centre' },
          { id: 'arm_l_up', parent: 'torso', pivot: { x: 3, y: 1 }, radius: 1, partId: 'torso', side: 'centre' },
          { id: 'arm_r_up', parent: 'torso', pivot: { x: 1, y: 1 }, radius: 1, partId: 'torso', side: 'centre' },
          { id: 'arm_l_lo', parent: 'arm_l_up', pivot: { x: 4, y: 2 }, radius: 1, partId: 'torso', side: 'centre' },
          { id: 'arm_r_lo', parent: 'arm_r_up', pivot: { x: 0, y: 2 }, radius: 1, partId: 'torso', side: 'centre' },
          { id: 'hand_l', parent: 'arm_l_lo', pivot: { x: 4, y: 3 }, radius: 1, partId: 'hand_l', side: 'centre' },
          { id: 'hand_r', parent: 'arm_r_lo', pivot: { x: 0, y: 3 }, radius: 1, partId: 'hand_r', side: 'centre' }
        ],
        ik: {
          arm_l: { bones: ['arm_l_up', 'arm_l_lo'], end: { x: 4, y: 3 }, bend: 1 },
          arm_r: { bones: ['arm_r_up', 'arm_r_lo'], end: { x: 0, y: 3 }, bend: -1 }
        }
      },
      frames: {
        one: [{ partId: 'torso', shapeId: 'torso.base', x: 2, y: 1, z: 0, swap: {} },
          { partId: 'hand_l', shapeId: 'hand_l.base', x: 4, y: 2, z: 1, swap: {} },
          { partId: 'hand_r', shapeId: 'hand_r.base', x: 0, y: 2, z: 1, swap: {} }]
      }
    }), 'right')
    expect(motions.attack.hand.frames[0]).toEqual({ at: [0, 2], pose: 'held', layer: 'front' })
    expect(motions.attack.hand.hands).toEqual({
      left: [{ at: [4, 2], pose: 'held', layer: 'front' }, null, null],
      right: [{ at: [0, 2], pose: 'held', layer: 'front' }, null, null]
    })
  })

  it.each(['right', 'both'] as const)('uses linked weapon and IK positions without losing the attack pose (%s)', async heldArm => {
    const pivot = { x: 0, y: 0 }
    const parts = [
      { id: 'arm_left_lo', name: '왼팔', parent: null, pivot, anchor: pivot, role: 'body' },
      { id: 'arm_r_lo', name: '오른팔', parent: null, pivot, anchor: pivot, role: 'body' },
      { id: 'left_hand', name: '왼손', parent: 'arm_left_lo', pivot, anchor: pivot, role: 'body' },
      { id: 'right_hand', name: '오른손', parent: 'arm_r_lo', pivot, anchor: pivot, role: 'body' },
      { id: 'weapon', name: '검', parent: 'right_hand', pivot, anchor: pivot, role: 'equip' }
    ] as const
    const place = (partId: string, x: number, y: number) => ({ partId, shapeId: partId, x, y, z: 0, swap: {} })
    const motions = await exportTaggedRig((image) => ({
      id: 'rig', kind: 'rig-part', visible: true, name: '부위',
      parts: parts.map(part => ({ ...part, baseShape: part.id })),
      shapes: parts.map(part => ({ id: part.id, partId: part.id, name: part.name, image, pivot })),
      skeleton: {
        body: 'biped', height: 4, groundY: 3, rest: null, tips: { weapon: { x: 0, y: -1 } },
        bones: [
          { id: 'arm_left_up', parent: null, partId: 'arm_left_lo', pivot, radius: 1 },
          { id: 'arm_r_up', parent: null, partId: 'arm_r_lo', pivot, radius: 1 },
          ...parts.map(({ id, parent }) => ({ id, parent, partId: id, pivot, radius: 1 }))
        ],
        ik: {
          arm_left: { bones: ['arm_left_up', 'arm_left_lo'], end: { x: 1, y: 1 }, bend: 1 },
          arm_r: { bones: ['arm_r_up', 'arm_r_lo'], end: { x: 1, y: 1 }, bend: -1 }
        }
      },
      frames: {
        one: [place('left_hand', 0, 1), place('right_hand', 3, 1), place('weapon', 4, 1)],
        two: [place('weapon', 4, 2)],
        three: [place('arm_left_lo', 0, 2), place('arm_r_lo', 4, 2)]
      }
    }), heldArm)
    const at = (x: number, y: number, pose = 'held') => ({ at: [x, y], pose, layer: 'front' })
    expect(motions.attack.hand.hands).toEqual({
      left: [at(0, 1, heldArm === 'both' ? 'raised' : 'held'), null, at(1, 3)],
      right: [at(heldArm === 'both' ? 3 : 4, 1, 'raised'), at(4, 2, 'raised'), at(5, 3)]
    })
    expect(motions.attack.hand.frames[2]).toEqual(heldArm === 'right' ? at(5, 3) : at(1, 3))
  })

  it('finds a named body hand ahead of equipment connected to the same joint', async () => {
    const pivot = { x: 0, y: 0 }
    const motions = await exportTaggedRig((image) => ({
      id: 'rig', kind: 'rig-part', visible: true, name: '부위',
      parts: [
        { id: 'glove', name: '장비', role: 'equip', parent: null, joint: 'hand_l', pivot, anchor: pivot },
        { id: 'left_hand', name: '손', role: 'body', parent: null, joint: 'hand_l', pivot, anchor: pivot }
      ],
      shapes: [
        { id: 'glove', partId: 'glove', image, name: '장비', pivot },
        { id: 'hand', partId: 'left_hand', image, name: '손', pivot }
      ],
      frames: { one: [
        { partId: 'glove', shapeId: 'glove', x: 0, y: 1, z: 0, swap: {} },
        { partId: 'left_hand', shapeId: 'hand', x: 3, y: 1, z: 0, swap: {} }
      ] }
    }))
    expect(motions.attack.hand.frames[0].at).toEqual([3, 1])
    expect(motions.attack.hand.hands).toEqual({ left: [{ at: [3, 1], pose: 'held', layer: 'front' }, null, null] })
  })

  it('exports foreleg positions without inventing a hand for a quadruped', async () => {
    const motions = await exportTaggedRig((image) => ({
      id: 'rig', kind: 'rig-part', visible: true, name: '부위',
      parts: [{ id: 'fl_l_lo', name: '앞다리', parent: null, joint: 'hand_l', anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } }],
      shapes: [{ id: 'leg', partId: 'fl_l_lo', name: '다리', image, pivot: { x: 0, y: 0 } }],
      skeleton: {
        body: 'quadruped', height: 4, groundY: 3, rest: null, tips: {},
        bones: [
          { id: 'fl_l_up', partId: 'fl_l_lo', parent: null, pivot: { x: 0, y: 0 }, radius: 1 },
          { id: 'fl_l_lo', partId: 'fl_l_lo', parent: 'fl_l_up', pivot: { x: 1, y: 1 }, radius: 1 },
          { id: 'hand_l', partId: 'fl_l_lo', parent: 'fl_l_lo', pivot: { x: 0, y: 0 }, radius: 1 }
        ],
        ik: { fl_l: { bones: ['fl_l_up', 'fl_l_lo'], end: { x: 2, y: 2 }, bend: 1 } }
      },
      frames: { one: [{ partId: 'fl_l_lo', shapeId: 'leg', x: 0, y: 2, z: 0, swap: {} }] }
    }))
    expect(motions.attack).not.toHaveProperty('hand')
    expect(motions.attack.partRig.frames).toEqual([
      { parts: [{ id: 'fl_l_lo', name: '앞다리', box: { x: 0, y: 2, width: 2, height: 2 }, pivot: [0, 2],
        tipBox: { x: 0, y: 2, width: 2, height: 2 } }] },
      { parts: [] }, { parts: [] }
    ])
  })
})

describe('W93 문틀 보내기', () => {
  const prop = {
    footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'top-down',
    light: null, exitFrame: true
  } as const
  const directed = { exitSide: 'up', exitState: 'locked', exitSet: 'stone_door' } as const

  it.each([
    ['top-down', {}],
    ['top-down', directed],
    ['side', { exitSide: 'side', exitState: 'locked', exitSet: 'side_door' }]
  ] as const)('문틀 설정을 prop.json에 저장합니다 (%s, %j)', async (view, exit) => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, name: '돌 문틀', request: '회색 돌 문틀', gameId: null,
      settings: { kind: 'prop', prop: { ...prop, view, ...exit } }
    })
    const image = blankImage(16, 16)
    setPixel(image, 8, 14, RED)
    setPixel(image, 8, 15, DARK)
    const collision = { x: 4, y: 14, width: 8, height: 2 }
    const finish = { kind: 'prop', anchor: { x: 8, y: 16 }, collision, light: null } as const
    const doc = { ...pixelDocument(16, 16, [RED, DARK], await asset.blobs.put(encodePng(image), 'png')), finish }
    const stage = new StageStore<PixelDocument>(asset, '05-prop')
    await stage.createDraft(doc, 'human')
    await stage.commitVersion('human')
    const { dir } = await writeExportBundle(lib, asset.meta.assetId)
    const value = JSON.parse(await readFile(join(dir, 'prop.json'), 'utf8'))
    expect(value).toEqual({ footprint: [1, 1], tileSize: 16, anchor: [8, 16], collision, exitFrame: true, ...exit })
    expect(JSON.parse(await readFile(join(dir, 'export.json'), 'utf8'))).not.toHaveProperty('doorSet')
  })

  it('위에서 본 문틀의 3칸 높이와 저장된 틀린 기준점을 막습니다', async () => {
    const lib = await tempLibrary()
    const options = { root: lib.root, name: '돌 문틀', request: '돌 문틀', gameId: null }
    await expect(createKindAsset({ ...options, settings: { kind: 'prop', prop: { ...prop, tileSize: 32, heightAllowance: 2 } } }))
      .rejects.toThrow('32×32px 또는 32×64px')
    const { asset } = await createKindAsset({ ...options, settings: { kind: 'prop', prop: { ...prop, tileSize: 32, heightAllowance: 1 } } })
    const image = blankImage(32, 64)
    setPixel(image, 16, 62, DARK)
    const doc = {
      ...pixelDocument(32, 64, [DARK], await asset.blobs.put(encodePng(image), 'png')),
      finish: { kind: 'prop', anchor: { x: 0, y: 0 }, collision: { x: 0, y: 32, width: 32, height: 32 }, light: null } as const
    }
    const stageId = '05-prop'
    const stage = new StageStore<PixelDocument>(asset, stageId)
    await stage.createDraft(doc, 'human')
    await expect(confirmStage({ root: lib.root, assetId: asset.meta.assetId, stageId }, documentHash(doc))).rejects.toThrow('[16, 64]')
    await stage.commitVersion('human')
    await expect(writeExportBundle(lib, asset.meta.assetId)).rejects.toThrow('[16, 64]')
  })

  it('방향만 적은 문틀과 에셋 이름 규칙에 맞지 않는 벌 이름을 막습니다', async () => {
    const { root } = await tempLibrary()
    const create = (exit: { exitSide?: 'up'; exitState?: 'locked'; exitSet?: string }) => createKindAsset({
      root, name: '돌 문틀', request: '회색 돌 문틀', gameId: null,
      settings: { kind: 'prop', prop: { ...prop, ...exit } }
    })
    await expect(create({ exitSide: 'up' })).rejects.toThrow('모두 채워 주세요')
    await expect(create({ ...directed, exitSet: 'Stone-Door' })).rejects.toThrow('벌 이름은')
  })
})

describe('게임에 보내기 (M3)', () => {
  it('warns about current room settings and still sends the confirmed prop', async () => {
    const lib = await tempLibrary()
    const gameId = 'test-game'
    const profilePath = join(libraryPaths.profiles(lib.root), `${gameId}.json`)
    const profile = {
      schemaVersion: 1, gameId, version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      palette: null, style: null, referenceHeight: null, characters: [], items: []
    }
    await writeJsonAtomic(profilePath, profile)
    const settings = { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side',
      light: null, exitFrame: false
    } } as const
    const { asset } = await createKindAsset({ root: lib.root, name: '상자', request: '상자', gameId, settings })
    const { assetId } = asset.meta
    const { width, height } = propCanvas(settings.prop)
    const image = blankImage(width, height)
    setPixel(image, 8, height - 1, RED)
    const doc: PixelDocument = {
      ...pixelDocument(width, height, [RED], await asset.blobs.put(encodePng(image), 'png')),
      finish: { kind: 'prop', anchor: { x: 8, y: height }, collision: { x: 4, y: height - 2, width: 8, height: 2 }, light: null }
    }
    const stage = new StageStore<PixelDocument>(asset, '05-prop')
    await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
    expect(await assetGameState(lib, assetId)).not.toHaveProperty('roomWarning')

    await writeJsonAtomic(profilePath, { ...profile, version: 2, view: 'top', camera: 'quarter', tileSize: { width: 32, height: 32 } })
    const state = await assetGameState(lib, assetId)
    expect(state).toMatchObject({ roomWarning: expect.stringContaining('한 칸 크기는 게임이 32px, 이 소품은 16px입니다.') })
    expect(state.roomWarning).toContain('시점은 게임이 쿼터뷰, 이 소품은 옆모습입니다.')
    expect((await summarizeAssets(lib))[0]).toMatchObject({ roomWarning: state.roomWarning })
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
  })

  it('sends the confirmed version the person saw once, refuses a stale or repeated send, and says which bundle it became', async () => {
    const { lib, assetId } = await confirmedAsset()
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('확정한 판이 없어 게임에 보낼 수 없습니다')
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    expect(await assetGameState(lib, assetId)).toEqual({ profile: null, palette: null, exported: null })

    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('1판은 이미 게임에 보냈습니다 (1번째 보냄).')
    expect(await exportedAs(stage, 1)).toBe(1)
    expect((await assetGameState(lib, assetId)).exported?.exportVersion).toBe(1)

    // A newer version confirmed after the screen was drawn is not sent in place of the one the person saw.
    await stage.commitVersion('human')
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('보내려던 사이 2판이 확정됐습니다')
    expect(await sendToGame(lib, assetId, 2)).toEqual({ version: 2, exportVersion: 2 })
    const rows = await summarizeAssets(lib)
    expect(rows[0]).toMatchObject({ exportText: '2번째 보냄', exportVersion: 2, profileText: null, profileChanged: false })
  })

  it('writes the version it was given even when a newer one is confirmed, and two writers never share an export version', async () => {
    const { lib, assetId } = await confirmedAsset()
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    await stage.commitVersion('human')
    await writeExportBundle(lib, assetId, undefined, 1)
    expect(await exportedAs(stage, 1)).toBe(1)
    expect(await exportedAs(stage, 2)).toBeNull()

    const both = await Promise.all([writeExportBundle(lib, assetId), writeExportBundle(lib, assetId)])
    expect(both.map(({ exportJson }) => exportJson.exportVersion).sort()).toEqual([2, 3])
  })

  it('counts a bundle published just before the app stopped as sent, and writes the missing mark on the next send', async () => {
    const { lib, assetId } = await confirmedAsset()
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    const stop = { afterPublish: () => { throw new Error('앱이 꺼짐') } }
    await expect(writeExportBundle(lib, assetId, stop, 1)).rejects.toThrow('앱이 꺼짐')
    await expect(access(join(stage.dir, 'exported', 'v1.json'))).rejects.toThrow()
    expect(await exportedAs(stage, 1)).toBe(1)
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow('1판은 이미 게임에 보냈습니다 (1번째 보냄).')

    await stage.commitVersion('human')
    expect(await sendToGame(lib, assetId, 2)).toEqual({ version: 2, exportVersion: 2 })
    expect(JSON.parse(await readFile(join(stage.dir, 'exported', 'v1.json'), 'utf8'))).toMatchObject({ exportVersion: 1 })
    expect((await readdir(join(stage.dir, 'exported'))).sort()).toEqual(['v1.json', 'v2.json'])
  })

  it('drops the pending note of a bundle that was never published', async () => {
    const { lib, assetId } = await confirmedAsset()
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    const stop = { beforePublish: () => { throw new Error('앱이 꺼짐') } }
    await expect(writeExportBundle(lib, assetId, stop)).rejects.toThrow('앱이 꺼짐')
    expect(await exportedAs(stage, 1)).toBeNull()
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
  })
})

const { gw } = requirePrereqs('gw', 'python')
const GW_IMPORT = gwFile(gw ?? '', 'app/src/main/assets/aixelImport.ts')
const TOO_FEW_COLORS = '그림에 쓴 색이 한 가지라 게임이 이 묶음을 받지 않습니다. 색을 하나 더 써서 다시 확정한 뒤 보내 주세요.'
const pythonPath = process.env.AIXEL_TEST_PYTHON

describe('한 색 그림 보내기 (M19e, M21 W1)', () => {
  it.skipIf(!gw)('leaves the production palette out of asset.json, and game-workbench installs the bundle', async () => {
    const lib = await tempLibrary()
    const settings = { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side',
      light: { color: 'warm', range: 'small' }, exitFrame: false
    } } as const
    const { asset } = await createKindAsset({ root: lib.root, name: '빨간 상자', request: '상자', gameId: null, settings })
    const { width, height } = propCanvas(settings.prop)
    const image = blankImage(width, height)
    for (let y = height - 8; y < height; y++) for (let x = 4; x < 12; x++) setPixel(image, x, y, RED)
    const doc: PixelDocument = {
      ...pixelDocument(width, height, [RED], await asset.blobs.put(encodePng(image), 'png')),
      finish: { kind: 'prop', anchor: { x: 8, y: height }, collision: { x: 4, y: height - 2, width: 8, height: 2 }, light: null }
    }
    const stage = new StageStore<PixelDocument>(asset, '05-prop')
    await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
    expect(await sendToGame(lib, asset.meta.assetId, 1)).toMatchObject({ exportVersion: 1 })
    const bundle = join(lib.root, 'exports', asset.meta.assetId)
    expect(JSON.parse(await readFile(join(bundle, 'asset.json'), 'utf8'))).toEqual({ version: 1, kind: 'prop' })

    const { importAixelBundle } = await import(/* @vite-ignore */ GW_IMPORT) as {
      importAixelBundle: (dir: string, game: string) => Promise<{ status: string }>
    }
    const game = await mkdtemp(join(tmpdir(), 'aixel-m19e-game-'))
    await writeFile(join(game, 'project.godot'), '[application]\nconfig/name="m19e"\n')
    try {
      expect((await importAixelBundle(bundle, game)).status).toBe('installed')
    } finally {
      await rm(game, { recursive: true, force: true })
    }
  })

  it('sends a held item with two colours and refuses a one-colour revision without replacing the bundle', async () => {
    const lib = await tempLibrary()
    const settings = { kind: 'item', item: { size: 16, held: true, madeFor: null } } as const
    const { asset } = await createKindAsset({ root: lib.root, name: '빨간 막대', request: '막대', gameId: null, settings })
    const image = blankImage(16, 16)
    for (let y = 2; y < 14; y++) setPixel(image, 8, y, RED)
    setPixel(image, 8, 2, DARK)
    const doc: PixelDocument = {
      ...pixelDocument(16, 16, [DARK, RED], await asset.blobs.put(encodePng(image), 'png')),
      finish: { kind: 'item', grip: { x: 8, y: 12 }, hold: { hand: 'left', layer: 'back' } }
    }
    const stage = new StageStore<PixelDocument>(asset, '05-item')
    await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
    const { assetId } = asset.meta
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
    const dir = libraryPaths.export(lib.root, assetId)
    const original = await readFile(join(dir, 'export.json'), 'utf8')
    expect(JSON.parse(await readFile(join(dir, 'item.json'), 'utf8')).hold).toEqual({ hand: 'left', layer: 'back' })
    const json = JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8'))
    expect(json.palette).toEqual({ file: null, colors: [DARK, RED] })

    setPixel(image, 8, 2, RED)
    const monochrome = { ...pixelDocument(16, 16, [RED], await asset.blobs.put(encodePng(image), 'png')), finish: doc.finish }
    await stage.replaceDraft(monochrome, 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
    await stage.commitVersion('human')
    await expect(sendToGame(lib, assetId, 2)).rejects.toThrow(TOO_FEW_COLORS)
    expect(await readFile(join(dir, 'export.json'), 'utf8')).toBe(original)
    expect(await exportedAs(stage, 2)).toBeNull()
  })

  it('refuses to send a one-colour effect with two cuts', async () => {
    const gameId = 'test-game'
    const lib = await tempLibrary(gameId)
    const { asset } = await createKindAsset({ root: lib.root, name: '섬광', request: '빛이 번쩍인다', gameId,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 2, durationMs: 100, loop: true } } })
    const image = blankImage(16, 16)
    setPixel(image, 8, 8, RED)
    const doc = pixelDocument(16, 16, [RED], await asset.blobs.put(encodePng(image), 'png'))
    const [layer] = doc.layers
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
    layer.cels.f2 = { ...layer.cels.f1, x: 1 }
    doc.frames.push({ id: 'f2', durationMs: 100 })
    doc.finish = { kind: 'effect', anchor: { x: 8, y: 8 }, loop: true }
    const stage = new StageStore<PixelDocument>(asset, '05-effect')
    await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
    const { assetId } = asset.meta
    await expect(sendToGame(lib, assetId, 1)).rejects.toThrow(TOO_FEW_COLORS)
    await expect(access(libraryPaths.export(lib.root, assetId))).rejects.toThrow()
    expect(await exportedAs(stage, 1)).toBeNull()
  })

  it.skipIf(!pythonPath)('sends a one-colour material without a palette', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({ root: lib.root, name: '한 색 바닥', request: '붉은 바닥', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
    const image = blankImage(16, 16)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, RED)
    const doc = pixelDocument(16, 16, [RED], await asset.blobs.put(encodePng(image), 'png'))
    doc.finish = { kind: 'material', route: 'drafts', swatch: null }
    const stage = new StageStore<PixelDocument>(asset, '05-material')
    await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await stage.commitVersion('human')
    const { assetId } = asset.meta
    expect(await sendToGame(lib, assetId, 1, { pythonPath })).toEqual({ version: 1, exportVersion: 1 })
    const dir = libraryPaths.export(lib.root, assetId)
    expect(JSON.parse(await readFile(join(dir, 'asset.json'), 'utf8'))).toEqual({ version: 1, kind: 'material' })
  })
})

describe.each(['side', 'top-down', 'quarter'] as const)('game-specific character exports (%s)', (camera) => {
  async function setup() {
    const { lib, assetId } = await confirmedAsset([DARK, RED, '#00ff00'])
    const profile = (gameId: string, overrides = {}) => writeJsonAtomic(join(lib.root, 'profiles', gameId + '.json'), {
      schemaVersion: 1, gameId, version: 1, camera, view: camera === 'side' ? 'side' : 'top',
      tileSize: null, palette: [DARK, RED], referenceHeight: 5, characters: [], items: [], ...overrides
    })
    await profile('A', { referenceHeight: 48, tileSize: { width: 32, height: 32 } })
    await profile('B', { referenceHeight: 32, tileSize: { width: 16, height: 16 } })
    const asset = await openAsset(lib, assetId)
    asset.meta.profile = { gameId: 'A', version: 1 }
    await saveAssetMeta(asset)
    const stage = new StageStore(asset, '04-touch')
    await stage.commitVersion('human')
    return { lib, assetId, stage, profile }
  }

  it('움직이려고 만든, 걷는 캐릭터는 Workbench의 주인공 규칙과 같은 정수배를 말한다', async () => {
    const { lib, assetId, stage } = await setup()
    const draft = await stage.readDraft()
    const doc = structuredClone(draft.document) as PixelDocument
    doc.tags = [{ name: '걷기', from: doc.frames[0].id, to: doc.frames[0].id, repeat: 1, direction: 'forward' }]
    await stage.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, draft)
    await stage.commitVersion('human')
    // 그림 키는 2px이다: 32 / 2. 만들 때 기준 키 48px로 나눈 0.6667배가 아니다.
    expect((await readExportPreview(lib, assetId, 'B')).scaleNote).toBe('처음 가져올 때 표시 배율 제안 16배')
    await saveAssetGoal((await openAsset(lib, assetId)).dir, 'stand')
    expect((await readExportPreview(lib, assetId, 'B')).scaleNote).toContain('0.6667')
  })

  it('keeps A, B and legacy independent through a crash and resumes A by default', async () => {
    const { lib, assetId, stage } = await setup()
    const legacy = await writeExportBundle(lib, assetId)
    const preview = await readExportPreview(lib, assetId, 'A')
    expect(preview.history).toEqual([])
    expect(preview.scaleNote).toContain('1배')
    expect(preview.scaleNote).not.toContain('정수배')
    const destination = await readExportPreview(lib, assetId, 'B')
    expect(destination.scaleNote).toContain('0.6667')
    expect(destination.scaleNote).toContain('정수배')
    const a = await writeExportBundle(lib, assetId, { exportGameId: 'A', expectedVersions: preview.expectedVersions })
    expect(a.dir).toBe(join(lib.root, 'exports-by-game', 'A', assetId))
    expect(a.exportJson).toMatchObject({ targetProfile: { gameId: 'A' }, creationHeight: 48, exportVersion: 2, files: legacy.exportJson.files })
    await expect(writeExportBundle(lib, assetId, { exportGameId: 'B', afterPublish: () => { throw Error('quit') } })).rejects.toThrow('quit')
    const b = await readExportPreview(lib, assetId, 'B')
    expect(b.history).toMatchObject([{ exportVersion: 3, stages: [{ stageId: '04-touch', version: 1 }] }])
    expect((await readExportPreview(lib, assetId)).history).toMatchObject([{ exportVersion: 2 }])
    await expect(sendToGame(lib, assetId, 1, { exportGameId: 'A' })).rejects.toThrow(/이미/)
    await stage.commitVersion('human')
    expect((await sendToGame(lib, assetId, 2)).exportVersion).toBe(4)
    expect((await readExportPreview(lib, assetId, 'A')).history.map(h => h.exportVersion)).toEqual([4, 2])
    expect((await readExportPreview(lib, assetId, 'B')).history).toEqual(b.history)
    const saved = JSON.parse(await readFile(join(stage.asset.dir, 'sent-to-games', 'B', 'v3.json'), 'utf8'))
    expect(saved).toMatchObject({ targetProfile: { gameId: 'B', version: 1 }, bundleHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      stages: [{ documentHash: (await stage.readVersion(1)).documentHash }] })
    expect(JSON.parse(await readFile(join(lib.root, 'exports-by-game', 'B', assetId, 'export.json'), 'utf8'))).toMatchObject({
      profile: { gameId: 'A' }, targetProfile: { gameId: 'B' }, files: legacy.exportJson.files, exportVersion: 3
    })
    expect(JSON.parse(await readFile(join(legacy.dir, 'export.json'), 'utf8'))).toEqual(legacy.exportJson)
  })

  it('does not reuse a published number even when its pending note is missing', async () => {
    const { lib, assetId, stage } = await setup()
    await writeExportBundle(lib, assetId)
    await expect(writeExportBundle(lib, assetId, { exportGameId: 'B', afterPublish: () => { throw Error('quit') } })).rejects.toThrow('quit')
    await rm(join(stage.dir, 'exported', 'pending.json'))
    expect((await sendToGame(lib, assetId, 1, { exportGameId: 'A' })).exportVersion).toBe(3)
  })

  it('does not guess which camera an older top view meant', async () => {
    const { lib, assetId, profile } = await setup()
    await profile('A', { camera: undefined, view: 'top' })
    await profile('B', { camera: 'top-down', view: 'top' })
    await expect(sendToGame(lib, assetId, 1, { exportGameId: 'B' })).rejects.toThrow('시점 미확인')
    await profile('A', { camera: 'top-down', view: 'top' })
    await profile('B', { camera: undefined, view: 'top' })
    await expect(sendToGame(lib, assetId, 1, { exportGameId: 'B' })).rejects.toThrow('시점 미확인')
  })

  it('checks only the colours used after the outline is applied', async () => {
    const { lib, assetId, stage, profile } = await setup()
    expect((await readExportPreview(lib, assetId, 'B')).blockers).toEqual([])
    stage.asset.meta.finish = { outline: { neighbors: 4, color: '#00ff00' }, shade: false, antialias: false }
    await saveAssetMeta(stage.asset)
    await expect(sendToGame(lib, assetId, 1, { exportGameId: 'B' })).rejects.toThrow('#00ff00')
    await profile('B', { palette: [] })
    await expect(sendToGame(lib, assetId, 1, { exportGameId: 'B' })).rejects.toThrow('팔레트')
    await profile('B', { palette: null })
    expect((await sendToGame(lib, assetId, 1, { exportGameId: 'B' })).exportVersion).toBe(1)
  })

  it('maps a tagged motion to its own cut numbers and changes just the chosen cuts in one edit', async () => {
    const { lib, assetId, stage, profile } = await setup()
    const draft = await stage.readDraft()
    const doc = structuredClone(draft.document) as PixelDocument
    const base = doc.frames[0].id
    const layer = doc.layers.find(layer => layer.kind === 'pixel')
    if (!layer) throw new Error('missing layer')
    for (const id of ['hit-a', 'hit-b', 'hit-c']) {
      doc.frames.push({ id, durationMs: 100 })
      layer.cels[id] = structuredClone(layer.cels[base])
    }
    doc.tags = [{ name: '공격', from: 'hit-a', to: 'hit-c', repeat: 1, direction: 'forward' }]
    await stage.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, draft)
    await stage.commitVersion('human')
    await profile('B', { palette: [DARK, '#00ff00'] })
    const problem = (await readExportPreview(lib, assetId, 'B')).paletteIssues?.find(row => row.path === '공격.png')
    expect(problem).toMatchObject({ pixels: 3, cuts: [1, 2, 3].map(number => ({ number, pixels: 1 })) })

    const target = { root: lib.root, assetId, gameId: 'B', path: '공격.png', color: RED }
    const opened = await paletteFixView(target, { kind: 'open' })
    const { revision, draftHash } = opened.view
    const applied = await paletteFixView(target, { kind: 'apply', revision, draftHash, cuts: [1, 3], replacement: '#00ff00' })
    if (!applied.editId) throw new Error('missing edit')
    const edited = (await stage.readDraft()).document as PixelDocument
    expect(edited.frames).toEqual(doc.frames)
    const changed = edited.layers.find(layer => layer.kind === 'pixel')!
    expect(changed.cels[base]).toEqual(layer.cels[base])
    expect(changed.cels['hit-b']).toEqual(layer.cels['hit-b'])
    expect(changed.cels['hit-a'].image).not.toEqual(layer.cels['hit-a'].image)
    expect(changed.cels['hit-c'].image).toEqual(changed.cels['hit-a'].image)
    const undone = await paletteFixView(target, { kind: 'undo', revision, draftHash: applied.view.draftHash, editId: applied.editId })
    expect(undone.view?.draftHash).toBe(draftHash)
  })

  it('counts and changes a confirmed direction in its own draft', async () => {
    const { lib, assetId, stage, profile } = await setup()
    const pinned = (await stage.latestVersion())!
    const doc = structuredClone(pinned.document) as PixelDocument
    const set = camera === 'quarter' ? camera : 'top-down'
    const [base, other] = set === 'quarter' ? ['se', 'ne'] as const : ['e', 's'] as const
    doc.directions = { set, base, drawn: { [other]: doc.frames[0].id }, flip: {} }
    stage.asset.meta.directionSet = set
    await saveAssetMeta(stage.asset)
    const turns = new StageStore(stage.asset, '07-directions')
    await turns.createDraft(doc, 'human', { inputs: [{ assetId, stageId: '04-touch', version: pinned.version, hash: pinned.documentHash }], startedFrom: null })
    await turns.commitVersion('human')
    await profile('B', { palette: [DARK, '#00ff00'] })
    const path = '기준그림-' + other + '.png'
    expect((await readExportPreview(lib, assetId, 'B')).paletteIssues?.find(row => row.path === path)).toMatchObject({
      label: expect.stringContaining('방향 그림'), pixels: 1, cuts: [{ number: 1, pixels: 1 }]
    })
    const target = { root: lib.root, assetId, gameId: 'B', path, color: RED }
    const opened = await paletteFixView(target, { kind: 'open' })
    const { revision, draftHash } = opened.view
    const applied = await paletteFixView(target, { kind: 'apply', revision, draftHash, cuts: [1], replacement: '#00ff00' })
    expect(applied.view?.cuts[0].after).toBeTruthy()
    expect(documentHash((await stage.readDraft()).document)).toBe(pinned.documentHash)
    expect(documentHash((await turns.readDraft()).document)).toBe(applied.view?.draftHash)
    if (!applied.editId) throw new Error('missing edit')
    expect(await characterPaletteFix(target, { kind: 'confirm', revision, editId: applied.editId, draftHash: applied.view.draftHash })).toEqual({ version: 2 })
    expect((await readExportPreview(lib, assetId, 'B')).paletteIssues?.some(row => row.path === path)).toBe(false)

    // The base picture of a character with directions: said before the change, as 07 then has to be confirmed again.
    const baseTarget = { ...target, path: '기준그림.png' }
    expect((await paletteFixView(baseTarget, { kind: 'open' })).view.note).toContain('방향 그림을 새 기준으로 다시 확정')
  })

  it('fixes a base picture in one draft edit and preserves the original confirmed and published pictures', async () => {
    const { lib, assetId, stage, profile } = await setup()
    const original = await writeExportBundle(lib, assetId, { exportGameId: 'B' })
    const replacement = '#625552'
    await profile('B', { version: 2, palette: [DARK, replacement] })
    const preview = await readExportPreview(lib, assetId, 'B')
    expect(preview.paletteIssues).toEqual([{
      path: '기준그림.png', label: '기준 그림', color: RED, pixels: 1, cuts: [{ number: 1, pixels: 1 }], canEdit: true
    }])
    expect((await readExportPreview(lib, assetId, 'A')).paletteIssues).toBeUndefined()

    const target = { root: lib.root, assetId, gameId: 'B', path: '기준그림.png', color: RED }
    const before = await stage.readDraft()
    const opened = await paletteFixView(target, { kind: 'open' })
    expect(opened.view.cuts[0].cells).toEqual([16])
    const action = { revision: opened.view.revision, draftHash: opened.view.draftHash, cuts: [1], replacement }
    const visual = await paletteFixView(target, { kind: 'preview', ...action })
    expect(visual.view?.cuts[0].after).toMatch(/^data:image\/png/)
    expect(await stage.readDraft()).toEqual(before)
    await profile('B', { version: 3, palette: [DARK, replacement] })
    await expect(characterPaletteFix(target, { kind: 'apply', ...action })).rejects.toThrow('바뀌었습니다')
    await profile('B', { version: 2, palette: [DARK, replacement] })

    const applied = await paletteFixView(target, { kind: 'apply', ...action })
    if (!applied.editId) throw new Error('missing edit')
    const edit = { revision: action.revision, editId: applied.editId }
    expect((await stage.readDraft()).history.done).toEqual([...before.history.done, edit.editId])
    expect((await readExportPreview(lib, assetId, 'B')).paletteIssues).toEqual(preview.paletteIssues)
    const undone = await paletteFixView(target, { kind: 'undo', ...edit, draftHash: applied.view.draftHash })
    expect(undone.view?.draftHash).toBe(action.draftHash)
    const redone = await paletteFixView(target, { kind: 'redo', ...edit, draftHash: action.draftHash })
    expect(redone.view?.draftHash).toBe(applied.view.draftHash)
    expect(await characterPaletteFix(target, { kind: 'confirm', ...edit, draftHash: applied.view.draftHash })).toEqual({ version: 2 })
    expect((await readExportPreview(lib, assetId, 'B')).paletteIssues).toBeUndefined()
    const fixed = await writeExportBundle(lib, assetId, { exportGameId: 'B' })
    expect(fixed.exportJson.exportVersion).toBe(2)
    expect(fixed.exportJson.motions['기준그림'].motionId).toBe(original.exportJson.motions['기준그림'].motionId)
    expect(pixelAt(decodePng(await readFile(join(fixed.dir, '기준그림.png'))), 4, 2)).toBe(replacement)
    expect((await stage.readVersion(1)).document).toEqual(before.document)
  })

  it('checks the actual colours, camera and target profile again at publication', async () => {
    const { lib, assetId, profile } = await setup()
    const { expectedVersions } = await readExportPreview(lib, assetId, 'B')
    const targetCamera = camera === 'side' ? 'quarter' : 'side'
    await profile('B', { camera: targetCamera })
    expect(await readExportPreview(lib, assetId, 'B')).toMatchObject({
      blockers: [], viewpointNote: expect.stringContaining('시점'), expectedVersions: { sourceCamera: camera, targetCamera }
    })
    const sent = await sendToGame(lib, assetId, 1, { exportGameId: 'B' })
    expect(sent.exportVersion).toBe(1)
    await expect(readFile(join(lib.root, 'exports-by-game', 'B', assetId, 'export.json'), 'utf8').then(JSON.parse))
      .resolves.toMatchObject({ sourceCamera: camera, targetCamera })
    await profile('B', { palette: [DARK] })
    await expect(sendToGame(lib, assetId, 1, { exportGameId: 'B' })).rejects.toThrow('팔레트')
    await profile('B', { version: 2 })
    await expect(sendToGame(lib, assetId, 1, { exportGameId: 'B', expectedVersions })).rejects.toThrow('바뀌었')
    await expect(writeExportBundle(lib, assetId, { exportGameId: 'B', beforePublish: () => profile('B', { version: 3 }) })).rejects.toThrow('바뀌었')
    await expect(sendToGame(lib, assetId, 1, { exportGameId: '../B' })).rejects.toThrow('게임')
  })
})
