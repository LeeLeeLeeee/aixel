import type { AssetOutput } from '../../../shared/assetInputs'
import { KIND_BUNDLE_FILES, type EffectJson, type ItemJson, type PropJson } from '../../../shared/kinds'
import { BACKGROUND_PAINT_STAGE, paintCutRect, paintCuts, type PaintDocument, type PaintSettings } from '../../../shared/paint'
import { sha256 } from '../../hash'
import { propExitFields } from '../../kinds/propCanvas'
import type { MethodContext, MethodExport } from '../../method'
import { blankImage, encodePng, type Rgba } from '../../png'
import { checkPaintDocument } from './checks'
import { compositePaint } from './composite'
import { blit, crop } from './runPixels'
import { readPaintRequest } from './settings'

async function finished(doc: PaintDocument, ctx: MethodContext) {
  if (!ctx.stage) throw new Error('보낼 확정 판을 골라 주세요.')
  const { settings, profile } = await readPaintRequest(ctx.stage.asset)
  const stageId = settings.kind === 'background' ? BACKGROUND_PAINT_STAGE : '04-fit'
  if (ctx.stage.id !== stageId) throw new Error(settings.kind === 'background' ? '배경 그림의 확정 판을 골라 주세요.' : '크기 맞춤의 확정 판을 골라 주세요.')
  const checks = await checkPaintDocument(doc, ctx.blobs, { stageId, settings })
  const blocker = checks.find(({ level }) => level === 'block')
  if (blocker) throw new Error(blocker.text)
  const image = await compositePaint(doc.schemaVersion !== 1
    ? { ...doc, layers: doc.layers.filter(layer => !layer.depth?.front) } : doc, ctx.blobs)
  const cuts = paintCuts(settings)
  return { settings, profile, frames: cuts ? Array.from({ length: cuts.count }, (_, i) => crop(image, paintCutRect(doc.canvas, cuts, i))) : [image] }
}

/** The game reads an effect's cuts from one row. */
function row(frames: Rgba[]): Rgba {
  if (frames.length === 1) return frames[0]
  const { width, height } = frames[0]
  const out = blankImage(width * frames.length, height)
  frames.forEach((frame, i) => blit(frame, out, { x: i * width, y: 0 }))
  return out
}

function filesFor(doc: PaintDocument, settings: PaintSettings) {
  if (settings.kind === 'item') {
    const json: ItemJson = { size: settings.item.size, grip: null }
    return { png: KIND_BUNDLE_FILES.item.picture, path: KIND_BUNDLE_FILES.item.json, json }
  }
  if (settings.kind === 'effect' && doc.layout?.kind === 'effect') {
    const { frameWidth, frameHeight, frameCount, durationMs, loop } = settings.effect
    const json: EffectJson = { sheet: {
      file: KIND_BUNDLE_FILES.effect.sheet, frameWidth, frameHeight, frameCount,
      durations: Array<number>(frameCount).fill(durationMs), loop, anchor: doc.layout.anchor, display: 'smooth'
    } }
    return { png: KIND_BUNDLE_FILES.effect.sheet, path: KIND_BUNDLE_FILES.effect.json, json }
  }
  if (settings.kind === 'prop' && doc.layout?.kind === 'prop') {
    const { footprint, tileSize, light } = settings.prop
    const json: PropJson = { footprint: [footprint.cols, footprint.rows], tileSize, anchor: doc.layout.anchor, collision: doc.layout.collision }
    if (light && doc.layout.lightAt) {
      const radius = { small: 64, medium: 96, large: 128 }[light.range]
      json.light = { color: light.color === 'warm' ? '#ffc773' : '#ffffff', radius, at: doc.layout.lightAt }
    }
    Object.assign(json, propExitFields(settings.prop))
    return { png: KIND_BUNDLE_FILES.prop.picture, path: KIND_BUNDLE_FILES.prop.json, json }
  }
  throw new Error('종류에 맞는 배치를 먼저 정해 주세요.')
}

export async function exportPaintFiles(doc: PaintDocument, ctx: MethodContext): Promise<MethodExport> {
  const { settings, frames } = await finished(doc, ctx)
  const kind = settings.kind === 'background' ? null : filesFor(doc, settings)
  const png = encodePng(row(frames))
  const files = kind ? [
    { path: kind.png, bytes: png },
    { path: kind.path, bytes: Buffer.from(JSON.stringify(kind.json, null, 2) + '\n') }
  ] : [{ path: 'background.png', bytes: png }]
  const layers = []
  if (settings.kind === 'background' && doc.schemaVersion !== 1) {
    for (const layer of doc.layers) {
      const { id, name } = layer
      const { speed, front, repeat } = layer.depth!
      const file = `layer-${id}.png`
      const bytes = encodePng(await compositePaint({ ...doc, layers: [layer] }, ctx.blobs))
      files.push({ path: file, bytes })
      layers.push({ id, name, file, sha256: sha256(bytes), speed, ...(repeat && { repeat: 'x' }), ...(front && { front }),
        ...(layer.standingY !== undefined && { standingY: layer.standingY }) })
    }
  }
  return {
    bundleVersion: 2,
    // W175: Workbench places it at 1× in any room.
    assetJson: { version: 1, kind: settings.kind, ...(layers.length && { layers }), ...(settings.kind === 'background' && !doc.originalSize && (settings.background.pixel || doc.pixel) && { pixel: true }) },
    files,
    rig: { body: null, weaponPart: false, hasPartRig: false },
    motions: []
  }
}

export async function paintOutput(doc: PaintDocument, ctx: MethodContext): Promise<AssetOutput> {
  const { settings, profile, frames } = await finished(doc, ctx)
  const camera = profile?.camera ?? (profile ? (profile.view === 'top' ? 'top-down' : 'side') : null)
  const anchor = doc.layout?.kind === 'prop' ? { x: doc.layout.anchor[0], y: doc.layout.anchor[1] } : doc.layout?.anchor ?? null
  const durationMs = settings.kind === 'effect' ? settings.effect.durationMs : 100
  const pictures = []
  for (const frame of frames) {
    const { hash } = await ctx.blobs.put(encodePng(frame), 'png')
    pictures.push({ blob: { hash, ext: 'png' as const }, durationMs, takenAtMs: null })
  }
  return {
    shape: 'picture-set', set: {
      schemaVersion: 1, view: settings.kind === 'prop' ? settings.prop.view : camera, canvas: { width: frames[0].width, height: frames[0].height },
      baseDirection: 'single', anchor, loop: settings.kind === 'effect' && settings.effect.loop,
      directions: [{ id: 'single', frames: pictures }]
    }
  }
}
