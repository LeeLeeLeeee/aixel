import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { scenePrompt } from '../../shared/gameScene'
import { tilesetTileSize, type TilesetSettings } from '../../shared/tileKinds'
import { quarterGuide, quarterMask, quarterPartName, quarterParts, quarterPictureProblem, quarterPlacements, quarterSeamNotices, quarterSeams, quarterTileId, quarterTiles, QUARTER_BASES, QUARTER_LOWERS } from '../kinds/quarterTiles'
import { framePng } from '../kinds/run'
import { blankImage, decodePng, encodePng, type Rgba } from '../png'
import { pinnedAssetInputs, readFinishedMaterial } from './assetInputs'
import { lookCommand } from './drawCode'
import { commandText, tilePackChecks } from './tilePackRun'
import type { PreparedStageRun } from './runs'

function selectedParts(prepared: PreparedStageRun, settings: TilesetSettings) {
  const part = prepared.task.kind === 'stage' ? prepared.task.tilePack?.part : null
  return new Set(typeof part === 'string' ? [part] : part ?? quarterParts(settings))
}

export async function prepareQuarterPack(prepared: PreparedStageRun, folder: string, settings: TilesetSettings) {
  const { asset, baseDocument, resourceRoot, pythonPath, worker } = prepared
  if (!baseDocument || !pythonPath) throw new Error('타일 제작 실행을 다시 열어 주세요.')
  const selected = selectedParts(prepared, settings)
  const { width, height } = tilesetTileSize(settings)
  const paired = settings.lower.source !== 'empty'
  const ids = quarterParts(settings)
  const inputs = await pinnedAssetInputs(asset, prepared)
  const reference = Object.fromEntries(await Promise.all(inputs.map(async input => {
    const material = await readFinishedMaterial(asset.lib, input)
    const files = await Promise.all(material.doc.frames.slice(0, 4).map(async ({ id }, index) => {
      const file = `material-${input.slot}-${index + 1}.png`
      await writeFile(join(folder, file), await framePng(material.source, material.doc, id))
      return file
    }))
    return [input.slot, files]
  })))
  await mkdir(join(folder, 'masks'), { recursive: true })
  await mkdir(join(folder, 'previous'), { recursive: true })
  const guideIds = [...new Set(ids.map(id => quarterTileId(settings, quarterMask(settings, id))))]
  await Promise.all(guideIds.map(async id => {
    await writeFile(join(folder, 'masks', `${id}.png`), encodePng(quarterGuide(settings, quarterMask(settings, id))))
  }))
  await Promise.all(baseDocument.frames.filter(({ id }) => ids.includes(id)).map(async ({ id }) => {
    await writeFile(join(folder, 'previous', `${id}.png`), await framePng(asset, baseDocument, id))
  }))
  const parts = ids.map(id => ({ id, draw: selected.has(id), mask: `masks/${quarterTileId(settings, quarterMask(settings, id))}.png` }))
  await writeFile(join(folder, 'quarter.json'), JSON.stringify({
    width, height, palette: baseDocument.palette, parts, reference, room: quarterPlacements(settings), seams: quarterSeams(settings)
  }))
  const command = lookCommand({ resourceRoot, pythonPath }, folder, 'quarter_tile_look', worker)
  const guideWords = paired
    ? `Draw four full upper floor variants, four full lower floor variants, and each of the ${settings.layout - (settings.layout === 47 ? 1 : 2)} boundary pieces. Use the separate upper and lower reference lists in quarter.json. Blue guide pixels are lower ground. White and orange guide pixels are upper ground. Outside the diamond is transparent and every interior pixel is opaque. On transitions, use the same pattern as the matching full diamond in each region. Within the orange guide only, draw an irregular 2–4px material edge (grass tufts, crumbling earth, or a wet bank as appropriate). Keep its upper-material colors distinct from the lower material and continue both floors across every adjoining diamond. Match the mask classification exactly. Do not paint guide colors.`
    : 'Four full diamonds are floor variants and fourteen partial diamonds are the individual ground edges. Every alpha pixel must match its mask. The orange part of each mask indicates a 2–4px band just inside the exposed edge. Draw an individual, continuous moss, stone, wood or earth rim following that edge. Introduce small pixel clusters and bevels inside the outline. Blend the white interior into the same floor pattern as the full diamonds. Never treat the orange guide as paint. Never put a rim around the whole diamond or make an edge by just cropping a floor tile.'
  const prompt = `Draw a quarter-view ground tileset directly on the ${width}×${height} grid: ${[prepared.spec.request, scenePrompt('tileset', prepared.spec.defaults)].filter(Boolean).join('\n')}
Read quarter.json. These are diamonds seen from above, with ground on top and transparent space around the edge. Use material-*.png as references for the texture, lighting and colors. Draw with Pillow in draw.py using only the colors in quarter.json. Do not resize or transform the reference art.
Save out/<id>.png only for the requested parts (draw: true). ${guideWords} The full diamonds for each material share quiet edge pixels and vary the size, placement and lighting of the forms inside.
Match adjacent ground and rim pixels using seams in quarter.json (pixel indices are y * width + x, supplied for every compatible pair and projected orientation). Carry the rim across a join wherever two rims meet. Keep near-corner transitions subtle and avoid a visible diagonal boundary between any variants. Pick a coherent range with broad faces and ${prepared.spec.defaults.scene ? 'the requested lighting' : 'light from upper left'}; accents should be small and rare.
Run ${commandText(command)}. Inspect view/parts.png and view/room.png. Correct visible diagonal joins and anywhere the rim breaks up. Run the same command after editing draw.py. Leave the finished PNGs in out/.`
  await writeFile(join(folder, 'request.txt'), prompt)
  return { prompt, command, direct: true as const, write: true as const, followUp: async () => {
    const { problems, notices } = await quarterOutputs(prepared, folder, settings)
    const issues = [...problems, ...notices]
    return issues.length ? `Correct these issues in the requested parts and run ${commandText(command)} again:\n${issues.join('\n')}` : null
  } }
}

