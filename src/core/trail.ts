/**
 * W219: the snake's parts and joints of a character, or W222 the legs of one that walks, kept beside its stages (`stages/trail/`): the work
 * with its undo steps in `work.json`, what a person confirmed in `versions/v<N>.json`. The newest version goes into the
 * bundle (v4) unless the person sends the basic motions only.
 */
import { join } from 'node:path'
import { finishOn, parseFinishSettings, sameFinish } from '../shared/finish'
import { asArray, asInt, asRecord, asString } from '../shared/json'
import { characterViewpoint, type AssetViewpoint } from '../shared/mannequin'
import { opaqueBox } from '../shared/mannequinHandles'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, type Direction } from '../shared/rig'
import {
  EMPTY_TRAIL, EMPTY_WALK, jointProblem, movementTrail, tiltToLevel, TRAIL_BOX_MIN, TRAIL_COUNT, TRAIL_PARTS, TRAIL_PICTURE_MAX,
  TRAIL_STAGE, trailFile, trailJoints, trailPartName, trailWords, turnsToRight, type MovementTrail, type SnakeDoc, type TrailAction, type TrailBehind, type TrailBox, type TrailDoc, type TrailIssue, type TrailKind, type TrailPart,
  type TrailPartId, type TrailPoint, type TrailSend, type TrailSource, type TrailSourceView, type TrailStatus, type TrailTilt, type TrailTurns, type TrailView,
  type WalkDoc
} from '../shared/trail'
import { assetPaths, configurationRoot, type AssetHandle } from './asset'
import { isBlobRef } from './blobs'
import { exists, makeFolder, readJson, writeJsonAtomic } from './fsx'
import { hashJson } from './hash'
import { BASE_PICTURE, motionFrames } from './methods/pixel'
import type { PixelDocument } from './methods/pixel/document'
import { finishImage } from './methods/pixel/finishImage'
import { BODY_KINDS, renderFrame } from './methods/pixel/render'
import { refuseHeld } from './migrationHold'
import { crop } from './migrateShared'
import { decodePng, encodePng, type Rgba } from './png'
import { StageStore } from './stage'
import { bodyBaseDirection, directionDefaults, stageAsset, TOUCH } from './stages/character'
import { pngUrl } from './stages/pictures'
import { withTaskGraphLock } from './stages/taskCommit'
import { legIssues, legsMissing, movedLegs, readLegs, readStride, withFirstLegs } from './trailLegs'
import { firstJoints, turned } from './trailPicture'
import { movedEnds, reuseParts, rigBehind, rigFrom, rigHip, rigView, samePicture, trailRigs, type TrailRig } from './trailRig'

type Target = { root: string; assetId: string }

const UNDO_STEPS = 60
const STALE = '그사이 부위가 바뀌었습니다. 바뀐 모습을 보고 다시 고쳐 주세요.'

interface Work {
  document: TrailDoc
  done: TrailDoc[]
  undone: TrailDoc[]
  basicOnly: boolean
}

export interface TrailVersion {
  version: number
  documentHash: string
  document: TrailDoc
}

const folder = (asset: AssetHandle): string => assetPaths.stage(configurationRoot(asset), TRAIL_STAGE)
const workPath = (asset: AssetHandle): string => join(folder(asset), 'work.json')
const versionPath = (asset: AssetHandle, version: number): string => join(folder(asset), 'versions', `v${version}.json`)

function readPoint(value: unknown, { width, height }: { width: number; height: number }, what: string): TrailPoint {
  const point = asArray(value, what)
  if (point.length !== 2) throw new Error(`${what}: 연결점은 [x, y]입니다`)
  const [x, y] = [asInt(point[0], what, 0), asInt(point[1], what, 0)]
  if (x >= width || y >= height) throw new Error(`${what}: 연결점이 그림 밖에 있습니다`)
  return [x, y]
}

function readBox(value: unknown, what: string): TrailBox {
  const { x, y, width, height } = asRecord(value, what)
  return { x: asInt(x, what, 0), y: asInt(y, what, 0), width: asInt(width, what, 1), height: asInt(height, what, 1) }
}

function readFrom(value: unknown, what: string): TrailPart['from'] {
  const raw = asRecord(value, what)
  const made = { stageId: asString(raw.stageId, what), version: asInt(raw.version, what, 1) }
  if (raw.shapeId === undefined) return { ...made, finish: raw.finish === null ? null : parseFinishSettings(raw.finish, what) }
  return { ...made, shapeId: asString(raw.shapeId, what), turns: readTurns(raw.turns), ...readTilt(raw.tilt) }
}

