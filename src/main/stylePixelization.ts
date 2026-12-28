import { realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { designBox } from '../shared/designBox'
import { scenePrompt } from '../shared/gameScene'
import { preserveCharacterComposition } from '../shared/initialPose'
import { AGY_NO_PIXELS, type RunChoice } from '../shared/runs'
import { DEFAULT_PIXELIZATION_TOOL, PIXELIZATION_AIS, pixelizationChoice, type PixelizationDisplay, type PixelizationRequest, type StyleImageRef } from '../shared/styles'
import { blankImage, decodePng, encodePng } from '../core/png'
import { opaqueBox } from '../shared/mannequinHandles'
import { readAssetStyleSnapshot } from '../core/styles'
import { readCharacterSpec, type StageContext } from '../core/stages/character'
import { readKindPixelization } from '../core/stages/kindPixelization'
import { runDesignPixelization } from '../core/stages/designRedraw'
import { parseStyleFeatures, readCandidateDesignStyle } from '../core/stages/stylePrompts'
import { firstArea, prepareStills, readStills, stillZoom, type StillJob } from '../core/stages/stillDraw'
import { parsePixelizationSize, validatePixelization } from '../core/stages/pixelization'
import type { candidatePng, PrepareStageOptions } from '../core/stages/runs'
import { hashJson } from '../core/hash'
import { drawingStyle } from './picturePixels'
import { readPalette } from '../core/palette'
import { effectOpening, effectPlacementPrompt, prepareFirstPicture, readFirstPicture, usedColors, type FirstPicture } from '../core/kinds/firstDraw'
import { readKindRequest } from '../core/stages/kinds'
import { runDirect } from './runner/pictureRun'
import { recordStyleRun } from './styleRunLog'

/** W166: how many colours one character may use. */
const CHARACTER_COLORS = 24

export async function pixelizeStyle(
  ctx: StageContext, candidate: Awaited<ReturnType<typeof candidatePng>>['candidate'], input: PixelizationRequest,
  dir: string, signal: AbortSignal, getOptions: () => Promise<PrepareStageOptions>,
  onProgress?: (display: PixelizationDisplay) => void
): Promise<void> {
  if (input.source !== 'design' && input.source !== 'improved') throw new Error('픽셀화할 시안을 골라 주세요.')
  const options = await getOptions()
  const tool = input.tool ?? DEFAULT_PIXELIZATION_TOOL
  if (!PIXELIZATION_AIS.some((option) => option === tool)) throw new Error(tool === 'agy' ? AGY_NO_PIXELS : '픽셀화 AI를 골라 주세요.')
  const choice = pixelizationChoice(tool, options.runDefaults)
  const { asset } = ctx
  const kind = await readKindPixelization(asset, input.item)
  if (kind && input.targetSize !== undefined) throw new Error('이 종류의 목표 크기는 에셋 설정을 따릅니다.')
  if (!kind && asset.meta.kind !== 'character') throw new Error('이 종류의 디자인은 픽셀화할 수 없습니다.')
  const { draftMethod } = input
  if (draftMethod !== undefined && draftMethod !== 'area' && draftMethod !== 'dominant') throw new Error('픽셀화 초안 방식을 골라 주세요.')
  if (kind && draftMethod === 'dominant') throw new Error('가장 많이 쓰인 색은 캐릭터 초안에서 고를 수 있습니다.')
  const defaults = kind?.defaults ?? (await readCharacterSpec(asset)).defaults
  const target = kind?.targetSize ?? parsePixelizationSize(input.targetSize ?? { ...defaults.canvas, characterHeight: defaults.characterHeight })
  const features = parseStyleFeatures(input.features, candidate)
  const design = { hash: candidate.blob, ext: 'png' as const, width: candidate.width, height: candidate.height, name: '시안' }
  const engine = ({ tool, model, effort }: RunChoice) => ({ tool, model, effort })
  const display: PixelizationDisplay = { engine: engine(choice), progress: '준비 중' }
  const progress = (text: string): void => {
    display.progress = text
    onProgress?.(display)
  }
  const track = (output: (line: string) => void) => (line: string): void => {
    output(line)
    if (!line.trim() || line.startsWith('[stderr]')) return
    const now = Date.now()
    const publish = !display.lastResponseAt || Math.floor(now / 1000) !== Math.floor(display.lastResponseAt / 1000)
    display.lastResponseAt = now
    if (publish) onProgress?.(display)
  }
  await runDesignPixelization(asset, { ...input, tool }, design, target, signal, async (source, startAi) => {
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
      const picture = decodePng(await asset.blobs.get(source))
      const { palette: fixed, maxColors } = defaults
      const tall = size.characterHeight
      const seen = designBox(picture)
      const job: StillJob = {
        base: blankImage(size.width, size.height), design: encodePng(picture), designBounds: seen, palette: fixed,
        maxColors: Math.min(CHARACTER_COLORS, fixed?.length ?? maxColors), zoom: stillZoom(size),
        stills: [{ id: 'base', name: '기준 그림', ...firstArea(picture, size, tall, size.height - 2, seen) }]
      }
      const tools = { resourceRoot, pythonPath: options.pythonPath }
      const { prompt, command, images, followUp } = await prepareStills(cwd, job, { ...tools, worker: { type: 'cli', choice } }, {
        rules: ['캐릭터', tall >= 64 ? '큰 캐릭터' : tall >= 40 ? '중간 캐릭터' : '작은 캐릭터'],
        compare: '머리와 몸의 비율, 몸의 폭, 얼굴, 빠진 특징, 달라진 색, 서로 붙어 버린 팔다리',
        request: [
          scenePrompt('character', defaults), preserveCharacterComposition(asset.meta.composition), style && `화풍: ${style.description}`,
          await drawingStyle(resourceRoot, style?.pixelization)
        ].filter(Boolean).join('\n\n'),
        given: features.map(({ name, note }) => `남길 특징: ${name}${note ? ` — ${note}` : ''}`)
      })
      progress('격자에 그리는 중')
      await startAi()
      const warnings: string[] = []
      const png = await recordStyleRun(asset.lib.root, '첫 그림', prompt, signal, async (output) => {
        await runDirect(choice, cwd, signal, { prompt, command, images, followUp }, track(output))
        progress('결과 확인 중')
        return (await readStills(cwd, job, tools, (text) => warnings.push(text)))[0]
      })
      const image = decodePng(png)
      const box = opaqueBox(image)!
      const palette = fixed ?? usedColors(image)
      const bounds = validatePixelization(image, size, palette, false, box.bottom - box.top + 1)
      const fit = seen && {
        source: { x: seen.left, y: seen.top, width: seen.right - seen.left + 1, height: seen.bottom - seen.top + 1 }, result: bounds
      }
      const result: StyleImageRef = { ...await asset.blobs.put(png, 'png'), ext: 'png', width: size.width, height: size.height, name: '픽셀화 결과' }
      return {
        result, palette, paletteHash: hashJson([fixed, maxColors, ref]), warnings: warnings.length ? warnings : undefined,
        ...(fit && { fit, pictureFit: fit })
      }
    }
    const sourceBytes = await asset.blobs.get({ hash: source.hash, ext: 'png' })
    await writeFile(sourcePath, sourceBytes)
    if (!target.kind) throw new Error('이 종류의 디자인은 픽셀화할 수 없습니다.')
    const kindRequest = asset.meta.kind === 'character' ? null : await readKindRequest(asset)
    const request = asset.meta.kind === 'character' ? await readCharacterSpec(asset) : kindRequest
    const keep = features.map(({ name, note }) => `- ${name}${note ? ` — ${note}` : ''}`)
    const effect = kindRequest?.settings.kind === 'effect' ? kindRequest.settings.effect : null
    const opening = !!effect && !effect.loop && effect.frameCount > 1
    const picture: FirstPicture = {
      opening,
      size: target, design: sourceBytes, palette: defaults.palette, maxColors: defaults.maxColors,
      turned: target.kind === 'item' && !!target.item?.madeFor,
      face: asset.meta.composition?.face === 'visible',
      request: [`그릴 것 · ${asset.meta.name}`, opening ? effectOpening(request?.request ?? '') : request?.request,
        effectPlacementPrompt(effect?.placement, asset.meta.viewpoint), scenePrompt(asset.meta.kind, defaults), preserveCharacterComposition(asset.meta.composition),
        keep.length && `남길 특징\n${keep.join('\n')}`, await drawingStyle(resourceRoot, style?.pixelization, target.kind !== 'effect')].filter(Boolean).join('\n\n')
    }
    const tools = { resourceRoot, pythonPath: options.pythonPath ?? 'python3' }
    const run = await prepareFirstPicture(cwd, picture, { ...tools, worker: { type: 'cli', choice } })
    progress('격자에 그리는 중')
    await startAi()
    await recordStyleRun(asset.lib.root, '격자에 바로 그리기', run.prompt, signal, (output) => runDirect(choice, cwd, signal, run, track(output)))
    progress('결과 확인 중')
    const { png, palette, warnings } = await readFirstPicture(cwd, picture, tools)
    const result: StyleImageRef = { ...await asset.blobs.put(png, 'png'), ext: 'png', width: target.width, height: target.height, name: '픽셀화 결과' }
    return { result, palette, settingsHash: kind.settingsHash, warnings: warnings.length ? warnings : undefined }
  }, display)
}
