/**
 * W160: 06 상태 of a one-picture prop. One document holds a cut per state (`finish.states`), starting on the canvas and palette of
 * the confirmed 05 it was made from (`origin.inputs`). `kind-request.json` `states` names the states the prop has; without
 * it there is no 06 and the bundle is the one 05 sends.
 */
import { join } from 'node:path'
import { PROP_FINISH_STAGE, PROP_STATES, PROP_STATES_STAGE, PROP_STATE_LABELS, type PropColorChoice, type PropColorPreview, type PropState, type PropStatesView } from '../../shared/kinds'
import type { StageCheck, UpstreamChoice } from '../../shared/stages'
import { propPng } from './propStateColors'
import { openAsset, type AssetHandle } from '../asset'
import type { BlobRef } from '../blobs'
import type { EditChange } from '../edits'
import { exists, writeJsonAtomic } from '../fsx'
import { finishEdit } from '../kinds/finishChanges'
import { usedColors } from '../kinds/firstDraw'
import { resizedDocument } from '../kinds/propCanvas'
import type { KindRequestFile } from '../kinds/registry'
import { framePng } from '../kinds/run'
import { libraryPaths, openLibrary, readProfile } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { addFrame, deleteFrame, newCutId } from '../methods/pixel/frameChanges'
import { refuseHeld } from '../migrationHold'
import { decodePng, type Rgba } from '../png'
import { documentHash, StageStore, type DraftFile, type InputRef, type VersionFile } from '../stage'
import { readKindRequest } from './kinds'
import { pixelDocument, pngUrl } from './pictures'
import { graphLock, readPinned, versionRef } from './state'

type States = Partial<Record<PropState, string>>
type Shift = { x: number; y: number }

const statesOf = (doc: PixelDocument | null | undefined): States => doc?.finish?.kind === 'states' ? doc.finish.states : {}
const layerOf = (doc: PixelDocument): string => {
  const layer = doc.layers.find((item) => item.kind === 'pixel' && item.visible)
  if (!layer) throw new Error('그림을 넣을 보이는 레이어가 없습니다.')
  return layer.id
}

/** Layered props and door frames have no states: their other looks are layers and the set's own frames. */
const takesStates = (request: KindRequestFile): boolean =>
  request.settings.kind === 'prop' && !request.layered && !request.settings.prop.exitFrame

/** The painted box, `right` and `bottom` one past the last cell; null for an empty picture. */
export function paintedBox({ width, height, data }: Rgba): { left: number; top: number; right: number; bottom: number } | null {
  let left = width, top = height, right = 0, bottom = 0
  for (let i = 0; i < width * height; i++) {
    if (!data[i * 4 + 3]) continue
    const x = i % width
    const y = Math.floor(i / width)
    left = Math.min(left, x)
    right = Math.max(right, x + 1)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y + 1)
  }
  return right ? { left, top, right, bottom } : null
}

const samePicture = (a: Rgba, b: Rgba): boolean =>
  a.width === b.width && a.height === b.height && Buffer.from(a.data).equals(Buffer.from(b.data))

/** How far the same picture moved from `a` to `b` (그림판 크기 바꾸기), or null when it is another picture. */
function movedBy(a: Rgba, b: Rgba): Shift | null {
  const from = paintedBox(a)
  const to = paintedBox(b)
  if (!from || !to || from.right - from.left !== to.right - to.left || from.bottom - from.top !== to.bottom - to.top) return null
  const size = (from.right - from.left) * 4
  for (let y = 0; y < from.bottom - from.top; y++) {
    const i = ((from.top + y) * a.width + from.left) * 4
    const j = ((to.top + y) * b.width + to.left) * 4
    if (!Buffer.from(a.data.subarray(i, i + size)).equals(Buffer.from(b.data.subarray(j, j + size)))) return null
  }
  return { x: to.left - from.left, y: to.top - from.top }
}

/** A new document whose cuts all show `image`; `cuts` keeps the cut IDs a state had. */
function freshStates(present: PixelDocument, cuts: [PropState, string][], image: BlobRef): PixelDocument {
  const doc = pixelDocument(present.width, present.height, present.palette)
  doc.frames = cuts.map(([, id]) => ({ id, durationMs: 100 }))
  doc.layers = doc.layers.map((layer) => layer.kind === 'pixel'
    ? { ...layer, cels: Object.fromEntries(cuts.map(([, id]) => [id, { image, x: 0, y: 0, z: 0 }])) } : layer)
  return { ...doc, finish: { kind: 'states', states: Object.fromEntries(cuts) } }
}