function readTilt(value: unknown): { tilt?: TrailTilt } {
  if (value === undefined) return {}
  if (value !== 1 && value !== -1 && value !== 2 && value !== -2) throw new Error('그림을 기울인 쪽이 올바르지 않습니다')
  return { tilt: value }
}

function readTurns(value: unknown): TrailTurns {
  const turns = asInt(value, '돌린 횟수', 0)
  if (turns > 3) throw new Error('돌린 횟수가 올바르지 않습니다')
  return turns as TrailTurns
}

function readPart(kind: TrailKind, id: TrailPartId, value: unknown): TrailPart {
  const what = trailPartName(kind, id)
  const raw = asRecord(value, what)
  const size = { width: asInt(raw.width, what, 1), height: asInt(raw.height, what, 1) }
  if (size.width > TRAIL_PICTURE_MAX || size.height > TRAIL_PICTURE_MAX) throw new Error(`${what}: 그림은 한 변이 ${TRAIL_PICTURE_MAX}px까지입니다`)
  if (!isBlobRef(raw.image)) throw new Error(`${what}: 그림을 찾을 수 없습니다`)
  const part: TrailPart = { image: { hash: raw.image.hash, ext: raw.image.ext }, ...size, ...(raw.box !== undefined && { box: readBox(raw.box, what) }),
    ...(raw.from !== undefined && { from: readFrom(raw.from, what) }) }
  for (const joint of trailJoints(kind)[id]) part[joint] = readPoint(raw[joint], size, what)
  const problem = jointProblem(id, part, kind)
  if (problem) throw new Error(problem)
  return part
}

export function parseTrailDoc(value: unknown): TrailDoc {
  const raw = asRecord(value, '이동 방식')
  const { kind } = raw
  if (kind !== 'snake' && kind !== 'walk') throw new Error(`모르는 이동 방식입니다: ${String(kind)}`)
  const rawParts = asRecord(raw.parts, '부위')
  const rawSource = raw.source === null ? null : asRecord(raw.source, '원본 그림')
  const source = rawSource && {
    stageId: asString(rawSource.stageId, '원본 단계'), version: asInt(rawSource.version, '원본 판', 1),
    frameId: asString(rawSource.frameId, '원본 컷'), turns: readTurns(rawSource.turns), ...readTilt(rawSource.tilt)
  }
  const parts: TrailDoc['parts'] = Object.fromEntries(TRAIL_PARTS.flatMap((id) => rawParts[id] === undefined ? [] : [[id, readPart(kind, id, rawParts[id])]]))
  if (kind === 'walk') return { kind, source, parts, legs: readLegs(raw.legs, parts.body), stride: readStride(raw.stride) }
  const count = asInt(raw.count, '몸통 수', TRAIL_COUNT.min)
  if (count > TRAIL_COUNT.max) throw new Error(`몸통은 ${TRAIL_COUNT.min}~${TRAIL_COUNT.max}개입니다`)
  const joined = asRecord(raw.joined, '뱀 연결')
  return { kind, count, source, parts, joined: { head: joined.head === true, tail: joined.tail === true } }
}

async function readWork(asset: AssetHandle): Promise<Work> {
  if (!await exists(workPath(asset))) return { document: EMPTY_TRAIL, done: [], undone: [], basicOnly: false }
  const raw = asRecord(await readJson(workPath(asset)), 'work.json')
  if (raw.schemaVersion !== 1) throw new Error(`work.json: 모르는 형식 판 ${String(raw.schemaVersion)}`)
  return {
    document: parseTrailDoc(raw.document),
    done: asArray(raw.done, 'work.json done').map(parseTrailDoc), undone: asArray(raw.undone, 'work.json undone').map(parseTrailDoc),
    basicOnly: raw.basicOnly === true
  }
}

async function writeWork(asset: AssetHandle, { basicOnly, ...work }: Work): Promise<void> {
  await makeFolder(folder(asset))
  await writeJsonAtomic(workPath(asset), { schemaVersion: 1, ...work, ...(basicOnly && { basicOnly }) })
}

