import { scenePrompt } from '../../shared/gameScene'
import { readFinishedMaterial } from './assetInputs'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { deepPair, DEPTH_VARIANTS, fittedRoomParts, TILE_PACK_ALL_PARTS, TILE_PACK_BASES, TILE_PACK_ROOM, TILE_PACK_ROOM_PARTS, tilePackLimit, tilePackParts, tilePackRoomBase, type TilePackLayout } from '../../shared/tilePack'
import type { StageCheck } from '../../shared/stages'
import type { TerrainPictureRule } from '../../shared/terrainDetail'
import { usedColors } from '../kinds/firstDraw'
import { checkTilePackPicture, copyTilePackBorder, readTilePackPicture, reviewTilePair, tilePackBorderDiff, tilePackHasFixedBorder, tilePackLikeness } from '../kinds/tilePack'
import { crop } from '../methods/paint/runPixels'
import { framePng } from '../kinds/run'
import { decodePng, encodePng, type Rgba } from '../png'
import { readPinned } from './state'
import { doorLeafReport } from './doorRoom'
import { drawsWithCode, lookCommand } from './drawCode'
import { readTileRequest } from './kinds'
import { pixelDocument } from './pictures'
import type { PreparedStageRun } from './runs'

const drawsPart = (id: string, only: string | string[] | null, assembled: boolean) =>
  !only || (typeof only === 'string' ? [only] : only).some(part =>
    id === part || assembled && part.startsWith('inside-') && id === deepPair(part))

const isTop = ({ rule }: { rule?: TerrainPictureRule }) => rule?.place === 'top'

const isAssembled = (doc: PreparedStageRun['baseDocument']) =>
  doc?.finish?.kind === 'material' && !!doc.finish.terrainPack?.pictures.some(({ rule }) =>
    'depth' in rule && rule.depth === 'deep')

/** The pack already in the document. A partial redraw keeps its set of tiles. */
function savedLayout(doc: PreparedStageRun['baseDocument']): TilePackLayout {
  if (isAssembled(doc)) return 'assembled'
  const pack = doc?.finish?.kind === 'material' ? doc.finish.terrainPack : undefined
  return pack?.pictures.some(({ id }) => id === 'deep-b') ? 'continuous' : 'single-depth'
}

