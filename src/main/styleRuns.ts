import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { canonicalJson } from '../core/hash'
import { asInt, asString } from '../core/json'
import { openLibrary } from '../core/library'
import { decodePng } from '../core/png'
import { refuseHeld } from '../core/migrationHold'
import { DESIGN, PIXEL, stageContext } from '../core/stages/character'
import {
  candidatePng, convertCharacterDesign, redrawConversionSettings, styleDesignPalette,
  styleTestConversionSettings, type PrepareStageOptions
} from '../core/stages/runs'
import {
  parseInferredStyle, parseStyleFeatures, readCandidateDesignStyle, STYLE_REFERENCE_RULE, styleDrawingRules,
  styleFeaturePrompt, styleInferencePrompt, stylePixelRules, styleReferenceSheet, suggestedStyleFeatures
} from '../core/stages/stylePrompts'
import { parseStyleEdit, parseStyleImages, parseStyleTarget } from '../core/styleValues'
import {
  assetStyleImagePath, putStyleImages, readAssetStyleSnapshot, readDraft, readStyle,
  recordStyleTest, styleImagePath
} from '../core/styles'
import type { RunChoice } from '../shared/runs'
import {
  STYLE_INFERENCE_MIN_IMAGES, type AixelStyleRunApi, type StyleCandidateTarget, type StyleImageRef,
  type StyleQuickFit, type StyleRedrawResult, type StyleReply
} from '../shared/styles'
import { codexCleanupJudge, codexStyleDraw } from './runner/runner'
import { cancelStyleInference, cancelStyleRedraw, inferJobKey, redrawJobKey, styleRun } from './styleRunJobs'
import { registerStyleRunHandlers } from './styles'

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

const ok = <T>(value: T): StyleReply<T> => ({ ok: true, value })

function codexChoice(options: PrepareStageOptions): Omit<RunChoice, 'tool'> {
  return { account: null, model: null, ...options.runDefaults?.codex, effort: null }
}

async function draw(
  prompt: string, references: string[], dir: string, options: PrepareStageOptions, signal: AbortSignal, source?: string
): Promise<Buffer> {
  const output = join(dir, 'out', 'candidate-1.png')
  await mkdir(join(dir, 'out'))
  const sheet = await styleReferenceSheet(dir, references, source ? 1 : 0)
  const design = source ? [source] : []
  const generationImages = [...design, ...(sheet ? [sheet.file] : references)]
  const result = await codexStyleDraw(codexChoice(options), dir, signal)({
    images: [...design, ...references],
    prompt: [
      '내장 이미지 생성 도구 image_gen으로 그림 한 장을 그립니다. 대표 그림과 시안의 역할은 아래 각 지시를 따릅니다.',
      generationImages.length ? `이미지 생성 도구에는 아래 PNG만 순서대로 보냅니다.\n${generationImages.join('\n')}` : '',
      sheet?.name,
      prompt,
      `도구가 만든 PNG를 원본 크기 그대로 "${output}"에 복사합니다. 생성 또는 저장에 실패하면 원인을 답합니다.`
    ].filter(Boolean).join('\n\n')
  })
  signal.throwIfAborted()
  try {
    const bytes = await readFile(output)
    decodePng(bytes)
    return bytes
  } catch {
    throw new Error(result.trim() ? `AI가 그린 PNG를 읽을 수 없습니다. ${result.trim().slice(0, 400)}` : 'AI가 그림을 보내지 않았습니다.')
  }
}

async function characterCandidate(target: StyleCandidateTarget) {
  if (target.stageId !== DESIGN && target.stageId !== PIXEL) throw new Error('디자인이나 픽셀에서 시안을 골라 주세요.')
  const ctx = await stageContext(target)
  if (ctx.asset.meta.kind !== 'character') throw new Error('픽셀 캐릭터 시안을 골라 주세요.')
  await refuseHeld(ctx.asset.dir, 'edit')
  return { ctx, ...await candidatePng(ctx, target.candidateId) }
}

