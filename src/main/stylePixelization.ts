import { randomUUID } from 'node:crypto'
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { RUN_TOOLS, type RunChoice } from '../shared/runs'
import { PIXELIZATION_TOOLS } from '../core/ai/keys'
import { DEFAULT_PIXELIZATION_TOOL, PIXELIZATION_MODELS, type PixelizationRequest, type PixelizationTargetSize, type StyleFeature, type StyleImageRef, type StylePixelization } from '../shared/styles'
import { aiDraftStageId, createAiDraft, openAiDraft, removeAiDraft } from '../core/aiDraft'
import { PREVIEW_KINDS, renderFrame } from '../core/methods/pixel/render'
import { encodePng } from '../core/png'
import { readAssetStyleSnapshot } from '../core/styles'
import { readCharacterSpec, PIXEL, TOUCH, type StageContext } from '../core/stages/character'
import { readKindPixelization } from '../core/stages/kindPixelization'
import { runDesignPixelization } from '../core/stages/designRedraw'
import { pixelDocument } from '../core/stages/pictures'
import { measureKindDraft, parsePixelizationSize, validatePixelization } from '../core/stages/pixelization'
import { convertCharacterDesign, kindPixelizationSettings, pixelizationSettings, type candidatePng, type PrepareStageOptions } from '../core/stages/runs'
import { parseStyleFeatures, readCandidateDesignStyle } from '../core/stages/stylePrompts'
import { aiKeys, issueRunKey, startAiServer } from './aiServer'
import { runPixelization } from './runner/runner'

interface PixelizationStyleRules {
  heading: string
  outline: Record<StylePixelization['outline']['mode'], string>
  dithering: Record<StylePixelization['dithering'], string>
  edgeMidtones: { on: string; off: string }
}

function pixelStyleRules(rules: PixelizationStyleRules, style: StylePixelization | undefined, includeOutline: boolean): string {
  const outline = style?.outline
  const lines = [
    includeOutline && fillRules(rules.outline[outline?.mode ?? 'keep'], { color: outline?.mode === 'one-color' ? outline.color : '' }),
    style && rules.dithering[style.dithering],
    style && rules.edgeMidtones[style.edgeMidtones ? 'on' : 'off']
  ].filter(Boolean)
  return lines.length ? [rules.heading, ...lines].join('\n') : ''
}

function fillRules(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '').replace(/\n{3,}/g, '\n\n').trim()
}

async function pixelizationPrompt(
  resourceRoot: string, target: PixelizationTargetSize, palette: string[],
  style: StylePixelization | undefined, features: StyleFeature[]
): Promise<{ prompt: string; timeoutSeconds: number }> {
  const read = (name: string) => readFile(join(resourceRoot, 'resources', 'stages', name), 'utf8').then((text) => text.trim())
  const [config, template, edits, featureTemplate] = await Promise.all([
    read('pixelize.json'), read(target.kind ? 'pixelize-rules.md' : 'pixelize-character.md'),
    read('pixelize-edits.md'), features.length ? read('pixelize-features.md') : ''
  ])
  const rules: { timeoutSeconds: number; characterExtras: boolean; style: PixelizationStyleRules } = JSON.parse(config)
  const { timeoutSeconds } = rules
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 2_147_483) {
    throw new Error('픽셀화 시간 제한을 초 단위로 설정해 주세요.')
  }
  const [kindRules, silhouette] = await Promise.all([
    target.kind ? read(`pixelize-${target.kind}.md`) : '',
    target.kind === 'item' || target.kind === 'prop' ? read('pixelize-silhouette.md') : ''
  ])
  const extras: Record<string, string> = !target.kind && rules.characterExtras
    ? JSON.parse(await read('pixelize-character-extras.json')) : {}
  const values = {
    ...Object.fromEntries(Object.entries(extras).map(([key, value]) => [key, ` ${value}`])),
    canvasWidth: String(target.width),
    canvasHeight: String(target.height),
    characterHeight: String(target.characterHeight),
    palette: palette.join(', '),
    style: pixelStyleRules(rules.style, style, target.kind !== 'effect'),
    features: fillRules(featureTemplate, { featureList: features.map(({ name, note }) => `- ${name}${note ? ` — ${note}` : ''}`).join('\n') }),
    kindRules: fillRules(kindRules, { longSide: target.kind === 'item' ? String(target.longSide) : '' }),
    silhouette,
    edits
  }
  return { prompt: fillRules(template, values), timeoutSeconds }
}

