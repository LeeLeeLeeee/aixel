import { readPoseTouch } from './taskInputs'
import type { StageCheck } from '../../shared/stages'
import type { PixelDocument } from '../methods/pixel/document'
import { decodePng, type Rgba } from '../png'
import { documentHash, type InputRef, type PoseDraftInputs } from '../stage'
import { DIRECTIONS_STAGE, PART_REACH_CHECK, partsStageDirection, type Direction } from '../../shared/rig'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { JOINTS, PARTS, TOUCH, type StageContext } from './character'
import { drawnPicture, flipNotice } from './directionParts'
import type { KindArtifacts } from './kinds'
import { body, changedCells } from './pictures'
import { rigLookChecks } from './rigLook'
import { weaponCheck, weaponFacts, weaponInputs } from './rigWeapon'
import { brokenPartsCheck, modelJointsCheck, modelOverlapCheck, rigBodyCheck, rigCheck, rigLayer } from './rigStages'
import { isTileKindStage, readPinned, store } from './state'
import { TILESET_MOTION_STAGE } from '../../shared/tileKinds'
import { PROP_STATES_STAGE } from '../../shared/kinds'
import { propStateChecks } from './propStates'
import { bodyPartNames, stageBody } from '../../shared/bodyWords'

/** What a stage's saved checks file gives the checks worked out here: its rows, and for a tile kind the finish it judged. */
export interface SavedChecks {
  checks: StageCheck[]
  kind?: KindArtifacts
}

/**
 * What one stage adds to the rows every pixel stage gets (팔레트 and 떨어진 점 per cut, then the finishing checks).
 * The order is the order of the rows on the stage screen.
 */
export interface StageCheckRule {
  /** A saved row this stage works out again from the documents; the saved copy is left out. */
  redo?: string
  /** Rows before 팔레트. `own`: the saved checks were judged on this very draft. */
  before?: (ctx: StageContext, doc: PixelDocument, inputs: InputRef[], saved: SavedChecks, own: boolean, pose?: PoseDraftInputs) => Promise<StageCheck[]>
  /** Rows after 떨어진 점. */
  after?: (ctx: StageContext, doc: PixelDocument, saved: SavedChecks) => Promise<StageCheck[]>
}

const NO_RULE: StageCheckRule = {}
const PROP_STATES_RULE: StageCheckRule = { before: (ctx, doc, inputs) => propStateChecks(ctx.asset, doc, inputs) }

/** The rule of `stageId`; a stage that adds nothing gets an empty one. */
export function stageCheckRule(stageId: string): StageCheckRule {
  if (stageId === JOINTS) return JOINTS_RULE
  if (stageId === PARTS) return PARTS_RULE
  const direction = partsStageDirection(stageId)
  if (direction) return directionPartsRule(direction)
  if (stageId === DIRECTIONS_STAGE) return DIRECTIONS_RULE
  if (stageId === TOUCH) return TOUCH_RULE
  if (stageId === TILESET_MOTION_STAGE) return TILE_MOTION_RULE
  if (stageId === PROP_STATES_STAGE) return PROP_STATES_RULE
  if (isTileKindStage(stageId)) return TILE_KIND_RULE
  return NO_RULE
}

const JOINTS_RULE: StageCheckRule = {
  redo: 'rigBody',
  async before(ctx, doc, inputs, _saved, own, pose) {
    const checks = [rigBodyCheck(ctx, doc)]
    // Joints moved by hand have no 05 checks under their hash yet: say so, block, and open 다시 검사 (흠 17).
    if (!own && rigLayer(doc)) checks.push({
      ...rigCheck('jointsChecked', false, '손으로 옮긴 관절은 아직 검사하지 않았습니다. 다시 검사로 그림 밖 관절과 뼈 위치를 확인해 주세요.', 'block'),
      amount: '다시 검사 필요'
    })
    const skeleton = rigLayer(doc)?.skeleton
    if (!skeleton) return checks
    const { fit, picture } = await weaponInputs(ctx, inputs, pose)
    if (fit) {
      checks.push(modelJointsCheck(skeleton, fit))
      if (picture) checks.push(modelOverlapCheck(fit, picture, doc.frames[0].id, skeleton))
    }
    const weapon = weaponCheck(await weaponFacts(ctx.asset, fit, picture, skeleton), skeleton)
    return weapon ? [...checks, weapon] : checks
  }
}