async function readTrailVersion(asset: AssetHandle, version: number): Promise<TrailVersion> {
  const what = `이동 방식 ${version}판`
  const raw = asRecord(await readJson(versionPath(asset, version)), what)
  const document = parseTrailDoc(raw.document)
  const documentHash = asString(raw.documentHash, what)
  if (hashJson(document) !== documentHash) throw new Error(`${what}: 문서가 기록한 해시와 다릅니다`)
  return { version, documentHash, document }
}

export async function latestTrail(asset: AssetHandle): Promise<TrailVersion | null> {
  const version = (await new StageStore(asset, TRAIL_STAGE).listVersions()).at(-1)
  return version === undefined ? null : readTrailVersion(asset, version)
}

/** The view the character is drawn for, or null: only one of pixels has parts to move by. */
async function trailCamera(asset: AssetHandle): Promise<AssetViewpoint | null> {
  if (asset.meta.kind !== 'character' || asset.meta.method !== 'pixel') return null
  return characterViewpoint(await directionDefaults(asset), asset.meta).camera
}

export async function trailStatus(asset: AssetHandle): Promise<TrailStatus | null> {
  if (!await trailCamera(asset)) return null
  const [work, latest, touch] = await Promise.all([readWork(asset), latestTrail(asset), new StageStore(asset, TOUCH).listVersions()])
  const hash = hashJson(work.document)
  return { ready: touch.length > 0, version: latest?.version ?? null, draft: hash !== (latest?.documentHash ?? hashJson(EMPTY_TRAIL)) }
}

export async function trailSend(asset: AssetHandle): Promise<TrailSend | null> {
  if (!await trailCamera(asset)) return null
  const [{ basicOnly, document }, latest] = await Promise.all([readWork(asset), latestTrail(asset)])
  if (!latest && !Object.keys(document.parts).length) return null
  const sent = latest?.document ?? document
  return { version: latest?.version ?? null, kind: sent.kind, count: sent.kind === 'walk' ? sent.legs.length : sent.count, basicOnly }
}

/** The confirmed snake or legs the next bundle carries, or null: nothing confirmed, or the basic motions only. */
export async function bundleTrail(asset: AssetHandle): Promise<TrailVersion | null> {
  const send = await trailSend(asset)
  return send?.version && !send.basicOnly ? latestTrail(asset) : null
}

export async function trailBundleFiles(asset: AssetHandle, { document }: TrailVersion): Promise<{ trail: MovementTrail; files: { path: string; bytes: Buffer }[] }> {
  const trail = movementTrail(document)
  if (!trail) throw new Error(document.kind === 'walk' ? '윗다리, 몸통, 아랫다리를 모두 갖춘 뒤 다시 확정해 주세요.' : '뱀의 머리, 몸통, 꼬리를 모두 이은 뒤 다시 확정해 주세요.')
  const files = await Promise.all(TRAIL_PARTS.map(async (id) => {
    const part = document.parts[id]!
    const image = decodePng(await asset.blobs.get(part.image))
    if (image.width !== part.width || image.height !== part.height) throw new Error(`${trailPartName(document.kind, id)} 그림의 크기가 기록과 다릅니다`)
    if (!opaqueBox(image)) throw new Error(`${trailPartName(document.kind, id)} 그림이 비어 있습니다`)
    return { path: trailFile(id), bytes: encodePng(image) }
  }))
  return { trail, files }
}

// ── 원본 그림 ──

interface Source { stageId: string; version: number; frameId: string; label: string; facing: Direction; image: Rgba }

/** The confirmed pictures the parts can be cut from, drawn as they go to the game: the 기준 그림 and each drawn direction. */
async function sources(asset: AssetHandle): Promise<Source[]> {
  const draw = async (doc: PixelDocument, frameId: string): Promise<Rgba> =>
    finishImage(await renderFrame(doc, { blobs: asset.blobs }, frameId, BODY_KINDS), doc.palette, asset.meta.finish) as Rgba
  const touch = await new StageStore<PixelDocument>(asset, TOUCH).latestVersion()
  if (!touch) return []
  const base = motionFrames(touch.document).find(({ name }) => name === BASE_PICTURE)?.frames[0] ?? touch.document.frames[0]
  const facing = await bodyBaseDirection(asset, touch.document)
  const found: Source[] = [{ stageId: TOUCH, version: touch.version, frameId: base.id, label: '기준 그림', facing, image: await draw(touch.document, base.id) }]
  const directions = await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion()
  for (const [name, frameId] of Object.entries(directions?.document.directions?.drawn ?? {})) {
    const direction = name as Direction
    found.push({ stageId: DIRECTIONS_STAGE, version: directions!.version, frameId, label: DIRECTION_WORDS[direction], facing: direction,
      image: await draw(directions!.document, frameId) })
  }
  return found
}

