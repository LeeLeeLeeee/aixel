import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { preserveCharacterComposition } from '../shared/initialPose'
import { AGY_NO_PIXELS, type RunChoice } from '../shared/runs'
import { DEFAULT_PIXELIZATION_TOOL, PIXELIZATION_AIS, pixelizationChoice, type PixelizationDisplay, type PixelizationRequest, type StyleImageRef } from '../shared/styles'
import { decodePng, encodePng } from '../core/png'
import { readAssetStyleSnapshot } from '../core/styles'
import { readCharacterSpec, PIXEL, TOUCH, type StageContext } from '../core/stages/character'
import { readKindPixelization } from '../core/stages/kindPixelization'
import { runDesignPixelization } from '../core/stages/designRedraw'
import { parseStyleFeatures, readCandidateDesignStyle } from '../core/stages/stylePrompts'
import { characterPictureInput } from '../core/stages/picturePixels'
import { measureKindDraft, parsePixelizationSize, validatePixelization } from '../core/stages/pixelization'
import { convertCharacterDesign, kindPixelizationSettings, type candidatePng, type PrepareStageOptions } from '../core/stages/runs'
import { hashJson } from '../core/hash'
import { editPixels, pixelizationPrompt, runPicturePixels, styleRules } from './picturePixels'
import { readPalette } from '../core/palette'
import { prepareFirstPicture, readFirstPicture, type FirstPicture } from '../core/kinds/firstDraw'
import { readKindRequest } from '../core/stages/kinds'
import { runDirect } from './runner/runner'
import { recordStyleRun } from './styleRunLog'