const PARTS_RULE: StageCheckRule = {
  redo: 'recompose',
  async before(ctx, doc, inputs, saved, _own, pose) {
    const joints = !pose && inputs.find(({ stageId }) => stageId === JOINTS)
    const touch = joints && (await readPinned(ctx.asset, joints)).inputs.find(({ stageId }) => stageId === TOUCH)
    const setup = pose ? (await readPoseTouch(ctx.asset, pose).catch(() => null))?.document
      : touch ? (await readPinned(ctx.asset, touch)).document : null
    const picture = setup ? await body(ctx.asset, setup) : null
    const layer = rigLayer(doc)
    const frameId = doc.frames[0].id
    // 2판 2-2: the setup cut's shapes, decoded once for the 빈 몸통과 팔다리 check.
    const images = new Map<string, Rgba>()
    for (const place of layer?.frames[frameId] ?? []) {
      const shape = layer!.shapes.find(({ id }) => id === place.shapeId)
      if (shape && !images.has(shape.image.hash)) images.set(shape.image.hash, decodePng(await ctx.asset.blobs.get(shape.image)))
    }
    const broken = layer?.parts.length ? brokenPartsCheck(layer, frameId, images, doc.width, doc.height, bodyPartNames(stageBody(ctx.asset.meta))) : null
    // W75real2-01: parts cut from a 모형 and checked (부스러기 judged) before 「모형보다 넓은 부위」 existed wait for
    // 다시 검사, confirmed or not. Parts never checked already wait for it (부스러기), which judges this one too.
    const judged = saved.checks.some(({ id }) => id === 'crumbs') && !saved.checks.some(({ id }) => id === PART_REACH_CHECK)
    const fromModel = judged && (pose ? pose.drafts.some(({ stageId }) => stageId === MANNEQUIN_STAGE)
      : !!joints && (await readPinned(ctx.asset, joints)).inputs.some(({ stageId }) => stageId === MANNEQUIN_STAGE))
    const reachWaits = fromModel && !!layer?.parts.length
    return [
      ...(broken ? [broken] : []),
      ...await rigLookChecks(store(ctx).dir, doc),
      ...await putBackChecks(ctx, doc, saved, picture, '관절 판에서 사용한 손질 기준 그림이 없습니다.', '손질 기준 그림'),
      ...(reachWaits ? [{
        ...rigCheck(PART_REACH_CHECK, false, '이 부위는 「모형보다 넓은 부위」 검사가 생기기 전에 검사했습니다. 다시 검사해 주세요.', 'block'),
        amount: '다시 검사 필요'
      }] : [])
    ]
  }
}

/** M10f: a direction's 08 puts back its 07 picture cell for cell, as 06 does the 04 picture. */
function directionPartsRule(direction: Direction): StageCheckRule {
  return {
    redo: 'recompose',
    async before(ctx, doc, inputs, saved) {
      const pictureRef = inputs.find(({ stageId }) => stageId === DIRECTIONS_STAGE)
      const picture = pictureRef && await drawnPicture(ctx.asset, (await readPinned(ctx.asset, pictureRef)).document, direction).catch(() => null)
      return putBackChecks(ctx, doc, saved, picture ?? null, `방향 판에서 ${direction} 방향 그림을 찾을 수 없습니다.`, `방향 ${direction} 그림`)
    }
  }
}

/** 06 and 08: every cell of the source picture is back (막음), and the crumbs are judged for this draft. */
async function putBackChecks(ctx: StageContext, doc: PixelDocument, saved: SavedChecks, picture: Rgba | null, missing: string, source: string): Promise<StageCheck[]> {
  const checks: StageCheck[] = []
  if (!picture) checks.push(rigCheck('recompose', false, missing, 'block'))
  else {
    const cells = changedCells(picture, await body(ctx.asset, doc))
    checks.push({
      ...rigCheck('recompose', cells.length === 0, cells.length ? `${source}과 다른 픽셀` : `${source}과 일치`, 'block'),
      amount: `${cells.length}픽셀`, cells: cells.slice(0, 200), cellCount: cells.length, frameId: doc.frames[0].id
    })
  }
  if (!saved.checks.some(({ id }) => id === 'crumbs')) checks.push({
    ...rigCheck('crumbs', false, '이 작업본의 부스러기를 다시 검사해 주세요.', 'block'), amount: '다시 검사 필요'
  })
  return checks
}

const DIRECTIONS_RULE: StageCheckRule = {
  async before(ctx, doc, inputs) {
    const notice = await flipNotice(ctx.asset, doc, inputs)
    return notice ? [notice] : []
  }
}

const TOUCH_RULE: StageCheckRule = {
  async after(ctx, doc, saved) {
    if (saved.checks.some(({ id }) => id === 'body')) return []
    const image = await body(ctx.asset, doc)
    const occupied = image.data.some((value, i) => i % 4 === 3 && value > 0)
    return [{
      id: 'body', label: '기준 그림', level: 'block', ok: occupied,
      text: occupied ? '기준 그림이 있습니다.' : '확정할 기준 그림을 그려 주세요.',
      amount: occupied ? '1장' : '0장', cells: [], cellCount: 0, frameId: doc.frames[0].id, candidateId: null, proposalId: null
    }]
  }
}

/** M41 06 움직임 keeps 05's tileset finish and adds `motion` to it. */
const TILE_MOTION_RULE: StageCheckRule = {
  async after(_ctx, doc) {
    if (doc.finish?.kind === 'tileset' && doc.finish.motion) return []
    return [rigCheck('tileFinish', false, '움직임을 실행하고 결과를 받아들여 주세요.', 'block')]
  }
}

const TILE_KIND_RULE: StageCheckRule = {
  async after(ctx, doc, saved) {
    const panel = ctx.def.kindPanel
    const sourceHash = doc.finish?.kind === 'wall' ? documentHash({ ...doc, finish: undefined }) : null
    if (doc.finish?.kind !== panel || (sourceHash && sourceHash !== saved.kind?.tileSourceHash)) {
      return [rigCheck('tileFinish', false, '마무리를 실행하고 결과를 받아들여 주세요.', 'block')]
    }
    return []
  }
}