export const commandText = (args: string[]) => args.map((arg) => '"' + arg.replace(/["\\$`]/g, '\\$&') + '"').join(' ')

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

interface BoxSwatch {
  size: number
  variants: number
  palette: string[]
  maxColors: number
  swatches: string[]
  name: string
  material?: boolean
}

export async function prepareBoxSwatch(prepared: PreparedStageRun, folder: string,
  options: { size: number; view: string; leaf: boolean; material?: boolean; variants: number; request: string; context: string[] }) {
  const { design, resourceRoot, pythonPath, worker } = prepared
  if (!design || !pythonPath) throw new Error('칸 크기 재질을 그릴 Python을 설정해 주세요.')
  if (!drawsWithCode(worker)) throw new Error('칸 크기 재질은 Codex 또는 Claude로 그려 주세요.')
  const { size, view, leaf, variants, context } = options
  const spec = boxSwatchSpec(prepared, size, leaf, variants, options.material)
  const { name, palette, maxColors } = spec
  const colors = palette.length ? 'using only the listed game palette colors' : `using at most ${maxColors} colors across each candidate`
  await writeFile(join(folder, 'box-swatch.json'), JSON.stringify(spec, null, 2))
  const command = lookCommand({ resourceRoot, pythonPath }, folder, 'tile_look', worker)
  const apart = leaf ? await doorLeafReport(prepared, folder, []) : null
  if (apart) {
    context.push(`The closed leaf must read apart from the wall it stands in and from the floor. Mean wall colors: ${Object.entries(apart.walls).map(([side, color]) => `${side} ${color}`).join(', ')}. Mean floor color: ${apart.floor}. The leaf's own mean color must differ from every one of these by at least ${apart.need} (Euclidean distance in OKLab). The app may lift the middle shades one step on the brighter walls and measures again after that, so aim well past the minimum. Compute the distances in draw.py. Move hue, saturation or lightness while the material still looks natural.`)
  }
  const prompt = `Draw ${name} for the ${view === 'quarter' ? 'quarter-view' : view === 'side' ? 'side-view' : 'top-down'} game: ${options.request}

Read box-swatch.json. Draw directly in draw.py with Pillow pixel, line and polygon operations, ${colors}. Use no image generation, resizing, antialiasing or semitransparency. Save out/<candidate>.png as specified in box-swatch.json. The app cuts, lights and assembles the finished pieces.
${spec.material
  ? `Each candidate is a ${size * variants}×${size} strip of ${variants} opaque ${size}×${size} game tiles in order. Use at least three colors per tile. Keep every form and seam that crosses an edge fixed across variants. Keep edge-crossing forms modest in size and brightness, and reserve the largest or brightest forms for the interior. Keep the outermost two rows and columns identical. Inside that boundary, vary the positions, sizes and face values of the main forms across variants; a single small mark is insufficient.
Use one light direction from the upper left for every form. Give each stone, earth clod, plank or tuft three readable groups of pixels: lit upper and left planes, a broad midtone face, and a darker lower and right plane. Draw the planes as contiguous areas rather than scattered speckles. Keep the seams, gaps or deepest overlaps in the darkest shade of the material, visibly darker than the shadow planes.
Keep the main forms in one color family. Any contrasting color, crack, moss patch or other conspicuous detail belongs to at most one variant and occupies only a small patch or one small form. Avoid details that make a repeating stripe. The supplied images are references only. Check every ordered pair of cells, including itself, left to right and top to bottom in the preview.`
  : leaf
  ? `Each candidate is one opaque ${size}×${size} sample. For wood, draw 3–4 vertical planks separated by dark one-pixel gaps. Use one brown family, ${prepared.spec.defaults.scene ? 'light and shade each plank according to the requested light' : 'light along the left edge and shade toward the right edge of each plank'}. Add only a few thin vertical grain lines. Use no purple or mottled patches. For other materials use the requested material with the same restrained detail. Draw only the leaf material. The app builds the jambs, opening, poses and locks.`
  : `Each candidate is a ${size * variants}×${size} horizontal strip of ${variants} opaque ${size}×${size} cells. Draw the base cell first: one color family, modest differences between stone faces, clean broad planes, no grass, bright flecks, strong reflections or outlier colors. ${prepared.spec.defaults.scene ? 'Light the edge facing the light and shade the opposite edge' : 'Light the top edge of each stone and shade its lower edge'} instead of putting patches on its face. Within the remaining cells, vary the face shades subtly. Use accents only when appropriate to the request. Keep most cells quiet and spread sparse moss, an occasional crack or a related stone hue across separate variant cells. Give each accent very little area. The app cycles existing wall slots, so repeating a distinct mark in several variants will make a stripe. Keep the joint layout and the outermost two pixel rows and columns identical in all the variants. Keep all accents away from the border.`}
Both axes must repeat without a hard boundary. Continue shapes and color across opposite edges. Run ${commandText(command)}, inspect view/parts.png and view/seams.png, including mixed variants, revise any visible join or repeating stripe, and run the same command again after revising.
${context.join('\n')}`
  await writeFile(join(folder, 'prompt.txt'), prompt)
  return { count: design.count, prompt, command, direct: true as const, followUp: async () => {
    const issues = await boxSwatchIssues(folder, spec)
    if (apart) {
      const { leaves } = (await doorLeafReport(prepared, folder, spec.swatches))!
      issues.push(...spec.swatches.flatMap((id, index) => leaves[id] && !leaves[id].ok ? [`${name} ${index + 1} · ${leaves[id].text}`] : []))
    }
    return issues.length ? `Review and correct the following, then run ${commandText(command)}:\n${issues.join('\n')}` : null
  } }
}

async function boxSwatchIssues(folder: string, spec: BoxSwatch) {
  if (!(await lstat(join(folder, 'out')).catch(() => null))?.isDirectory()) return ['재질 결과 폴더가 없습니다.']
  const issues: string[] = []
  for (const [index, id] of spec.swatches.entries()) {
    const name = `${spec.name} ${index + 1}`
    const file = join(folder, 'out', `${id}.png`)
    const width = spec.size * spec.variants
    const info = await lstat(file).catch(() => null)
    if (!info?.isFile() || info.size > 1_000_000) {
      issues.push(`${name} · 결과 PNG를 읽을 수 없습니다.`)
      continue
    }
    const bytes = await readFile(file)
    if (bytes.length < 24 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
        bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== spec.size) {
      issues.push(`${name} · ${width}×${spec.size} PNG 격자가 필요합니다.`)
      continue
    }
    let strip: Rgba
    try { strip = decodePng(bytes) } catch {
      issues.push(`${name} · PNG를 열 수 없습니다.`)
      continue
    }
    if (spec.material) {
      issues.push(...directMaterialIssues(strip, spec).issues.map(issue => `${name} · ${issue}`))
      continue
    }
    const colors = spec.palette.length ? spec.palette : usedColors(strip)
    if (!spec.palette.length && colors.length > spec.maxColors) {
      issues.push(`${name} · 최대 ${spec.maxColors}색까지 쓸 수 있습니다. 지금은 ${colors.length}색입니다.`)
    }
    const palette = new Set(colors)
    const cells = Array.from({ length: spec.variants }, (_, i) =>
      crop(strip, { x: i * spec.size, y: 0, width: spec.size, height: spec.size }))
    for (const [i, cell] of cells.entries()) {
      const label = spec.variants === 1 ? name : `${name} · ${i + 1}번째 칸`
      const problem = checkTilePackPicture(cell, { id, name: label }, spec.size, palette)
      if (problem) issues.push(problem)
      if (i > 0 && !matchesSwatchBorder(cells[0], cell)) {
        issues.push(`${label} · 가장자리 두 줄을 기본 칸과 맞춰 주세요.`)
      }
    }
    // Identical variant borders make checking the base's wrap sufficient for every pair.
    for (const axis of ['x', 'y'] as const) {
      const { seam, nearby } = reviewTilePair(cells[0], cells[0], axis)
      if (seam > Math.max(12, nearby * 2.4)) issues.push(`${name} · ${axis === 'x' ? '가로' : '세로'} 반복 경계가 두드러집니다.`)
    }
  }
  return issues
}

function directMaterialIssues(strip: Rgba, spec: BoxSwatch) {
  const issues: string[] = []
  const { size, variants, maxColors } = spec
  const palette = spec.palette.length ? spec.palette : usedColors(strip)
  if (strip.width !== size * variants || strip.height !== size) {
    return { palette, issues: [`직접 그린 재질은 ${size * variants}×${size} PNG가 필요합니다.`] }
  }
  if (!spec.palette.length && palette.length > maxColors) issues.push(`재질에 최대 ${maxColors}색까지 쓸 수 있습니다.`)
  const colors = new Set(palette)
  const cells = Array.from({ length: variants }, (_, i) => crop(strip, { x: i * size, y: 0, width: size, height: size }))
  for (const [i, cell] of cells.entries()) {
    const name = `${i + 1}번째 칸`
    const problem = checkTilePackPicture(cell, { id: name, name }, size, colors)
    if (problem) issues.push(problem)
    if (i > 0 && !matchesSwatchBorder(cells[0], cell)) {
      issues.push(`${name} · 가로·세로 이음새의 가장자리 두 줄을 기본 칸과 맞춰 주세요.`)
    }
    if (usedColors(cell).length < 3) issues.push(`${name} · 적어도 3색이 필요합니다.`)
  }
  for (const [i, a] of cells.entries()) for (const [j, b] of cells.entries()) {
    for (const axis of ['x', 'y'] as const) {
      const { seam, nearby } = reviewTilePair(a, b, axis)
      if (seam > Math.max(12, nearby * 2.4)) {
        issues.push(`${i + 1}번째 → ${j + 1}번째 칸 · ${axis === 'x' ? '가로' : '세로'} 이음새가 두드러집니다.`)
      }
    }
  }
  return { palette, issues }
}

export function verifyDirectMaterial(prepared: PreparedStageRun, strip: Rgba, size: number, variants: number): string[] {
  const { palette, issues } = directMaterialIssues(strip, boxSwatchSpec(prepared, size, false, variants, true))
  if (issues.length) throw new Error(issues.join('\n'))
  return palette
}

function matchesSwatchBorder(base: Rgba, variant: Rgba): boolean {
  const { width, height } = base
  return base.data.every((value, i) => {
    const x = Math.floor(i / 4) % width, y = Math.floor(i / (width * 4))
    return (x >= 2 && x < width - 2 && y >= 2 && y < height - 2) || value === variant.data[i]
  })
}

function boxSwatchSpec(prepared: PreparedStageRun, size: number, leaf: boolean, variants: number, material?: boolean): BoxSwatch {
  const { palette, maxColors } = prepared.spec.defaults
  return { size, variants, palette: palette?.map((color) => color.toLowerCase()) ?? [], maxColors, material, name: material ? '재질' : leaf ? '문짝 재질' : '벽 재질',
    swatches: Array.from({ length: prepared.design?.count ?? 0 }, (_, index) => `candidate-${index + 1}`) }
}

export async function verifyBoxSwatches(prepared: PreparedStageRun, folder: string, size: number, leaf: boolean, variants: number, material?: boolean): Promise<void> {
  const issues = await boxSwatchIssues(folder, boxSwatchSpec(prepared, size, leaf, variants, material))
  if (issues.length) throw new Error(issues.join('\n'))
}

export async function prepareTilePackCli(prepared: PreparedStageRun, folder: string) {
  const { task, worker, baseDocument, asset, inputs, resourceRoot, pythonPath } = prepared
  if (task.kind !== 'stage' || !task.tilePack || !baseDocument || !pythonPath) return null
  const { part: only } = task.tilePack
  const size = baseDocument.width
  const saved = only ? savedLayout(baseDocument) : null
  const varied = saved !== 'single-depth' && saved !== 'assembled'
  const fixedLayout = saved === 'single-depth' ? 'continuous' : saved
  const reference = only ? baseDocument : prepared.tilePackReference
  const material = !reference && asset.meta.kind === 'tileset' && inputs[0] ? await readFinishedMaterial(asset.lib, inputs[0]) : null
  const confirmed = reference ?? material?.doc ?? (inputs[0] && (await readPinned(asset, inputs[0])).document)
  const previous: Record<string, string> = {}
  if (confirmed?.width === size && confirmed.height === size) {
    const palette = new Set(baseDocument.palette)
    for (const [index, part] of TILE_PACK_BASES.entries()) {
      if (!confirmed.frames[index]) continue
      const bytes = await framePng(material?.source ?? asset, confirmed, confirmed.frames[index].id)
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
  const depthVariants = new Set(DEPTH_VARIANTS.map(({ id }) => id))
  const parts = TILE_PACK_ALL_PARTS.filter(({ id }) => varied || !depthVariants.has(id)).map((part) => {
    const assembledOnly = /^deep-[123]$/.test(part.id)
    const assembledSize = /^(surface|inside|trim|deep)-[123]$/.test(part.id) && part.rule && 'cells' in part.rule
      ? [part.rule.cells[0] * size, size] : undefined
    // The placement in tiles.json is the game's, so view/depth.png mixes the tiles as often as the game does.
    const rule = varied ? tilePackParts('continuous').find(({ id }) => id === part.id)?.rule ?? part.rule : part.rule
    return { ...part, ...(rule && { rule }), limit: isTop(part) ? assembledSize : tilePackLimit(part, size), draw: drawsPart(part.id, only, fixedLayout !== 'continuous'),
      previous: previous[part.id], ...(assembledOnly && { assembledOnly, derivedFrom: deepPair(part.id) }),
      ...(depthVariants.has(part.id) && { continuousOnly: true }),
      assembledSize }
  })
  const { cols, rows } = TILE_PACK_ROOM
  const ramps = Object.fromEntries(Object.entries(GAME_RAMPS)
    .map(([name, ramp]) => [name, ramp.filter((color) => baseDocument.palette.includes(color))] as const)
    .filter(([, ramp]) => ramp.length >= 3))
  const rampText = Object.entries(ramps).map(([name, ramp]) => `${name}: ${ramp.join(' → ')}`).join('\n')
  const backdrop = (depths: boolean) => Array.from({ length: rows }, (_, y) =>
    Array.from({ length: cols }, (_, x) => tilePackRoomBase(x, y, depths)))
  await writeFile(join(folder, 'tiles.json'), JSON.stringify({ size, palette: baseDocument.palette, ramps, parts, fixedLayout,
    room: { cols, rows, backdrop: backdrop(varied), pieces: TILE_PACK_ROOM_PARTS },
    assembledRoom: { cols, rows, backdrop: backdrop(false), pieces: fittedRoomParts() } }, null, 2))
  const command = lookCommand({ resourceRoot, pythonPath }, folder, 'tile_look', worker)
  const prompt = `Draw a cohesive game terrain pack for this request:
${[prepared.spec.request, scenePrompt('tileset', prepared.spec.defaults)].filter(Boolean).join('\n')}

Read tiles.json. Draw at the final ${size}px cell grid using Pillow pixel, line and polygon operations in draw.py. No resampling, antialiasing, image generation or palette quantization. Use only palette RGB, with alpha 0 or 255. Aim for 4–6 shades per material and about 16 colors total. Write out/<id>.png for each part marked draw that applies to the layout. Use previous PNGs when supplied and keep their appearance on a partial redraw.

Classify the material before drawing. On a full run write out/layout.json with {"layout":"assembled"} for separate fitted units such as masonry, brick or boards, or {"layout":"continuous"} for earth, snow or sand. On a redraw use fixedLayout from tiles.json and draw only the requested parts. Skip assembledOnly parts for continuous materials and continuousOnly parts for assembled ones.

Assembled. Each surface-N, inside-N and trim-N is one fitted unit. Fill one row at its assembledSize, with a 1–2px transparent half-joint on all four edges and individually bevelled corners. Keep a broad quiet face, ${prepared.spec.defaults.scene ? 'follow the requested lighting' : 'keep the light on the upper left'}, and draw no second unit inside a piece. The placement staggers horizontal joints between rows. Use base-1–4, near and deep as quiet, opaque bedding or mortar, one cell each, with no unit drawn in them. Derive deep-N from inside-N by copying it and remapping its existing RGB colors one or two steps darker in the same material ramp. Keep identical pixels of coverage, soften or merge outline shades and keep broad planes. Use derivedFrom or its previous PNG as the source. Break each surface stone corner in a different shape. Divide the face into a broad bright upper plane and a broad darker lower plane. Where moss belongs, let it cover the upper plane and hang over the front in two or three places across the surface set. Vary width, bevels and related shades. Use isolated cracks sparingly.

Continuous. Base and depth tiles fill exactly one cell. Keep the same edge profile across all four bases so no contour stops abruptly or color jumps when two tiles meet horizontally or vertically. Near and deep repeat the same forms with less contrast. Keep strong lines and recognizable features out of the repeated base and depth tiles.${varied ? ' Keep the forms different in each of the four bases, even when the ground is calm. Depth is background. It must stay calmer and lower in contrast than the surface and any character standing on it. Draw deep, deep-b and deep-c as one mass that the game mixes at random. Use a ground shade and at most two neighbors of it in the same ramp and hue. Leave two of the three almost empty, each with only a short faint break of its own, so they still differ. Give the third one or two faint planes of clearly different sizes. Shade a plane along one side only and let the other sides fade into the ground. Never draw an outline around a plane, because closed outlines join into an evenly spaced net when the tiles repeat. Allow at most one thin broken crack in a tile. All deep tiles share one edge profile, but no side may have a line or a tone running along it. Do not scatter dots, ovals or small marks, because the mix turns them into a polka-dot pattern. Draw near, near-b and near-c by the same rules, one step closer to the surface hue. The game lays near one cell deep below floors, beside walls and above ceilings, so it borders the deep tiles on any side and also repeats up and down. Give it no top, bottom or direction. Break the near tone and the deep ground shade into uneven interlocking patches over the whole tile, about half each, with both shades reaching all four edges. A row or a column of near tiles must not form a straight line, a stripe or saw teeth. Keep inside pieces in the upper part of their cell and let their lower outline sink into the same dark shade, so no straight line marks where the deep rows begin. Deep-d is a very rare tile. Take another deep tile and add one small, lopsided clump of three to five touching fragments of unequal size, taken from the requested material, off center and one shade lighter than its ground. It must read as part of the rock and never as an icon, a star, a plus or a sparkle.' : ''} Carry the material through the joins. Taper exposed banks and let embedded details merge into the mass. Where surface transitions to the interior, vary the lower edge in irregular runs of 2–6 pixels. Use a darker shade from the same material ramp at that boundary, then shade gradually into the deeper interior. Keep nearby interior close to the surface hue and avoid a straight stripe or a sudden hue shift. Larger forms can span multi-cell pieces. Each surface-N and trim-N canvas is exactly N cells wide and one cell tall, its limit in tiles.json, and nothing hangs past it. Inside pieces and the decoration may extend up to their limit. If any pixels exceed the area, redraw them.

Use ${prepared.spec.defaults.scene ? 'the requested' : 'upper-left'} lighting and shade each material within a coherent family. These ramps run from dark to light:
${rampText || 'Choose cohesive same-hue shades from tiles.json.'}
When the material calls for it, add an uneven 2–5px lip to trim, with thickness and occasional droops. Trim replaces a surface piece and needs a complete upper face. Start hanging decorations at the top of their own cell.

Run this exact command: ${commandText(command)}. Open view/room.png, view/parts.png and view/seams.png at 2×.${varied ? ' For continuous materials also open view/depth.png, a wide random mix of the depth tiles around a floor and a pit, as the game lays them. Redraw them if you can count a repeated mark, see the cell grid or see a straight line, a stripe or saw teeth along the near tiles below the floor or beside the pit walls.' : ''} Make one visual revision. On assembled materials check individual units, corners and narrow joints at all widths, stagger and deep rows. On continuous materials check recurring motifs, visible grid seams and platform ends. Run the same command after revising and leave the finished PNGs in out/.`
  await writeFile(join(folder, 'request.txt'), prompt)
  return { prompt, command, direct: true as const, write: true as const, followUp: async () => {
    const { problems, notices } = await tilePackOutputs(prepared, folder, true)
    const issues = [...problems, ...notices]
    return issues.length ? `Please check view/room.png and correct these issues in the requested parts, leaving the other parts untouched:\n${issues.join('\n')}\nRun ${commandText(command)} and leave the corrected PNGs in out/.` : null
  } }
}

async function tilePackOutputs(prepared: PreparedStageRun, folder: string, selectedOnly = false) {
  const { task, baseDocument: doc, asset } = prepared
  // A check of the working draft draws no part again: every picture comes from the draft.
  const draft = task.kind === 'check'
  const only = draft ? [] : task.kind === 'stage' ? task.tilePack?.part : undefined
  if (only === undefined || !doc) throw new Error('타일 제작 실행을 다시 열어 주세요.')
  const images = new Map<string, Rgba>()
  const problems: string[] = [], notices: string[] = [], faint: string[] = []
  const size = doc.width
  const colors = new Set(doc.palette)
  const base = doc.finish?.kind === 'material' ? doc.finish.terrainPack : undefined
  if (!draft && !(await lstat(join(folder, 'out')).catch(() => null))?.isDirectory()) {
    return { images, problems: ['out 폴더에서 타일 그림을 읽을 수 없습니다.'], notices, faint, layout: savedLayout(doc) }
  }
  let pack = savedLayout(doc)
  if (!only) {
    const file = join(folder, 'out', 'layout.json')
    const info = await lstat(file).catch(() => null)
    let layout: unknown
    if (info?.isFile() && info.size <= 256) {
      try { layout = JSON.parse(await readFile(file, 'utf8'))?.layout } catch { /* reported below */ }
    }
    if (layout !== 'assembled' && layout !== 'continuous') {
      return { images, problems: ['out/layout.json에 assembled 또는 continuous를 적어 주세요.'], notices, faint, layout: pack }
    }
    pack = layout
  }
  const assembled = pack === 'assembled'
  for (const part of tilePackParts(pack)) {
    if (drawsPart(part.id, only, assembled)) {
      const result = await readTilePackPicture(folder, part, size, colors)
      if (result.problem) problems.push(result.problem)
      else if (result.image) {
        const image = result.image
        const rule = part.rule
        // A top drawing larger than its cells pushes its neighbors away in the game and leaves bare ground.
        if (rule && 'cells' in rule && (assembled ? rule.place !== 'bottom' : isTop(part)) &&
          (image.width !== size * rule.cells[0] || image.height !== size)) {
          problems.push(`${part.id} · ${assembled ? '낱개 조각' : '윗면 조각'}에 ${size * rule.cells[0]}×${size} 격자가 필요합니다.`)
        } else images.set(part.id, image)
      }
      continue
    }
    const frame = doc.frames.find(({ id }) => id === part.id)
    const saved = base?.pictures.find(({ id }) => id === part.id)
    if (frame) {
      const image = decodePng(await framePng(asset, doc, frame.id))
      const problem = draft && checkTilePackPicture(image, part, size, colors)
      if (problem) problems.push(problem)
      images.set(part.id, image)
    }
    else if (saved) images.set(part.id, decodePng(await asset.blobs.get(saved.picture)))
  }
  if (assembled) for (const width of [1, 2, 3]) {
    const inside = images.get(`inside-${width}`), deep = images.get(`deep-${width}`)
    if (!inside || !deep) continue
    if (inside.width !== deep.width || inside.height !== deep.height ||
      deep.data.some((channel, i) => i % 4 === 3 && channel !== inside.data[i])) {
      problems.push(`deep-${width} · inside-${width}와 같은 크기와 윤곽으로 색만 바꿔 주세요.`)
    }
  }
  const bases = TILE_PACK_BASES.map(({ id }) => [id, images.get(id)] as const)
  const main = bases[0][1]
  if (!selectedOnly && main && asset.meta.kind === 'tileset' && !prepared.tilePackQuarter) {
    const settings = (await readTileRequest(asset))?.settings
    if (settings?.kind === 'tileset' && tilePackHasFixedBorder(settings.tileset) &&
      !checkTilePackPicture(main, TILE_PACK_BASES[0], size, colors)) {
      for (const [id, image] of bases.slice(1)) {
        if (image && drawsPart(id, only, assembled)) copyTilePackBorder(main, image, tilePackBorderDiff(main, image))
      }
    }
  }
  if (!assembled && main) {
    for (const [id, image] of bases.slice(1)) {
      if (!draft && !drawsPart('base-1', only, assembled) && !drawsPart(id, only, assembled)) continue
      if (image?.width !== main.width || image.height !== main.height) continue
      const likeness = tilePackLikeness(main, image)
      if (likeness === 'same') (draft ? faint : problems).push(`${id} · base-1과 거의 같습니다. 안쪽 무늬를 다르게 그려 주세요.`)
      if (likeness === 'faint') faint.push(`${id}와 base-1의 차이가 옅습니다.`)
    }
  }
  for (const [index, [id, image]] of bases.entries()) {
    if (!image) continue
    for (const [neighborIndex, [other, neighbor]] of bases.entries()) {
      if (!neighbor || (selectedOnly && only && !drawsPart(id, only, assembled) && !drawsPart(other, only, assembled))) continue
      const across = reviewTilePair(image, neighbor, 'x')
      const down = reviewTilePair(image, neighbor, 'y')
      if (!assembled && neighborIndex > index && across.repeated) notices.push(`${id}와 ${other}의 무늬가 같습니다.`)
      if ([across, down].some(({ seam, nearby }) => seam > Math.max(12, nearby * 2.4))) notices.push(`${id} → ${other}의 경계가 주변보다 두드러집니다.`)
    }
  }
  for (const place of ['near', 'deep']) {
    const ids = [...images.keys()].filter(id => id === place || new RegExp(`^${place}-[b-d]$`).test(id))
    for (const id of ids) for (const other of ids) {
      const image = images.get(id), neighbor = images.get(other)
      if (!image || !neighbor || (selectedOnly && only && !drawsPart(id, only, assembled) && !drawsPart(other, only, assembled))) continue
      const pairs = (['x', 'y'] as const).map(axis => reviewTilePair(image, neighbor, axis))
      if (id < other && pairs[0].repeated) notices.push(`${id}와 ${other}의 무늬가 같습니다.`)
      if (!pairs.some(({ seam, nearby }) => seam > Math.max(12, nearby * 2.4))) continue
      notices.push(id === other ? `${id} 무늬의 반복 경계가 두드러집니다.` : `${id} → ${other}의 경계가 주변보다 두드러집니다.`)
    }
  }
  return { images, problems, notices, faint, layout: pack }
}

export async function tilePackDraft(prepared: PreparedStageRun, folder: string) {
  const { problems, notices, faint } = await tilePackOutputs(prepared, folder)
  return { problems, notices: [...notices, ...faint] }
}

export async function completeTilePackCli(prepared: PreparedStageRun, folder: string) {
  const { task, asset } = prepared
  if (task.kind !== 'stage' || !task.tilePack || !prepared.baseDocument) throw new Error('타일 제작 실행을 다시 열어 주세요.')
  const { width, palette } = prepared.baseDocument
  const { images, problems, notices, faint, layout } = await tilePackOutputs(prepared, folder)
  const assembled = layout === 'assembled'
  if (problems.length) throw new Error(problems.join('\n'))
  const only = task.tilePack.part
  const document = only ? structuredClone(prepared.baseDocument) : pixelDocument(width, width, palette)
  const old = prepared.baseDocument.finish
  const keep = old?.kind === 'material' ? old.terrainPack : undefined
  if (!only) document.frames = []
  const pictures: NonNullable<typeof keep>['pictures'] = []
  for (const { id, name, rule } of tilePackParts(layout)) {
    const retained = only && !drawsPart(id, only, assembled)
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
  return { document, checks: tilePackChecks([...notices, ...faint], document.frames[0].id) }
}

export function tilePackChecks(notices: string[], frameId: string): StageCheck[] {
  return notices.map((text, index) => ({
    id: `tile-pack-${index}`, label: '타일 이음새와 반복', level: 'notice', ok: false, text,
    amount: '확인', cells: [], cellCount: 0, frameId, candidateId: null, proposalId: null
  }))
}