export async function quarterOutputs(prepared: PreparedStageRun, folder: string, settings: TilesetSettings) {
  const { asset, baseDocument } = prepared
  if (!baseDocument) throw new Error('타일 제작 실행을 다시 열어 주세요.')
  const { width, height, palette } = baseDocument
  const colors = new Set(palette)
  const selected = selectedParts(prepared, settings)
  const images = new Map<string, Rgba>()
  const problems: string[] = []
  const out = join(folder, 'out')
  const draft = prepared.task.kind === 'check'
  if (!draft && !(await lstat(out).catch(() => null))?.isDirectory()) {
    return { images, problems: ['out 폴더에서 마름모 그림을 읽을 수 없습니다.'], notices: [] }
  }
  if (settings.lower.source === 'empty') images.set('mask-0', blankImage(width, height))
  for (const id of quarterParts(settings)) {
    const name = quarterPartName(id)
    const file = join(out, `${id}.png`)
    let bytes: Buffer
    if (!draft && selected.has(id)) {
      const info = await lstat(file).catch(() => null)
      if (!info?.isFile() || info.size > 1_000_000) {
        problems.push(`${name} · 결과 PNG를 읽을 수 없습니다.`)
        continue
      }
      bytes = await readFile(file)
    } else {
      bytes = await framePng(asset, baseDocument, id)
    }
    if (bytes.length < 24 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
        bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
      problems.push(`${name} · ${width}×${height}px PNG가 필요합니다.`)
      continue
    }
    let image: Rgba
    try { image = decodePng(bytes) } catch {
      problems.push(`${name} · PNG를 열 수 없습니다.`)
      continue
    }
    const problem = quarterPictureProblem(image, quarterGuide(settings, quarterMask(settings, id)), colors)
    if (problem) problems.push(`${name} · ${problem}`)
    else images.set(id, image)
  }
  return { images, problems, notices: quarterSeamNotices(settings, images, selected) }
}

export async function completeQuarterPack(prepared: PreparedStageRun, folder: string, settings: TilesetSettings) {
  const { asset, baseDocument } = prepared
  if (!baseDocument) throw new Error('타일 제작 실행을 다시 열어 주세요.')
  const { images, problems, notices } = await quarterOutputs(prepared, folder, settings)
  if (problems.length) throw new Error(problems.join('\n'))
  const document = structuredClone(baseDocument)
  const layer = document.layers.find(entry => entry.kind === 'pixel' && entry.visible)
  if (!layer || layer.kind !== 'pixel') throw new Error('타일 그림을 넣을 보이는 픽셀 레이어가 없습니다.')
  const selected = selectedParts(prepared, settings)
  const ids = [...quarterParts(settings), ...(settings.lower.source === 'empty' ? ['mask-0'] : [])]
  const lower = settings.lower.source === 'empty' ? null : QUARTER_LOWERS[0]
  for (const id of ids) {
    if (!selected.has(id) && document.frames.some(frame => frame.id === id)) continue
    const image = await asset.blobs.put(encodePng(images.get(id)!), 'png')
    for (const entry of document.layers) if (entry.kind === 'pixel' || entry.kind === 'fx') delete entry.cels[id]
    layer.cels[id] = { image, x: 0, y: 0, z: 0 }
  }
  const previousFinish = document.finish
  document.frames = ids.map(id => ({ id, durationMs: 100 }))
  document.finish = {
    kind: 'tileset', tiles: quarterTiles(settings), lower: settings.layout === 47 ? lower : null, variants: { upper: QUARTER_BASES.slice(1), lower: lower ? QUARTER_LOWERS.slice(1) : [] },
    weights: previousFinish?.kind === 'tileset' ? previousFinish.weights : { upper: [25, 25, 25, 25], lower: lower ? [25, 25, 25, 25] : [1] }, harmonized: null
  }
  return { document, checks: tilePackChecks(notices, document.frames[0].id) }
}