async function cutParts(asset: AssetHandle, doc: TrailDoc, { source, boxes }: Pick<Extract<TrailAction, { kind: 'cut' }>, 'source' | 'boxes'>): Promise<TrailDoc> {
  const from = (await sources(asset)).find(({ stageId, frameId }) => stageId === source.stageId && frameId === source.frameId)
  if (!from) throw new Error('자를 원본 그림이 없습니다. 손질을 확정한 뒤 다시 열어 주세요.')
  if (![0, 1, 2, 3].includes(source.turns)) throw new Error('돌린 횟수가 올바르지 않습니다')
  const { tilt } = readTilt(source.tilt)
  const image = turned(from.image, source.turns, tilt)
  const next: TrailSource = { stageId: from.stageId, version: from.version, frameId: from.frameId, turns: source.turns, ...(tilt && { tilt }) }
  const same = !!doc.source && doc.source.stageId === next.stageId && doc.source.frameId === next.frameId && doc.source.turns === next.turns && doc.source.tilt === next.tilt
  const { kind } = doc
  const words = trailWords(kind)
  let legs = doc.kind === 'walk' && same ? doc.legs : []
  // A part not asked for stays, unless it was cut from another picture.
  const parts: TrailDoc['parts'] = Object.fromEntries(Object.entries(doc.parts).filter(([, part]) => same || !part.box))
  for (const id of TRAIL_PARTS) {
    if (!boxes[id]) continue
    const box = readBox(boxes[id], trailPartName(kind, id))
    if (box.width < TRAIL_BOX_MIN || box.height < TRAIL_BOX_MIN) throw new Error(`${words[id]} 상자는 가로세로 ${TRAIL_BOX_MIN}px보다 작을 수 없습니다`)
    if (box.x + box.width > image.width || box.y + box.height > image.height) throw new Error(`${words[id]} 상자가 그림 밖으로 나갔습니다`)
    // The leg joins toward the body, and the lower leg toward the upper one.
    const near = id === 'tail' ? boxes.head ?? parts.head?.box ?? boxes.body ?? parts.body?.box : boxes.body ?? parts.body?.box
    const toward = near && [near.x + near.width / 2 - box.x, near.y + near.height / 2 - box.y]
    const cut = crop(image, box.x, box.y, box.width, box.height)
    const part: TrailPart = { image: await asset.blobs.put(encodePng(cut), 'png'), width: box.width, height: box.height, box,
      from: { stageId: from.stageId, version: from.version, finish: finishOn(asset.meta.finish) ? asset.meta.finish : null }, ...firstJoints(id, cut, kind, toward) }
    // The joint stays on the same pixel of the same picture while its box is dragged.
    const old = same ? doc.parts[id] : undefined
    if (old?.box) {
      const moved = (point: TrailPoint): TrailPoint => [point[0] + old.box!.x - box.x, point[1] + old.box!.y - box.y]
      if (id === 'body') legs = movedLegs(legs, old, part, moved)
      const kept = Object.fromEntries(trailJoints(kind)[id].map((joint) => [joint, moved(old[joint]!)]))
      const inside = Object.values(kept).every(([x, y]) => x >= 0 && y >= 0 && x < box.width && y < box.height)
      if (inside && !jointProblem(id, { ...part, ...kept }, kind)) Object.assign(part, kept)
    } else if (id === 'body' && same && doc.parts.body) legs = movedLegs(legs, doc.parts.body, part)
    parts[id] = part
  }
  return parseTrailDoc({ ...doc, source: next, parts, ...(doc.kind === 'walk' ? { legs } : { joined: same ? doc.joined : EMPTY_TRAIL.joined }) })
}

const translucent = ({ data }: Rgba): boolean => data.some((alpha, i) => i % 4 === 3 && alpha > 0 && alpha < 255)
const translucentWords = (kind: TrailKind, id: TrailPartId): string => `${trailWords(kind)[id]} 그림에 반투명한 칸이 있습니다. 완전히 투명하거나 불투명한 칸만 있는 PNG를 넣어 주세요.`

