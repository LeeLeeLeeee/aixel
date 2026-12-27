/** W245 표정: what the screen reads and does. The AI steps are in faceRun.ts, the files in faceStore.ts. */
import { join } from 'node:path'
import { FACE_LIMITS, FACE_TIMINGS, takesFaces, type FaceAction, type FaceCheck, type FaceCut, type FaceExpressionView, type FaceMotionView, type FacePeakView, type FaceValues, type FaceView } from '../../shared/face'
import { changedParts, insetEar } from '../../shared/faceShape'
import { drawnCut, dropCut, faceMotion, splitCut, suddenTears } from '../../shared/faceTiming'
import { motionFileNameBad } from '../../shared/motions'
import { motionIdFor, saveAssetMeta, type AssetHandle } from '../asset'
import { makeFolder, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../methods/pixel/document'
import { decodePng, encodePng, type Rgba } from '../png'
import { StageStore } from '../stage'
import { withStageLock } from '../stageLock'
import { stageAsset } from './character'
import { asChecks, areaPicture, cheekRed, eyeNotices, faceColors, pictureArea, sameLines } from './facePicture'
import { makeMovedCuts, waitingCuts } from './faceRun'
import { calmOf, changeBook, expressionOf, newExpression, openPicture, parseValues, readBook, readPicture, type BookExpression, type BookMotion, type BookPeak, type Calm, type FaceBook } from './faceStore'
import { motionStageId, settingsPath, type MotionSettings } from './motions'
import { pngUrl } from './pictures'

type AssetTarget = { root: string; assetId: string }
type Face = { image: Rgba; values: FaceValues }
/** Redness the eye sees come, of 255. */
const RED_SEEN = 8

const url = (area: Uint8Array, size: Rgba): string => pngUrl(encodePng(areaPicture(area, size)))

/** What was worked out for a picture and its lines. The screen is read after every action, and most cuts stay as they were. */
const known = new Map<string, unknown>()
function once<T>(key: unknown, make: () => T): T {
  const hash = hashJson(key)
  if (!known.has(hash)) {
    if (known.size >= 600) known.delete(known.keys().next().value!)
    known.set(hash, make())
  }
  // The key names the kind of result, so what is there is what `make` gives.
  return known.get(hash) as T
}

async function peakView(asset: AssetHandle, rest: Face, calm: string, peak: BookPeak): Promise<FacePeakView> {
  const image = await openPicture(asset, peak.file), { values, edited, wrong, confirmed } = peak
  const parts = edited && changedParts(values, edited).filter((part) => part !== 'head')
  const area = once(['peak area', calm, rest.values, peak.file, values, edited ?? null], () => url(parts ? pictureArea(image, [{ image, values }], [values, edited], parts) : pictureArea(image, [rest, { image, values }], [rest.values, values]), image))
  return { picture: pngUrl(encodePng(image)), values, ...(edited && { edited }), area, confirmed: confirmed && !edited,
    checks: [...asChecks('block', wrong), ...asChecks('notice', once(['eyes', calm, rest.values, peak.file, values], () => eyeNotices(image, values, rest.image, rest.values)))] }
}

/** What is confirmed: the cuts as they play and their pictures. */
const motionHash = ({ cuts, drawn, values, peak }: BookMotion, peakFile: string): string =>
  hashJson({ cuts: cuts.map(({ id, ms, same }) => [same ?? id, ms]), pictures: Object.keys(values).map((id) => [id, id === peak ? peakFile : drawn[id]?.file ?? '']) })

async function motionView(asset: AssetHandle, rest: Face, calm: string, peak: BookPeak, motion: BookMotion): Promise<FaceMotionView> {
  const { cuts, values, hold, drawn } = motion, first = cuts[0].id
  const peakFace: Face = { image: await openPicture(asset, peak.file), values: peak.values }
  const pictures: Record<string, string> = { [first]: pngUrl(encodePng(rest.image)), [motion.peak]: pngUrl(encodePng(peakFace.image)) }
  const images: Record<string, Rgba> = { [motion.peak]: peakFace.image }
  const areas: Record<string, string> = {}, checks: FaceCheck[] = []
  for (const id of Object.keys(values)) {
    if (id === first) continue
    areas[id] = once(['cut area', calm, rest.values, peak.file, peak.values, values[id]], () => url(pictureArea(rest.image, [rest, peakFace], [rest.values, peakFace.values, values[id]]), rest.image))
    const shown = drawn[id]
    if (id === motion.peak || !shown || !sameLines(shown.values, values[id])) continue
    images[id] = await openPicture(asset, shown.file)
    pictures[id] = pngUrl(await readPicture(asset, shown.file))
    checks.push(...asChecks('block', shown.wrong, id), ...asChecks('notice', once(['eyes', calm, rest.values, shown.file, values[id]], () => eyeNotices(images[id], values[id], rest.image, rest.values)), id))
  }
  for (const cut of suddenTears(motion)) checks.push(...asChecks('notice', ['눈물이 한 컷에 생기거나 사라짐'], cut))
  const red = cuts.map((cut) => {
    const id = drawnCut(cut)
    return id === first ? 0 : pictures[id] === undefined ? null : cheekRed(images[id], values[id]) - cheekRed(rest.image, rest.values)
  })
  const most = red[cuts.findIndex((cut) => drawnCut(cut) === motion.peak)] ?? 0
  cuts.forEach(({ id }, i) => {
    const [a, b] = [red[i - 1], red[i]]
    if (Math.abs(most) >= RED_SEEN && a != null && b != null && Math.min(a / most, b / most) < .05 && Math.max(a / most, b / most) > .95) checks.push(...asChecks('notice', ['볼의 붉은 기가 한 컷에 바뀜'], id))
  })
  const { confirmed } = motion
  return { cuts, peak: motion.peak, hold, values, pictures, areas, checks, version: confirmed?.version ?? null, confirmed: confirmed?.hash === motionHash(motion, peak.file) }
}

async function viewOf(asset: AssetHandle, book: FaceBook): Promise<FaceView> {
  const newest = await calmOf(asset)
  const calm = book.source ? await calmOf(asset, book.source) : newest
  const empty = { picture: '', width: 0, height: 0, front: asset.meta.composition?.view === 'front', stale: false, rest: null, expressions: [], colors: 0 }
  if (!takesFaces(asset.meta.composition)) return { ...empty, why: '얼굴이 보이는 상반신이나 얼굴 그림에서 표정을 만듭니다' }
  if (!calm || !newest) return { ...empty, why: '손질을 먼저 확정해 주세요' }
  const { picture } = calm, rest = book.rest && { image: picture, values: book.rest.values }
  const own = faceColors([picture]).length
  const expressions = await Promise.all(book.expressions.map(async ({ id, name, request, timing, use, concepts, concept, peak, motion }): Promise<FaceExpressionView> => ({
    id, name, request, timing, use, concept,
    concepts: await Promise.all(concepts.map(async (one) => ({ id: one.id, picture: pngUrl(await readPicture(asset, one.file)) }))),
    peak: rest && peak && await peakView(asset, rest, calm.ref.hash, peak), motion: rest && peak && motion && await motionView(asset, rest, calm.ref.hash, peak, motion)
  })))
  const files = new Set(book.expressions.flatMap(({ peak, motion }) => [...(peak ? [peak.file] : []), ...Object.values(motion?.drawn ?? {}).map(({ file }) => file)]))
  const colors = faceColors([picture, ...await Promise.all([...files].map((file) => openPicture(asset, file)))]).length
  if (colors > FACE_LIMITS.colors) {
    const text = `평온과 표정을 합쳐 ${colors}색입니다(${FACE_LIMITS.colors}색까지)`
    for (const { peak, motion } of expressions) {
      if (peak) peak.checks.push({ level: 'block', text })
      if (motion) motion.checks.push({ level: 'block', text })
    }
  }
  return {
    why: own > FACE_LIMITS.colors ? `그림이 ${own}색이라 표정을 만들 수 없습니다(${FACE_LIMITS.colors}색까지)` : book.why,
    stale: newest.ref.hash !== calm.ref.hash, picture: pngUrl(encodePng(picture)), width: picture.width, height: picture.height,
    front: (asset.meta.composition?.view ?? 'front') === 'front', rest: book.rest, expressions, colors
  }
}

const inside = (values: FaceValues, size: Rgba): FaceValues => values.ears.length ? { ...values, ears: [insetEar(values.ears[0], size), insetEar(values.ears[1], size)] } : values

function needMotion(one: BookExpression): BookMotion {
  if (!one.motion) throw new Error('움직임이 아직 없습니다')
  return one.motion
}

function checkCuts(motion: BookMotion, cuts: FaceCut[]): FaceCut[] {
  const total = (list: readonly FaceCut[]): number => list.reduce((sum, { ms }) => sum + ms, 0)
  const same = cuts.length === motion.cuts.length && cuts.every((cut, i) => cut.id === motion.cuts[i].id)
  if (!same) throw new Error('컷이 바뀌었습니다. 다시 열어 주세요')
  if (cuts.some(({ ms }) => !Number.isInteger(ms) || ms < FACE_LIMITS.ms)) throw new Error(`한 컷은 ${FACE_LIMITS.ms}ms보다 짧을 수 없습니다`)
  if (total(cuts) !== total(motion.cuts)) throw new Error('전체 시간이 바뀌었습니다')
  return motion.cuts.map((cut, i) => ({ ...cut, ms: cuts[i].ms }))
}

/** The motion of a confirmed peak: made anew when the peak's lines changed, with the pictures that still fit kept. */
async function setMotion(asset: AssetHandle, calm: Rgba, rest: FaceValues, one: BookExpression): Promise<void> {
  const peak = one.peak!, old = one.motion
  if (!old || !sameLines(old.values[old.peak], peak.values)) one.motion = { ...faceMotion(rest, peak.values, one.timing, calm), drawn: old?.drawn ?? {} }
  if (one.motion!.from === peak.file) return
  one.motion!.from = peak.file
  await makeMovedCuts(asset, one.motion!, { image: calm, values: rest }, { image: await openPicture(asset, peak.file), values: peak.values })
}

/** Writes the expression as a motion of the asset, every cut as it plays: what a bundle takes. */
async function confirmMotion(asset: AssetHandle, calm: Calm, { name, request }: BookExpression, motion: BookMotion, peakFile: string): Promise<void> {
  const hash = motionHash(motion, peakFile), first = motion.cuts[0].id
  if (motion.confirmed?.hash === hash) return
  const { picture, ref } = calm
  const files = await Promise.all(Object.keys(motion.values).map(async (id) =>
    [id, id === first ? encodePng(picture) : await readPicture(asset, id === motion.peak ? peakFile : motion.drawn[id].file)] as const))
  const images = Object.fromEntries(await Promise.all(files.map(async ([id, bytes]) => [id, await asset.blobs.put(bytes, 'png')] as const)))
  const frames = motion.cuts.map(({ ms }, i) => ({ id: `f${i + 1}`, durationMs: ms }))
  const document: PixelDocument = {
    schemaVersion: PIXEL_SCHEMA_VERSION, width: picture.width, height: picture.height, palette: faceColors(files.map(([, bytes]) => decodePng(bytes))), frames, tags: [],
    layers: [{ id: 'picture', kind: 'pixel', name: '표정', visible: true, cels: Object.fromEntries(motion.cuts.map((cut, i) => [`f${i + 1}`, { image: images[drawnCut(cut)], x: 0, y: 0, z: 0 }])) }]
  }
  const settings: MotionSettings = {
    request: { name, description: request, frameCount: frames.length, loop: false },
    plan: { kind: 'draw', rows: frames.map(({ durationMs }) => ({ pose: '', durationMs, x: 0, y: 0 })) }, source: ref
  }
  const stage = new StageStore<PixelDocument>(asset, motionStageId(motionIdFor(asset.meta, name)))
  await makeFolder(stage.dir)
  await writeJsonAtomic(settingsPath(stage), settings)
  await stage.replaceDraft(document, 'human', { inputs: [ref], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  const { version } = await stage.commitVersion('human', [ref])
  await saveAssetMeta(asset)
  motion.confirmed = { hash, version }
}

async function act(asset: AssetHandle, book: FaceBook, action: Exclude<FaceAction, { type: 'open' }>): Promise<void> {
  const calm = await calmOf(asset, book.source)
  if (!calm) throw new Error('손질을 먼저 확정해 주세요')
  const { picture } = calm
  if (action.type === 'rest-save' || action.type === 'rest-confirm') {
    if (!book.rest) throw new Error('얼굴 자리를 먼저 읽어 주세요')
    if (action.type === 'rest-confirm') book.rest.confirmed = true
    else {
      const values = parseValues(action.values, picture)
      if (!sameLines(values, book.rest.values)) book.rest = { values, confirmed: false }
    }
    return
  }
  if (action.type === 'add') {
    const name = action.name.trim().normalize('NFC'), request = action.request.trim()
    if (!name || name.length > FACE_LIMITS.name || motionFileNameBad(name)) throw new Error(`표정 이름을 1~${FACE_LIMITS.name}자로 적어 주세요`)
    if (!request || request.length > FACE_LIMITS.request) throw new Error(`느낌을 1~${FACE_LIMITS.request}자로 적어 주세요`)
    if (name === '평온' || book.expressions.some((one) => one.name === name)) throw new Error('같은 이름의 표정이 있습니다')
    book.expressions.push(newExpression(name, request, action.timing ?? 'smile'))
    return
  }
  if (action.type === 'remove') {
    const { name } = expressionOf(book, action.id)
    // Its 판 stay on disk; the asset no longer has the motion.
    if (asset.meta.motions[name]) {
      delete asset.meta.motions[name]
      await saveAssetMeta(asset)
    }
    book.expressions = book.expressions.filter(({ id }) => id !== action.id)
    return
  }
  if (action.type === 'peaks-confirm') {
    if (!book.rest?.confirmed) throw new Error('얼굴 자리를 먼저 확정해 주세요')
    const { checksOf } = await blocking(asset, book)
    for (const id of action.ids) {
      const one = expressionOf(book, id)
      if (!one.peak || one.peak.edited) throw new Error(`「${one.name}」 정점을 다시 그린 뒤 확정해 주세요`)
      const block = checksOf(id, 'peak')[0]
      if (block) throw new Error(`「${one.name}」 정점 · ${block.text}`)
      one.peak.confirmed = true
      await setMotion(asset, picture, book.rest.values, one)
    }
    return
  }
  if (action.type === 'motions-confirm') {
    const { view, checksOf } = await blocking(asset, book)
    if (view.stale) throw new Error('손질이 바뀌었습니다. 얼굴 자리를 다시 읽어 주세요')
    const ones = action.ids.map((id) => expressionOf(book, id))
    for (const { id, name, peak, motion } of ones) {
      if (!motion) throw new Error(`「${name}」 움직임이 아직 없습니다`)
      if (!peak?.confirmed || peak.edited || !sameLines(peak.values, motion.values[motion.peak])) throw new Error(`「${name}」 정점을 먼저 확정해 주세요`)
      if (waitingCuts(motion).length) throw new Error(`「${name}」에 그리지 않은 컷이 있습니다`)
      const ends = [motion.cuts[0], motion.cuts[motion.cuts.length - 1]]
      if (ends.some((cut) => drawnCut(cut) !== motion.cuts[0].id)) throw new Error(`「${name}」의 첫 컷과 마지막 컷이 평온이 아닙니다`)
      const block = checksOf(id, 'motion')[0]
      if (block) throw new Error(`「${name}」 · ${block.text}`)
    }
    await withStageLock(join(asset.dir, '.export-lock'), async () => {
      for (const one of ones) await confirmMotion(asset, calm, one, one.motion!, one.peak!.file)
    })
    return
  }
  const one = expressionOf(book, action.id)
  if (action.type === 'change') {
    if (action.use !== undefined) one.use = action.use
    if (action.concept !== undefined) {
      if (!one.concepts.some(({ id }) => id === action.concept)) throw new Error('시안을 찾지 못했습니다')
      one.concept = action.concept
    }
    if (action.timing && action.timing !== one.timing) {
      if (!FACE_TIMINGS.includes(action.timing)) throw new Error('모르는 박자입니다')
      one.timing = action.timing
      if (one.motion && one.peak && book.rest) {
        one.motion = { ...faceMotion(book.rest.values, one.peak.values, one.timing, picture), drawn: {} }
        await setMotion(asset, picture, book.rest.values, one)
      }
    }
    return
  }
  if (action.type === 'peak-save' || action.type === 'peak-cancel') {
    if (!one.peak || !book.rest) throw new Error('정점이 아직 없습니다')
    const { edited: _edited, ...peak } = one.peak
    if (action.type === 'peak-cancel') one.peak = peak
    else {
      const values = inside(parseValues(action.values, picture, book.rest.values), picture)
      one.peak = sameLines(values, peak.values) ? peak : { ...peak, edited: values }
    }
    return
  }
  const motion = needMotion(one)
  if (action.type === 'cuts-save') motion.cuts = checkCuts(motion, action.cuts)
  if (action.type === 'cut-add') one.motion = splitCut(motion, action.after, picture)
  if (action.type === 'cut-remove') {
    one.motion = dropCut(motion, action.cut)
    // A reused picture may now belong to the cut that shows it next.
    for (const [id, values] of Object.entries(one.motion.values)) if (!one.motion.drawn[id]) {
      const drawn = Object.values(motion.drawn).find((other) => sameLines(other.values, values))
      if (drawn) one.motion.drawn[id] = drawn
    }
  }
  if (action.type === 'cut-values') {
    if (!motion.values[action.cut] || action.cut === motion.cuts[0].id || action.cut === motion.peak) throw new Error('이 컷의 선은 여기서 바꿀 수 없습니다')
    motion.values[action.cut] = inside(parseValues(action.values, picture, book.rest!.values), picture)
  }
}

async function blocking(asset: AssetHandle, book: FaceBook) {
  const view = await viewOf(asset, book)
  const checksOf = (id: string, what: 'peak' | 'motion'): FaceCheck[] =>
    view.expressions.find((one) => one.id === id)?.[what]?.checks.filter(({ level }) => level === 'block') ?? []
  return { view, checksOf }
}

export async function faceAction(target: AssetTarget, action: FaceAction): Promise<FaceView> {
  const asset = await stageAsset(target)
  if (action.type !== 'open') await changeBook(asset, (book) => act(asset, book, action))
  return viewOf(asset, await readBook(asset))
}

export { waitingCuts }
