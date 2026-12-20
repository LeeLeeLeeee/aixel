import { describe, expect, it } from 'vitest'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { confirmStage, createCharacter, openStage, setAssetCheckSettings } from '../../src/core/stages'
import { stageContext } from '../../src/core/stages/character'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { pixelDocument } from '../../src/core/stages/pictures'
import { saveStageArtifacts, versionRef } from '../../src/core/stages/state'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { PIXEL_CHARACTER_BASE, type StageCheck, type StageTarget, type StageView } from '../../src/shared/stages'
import { DARK, RED, tempLibrary } from './helpers'

/**
 * M22 R3 pin: the whole check list a stage shows (every field of every row, the proposals, the off rows) and what it
 * means for 확정, recorded from the code before the check table moved. Each scene is one path through allStageChecks.
 */
const [, , CLEAN, TOUCH] = PIXEL_CHARACTER_BASE
const GREEN = '#22aa44'

/** A 64×64 standing figure with a stray dot at (2, 2) and one cell of a colour outside the palette at (30, 30). */
function figure(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, x === 26 ? DARK : RED)
  setPixel(image, 2, 2, RED)
  setPixel(image, 30, 30, GREEN)
  return image
}

async function character(partRig?: 'biped', mannequin = false) {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '검사 기록', request: '서 있는 사람', gameId: null, partRig, mannequin })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  return { asset, target }
}

/** What the stage screen gets from the checks: the rows, the proposals, the off rows and the 확정 state. */
function record(view: StageView) {
  return {
    state: view.state, blocked: view.blocked, confirmReason: view.confirmReason ?? null,
    checks: view.checks?.checks.map((check) => {
      if (check.id !== 'modelOverlap' || !check.pictureUrl) return check
      const picture = decodePng(Buffer.from(check.pictureUrl.replace(/^data:image\/png;base64,/, ''), 'base64'))
      return { ...check, pictureUrl: `PNG ${picture.width}×${picture.height}` }
    }) ?? null,
    proposals: view.proposals, checksOff: view.checksOff ?? null
  }
}

/** A two-part rig (body and an arm) over the figure, as a 05 joints result gives it. */
function rigJson(): RigFolderJson {
  return {
    version: 1, char: 'test', body: 'biped', canvas: [64, 64], ground_y: 59, height: 52,
    bones: [
      { name: 'root', parent: null, pivot: [31, 50], radius: 4, part: 'torso' },
      { name: 'neck', parent: 'root', pivot: [31, 14], radius: 3, part: 'torso' },
      { name: 'arm_near_up', parent: 'neck', pivot: [31, 20], radius: 2, part: 'arm_near_up' }
    ],
    ik: {},
    slots: [
      { name: 'torso', bone: 'root', part: 'torso', bones: ['root', 'neck'] },
      { name: 'arm_near_up', bone: 'arm_near_up', part: 'arm_near_up', bones: ['arm_near_up'] }
    ],
    tips: { neck: [31, 8] }, rest: null, thickness: { arm_near_up: 2 }, edits: [],
    symbols: { '.': null, '1': DARK, '2': RED }, base: 'base.png'
  }
}

const PARTS = {
  torso: { at: [26, 8] as [number, number], rows: Array.from({ length: 52 }, (_, y) => (y >= 20 && y < 30 ? '122222' : '122222222222')) },
  arm_near_up: { at: [32, 28] as [number, number], rows: Array.from({ length: 10 }, () => '222222') }
}

const row = (id: string, level: StageCheck['level'], ok: boolean, extra: Partial<StageCheck> = {}): StageCheck => ({
  id, label: id, level, ok, text: `${id} 글`, amount: '1칸', cells: [{ x: 30, y: 30 }], cellCount: 1, frameId: 'f1', candidateId: null, proposalId: null, ...extra
})