async function putPicture(asset: AssetHandle, doc: TrailDoc, { part: id, png }: Extract<TrailAction, { kind: 'picture' }>): Promise<TrailDoc> {
  if (!TRAIL_PARTS.includes(id)) throw new Error('모르는 부위입니다')
  let image: Rgba
  try {
    image = decodePng(png)
  } catch {
    throw new Error('PNG 그림을 읽을 수 없습니다. 다른 파일을 골라 주세요.')
  }
  const { width, height } = image
  const word = trailWords(doc.kind)[id]
  if (width > TRAIL_PICTURE_MAX || height > TRAIL_PICTURE_MAX) throw new Error(`${word} 그림이 ${width}×${height}px입니다. 한 변이 ${TRAIL_PICTURE_MAX}px 이하인 그림을 넣어 주세요.`)
  if (width < TRAIL_BOX_MIN || height < TRAIL_BOX_MIN) throw new Error(`${word} 그림이 너무 작습니다. 가로세로 ${TRAIL_BOX_MIN}px 이상이어야 합니다.`)
  if (!opaqueBox(image)) throw new Error(`${word} 그림이 비어 있습니다.`)
  if (translucent(image)) throw new Error(translucentWords(doc.kind, id))
  const part: TrailPart = { image: await asset.blobs.put(encodePng(image), 'png'), width, height, ...firstJoints(id, image, doc.kind) }
  const legs = doc.kind === 'walk' && id === 'body' && doc.parts.body ? { legs: movedLegs(doc.legs, doc.parts.body, part) } : {}
  return parseTrailDoc({ ...doc, parts: { ...doc.parts, [id]: part }, ...legs })
}

// ── 검사와 화면 ──

/** Px from a joint to the nearest painted pixel: 0 when the joint sits on the paint. */
function reach(image: Rgba, [x, y]: TrailPoint): number {
  let best = Infinity
  for (let py = 0; py < image.height; py++) for (let px = 0; px < image.width; px++) {
    if (!image.data[(py * image.width + px) * 4 + 3]) continue
    best = Math.min(best, Math.hypot(Math.max(px - x, 0, x - px - 1), Math.max(py - y, 0, y - py - 1)))
  }
  return best
}

function findIssues(doc: TrailDoc, camera: AssetViewpoint, images: Partial<Record<TrailPartId, Rgba>>): TrailIssue[] {
  const issues: TrailIssue[] = []
  const words = trailWords(doc.kind)
  for (const id of TRAIL_PARTS) {
    const image = images[id]
    if (!image) issues.push({ id: `missing-${id}`, part: id, text: `${words[id]} 그림이 없습니다.`, block: true })
    else if (!opaqueBox(image)) issues.push({ id: `empty-${id}`, part: id, text: `${words[id]} 그림이 비어 있습니다. 상자를 그림 위로 옮겨 주세요.`, block: true })
    else if (!doc.parts[id]!.box && !doc.parts[id]!.from && translucent(image)) issues.push({ id: `alpha-${id}`, part: id, text: translucentWords(doc.kind, id), block: true })
  }
  if (issues.length) return issues
  const joint = (id: TrailPartId, name: 'front' | 'back'): number => reach(images[id]!, doc.parts[id]![name]!)
  const tell = (part: TrailPartId, where: string, gap: number, leg?: number): void => {
    if (gap > 0) issues.push({ id: `gap-${part}`, part, text: `${where} 사이에 ${Math.ceil(gap)}px쯤 틈이 보입니다.`, block: false, ...(leg !== undefined && { leg }) })
  }
  if (doc.kind === 'walk') {
    const hips = doc.legs.map(({ hip }) => reach(images.body!, hip))
    const widest = Math.max(...hips)
    tell('head', '몸통과 윗다리', widest + joint('head', 'front'), hips.indexOf(widest))
    tell('tail', '윗다리와 아랫다리', joint('head', 'back') + joint('tail', 'front'))
    return [...issues, ...legIssues(doc, camera)]
  }
  for (const id of ['head', 'tail'] as const) {
    if (!doc.joined[id]) issues.push({ id: `apart-${id}`, part: id, text: `${words[id]}가 몸통에 붙지 않았습니다.`, block: true })
  }
  const gaps = [
    ['head', '머리와 몸통', joint('head', 'back') + joint('body', 'front')],
    ['body', '몸통과 몸통', joint('body', 'front') + joint('body', 'back')],
    ['tail', '몸통과 꼬리', joint('body', 'back') + joint('tail', 'front')]
  ] as const
  for (const [part, where, gap] of gaps) tell(part, where, gap)
  return issues
}

