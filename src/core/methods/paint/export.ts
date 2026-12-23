import type { AssetOutput } from '../../../shared/assetInputs'
import { KIND_BUNDLE_FILES, type EffectJson, type ItemJson, type PropJson } from '../../../shared/kinds'
import { BACKGROUND_PAINT_STAGE, type PaintDocument, type PaintSettings } from '../../../shared/paint'
import { propExitFields } from '../../kinds/propCanvas'
import type { MethodContext, MethodExport } from '../../method'
import { encodePng } from '../../png'
import { checkPaintDocument } from './checks'
import { compositePaint } from './composite'
import { readPaintRequest } from './settings'

async function finished(doc: PaintDocument, ctx: MethodContext) {
  if (!ctx.stage) throw new Error('보낼 확정 판을 골라 주세요.')
  const { settings, profile } = await readPaintRequest(ctx.stage.asset)
  const stageId = settings.kind === 'background' ? BACKGROUND_PAINT_STAGE : '04-fit'
  if (ctx.stage.id !== stageId) throw new Error(settings.kind === 'background' ? '배경 그림의 확정 판을 골라 주세요.' : '크기 맞춤의 확정 판을 골라 주세요.')
  const checks = await checkPaintDocument(doc, ctx.blobs, { stageId, settings })
  const blocker = checks.find(({ level }) => level === 'block')
  if (blocker) throw new Error(blocker.text)
  return { settings, profile, png: encodePng(await compositePaint(doc, ctx.blobs)) }
}

function filesFor(doc: PaintDocument, settings: PaintSettings) {
  if (settings.kind === 'item') {
    const json: ItemJson = { size: settings.item.size, grip: null }
    return { png: KIND_BUNDLE_FILES.item.picture, path: KIND_BUNDLE_FILES.item.json, json }
  }
  if (settings.kind === 'effect' && doc.layout?.kind === 'effect') {
    const { frameWidth, frameHeight, durationMs, loop } = settings.effect
    const json: EffectJson = { sheet: {
      file: KIND_BUNDLE_FILES.effect.sheet, frameWidth, frameHeight, frameCount: 1,
      durations: [durationMs], loop, anchor: doc.layout.anchor, display: 'smooth'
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
  const { settings, png } = await finished(doc, ctx)
  const kind = settings.kind === 'background' ? null : filesFor(doc, settings)
  const files = kind ? [
    { path: kind.png, bytes: png },
    { path: kind.path, bytes: Buffer.from(JSON.stringify(kind.json, null, 2) + '\n') }
  ] : [{ path: 'background.png', bytes: png }]
  return {
    bundleVersion: 2,
    assetJson: { version: 1, kind: settings.kind },
    files,
    rig: { body: null, weaponPart: false, hasPartRig: false },
    motions: []
  }
}

export async function paintOutput(doc: PaintDocument, ctx: MethodContext): Promise<AssetOutput> {
  const { settings, profile, png } = await finished(doc, ctx)
  const camera = profile?.camera ?? (profile ? (profile.view === 'top' ? 'top-down' : 'side') : null)
  const anchor = doc.layout?.kind === 'prop' ? { x: doc.layout.anchor[0], y: doc.layout.anchor[1] } : doc.layout?.anchor ?? null
  const { hash } = await ctx.blobs.put(png, 'png')
  return {
    shape: 'picture-set', set: {
      schemaVersion: 1, view: settings.kind === 'prop' ? settings.prop.view : camera, canvas: doc.canvas,
      baseDirection: 'single', anchor, loop: settings.kind === 'effect' && settings.effect.loop,
      directions: [{ id: 'single', frames: [{ blob: { hash, ext: 'png' }, durationMs: settings.kind === 'effect' ? settings.effect.durationMs : 100, takenAtMs: null }] }]
    }
  }
}