/** The edit that makes `image` the cut's whole picture. */
function pictureChanges(doc: PixelDocument, frameId: string, image: BlobRef): EditChange[] {
  const target = layerOf(doc)
  return doc.layers.flatMap((layer, i): EditChange[] => {
    if (layer.kind !== 'pixel' && layer.kind !== 'fx') return []
    const { [frameId]: old, ...cels } = layer.cels
    if (!old && layer.id !== target) return []
    const after = layer.id === target ? { ...cels, [frameId]: { image: { hash: image.hash, ext: image.ext }, x: 0, y: 0, z: 0 } } : cels
    return [{ type: 'value', path: ['layers', i, 'cels'], before: structuredClone(layer.cels), after } as EditChange]
  })
}

/** The colours the pictures of these cuts are painted in, lower case. */
const paintedColors = async (asset: AssetHandle, doc: PixelDocument, cuts: string[]): Promise<Set<string>> =>
  new Set((await Promise.all(cuts.map(async (id) => usedColors(decodePng(await framePng(asset, doc, id)))))).flat())

/** `palette` with those of `more` it lacks that are painted. */
export function withPainted(palette: string[], more: string[], painted: Set<string>): string[] {
  const has = new Set(palette.map((color) => color.toLowerCase()))
  return [...palette, ...more.filter((color) => !has.has(color.toLowerCase()) && painted.has(color.toLowerCase()))]
}

/** Which colours leave the palette with a cut's picture: neither the prop nor another state has them. */
async function colorsOnlyIn(asset: AssetHandle, doc: PixelDocument, cut: string, prop: string[]): Promise<Set<string>> {
  const own = await paintedColors(asset, doc, [cut])
  const others = await paintedColors(asset, doc, Object.values(statesOf(doc)).filter((id) => id !== cut))
  for (const color of [...others, ...prop]) own.delete(color.toLowerCase())
  return own
}

export async function propGamePalette(asset: AssetHandle, request: KindRequestFile, id = asset.meta.profile?.gameId) {
  if (!id || !await exists(join(libraryPaths.profiles(asset.lib.root), id + '.json'))) return request.profile?.palette ?? null
  return (await readProfile(asset.lib, id)).palette
}

const pngReason = (state: PropState) => `${PROP_STATE_LABELS[state]} PNG 넣음`

async function lastPng(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument>) {
  const id = draft.history.done.at(-1)
  if (!id) return
  const edit = await stage.readEdit(id)
  return PROP_STATES.find(state => edit.author === 'human' && edit.reason === pngReason(state))
}

