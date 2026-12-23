import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { drawingLimit } from '../core/ai/drawingLimit'
import { canonicalJson } from '../core/hash'
import { asInt, asString } from '../shared/json'
import { prepareFirstPicture, readFirstPicture, type FirstPicture } from '../core/kinds/firstDraw'
import { libraryPaths, openLibrary } from '../core/library'
import { decodePng } from '../core/png'
import { refuseHeld } from '../core/migrationHold'
import { preserveCharacterComposition } from '../shared/initialPose'
import { readKindPixelization } from '../core/stages/kindPixelization'
import { DESIGN, PIXEL, stageContext } from '../core/stages/character'
import { candidatePng, type PrepareStageOptions } from '../core/stages/runs'
import {
  parseInferredStyle, parseStyleFeatures, readCandidateDesignStyle, STYLE_REFERENCE_RULE, styleDescription, styleFeatureLines,
  styleFeaturePrompt, styleInferencePrompt, styleReferenceSheet, suggestedStyleFeatures
} from '../core/stages/stylePrompts'
import { parseStyleEdit, parseStyleImages, parseStyleTarget } from '../core/styleValues'
import {
  assetStyleImagePath, putStyleImages, readAssetStyleSnapshot, readDraft, readStyle,
  recordStyleTest, styleImagePath
} from '../core/styles'
import type { RunChoice } from '../shared/runs'
import {
  DEFAULT_PIXELIZATION_TOOL, pixelizationChoice, STYLE_INFERENCE_MIN_IMAGES, type AixelStyleRunApi, type StyleCandidateTarget, type StyleImageRef,
  type StyleQuickFit, type StyleRedrawResult, type StyleReply
} from '../shared/styles'
import { PictureRecoveryError } from './runner/pictureFiles'
import { codexCleanupJudge, codexStyleDraw, runDirect } from './runner/pictureRun'
import { cancelStyleInference, cancelStylePixelization, cancelStyleRedraw, inferJobKey, redrawJobKey, styleRun } from './styleRunJobs'
import { registerStyleRunHandlers } from './styles'
import { drawingStyle } from './picturePixels'
import { pixelizeStyle } from './stylePixelization'
import { recordStyleRun } from './styleRunLog'

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

const ok = <T>(value: T): StyleReply<T> => ({ ok: true, value })

function codexChoice(options: PrepareStageOptions): Omit<RunChoice, 'tool'> {
  return { account: null, model: null, ...options.runDefaults?.codex, effort: null }
}

