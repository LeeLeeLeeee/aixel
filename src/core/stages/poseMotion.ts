/**
 * W126: a confirmed pose becomes a motion the AI draws whole: the cuts, words and footing of its plan all come from the
 * same model poses as the sheet that goes along (`poseSheet.ts`). Needs the 모형, 04 and 07 only, never 부위.
 */
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Vector3 } from 'three'
import { hasHead, isFlip, sidesWords, turnedBy, wellOver } from '../../shared/bodySides'
import type { BodyTurn } from '../../shared/bodyTurn'
import { opaqueBox } from '../../shared/mannequinHandles'
import { cameraFor, partLowest, posedModel, screenBounds, type PosedModel } from '../../shared/mannequinModel'
import { defaultView, type MannequinFit } from '../../shared/mannequin'
import type { MotionDoc } from '../../shared/mannequinMotion'
import { NO_ROOM, type AiMotionPlan, type AiPlanCut, type CanvasRoom, type PlanPose } from '../../shared/motionPlan'
import { poseDirectionFit, remadeDirections, type PoseCopy, type PoseDirection, type PoseSession } from '../../shared/motionPose'
import { projectMotion } from '../../shared/motionPoseChecks'
import { partLabel } from '../../shared/partNames'
import { DIRECTION_WORDS, type Direction } from '../../shared/rig'
import type { StageTarget } from '../../shared/stages'
import { motionIdFor, saveAssetMeta, type AssetHandle } from '../asset'
import { exists } from '../fsx'
import { hashJson } from '../hash'
import { BASE_PICTURE, motionFrames } from '../methods/pixel'
import type { PixelDocument } from '../methods/pixel/document'
import { encodePng } from '../png'
import { StageStore } from '../stage'
import { withStageLock } from '../stageLock'
import { stageAsset } from './character'
import { drawnReference, latestReference, motionReferenceImage, motionStageId, needsPose, readMotion, settingsPath, type MotionSettings } from './motions'
import { reservedModelMotionId } from './modelMotionIds'
import { drawnHeldArm } from './heldArm'
import { projectDrawMotion } from '../../shared/drawMotion'
import { referenceParts } from './directPartReferences'
import { referenceWeapon, weaponGuides, weaponLines } from './directWeapon'
import { grown, movedPose, roomLack, roomOf, widened } from './planCanvas'
import { planRows, POSE_EDIT, savePlan } from './plannedMotion'
import { armReach } from './poseHands'
import { cutsOutside, directPoseZoom, drawPoses, measurePose, poseMiddles, sheetMiddles, soleRow, type Outside, type PosedFrame } from './poseSheet'
import { graphLock, versionRef } from './state'

/** A foot this far (키 단위) off the floor, or ahead of the other, is said so. */
const LIFTED = 0.02
const APART = 0.05
/** W134: the trunk this far (°) from upright leans. */
const LEANING = 10

/** W133: said on the pose screen, before the AI draws a cut its canvas cannot hold. */
export const OUTSIDE = '그림이 잘릴 수 있으니 「캔버스 넓히기」를 누르거나 자세를 안으로 고쳐 주세요'

/** W148: how many cells, and which part when it is the top. */
const outsideWords = ({ up, across, part, stands }: Outside): string => up
  ? `캔버스 ${stands ? '위로' : '위아래로'} ${up}칸 나감${stands ? ` (${part})` : ''} · ${OUTSIDE}` : `캔버스 옆으로 ${across}칸 나감 · ${OUTSIDE}`

/**
 * W107's side walk is seen level with the body on a 모형 sized for a camera that looks down, so it stands taller than
 * the character's picture: the share of it that is the character's own height.
 */
export function levelShare(fit: MannequinFit, elevation: number): number {
  const tall = (at: MannequinFit): number => { const { top, bottom } = screenBounds(at, posedModel(at)); return bottom - top }
  return tall({ ...fit, view: { ...fit.view, elevation } }) / tall(fit)
}

/** The standing foot changes sides: the picture must keep whose turn it is. */
export const isGait = (loop: boolean, support: readonly (readonly string[])[]): boolean =>
  loop && new Set(support.filter((ids) => ids.length === 1).map(([id]) => id)).size > 1

