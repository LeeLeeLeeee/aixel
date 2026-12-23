import type { KindPixelizationSize } from '../../shared/styles'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import type { DesignCandidate } from '../../shared/stages'
import type { InferredStyleFields, StyleFeature, StyleFields } from '../../shared/styles'
import type { AssetHandle } from '../asset'
import { readJson } from '../fsx'
import { asArray, asInt, asRecord, asString } from '../../shared/json'
import { blankImage, decodePng, encodePng, paste } from '../png'
import { resize } from '../methods/paint/runPixels'
import { parseStyleFields, parseStyleUuid } from '../styleValues'

export interface CandidateDesignStyle {
  mannequinReference: boolean
  styleSnapshotId?: string
}

export async function readCandidateDesignStyle(asset: AssetHandle, candidate: Pick<DesignCandidate, 'runId'> & { styleSnapshotId?: string }): Promise<CandidateDesignStyle> {
  const { runId, styleSnapshotId: pinnedStyle } = candidate
  if (pinnedStyle !== undefined) return { mannequinReference: false, styleSnapshotId: parseStyleUuid(pinnedStyle) }
  if (!runId) return { mannequinReference: false }
  if (!/^[\w-]+$/.test(runId)) throw new Error('시안 실행 기록을 읽을 수 없습니다.')
  const raw = await readJson(join(asset.dir, 'runs', runId, 'prepared.json')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (raw === null) return { mannequinReference: false }
  const design = asRecord(raw, '시안 실행 기록').design
  if (design == null) return { mannequinReference: false }
  const { mannequinReference, styleSnapshotId } = asRecord(design, '시안 요청')
  return {
    mannequinReference: mannequinReference === true,
    ...(styleSnapshotId !== undefined && { styleSnapshotId: parseStyleUuid(styleSnapshotId) })
  }
}

export function styleDescription({ description }: Pick<StyleFields, 'description'>): string {
  const text = description.trim()
  return text ? `화풍 설명 글\n${text}` : ''
}

export const STYLE_REFERENCE_RULE = '화풍 대표 그림은 선, 색면, 빛과 명암의 표현을 보여 줍니다. 각 그림의 대상, 장비, 자세, 구도는 가져오지 않습니다. 큰 시안과 작은 픽셀 그림을 모두 살펴봅니다.'

export const IMAGE_GEN_REFERENCE_LIMIT = 5

export async function styleReferenceSheet(dir: string, pictures: string[], otherCount: number) {
  if (pictures.length < 2 || pictures.length + otherCount <= IMAGE_GEN_REFERENCE_LIMIT) return null
  const columns = Math.min(3, pictures.length)
  const cell = 512
  const sheet = blankImage(columns * cell, Math.ceil(pictures.length / columns) * cell)
  for (const [i, path] of pictures.entries()) {
    const image = decodePng(await readFile(path))
    const scale = (cell - 24) / Math.max(image.width, image.height)
    const factor = scale >= 1 ? Math.floor(scale) : scale
    const width = Math.max(1, Math.round(image.width * factor))
    const height = Math.max(1, Math.round(image.height * factor))
    const x = (i % columns) * cell + Math.floor((cell - width) / 2)
    const y = Math.floor(i / columns) * cell + Math.floor((cell - height) / 2)
    paste(sheet, resize(image, width, height, true), x, y, undefined, true)
  }
  const file = join(dir, 'reference-style-sheet.png')
  await writeFile(file, encodePng(sheet))
  return { file, name: `화풍 대표 그림 ${pictures.length}장을 모은 참고판. 왼쪽 위부터 줄마다 읽습니다. 칸 배치와 그림 사이 여백은 결과에 옮기지 않습니다.` }
}

export function styleInferencePrompt(count: number): string {
  return [
    `대표 그림 ${count}장 전체에서 반복되는 화풍을 살펴봅니다. 대상과 자세가 달라도 공통으로 적용할 값을 고릅니다.`,
    '다음 키를 지닌 JSON 객체 하나를 답합니다. 앞뒤에 설명이나 코드 표시를 붙이지 않습니다.',
    'description: 선, 색면, 명암, 빛, 비율과 묘사 중 새 대상에도 적용할 화풍을 짧은 한국어로 설명합니다.',
    '설명 글에서 대상, 장비, 자세, 방향, 구도와 특정 색 배치는 뺍니다. 외곽선 방식과 색, 디더링, 경계 중간색의 설정값은 pixelization에 답합니다.',
    'pixelization: {outline: {mode: "keep" | "none" | "one-color", color?: "#rrggbb"}, dithering: "off" | "shadow-edge" | "on", edgeMidtones: 불리언}',
    '외곽선은 원본을 유지하면 "keep", 없애면 "none", 한 색으로 맞추면 "one-color"를 씁니다. "one-color"일 때만 color를 넣습니다.'
  ].join('\n')
}

export function answerJson(answer: string): unknown {
  const trimmed = answer.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  try {
    return JSON.parse(fenced?.[1] ?? trimmed)
  } catch {
    throw new Error('AI 응답에서 JSON을 읽을 수 없습니다.')
  }
}

export function parseInferredStyle(answer: string): InferredStyleFields {
  const raw = asRecord(answerJson(answer), '화풍 초안')
  const { description, pixelization } = parseStyleFields({ ...raw, name: '', paletteRef: null }, { allowEmptyName: true })
  return { description, pixelization }
}

export function styleFeaturePrompt({ width, height }: { width: number; height: number }, kind?: Exclude<KindPixelizationSize['kind'], 'character'>, hiddenFace = false): string {
  const focus = kind ? {
    item: '손잡이, 모서리와 재질 표시처럼',
    prop: '실루엣, 바닥 접점과 큰 면 구분처럼',
    effect: '발광 중심, 띠와 의도적으로 떨어진 점처럼'
  }[kind] : hiddenFace ? '옷의 무늬나 장비처럼' : '얼굴의 표시나 장비처럼'
  return [
    `첨부한 ${width}×${height} 시안에서 게임 크기로 다시 그릴 때 남길 특징을 최대 5개 골라 주세요. ${focus} 작아져도 알아볼 수 있어야 하는 모습에 집중합니다.`,
    'JSON 배열만 반환합니다. 각 항목은 { "name": "짧은 이름", "note": "남길 모양과 색", "box": { "x": 0, "y": 0, "width": 1, "height": 1 } }입니다.',
    'box는 첨부한 원본의 왼쪽 위가 0,0인 정수 픽셀 좌표입니다. 범위는 특징을 꼭 둘러싸는 원본 안의 사각형입니다. 고를 특징이 없으면 []를 반환합니다.',
    ...(kind ? [] : ['남기려는 색이 뚜렷하면 같은 좌표 형식으로 sample도 넣어 주세요. 윤곽선과 배경, 이웃 색을 빼고 한 재질 안에서 색을 뽑을 작은 사각형입니다.'])
  ].join('\n')
}

export function parseStyleFeatures(raw: unknown, { width, height }: { width: number; height: number }): StyleFeature[] {
  const ids = new Set<string>()
  const rect = (value: unknown) => {
    const box = asRecord(value, '특징 위치')
    return {
      x: asInt(box.x, '왼쪽 위치', 0), y: asInt(box.y, '위쪽 위치', 0),
      width: asInt(box.width, '특징 너비', 1), height: asInt(box.height, '특징 높이', 1)
    }
  }
  return asArray(raw, '남길 특징').map((value, index) => {
    const row = asRecord(value, '특징')
    const sample = row.sample == null ? null : asRecord(row.sample, '표본')
    const erase = sample?.erase == null ? undefined : asArray(sample.erase, '지운 부분').map(rect)
    const feature = {
      id: asString(row.id ?? `feature-${index + 1}`, '특징 ID').trim(),
      name: asString(row.name, '특징 이름').trim(),
      // 사람이 더한 특징은 설명이 비어 있습니다: 이름과 위치만으로 요청에 들어갑니다.
      note: row.note === '' ? '' : asString(row.note, '특징 설명').trim(),
      box: rect(row.box), ...(sample && { sample: { ...rect(sample), ...(erase && { erase }) } })
    }
    const outside = [feature.box, feature.sample, ...erase ?? []].some((b) => b && (b.x + b.width > width || b.y + b.height > height))
    if (!feature.id || ids.has(feature.id) || !feature.name || outside) {
      throw new Error('시안에서 남길 특징의 이름이나 위치를 확인해 주세요.')
    }
    ids.add(feature.id)
    return feature
  })
}

/** 남길 특징 as request lines: name and box, then the note when there is one. */
export function styleFeatureLines(features: StyleFeature[]): string {
  return features.map(({ name, note, box }) => `- ${name} (${box.x}, ${box.y}, ${box.width}×${box.height})${note ? `: ${note}` : ''}`).join('\n')
}

export function suggestedStyleFeatures(answer: string, size: { width: number; height: number }): { features: StyleFeature[]; warnings: string[] } {
  const rows = asArray(answerJson(answer), '남길 특징')
  const features: StyleFeature[] = []
  const warnings: string[] = []
  for (const [index, value] of rows.entries()) {
    try {
      const row = asRecord(value, '특징')
      const [feature] = parseStyleFeatures([{ ...row, id: row.id ?? `feature-${index + 1}` }], size)
      if (features.some(({ id }) => id === feature.id)) throw new Error('같은 특징 ID가 있습니다.')
      if (features.length === 5) throw new Error('특징은 최대 5개까지 받습니다.')
      features.push(feature)
    } catch (error) {
      warnings.push(`${index + 1}번 특징 제외. ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (rows.length && !features.length) throw new Error(warnings.join(' '))
  return { features, warnings }
}
