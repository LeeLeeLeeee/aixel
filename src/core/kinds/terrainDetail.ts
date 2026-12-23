import { terrainDrawLimit, validTerrainPictureRule, type TerrainDetail, type TerrainDetailDraft, type TerrainDetailSide, type TerrainPictureRule } from '../../shared/terrainDetail'
import type { AssetHandle } from '../asset'
import { blankImage, decodePng, encodePng, type Rgba } from '../png'

export function terrainPaletteProblem(image: Rgba, palette: ReadonlySet<string>): string | null {
  const colors = new Set<string>()
  let offPalette = 0, translucent = 0
  for (let i = 0; i < image.data.length; i += 4) {
    const [r, g, b, alpha] = image.data.subarray(i, i + 4)
    if (!alpha) continue
    if (alpha < 255) translucent++
    const color = '#' + [r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')
    if (palette.has(color)) continue
    offPalette++
    colors.add(color)
  }
  const first = [...colors].sort().slice(0, 6)
  const others = colors.size > first.length ? ` 외 ${colors.size - first.length}색` : ''
  return [offPalette && `게임 팔레트 밖 ${offPalette}픽셀 (${first.join(', ')}${others})`,
    translucent && `반투명 ${translucent}픽셀`].filter(Boolean).join(' · ') || null
}

export function terrainPicture(image: Rgba, rule: TerrainPictureRule, width: number, height: number, name: string, palette: ReadonlySet<string>): Rgba {
  if (!validTerrainPictureRule(rule)) throw new Error(`${name} · 지형 조각의 배치 값이 올바르지 않습니다.`)
  if ('cells' in rule && rule.depth === 'deep' && (image.width !== rule.cells[0] * width || image.height !== height)) {
    throw new Error(`${name} · 깊은 속 조각은 ${rule.cells[0] * width}×${height} 격자가 필요합니다.`)
  }
  if (!('cells' in rule) && (image.width !== width || image.height !== height)) {
    throw new Error(`${name} · ${width}×${height} 격자에 바로 그려 주세요. 지금 그림은 ${image.width}×${image.height}입니다.`)
  }
  const limitW = 'cells' in rule ? terrainDrawLimit(rule.cells[0], width) : width
  const limitH = 'cells' in rule ? terrainDrawLimit(rule.cells[1], height) : height
  let overflow = 0, right = 0, bottom = 0, painted = 0
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const i = (y * image.width + x) * 4
    if (!image.data[i + 3]) continue
    painted++
    if (x >= limitW || y >= limitH) {
      overflow++
      right = Math.max(right, x + 1 - limitW)
      bottom = Math.max(bottom, y + 1 - limitH)
    }
  }
  if (overflow) {
    const edges = [right && `오른쪽 ${right}칸`, bottom && `아래 ${bottom}칸`].filter(Boolean).join(' · ')
    throw new Error(`${name} · 허용 영역 ${limitW}×${limitH} 밖에 ${overflow}픽셀(${edges})이 있습니다. 넘은 픽셀을 격자에서 고쳐 그려 주세요.`)
  }
  const problem = painted ? terrainPaletteProblem(image, palette) : '그린 픽셀이 없음'
  if (problem) throw new Error(`${name} · ${problem}`)
  return image
}

export async function buildTerrainDetail(asset: AssetHandle, draft: TerrainDetailDraft | undefined,
  width: number, height: number, palette: readonly string[], counts: Record<'upper' | 'lower', number>,
  dropped?: Record<'upper' | 'lower', number[]>): Promise<{ detail: TerrainDetail; atlas?: Buffer } | undefined> {
  if (!draft) return
  const detail: TerrainDetail = { version: 1 }
  const colors = new Set(palette.map((color) => color.toLowerCase()))
  const images: { image: Rgba; x: number; y: number; w: number; h: number }[] = []
  let x = 0, y = 0, rowHeight = 0, atlasWidth = 0
  for (const side of ['upper', 'lower'] as const) {
    const input = draft[side]
    if (!input) continue
    const omitted = dropped?.[side] ?? []
    const variants = Array.from({ length: counts[side] }, (_, i) => omitted.includes(i) ? [] : [input.weights[i + 1] ?? 0]).flat()
    const rule: TerrainDetailSide = { baseWeights: [100 - variants.reduce((sum, n) => sum + n, 0), ...variants] }
    for (const { id, name, picture, rule: pictureRule } of input.pictures) {
      const image = terrainPicture(decodePng(await asset.blobs.get(picture)), pictureRule, width, height, name, colors)
      const w = 'cells' in pictureRule ? Math.min(image.width, terrainDrawLimit(pictureRule.cells[0], width)) : width
      const h = 'cells' in pictureRule ? Math.min(image.height, terrainDrawLimit(pictureRule.cells[1], height)) : height
      if (x + w > 1024) { x = 0; y += rowHeight; rowHeight = 0 }
      const rect: [number, number, number, number] = [x, y, w, h]
      images.push({ image, x, y, w, h })
      x += w
      atlasWidth = Math.max(atlasWidth, x)
      rowHeight = Math.max(rowHeight, h)
      if ('cells' in pictureRule) (rule.pieces ??= []).push({ id, ...pictureRule, rect })
      else ((rule.depth ??= {})[pictureRule.place] ??= []).push({ rect, weight: pictureRule.weight })
    }
    detail[side] = rule
  }
  if (!detail.upper && !detail.lower) return
  if (!images.length) return { detail }
  if (y + rowHeight > 8192) throw new Error('지형 장식 묶음의 높이가 8192픽셀을 넘습니다.')
  const atlas = blankImage(atlasWidth, y + rowHeight)
  for (const { image, x, y, w, h } of images) for (let row = 0; row < h; row++) {
    const start = row * image.width * 4
    atlas.data.set(image.data.subarray(start, start + w * 4), ((y + row) * atlas.width + x) * 4)
  }
  return { detail, atlas: encodePng(atlas) }
}
