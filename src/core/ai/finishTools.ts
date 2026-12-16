import { z } from 'zod'
import { WEAPON_POSES, WEAPON_POSE_LABELS, type KindFinish, type KindPanel } from '../../shared/kinds'
import type { CellPoint } from '../../shared/stages'
import { itemPointsSubmissionPath } from '../aiDraft'
import { writeJsonAtomic } from '../fsx'
import { canonicalJson } from '../hash'
import { finishEdit, finishProblem, finishScopeProblem, readFinish } from '../kinds/finishChanges'
import type { MethodContext } from '../method'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, encodePng, paste, setPixel, type Rgba } from '../png'
import { documentHash } from '../stage'
import type { FinishToolAccess, ToolImage } from './tools'
import { autoScale, enlarge, sideBySide } from './view'

const stages: Record<string, KindPanel | undefined> = { '05-item': 'item', '06-poses': 'poses' }
const point = z.object({ x: z.number().int(), y: z.number().int() }).strict()
const cell = point.nullable()
const pose = z.object({ frameId: z.string().min(1), grip: cell, tip: cell }).strict()
const value = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('item'), grip: cell, anchor: cell.optional(),
    hold: z.object({ hand: z.enum(['left', 'right']).optional(), layer: z.enum(['front', 'back']).optional() }).strict().optional() }).strict(),
  z.object({ kind: z.literal('poses'), poses: z.object({ held: pose, raised: pose, swing_a: pose, swing_b: pose }).strict() }).strict()
])
const asset = z.string().optional().describe('에셋 ID. 열쇠에 에셋이 하나면 비워도 됩니다')

const digits = [
  '111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001',
  '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'
]

function numberAt(image: Rgba, number: number, x: number, y: number): void {
  for (const [i, digit] of String(number).split('').entries()) {
    for (const [j, on] of [...digits[Number(digit)]].entries()) {
      if (on === '1') setPixel(image, x + 4 * i + j % 3, y + Math.floor(j / 3), '#f1efe8')
    }
  }
}

function review(image: Rgba, points: (CellPoint | null)[]): Rgba {
  const scale = Math.max(3, autoScale(image.width, image.height, 512))
  const inset = 19
  const view = enlarge(image, scale, 'dark')
  const ruled = blankImage(inset + view.width + 8, inset + view.height + 8)
  paste(ruled, view, inset, inset)
  for (let x = 0; x < image.width; x += 5) {
    const left = inset + scale * x
    for (let y = inset - 4; y < inset; y++) setPixel(ruled, left, y, '#f1efe8')
    numberAt(ruled, x, left, 6)
  }
  for (let y = 0; y < image.height; y += 5) {
    const top = inset + scale * y
    for (let x = inset - 4; x < inset; x++) setPixel(ruled, x, top, '#f1efe8')
    numberAt(ruled, y, 2, top)
  }
  for (const [i, point] of points.entries()) {
    if (!point) continue
    const left = inset + point.x * scale
    const top = inset + point.y * scale
    const color = i === 0 ? '#ff73bc' : '#ffe15e'
    for (let j = 0; j < scale; j++) {
      setPixel(ruled, left + j, top, color)
      setPixel(ruled, left + j, top + scale - 1, color)
      setPixel(ruled, left, top + j, color)
      setPixel(ruled, left + scale - 1, top + j, color)
    }
  }
  return ruled
}

async function pictures(doc: PixelDocument, ctx: MethodContext, finish: KindFinish | null, before?: KindFinish | null): Promise<ToolImage[]> {
  const rows = finish?.kind === 'poses'
    ? WEAPON_POSES.map((name) => {
      const { frameId, grip, tip } = finish.poses[name]
      const old = before?.kind === 'poses' ? before.poses[name] : null
      return { frameId, label: WEAPON_POSE_LABELS[name], points: [grip, tip], old: [old?.grip ?? null, old?.tip ?? null] }
    })
    : [{ frameId: doc.frames[0].id, label: '아이콘', points: [finish?.kind === 'item' ? finish.grip : null],
      old: [before?.kind === 'item' ? before.grip : null] }]
  return Promise.all(rows.map(async ({ frameId, label, points, old }) => {
    const image = await renderFrame(doc, ctx, frameId, PREVIEW_KINDS)
    const after = review(image, points)
    return { label, png: encodePng(before === undefined ? after : sideBySide([review(image, old), after], 4)) }
  }))
}

export function finishTools({ defineTool, target, assertLive, save, withPictures }: FinishToolAccess) {
  return [
    defineTool({
      name: 'finish_read', title: '마무리 값 읽기', readOnly: true,
      description: '작업본의 finish, 문서 해시, 0부터 시작하는 좌표 눈금과 점을 표시한 검토 그림을 읽습니다. 분홍은 잡는 점, 노랑은 끝점입니다.',
      input: { asset },
      async run(ctx, args) {
        const t = await target(ctx, args.asset)
        const { document } = await t.stage.readDraft()
        const finish = readFinish(document)
        return { text: `finish: ${JSON.stringify(finish)}\n문서 해시: ${documentHash(document)}`, images: await pictures(document, t.ctx, finish) }
      }
    }),
    defineTool({
      name: 'finish_set', title: '마무리 점 바꾸기', readOnly: false,
      description: 'finish_read가 준 before 값 전체와 baseHash를 사용해 아이템의 잡는 점(grip)과 기준점(anchor) 또는 자세의 점을 바꿉니다. 자세의 frameId와 범위 밖 자세는 그대로 둡니다.',
      input: { asset, before: value.nullable(), after: value, baseHash: z.string().min(1), reason: z.string().trim().min(1) },
      async run(ctx, args) {
        const panel = stages[ctx.key.stageId]
        const scope = ctx.key.scope
        if (ctx.key.permission !== 'edit' || !ctx.key.aiDraft || !scope || !panel) throw new Error('이 실행은 마무리 값을 바꿀 수 없습니다.')
        const t = await target(ctx, args.asset)
        const { document } = await t.stage.readDraft()
        const before = readFinish(document)
        if (documentHash(document) !== args.baseHash || canonicalJson(before) !== canonicalJson(args.before)) {
          throw new Error('그사이 마무리 값이나 작업본이 바뀌었습니다. finish_read로 다시 읽어 주세요.')
        }
        const after = args.after.kind === 'item' && args.after.hold === undefined && before?.kind === 'item' && before.hold
          ? { ...args.after, hold: before.hold }
          : args.after
        if (panel === 'item' && after.kind === 'item' && (!after.grip || !after.anchor)) {
          throw new Error('잡는 점(grip)과 기준점(anchor)을 모두 넣어 주세요.')
        }
        const problem = finishProblem(document, after, panel) ?? finishScopeProblem(before, after, scope)
        if (problem) throw new Error(problem)
        const saved = await save(ctx, async () => {
          const result = await t.stage.saveEdit({
            author: `run:${ctx.key.runId}`, baseHash: args.baseHash, reason: args.reason,
            changes: [finishEdit(document, after)], guard: () => assertLive(ctx)
          })
          const path = itemPointsSubmissionPath(t.stage.dir, after)
          if (path) await writeJsonAtomic(path, after)
          return result
        })
        if (!saved) return { text: `마무리 값이 이미 같습니다. 문서 해시: ${args.baseHash}`, images: [] }
        return withPictures(
          [`편집 ID ${saved.bundle.id} · 이유 「${saved.bundle.reason}」`, `새 문서 해시: ${saved.bundle.afterHash}`],
          '왼쪽은 편집 전, 오른쪽은 편집 뒤입니다.', () => pictures(saved.document, t.ctx, after, before)
        )
      }
    })
  ]
}