/** An undecided PNG with different colours only returns a preview. Nothing is written until the choice is made. */
export async function setPropState(target: { root: string; assetId: string }, state: PropState,
  picture: 'present' | 'undoPng' | PropColorChoice | null, seenHash: string | null): Promise<void | { preview?: PropColorPreview; removedLast?: boolean }> {
  if (!PROP_STATES.includes(state)) throw new Error('모르는 상태입니다.')
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  return graphLock(asset, async () => {
    await refuseHeld(asset.dir, 'edit')
    const request = await readKindRequest(asset)
    if (!request || !takesStates(request)) throw new Error('한 장 그림 소품에서만 상태 그림을 만들 수 있습니다. 문틀과 레이어 소품에는 만들지 않습니다.')
    const { states: had = [], ...rest } = request
    const stage = new StageStore<PixelDocument>(asset, PROP_STATES_STAGE)
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    if (had.length && (draft ? documentHash(draft.document) : null) !== seenHash) throw new Error('화면을 연 뒤 상태 그림이 바뀌었습니다. 다시 열어 주세요.')
    if (had.length && draft?.origin?.pending) throw new Error('실행 결과를 받거나 버린 뒤 상태를 바꿔 주세요.')
    const wanted = PROP_STATES.filter((name) => name === state ? picture !== null : had.includes(name))
    const save = (states = wanted) => writeJsonAtomic(join(asset.dir, 'kind-request.json'), { ...rest, ...(states.length && { states }) })
    if (picture === 'undoPng') {
      if (!draft || !had.includes(state) || await lastPng(stage, draft) !== state) throw new Error('되돌릴 PNG가 바뀌었습니다. 다시 열어 주세요.')
      const undone = await stage.undoEdit({ id: draft.history.done.at(-1)!, author: 'human', baseHash: documentHash(draft.document) })
      if (!undone) throw new Error('되돌릴 PNG가 없습니다.')
      const left = PROP_STATES.filter(name => statesOf(undone.document)[name])
      await save(left)
      return { removedLast: !left.length }
    }
    const finish = await new StageStore<PixelDocument>(asset, PROP_FINISH_STAGE).latestVersion()
    if (!finish) throw new Error('마무리를 먼저 확정해 주세요.')
    const doc = had.length ? draft?.document ?? null : null
    const cuts = statesOf(doc)
    if (picture === null) {
      const cut = cuts[state]
      if (doc && cut && wanted.length) {
        const { [state]: _gone, ...left } = cuts
        const changes = doc.frames.length > 1 ? deleteFrame(doc, cut) : []
        const made = draft?.origin?.inputs[0]
        const gone = await colorsOnlyIn(asset, doc, cut, (made ? await readPinned(asset, made) : finish).document.palette)
        const palette = doc.palette.filter((color) => !gone.has(color.toLowerCase()))
        if (palette.length < doc.palette.length) changes.push({ type: 'value', path: ['palette'], before: doc.palette, after: palette })
        await stage.saveEdit({ author: 'human', reason: `${PROP_STATE_LABELS[state]} 상태 지움`, baseHash: documentHash(doc),
          changes: [...changes, finishEdit(doc, { kind: 'states', states: left })] })
      }
      return save()
    }
    // A stage that goes on is drawn from the 05 it was made from; a newer 05 is asked about first (앞이 바뀜).
    const pin = doc && draft?.origin?.inputs[0]
    const base = pin ? await readPinned(asset, pin) : finish
    const palette = doc?.palette ?? base.document.palette
    const replaced = doc && cuts[state] ? await colorsOnlyIn(asset, doc, cuts[state], base.document.palette) : new Set<string>()
    const place = async (png: PropColorChoice) => {
      const game = await propGamePalette(asset, request)
      const kept = palette.filter((color) => !replaced.has(color.toLowerCase()))
      if (kept.length === palette.length) return propPng(png, base.document, palette, game)
      // The replaced picture's colours stay on offer, unless their places are needed.
      const first = propPng({ png: png.png }, base.document, palette, game)
      return propPng(png, base.document, 'preview' in first && first.preview.full ? kept : palette, game)
    }
    const result = picture === 'present' ? { bytes: await framePng(asset, base.document), palette } : await place(picture)
    if ('preview' in result) return result
    if (!paintedBox(decodePng(result.bytes))) throw new Error('빈 그림은 넣을 수 없습니다.')
    const image = await asset.blobs.put(result.bytes, 'png')
    const reason = picture === 'present' ? `${PROP_STATE_LABELS[state]} 상태 더함` : pngReason(state)
    const now = new Set(usedColors(decodePng(result.bytes)))
    const after = result.palette.filter((color) => now.has(color.toLowerCase()) || !replaced.has(color.toLowerCase()))
    const changes: EditChange[] = after.join() !== palette.join() ? [{ type: 'value', path: ['palette'], before: palette, after }] : []
    if (!doc) {
      const ref = versionRef(asset, finish)
      const first = freshStates(finish.document, wanted.map(name => [name, newCutId()]), image)
      const origin = { inputs: [ref], startedFrom: ref }
      if (picture === 'present') {
        await stage.replaceDraft(first, 'human', origin, draft)
        return save()
      }
      // An empty slot still needs one frame. Undo restores the present picture and removes the first state.
      const cut = statesOf(first)[state]!
      const empty = freshStates(finish.document, [[state, cut]], await asset.blobs.put(await framePng(asset, finish.document), 'png'))
      empty.finish = { kind: 'states', states: {} }
      const prior = (await stage.replaceDraft(empty, 'human', origin, draft)).document
      await stage.saveEdit({ author: 'human', reason, baseHash: documentHash(prior),
        changes: [...changes, ...pictureChanges(prior, cut, image), finishEdit(prior, first.finish!)] })
      return save()
    }
    const cut = cuts[state]
    if (cut) {
      await stage.saveEdit({ author: 'human', reason: picture === 'present' ? `${PROP_STATE_LABELS[state]}에 지금 모습 다시 넣음` : reason,
        baseHash: documentHash(doc), changes: [...changes, ...pictureChanges(doc, cut, image)] })
      return save()
    }
    const at = wanted.filter((name) => name !== state && cuts[name]).filter((name) => PROP_STATES.indexOf(name) < PROP_STATES.indexOf(state)).length
    const added = addFrame(doc, { at, durationMs: 100, cels: { [layerOf(doc)]: { image, x: 0, y: 0 } } })
    await stage.saveEdit({ author: 'human', reason, baseHash: documentHash(doc),
      changes: [...changes, ...added.changes, finishEdit(doc, { kind: 'states', states: { ...cuts, [state]: added.frameId } })] })
    await save()
  })
}

