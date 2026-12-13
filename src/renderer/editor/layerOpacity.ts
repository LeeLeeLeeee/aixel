import { useCallback, useState } from 'react'
import type { EditorLayer, EditorLayerKind } from '../../shared/editor'

/**
 * W70b 레이어 투명도: how strongly each layer is drawn in the editor, 0–100 %. It is a view setting kept per asset in
 * this computer's app storage, never in the document, so a confirmed version, the checks and the game export still
 * see every layer whole (a see-through layer mixed in would make colours outside the palette).
 */

/** A reference (밑바탕) has always been drawn half see-through over the work; the others are drawn whole. */
export function defaultLayerOpacity(kind: EditorLayerKind): number {
  return kind === 'reference' ? 45 : 100
}

export function layerOpacityKey(root: string, assetId: string): string {
  return `aixel.editor.layerOpacity:${root}:${assetId}`
}

/** The stored values by layer id; anything unreadable is dropped, so a bad entry only resets that view. */
export function parseLayerOpacity(raw: string | null): Record<string, number> {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: Record<string, number> = {}
  for (const [id, value] of Object.entries(parsed)) {
    if (typeof value === 'number' && value >= 0 && value <= 100) out[id] = Math.round(value)
  }
  return out
}

/** Only values other than the layer's default are kept, so a layer put back to its default leaves no entry. */
export function withLayerOpacity(values: Record<string, number>, layer: Pick<EditorLayer, 'id' | 'kind'>, value: number): Record<string, number> {
  const next = { ...values }
  const clamped = Math.max(0, Math.min(100, Math.round(value)))
  if (clamped === defaultLayerOpacity(layer.kind)) delete next[layer.id]
  else next[layer.id] = clamped
  return next
}

export interface LayerOpacity {
  /** The layer's view opacity, 0–100. */
  of: (layer: Pick<EditorLayer, 'id' | 'kind'>) => number
  set: (layer: Pick<EditorLayer, 'id' | 'kind'>, value: number) => void
}

export function useLayerOpacity(root: string, assetId: string): LayerOpacity {
  const key = layerOpacityKey(root, assetId)
  const [stored, setStored] = useState<{ key: string; values: Record<string, number> }>(() => ({ key, values: parseLayerOpacity(localStorage.getItem(key)) }))
  // Another asset opened in the same editor reads its own values (React's set-during-render for derived state).
  if (stored.key !== key) setStored({ key, values: parseLayerOpacity(localStorage.getItem(key)) })
  const { values } = stored
  const of = useCallback((layer: Pick<EditorLayer, 'id' | 'kind'>) => values[layer.id] ?? defaultLayerOpacity(layer.kind), [values])
  const set = useCallback((layer: Pick<EditorLayer, 'id' | 'kind'>, value: number) => {
    const next = withLayerOpacity(values, layer, value)
    if (Object.keys(next).length) localStorage.setItem(key, JSON.stringify(next))
    else localStorage.removeItem(key)
    setStored({ key, values: next })
  }, [key, values])
  return { of, set }
}
