/**
 * W107: a tileset 시안 whose sides are described in words. The AI draws each side as its own repeating material picture,
 * the app cuts one tile from each and joins them on the island (`tilesetComposed`), so the boundary tiles always meet.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { REPEAT_LABELS, type TilesetSettings } from '../../shared/tileKinds'
import { outlineRule } from '../asset'
import { exists, writeJsonAtomic } from '../fsx'
import { composedIsland } from '../kinds/tileCompose'
import type { TileKindRequestFile } from '../kinds/tileRegistry'
import { tileStageSpec } from '../kinds/tileRun'
import { decodePng, encodePng, type Rgba } from '../png'
import { PIXEL } from './character'
import { checkPython, edgeIslandColors, readPixelReport, runPixelScript, stagePrompt, tileMaterialPictures, type PreparedStageRun } from './runs'

type TileSide = 'upper' | 'lower'
const SIDE_LABELS: Readonly<Record<TileSide, string>> = { upper: '위 재질', lower: '아래 재질' }
const VIEW_LABELS = { side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' } as const

/** The sides this 시안 request draws. None: the island is drawn whole (칠한 곳만, 경계 다듬기, a clear lower side). */
export function drawnSides({ design, task }: Pick<PreparedStageRun, 'design' | 'task'>, tile: TileKindRequestFile | null): TileSide[] {
  if (tile?.settings.kind !== 'tileset' || !design || design.band || (task.kind === 'redo' && task.redo.kind === 'painted')) return []
  const { view, upper, lower } = tile.settings.tileset
  if (lower.source === 'empty' || (view === 'side' && lower.source === 'words' && !lower.opaque)) return []
  return (['upper', 'lower'] as const).filter((side) => ({ upper, lower })[side].source === 'words')
}

const materialSettings = ({ tileSize, view }: TilesetSettings) =>
  ({ kind: 'material' as const, material: { tileSize, view, repeat: 'both' as const, variants: 1 } })

/** candidate-1 위, candidate-2 아래, candidate-3 위 …: a run that stops early still leaves whole pairs. */
const pictureNumber = (sides: TileSide[], design: number, side: number): number => (design - 1) * sides.length + side + 1

/** What each picture is and its own request, written as a material asset's request is. */
export async function drawnMaterialsPrompt(prepared: PreparedStageRun, tile: TileKindRequestFile, tileset: TilesetSettings, sides: TileSide[]): Promise<string> {
  const { ctx, spec, design, task, resourceRoot } = prepared
  const guide = await readFile(join(resourceRoot, 'resources', 'stages', '01-material.md'), 'utf8')
  const reason = task.kind === 'redo' ? task.redo.reason?.trim() ?? '' : ''
  const settings = materialSettings(tileset)
  const pictures = Array.from({ length: design!.count }, (_, n) => sides.map((side, s) =>
    `candidate-${pictureNumber(sides, n + 1, s)}.png · ${SIDE_LABELS[side]}`)).flat()
  const asks = sides.map((side) => {
    const choice = tileset[side]
    const request = choice.source === 'words' ? choice.description : ''
    return `## ${SIDE_LABELS[side]}\n${stagePrompt(ctx, { guide, spec: { ...spec, request }, tile: { ...tile, settings }, design, task, reason, rigScope: '' })}`
  })
  return [
    '재질을 한 장씩 따로 그립니다. 아래 번호 순서대로 그림마다 이미지 생성 도구를 한 번 부르고, 그 재질의 글과 「공통」 글만 전달합니다. 한 그림에 두 재질을 넣지 않습니다. 섬이나 경계도 그리지 않습니다. 앱이 재질을 타일셋으로 합칩니다.',
    pictures.join('\n'), ...asks,
    `## 공통\n${VIEW_LABELS[tileset.view]} · ${REPEAT_LABELS.both} 반복\n타일셋 전체 요청(분위기만 참고하고 다른 재질은 그리지 않습니다): ${spec.request}`
  ].join('\n\n')
}