export function registerStyleRuns(getStageRunOptions: () => Promise<PrepareStageOptions>): void {
  const handlers: AixelStyleRunApi = {
    async infer(input) {
      const { root, runId } = input
      const target = parseStyleTarget(input.target)
      const key = runId === undefined ? undefined : inferJobKey({ root, target, runId })
      try {
        return ok(await styleRun(async (dir, signal) => {
          const lib = await openLibrary(root)
          const references = parseStyleImages(input.images)
          if (new Set(references.map(({ hash }) => hash)).size < STYLE_INFERENCE_MIN_IMAGES) {
            throw new Error(`서로 다른 대표 그림을 ${STYLE_INFERENCE_MIN_IMAGES}장 이상 넣어 주세요.`)
          }
          const images = await Promise.all(references.map((image) => styleImagePath(lib, target, image)))
          const options = await getStageRunOptions()
          const answer = await codexCleanupJudge(codexChoice(options), dir, { signal })({
            prompt: styleInferencePrompt(images.length), images
          })
          return parseInferredStyle(answer)
        }, key))
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          return { ok: false, canceled: true, error: '초안 채우기를 그만뒀습니다.' }
        }
        throw error
      }
    },
    async cancelInfer(input) {
      await cancelStyleInference(input)
      return ok(undefined)
    },
    async test(input) {
      return ok(await styleRun(async (dir, signal) => {
        const lib = await openLibrary(input.root)
        const target = parseStyleTarget(input.target)
        const subject = asString(input.subject, '그릴 대상').trim()
        if (!subject) throw new Error('그릴 대상을 적어 주세요.')
        const version = input.version === null ? null : asInt(input.version, '화풍 판', 1)
        const edit = parseStyleEdit(input.edit)
        if ('styleId' in target) {
          const saved = await readStyle(lib, target.styleId, version ?? undefined)
          if (version !== null && canonicalJson(parseStyleEdit(saved)) !== canonicalJson(edit)) {
            throw new Error('시험 값이 고른 화풍 판과 다릅니다.')
          }
        } else {
          if (version !== null) throw new Error('초안 시험에는 저장 판이 없습니다.')
          await readDraft(lib, target.draftId)
        }
        const images = await Promise.all(edit.representativeImages.map((image) => styleImagePath(lib, target, image)))
        const options = await getStageRunOptions()
        const bytes = await draw([
          `시험 그림\n그릴 대상\n${subject}`,
          '대상 하나를 투명 배경으로 그립니다. 본체가 한 장에 들어가게 두고 사방에 여백을 둡니다.',
          styleDrawingRules(edit),
          images.length ? STYLE_REFERENCE_RULE : ''
        ].filter(Boolean).join('\n\n'), images, dir, options, signal)
        let fitted: Buffer | undefined
        let fitError = ''
        try {
          const result = await convertCharacterDesign(bytes, styleTestConversionSettings(), join(dir, 'fit'),
            options.resourceRoot ?? process.cwd(), options.pythonPath ?? 'python3', { signal })
          fitted = result.bytes
        } catch (error) {
          signal.throwIfAborted()
          fitError = errorText(error)
        }
        signal.throwIfAborted()
        const [image, quickImage] = await putStyleImages(lib, target, [
          { bytes, name: subject },
          ...(fitted ? [{ bytes: fitted, name: '빠른 변환' }] : [])
        ])
        const quickFit: StyleQuickFit = quickImage ? { state: 'ready', image: quickImage } : { state: 'failed', error: fitError }
        signal.throwIfAborted()
        return recordStyleTest(lib, target, { subject, version, edit, image, quickFit })
      }))
    },
    async suggestFeatures(target) {
      return ok(await styleRun(async (dir, signal) => {
        const { candidate, png } = await characterCandidate(target)
        const source = join(dir, 'design.png')
        await writeFile(source, png)
        const options = await getStageRunOptions()
        const answer = await codexCleanupJudge(codexChoice(options), dir, { signal })({
          prompt: styleFeaturePrompt(candidate), images: [source]
        })
        return suggestedStyleFeatures(answer, candidate)
      }))
    },
    async redraw(input) {
      try {
        return ok(await styleRun<StyleRedrawResult>(async (dir, signal) => {
          const { ctx, candidate, png } = await characterCandidate(input)
          const { asset } = ctx
          const features = parseStyleFeatures(input.features, candidate)
          const { styleSnapshotId } = await readCandidateDesignStyle(asset, candidate)
          const style = styleSnapshotId ? await readAssetStyleSnapshot(asset, styleSnapshotId) : null
          if (style) await readStyle(asset.lib, style.styleId, style.version).catch(() => {
            throw new Error('시안의 화풍을 찾을 수 없습니다. 다른 화풍을 고른 뒤 시안부터 다시 그려 주세요.')
          })
          const source = join(dir, 'design.png')
          await writeFile(source, png)
          const references = style ? await Promise.all(style.representativeImages.map(({ hash }) =>
            assetStyleImagePath(asset, style.snapshotId, hash))) : []
          const options = await getStageRunOptions()
          const settings = await redrawConversionSettings(ctx)
          const palette = await styleDesignPalette(png, settings, dir, { ...options, signal })
          const size = settings.bodyLength === undefined ? `키 ${settings.characterHeight}칸` : `몸길이 ${settings.bodyLength}칸`
          const prompt = [
            '다시 그리기',
            '첫 첨부는 생김새 참고 시안입니다. 시안의 실루엣, 자세, 방향, 장비와 색 배치를 유지하며 처음부터 픽셀풍으로 새로 그립니다.',
            `투명 바탕의 ${settings.width}×${settings.height}칸 캔버스에 ${size}로 맞춥니다. 본체를 가운데와 바닥 줄에 두고 둘레를 한 칸 이상 비웁니다.`,
            '각 칸은 불투명한 한 색 또는 완전 투명입니다. 큰 원본은 같은 크기의 픽셀 칸을 정수배로 그립니다. 격자선, 글, 반투명 경계는 그리지 않습니다.',
            style ? styleDrawingRules(style) : '',
            style ? stylePixelRules(style.pixelization) : '',
            references.length ? STYLE_REFERENCE_RULE : '',
            `허용 팔레트 ${palette.join(' ')}\n이 색만 씁니다. 화풍의 선 색도 허용 팔레트에서 가장 가까운 색으로 그립니다.`,
            features.length ? `남길 특징\n${features.map(({ name, note, box }) =>
              `- ${name} (${box.x}, ${box.y}, ${box.width}×${box.height}): ${note}`).join('\n')}` : ''
          ].filter(Boolean).join('\n\n')
          let bytes: Buffer
          try {
            bytes = await draw(prompt, references, dir, options, signal, source)
          } catch (error) {
            if (signal.aborted) return { state: 'canceled' }
            return { state: 'draw-failed', error: errorText(error) }
          }
          const save = async (name: string, bytes: Buffer): Promise<StyleImageRef> => {
            signal.throwIfAborted()
            const { width, height } = decodePng(bytes)
            const { hash } = await asset.blobs.put(bytes, 'png')
            signal.throwIfAborted()
            return { hash, ext: 'png', width, height, name }
          }
          let fitted: Awaited<ReturnType<typeof convertCharacterDesign>>
          try {
            fitted = await convertCharacterDesign(bytes, { ...settings, palette }, join(dir, 'fit'),
              options.resourceRoot ?? process.cwd(), options.pythonPath ?? 'python3', { signal })
          } catch (error) {
            return { state: 'fit-failed', original: await save('다시 그린 원본', bytes), error: errorText(error) }
          }
          const original = await save('다시 그린 원본', bytes)
          return { state: 'ready', original, fitted: await save('다시 그린 안', fitted.bytes) }
        }, redrawJobKey(input)))
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return ok({ state: 'canceled' })
        throw error
      }
    },
    async cancelRedraw(input) {
      cancelStyleRedraw(input)
      return ok(undefined)
    }
  }
  registerStyleRunHandlers(handlers)
}
