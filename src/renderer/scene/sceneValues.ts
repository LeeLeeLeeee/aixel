import type { SceneDirectionId, SceneDocument, SceneEditField, SceneMaterial, SceneTake } from '../../shared/scene'

/** Words for direction ids, as the game's direction sets name them. */
export const DIRECTION_WORDS: Record<SceneDirectionId, string> = {
  e: '동', s: '남', n: '북', w: '서', se: '남동', ne: '북동', sw: '남서', nw: '북서', single: '한 방향'
}

export const FIELD_WORDS: Record<SceneEditField, string> = {
  model: '모델', materials: '재질', lighting: '조명', camera: '카메라', renderSettings: '캔버스', takes: '컷 계획'
}

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toSrgb = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)

/** `#rrggbb` (sRGB, as a colour input gives it) to glTF's linear factors. */
export function linearFromHex(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(toLinear(v / 255) * 1e6) / 1e6) as [number, number, number]
}

export function hexFromLinear(rgb: readonly number[]): string {
  return `#${rgb.slice(0, 3).map((v) => Math.round(toSrgb(Math.min(1, Math.max(0, v))) * 255).toString(16).padStart(2, '0')).join('')}`
}

/** The materials list with one material's override replaced (or removed when `next` is null). */
export function withMaterial(doc: SceneDocument, index: number, next: Omit<SceneMaterial, 'modelHash' | 'materialIndex'> | null): SceneMaterial[] {
  const rest = doc.materials.filter((m) => !(m.materialIndex === index && m.modelHash === doc.model.blob.hash))
  if (!next) return rest
  return [...rest, { modelHash: doc.model.blob.hash, materialIndex: index, ...next }].sort((a, b) => a.materialIndex - b.materialIndex)
}

export function materialOf(doc: SceneDocument, index: number): SceneMaterial | null {
  return doc.materials.find((m) => m.materialIndex === index && m.modelHash === doc.model.blob.hash) ?? null
}

/** Clip times spread evenly over a clip, in whole milliseconds, for a new motion plan. */
export function evenTimes(durationMs: number, count: number): number[] {
  const last = Math.max(0, Math.floor(durationMs) - 1)
  return Array.from({ length: count }, (_, i) => Math.round((last * i) / count))
}

export function takeWords(take: SceneTake, clips: readonly { name: string }[]): string {
  const clip = take.clip ? clips[take.clip.clipIndex]?.name ?? `클립 ${take.clip.clipIndex + 1}` : '기본 자세'
  return take.kind === 'still' ? `정지 · ${clip}` : `동작 · ${clip} · ${take.frames.length}컷`
}

/** A new take id not used yet: `motion-1`, `motion-2`, … */
export function newTakeId(takes: readonly SceneTake[]): string {
  for (let n = 1; ; n++) if (!takes.some(({ id }) => id === `motion-${n}`)) return `motion-${n}`
}