async function draw(
  root: string, prompt: string, references: string[], dir: string, options: PrepareStageOptions, signal: AbortSignal, source?: string,
  onDraw?: (choice: RunChoice) => void
): Promise<{ bytes: Buffer; generationNotice?: string }> {
  const output = join(dir, 'out', 'candidate-1.png')
  await mkdir(join(dir, 'out'))
  const sheet = await styleReferenceSheet(dir, references, source ? 1 : 0)
  const design = source ? [source] : []
  const generationImages = [...design, ...(sheet ? [sheet.file] : references)]
  const readPng = async (): Promise<Buffer> => {
    const bytes = await readFile(output)
    decodePng(bytes)
    return bytes
  }
  const choice: RunChoice = { ...codexChoice(options), tool: 'codex' }
  onDraw?.(choice)
  let generationNotice: string | undefined
  let extraOriginals: string[] | undefined
  const folder = join(libraryPaths.styles(root), '.failed-draws')
  const saveBundle = async (files: string[]) => {
    await mkdir(folder, { recursive: true })
    const saved = await mkdtemp(join(folder, 'originals-'))
    for (const file of files) await copyFile(file, join(saved, basename(file)))
    return saved
  }
  const request = [
    '내장 이미지 생성 도구 image_gen으로 그림 한 장을 그립니다. 대표 그림과 시안의 역할은 아래 각 지시를 따릅니다.',
    drawingLimit(1),
    generationImages.length ? `이미지 생성 도구에는 아래 PNG만 순서대로 보냅니다.\n${generationImages.join('\n')}` : '',
    sheet?.name,
    prompt,
    `도구가 만든 PNG를 원본 크기 그대로 "${output}"에 복사합니다. 생성 또는 저장에 실패하면 원인을 답합니다.`
  ].filter(Boolean).join('\n\n')
  return recordStyleRun(root, source ? '이미지 개선' : '시험 그림', request, signal, async (log) => {
    const result = await codexStyleDraw(choice, dir, signal, (notice, originals) => {
      generationNotice = notice
      extraOriginals = originals
    }, log)({ images: [...design, ...references], prompt: request }).catch(async (error: unknown) => {
      signal.throwIfAborted()
      const bytes = await readPng().catch(() => null)
      const recovery = error instanceof PictureRecoveryError ? error : null
      if (!bytes && !recovery) throw error
      let saved: string
      try {
        if (recovery) {
          saved = await saveBundle(recovery.originals)
          if (bytes) await writeFile(join(saved, 'candidate-1.png'), bytes, { flag: 'wx' })
        } else {
          await mkdir(folder, { recursive: true })
          saved = join(folder, `${randomUUID()}.png`)
          await writeFile(saved, bytes!, { flag: 'wx' })
        }
      } catch (cause) {
        const message = recovery ? generationNotice : errorText(error)
        throw new Error(`${message} · 그린 PNG 보관 실패 (${errorText(cause)})`, { cause: error })
      }
      if (recovery) throw new Error(`${recovery.message} ${generationNotice} · 보관 위치 ${saved}`, { cause: error })
      throw new Error(`${errorText(error)} · 그린 PNG를 ${saved}에 보관했습니다.`, { cause: error })
    })
    if (extraOriginals) {
      const saved = await saveBundle(extraOriginals).catch((cause: unknown) => {
        throw new Error(`${generationNotice} · 그린 PNG 보관 실패 (${errorText(cause)})`, { cause })
      })
      generationNotice += ` · 보관 위치 ${saved}`
    }
    signal.throwIfAborted()
    try {
      return { bytes: await readPng(), generationNotice }
    } catch {
      throw new Error(result.trim() ? `AI가 그린 PNG를 읽을 수 없습니다. ${result.trim().slice(0, 400)}` : 'AI가 그림을 보내지 않았습니다.')
    }
  })
}