async function partImages(asset: AssetHandle, doc: TrailDoc): Promise<Partial<Record<TrailPartId, Rgba>>> {
  return Object.fromEntries(await Promise.all(TRAIL_PARTS.flatMap((id) => {
    const part = doc.parts[id]
    return part ? [asset.blobs.get(part.image).then((bytes) => [id, decodePng(bytes)] as const)] : []
  })))
}

/** Parts that no longer look like what they were made from. */
async function findBehind(asset: AssetHandle, doc: TrailDoc, images: Partial<Record<TrailPartId, Rgba>>, found: Source[], rigs: TrailRig[]): Promise<TrailBehind[]> {
  const from = doc.source && found.find(({ stageId, frameId }) => stageId === doc.source!.stageId && frameId === doc.source!.frameId)
  const picture = from && turned(from.image, doc.source!.turns, doc.source!.tilt)
  const cutBehind = ({ box, from: made }: TrailPart, image: Rgba): TrailBehind['reason'] | null => {
    if (!box) return null
    if (!picture || box.x + box.width > picture.width || box.y + box.height > picture.height) return 'gone'
    if (samePicture(crop(picture, box.x, box.y, box.width, box.height), image)) return null
    // Before W221 a cut did not say what it was made from.
    if (!made || 'shapeId' in made || made.version < from!.version) return 'version'
    return sameFinish(made.finish, asset.meta.finish) ? null : 'finish'
  }
  const behind = await Promise.all(TRAIL_PARTS.map(async (id): Promise<TrailBehind[]> => {
    const part = doc.parts[id]
    if (!part) return []
    const reason = rigFrom(part) ? await rigBehind(asset, doc, id, rigs) : cutBehind(part, images[id]!)
    return reason ? [{ part: id, reason }] : []
  }))
  return behind.flat()
}

const BEHIND_WORDS: Record<TrailBehind['reason'], string> = {
  version: '그림을 만든 뒤 원본이 바뀌었습니다. 최신 판에서 다시 만들어 주세요.',
  finish: '그림을 자른 뒤 마무리 설정이 바뀌었습니다. 다시 만들어 주세요.',
  gone: '그림의 원본이 최신 판에 없습니다. 그림을 다시 골라 주세요.'
}

interface Checked { camera: AssetViewpoint; images: Partial<Record<TrailPartId, Rgba>>; behind: TrailBehind[]; issues: TrailIssue[]; found: Source[]; rigs: TrailRig[] }

async function check(asset: AssetHandle, doc: TrailDoc): Promise<Checked> {
  const camera = await trailCamera(asset) ?? 'top-down'
  const [images, found, rigs] = await Promise.all([partImages(asset, doc), sources(asset), trailRigs(asset, () => bodyBaseDirection(asset))])
  const [behind, moved] = await Promise.all([findBehind(asset, doc, images, found, rigs), movedEnds(asset, doc)])
  const issues = findIssues(doc, camera, images)
  const words = trailWords(doc.kind)
  for (const { part, reason } of behind) {
    const stageId = doc.parts[part]!.box ? doc.source?.stageId : doc.parts[part]!.from?.stageId
    // Another body setting has no 06, 07 or 08 yet: nothing newer to compare with.
    const unknown = reason === 'gone' && ![...found, ...rigs].some((made) => made.stageId === stageId)
    issues.push({ id: `behind-${part}`, part, block: !unknown,
      text: `${words[part]} ${unknown ? '그림의 원본 단계를 확정한 판이 없어, 지금 모습과 같은지 알 수 없습니다.' : BEHIND_WORDS[reason]}` })
  }
  for (const end of moved) {
    issues.push({ id: `joint-${end}`, part: end, block: false, text: doc.kind === 'walk'
      ? `${words[end]}의 관절을 부위에서 그대로 쓸 수 없어 옮겼습니다. 자리를 확인해 주세요.` : `${words[end]}와 몸통의 연결점을 부위에서 그대로 쓸 수 없어 옮겼습니다. 붙이며 확인해 주세요.` })
  }
  const reused = TRAIL_PARTS.find((id) => rigFrom(doc.parts[id]))
  if (reused && finishOn(asset.meta.finish)) {
    issues.push({ id: `finish-${reused}`, part: reused, text: '부위에서 가져온 그림에는 마무리가 들어가지 않습니다.', block: false })
  }
  return { camera, images, behind, issues, found, rigs }
}

