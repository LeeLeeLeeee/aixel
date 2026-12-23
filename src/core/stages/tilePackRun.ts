import { lstat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { TILE_PACK_BASES, TILE_PACK_PARTS, TILE_PACK_ROOM, TILE_PACK_ROOM_PARTS, tilePackLimit, tilePackRoomBase } from '../../shared/tilePack'
import type { StageCheck } from '../../shared/stages'
import { checkTilePackPicture, readTilePackPicture, reviewTilePair } from '../kinds/tilePack'
import { framePng } from '../kinds/run'
import { decodePng, encodePng, type Rgba } from '../png'
import { readPinned } from './state'
import { lookCommand } from './drawCode'
import { pixelDocument } from './pictures'
import type { PreparedStageRun } from './runs'

const commandText = (args: string[]) => args.map((arg) => '"' + arg.replace(/["\\$`]/g, '\\$&') + '"').join(' ')

// W167 game palette ramps, ordered from shade to highlight. Other palettes only use their own colors.
const GAME_RAMPS: Record<string, string[]> = {
  '돌': ['#323c39', '#595652', '#5a6570', '#696a6a', '#75828a', '#847e87', '#9badb7', '#a8a294', '#b4c4d2'],
  '흙과 가죽': ['#222034', '#3c2c32', '#45283c', '#5d454d', '#663931', '#8f563b', '#b57a4c', '#d9a066'],
  '풀': ['#26402f', '#4b692f', '#5a8a32', '#6abe30', '#8f974a', '#99e550', '#c0d860'],
  '살': ['#8f563b', '#c98462', '#d9a066', '#eec39a', '#ffe0c4'],
  '붉은 천': ['#45283c', '#7a2432', '#ac3232', '#d95763', '#ec7f62'],
  '금': ['#524b24', '#8a6f30', '#d9a52e', '#fbf236'],
  '보라': ['#222034', '#3f3f74', '#76428a', '#a884d0', '#d77bba'],
}

export async function prepareTilePackCli(prepared: PreparedStageRun, folder: string) {
  const { task, worker, baseDocument, asset, inputs, resourceRoot, pythonPath } = prepared
  if (task.kind !== 'stage' || !task.tilePack || !baseDocument || !pythonPath) return null
  const { part: only } = task.tilePack
  const size = baseDocument.width
  const wanted = TILE_PACK_PARTS.filter(({ id }) => !only || only === id)
  const confirmed = only ? baseDocument : prepared.tilePackReference ?? (inputs[0] && (await readPinned(asset, inputs[0])).document)
  const previous: Record<string, string> = {}
  if (confirmed?.width === size && confirmed.height === size) {
    const palette = new Set(baseDocument.palette)
    for (const [index, part] of TILE_PACK_BASES.entries()) {
      if (!confirmed.frames[index]) continue
      const bytes = await framePng(asset, confirmed, confirmed.frames[index].id)
      if (!checkTilePackPicture(decodePng(bytes), part, size, palette)) {
        previous[part.id] = `previous-${part.id}.png`
        await writeFile(join(folder, previous[part.id]), bytes)
      }
    }
  }
  if (baseDocument.finish?.kind === 'material') for (const part of baseDocument.finish.terrainPack?.pictures ?? []) {
    previous[part.id] = `previous-${part.id}.png`
    await writeFile(join(folder, previous[part.id]), await asset.blobs.get(part.picture))
  }
  const parts = TILE_PACK_PARTS.map((part) => ({ ...part, limit: tilePackLimit(part, size), draw: wanted.includes(part), previous: previous[part.id] }))
  const { cols, rows } = TILE_PACK_ROOM
  const ramps = Object.fromEntries(Object.entries(GAME_RAMPS)
    .map(([name, ramp]) => [name, ramp.filter((color) => baseDocument.palette.includes(color))] as const)
    .filter(([, ramp]) => ramp.length >= 3))
  const rampText = Object.entries(ramps).map(([name, ramp]) => `${name}: ${ramp.join(' → ')}`).join('\n')
  const backdrop = Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) => tilePackRoomBase(x, y)))
  await writeFile(join(folder, 'tiles.json'), JSON.stringify({ size, palette: baseDocument.palette, ramps, parts,
    room: { cols, rows, backdrop, pieces: TILE_PACK_ROOM_PARTS } }, null, 2))
  const command = lookCommand({ resourceRoot, pythonPath }, folder, 'tile_look', worker)
  const prompt = `Draw a cohesive game terrain pack for this request:
${prepared.spec.request}

Read tiles.json. Work directly at the final ${size}px cell grid. Write draw.py in the run folder and have it make out/<id>.png for each part marked draw. Use Pillow pixel, line and polygon operations at final resolution, with no antialiasing, image generation, resampling, or palette quantization. Use only the given palette's RGB colors and alpha 0 or 255. Use 4–6 ordered shades per material and about 16 colors total.
Use previous-base-1.png if present as the reference for color, forms and lighting. On a single-part redraw, preserve that tile's role and match all the other previous PNGs. Write only the requested PNGs.
First classify the requested material: is it assembled from separate fitted units, or a continuous mass? Use that decision throughout the surface and interior. For assembled materials, cover almost all of each inside piece with fitted units that interlock like the surface; only narrow recessed joints should show through. Stagger joints both vertically and horizontally, and let forms cross the implied cell grid. The joint between two lines of placed pieces should never run straight across the room. No separate objects floating over the base. Continuous materials should connect as a mass; let embedded details taper into it. Base and depth tiles must fill exactly one cell. Keep the same edge profile across all four bases so no contour stops abruptly or color jumps at the border when any two meet horizontally or vertically. Near and deep should show the same forms as the rest of the material, darker and at lower contrast, with fewer outlines. Each depth tile repeats; keep it free of strong stripes, recognizable objects and centered outlines. Draw any large or distinctive features in the multi-cell pieces.
Light from the upper left. Give each unit a broad main face, a clear lighter upper-left plane, and a shadow below only one or two steps darker in the same color family. Use related families across the whole material so color variation still reads as the same substance. Save the darkest tones for recessed joints or deep gaps. These game palette ramps run dark to light; use the compatible ones, or choose a ramp from the supplied palette for a different material:
${rampText || 'Choose cohesive same-hue shades from tiles.json.'}
For fitted units, bevel or round individual corners, including the ends of platforms. For continuous materials, taper exposed banks. At joins between pieces, fill the space left by rounded units with a narrow continuation of the material or its joints. Avoid a dark triangular notch at every piece end and a scallop on the underside wherever two pieces meet. Use the unit or bank contour to round a visibly exposed edge. The trim pieces replace a surface piece and both need a complete upper surface. If it fits the material, draw a 2–5 px uneven colored rim with thickness, several shade levels, and occasional visible droops. Decorations should attach to the underside and start at the top of their own cell. A part can extend at most 15% beyond its nominal width or height, up to limit. If marks exceed that area, redraw the marks.
Run this exact command: ${commandText(command)}. Open view/room.png and view/parts.png at 2×. Open view/seams.png to compare different base tiles side by side and four adjacent copies of each depth tile. Make one dedicated visual revision: remove grid lines, regularly spaced notches and any identifiable motif that repeats once per cell, connect isolated forms to their neighbors, check that faces and shadows stay in one material family, and soften square exposed corners. Run the same command after revising and leave the finished PNGs in out/.`
  await writeFile(join(folder, 'request.txt'), prompt)
  return { prompt, command, direct: true as const, write: true as const, followUp: async () => {
    const { problems, notices } = await tilePackOutputs(prepared, folder, true)
    const issues = [...problems, ...notices]
    return issues.length ? `Please check view/room.png and correct these issues in the requested parts, leaving the other parts untouched:\n${issues.join('\n')}\nRun ${commandText(command)} and leave the corrected PNGs in out/.` : null
  } }
}

async function tilePackOutputs(prepared: PreparedStageRun, folder: string, selectedOnly = false) {
  const { task, baseDocument: doc, asset } = prepared
  if (task.kind !== 'stage' || !task.tilePack || !doc) throw new Error('타일 제작 실행을 다시 열어 주세요.')
  const only = task.tilePack.part
  const images = new Map<string, Rgba>()
  const problems: string[] = [], notices: string[] = []
  const size = doc.width
  const colors = new Set(doc.palette)
  const base = doc.finish?.kind === 'material' ? doc.finish.terrainPack : undefined
  if (!(await lstat(join(folder, 'out')).catch(() => null))?.isDirectory()) {
    return { images, problems: ['out 폴더에서 타일 그림을 읽을 수 없습니다.'], notices }
  }
  for (const part of TILE_PACK_PARTS) {
    if (!only || part.id === only) {
      const result = await readTilePackPicture(folder, part, size, colors)
      if (result.problem) problems.push(result.problem)
      else if (result.image) images.set(part.id, result.image)
      continue
    }
    const frame = doc.frames.find(({ id }) => id === part.id)
    const saved = base?.pictures.find(({ id }) => id === part.id)
    if (frame) images.set(part.id, decodePng(await framePng(asset, doc, frame.id)))
    else if (saved) images.set(part.id, decodePng(await asset.blobs.get(saved.picture)))
  }
  const bases = TILE_PACK_BASES.map(({ id }) => [id, images.get(id)] as const)
  for (const [index, [id, image]] of bases.entries()) {
    if (!image) continue
    for (const [neighborIndex, [other, neighbor]] of bases.entries()) {
      if (!neighbor || (selectedOnly && only && only !== id && only !== other)) continue
      const across = reviewTilePair(image, neighbor, 'x')
      const down = reviewTilePair(image, neighbor, 'y')
      if (neighborIndex > index && across.repeated) notices.push(`${id}와 ${other}의 무늬가 같습니다.`)
      if ([across, down].some(({ seam, nearby }) => seam > Math.max(12, nearby * 2.4))) notices.push(`${id} → ${other}의 경계가 주변보다 두드러집니다.`)
    }
  }
  for (const id of ['near', 'deep']) {
    const image = images.get(id)
    if (!image || (selectedOnly && only && only !== id)) continue
    if ((['x', 'y'] as const).some((axis) => {
      const { seam, nearby } = reviewTilePair(image, image, axis)
      return seam > Math.max(12, nearby * 2.4)
    })) notices.push(`${id} 무늬의 반복 경계가 두드러집니다.`)
  }
  return { images, problems, notices }
}

export async function completeTilePackCli(prepared: PreparedStageRun, folder: string) {
  const { task, asset } = prepared
  if (task.kind !== 'stage' || !task.tilePack || !prepared.baseDocument) throw new Error('타일 제작 실행을 다시 열어 주세요.')
  const { width, palette } = prepared.baseDocument
  const { images, problems, notices } = await tilePackOutputs(prepared, folder)
  if (problems.length) throw new Error(problems.join('\n'))
  const only = task.tilePack.part
  const document = only ? structuredClone(prepared.baseDocument) : pixelDocument(width, width, palette)
  const old = prepared.baseDocument.finish
  const keep = old?.kind === 'material' ? old.terrainPack : undefined
  if (!only) document.frames = []
  const pictures: NonNullable<typeof keep>['pictures'] = []
  for (const { id, name, rule } of TILE_PACK_PARTS) {
    const retained = only && only !== id
    if (!rule && retained && document.frames.some((frame) => frame.id === id)) continue
    if (rule && retained) {
      const previous = keep?.pictures.find((part) => part.id === id)
      if (previous) {
        pictures.push(previous)
        continue
      }
    }
    const image = images.get(id)
    if (!image) throw new Error(`${name} 그림이 없습니다.`)
    const blob = await asset.blobs.put(encodePng(image), 'png')
    if (rule) pictures.push({ id, name, rule: rule.place === 'bottom' ? { ...rule, offset: [0, width] } : rule, picture: { hash: blob.hash, ext: 'png' } })
    else {
      const layer = document.layers.find((entry) => entry.kind === 'pixel' && entry.visible)
      if (!layer || layer.kind !== 'pixel') throw new Error('타일 그림을 넣을 보이는 픽셀 레이어가 없습니다.')
      if (only) {
        for (const entry of document.layers) if (entry.kind === 'pixel' || entry.kind === 'fx') delete entry.cels[id]
      }
      if (!document.frames.some((frame) => frame.id === id)) document.frames.push({ id, durationMs: 100 })
      layer.cels[id] = { image: blob, x: 0, y: 0, z: 0 }
    }
  }
  document.finish = { kind: 'material', route: 'drafts', swatch: null, terrainPack: { weights: only && keep ? keep.weights : [25, 25, 25, 25], pictures } }
  const checks: StageCheck[] = notices.map((text, index) => ({
    id: `tile-pack-${index}`, label: '타일 이음새와 반복', level: 'notice', ok: false, text,
    amount: '확인', cells: [], cellCount: 0, frameId: document.frames[0].id, candidateId: null, proposalId: null
  }))
  return { document, checks }
}
