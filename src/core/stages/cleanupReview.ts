import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { z } from 'zod'
import {
  cleanCellSpans, type CleanupOverrides, type CleanupPlan, type CleanupReview, type RunChoice
} from '../../shared/runs'
import { hashJson } from '../hash'
import { blankImage, encodePng, paste, pixelAt, setPixel, type Rgba } from '../png'
import { magnify } from '../kinds/tileReferences'
import { linePoints } from '../methods/pixel/tools/line'

const color = z.string().regex(/^#[0-9a-f]{6}$/)
const spans = z.string().regex(/^(?:\d+,\d+,[1-9]\d*(?:,\d+,\d+,[1-9]\d*)*)?$/)
const candidateId = z.string().regex(/^c[1-9]\d*$/)
const optionId = z.string().regex(/^o[1-9]\d*$/)
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const point = z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative() })
const planGeometry = z.object({
  schemaVersion: z.literal(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  palette: z.array(color).min(1),
  protected: spans,
  manualGaps: spans,
  outline: z.object({ color, darkest: color }).nullable(),
  candidates: z.array(z.object({
    id: candidateId, cells: spans,
    options: z.array(z.object({
      id: optionId, rule: z.enum(['dots', 'outline', 'stairs', 'specks', 'fragments', 'closedInside']),
      cells: spans, color: color.nullable(), requiresOutline: z.boolean()
    })).min(1)
  }))
})
const input = z.object({ assetId: z.string(), stageId: z.string(), version: z.number(), hash })
const planSource = z.object({
  inputPngHash: hash, inputSpecHash: hash, documentHash: hash,
  inputs: z.array(input), reference: input.optional(),
  from: z.enum(['pinned', 'draft']), marked: z.array(point).nullable(), dither: z.array(point),
  settings: z.object({ outline: z.string().nullable(), skip: z.array(z.string()) })
})
const reason = z.string().trim().min(1).max(300).regex(/^[^\r\n]*[가-힣][^\r\n]*$/u)
const outlineAnswer = z.strictObject({ use: z.boolean(), reason })
const candidateDecision = z.discriminatedUnion('choice', [
  z.strictObject({ id: candidateId, choice: z.literal('keep'), reason }),
  z.strictObject({ id: candidateId, choice: z.literal('apply'), reason }),
  z.strictObject({ id: candidateId, choice: z.literal('alternative'), optionId, reason })
])
const candidateAnswer = z.strictObject({ decisions: z.array(z.unknown()) })
const overridesSchema = z.strictObject({ outline: z.boolean().optional(), options: z.record(candidateId, optionId.nullable()) })
const reviewSchema = z.object({
  schemaVersion: z.literal(1), previewRevision: z.number().int().nonnegative(), planHash: hash,
  plan: planGeometry.extend({ source: planSource }),
  ai: z.object({
    requested: z.boolean(), model: z.string().nullable(), status: z.enum(['notRequested', 'noCandidates', 'completed', 'unavailable']),
    outline: outlineAnswer.nullable(),
    recommendations: z.record(candidateId, z.object({ optionId: optionId.nullable(), reason })),
    warnings: z.array(z.string()).optional()
  }),
  overrides: overridesSchema,
  selection: z.object({ outline: z.boolean(), options: z.record(candidateId, optionId) })
})

export const parseCleanupGeometry = (raw: unknown): Omit<CleanupPlan, 'source'> => planGeometry.parse(raw)

export function parseCleanupReview(raw: unknown): CleanupReview {
  const review = reviewSchema.parse(raw)
  if (hashJson(review.plan) !== review.planHash) throw new Error('정리 후보 기록이 바뀌었습니다.')
  return review
}

export function assertCleanupPlan(raw: unknown, review: CleanupReview): void {
  if (hashJson(raw) !== review.planHash) throw new Error('정리 후보 기록이 바뀌었습니다. 다시 실행해 주세요.')
}

export function scriptCleanupReview(script: object): CleanupReview | undefined {
  return 'cleanupReview' in script && script.cleanupReview !== undefined ? parseCleanupReview(script.cleanupReview) : undefined
}

export function withCleanupSelection(review: CleanupReview, raw: CleanupOverrides): CleanupReview {
  const overrides = overridesSchema.parse(raw)
  const { plan, ai } = review
  const candidates = new Map(plan.candidates.map((candidate) => [candidate.id, candidate]))
  if ((overrides.outline && !plan.outline) || Object.entries(overrides.options).some(([id, pick]) => {
    const candidate = candidates.get(id)
    return !candidate || (pick !== null && !candidate.options.some(({ id }) => id === pick))
  })) throw new Error('이 판에서 고를 수 없는 정리 수정안입니다.')
  const outline = overrides.outline ?? ai.outline?.use ?? false
  const options: Record<string, string> = {}
  for (const candidate of plan.candidates) {
    const pick = Object.hasOwn(overrides.options, candidate.id) ? overrides.options[candidate.id] : ai.recommendations[candidate.id]?.optionId
    const option = candidate.options.find(({ id }) => id === pick)
    if (option && (outline || !option.requiresOutline)) options[candidate.id] = option.id
  }
  return { ...review, overrides, selection: { outline, options } }
}

type Candidate = CleanupPlan['candidates'][number]
export type CleanupJudge = (request: { prompt: string; images: string[] }) => Promise<string>

export function cleanupReviewStart(plan: CleanupPlan, choice?: Omit<RunChoice, 'tool'>): CleanupReview {
  return {
    schemaVersion: 1, plan, planHash: hashJson(plan), previewRevision: 0,
    ai: {
      requested: !!choice, model: choice?.model ?? null,
      status: plan.candidates.length === 0 ? 'noCandidates' : choice ? 'unavailable' : 'notRequested',
      outline: null, recommendations: {}
    },
    overrides: { options: {} }, selection: { outline: false, options: {} }
  }
}

function answerJson(text: string): unknown {
  const trimmed = text.trim()
  const fenced = /^\x60\x60\x60(?:json)?\s*\n([\s\S]*?)\n\x60\x60\x60$/i.exec(trimmed)
  return JSON.parse(fenced?.[1] ?? trimmed) as unknown
}

export function cleanupRecommendations(raw: string, group: Candidate[], useOutline: boolean) {
  const { decisions } = candidateAnswer.parse(answerJson(raw))
  const candidates = new Map(group.map((candidate) => [candidate.id, candidate]))
  const recommendations: CleanupReview['ai']['recommendations'] = {}
  const warnings: string[] = []
  const mentioned = new Set<string>()
  for (const [index, row] of decisions.entries()) {
    const id = z.object({ id: candidateId }).safeParse(row).data?.id
    if (id) mentioned.add(id)
    const parsed = candidateDecision.safeParse(row)
    if (!parsed.success) {
      warnings.push(`${id ?? `${index + 1}번 답`} 제외. 선택이나 까닭을 읽을 수 없습니다.`)
      continue
    }
    const decision = parsed.data
    const candidate = candidates.get(decision.id)
    if (!candidate || Object.hasOwn(recommendations, decision.id)) {
      warnings.push(`${decision.id} 제외. 없거나 겹친 후보입니다.`)
      continue
    }
    const option = decision.choice === 'apply' ? candidate.options[0]
      : decision.choice === 'alternative' ? candidate.options.slice(1).find(({ id }) => id === decision.optionId) : null
    if (decision.choice !== 'keep' && (!option || (!useOutline && option.requiresOutline))) {
      warnings.push(`${decision.id} 제외. 고를 수 없는 수정안입니다.`)
      continue
    }
    recommendations[decision.id] = { optionId: option?.id ?? null, reason: decision.reason }
  }
  for (const { id } of group) {
    if (!mentioned.has(id)) warnings.push(`${id}의 답이 빠졌습니다.`)
  }
  return { recommendations, warnings }
}

interface Area { left: number; top: number; right: number; bottom: number }
function areaOf(positions: string): Area {
  const sizes = cleanCellSpans(positions)
  return sizes.reduce((area, { x, y, width }) => ({
    left: Math.min(area.left, x), top: Math.min(area.top, y),
    right: Math.max(area.right, x + width), bottom: Math.max(area.bottom, y + 1)
  }), { left: Infinity, top: Infinity, right: 0, bottom: 0 })
}

const GLYPHS: Record<string, string> = {
  '0': '111101101101111', '1': '010110010010111', '2': '111001111100111', '3': '111001111001111',
  '4': '101101111001001', '5': '111100111001111', '6': '111100111101111', '7': '111001001001001',
  '8': '111101111101111', '9': '111101111001111', c: '000111100100111'
}

const LABEL_HEIGHT = 12
const labelWidth = (text: string): number => text.length * 8 + 2

function label(image: Rgba, x: number, y: number, text: string): void {
  for (let row = 0; row < LABEL_HEIGHT; row++) {
    for (let col = 0; col < labelWidth(text); col++) {
      const glyph = GLYPHS[text[Math.floor((col - 2) / 8)]]
      const bit = row > 0 && row < 11 && col >= 2 && ((col - 2) % 8) < 6 &&
        glyph?.[Math.floor((row - 1) / 2) * 3 + Math.floor(((col - 2) % 8) / 2)] === '1'
      setPixel(image, x + col, y + row, bit ? '#ffffff' : '#20202a')
    }
  }
}

function magnifiedCopy(image: Rgba, scale: number): Rgba {
  return scale === 1 ? { ...image, data: image.data.slice() } : magnify(image, scale)
}

function markGroup(image: Rgba, scale: number, group: Candidate[]): Rgba {
  const width = image.width * scale
  const labelX = width + 16
  const anchors = group.map((candidate) => {
    const [span] = cleanCellSpans(candidate.cells)
    return { id: candidate.id, x: (span.x + span.width) * scale - 1, y: span.y * scale }
  }).sort((a, b) => a.y - b.y || a.x - b.x)
  let bottom = 0
  const labels = anchors.map((anchor) => {
    const y = Math.max(bottom, anchor.y - LABEL_HEIGHT / 2)
    bottom = y + LABEL_HEIGHT + 2
    return { anchor, y }
  })
  const marked = blankImage(labelX + Math.max(...group.map(({ id }) => labelWidth(id))), Math.max(image.height * scale, bottom))
  paste(marked, magnify(image, scale), 0, 0)
  for (const { anchor, y } of labels) {
    for (const point of linePoints(anchor, { x: labelX, y: y + LABEL_HEIGHT / 2 })) {
      setPixel(marked, point.x, point.y, '#d262b3')
    }
    label(marked, labelX, y, anchor.id)
  }
  for (const candidate of group) {
    for (const { x, y, width } of cleanCellSpans(candidate.cells)) {
      for (let col = x * scale; col < (x + width) * scale; col++) {
        setPixel(marked, col, y * scale, '#ff46c7')
        setPixel(marked, col, (y + 1) * scale - 1, '#ff46c7')
      }
    }
  }
  return marked
}

function cropPanel(image: Rgba, area: Area, patch: Map<number, string | null>): Rgba {
  const out = blankImage(area.right - area.left, area.bottom - area.top)
  for (let y = area.top; y < area.bottom; y++) {
    for (let x = area.left; x < area.right; x++) {
      const i = y * image.width + x
      setPixel(out, x - area.left, y - area.top, patch.has(i) ? patch.get(i) ?? null : pixelAt(image, x, y))
    }
  }
  return magnify(out, 6)
}

async function candidatePictures(source: Rgba, candidate: Candidate, dir: string): Promise<string[]> {
  const options = candidate.options.map((option) => {
    const patch = new Map<number, string | null>()
    for (const { x, y, width } of cleanCellSpans(option.cells)) {
      for (let col = x; col < x + width; col++) patch.set(y * source.width + col, option.color)
    }
    return patch
  })
  const { left, top, right, bottom } = areaOf(candidate.cells)
  const files: string[] = []
  const crops = new Map<string, Area>()
  for (const { x, y, width } of cleanCellSpans(candidate.cells)) {
    for (let col = x; col < x + width; col++) {
      const l = left + Math.floor((col - left) / 24) * 24
      const t = top + Math.floor((y - top) / 24) * 24
      const area = { left: Math.max(0, l - 3), top: Math.max(0, t - 3), right: Math.min(source.width, right, l + 24) + 3, bottom: Math.min(source.height, bottom, t + 24) + 3 }
      area.right = Math.min(source.width, area.right)
      area.bottom = Math.min(source.height, area.bottom)
      crops.set(`${l},${t}`, area)
    }
  }
  let crop = 0
  for (const area of crops.values()) {
    crop++
    for (let start = 0; start < options.length; start += 5) {
      const panels = [cropPanel(source, area, new Map()), ...options.slice(start, start + 5).map((patch) => cropPanel(source, area, patch))]
      const { width, height } = panels[0]
      const badge = LABEL_HEIGHT + 2
      const numbers = panels.map((_, index) => String(index === 0 ? 0 : start + index))
      const stride = Math.max(width, ...numbers.map(labelWidth)) + 4
      const sheet = blankImage(Math.max(panels.length * stride, labelWidth(candidate.id)), height + 2 * badge)
      label(sheet, 0, 0, candidate.id)
      for (const [index, panel] of panels.entries()) {
        const x = index * stride
        paste(sheet, panel, x, 2 * badge)
        label(sheet, x, badge, numbers[index])
      }
      const path = join(dir, `${candidate.id}-${crop}-${start}.png`)
      await writeFile(path, encodePng(sheet))
      files.push(path)
    }
  }
  return files
}

export async function judgeCleanup(
  review: CleanupReview, source: Rgba, dir: string, judge: CleanupJudge, reference?: Buffer, candidates?: readonly string[], signal?: AbortSignal
): Promise<CleanupReview> {
  const { plan } = review
  await mkdir(dir, { recursive: true })
  const scale = Math.max(1, Math.floor(640 / Math.max(source.width, source.height)))
  const full = join(dir, 'original.png')
  await writeFile(full, encodePng(magnify(source, scale)))
  const design = join(dir, 'reference.png')
  if (reference) await writeFile(design, reference)
  const context = reference ? [full, design] : [full]
  const guide = '첫 그림은 원래 픽셀 판입니다. reference.png가 있으면 이 판이 참조한 시안입니다. 눈, 장식, 명암과 의도한 틈을 유지하고 애매하면 그대로 둡니다. 한국어 한 문장 이유를 담은 JSON만 답합니다.'
  const scope = candidates && new Set(candidates)
  const selected = plan.candidates.filter(({ id }) => !scope || scope.has(id))
  const warnings: string[] = []
  let outline = scope ? review.ai.outline : null
  if (plan.outline && (!scope || !outline && selected.some(({ options }) => options.some(({ requiresOutline }) => requiresOutline)))) {
    const { color, darkest } = plan.outline
    const mapped = join(dir, 'outline-colors.png')
    const highlights = magnifiedCopy(source, scale)
    for (let y = 0; y < highlights.height; y++) {
      for (let x = 0; x < highlights.width; x++) {
        const value = pixelAt(highlights, x, y)
        if (value === color || value === darkest) setPixel(highlights, x, y, value === color ? '#ff46c7' : '#56f5ff')
      }
    }
    await writeFile(mapped, encodePng(highlights))
    try {
      const raw = await judge({
        images: [...context, mapped],
        prompt: `${guide}\n분홍은 외곽선 후보 ${color}의 위치입니다. 청록은 후보와 다를 때 가장 어두운 색 ${darkest}의 위치입니다. 후보가 실제로 일관된 외곽선이면 use를 true로 답합니다. {"use":false,"reason":"부위마다 외곽선 색이 다릅니다."}`
      })
      outline = outlineAnswer.parse(answerJson(raw))
    } catch {
      signal?.throwIfAborted()
      warnings.push('외곽선 추천을 읽지 못했습니다.')
    }
  }
  const positioned = selected.map((candidate) => ({ candidate, area: areaOf(candidate.cells) }))
    .sort((a, b) => Math.floor(a.area.top / 24) - Math.floor(b.area.top / 24) || a.area.left - b.area.left || a.area.top - b.area.top)
  const recommendations: CleanupReview['ai']['recommendations'] = scope ? { ...review.ai.recommendations } : {}
  let accepted = 0
  for (let start = 0; start < positioned.length; start += 12) {
    const group = positioned.slice(start, start + 12).map(({ candidate }) => candidate)
    const marker = join(dir, `marked-${start}.png`)
    await writeFile(marker, encodePng(markGroup(source, scale, group)))
    const pictures = await Promise.all(group.map((candidate) => candidatePictures(source, candidate, dir)))
    const rows = group.map((candidate, index) =>
      `${candidate.id} | 그림 ${pictures[index].map((file) => basename(file)).join(', ')} | ${candidate.options.map(({ id, rule, color, requiresOutline }) =>
        `${id} ${rule} ${color ?? '지움'}${requiresOutline && !outline?.use ? ' (선택 불가)' : ''}`).join(' / ')}`)
    try {
      const raw = await judge({
        images: [...context, marker, ...pictures.flat()],
        prompt: [
          guide, `외곽선 후보 사용: ${outline?.use === true}. marked 그림의 오른쪽 후보 번호에서 분홍 표시까지 선이 이어집니다.`,
          '확대 그림 맨 위에는 후보 번호가 있습니다. 그 아래의 0은 원래 모양, 1은 기본안, 2부터는 대안입니다.',
          '모든 후보마다 keep(유지), apply(o1), alternative(표에 있는 o2 이상과 optionId) 중 하나를 답합니다. 선택 불가 수정안은 고르지 않습니다.',
          '{"decisions":[{"id":"c1","choice":"keep","reason":"장식으로 보입니다."}]}',
          ...rows
        ].join('\n')
      })
      const partial = cleanupRecommendations(raw, group, outline?.use ?? false)
      Object.assign(recommendations, partial.recommendations)
      accepted += Object.keys(partial.recommendations).length
      warnings.push(...partial.warnings)
    } catch {
      signal?.throwIfAborted()
      warnings.push(`${group.map(({ id }) => id).join(', ')}의 추천을 읽지 못했습니다.`)
    }
  }
  return withCleanupSelection({ ...review, ai: { ...review.ai, status: !accepted && selected.length && !outline ? 'unavailable' : 'completed', outline, recommendations, warnings } }, review.overrides)
}