/** Seen from the side, however high the camera is (W134: at 50° a side view was told as the front). */
export const isSideView = ({ x, z }: { x: number; z: number }): boolean => Math.abs(x) > 0.75 * Math.hypot(x, z)

/** The confirmed model pose as the requested direction shows it in the pose editor. */
export async function planPose(asset: AssetHandle, session: PoseSession, version: number, dir?: Direction, use: 'draw' | 'game' = 'draw'): Promise<{ pose: PlanPose; frames: PosedFrame[]; doc: MotionDoc; share: number } | null> {
  const doc = session.view!.document as MotionDoc
  const base = session.directions[0]
  const direction = dir ? session.directions.find((item) => item.dir === dir)! : base
  const source = await drawnReference(asset, dir)
  if (!source) return null
  const picture = await motionReferenceImage(asset, source.document, dir)
  const box = opaqueBox(picture)
  if (!box) throw new Error('기준 그림에 칠한 칸이 없습니다.')
  const { sideWalk, ...own } = poseDirectionFit(session, direction)
  const arm = use === 'draw' ? direction.carry ?? await drawnHeldArm(asset, dir) : null
  const shown = arm ? projectDrawMotion(own, doc, direction.amount, arm) : projectMotion(own, doc, direction.amount)
  const front = use === 'game' ? session.directions.find((item) => item.dir === 's') : undefined
  const mirror = direction.dir === 'n' && !!front && isGait(doc.loop, shown.map(({ support }) => support))
  const fit = mirror ? { ...poseDirectionFit(session, front), newWalk: true, ground: { ...own.ground } } : own
  const frames = mirror ? projectMotion(fit, doc, direction.amount) : shown
  const touch = use === 'game' ? await drawnReference(asset) : null
  const size = touch ? measurePose({ fit: session.fit, picture: dir ? await motionReferenceImage(asset, touch.document) : picture }, fit, picture) : undefined
  const placed = dir && source.document.directions?.placements?.[dir]
  const sole = dir ? null : soleRow(session.fit)
  // A cape or weapon can hang under the feet: only then is the 모형's sole believed over the picture's lowest row.
  const floor = placed ? placed.target.bottom - 1 : sole !== null && box.bottom - sole > 3 ? sole : box.bottom
  const pose: PlanPose = {
    motionId: session.view?.id ?? '', version, fit, amount: direction.amount, floor,
    support: Object.fromEntries(doc.cuts.map(({ id }, i) => [id, frames[i].support])),
    ...(mirror && { mirror }), ...(size && { size })
  }
  return { pose, frames, doc, share: sideWalk && !size ? levelShare(own, sideWalk.elevation) : 1 }
}

/** Measure the turning body's middle on its fitted model, seen from its side. */
export async function sentMiddles(asset: AssetHandle, session: PoseSession): Promise<((doc: MotionDoc) => number[]) | undefined> {
  const planned = await planPose(asset, session, 0)
  if (!planned) return undefined
  const { fit, amount } = planned.pose
  const pose: PlanPose = { ...planned.pose, fit: { ...fit, view: defaultView('side', 'e') } }
  return (doc) => poseMiddles(pose, projectMotion(pose.fit, doc, amount))
}

/**
 * W240: the room the canvas of a copy's motion has now. `stage`: the motion that keeps it; without one that is drawn from
 * poses the copy does, until its motion is registered.
 */
export async function poseRoomOf(asset: AssetHandle, copy: PoseCopy, dir?: Direction): Promise<{ room: CanvasRoom; stage?: StageStore<PixelDocument> }> {
  const made = asset.meta.motions[nameOf(copy, dir)]
  const stage = made ? new StageStore<PixelDocument>(asset, motionStageId(made)) : undefined
  const settings = stage && await exists(settingsPath(stage)) ? await readMotion(stage) : null
  if (settings?.aiPlan?.pose) return { room: roomOf(settings), stage }
  return { room: copy.rooms?.[dir ?? 'base'] ?? NO_ROOM }
}

