import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import type { DesignCandidate } from '../../shared/stages'
import {
  STYLE_SHADING_STEPS, type StyleDrawing, type StyleFeature, type StyleFields, type StylePixelization
} from '../../shared/styles'
import type { AssetHandle } from '../asset'
import { readJson } from '../fsx'
import { asArray, asInt, asRecord, asString } from '../json'
import { blankImage, decodePng, encodePng, paste } from '../png'
import { resize } from '../methods/paint/runPixels'
import { parseStyleFields, parseStyleUuid } from '../styleValues'

export interface CandidateDesignStyle {
  mannequinReference: boolean
  styleSnapshotId?: string
}

export async function readCandidateDesignStyle(asset: AssetHandle, candidate: Pick<DesignCandidate, 'runId'>): Promise<CandidateDesignStyle> {
  const { runId } = candidate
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

export function styleDrawingRules(style: Pick<StyleFields, 'drawing' | 'description'>): string {
  const { outline, shadingSteps, lightDirection, proportions, detail } = style.drawing
  const outlines: Record<StyleDrawing['outline']['mode'], string> = {
    none: '선 없이 색면으로 경계를 표현합니다.',
    'one-color': '한 가지 색으로 외곽선을 그립니다.',
    'by-part': '부위의 색에 따라 외곽선 색을 달리합니다.'
  }
  const light = { 'upper-left': '왼쪽 위', above: '위', 'upper-right': '오른쪽 위' }[lightDirection]
  return [
    '화풍 그림 규칙',
    `- 외곽선: ${outlines[outline.mode]}${outline.mode === 'one-color' ? ` 선 색 ${outline.color}.` : ''}`,
    `- 명암: ${shadingSteps}단계. 빛은 ${light}에서 옵니다.`,
    `- 비율: ${proportions === 'large-head' ? '큰 머리 비율' : '마네킹 비율'}.`,
    `- 묘사: ${{ simple: '간결하게', normal: '보통', detailed: '세밀하게' }[detail]}.`,
    '화풍의 그림 규칙을 대표 그림 및 덧붙인 설명 글보다 우선합니다.',
    ...(style.description.trim() ? [`그림에 덧붙이는 설명 글\n${style.description}`] : [])
  ].join('\n')
}

export function stylePixelRules({ dithering, edgeMidtones }: StylePixelization): string {
  const dither = { off: '쓰지 않습니다.', 'shadow-edge': '그림자 경계에서만 씁니다.', on: '쓸 수 있습니다.' }[dithering]
  return `화풍 픽셀화 규칙\n- 디더링은 ${dither}\n- 경계 중간색은 ${edgeMidtones ? '쓸 수 있습니다.' : '쓰지 않습니다.'}`
}

export const STYLE_REFERENCE_RULE = '화풍 대표 그림은 선, 색면, 빛과 명암의 표현을 보여 줍니다. 각 그림의 대상, 장비, 자세, 구도는 가져오지 않습니다. 큰 시안과 작은 픽셀 그림을 모두 살펴봅니다.'

// Codex accepts six individual attachments, but image_gen accepts five reference paths.
export async function styleReferenceSheet(dir: string, pictures: string[], otherCount: number) {
  if (pictures.length < 2 || pictures.length + otherCount <= 5) return null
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
    'name: 짧은 한국어 이름. description: 선, 색면, 명암, 빛, 비율과 묘사 중 새 대상에도 적용할 화풍을 짧은 한국어로 설명합니다.',
    '설명 글에서 대상, 장비, 자세, 방향, 구도와 특정 색 배치는 뺍니다. 디더링과 경계 중간색은 pixelization에만 답합니다.',
    `drawing: {outline: {mode: "none" | "one-color" | "by-part", color?: "#rrggbb"}, shadingSteps: 정수 ${STYLE_SHADING_STEPS.min}–${STYLE_SHADING_STEPS.max}, lightDirection: "upper-left" | "above" | "upper-right", proportions: "mannequin" | "large-head", detail: "simple" | "normal" | "detailed"}`,
    '외곽선이 "one-color"일 때 color를 넣습니다.',
    'pixelization: {dithering: "off" | "shadow-edge" | "on", edgeMidtones: 불리언}'
  ].join('\n')
}

function answerJson(answer: string): unknown {
  const trimmed = answer.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  try {
    return JSON.parse(fenced?.[1] ?? trimmed)
  } catch {
    throw new Error('AI 응답에서 JSON을 읽을 수 없습니다.')
  }
}

export function parseInferredStyle(answer: string): Omit<StyleFields, 'paletteRef'> {
  const raw = asRecord(answerJson(answer), '화풍 초안')
  const { paletteRef: _recommendation, ...fields } = parseStyleFields({ ...raw, paletteRef: null })
  return fields
}

export function styleFeaturePrompt({ width, height }: { width: number; height: number }): string {
  return [
    `첨부한 ${width}×${height} 시안에서 게임 크기로 다시 그릴 때 남길 특징을 최대 5개 골라 주세요. 얼굴의 표시나 장비처럼 작아져도 알아볼 수 있어야 하는 모습에 집중합니다.`,
    'JSON 배열만 반환합니다. 각 항목은 { "name": "짧은 이름", "note": "남길 모양과 색", "box": { "x": 0, "y": 0, "width": 1, "height": 1 } }입니다.',
    'box는 첨부한 원본의 왼쪽 위가 0,0인 정수 픽셀 좌표입니다. 범위는 특징을 꼭 둘러싸는 원본 안의 사각형입니다. 고를 특징이 없으면 []를 반환합니다.'
  ].join('\n')
}

export function parseStyleFeatures(raw: unknown, { width, height }: { width: number; height: number }): StyleFeature[] {
  const ids = new Set<string>()
  return asArray(raw, '남길 특징').map((value, index) => {
    const row = asRecord(value, '특징')
    const box = asRecord(row.box, '특징 위치')
    const feature = {
      id: asString(row.id ?? `feature-${index + 1}`, '특징 ID').trim(),
      name: asString(row.name, '특징 이름').trim(),
      note: asString(row.note, '특징 설명').trim(),
      box: {
        x: asInt(box.x, '왼쪽 위치', 0), y: asInt(box.y, '위쪽 위치', 0),
        width: asInt(box.width, '특징 너비', 1), height: asInt(box.height, '특징 높이', 1)
      }
    }
    const b = feature.box
    if (!feature.id || ids.has(feature.id) || !feature.name || b.x + b.width > width || b.y + b.height > height) {
      throw new Error('시안에서 남길 특징의 이름이나 위치를 확인해 주세요.')
    }
    ids.add(feature.id)
    return feature
  })
}

export function suggestedStyleFeatures(answer: string, size: { width: number; height: number }): StyleFeature[] {
  return parseStyleFeatures(answerJson(answer), size).slice(0, 5)
}
