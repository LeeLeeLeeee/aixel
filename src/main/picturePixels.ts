import { preserveCharacterComposition, type CharacterComposition } from '../shared/initialPose'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunChoice } from '../shared/runs'
import type { PixelizationTargetSize, StyleFeature, StylePixelization } from '../shared/styles'
import type { PicturePixelsInput, PicturePixelsServices, PictureRegion } from '../shared/picturePixels'
import type { AssetHandle } from '../core/asset'
import { encodePng, type Rgba } from '../core/png'
import { answerJson } from '../core/stages/stylePrompts'
import { parsePictureRegions, processPicture } from '../core/stages/picturePixels'
import { PIXELIZATION_TOOLS } from '../core/ai/keys'
import { aiDraftStageId, createAiDraft, openAiDraft, removeAiDraft } from '../core/aiDraft'
import { PREVIEW_KINDS, renderFrame } from '../core/methods/pixel/render'
import { pixelDocument } from '../core/stages/pictures'
import { aiKeys, issueRunKey, startAiServer } from './aiServer'
import { recordStyleRun } from './styleRunLog'
import { runPictureReview, runPixelization } from './runner/runner'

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

/** The 화풍's own pixel values for a picture painted from nothing; without an outline of its own the size's rule holds. */
export async function drawingStyle(resourceRoot: string, style: StylePixelization | undefined): Promise<string> {
  const { style: rules } = pixelizationRules(await readFile(join(resourceRoot, 'resources/stages/pixelize.json'), 'utf8'))
  return pixelStyleRules(rules, style, !!style && style.outline.mode !== 'keep')
}

function fillRules(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '').replace(/\n{3,}/g, '\n\n').trim()
}

function pixelizationRules(config: string) {
  const rules: { timeoutSeconds: number; characterExtras: boolean; style: PixelizationStyleRules } = JSON.parse(config)
  const { timeoutSeconds } = rules
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 2_147_483) {
    throw new Error('픽셀화 시간 제한을 초 단위로 설정해 주세요.')
  }
  return rules
}

export async function pixelizationPrompt(
  resourceRoot: string, target: PixelizationTargetSize, palette: string[],
  style: StylePixelization | undefined, features: Pick<StyleFeature, 'name' | 'note'>[], motion = false,
  composition?: CharacterComposition
): Promise<{ prompt: string; timeoutSeconds: number }> {
  const read = (name: string) => readFile(join(resourceRoot, 'resources', 'stages', name), 'utf8').then((text) => text.trim())
  const [config, template, edits, featureTemplate] = await Promise.all([
    read('pixelize.json'), read(motion ? 'pixelize-motion.md' : target.kind ? 'pixelize-rules.md' : 'pixelize-character.md'),
    read('pixelize-edits.md'), features.length && !motion ? read('pixelize-features.md') : ''
  ])
  const rules = pixelizationRules(config)
  const { timeoutSeconds } = rules
  const [kindRules, silhouette] = await Promise.all([
    target.kind ? read(target.kind === 'character' ? 'pixelize-portrait.md' : `pixelize-${target.kind}.md`) : '',
    target.kind === 'item' || target.kind === 'prop' ? read('pixelize-silhouette.md') : ''
  ])
  const extras: Record<string, string> = !motion && !target.kind && rules.characterExtras
    ? JSON.parse(await read('pixelize-character-extras.json')) : {}
  const hiddenFace = composition !== undefined && composition.face !== 'visible'
  const values = {
    ...Object.fromEntries(Object.entries(extras).map(([key, value]) => [key, ` ${value}`])),
    canvasWidth: String(target.width),
    canvasHeight: String(target.height),
    characterHeight: String(target.characterHeight),
    faceDetails: hiddenFace ? '세부 표현.' :
      '얼굴. 시안에서 보이는 눈은 1×1이나 세로 1×2칸으로 시험하세요. 머리 그림자와 눈이 붙어 보이면 피부색 한 칸을 남기세요. 시선과 표정이 읽히면 잔선을 더하지 마세요.',
    finalFeatures: hiddenFace ? '원본에 있는 동작과 남길 특징' : '손의 동작, 표정과 남길 특징',
    neighborFeatures: hiddenFace
      ? '이웃에서 실제로 보이는 특징의 크기, 선 굵기, 색을 비교하되 가려진 특징은 드러내지 마세요.'
      : '이웃의 눈 크기, 선 굵기, 색을 비교하되 감은 눈이나 가려진 손을 다시 그리지 마세요.',
    allowedParts: hiddenFace ? '칸' : '얼굴·손',
    palette: palette.join(', '),
    style: pixelStyleRules(rules.style, style, target.kind !== 'effect'),
    features: fillRules(motion ? '{{featureList}}' : featureTemplate, { featureList: features.map(({ name, note }) => `- ${name}${note ? ` — ${note}` : ''}`).join('\n') }),
    kindRules: fillRules(kindRules, { longSide: target.kind === 'item' ? String(target.longSide) : '' }),
    silhouette,
    edits
  }
  return { prompt: [fillRules(template, values), preserveCharacterComposition(composition)].filter(Boolean).join('\n\n'), timeoutSeconds }
}

