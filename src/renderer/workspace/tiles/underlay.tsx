import { useEffect, useState } from 'react'
import type { StageTarget } from '../../../shared/stages'
import type { EdgePaint } from '../../../shared/tileEdgeShape'
import type { TestMapUnderlayMaterial } from '../../../shared/tileTestMap'

/**
 * W84 빈 곳 바탕: what is shown in the 빈 곳 of a tileset whose lower side is empty. A view setting only: it is kept while
 * the app is open (맵 칠하기 and 경계 모양 share it) and never saved to the tileset or its 시험 맵.
 */
export type Underlay =
  | { kind: 'checker' }
  | { kind: 'color' }
  /** A confirmed material's first tile, repeated (쿼터뷰: spread over each diamond like the material sides). */
  | { kind: 'material'; tile: HTMLCanvasElement; paint: Extract<EdgePaint, { data: unknown }> }

export const CHECKER_UNDERLAY: Underlay = { kind: 'checker' }

const chosen = new Map<string, string>()

function tileOf(url: string): Promise<Extract<Underlay, { kind: 'material' }>> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const tile = document.createElement('canvas')
      tile.width = image.naturalWidth
      tile.height = image.naturalHeight
      const ctx = tile.getContext('2d')!
      ctx.drawImage(image, 0, 0)
      resolve({ kind: 'material', tile, paint: { width: tile.width, height: tile.height, data: ctx.getImageData(0, 0, tile.width, tile.height).data } })
    }
    image.onerror = () => reject(new Error('재질 그림을 열 수 없습니다.'))
    image.src = url
  })
}

/** The 빈 곳 바탕 of one tileset and its picker for the canvas bar; `on` = the tileset's lower side is empty. */
export function useUnderlay(target: StageTarget, tileSize: number, on: boolean): { underlay: Underlay; picker: React.ReactNode } {
  const key = `${target.root}\n${target.assetId}`
  const [choice, setChoice] = useState(chosen.get(key) ?? 'checker')
  const [materials, setMaterials] = useState<TestMapUnderlayMaterial[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [material, setMaterial] = useState<{ id: string; underlay: Underlay } | null>(null)
  useEffect(() => {
    if (!on) return
    let live = true
    void window.aixelStages.listTestMapUnderlays(target).then((rows) => { if (live) setMaterials(rows) }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [target.root, target.assetId, on])
  const picked = choice.startsWith('material:') ? materials?.find(({ assetId }) => `material:${assetId}` === choice) : undefined
  useEffect(() => {
    if (!picked) return
    let live = true
    void tileOf(picked.picture).then((underlay) => { if (live) setMaterial({ id: choice, underlay }) }, () => { if (live) setFailed(true) })
    return () => { live = false }
    // The choice too: two materials may share one picture.
  }, [picked?.picture, choice])
  const pick = (value: string): void => {
    chosen.set(key, value)
    setChoice(value)
  }
  // A material still loading (or gone from the library) is shown as the checker until its tile is read.
  const underlay: Underlay = choice === 'color' ? { kind: 'color' } : material?.id === choice ? material.underlay : CHECKER_UNDERLAY
  const value = choice.startsWith('material:') && materials && !picked ? 'checker' : choice
  const picker = on ? <select className="ws-btn tm-under" aria-label="빈 곳 바탕" value={value} title="빈 곳 자리에 깔아 보기 · 보기만 하고 저장하지 않음"
    onChange={(event) => pick(event.target.value)}>
    <option value="checker">바탕 · 체커</option>
    <option value="color">바탕 · 단색</option>
    {choice.startsWith('material:') && !materials ? <option value={choice}>바탕 · 재질 읽는 중</option> : null}
    {(materials ?? []).map(({ assetId, name, version }) => <option key={assetId} value={`material:${assetId}`}>바탕 · {name} {version}판</option>)}
    {materials && !materials.length ? <option disabled value="none">{`확정 재질 없음 · 한 칸 ${tileSize}px`}</option> : null}
    {failed ? <option disabled value="failed">재질을 읽지 못함</option> : null}
  </select> : null
  return { underlay, picker }
}
