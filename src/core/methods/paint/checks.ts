import { topExitFrameProblem } from '../../../shared/kinds'
import { paintCutRect, paintCuts, type PaintDocument, type PaintRect, type PaintSettings, type PaintStageId } from '../../../shared/paint'
import type { BlobStore } from '../../blobs'
import type { CheckMark } from '../../method'
import type { Rgba } from '../../png'
import { compositePaint } from './composite'
import { crop } from './runPixels'
import { paintFitSize, paintSheetSize } from './settings'
import { validatePaintTiles } from './tiles'

export interface PaintCheck {
  id: string
  level: 'block' | 'warn'
  text: string
  marks: CheckMark[]
}

function edgeMarks({ width, height, data }: Rgba): CheckMark[] {
  const marks: CheckMark[] = []
  const edge = (x: number, y: number, dx: number, dy: number, size: number) => {
    let start = -1
    for (let i = 0; i <= size; i++) {
      const alpha = i === size ? 0 : data[((y + dy * i) * width + x + dx * i) * 4 + 3]
      if (alpha && start < 0) start = i
      if (alpha || start < 0) continue
      marks.push({ x: x + dx * start, y: y + dy * start, width: dx ? i - start : 1, height: dy ? i - start : 1 })
      start = -1
    }
  }
  edge(0, 0, 1, 0, width)
  if (height > 1) edge(0, height - 1, 1, 0, width)
  if (height > 2) {
    edge(0, 1, 0, 1, height - 2)
    if (width > 1) edge(width - 1, 1, 0, 1, height - 2)
  }
  return marks
}

/** A fit operation can supply the regions it would lose before it writes the cropped PNGs. */
export async function checkPaintDocument(doc: PaintDocument, blobs: BlobStore, options?: {
  stageId?: PaintStageId
  settings?: PaintSettings
  clipped?: PaintRect[]
  skipEdge?: boolean
  onEdgeSkipped?: () => void
}): Promise<PaintCheck[]> {
  const checks: PaintCheck[] = []
  const block = (id: string, text: string, marks: CheckMark[] = []) => checks.push({ id, level: 'block', text, marks })
  const groups = [
    ...doc.layers.map((layer) => ({ label: `레이어 ‘${layer.name}’`, tiles: layer.tiles, mask: false })),
    { label: '선택 영역', tiles: doc.selection ?? [], mask: true },
    { label: '다시 그릴 마스크', tiles: doc.redrawMask?.tiles ?? [], mask: true }
  ]
  for (const [i, { label, tiles, mask }] of groups.entries()) {
    try {
      await validatePaintTiles(blobs, doc.canvas, tiles, mask)
    } catch (error) {
      block(`paint-blobs-${i}`, `${label}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (checks.length) return checks

  const { stageId, settings, clipped = doc.clipped, skipEdge, onEdgeSkipped } = options ?? {}
  if (stageId && stageId !== '04-fit' && doc.layout !== null) block('paint-layout-stage', '종류별 배치는 크기 맞춤에서 정해 주세요.')
  if (settings?.kind === 'background') {
    const { width, height } = settings.background.size
    if (doc.canvas.width !== width || doc.canvas.height !== height) {
      block('paint-size', settings.background.pixel && stageId === '01-design'
        ? '시안은 참고 그림입니다. 「도트로 그리기」로 받은 그림을 골라 주세요.' : `출력 크기를 ${width}×${height}px로 맞춰 주세요.`)
    }
    if (!doc.layers.some((layer) => layer.visible && layer.opacity > 0 && layer.tiles.length)) {
      block('paint-empty', '보이는 그림이 모두 투명합니다.')
    }
    return checks
  }
  if (stageId !== '04-fit' && stageId !== '03-remove-background') return checks
  if (skipEdge) onEdgeSkipped?.()
  if (stageId === '03-remove-background' && skipEdge) return checks

  const image = await compositePaint(doc, blobs)
  if (!skipEdge) {
    const cuts = settings && paintCuts(settings)
    const edges = cuts ? Array.from({ length: cuts.count }, (_, i) => paintCutRect(doc.canvas, cuts, i)).flatMap((cut) =>
      edgeMarks(crop(image, cut)).map((mark) => ({ ...mark, x: mark.x + cut.x, y: mark.y + cut.y }))) : edgeMarks(image)
    if (edges.length) checks.push({ id: 'paint-edge', level: 'warn', text: `그림이 ${cuts ? '컷' : '캔버스'} 가장자리에 닿습니다. 배경과 잘린 곳을 확인해 주세요.`, marks: edges })
  }
  if (stageId !== '04-fit') return checks
  if (!image.data.some((alpha, i) => i % 4 === 3 && alpha > 0)) block('paint-empty', '보이는 그림이 모두 투명합니다.')
  if (clipped?.length) block('paint-clipped', '배치한 그림이 캔버스 밖에서 잘립니다.', clipped)
  if (!settings) return checks

  const { width, height } = paintCuts(settings) ? paintFitSize(settings) : doc.canvas
  const size = paintSheetSize(settings)
  if (doc.canvas.width !== size.width || doc.canvas.height !== size.height) block('paint-size', `출력 크기를 ${size.width}×${size.height}px로 맞춰 주세요.`)
  const layout = doc.layout
  const inside = (x: number, y: number, edge: boolean) =>
    x >= 0 && y >= 0 && x <= width - (edge ? 0 : 1) && y <= height - (edge ? 0 : 1)

  if (settings.kind === 'prop' && layout?.kind === 'prop') {
    const doorProblem = topExitFrameProblem(settings.prop, doc.canvas, layout.anchor)
    if (doorProblem) block('paint-exit-frame', doorProblem)
    if (!inside(...layout.anchor, true)) block('paint-anchor', '소품 기준점을 캔버스 안이나 경계에 놓아 주세요.')
    const box = layout.collision
    const allowance = settings.prop.heightAllowance * settings.prop.tileSize
    if (!inside(box.x, box.y, false) || !inside(box.x + box.width, box.y + box.height, true)) {
      block('paint-collision', '소품 충돌 영역을 캔버스 안에 놓아 주세요.', [box])
    } else if (box.y < allowance) {
      block('paint-collision', `소품 충돌 영역은 위쪽 여유 ${settings.prop.heightAllowance}칸(${allowance}px) 아래에 놓아 주세요.`, [box])
    }
    if (settings.prop.light) {
      if (!layout.lightAt || !inside(...layout.lightAt, false)) block('paint-light', '소품 광원 위치를 캔버스 안에 놓아 주세요.')
    } else if (layout.lightAt) {
      block('paint-light', '빛을 내지 않는 소품의 광원 위치를 비워 주세요.')
    }
  } else if (settings.kind === 'effect' && layout?.kind === 'effect') {
    if (!inside(layout.anchor.x, layout.anchor.y, true)) block('paint-anchor', '이펙트 기준점을 캔버스 안이나 경계에 놓아 주세요.')
  } else if (settings.kind === 'item') {
    if (layout) block('paint-layout-kind', '아이템의 종류별 배치 값은 비워 주세요.')
  } else {
    block('paint-layout-kind', '이 종류에 맞는 기준점과 배치를 정해 주세요.')
  }
  return checks
}
