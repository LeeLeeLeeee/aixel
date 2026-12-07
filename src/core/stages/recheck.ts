import type { Rgba } from '../png'
import type { CellPoint, StageCheck } from '../../shared/stages'

const CELLS_MAX = 200

function mark(cells: CellPoint[], x: number, y: number): void {
  if (cells.length < CELLS_MAX) cells.push({ x, y })
}

function row(id: string, label: string, ok: boolean, text: string, amount: string, cells: CellPoint[] = [], cellCount = 0): StageCheck {
  return { id, label, level: 'block', ok, text, amount, cells, cellCount, frameId: 'f1', candidateId: null, proposalId: null }
}

/**
 * The blocking picture checks of stage.py, again on an edited draft (cheap, so they run on every view):
 * body, canvas, padding and alpha. Palette is checked by checkPixelDocument.
 */
export function blockingChecks(image: Rgba, canvas: { width: number; height: number }): StageCheck[] {
  const { width, height, data } = image
  const edge: CellPoint[] = []
  const semi: CellPoint[] = []
  let count = 0
  let edgeCount = 0
  let semiCount = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3]
      if (alpha === 0) continue
      count++
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        edgeCount++
        mark(edge, x, y)
      }
      if (alpha !== 255) {
        semiCount++
        mark(semi, x, y)
      }
    }
  }
  const sized = width === canvas.width && height === canvas.height
  return [
    row('body', '기준 그림', count > 0, count ? '그림에 불투명한 칸이 있습니다.' : '그림이 비었습니다.', `${count}칸`),
    row('canvas', '캔버스', sized, `캔버스 기준은 ${canvas.width}×${canvas.height}입니다.`, `${width}×${height}`),
    row('padding', '투명 여백', edgeCount === 0, edgeCount ? '가장자리 한 칸을 투명하게 비워 주세요.' : '그림 둘레에 투명한 여백이 있습니다.', `${edgeCount}칸`, edge, edgeCount),
    row('alpha', '투명도', semiCount === 0, semiCount ? '반투명한 칸을 확인해 주세요.' : '투명도는 0 또는 255입니다.', `${semiCount}칸`, semi, semiCount)
  ]
}

/**
 * Checks judged on another picture (the 03 result) shown on an edited draft: the same rows stay in the list.
 * Rows checked again here replace theirs; palette is left to the caller; any other blocking row fails until it is
 * checked again (확정이 쉬워지지 않게), and notices say they need checking again.
 */
export function staleChecks(judged: StageCheck[], fresh: StageCheck[], proposals: Set<string>): StageCheck[] {
  return judged.flatMap((check): StageCheck[] => {
    if (check.id === 'palette') return []
    const again = fresh.find(({ id }) => id === check.id)
    if (again) return [again]
    const proposalId = check.proposalId && proposals.has(check.proposalId) ? check.proposalId : null
    const old = { ...check, cells: [], cellCount: 0, amount: '다시 검사 필요', proposalId }
    if (check.level === 'block') return [{ ...old, ok: false, text: '작업본이 바뀌어 다시 검사해야 확정할 수 있습니다.' }]
    return [{ ...old, text: `작업본이 바뀌어 다시 검사해야 합니다. 03 정리 결과에서 본 값은 ${check.amount}입니다.` }]
  })
}