/** What is wrong with the confirmed snake the next bundle would carry. One with `block` must not be sent. */
export async function trailSendIssues(asset: AssetHandle, selected?: TrailVersion): Promise<TrailIssue[]> {
  const trail = selected ?? await bundleTrail(asset)
  return trail ? (await check(asset, trail.document)).issues : []
}

async function refreshed(asset: AssetHandle, doc: TrailDoc): Promise<TrailDoc> {
  const { behind, rigs } = await check(asset, doc)
  const parts = behind.filter(({ reason }) => reason !== 'gone').map(({ part }) => part)
  const cuts = parts.filter((id) => doc.parts[id]!.box)
  let next = doc
  if (cuts.length) {
    next = await cutParts(asset, next, { source: doc.source!, boxes: Object.fromEntries(cuts.map((id) => [id, doc.parts[id]!.box])) })
  }
  const taken = new Map<string, Parameters<typeof reuseParts>[3]>()
  for (const id of parts) {
    const from = rigFrom(doc.parts[id])
    if (!from) continue
    const { stageId, turns, tilt, shapeId } = from
    const key = `${stageId}/${turns}/${tilt}`
    taken.set(key, { source: { stageId, turns, ...(tilt && { tilt }) }, parts: { ...taken.get(key)?.parts, [id]: shapeId } })
  }
  for (const picks of taken.values()) next = await reuseParts(asset, next, rigs, picks)
  return parseTrailDoc(next)
}

async function view(asset: AssetHandle): Promise<TrailView> {
  const [{ document: doc, done, undone, basicOnly }, latest] = await Promise.all([readWork(asset), latestTrail(asset)])
  const { camera, images, behind, issues, found, rigs } = await check(asset, doc)
  const hash = hashJson(doc)
  // Turned round to the right, one that looks to the left stands on its head where the floor is not seen from above.
  const upright = <T extends { facing: Direction }>(all: T[]): T[] => {
    const right = camera === 'top-down' ? all : all.filter(({ facing }) => !facing.endsWith('w'))
    return right.length ? right : all
  }
  return {
    hash, camera, doc, basicOnly, issues, behind,
    images: Object.fromEntries(Object.entries(images).map(([id, image]) => [id, pngUrl(encodePng(image))])),
    // One drawn along the floor of a quarter view is offered level first, and as it is.
    sources: upright(found).flatMap((from) => {
      const tilt = tiltToLevel(from.facing, camera, doc.kind)
      return tilt ? [{ ...from, image: turned(from.image, 0, tilt), tilt }, from] : [from]
    }).map(({ stageId, version, frameId, label, facing, image, ...rest }): TrailSourceView => {
      const { width, height } = image
      const { left, top, right, bottom } = opaqueBox(image) ?? { left: 0, top: 0, right: width - 1, bottom: height - 1 }
      return {
        id: `${stageId}/${frameId}`, ...('tilt' in rest && { tilt: rest.tilt }), stageId, version, frameId, label, turns: turnsToRight(facing),
        picture: pngUrl(encodePng(image)), width, height, paint: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
      }
    }),
    rigs: await Promise.all(upright(rigs).flatMap((rig) => {
      const tilt = tiltToLevel(rig.facing, camera, doc.kind)
      return tilt ? [rigView(asset, rig, tilt), rigView(asset, rig)] : [rigView(asset, rig)]
    })),
    undo: done.length > 0, redo: undone.length > 0,
    version: latest?.version ?? null, confirmed: latest?.documentHash === hash
  }
}

async function trailAsset(target: Target): Promise<AssetHandle> {
  const asset = await stageAsset(target)
  if (!await trailCamera(asset)) throw new Error('픽셀로 그린 캐릭터에서만 이동 방식을 만들 수 있습니다.')
  return asset
}

export async function openTrail(target: Target): Promise<TrailView> {
  return view(await trailAsset(target))
}