/** The model sheet's cuts as they would be sent now, for the pose screen. */
export async function poseSheetPictures(asset: AssetHandle, session: PoseSession, dir?: Direction): Promise<Pick<PoseDirection, 'sheet' | 'sheetAt' | 'warnings' | 'lack'>> {
  const planned = await planPose(asset, session, 0, dir)
  if (!planned) throw new Error('방향 그림을 먼저 만들어 주세요.')
  const source = (await drawnReference(asset, dir))!
  const { document } = source
  const { room } = await poseRoomOf(asset, session.copies.find(({ id }) => id === session.view!.id)!, dir)
  const canvas = grown(document, room)
  const base = widened(await motionReferenceImage(asset, document, dir), room)
  const input = versionRef(asset, source)
  const pose = movedPose(planned.pose, room)
  const { fit } = pose
  const sized = { ...pose, fit: { ...fit, scale: fit.scale * planned.share } }
  const outside = cutsOutside(sized, planned.frames, canvas, true)
  const zoom = directPoseZoom(canvas)
  const parts = await referenceParts(asset, input, base, fit, planned.frames[0].model, dir, room)
  const weapon = await referenceWeapon(asset, input, parts, dir, room)
  const guides = weaponGuides(pose, planned.frames, canvas, weapon, planned.doc)
  const lack = roomLack(sized, planned.frames, canvas, weapon, planned.doc)
  return {
    ...(lack && { lack }),
    sheetAt: { ...canvas, ...sheetMiddles(pose, planned.frames, canvas) },
    sheet: weaponLines(await drawPoses(pose, planned.frames, canvas, zoom), guides, zoom).map((image) => `data:image/png;base64,${encodePng(image).toString('base64')}`),
    warnings: planned.frames.map(({ warnings }, i) => outside[i] ? [...warnings, outsideWords(outside[i])] : warnings)
  }
}

/**
 * W134: what the hitting arm does in this cut, in the body's own directions (앞 is where it faces), worked out from the
 * pose so an edited key is told as it is. `toward` says how 앞 looks in this view.
 */
function strikeWords({ model }: PosedFrame, chain: readonly [string, string], arm: string, toward: string): string[] {
  const arms = armReach(model, chain)
  if (!arms) return []
  const reach = {
    up: arms.behind ? '머리 뒤로 젖혀 듦' : '머리 위로 듦', down: '몸 앞 아래로 내려감', rest: '아래로 내림', back: '뒤로 뺌',
    ahead: `앞${toward}으로 ${arms.straight ? '쭉 뻗음' : '내밂'}`
  }[arms.way]
  return [`${arm}은 ${reach}`]
}

/** W134: a blow with the left arm came back drawn with the right one, so its cuts also say 왼손잡이 and what the arm that does not strike does. */
function idleArmWords({ model }: PosedFrame, chain: readonly [string, string], arm: string): string[] {
  const arms = armReach(model, chain)
  return arms ? [`${arm}은 치지 않고 ${{ up: '들고만 있음', ahead: '몸 앞에 둠', down: '몸 앞에 내림', rest: '아래로 내림', back: '뒤로 뺌' }[arms.way]}`] : []
}

/** The way the trunk goes from the hips to the neck, straight across a curled one. */
function trunkWay({ parts, world }: PosedModel): Vector3 {
  const trunk = parts.find(({ id }) => id === 'torso')
  return (trunk?.bend ? trunk.tip.clone().normalize() : new Vector3(0, 1, 0)).transformDirection(world.get('torso')!)
}

/** W232: how round the back is, told apart from how far the body leans. */
function curlWords({ model, pose }: PosedFrame): string[] {
  if (model.template.contacts.length !== 2 || !model.parts.find(({ id }) => id === 'torso')?.bend) return []
  const turn = pose['torso.curl'] ?? 0
  if (turn >= 90) return ['등을 공처럼 둥글게 깊이 말음']
  if (turn >= 30) return ['등을 둥글게 말음']
  return turn <= -30 ? ['등을 활처럼 뒤로 휨'] : []
}

