export interface AiRecordGame { id: string; name: string }

export interface AiStageRecord {
  stage: string
  ai?: false
  tool: string | null
  model: string | null
  date: string | null
  humanEdited: boolean | null
}

export interface AiAssetRecord {
  id: string
  name: string
  kind: string
  image: string | null
  stages: AiStageRecord[]
  original: { name: string; stages: AiStageRecord[] } | null
}

export const NO_AI_RECORD = '기록 없음'
export const stageToolText = (row: AiStageRecord) => row.ai === false ? 'AI 안 씀' : row.tool ?? NO_AI_RECORD
export const editRecordText = (value: boolean | null) => value === null ? NO_AI_RECORD : value ? '고침' : '고치지 않음'

export function aiAssetUsage(asset: AiAssetRecord): 'used' | 'unused' | 'unknown' {
  const stages = [...asset.stages, ...asset.original?.stages ?? []]
  if (stages.some(row => row.tool)) return 'used'
  if (stages.length && stages.every(row => row.ai === false) && (!asset.original || asset.original.stages.length)) return 'unused'
  return 'unknown'
}

export function aiAssetCsv(rows: readonly Omit<AiAssetRecord, 'image'>[]): string {
  const header = ['에셋', '종류', '원본', '단계', '도구', '모델', '날짜', '손수정']
  const fields = rows.flatMap(({ name, kind, stages, original }) => {
    const forAsset = (entries: AiStageRecord[], source: string) => entries.length
      ? entries.map(row => [name, kind, source, row.stage, stageToolText(row), row.model ?? (row.ai === false ? '' : NO_AI_RECORD),
          row.date ?? NO_AI_RECORD, editRecordText(row.humanEdited)])
      : [[name, kind, source, ...Array<string>(5).fill(NO_AI_RECORD)]]
    return [...forAsset(stages, ''), ...(original ? forAsset(original.stages, original.name) : [])]
  })
  const cell = (value: string) => {
    const prefix = /^[\s\uFEFF]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value) ? "'" : ''
    return '"' + prefix + value.replaceAll('"', '""') + '"'
  }
  return '\uFEFF' + [header, ...fields].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n'
}
