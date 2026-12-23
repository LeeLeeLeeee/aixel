import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import type { PictureCut, PictureCutResult, PicturePixelsInput, PicturePixelsResult, PicturePixelsServices, PictureRegion } from '../../shared/picturePixels'
import type { PixelizationSize } from '../../shared/styles'
import { hashJson, sha256 } from '../hash'
import { decodePng, encodePng, pixelAt, type Rgba } from '../png'
import { isBox } from './designRedraw'
import { validatePixelization } from './pixelization'

function isOutline(value: unknown): boolean {
  return Array.isArray(value) && value.length >= 3 && value.every((p: unknown) =>
    Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n) && n >= 0 && n <= 1))
}

export function parsePictureRegions(value: unknown): PictureRegion[] {
  if (!Array.isArray(value)) return []
  return value.filter((r): r is PictureRegion => {
    if (!r || typeof r.id !== 'string' || !r.id) return false
    if (r.part !== 'feature') return ['face', 'hand', 'color', 'foot'].includes(r.part) && isBox(r.box) &&
      (r.outline === undefined || isOutline(r.outline))
    if (typeof r.name !== 'string' || !r.name.trim()) return false
    if (r.visibility === 'hidden' || r.visibility === 'uncertain') return true
    return r.visibility === 'visible' && ['tone', 'detail'].includes(r.mode) && isBox(r.sample) && isOutline(r.outline)
  })
}

export function mergePictureEdit(draft: Rgba, edit: Rgba, allowed: number[], palette: string[]) {
  if (edit.width !== draft.width || edit.height !== draft.height) throw new Error('손질 중 캔버스 크기가 바뀌었습니다.')
  const mask = new Set(allowed)
  const colors = new Set(palette.map((color) => color.toLowerCase()))
  const image = { ...draft, data: draft.data.slice() }
  let changed = 0
  let reverted = 0
  for (let i = 0; i < draft.width * draft.height; i++) {
    const x = i % draft.width
    const y = Math.floor(i / draft.width)
    const after = pixelAt(edit, x, y)
    if (pixelAt(draft, x, y) === after) continue
    if (!mask.has(i) || draft.data[4 * i + 3] !== 255 || !after || !colors.has(after)) {
      reverted++
      continue
    }
    image.data.set(edit.data.subarray(4 * i, 4 * i + 4), 4 * i)
    changed++
  }
  return { image, changed, reverted }
}

type FeatureCheck =
  | { name: string; mode: 'tone' | 'detail'; colors: string[]; cells: number[] }
  | { name: string; id: string; status: 'unverified'; cells: [] }

function featureDifferences(image: Rgba, checks: FeatureCheck[]) {
  return checks.filter((check) => {
    if ('status' in check) return true
    return !check.cells.every((i) => check.colors.includes(pixelAt(image, i % image.width, Math.floor(i / image.width)) ?? ''))
  })
}

interface AccentCheck {
  color: string
  minCount: number
  cx: number
  cy: number
  left: number
  top: number
  right: number
  bottom: number
}

function missingAccents(image: Rgba, checks: AccentCheck[]): number {
  // Each pixel belongs to its closest same-color reference feature, even when search boxes overlap.
  const owners = new Map<number, { index: number; distance: number }>()
  for (const [index, { color, cx, cy, left, top, right, bottom }] of checks.entries()) {
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        if (pixelAt(image, x, y) !== color) continue
        const cell = y * image.width + x
        const distance = (x + .5 - cx) ** 2 + (y + .5 - cy) ** 2
        const owner = owners.get(cell)
        if (!owner || distance < owner.distance) owners.set(cell, { index, distance })
      }
    }
  }
  const counts = checks.map(() => 0)
  for (const { index } of owners.values()) counts[index]++
  return checks.filter(({ minCount }, index) => counts[index] < minCount).length
}

