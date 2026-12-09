import type { CellPoint, StageCheck } from '../../shared/stages'
import type { KindFinish } from '../../shared/kinds'
import { checkIsOff } from '../../shared/checkSettings'
import { checkTrial } from '../checkSettings'
import type { MethodContext } from '../method'
import { pixelAt } from '../png'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import type { SkippedCheck } from '../stages/state'

export function insidePoint({ x, y }: CellPoint, width: number, height: number, edges = false): boolean {
  return Number.isInteger(x) && Number.isInteger(y) && x >= 0 && y >= 0 &&
    x <= width - Number(!edges) && y <= height - Number(!edges)
}

function validSize(size: number): boolean {
  return Number.isInteger(size) && size >= 1 && size <= 1024
}

export async function checkEffect(doc: PixelDocument, ctx: MethodContext, finish: Extract<KindFinish, { kind: 'effect' }>, skipped?: SkippedCheck[]): Promise<StageCheck[]> {
  const checks: StageCheck[] = []
  const add = (id: string, label: string, ok: boolean, fix: string, amount: string, frameId: string | null = null, cells: CellPoint[] = [], cellCount = cells.length) => {
    checks.push({ id, label, level: 'block', ok, text: ok ? `${label}에 문제가 없습니다.` : fix, amount, frameId, cells, cellCount, candidateId: null, proposalId: null })
  }
  const { width, height, frames } = doc
  const sizeOk = validSize(width) && validSize(height)
  const countOk = frames.length >= 1 && frames.length <= 64
  add('effect.size', '프레임 크기', sizeOk, '프레임 가로와 세로를 1–1024칸으로 맞춰 주세요.', `${width}×${height}칸`)
  add('effect.count', '프레임 수', countOk, '프레임 수를 1–64장으로 맞춰 주세요.', `${frames.length}장`)
  add('effect.anchor', '기준점', insidePoint(finish.anchor, width, height, true), '기준점을 프레임 안이나 경계에 놓아 주세요.', `(${finish.anchor.x}, ${finish.anchor.y})`)
  if (!sizeOk || !countOk) return checks
  const palette = new Set(doc.palette)
  const trial = checkTrial()
  for (const [index, frame] of frames.entries()) {
    const { durationMs, id } = frame
    add(`effect.time.${id}`, '프레임 시간', Number.isInteger(durationMs) && durationMs >= 20 && durationMs <= 60000,
      `${index + 1}번째 프레임 시간을 20–60000ms로 맞춰 주세요.`, `${durationMs}ms`, id)
    const image = await renderFrame(doc, ctx, id, PREVIEW_KINDS, true)
    const alphaCheck = { id: `effect.alpha.${id}`, label: '투명도', level: 'block' as const }
    const skipAlpha = checkIsOff('05-effect', alphaCheck, ctx.checksOff ?? [], trial)
    if (skipAlpha) skipped?.push(alphaCheck)
    const problems = { alpha: { cells: [] as CellPoint[], count: 0 }, palette: { cells: [] as CellPoint[], count: 0 } }
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const color = pixelAt(image, x, y)
        if (!color) continue
        const failures = [!skipAlpha && color.length !== 7 && problems.alpha, !palette.has(color.slice(0, 7)) && problems.palette]
        for (const problem of failures) {
          if (!problem) continue
          problem.count++
          if (problem.cells.length < 512) problem.cells.push({ x, y })
        }
      }
    }
    for (const [name, { cells, count }] of Object.entries(problems)) {
      const alpha = name === 'alpha'
      if (alpha && skipAlpha) continue
      add(`effect.${name}.${id}`, alpha ? '투명도' : '팔레트', count === 0, alpha
        ? `${index + 1}번째 프레임의 반투명 칸을 투명하거나 불투명하게 고쳐 주세요.`
        : `${index + 1}번째 프레임의 표시된 칸에 팔레트 색을 써 주세요.`, `${count}칸`, id, cells, count)
    }
  }
  return checks
}