export async function editPixels(
  asset: AssetHandle, stageId: string, choice: RunChoice, cwd: string, signal: AbortSignal,
  image: Rgba, palette: string[], images: string[], request: { prompt: string; timeoutSeconds: number },
  startAi?: () => Promise<void>, output?: (line: string) => void
): Promise<Rgba> {
  const { prompt, timeoutSeconds } = request
  const draft = await asset.blobs.put(encodePng(image), 'png')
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
      await startAi?.()
      await runPixelization(choice, cwd, signal,
        { url: server.url, token: key.token, timeoutSeconds }, output)({ prompt, images })
    } finally {
      signal.removeEventListener('abort', onAbort)
      await revoke()
    }
    signal.throwIfAborted()
    const changed = (await openAiDraft(asset, stageId, privateRun).readDraft()).document
    return await renderFrame(changed, { blobs: asset.blobs }, 'f1', PREVIEW_KINDS)
  } finally {
    await removeAiDraft(asset, stageId, privateRun)
  }
}

// agy reads local files only and needs a fresh .agents configuration per call.
async function withReferences<T>(folder: string, images: string[], run: (dir: string, copies: string[]) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(folder, 'refs-'))
  try {
    const copies = images.map((_, i) => join(dir, `reference-${i + 1}.png`))
    await Promise.all(images.map((path, i) => copyFile(path, copies[i])))
    return await run(dir, copies)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export function parseRegionAnswer(text: string, cuts: readonly { cutId: string }[]): Map<string, PictureRegion[]> {
  const data = answerJson(text)
  if (!Array.isArray(data)) throw new Error('부위 찾기 응답이 배열이 아닙니다.')
  const regions = new Map<string, PictureRegion[]>()
  for (const entry of data) {
    // Five cuts leave the sixth cell of a 3×2 sheet empty, and an AI may answer that cell too.
    if (entry?.regions?.length === 0 && !cuts.some(({ cutId }) => cutId === entry.cutId)) continue
    if (!cuts.some(({ cutId }) => cutId === entry?.cutId) || regions.has(entry.cutId)) {
      throw new Error('부위 찾기 응답의 컷 ID가 잘못되었습니다.')
    }
    const parsed = parsePictureRegions(entry.regions)
    if (!Array.isArray(entry.regions) || parsed.length !== entry.regions.length) {
      throw new Error('부위 찾기 응답의 영역 형식이 잘못되었습니다.')
    }
    regions.set(entry.cutId, parsed)
  }
  return regions
}

export function runPicturePixels(
  asset: AssetHandle, stageId: string, choice: RunChoice, input: PicturePixelsInput,
  services: PicturePixelsServices, signal: AbortSignal, startAi?: () => Promise<void>
) {
  const { folder, resourceRoot } = services
  const { width, height, characterHeight, features = [], style, kind } = input
  const read = (name: string) => readFile(join(resourceRoot, 'resources/stages', name), 'utf8')
  const { composition } = asset.meta
  const hiddenFace = composition !== undefined && composition.face !== 'visible'
  const reference = kind === 'motion' ? { width, height, scale: input.aiReference?.scale ?? 1 } : undefined
  return processPicture(input, services, signal, {
    async locate(picture, referencePath) {
      const { rows, columns } = input
      const cuts = input.cuts.map(({ cutId, cell, poseText, supportFoot }) => ({ cutId, cell, poseText, supportFoot }))
      const rules = preserveCharacterComposition(composition)
      const guide = (await read('picture-regions.md'))
        .replace('{{faceRegion}}', hiddenFace ? '원본에서 얼굴 특징이 실제 드러난 부분' : '눈과 표정이 드러난 얼굴 안쪽')
        .replace('{{extraRegions}}', hiddenFace ? '원본에 실제로 보이는 얼굴·손·발에 고유 ID를 붙이세요.' : '그 밖의 얼굴·손·발에도 고유 ID를 붙이세요.')
      const prompt = guide + (rules ? '\n' + rules + '\n' : '') + JSON.stringify({ rows, columns, cuts, features, reference })
      const { timeoutSeconds } = pixelizationRules(await read('pixelize.json'))
      const images = [referencePath, picture]
      const review = (dir: string, files: string[]) => {
        const request = (output?: (line: string) => void) =>
          runPictureReview(choice, dir, signal, timeoutSeconds, output)({ prompt, images: files })
        return kind === 'character' ? recordStyleRun(asset.lib.root, '픽셀화 부위 찾기', prompt, signal,
          async (output) => parseRegionAnswer(await request(output), cuts))
          : request().then((text) => parseRegionAnswer(text, cuts))
      }
      return choice.tool === 'agy' ? withReferences(folder, images, review) : review(folder, images)
    },
    async edit(cut, draft, palette, images, allowed, differences) {
      const request = await pixelizationPrompt(resourceRoot, { width, height, characterHeight }, palette, style, features, kind === 'motion', composition)
      const partsGuide = kind === 'character' ? await read('pixelize-character-parts.md')
        : (await read('pixelize-parts.md')).replace('{{scope}}', hiddenFace ? '에서만' : ' 안의 얼굴과 손에만')
      request.prompt += '\n\n' + partsGuide + JSON.stringify({ cell: cut.cell, pose: cut.poseText, allowed, reference, ...(reference && { differences }) })
      const tool = { ...choice, effort: choice.tool === 'agy' ? null : 'high' }
      if (kind === 'character') {
        return recordStyleRun(asset.lib.root, '픽셀화 손질', request.prompt, signal, (output) =>
          editPixels(asset, stageId, tool, folder, signal, draft, palette, images, request, startAi, output))
      }
      if (tool.tool !== 'agy') {
        return editPixels(asset, stageId, tool, folder, signal, draft, palette, images, request, startAi)
      }
      return withReferences(folder, images, (dir, copies) =>
        editPixels(asset, stageId, tool, dir, signal, draft, palette, copies, request, startAi))
    }
  })
}
