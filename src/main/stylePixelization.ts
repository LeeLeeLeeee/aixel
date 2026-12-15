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

function pixelStyleRules(style: StylePixelization | undefined, includeOutline: boolean): string {
  const rules: string[] = []
  if (includeOutline) {
    const outline = style?.outline ?? { mode: 'keep' as const }
    const outlineRule = outline.mode === 'one-color' ? `한 색 (${outline.color}). 팔레트에 없으면 가장 가까운 팔레트 색을 씁니다.`
      : outline.mode === 'none' ? '없음. 외곽선을 새로 두르지 말고 초안에 생긴 테두리 선도 바깥 면의 색으로 바꿉니다.'
        : '그대로. 첨부 시안의 외곽선을 유지합니다.'
    rules.push(`외곽선: ${outlineRule}`)
  }
  if (style) {
    const dither = { off: '안 씁니다.', 'shadow-edge': '그림자 경계에만 씁니다.', on: '씁니다.' }
    rules.push(`디더링은 ${dither[style.dithering]}`, `경계 중간색은 ${style.edgeMidtones ? '씁니다.' : '안 씁니다.'}`)
  }
  return rules.length ? ['화풍 픽셀화 값', ...rules].join('\n') : ''
}

function featureNotes(features: StyleFeature[]): string {
  if (!features.length) return ''
  return '남길 특징 (범위는 개선하기 전 시안의 위치 참고)\n' + features.map(({ name, note, box }) =>
    `- ${name} (${box.x}, ${box.y} / ${box.width}×${box.height}) ${note}`).join('\n')
}

async function pixelizationRules(resourceRoot: string, target: PixelizationTargetSize): Promise<string> {
  const files = ['pixelize-rules.md']
  if (target.kind === 'effect') files.push('pixelize-effect.md')
  else files.push('pixelize-silhouette.md')
  if (!target.kind) files.push('pixelize-character.md')
  const rules = await Promise.all(files.map((name) => readFile(join(resourceRoot, 'resources', 'stages', name), 'utf8')))
  return rules.map((part) => part.trim()).join('\n\n')
    .replaceAll('{{canvasWidth}}', String(target.width))
    .replaceAll('{{canvasHeight}}', String(target.height))
    .replaceAll('{{characterHeight}}', String(target.characterHeight))
}

function layoutRules(target: PixelizationTargetSize): string {
  if (!target.kind) return '본체는 바닥에서 한 칸 위에 놓고 둘레 한 칸은 모두 비웁니다.'
  if (target.kind === 'item') return `아이템 긴 변 ${target.longSide}칸을 유지합니다. 아이템을 가운데에 놓고 둘레 한 칸은 모두 비웁니다.`
  if (target.kind === 'prop') return '소품을 맨 아랫줄에 닿게 놓고 위와 양옆을 한 칸씩 비웁니다.'
  return '그림 이펙트의 첫 컷입니다. 캔버스 테두리를 한 칸씩 비웁니다.'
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
    account: tool === 'agy' ? null : options.runDefaults?.[tool].account ?? null, effort: tool === 'agy' ? null : 'medium'
  }
  const { asset } = ctx
  const kind = await readKindPixelization(asset)
  if (kind && input.targetSize !== undefined) throw new Error('이 종류의 목표 크기는 에셋 설정을 따릅니다.')
  if (!kind && asset.meta.kind !== 'character') throw new Error('이 종류의 디자인은 픽셀화할 수 없습니다.')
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
    const settings = kind ? kindPixelizationSettings(ctx, kind) : pixelizationSettings(ctx, defaults, parsePixelizationSize(target))
    const converted = await convertCharacterDesign(sourceBytes, settings, join(dir, 'fit'),
      resourceRoot, options.pythonPath ?? 'python3', { signal })
    const { image, palette } = converted
    const size = target.kind ? measureKindDraft(image, target, palette) : target
    if (!target.kind) validatePixelization(image, size, palette)
    const rules = await pixelizationRules(resourceRoot, size)
    const targetSummary = `캔버스 ${size.width}×${size.height}칸${size.kind ? '' : `, 키 ${size.characterHeight}칸`}`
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
        const prompt = [
          '픽셀화 초안을 손질합니다. 첨부는 이 작업의 생김새 기준 시안입니다.',
          'pixel_read(layer: body, frame: f1)로 초안 그림, 좌표 격자와 문서 해시를 함께 읽습니다. 시안의 모양과 남길 특징이 작은 크기에서도 보이도록 필요한 곳을 고칩니다.',
          kind && size.width * size.height > 16_384 ? '전체 격자는 region으로 나누어 한 번에 128×128 이하로 읽습니다. 좌표는 캔버스 기준입니다.' : '',
          `${targetSummary}, 팔레트 ${palette.join(', ')}를 지킵니다. ${layoutRules(size)} 모든 칸은 불투명하거나 완전히 투명합니다.`,
          pixelStyleRules(style?.pixelization, size.kind !== 'effect'),
          featureNotes(features),
          `시작 전에 읽고 지킬 규칙\n\n${rules}`,
          '같은 색으로 바꿀 연속 칸은 spans의 {x, y, length, color}로 한 줄씩 묶고 pixel_set_cells로 보냅니다. 한 칸은 length 1, 투명은 color null입니다. 한 번에 최대 4096칸을 보내고 매번 최신 문서 해시를 baseHash로 씁니다. 도구가 돌려준 전후 그림으로 확인하고 짧게 답합니다. 앱이 크기와 팔레트, 투명도와 그림 위치를 검사합니다.'
        ].filter(Boolean).join('\n\n')
        await runPixelization(choice, cwd, signal,
          { url: server.url, token: key.token })({ prompt, images: [sourcePath] })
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
