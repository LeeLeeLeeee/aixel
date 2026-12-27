import { join } from 'node:path'
import type { WeaponCut, WeaponFills } from '../shared/exportPreview'
import type { AssetHandle } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { hashJson, sha256 } from './hash'
import type { PixelDocument, RigPartLayer } from './methods/pixel/document'
import { finishImage } from './methods/pixel/finishImage'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame, rigDrawOrder } from './methods/pixel/render'
import { blankImage, encodePng, paste, pixelAt, setPixel, type Rgba } from './png'
import type { StageStore } from './stage'
import { cutLayersOf, type KeptLayer } from './stages/cutLayers'
import { changedCells } from './stages/pictures'

const fillPath = (asset: AssetHandle) => join(asset.dir, 'weapon-fills.json')
export async function readFills(asset: AssetHandle): Promise<WeaponFills> {
  return await exists(fillPath(asset)) ? await readJson(fillPath(asset)) as WeaponFills : {}
}

export async function saveFills(asset: AssetHandle, cuts: WeaponCut[], changes: WeaponFills): Promise<void> {
  const saved = await readFills(asset)
  for (const [key, values] of Object.entries(changes)) {
    const cut = cuts.find(c => c.key === key)
    if (!cut || Object.entries(values).some(([i, color]) => !Object.hasOwn(cut.holes, i) || !cut.colors.includes(color))) {
      throw new Error('그림이 바뀌었습니다. 다시 읽고 채울 칸과 색을 확인해 주세요.')
    }
    if (Object.keys(values).length) saved[key] = values
    else delete saved[key]
  }
  await writeJsonAtomic(fillPath(asset), saved)
}

async function rigLayers(asset: AssetHandle, doc: PixelDocument, rig: RigPartLayer, id: string): Promise<KeptLayer[]> {
  const parts = rigDrawOrder(rig.parts.map(p => p.id), rig.frames[id] ?? [])
  return Promise.all(parts.map(async part => {
    const layer = { ...rig, frames: { [id]: [part] } }
    const image = await renderFrame({ ...doc, layers: [layer], groups: undefined }, { blobs: asset.blobs }, id, BODY_KINDS)
    return { id: part.partId, name: rig.parts.find(p => p.id === part.partId)?.name ?? '', image }
  }))
}

export function splitWeapon(layers: KeptLayer[], picture: Rgba, weapon: string) {
  const { width, height } = picture
  const index = layers.findIndex(l => l.id === weapon)
  if (index < 0 || layers.some(l => l.image.width !== width || l.image.height !== height)) return null
  const body = blankImage(width, height), hand = blankImage(width, height), torso = blankImage(width, height)
  const full = blankImage(width, height)
  layers.forEach(({ id, name, image }, i) => {
    paste(full, image, 0, 0)
    if (i === index) return
    paste(body, image, 0, 0)
    if (i > index) paste(hand, image, 0, 0)
    if (/torso|pelvis|몸통|골반/.test(id + name)) paste(torso, image, 0, 0)
  })
  if (changedCells(full, picture).length) return null
  const colors = new Set<string>()
  const holes: Record<number, string> = {}
  const at = (image: Rgba, x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height ? pixelAt(image, x, y) : null
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const color = pixelAt(body, x, y)
    if (color) colors.add(color)
    if (color || !pixelAt(full, x, y)) continue
    const near = (dx: number, dy: number) => {
      for (let i = 1; i <= 5; i++) if (at(body, x + dx*i, y + dy*i)) return true
      return false
    }
    if (!(near(0, 1) && near(0, -1) || near(1, 0) && near(-1, 0))) continue
    let best = Infinity
    for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) {
      const cloth = at(torso, x + dx, y + dy)
      const candidate = at(body, x + dx, y + dy)
      const distance = dx*dx + dy*dy + (cloth === candidate ? 0 : 100)
      if (!candidate || distance >= best) continue
      best = distance
      holes[y * width + x] = candidate
    }
  }
  return { body, hand, holes, colors: [...colors] }
}

export async function weaponlessMotion(asset: AssetHandle, name: string, doc: PixelDocument, weapon: string, saved: WeaponFills,
  stage?: StageStore<PixelDocument>) {
  const { width, height } = doc
  const frames = stage ? doc.frames : doc.frames.slice(0, 1)
  const body = blankImage(width * frames.length, height), hand = blankImage(body.width, height)
  const cuts: WeaponCut[] = []
  const rig = doc.layers.find((l): l is RigPartLayer => l.kind === 'rig-part' && l.visible)
  for (const [i, { id }] of frames.entries()) {
    const picture = await renderFrame(doc, { blobs: asset.blobs }, id, stage ? PREVIEW_KINDS : BODY_KINDS)
    // Optional cut layers can be missing even when their index and the confirmed picture remain.
    const layers = rig ? await rigLayers(asset, doc, rig, id) : stage && await cutLayersOf(asset, stage, picture).catch(() => null)
    const cut = layers && splitWeapon(layers, picture, weapon)
    if (!cut) return { name, cuts: [] }
    const png = encodePng(cut.body)
    const key = hashJson([stage?.stageId ?? name, id, sha256(png), cut.holes])
    const fills = saved[key] ?? {}
    cuts.push({ id, key, picture: 'data:image/png;base64,' + png.toString('base64'), width, height, holes: cut.holes, colors: cut.colors, fills })
    for (const [n, color] of Object.entries(fills)) {
      if (Object.hasOwn(cut.holes, n) && cut.colors.includes(color)) setPixel(cut.body, +n % width, Math.floor(+n / width), color)
    }
    paste(body, cut.body, i * width, 0)
    paste(hand, cut.hand, i * width, 0)
  }
  // Finish once. Outlining the hand alone would draw a seam across the sleeve.
  const finished = finishImage(body, doc.palette, asset.meta.finish, doc)
  if (finished !== body) {
    for (let i = 0; i < hand.data.length; i += 4) {
      if (hand.data[i + 3]) hand.data.set(finished.data.subarray(i, i + 4), i)
    }
  }
  return { name, cuts, sheets: { body: encodePng(finished).toString('base64'), hand: encodePng(hand).toString('base64') } }
}