export async function changeTrail(target: Target, action: TrailAction): Promise<TrailView> {
  const first = await trailAsset(target)
  return withTaskGraphLock(first, async () => {
    const asset = await trailAsset(target)
    await refuseHeld(asset.dir, 'edit')
    const [work, camera] = [await readWork(asset), (await trailCamera(asset))!]
    if (action.kind === 'basicOnly') {
      await writeWork(asset, { ...work, basicOnly: action.on })
      return view(asset)
    }
    if (hashJson(work.document) !== action.hash) throw new Error(STALE)
    if (action.kind === 'confirm') {
      await confirm(asset, work.document)
      return view(asset)
    }
    if (action.kind === 'undo' || action.kind === 'redo') {
      const [from, to] = action.kind === 'undo' ? [work.done, work.undone] : [work.undone, work.done]
      const document = from.at(-1)
      if (!document) return view(asset)
      const [left, right] = [from.slice(0, -1), [...to, work.document]]
      await writeWork(asset, { ...work, document, ...(action.kind === 'undo' ? { done: left, undone: right } : { undone: left, done: right }) })
      return view(asset)
    }
    const changed = action.kind === 'cut' ? await cutParts(asset, work.document, action)
      : action.kind === 'picture' ? await putPicture(asset, work.document, action)
        : action.kind === 'reuse' ? parseTrailDoc(await reuseParts(asset, work.document, await trailRigs(asset, () => bodyBaseDirection(asset)), action))
          : action.kind === 'refresh' ? await refreshed(asset, work.document)
            : action.kind === 'kind' ? await switched(asset, work, action.to)
              : edited(work.document, action.doc)
    const document = legsMissing(changed) ? withFirstLegs(changed, decodePng(await asset.blobs.get(changed.parts.body!.image)), await rigHip(asset, changed), camera) : changed
    if (hashJson(document) !== action.hash) {
      await writeWork(asset, { ...work, document, done: [...work.done, work.document].slice(-UNDO_STEPS), undone: [] })
    }
    return view(asset)
  })
}

function edited(doc: TrailDoc, change: Extract<TrailAction, { kind: 'edit' }>['doc']): TrailDoc {
  if (doc.kind !== (change.kind ?? 'snake')) throw new Error(STALE)
  const parts = Object.fromEntries(Object.entries(doc.parts).map(([id, part]) => [id, { ...part, ...change.points[id as TrailPartId] }]))
  return parseTrailDoc({ ...doc, parts, ...(change.kind === 'walk' ? { legs: change.legs, stride: change.stride } : { count: change.count, joined: change.joined }) })
}

/** The other way to move: its last work, else its last confirmed one, else a start from the body and the picture of this one. */
async function switched(asset: AssetHandle, { document: doc, done }: Work, to: TrailKind): Promise<TrailDoc> {
  if (to !== 'snake' && to !== 'walk') throw new Error(`모르는 이동 방식입니다: ${String(to)}`)
  if (doc.kind === to) return doc
  const made = done.findLast(({ kind, parts }) => kind === to && Object.keys(parts).length > 0)
  if (made) return made
  for (const version of (await new StageStore(asset, TRAIL_STAGE).listVersions()).reverse()) {
    const { document } = await readTrailVersion(asset, version)
    if (document.kind === to) return document
  }
  const start: SnakeDoc | WalkDoc = to === 'walk' ? EMPTY_WALK : EMPTY_TRAIL
  // The two ways to move turn a picture back by different angles, so one turned for the other way is picked again.
  if (doc.source?.tilt || rigFrom(doc.parts.body)?.tilt) return start
  if (!doc.parts.body) return { ...start, source: doc.source }
  const { front: _front, back: _back, ...body } = doc.parts.body
  return { ...start, source: doc.source, parts: { body: { ...body, ...firstJoints('body', decodePng(await asset.blobs.get(body.image)), to) } } }
}

async function confirm(asset: AssetHandle, document: TrailDoc): Promise<void> {
  const blocked = (await check(asset, document)).issues.find(({ block }) => block)
  if (blocked) throw new Error(`확정하지 않았습니다. ${blocked.text}`)
  const documentHash = hashJson(document)
  const latest = await latestTrail(asset)
  if (latest?.documentHash === documentHash) throw new Error('이미 확정한 판입니다.')
  const version = (latest?.version ?? 0) + 1
  await writeJsonAtomic(versionPath(asset, version), {
    schemaVersion: 1, stageId: TRAIL_STAGE, version, committedAt: new Date().toISOString(), committedBy: 'human', documentHash, inputs: [], document
  })
}