/** W232: a body well into the turn neither leans forward nor back: which way it points on the screen instead. */
function flipWords({ model, pose }: PosedFrame, turn: BodyTurn | undefined, camera: ReturnType<typeof cameraFor>, mirror: boolean): string[] | null {
  if (!isFlip(turn) || !isSideView(camera.d) || !hasHead(model.template)) return null
  const turned = turnedBy(model, pose, turn)
  return wellOver(turned) ? [sidesWords(model.template, turn, turned, camera, mirror)] : null
}

/** Which way an upright body's trunk leans, in the body's own directions. */
function leanWords({ model }: PosedFrame): string[] {
  if (model.template.contacts.length !== 2 || !model.world.has('torso')) return []
  const up = trunkWay(model)
  const lean = Math.atan2(up.z, up.y) * 180 / Math.PI
  return lean > LEANING ? ['몸을 앞으로 숙임'] : lean < -LEANING ? ['몸을 뒤로 젖힘'] : []
}

/**
 * W134: how a body that falls or lies is on the screen. Null while its trunk is up, when nothing of it touches the floor (a jump),
 * and when its thighs are drawn up to the trunk (a roll).
 */
function downWords({ model }: PosedFrame, camera: ReturnType<typeof cameraFor>, mirror: boolean): string | null {
  const { template: { contacts, chains, parts }, world } = model
  const trunk = world.get('torso')
  if (!trunk || contacts.length !== 2 || !chains.leg_l || !chains.leg_r) return null
  const up = trunkWay(model)
  if (up.y > 0.77 || up.y < -0.35 || parts.every(({ id }) => (partLowest(model, id) ?? 1) > LIFTED)) return null
  const at = (id: string) => new Vector3().setFromMatrixPosition(world.get(id)!)
  const thighs = [chains.leg_l, chains.leg_r].map(([thigh, shin]) => at(shin).sub(at(thigh)).normalize().dot(up))
  if ((thighs[0] + thighs[1]) / 2 > -0.2) return null
  const [x, y] = [up.dot(camera.r) * (mirror ? -1 : 1), up.dot(camera.u)]
  const across = Math.abs(x) > 0.3 ? (x > 0 ? '오른쪽' : '왼쪽') : null
  const upright = Math.abs(y) > 0.3 ? (y > 0 ? '위' : '아래') : null
  if (up.y > 0.35) return `몸이 넘어가며 머리가 화면 ${[across, upright].filter(Boolean).join(' ') || '아래'}로 기욺`
  // Seen from above, a lying model slants, and a drawing that slants as much looks as if it hung in the air.
  const back = new Vector3(0, 0, 1).transformDirection(trunk).y > 0 ? '등' : '배'
  return `${back}${back === '등' ? '과' : '와'} 팔다리를 바닥에 붙이고 납작하게 누움, ${across ? `몸은 화면에서 거의 가로, 머리는 화면 ${across}` : `머리는 화면 ${upright ?? '가운데'}`}, 발은 반대쪽`
}