/**
 * The 06 draft on a newer 05 (앞이 바뀜). Either way it is pinned to the new version, so it has to be confirmed again before
 * it goes out. `keep` leaves the state pictures; `restart` moves them along when the prop only moved on its canvas, and
 * starts each state from the new present look when the picture changed.
 */
export async function statesOnNewProp(asset: AssetHandle, old: PixelDocument, used: InputRef, latest: InputRef, choice: UpstreamChoice): Promise<PixelDocument> {
  const [before, after] = [(await readPinned(asset, used)).document, (await readPinned(asset, latest)).document]
  const { width, height } = after
  const cuts = statesOf(old)
  const bytes = await framePng(asset, after)
  const shift = choice === 'keep' ? null : movedBy(decodePng(await framePng(asset, before)), decodePng(bytes))
  if (choice !== 'keep' && !shift) {
    return freshStates(after, PROP_STATES.flatMap((state) => cuts[state] ? [[state, cuts[state]] as [PropState, string]] : []), await asset.blobs.put(bytes, 'png'))
  }
  // The same colour may have been added in 06 and later appeared in 05 too. Keep what the state pictures are painted in.
  const palette = withPainted(after.palette, old.palette, await paintedColors(asset, old, Object.values(cuts)))
  if (palette.length > 256) throw new Error('마무리와 상태의 색을 합치면 256색을 넘습니다. 색을 줄인 뒤 다시 반영해 주세요.')
  if (choice === 'keep') {
    if (old.width !== width || old.height !== height) throw new Error('그림판 크기가 바뀌어 상태 그림을 그대로 쓸 수 없습니다. 「새 판에서 다시」를 눌러 주세요.')
    return { ...old, palette }
  }
  return { ...await resizedDocument(old, asset.blobs, { width, height }, shift!), palette }
}

const row = (id: string, label: string, level: StageCheck['level'], ok: boolean, text: string, amount: string, frameId: string | null): StageCheck =>
  ({ id, label, level, ok, text, amount, cells: [], cellCount: 0, frameId, candidateId: null, proposalId: null })