/** A character 시안's one-cut input, shared by 픽셀화 and 옵션 확인. */
export function characterPictureInput({ size, ...input }: Pick<PicturePixelsInput, 'source' | 'style' | 'draftMethod' | 'palette' | 'features'> & { size: PixelizationSize }): PicturePixelsInput {
  const { source, style, draftMethod, palette, features } = input
  return {
    ...size, kind: 'character', source, groundY: size.height - 2, style, draftMethod, rows: 1, columns: 1, loop: false,
    palette, features, cuts: [{ cutId: 'f1', cell: 1, grounded: true, poseText: '' }]
  }
}

interface PictureActions {
  locate: (picture: string, reference: string) => Promise<Map<string, PictureRegion[]>>
  edit: (cut: PictureCut, image: Rgba, colors: string[], images: string[], allowed: number[], differences: FeatureCheck[]) => Promise<Rgba>
}

export function pictureInputHash(input: PicturePixelsInput, sheetHash: string): string {
  return hashJson({ ...input, aiReference: input.aiReference?.scale, source: input.source.hash, picture: sheetHash })
}

export async function processPicture(
  input: PicturePixelsInput, services: PicturePixelsServices, signal: AbortSignal, actions: PictureActions
): Promise<PicturePixelsResult> {
  const { folder, resourceRoot, pythonPath, progress } = services
  const { width, height, characterHeight, kind, source, palette } = input
  signal.throwIfAborted()
  if ('colors' in palette && (!palette.colors.length || !palette.colors.every((c) => /^#[0-9a-f]{6}$/i.test(c)))) {
    throw new Error('팔레트를 다시 골라 주세요.')
  }
  if (input.cuts.some((cut) => !Number.isSafeInteger(cut.cell) || cut.cell < 1 || cut.cell > input.rows * input.columns)) {
    throw new Error('그림 칸 번호를 확인해 주세요.')
  }
  await mkdir(folder, { recursive: true })
  const path = await services.picture(signal)
  signal.throwIfAborted()
  if (input.editCuts && input.cuts.some((cut) => !cut.regions)) throw new Error('저장한 부위가 없습니다.')
  progress?.(input.editCuts ? '저장한 부위 읽는 중' : '큰 그림 · 부위 찾는 중')
  const reference = input.aiReference?.path ?? source.path
  const located = input.cuts.some((cut) => !cut.regions) ? await actions.locate(path, reference) : null
  signal.throwIfAborted()
  const cuts = input.cuts.map((cut) => ({ ...cut, regions: parsePictureRegions(cut.regions ?? located?.get(cut.cutId)) }))
  const picture = { path, hash: sha256(await readFile(path)) }
  const rules = JSON.parse(await readFile(join(resourceRoot, 'resources/stages/picture-pixels.json'), 'utf8'))
  if (cuts.some(cut => cut.redrawFit)) {
    const { heightTolerance, footTolerance } = JSON.parse(await readFile(join(resourceRoot, 'resources/rules/motionPlan.json'), 'utf8'))
    Object.assign(rules.redrawFit, { heightTolerance, footTolerance })
  }
  const saved = { ...input, cuts, picture: path, rules }
  const inputHash = pictureInputHash(saved, picture.hash)
  await writeFile(join(folder, 'picture-input.json'), JSON.stringify(saved))
  progress?.('격자 복원 중')
  try {
    const processing = promisify(execFile)(pythonPath, ['-B', join(resourceRoot, 'python/picture_pixels.py'), folder], { signal })
    const stdout = processing.child.stdout
    if (stdout && progress) createInterface({ input: stdout }).on('line', (line) => {
      if (line === 'palette') progress('색 맞추는 중')
    })
    await processing
  } catch (error) {
    signal.throwIfAborted()
    const detail = (error as { stderr?: string }).stderr?.trim()
    throw new Error(detail || '픽셀화 스크립트를 실행하지 못했습니다.', { cause: error })
  }
  const output: Omit<PicturePixelsResult, 'cuts'> & { cuts: (PictureCutResult & { allowed: number[]; featureChecks?: FeatureCheck[]; accentChecks?: AccentCheck[] })[] } =
    JSON.parse(await readFile(join(folder, 'picture-output.json'), 'utf8'))
  const results: PictureCutResult[] = []
  let edited = false
  let firstFailure: string | undefined
  const validate = (image: Rgba, drawn?: number) => validatePixelization(image, { width, height, characterHeight }, output.palette, kind === 'motion', drawn)
  const drafts = await Promise.all(output.cuts.map(async ({ draft, fit }) => {
    if (!draft) return null
    const image = decodePng(await readFile(draft))
    validate(image, fit?.result.height)
    return image
  }))
  for (const [index, cut] of cuts.entries()) {
    signal.throwIfAborted()
    const { allowed: locatedCells, featureChecks = [], accentChecks = [], ...result } = output.cuts[index]
    result.regions = cut.regions
    results.push(result)
    if (input.editCuts && !input.editCuts.includes(cut.cutId)) continue
    const draft = drafts[index]
    if (!draft || result.clipped) continue
    result.result = result.draft
    let allowed = locatedCells
    if (kind === 'character') {
      allowed = []
      for (let i = 0; i < draft.width * draft.height; i++) {
        if (draft.data[4 * i + 3] === 255) allowed.push(i)
      }
    }
    if (input.aiReference && !accentChecks.length && !input.features?.length && !cut.regions.some((r) => r.part === 'feature')) {
      result.warnings.push('특징 미확인 · 기준 그림과 대조할 특징을 찾지 못했습니다.')
    }
    const differences = featureDifferences(draft, featureChecks)
    const warn = (missing: FeatureCheck[]) => {
      for (const check of missing) {
        const message = 'status' in check ? '특징 미확인' : '기준 그림과 다른 특징을 확인해 주세요'
        result.warnings.push(`${message} · ${check.name}`)
      }
    }
    const warnAccents = (image: Rgba) => {
      const count = missingAccents(image, accentChecks)
      if (count) result.warnings.push(`특징 미확인 · 기준 그림의 작은 특징 ${count}곳`)
    }
    if (!allowed.length) {
      warn(differences)
      warnAccents(draft)
      if (kind === 'motion') result.warnings.push('손질할 얼굴·손 위치를 확인해 주세요.')
      continue
    }
    const at = input.editCuts?.indexOf(cut.cutId) ?? index
    progress?.(`손질 ${at + 1}/${input.editCuts?.length ?? cuts.length}`)
    const neighbor = (delta: number) => {
      const n = index + delta
      return output.cuts[input.loop ? (n + cuts.length) % cuts.length : n]?.draft
    }
    const images = [...new Set([reference, path, cut.before ?? neighbor(-1), cut.after ?? neighbor(1)]
      .filter((p): p is string => !!p && p !== result.draft))]
    try {
      const edit = await actions.edit(cut, draft, output.palette, images, allowed, differences)
      signal.throwIfAborted()
      const { image, changed, reverted } = mergePictureEdit(draft, edit, allowed, output.palette)
      validate(image, result.fit?.result.height)
      const resultPath = join(folder, `result-${cut.cell}.png`)
      await writeFile(resultPath, encodePng(image))
      warn(featureDifferences(image, featureChecks))
      warnAccents(image)
      result.changed = changed
      result.reverted = reverted
      if (reverted) result.warnings.push(`허용 범위를 벗어난 ${reverted}칸을 되돌렸습니다.`)
      result.result = resultPath
      edited = true
    } catch (error) {
      signal.throwIfAborted()
      const message = error instanceof Error ? error.message : String(error)
      if (kind === 'character') {
        result.warnings.unshift(`AI 손질을 받지 못해 앱 초안을 남겼습니다. ${message}`)
        warn(differences)
        warnAccents(draft)
        continue
      }
      result.drawn = false
      delete result.result
      const reason = `손질 실패 · ${message}`
      firstFailure ??= reason
      result.warnings.push(reason)
    }
  }
  if (!edited && firstFailure) throw new Error(firstFailure)
  return { ...output, inputHash, picture, cuts: results }
}