/** Each cut's plan row, in the words that proved out: which foot stands, where the other is, how high the body is. */
export function poseCuts(pose: PlanPose, doc: MotionDoc, frames: PosedFrame[]): AiPlanCut[] {
  const { template } = frames[0].model
  const gait = isGait(doc.loop, frames.map(({ support }) => support))
  const camera = cameraFor(pose.fit.view)
  const side = isSideView(camera.d)
  const root = template.parts.find(({ parent }) => !parent)!.id
  const heights = frames.map(({ model }) => model.world.get(root)!.elements[13])
  const [low, high] = [Math.min(...heights), Math.max(...heights)]
  const partSide = (id: string) => template.parts.find((part) => part.id === id)?.side
  const limb = (id: string, word: string): string => {
    // The body's left is on the right of a front view; from the side the limb nearer the camera is the white one.
    const left = partSide(id) === 'l' ? 1 : -1
    if (side) return `${left * camera.d.x > 0 ? '가까운' : '먼'} 쪽 ${word}`
    return `화면 ${left * camera.r.x * (pose.mirror ? -1 : 1) > 0 ? '오른쪽' : '왼쪽'} ${word}`
  }
  const foot = (id: string): string => limb(id, '발')
  const hitting = doc.hit && template.chains[doc.hit.chain]
  const idle = doc.hit?.chain === 'arm_l' ? template.chains.arm_r : undefined
  const toward = side ? '' : camera.d.z > 0 ? '(보는 사람 쪽)' : '(화면 안쪽)'
  const standing = (i: number): string | undefined => {
    const { support, raw } = frames[i]
    const before = frames[i - 1] ?? (doc.loop ? frames.at(-1) : undefined)
    return support.find((id) => before && !before.support.includes(id)) ?? [...support].sort((a, b) => raw[b].z - raw[a].z)[0]
  }
  return doc.cuts.map((cut, i) => {
    const { support, raw, pose: angles } = frames[i]
    const words: string[] = []
    const main = standing(i)
    const down = main ? null : downWords(frames[i], camera, !!pose.mirror)
    const other = template.contacts.length === 2 ? template.contacts.find((id) => id !== main) : undefined
    const label = cut.label.trim()
    if (!gait && label && !/\d+\/\d+$/.test(label)) words.push(label)
    if (doc.hit?.cutId === cut.id) words.push('가장 세게 닿는 순간')
    if (down) words.push(down)
    else if (!main) words.push(template.contacts.length ? '발이 모두 바닥에서 뜸' : '떠 있음')
    else if (!other) words.push(`디딤: ${support.map((id) => partLabel(id)).join(', ')}`)
    else if (support.includes(other) && !gait) {
      const [front, back] = raw[main].z >= raw[other].z ? [main, other] : [other, main]
      const apart = raw[front].z - raw[back].z
      if (apart < APART) words.push('두 발로 디딤')
      else {
        // The weight is on the foot the hips are nearer to.
        const share = (frames[i].model.world.get(root)!.elements[14] - raw[back].z) / apart
        words.push(`${foot(front)}을 앞에 두고 두 발로 디딤${share > 0.6 ? ', 무게는 앞발' : share < 0.4 ? ', 무게는 뒷발' : ''}`)
      }
    }
    else {
      const ahead = raw[other].z - raw[main].z
      const where = pose.mirror || Math.abs(ahead) < APART ? '' : ahead > 0 ? '앞에서 ' : '뒤에서 '
      const state = support.includes(other) || raw[other].y < LIFTED ? `${where}바닥 가까이 있음` : `${where}들림`
      words.push(`${foot(main)}로 디딤`, `${foot(other)}은 ${state}`)
    }
    if (high - low > LIFTED / 4 && !down) {
      if (heights[i] === low) words.push('몸이 가장 낮음')
      if (heights[i] === high) words.push('몸이 가장 높음')
    }
    if (hitting) words.push(...strikeWords(frames[i], hitting, `때리는 팔(${idle ? '왼손잡이라 ' : ''}${limb(hitting[0], '팔')})`, toward))
    if (idle) words.push(...idleArmWords(frames[i], idle, limb(idle[0], '팔')))
    if (!gait && !down) words.push(...flipWords(frames[i], doc.turn, camera, !!pose.mirror) ?? leanWords(frames[i]))
    words.push(...curlWords(frames[i]))
    const planted = main && partSide(main)
    return {
      cutId: cut.id, durationMs: cut.ms, poseText: words.join(', '), grounded: support.length > 0 || !!down,
      ...(gait && planted && { supportFoot: planted === 'l' ? 'left' as const : 'right' as const }),
      poseKey: hashJson([Object.entries(angles).sort().map(([key, value]) => [key, Math.round(value * 100) / 100]), support]).slice(0, 12)
    }
  })
}

const nameOf = (copy: PoseCopy, dir?: Direction): string => dir ? `${copy.name}-${dir}` : copy.name