describe('M22 R3 단계 검사 기록', () => {
  it('손질: 03 결과를 이어받고, 고친 뒤에는 막는 검사를 다시 하고, 제 결과와 꺼 둔 검사를 따른다', async () => {
    const { asset, target } = await character()
    const image = await asset.blobs.put(encodePng(figure()), 'png')
    const doc = pixelDocument(64, 64, [RED, DARK, GREEN], image)
    const clean = new StageStore<PixelDocument>(asset, CLEAN)
    await clean.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    const cleanVersion = await clean.commitVersion('human')
    await saveStageArtifacts(await stageContext(target(CLEAN)), doc, {
      checks: [
        row('palette', 'block', false), row('padding', 'block', true, { cells: [], cellCount: 0, amount: '2칸' }),
        row('strayPixels', 'notice', false, { proposalId: 'p1' }), row('clusters', 'notice', false, { proposalId: 'gone' })
      ],
      proposals: [
        { id: 'p1', label: '둘레와 색이 다른 칸 · 정리 제안 있음', reason: '둘레 색', layerId: 'body', frameId: 'f1', cells: [{ x: 30, y: 30, before: GREEN, after: RED }] },
        { id: 'p2', label: '바뀐 칸', reason: '그림 밖', layerId: 'body', frameId: 'f1', cells: [{ x: 30, y: 31, before: GREEN, after: RED }] }
      ],
      skipped: [{ id: 'outlineGaps', label: '외곽선 끊김', level: 'notice' }]
    })
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await touch.createDraft(doc, 'human', { inputs: [versionRef(asset, cleanVersion)], startedFrom: null })
    expect(record(await openStage(target(TOUCH)))).toMatchSnapshot('04 inherits 03, unedited')

    // Two cells painted outside the figure: the padding check is judged again on the edited picture.
    const painted: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 0, y: 40, before: null, after: RED }, { x: 30, y: 30, before: GREEN, after: RED }] }
    await touch.saveEdit({ author: 'human', reason: '칠함', baseHash: documentHash(doc), changes: [painted] })
    expect(record(await openStage(target(TOUCH)))).toMatchSnapshot('04 inherits 03, edited')

    await saveStageArtifacts(await stageContext(target(TOUCH)), (await touch.readDraft()).document, {
      checks: [row('body', 'block', true, { cells: [] }), row('palette', 'block', true, { cells: [], cellCount: 0 })], proposals: []
    })
    expect(record(await openStage(target(TOUCH)))).toMatchSnapshot('04 own checks')

    await setAssetCheckSettings(target(TOUCH), ['stray', 'clusters'])
    expect(record(await openStage(target(TOUCH)))).toMatchSnapshot('04 own checks, 떨어진 점 and 색 덩어리 off')
  })

  it('컷이 여럿인 작업본은 팔레트와 떨어진 점을 컷마다 동작 이름과 번호로 적는다', async () => {
    const { asset, target } = await character()
    const one = await asset.blobs.put(encodePng(figure()), 'png')
    const two = await asset.blobs.put(encodePng(blankImage(64, 64)), 'png')
    const doc: PixelDocument = {
      ...pixelDocument(64, 64, [RED, DARK]),
      frames: [{ id: 'f1', durationMs: 100 }, { id: 'f2', durationMs: 100 }, { id: 'f3', durationMs: 100 }],
      tags: [{ name: '걷기', from: 'f2', to: 'f3', direction: 'forward', repeat: 0 }],
      layers: [{ id: 'body', name: '기준 그림', visible: true, kind: 'pixel', cels: { f1: { image: one, x: 0, y: 0, z: 0 }, f2: { image: one, x: 0, y: 0, z: 0 }, f3: { image: two, x: 0, y: 0, z: 0 } } }]
    }
    await new StageStore<PixelDocument>(asset, TOUCH).createDraft(doc, 'human', { inputs: [], startedFrom: null })
    expect(record(await openStage(target(TOUCH)))).toMatchSnapshot('04 three cuts')
  })

  it('모형과 관절: 모형은 제 검사만, 관절은 몸 틀과 손으로 옮긴 관절 검사를 앞에 둔다', async () => {
    const { asset, target } = await character('biped', true)
    const image = await asset.blobs.put(encodePng(figure()), 'png')
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await touch.createDraft(pixelDocument(64, 64, [RED, DARK, GREEN], image), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const model = await openStage(target(MANNEQUIN_STAGE))
    expect(record(model)).toMatchSnapshot('mannequin')
    if (!model.draft) throw new Error('모형 작업본이 없습니다')
    const modelVersion = await confirmStage(target(MANNEQUIN_STAGE), model.draft.documentHash)
    const touchVersion = await touch.latestVersion()
    const mannequinVersion = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
    if (!touchVersion || !mannequinVersion || modelVersion.state !== 'confirmed') throw new Error('04와 모형 판이 없습니다')
    const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    const rigDoc: PixelDocument = { ...pixelDocument(64, 64, [RED, DARK, GREEN]), layers: [layer] }
    const joints = new StageStore<PixelDocument>(asset, '05-joints')
    await joints.createDraft(rigDoc, 'tool:test', { inputs: [versionRef(asset, mannequinVersion), versionRef(asset, touchVersion)], startedFrom: null })
    expect(record(await openStage(target('05-joints')))).toMatchSnapshot('05 joints moved by hand')
    await saveStageArtifacts(await stageContext(target('05-joints')), rigDoc, {
      checks: [row('rigBody', 'block', true, { cells: [] }), row('jointsInside', 'block', true, { cells: [] })], proposals: []
    })
    expect(record(await openStage(target('05-joints')))).toMatchSnapshot('05 joints judged')

    // 06 parts puts the 04 picture back cell for cell; this rig misses some cells, and its crumbs are not judged yet.
    const jointsVersion = await joints.commitVersion('human', [versionRef(asset, mannequinVersion), versionRef(asset, touchVersion)])
    await new StageStore<PixelDocument>(asset, '06-parts').createDraft(rigDoc, 'tool:test', { inputs: [versionRef(asset, jointsVersion)], startedFrom: null })
    expect(record(await openStage(target('06-parts')))).toMatchSnapshot('06 parts')
  })
})