/** 06 상태: every state the prop names has its own drawn cut. Touching the canvas's edge or another floor is only told: the person sees whether it is right. */
export async function propStateChecks(asset: AssetHandle, doc: PixelDocument, inputs: InputRef[]): Promise<StageCheck[]> {
  const states = (await readKindRequest(asset))?.states ?? []
  const cuts = statesOf(doc)
  const missing = states.filter((state) => !cuts[state])
  const extra = doc.frames.length !== states.length - missing.length
  const checks = [row('states', '상태 그림', 'block', states.length > 0 && !missing.length && !extra,
    missing.length ? `${missing.map((state) => PROP_STATE_LABELS[state]).join(', ')} 그림이 없습니다. 아래에서 빈 자리를 눌러 만들어 주세요.`
      : extra ? '상태마다 한 컷씩이어야 합니다. 남는 컷을 지워 주세요.' : '상태마다 그림이 있습니다.', `${states.length - missing.length}/${states.length}장`, null)]
  const pin = inputs.find(({ stageId }) => stageId === PROP_FINISH_STAGE)
  if (!pin) return checks
  const present = decodePng(await framePng(asset, (await readPinned(asset, pin)).document))
  const stands = paintedBox(present)
  for (const state of states) {
    const frameId = cuts[state]
    if (!frameId) continue
    const label = PROP_STATE_LABELS[state]
    const image = decodePng(await framePng(asset, doc, frameId))
    const box = paintedBox(image)
    const drawn = !!box && !samePicture(image, present)
    checks.push(row(`${state}.drawn`, `${label} 그림`, 'block', drawn,
      drawn ? `${label} 그림이 있습니다.` : box ? `${label} 그림이 아직 지금 모습과 같습니다. AI로 그리거나 직접 고쳐 주세요.` : `${label} 그림이 비었습니다.`,
      drawn ? '있음' : box ? '지금 모습과 같음' : '빈 그림', frameId))
    if (!box || !stands) continue
    // Cut only where the prop itself keeps clear of the edge: a prop as wide as its canvas may touch the sides.
    const sides = [box.top === 0 && stands.top > 0 && '위', box.left === 0 && stands.left > 0 && '왼쪽', box.right === doc.width && stands.right < doc.width && '오른쪽'].filter(Boolean)
    checks.push(row(`${state}.edge`, `${label} 가장자리`, 'notice', !sides.length,
      sides.length ? `${label} 그림이 그림판 ${sides.join(', ')} 끝에 닿습니다. 잘린 곳이 보이면 손질의 「그림판 크기 바꾸기」로 자리를 늘려 주세요.` : '그림판 안에 있습니다.',
      sides.length ? `${sides.join(', ')} 닿음` : '맞음', frameId))
    const off = box.bottom - stands.bottom
    checks.push(row(`${state}.floor`, `${label} 바닥`, 'notice', off === 0,
      off ? `바닥에 닿는 자리가 지금 모습보다 ${Math.abs(off)}칸 ${off > 0 ? '아래' : '위'}입니다. 게임에서 상태가 바뀔 때 튀어 보입니다.` : '지금 모습과 같은 바닥에 섭니다.',
      off ? `${Math.abs(off)}칸 차이` : '맞음', frameId))
  }
  return checks
}

/** What 05 마무리 and 06 상태 show under the picture; undefined on a prop that takes no states. */
export async function propStatesView(asset: AssetHandle, request: KindRequestFile): Promise<PropStatesView | undefined> {
  if (!takesStates(request)) return
  const finish = await new StageStore<PixelDocument>(asset, PROP_FINISH_STAGE).latestVersion()
  const stage = new StageStore<PixelDocument>(asset, PROP_STATES_STAGE)
  const draft = request.states && await stage.hasDraft() ? await stage.readDraft() : null
  const version = request.states && !draft ? await stage.latestVersion() : null
  const doc = draft?.document ?? version?.document
  const cuts = statesOf(doc)
  const pin = (draft?.origin?.inputs ?? version?.inputs)?.[0]
  const base = pin ? (await readPinned(asset, pin)).document : finish?.document
  return {
    ...(draft && { undoPng: await lastPng(stage, draft) }),
    // A broken profile must not prevent opening old pictures. Drops still require a readable profile.
    gameColors: (await propGamePalette(asset, request).catch(() => request.profile?.palette))?.length ?? 0,
    present: base ? pngUrl(await framePng(asset, base)) : null,
    cells: await Promise.all(PROP_STATES.map(async (state) => {
      const frameId = request.states?.includes(state) ? cuts[state] ?? null : null
      return { state, frameId, preview: frameId && doc ? pngUrl(await framePng(asset, doc, frameId)) : null }
    })),
    why: finish ? null : '마무리를 먼저 확정해 주세요.'
  }
}

/** Why this 06 version may not go to the game now, or null: a newer 05, or a state taken away since. */
export async function propStatesStale(asset: AssetHandle, version: Pick<VersionFile<PixelDocument>, 'inputs' | 'document'>): Promise<string | null> {
  const pin = version.inputs.find(({ stageId }) => stageId === PROP_FINISH_STAGE)
  const latest = await new StageStore<PixelDocument>(asset, PROP_FINISH_STAGE).latestVersion()
  if (!pin || !latest || latest.version !== pin.version || latest.documentHash !== pin.hash) {
    return `상태 그림이 마무리 ${pin?.version ?? '?'}판에서 만들어졌습니다. 상태를 새 마무리에 맞춰 다시 확정한 뒤 보내 주세요.`
  }
  const states = (await readKindRequest(asset))?.states ?? []
  const gone = PROP_STATES.filter((state) => statesOf(version.document)[state] && !states.includes(state))
  return gone.length ? `${gone.map((state) => PROP_STATE_LABELS[state]).join(', ')} 상태를 지운 뒤 상태를 아직 확정하지 않았습니다. 확정한 뒤 보내 주세요.` : null
}