/** Why `copy` cannot take its name on this character, or null. A motion it already made, or the sheet it replaces, is its own. */
export async function nameProblem(asset: AssetHandle, copy: PoseCopy, dir?: Direction): Promise<string | null> {
  const name = nameOf(copy, dir)
  const taken = Object.entries(asset.meta.motions).find(([other]) => other.toLowerCase() === name.toLowerCase())
  if (taken) {
    if (!dir && copy.legacyStage === taken[1]) return null
    const settings = await readMotion(new StageStore<PixelDocument>(asset, motionStageId(taken[1])))
    if (dir && remadeDirections(copy).includes(dir) && settings.of === copy.name && needsPose(settings)) return null
    return settings.aiPlan?.pose?.motionId === copy.id ? null : `같은 이름의 동작이 있습니다: ${name}`
  }
  const base = await latestReference(asset)
  const pictures = base ? motionFrames(base.document).map((motion) => motion.name.toLowerCase()) : []
  return [BASE_PICTURE, ...pictures].includes(name.toLowerCase()) ? `같은 이름의 동작이 있습니다: ${name}` : null
}

/**
 * Registers the confirmed pose's motions, one per direction whose picture is there. Asked again after the pose changed,
 * the motions keep their pictures and only the cuts drawn from another pose wait on 「다시 그리기」.
 */
export async function savePoseMotions(target: Omit<StageTarget, 'stageId'>, session: PoseSession, version: number): Promise<void> {
  const copy = session.copies.find(({ id }) => id === session.view?.id)!
  const first = await stageAsset(target)
  await graphLock(first, () => withStageLock(join(first.dir, '.export-lock'), async () => {
    const asset = await stageAsset(target)
    const dirs = session.directions.flatMap(({ dir, flip, kept, drawable }, i) => flip || kept || !drawable ? [] : [i ? dir : undefined])
    const made = await Promise.all(dirs.map(async (dir) => {
      const problem = await nameProblem(asset, copy, dir)
      if (problem) throw new Error(problem)
      const [planned, source] = await Promise.all([planPose(asset, session, version, dir), drawnReference(asset, dir)])
      return { dir, planned: planned!, source: versionRef(asset, source!) }
    }))
    // Nothing is written until every direction is ready.
    for (const { dir, planned: { pose, doc, frames }, source } of made) {
      const name = nameOf(copy, dir)
      // The motion it takes the place of stays in its own stage.
      const id = asset.meta.motions[name]
      const replaces = id && (id === copy.legacyStage || needsPose(await readMotion(new StageStore<PixelDocument>(asset, motionStageId(id))))) ? id : undefined
      if (replaces) asset.meta.motions[name] = randomUUID()
      if (!id) asset.meta.motions[name] = await reservedModelMotionId(asset, copy.id, name) ?? motionIdFor(asset.meta, name)
      const stage = new StageStore<PixelDocument>(asset, motionStageId(motionIdFor(asset.meta, name)))
      const before = await exists(settingsPath(stage)) ? await readMotion(stage) : null
      const old = new Map(before?.aiPlan?.cuts.map((cut) => [cut.cutId, cut]))
      // Words a person changed stay while the pose is the same.
      const cuts = poseCuts(pose, doc, frames).map((cut) => {
        const kept = old.get(cut.cutId)
        return kept && kept.poseKey === cut.poseKey ? { ...cut, poseText: kept.poseText } : cut
      })
      const { cuts: _cuts, pose: _pose, ...kept }: Partial<AiMotionPlan> = before?.aiPlan ?? {}
      const room = before?.aiPlan?.pose ? roomOf(before) : copy.rooms?.[dir ?? 'base'] ?? NO_ROOM
      const settings: MotionSettings = {
        ...before,
        ...(replaces && { replaces }),
        request: { name, description: dir ? `${copy.request || copy.name} · ${DIRECTION_WORDS[dir]} 방향` : copy.request || copy.name, frameCount: cuts.length, loop: doc.loop },
        ...(dir && { dir, of: copy.name }),
        source: before?.source ?? source,
        plan: { kind: 'draw', rows: planRows(cuts) },
        aiPlan: { state: 'ready', reference: { name: copy.name }, basis: 'draw', ...kept, ...(room.wide && { wide: room.wide }), ...(room.tall && { tall: room.tall }), cuts, pose: movedPose(pose, room) }
      }
      await savePlan(stage, before, settings, POSE_EDIT)
    }
    await saveAssetMeta(asset)
  }))
}
