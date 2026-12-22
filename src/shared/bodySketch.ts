import type { MannequinFit } from './mannequin'

/** The structure written for one generated body sketch. Coordinates are PNG pixels. */
export interface BodySketchPart {
  id: string
  label: string
  parent: string | null
  color: string
  joint: [number, number]
  tip: [number, number]
  /** 단면 (M31): 둥근, 납작(판), 넓적(옆에서 얇고 위에서 넓음). Left out: as before (round). */
  section?: BodySketchSection
  /** 위에서 본 폭 ÷ 옆모습 굵기, 0.3–3 (M31). */
  depth?: number
}

export const BODY_SKETCH_SECTIONS = ['round', 'flat', 'wide'] as const
export type BodySketchSection = typeof BODY_SKETCH_SECTIONS[number]
export const BODY_SKETCH_DEPTH = { min: 0.3, max: 3 } as const

export type BodySketchViewAngle = 'front' | 'side'

export interface BodySketchStructure {
  view?: BodySketchViewAngle
  label?: string
  width?: number
  height?: number
  parts: BodySketchPart[]
  /** What reading corrected (an odd 단면 or 두께), for the screen; left out when nothing was. */
  notes?: string[]
}

/** The candidate and the original drawing fit needed when reopening a draft. */
export interface BodySketchOrigin {
  sketchId: string
  candidateId: string
  fit: MannequinFit & { width: number; height: number }
  restHeight?: number
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const point = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === 'number' && Number.isFinite(n))

/** Check the JSON shape; tree repairs and image-coordinate scaling happen when reading the sketch. */
export function readBodySketchStructure(value: unknown): BodySketchStructure {
  if (!object(value)) throw new Error('구조 글은 객체여야 합니다')
  if (value.label !== undefined && !nonempty(value.label)) throw new Error('구조 글의 이름이 비었습니다')
  for (const key of ['width', 'height'] as const) {
    const n = value[key]
    if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) || n <= 0)) throw new Error(`구조 글의 ${key}가 올바르지 않습니다`)
  }
  if (!Array.isArray(value.parts) || !value.parts.length) throw new Error('구조 글에 부위가 없습니다')
  const notes: string[] = []
  const parts = value.parts.map((part: unknown, index: number): BodySketchPart => {
    const where = `구조 글의 ${index + 1}번째 부위`
    if (!object(part)) throw new Error(`${where}가 올바르지 않습니다`)
    if (!nonempty(part.id)) throw new Error(`${where}의 id가 없습니다`)
    const label = part.label === undefined ? part.id : part.label
    const parent = part.parent === undefined ? null : part.parent
    if (!nonempty(label)) throw new Error(`${where}의 이름이 없습니다`)
    if (parent !== null && !nonempty(parent)) throw new Error(`${where}의 부모가 올바르지 않습니다`)
    if (typeof part.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(part.color)) throw new Error(`${where}의 색이 올바르지 않습니다`)
    if (!point(part.joint) || !point(part.tip)) throw new Error(`${where}의 관절이나 끝 좌표가 올바르지 않습니다`)
    return { id: part.id, label, parent, color: part.color, joint: part.joint, tip: part.tip, ...volumeOf(part, label, notes) }
  })
  return {
    ...(value.view === 'front' || value.view === 'side' ? { view: value.view } : {}),
    ...(typeof value.label === 'string' ? { label: value.label } : {}),
    ...(typeof value.width === 'number' ? { width: value.width } : {}),
    ...(typeof value.height === 'number' ? { height: value.height } : {}),
    parts,
    ...(notes.length ? { notes } : {})
  }
}

/** 단면과 두께 (M31): both may be missing; an odd value is corrected and noted, never refused. */
function volumeOf(part: Record<string, unknown>, label: string, notes: string[]): Pick<BodySketchPart, 'section' | 'depth'> {
  const out: Pick<BodySketchPart, 'section' | 'depth'> = {}
  const section = typeof part.section === 'string' ? part.section.trim().toLowerCase() : part.section
  if (BODY_SKETCH_SECTIONS.includes(section as BodySketchSection)) out.section = section as BodySketchSection
  else if (section !== undefined && section !== null) notes.push(`${label}: 모르는 단면이어서 둥근 단면으로 봅니다(「${String(part.section)}」)`)
  const depth = typeof part.depth === 'string' && part.depth.trim() ? Number(part.depth) : part.depth
  if (typeof depth === 'number' && Number.isFinite(depth) && depth > 0) {
    const kept = Math.min(BODY_SKETCH_DEPTH.max, Math.max(BODY_SKETCH_DEPTH.min, depth))
    if (kept !== depth) notes.push(`${label}: 두께를 ${depth}에서 ${kept}으로 맞췄습니다`)
    out.depth = kept
  } else if (depth !== undefined && depth !== null) notes.push(`${label}: 두께가 숫자가 아니어서 뺐습니다(「${String(part.depth)}」)`)
  return out
}