async function styleCandidate(target: StyleCandidateTarget) {
  if (target.stageId !== DESIGN && target.stageId !== PIXEL) throw new Error('디자인이나 픽셀에서 시안을 골라 주세요.')
  const ctx = await stageContext(target)
  const kind = ctx.asset.meta.kind === 'character' ? null : await readKindPixelization(ctx.asset)
  if (ctx.asset.meta.kind !== 'character' && (ctx.asset.meta.method !== 'pixel' || ctx.id !== DESIGN || !kind)) {
    throw new Error('이미지 개선과 픽셀화를 지원하는 시안을 골라 주세요.')
  }
  await refuseHeld(ctx.asset.dir, 'edit')
  return { ctx, kind: kind?.targetSize.kind === 'character' ? undefined : kind?.targetSize.kind, ...await candidatePng(ctx, target.candidateId) }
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
          const prompt = styleInferencePrompt(images.length)
          return recordStyleRun(lib.root, '초안 채우기', prompt, signal, async (output) =>
            parseInferredStyle(await codexCleanupJudge(codexChoice(options), dir, { signal, output })({ prompt, images })))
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
        const { bytes, generationNotice } = await draw(lib.root, [
          `시험 그림\n그릴 대상\n${subject}`,
          '대상 하나를 투명 배경으로 그립니다. 본체가 한 장에 들어가게 두고 사방에 여백을 둡니다.',
          styleDescription(edit),
          images.length ? STYLE_REFERENCE_RULE : ''
        ].filter(Boolean).join('\n\n'), images, dir, options, signal)
        let fitted: Buffer | undefined
        let fitError = ''
        try {
          const folder = join(await realpath(dir), 'fit')
          await mkdir(folder)
          const choice = pixelizationChoice(DEFAULT_PIXELIZATION_TOOL, options.runDefaults)
          const tools = { resourceRoot: options.resourceRoot ?? process.cwd(), pythonPath: options.pythonPath ?? 'python3' }
          const picture: FirstPicture = {
            size: { kind: 'prop', width: 64, height: 64 }, design: bytes, palette: null, maxColors: 24,
            request: [`그릴 것 · ${subject}`, await drawingStyle(tools.resourceRoot, edit.pixelization)].filter(Boolean).join('\n\n')
          }
          const run = await prepareFirstPicture(folder, picture, { ...tools, worker: { type: 'cli', choice } })
          await recordStyleRun(lib.root, '시험 그림을 격자에 그리기', run.prompt, signal, (output) => runDirect(choice, folder, signal, run, output))
          fitted = (await readFirstPicture(folder, picture, tools)).png
        } catch (error) {
          signal.throwIfAborted()
          fitError = errorText(error)
        }
        signal.throwIfAborted()
        const [image, quickImage] = await putStyleImages(lib, target, [
          { bytes, name: subject },
          ...(fitted ? [{ bytes: fitted, name: '게임 크기 그림' }] : [])
        ])
        const quickFit: StyleQuickFit = quickImage ? { state: 'ready', image: quickImage } : { state: 'failed', error: fitError }
        signal.throwIfAborted()
        return recordStyleTest(lib, target, { subject, version, edit, image, quickFit, generationNotice })
      }))
    },
    async suggestFeatures(target) {
      return ok(await styleRun(async (dir, signal) => {
        const { ctx, candidate, png, kind } = await styleCandidate(target)
        const source = join(dir, 'design.png')
        await writeFile(source, png)
        const options = await getStageRunOptions()
        const { composition } = ctx.asset.meta
        const prompt = [styleFeaturePrompt(candidate, kind, composition && composition.face !== 'visible'),
          preserveCharacterComposition(composition)].filter(Boolean).join('\n\n')
        return recordStyleRun(ctx.asset.lib.root, '남길 특징 제안', prompt, signal, async (output) =>
          suggestedStyleFeatures(await codexCleanupJudge(codexChoice(options), dir, { signal, output })({ prompt, images: [source] }), candidate))
      }))
    },
    async redraw(input) {
      try {
        return ok(await styleRun<StyleRedrawResult>(async (dir, signal) => {
          const { ctx, candidate, png, kind } = await styleCandidate(input)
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
          const prompt = [
            '이미지 개선',
            '첫 첨부는 생김새 참고 시안입니다.',
            kind ? {
              item: '아이템의 실루엣, 손잡이와 재질의 색 배치를 유지하며 픽셀풍으로 그립니다.',
              prop: '소품의 실루엣, 방향과 바닥 접점을 유지하며 픽셀풍으로 그립니다.',
              effect: '이펙트 첫 컷의 발광 중심, 띠, 의도한 불꽃과 점을 유지하며 픽셀풍으로 그립니다.'
            }[kind] : '시안의 실루엣, 자세, 방향, 장비와 색 배치를 유지하며 픽셀풍으로 새로 그립니다.',
            '투명 바탕에 본체 전체를 가운데에 놓고 둘레에 여백을 둡니다.',
            preserveCharacterComposition(asset.meta.composition),
            style ? styleDescription(style) : '',
            references.length ? STYLE_REFERENCE_RULE : '',
            features.length ? `남길 특징\n${styleFeatureLines(features)}` : ''
          ].filter(Boolean).join('\n\n')
          let drawing: Awaited<ReturnType<typeof draw>>
          try {
            drawing = await draw(asset.lib.root, prompt, references, dir, options, signal, source)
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
          return { state: 'improved', original: await save('개선한 시안', drawing.bytes), generationNotice: drawing.generationNotice }
        }, redrawJobKey(input)))
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return ok({ state: 'canceled' })
        throw error
      }
    },
    async cancelRedraw(input) {
      cancelStyleRedraw(input)
      return ok(undefined)
    },
    async pixelize(input, progress) {
      try {
        await styleRun(async (dir, signal) => {
          const { ctx, candidate } = await styleCandidate(input)
          if (ctx.asset.meta.method !== 'pixel') throw new Error('픽셀 에셋의 시안을 골라 주세요.')
          await pixelizeStyle(ctx, candidate, input, dir, signal, getStageRunOptions, progress)
        }, redrawJobKey(input, 'pixelize'))
      } catch (error) {
        if (!(error instanceof Error && error.name === 'AbortError')) throw error
      }
      return ok(undefined)
    },
    async cancelPixelize(input) {
      await cancelStylePixelization(input)
      return ok(undefined)
    }
  }
  registerStyleRunHandlers(handlers)
}