interface JoinedDesign { file: string; note: string; materials: Partial<Record<TileSide, Uint8Array>> }

/** Joins the pictures a run left in `out/`. A 시안 whose pictures are not all there is left out. */
export async function joinDrawnMaterials(prepared: PreparedStageRun, tileset: TilesetSettings, sides: TileSide[], dir: string): Promise<JoinedDesign[]> {
  const out = join(dir, 'out')
  const joined: JoinedDesign[] = []
  const problems: unknown[] = []
  for (let n = 1; n <= prepared.design!.count; n++) {
    const stems = sides.map((_, s) => join(out, `candidate-${pictureNumber(sides, n, s)}`))
    if (!(await Promise.all(stems.map((stem) => exists(`${stem}.png`)))).every(Boolean)) continue
    try {
      const tiles: Partial<Record<TileSide, Rgba>> = Object.fromEntries(await Promise.all(sides.map(async (side, s) =>
        [side, await materialTile(prepared, tileset, sides, await readFile(`${stems[s]}.png`), join(dir, `material-${n}-${side}`))])))
      const island = await composedIsland(prepared.asset.lib.root, tileset, prepared.inputs, tiles)
      if (!island) throw new Error('위와 아래 재질을 합칠 수 없습니다.')
      const file = join(out, `tileset-${n}.png`)
      await writeFile(file, encodePng(island.image))
      const notes = await Promise.all(stems.map(async (stem) => await exists(`${stem}.note.txt`) ? (await readFile(`${stem}.note.txt`, 'utf8')).trim() : ''))
      joined.push({
        file, note: [...new Set(notes.filter(Boolean)), `${sides.map((side) => SIDE_LABELS[side]).join('과 ')}을 따로 그려 앱이 섬 모양대로 합쳤습니다.`].join('\n'),
        materials: Object.fromEntries(Object.entries(tiles).map(([side, tile]) => [side, encodePng(tile)]))
      })
    } catch (error) {
      problems.push(error)
    }
  }
  if (!joined.length && problems.length) throw problems[0]
  if (problems.length) {
    joined[0].note += `\n재질을 합치지 못한 시안 ${problems.length}장은 뺐습니다. ${problems[0] instanceof Error ? problems[0].message : String(problems[0])}`
  }
  return joined
}

/** 02's material fit on a drawn picture: the one tile that repeats best. */
async function materialTile(prepared: PreparedStageRun, tileset: TilesetSettings, sides: TileSide[], picture: Uint8Array, dir: string): Promise<Rgba> {
  const python = prepared.pythonPath ?? 'python3'
  const probe = await checkPython(python)
  if (!probe.ok) throw new Error(probe.error)
  const { characterHeight, maxColors, palette } = prepared.spec.defaults
  // 02 keeps every material colour, 64 at most: the drawn sides share what the material assets leave.
  const pinned = Object.values(await tileMaterialPictures(prepared)).flatMap((material) => material.palette)
  const room = Math.floor((64 - new Set(pinned).size) / sides.length)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'input.png'), picture)
  await writeJsonAtomic(join(dir, 'input.json'), {
    stageId: PIXEL, width: tileset.tileSize, height: tileset.tileSize, characterHeight, maxColors: Math.max(2, Math.min(maxColors, room)),
    widen: false, check: false, palette, outline: outlineRule(prepared.asset.meta), fromDesign: true, fromScene: false, cells: null, reason: null,
    inputs: [], fit: 'tile', skip: [], kindSpec: tileStageSpec(materialSettings(tileset)), requiredColors: []
  })
  await runPixelScript(prepared, python, dir, {})
  await readPixelReport(dir)
  return decodePng(await readFile(join(dir, 'result.png')))
}

/** The tiles a confirmed 시안 was joined from, as 02 takes a material asset's. */
export function drawnMaterialInput(bytes: Uint8Array): { bytes: Uint8Array; palette: string[] } {
  return { bytes, palette: edgeIslandColors(decodePng(bytes)) }
}