export async function pixelizeStyle(
  ctx: StageContext, candidate: Awaited<ReturnType<typeof candidatePng>>['candidate'], input: PixelizationRequest,
  dir: string, signal: AbortSignal, getOptions: () => Promise<PrepareStageOptions>,
  draw: (root: string, prompt: string, references: string[], dir: string, options: PrepareStageOptions,
    signal: AbortSignal, source: string, onDraw: (choice: RunChoice) => void) => Promise<{ bytes: Buffer; generationNotice?: string }>,
  onProgress?: (display: PixelizationDisplay) => void
): Promise<void> {
  if (input.source !== 'design' && input.source !== 'improved') throw new Error('픽셀화할 시안을 골라 주세요.')
  const options = await getOptions()
  const tool = input.tool ?? DEFAULT_PIXELIZATION_TOOL
  if (!PIXELIZATION_AIS.some((option) => option === tool)) throw new Error(tool === 'agy' ? AGY_NO_PIXELS : '픽셀화 AI를 골라 주세요.')
  const choice = pixelizationChoice(tool, options.runDefaults)
  const { asset } = ctx
  const kind = await readKindPixelization(asset)
  if (kind && input.targetSize !== undefined) throw new Error('이 종류의 목표 크기는 에셋 설정을 따릅니다.')
  if (!kind && asset.meta.kind !== 'character') throw new Error('이 종류의 디자인은 픽셀화할 수 없습니다.')
  const { draftMethod } = input
  if (draftMethod !== undefined && draftMethod !== 'area' && draftMethod !== 'dominant') throw new Error('픽셀화 초안 방식을 골라 주세요.')
  if (kind && draftMethod === 'dominant') throw new Error('가장 많이 쓰인 색은 캐릭터 초안에서 고를 수 있습니다.')
  const defaults = kind?.defaults ?? (await readCharacterSpec(asset)).defaults
  const target = kind?.targetSize ?? parsePixelizationSize(input.targetSize ?? { ...defaults.canvas, characterHeight: defaults.characterHeight })
  const stageId = kind ? PIXEL : TOUCH
  const features = parseStyleFeatures(input.features, candidate)
  const design = { hash: candidate.blob, ext: 'png' as const, width: candidate.width, height: candidate.height, name: '시안' }
  const engine = ({ tool, model, effort }: RunChoice) => ({ tool, model, effort })
  const display: PixelizationDisplay = { engine: engine(choice), progress: kind ? '준비 중' : '큰 그림 확인 중' }
  const progress = (text: string, active: RunChoice = choice): void => {
    display.progress = text
    display.engine = engine(active)
    onProgress?.(display)
  }
  await runDesignPixelization(asset, { ...input, tool }, design, target, signal, async (source, startAi, cachedPicture) => {
    const { styleSnapshotId } = await readCandidateDesignStyle(asset, candidate)
    const style = styleSnapshotId ? await readAssetStyleSnapshot(asset, styleSnapshotId) : null
    const resourceRoot = options.resourceRoot ?? process.cwd()
    const cwd = await realpath(dir)
    const sourcePath = join(cwd, 'design.png')
    if (!kind) {
      const { palette: ref } = await readCharacterSpec(asset)
      if (ref?.paletteId && (!defaults.palette || !await readPalette(asset.lib, ref.paletteId, ref.version).catch(() => null))) {
        throw new Error('팔레트를 다시 골라 주세요.')
      }
      const size = parsePixelizationSize(target)
      const original = sourcePath
      await writeFile(original, await asset.blobs.get(design))
      const save = async (bytes: Buffer, name: string): Promise<StyleImageRef> => {
        const { width, height } = decodePng(bytes)
        return { ...await asset.blobs.put(bytes, 'png'), ext: 'png', width, height, name }
      }
      const { composition } = asset.meta
      const rules = preserveCharacterComposition(composition)
      const guide = (await readFile(join(resourceRoot, 'resources/stages/picture-character.md'), 'utf8')).replace(
        '{{readableFeatures}}', composition && composition.face !== 'visible'
          ? '남길 특징을 지키고 게임에서 줄여도 원본의 특징이 읽히는'
          : '얼굴과 남길 특징을 지키고 게임에서 줄여도 눈과 손이 읽히는'
      )
      const prompt = guide + (rules ? '\n' + rules + '\n' : '')
        + JSON.stringify({ style: style?.pixelization, description: style?.description,
          features: features.map(({ id, name, note, box }) => ({ id, name, note, box })) })
      const picture = input.source === 'improved' ? source : await cachedPicture(hashJson([design.hash, prompt]), async () => {
        const drawing = await draw(asset.lib.root, prompt, [], cwd, options, signal, original,
          (active) => progress('큰 그림 준비 중', active))
        display.generationNotice = drawing.generationNotice
        return save(drawing.bytes, '큰 그림')
      })
      const large = join(cwd, 'picture.png')
      await writeFile(large, await asset.blobs.get(picture))
      const normalize = ({ x, y, width, height }: typeof features[number]['box']) => ({
        x: x / design.width, y: y / design.height, width: width / design.width, height: height / design.height
      })
      const output = await runPicturePixels(asset, stageId, choice, characterPictureInput({
        size, source: { path: original, hash: design.hash }, style: style?.pixelization, draftMethod: draftMethod ?? 'area',
        palette: defaults.palette ? { colors: defaults.palette, revision: String(ref?.version ?? '') } : { maxColors: defaults.maxColors },
        features: features.map(({ id, name, note, sample }) => ({ id, name, note, sample: sample && {
          ...normalize(sample), erase: sample.erase?.map(normalize)
        } }))
      }), { folder: cwd, resourceRoot, progress, pythonPath: options.pythonPath ?? 'python3', picture: async () => large }, signal, startAi)
      const [cut] = output.cuts
      if (!cut?.draft || !cut.result) throw new Error('픽셀화할 본체를 찾을 수 없습니다.')
      return {
        picture, regions: cut.regions, pictureFit: cut.fit, fit: source.hash === picture.hash ? cut.fit : undefined,
        palette: output.palette, paletteHash: hashJson([defaults.palette, defaults.maxColors, ref]),
        inputHash: output.inputHash, featureColors: output.featureColors, warnings: cut.warnings,
        draft: await save(await readFile(cut.draft), '앱 초안'), result: await save(await readFile(cut.result), '픽셀화 결과')
      }
    }
    const sourceBytes = await asset.blobs.get({ hash: source.hash, ext: 'png' })
    await writeFile(sourcePath, sourceBytes)
    if (target.kind === 'item' || target.kind === 'prop') {
      const request = await readKindRequest(asset)
      const keep = features.map(({ name, note }) => `- ${name}${note ? ` — ${note}` : ''}`)
      const picture: FirstPicture = {
        size: target, design: sourceBytes, palette: defaults.palette, maxColors: defaults.maxColors,
        request: [`그릴 것 · ${asset.meta.name}`, request?.request, keep.length && `남길 특징\n${keep.join('\n')}`,
          await styleRules(resourceRoot, style?.pixelization)].filter(Boolean).join('\n\n')
      }
      const tools = { resourceRoot, pythonPath: options.pythonPath ?? 'python3' }
      const run = await prepareFirstPicture(cwd, picture, { ...tools, worker: { type: 'cli', choice } })
      progress('격자에 그리는 중')
      await startAi()
      await recordStyleRun(asset.lib.root, '격자에 바로 그리기', run.prompt, signal, (output) => runDirect(choice, cwd, signal, run, output))
      const { png, palette, warnings } = await readFirstPicture(cwd, picture, tools)
      const result: StyleImageRef = { ...await asset.blobs.put(png, 'png'), ext: 'png', width: target.width, height: target.height, name: '픽셀화 결과' }
      return { result, palette, settingsHash: kind.settingsHash, warnings: warnings.length ? warnings : undefined }
    }
    const settings = kindPixelizationSettings(ctx, kind)
    const converted = await convertCharacterDesign(sourceBytes, settings, join(dir, 'fit'),
      resourceRoot, options.pythonPath ?? 'python3', { signal })
    progress('색 확인 중')
    const { image, palette } = converted
    const size = target.kind ? measureKindDraft(image, target, palette) : target
    const { prompt, timeoutSeconds } = await pixelizationPrompt(resourceRoot, size, palette, style?.pixelization, features, false, asset.meta.composition)
    const draft: StyleImageRef = { ...await asset.blobs.put(converted.bytes, 'png'), ext: 'png', width: image.width, height: image.height, name: '앱 초안' }
    progress('손질 1/1')
    let touched: { final: typeof image; bounds: ReturnType<typeof validatePixelization> }
    try {
      touched = await recordStyleRun(asset.lib.root, '픽셀화 손질', prompt, signal, async (output) => {
        const result = await editPixels(asset, stageId, choice, cwd, signal, image, palette, [sourcePath],
          { prompt, timeoutSeconds }, () => startAi(size), output)
        return { final: result, bounds: validatePixelization(result, size, palette) }
      })
    } catch (error) {
      signal.throwIfAborted()
      const message = error instanceof Error ? error.message : String(error)
      return {
        draft, result: { ...draft, name: '픽셀화 결과' }, palette, settingsHash: kind.settingsHash, fit: converted.fit ?? undefined,
        warnings: [`AI 손질을 받지 못해 앱 초안을 남겼습니다. ${message}`]
      }
    }
    const { final, bounds } = touched
    const result: StyleImageRef = { ...await asset.blobs.put(encodePng(final), 'png'), ext: 'png', width: final.width, height: final.height, name: '픽셀화 결과' }
    const fit = converted.fit
    const proven = fit && fit.source.width === bounds.width && fit.source.height === bounds.height &&
      fit.result.x === bounds.x && fit.result.y === bounds.y && fit.result.width === bounds.width && fit.result.height === bounds.height &&
      image.data.every((value, index) => index % 4 !== 3 || value === final.data[index])
    return { draft, result, palette, settingsHash: kind?.settingsHash, fit: proven ? fit : undefined }
  }, display)
}
