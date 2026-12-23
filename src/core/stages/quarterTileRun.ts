import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tilesetTileSize, type TilesetSettings } from '../../shared/tileKinds'
import { quarterGuide, quarterMask, quarterPartName, quarterPictureProblem, quarterPlacements, quarterSeamNotices, quarterSeams, quarterTileId, QUARTER_BASES, QUARTER_PARTS, QUARTER_TILES } from '../kinds/quarterTiles'
import { framePng } from '../kinds/run'
import { blankImage, decodePng, encodePng, type Rgba } from '../png'
import { readFinishedMaterial } from './assetInputs'
import { lookCommand } from './drawCode'
import { commandText, tilePackChecks } from './tilePackRun'
import type { PreparedStageRun } from './runs'

function selectedParts(prepared: PreparedStageRun) {
  const part = prepared.task.kind === 'stage' ? prepared.task.tilePack?.part : null
  return new Set(typeof part === 'string' ? [part] : part ?? QUARTER_PARTS)
}

export async function prepareQuarterPack(prepared: PreparedStageRun, folder: string, settings: TilesetSettings) {
  const { asset, baseDocument, inputs, resourceRoot, pythonPath, worker } = prepared
  if (!baseDocument || !pythonPath) throw new Error('타일 제작 실행을 다시 열어 주세요.')
  const selected = selectedParts(prepared)
  const { width, height } = tilesetTileSize(settings)
  const material = inputs[0] ? await readFinishedMaterial(asset.lib, inputs[0]) : null
  const reference = material ? await Promise.all(material.doc.frames.slice(0, 4).map(async ({ id }, index) => {
    const file = `material-${index + 1}.png`
    await writeFile(join(folder, file), await framePng(material.source, material.doc, id))
    return file
  })) : []
  await mkdir(join(folder, 'masks'), { recursive: true })
  await mkdir(join(folder, 'previous'), { recursive: true })
  await Promise.all(QUARTER_TILES.map(async id => {
    await writeFile(join(folder, 'masks', `${id}.png`), encodePng(quarterGuide(settings, quarterMask(id))))
  }))
  await Promise.all(baseDocument.frames.filter(({ id }) => QUARTER_PARTS.includes(id)).map(async ({ id }) => {
    await writeFile(join(folder, 'previous', `${id}.png`), await framePng(asset, baseDocument, id))
  }))
  const parts = QUARTER_PARTS.map(id => ({ id, draw: selected.has(id), mask: `masks/${quarterTileId(quarterMask(id))}.png` }))
  await writeFile(join(folder, 'quarter.json'), JSON.stringify({
    width, height, palette: baseDocument.palette, parts, reference, room: quarterPlacements(settings), seams: quarterSeams(settings)
  }))
  const command = lookCommand({ resourceRoot, pythonPath }, folder, 'quarter_tile_look', worker)
  const prompt = `Draw a quarter-view ground tileset directly on the ${width}×${height} grid: ${prepared.spec.request}
Read quarter.json. These are diamonds seen from above, with ground on top and transparent space around the edge. Use material-*.png as references for the texture, lighting and colors. Draw with Pillow in draw.py using only the colors in quarter.json. Do not resize or transform the reference art.
Save out/<id>.png only for the requested parts (draw: true). Four full diamonds are floor variants and fourteen partial diamonds are the individual ground edges. Every alpha pixel must match its mask. The orange part of each mask indicates a 2–4px band just inside the exposed edge. Draw an individual, continuous moss, stone, wood or earth rim following that edge. Introduce small pixel clusters and bevels inside the outline. Blend the white interior into the same floor pattern as the full diamonds. Never treat the orange guide as paint. Never put a rim around the whole diamond or make an edge by just cropping a floor tile. The four full diamonds share quiet edge pixels and vary the size, placement and lighting of the forms inside.
Match adjacent ground and rim pixels using seams in quarter.json (pixel indices are y * width + x, supplied for every compatible pair and projected orientation). Carry the rim across a join wherever two rims meet. Keep near-corner transitions subtle and avoid a visible diagonal boundary between any variants. Pick a coherent range with broad faces and light from upper left; accents should be small and rare.
Run ${commandText(command)}. Inspect view/parts.png and view/room.png. Correct visible diagonal joins and anywhere the rim breaks up. Run the same command after editing draw.py. Leave the finished PNGs in out/.`
  await writeFile(join(folder, 'request.txt'), prompt)
  return { prompt, command, direct: true as const, write: true as const, followUp: async () => {
    const { problems, notices } = await quarterOutputs(prepared, folder, settings)
    const issues = [...problems, ...notices]
    return issues.length ? `Correct these issues in the requested parts and run ${commandText(command)} again:\n${issues.join('\n')}` : null
  } }
}

async function quarterOutputs(prepared: PreparedStageRun, folder: string, settings: TilesetSettings) {
  const { asset, baseDocument } = prepared
  if (!baseDocument) throw new Error('타일 제작 실행을 다시 열어 주세요.')
  const { width, height, palette } = baseDocument
  const colors = new Set(palette)
  const selected = selectedParts(prepared)
  const images = new Map<string, Rgba>([['mask-0', blankImage(width, height)]])
  const problems: string[] = []
  const out = join(folder, 'out')
  if (!(await lstat(out).catch(() => null))?.isDirectory()) {
    return { images, problems: ['out 폴더에서 마름모 그림을 읽을 수 없습니다.'], notices: [] }
  }
  for (const id of QUARTER_PARTS) {
    const name = quarterPartName(id)
    const file = join(out, `${id}.png`)
    let bytes: Buffer
    if (selected.has(id)) {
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
    const problem = quarterPictureProblem(image, quarterGuide(settings, quarterMask(id)), colors)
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
  const selected = selectedParts(prepared)
  for (const id of [...QUARTER_PARTS, 'mask-0']) {
    if (!selected.has(id) && document.frames.some(frame => frame.id === id)) continue
    const image = await asset.blobs.put(encodePng(images.get(id)!), 'png')
    for (const entry of document.layers) if (entry.kind === 'pixel' || entry.kind === 'fx') delete entry.cels[id]
    layer.cels[id] = { image, x: 0, y: 0, z: 0 }
  }
  const previousFinish = document.finish
  document.frames = [...QUARTER_PARTS, 'mask-0'].map(id => ({ id, durationMs: 100 }))
  document.finish = {
    kind: 'tileset', tiles: QUARTER_TILES, lower: null, variants: { upper: QUARTER_BASES.slice(1), lower: [] },
    weights: previousFinish?.kind === 'tileset' ? previousFinish.weights : { upper: [25, 25, 25, 25], lower: [1] }, harmonized: null
  }
  return { document, checks: tilePackChecks(notices, document.frames[0].id) }
}