export async function pixelizeStyle(
  ctx: StageContext, candidate: Awaited<ReturnType<typeof candidatePng>>['candidate'], input: PixelizationRequest,
  dir: string, signal: AbortSignal, getOptions: () => Promise<PrepareStageOptions>
): Promise<void> {
  if (input.source !== 'design' && input.source !== 'improved') throw new Error('픽셀화할 시안을 골라 주세요.')
  const options = await getOptions()
  const tool = input.tool ?? DEFAULT_PIXELIZATION_TOOL
  if (!RUN_TOOLS.includes(tool)) throw new Error('픽셀화 AI를 골라 주세요.')
  const configured = options.runDefaults?.[tool]
  const choice: RunChoice = {
    tool, model: configured?.model ?? PIXELIZATION_MODELS[tool],
    account: tool === 'agy' ? null : options.runDefaults?.[tool]?.account ?? null, effort: tool === 'agy' ? null : 'high'
  }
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
  await runDesignPixelization(asset, { ...input, tool }, design, target, signal, async (source, startAi) => {
    const { styleSnapshotId } = await readCandidateDesignStyle(asset, candidate)
    const style = styleSnapshotId ? await readAssetStyleSnapshot(asset, styleSnapshotId) : null
    const resourceRoot = options.resourceRoot ?? process.cwd()
    const cwd = await realpath(dir)
    const sourcePath = join(cwd, 'design.png')
    const sourceBytes = await asset.blobs.get({ hash: source.hash, ext: 'png' })
    await writeFile(sourcePath, sourceBytes)
    const settings = kind ? kindPixelizationSettings(ctx, kind)
      : { ...pixelizationSettings(ctx, defaults, parsePixelizationSize(target)), draftMethod }
    const converted = await convertCharacterDesign(sourceBytes, settings, join(dir, 'fit'),
      resourceRoot, options.pythonPath ?? 'python3', { signal })
    const { image, palette } = converted
    const size = target.kind ? measureKindDraft(image, target, palette) : target
    if (!target.kind) validatePixelization(image, size, palette)
    const { prompt, timeoutSeconds } = await pixelizationPrompt(resourceRoot, size, palette, style?.pixelization, features)
    const draft: StyleImageRef = { ...await asset.blobs.put(converted.bytes, 'png'), ext: 'png', width: image.width, height: image.height, name: '앱 초안' }
    const doc = pixelDocument(image.width, image.height, palette, draft)
    const privateRun = randomUUID()
    const server = await startAiServer()
    signal.throwIfAborted()
    try {
      await createAiDraft(asset, stageId, privateRun, doc)
      const key = issueRunKey({
        runId: privateRun, libraryRoot: asset.lib.root, assets: [asset.meta.assetId], stageId,
        aiDraft: aiDraftStageId(stageId, privateRun), permission: 'edit', cuts: ['f1'], allowedTools: PIXELIZATION_TOOLS, scope: { layerId: 'body', cells: true, finish: null, durations: false }
      })
      const revoke = () => aiKeys().revoke(key.token)
      const onAbort = () => { void revoke() }
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        await startAi(size)
        await runPixelization(choice, cwd, signal,
          { url: server.url, token: key.token, timeoutSeconds })({ prompt, images: [sourcePath] })
      } finally {
        signal.removeEventListener('abort', onAbort)
        await revoke()
      }
      signal.throwIfAborted()
      const changed = (await openAiDraft(asset, stageId, privateRun).readDraft()).document
      const final = await renderFrame(changed, { blobs: asset.blobs }, 'f1', PREVIEW_KINDS)
      const bounds = validatePixelization(final, size, palette)
      const result: StyleImageRef = { ...await asset.blobs.put(encodePng(final), 'png'), ext: 'png', width: final.width, height: final.height, name: '픽셀화 결과' }
      const fit = converted.fit
      const proven = fit && fit.source.width === bounds.width && fit.source.height === bounds.height &&
        fit.result.x === bounds.x && fit.result.y === bounds.y && fit.result.width === bounds.width && fit.result.height === bounds.height &&
        image.data.every((value, index) => index % 4 !== 3 || value === final.data[index])
      return { draft, result, palette, settingsHash: kind?.settingsHash, fit: (kind && !proven ? null : fit) ?? undefined }
    } finally {
      await removeAiDraft(asset, stageId, privateRun)
    }
  })
}
