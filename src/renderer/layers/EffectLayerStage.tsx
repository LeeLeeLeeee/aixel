import { useEffect, useMemo, useState } from 'react'
import { DEFAULT_PREVIEW, type EffectPreview, type StageCompare, type StageEffect } from '../../shared/effectStage'
import { drawEffectLayer, effectLength, type Rgba, type SampleSources } from '../../shared/layered/sample'
import type { EffectLayeredStageView, LayeredDoc, LoopLayer } from '../../shared/layered/types'
import { LAYERED_LIMITS } from '../../shared/layered/validate'
import { EffectStageHost, STAGE_W } from '../effects/EffectStage'
import { seconds, setAnchor } from './effectLayerModel'
import type { Edit } from './layerModel'
import { NumberBox } from './LayerSide'
import { useLayerPictures } from './useLayerPictures'
import type { LayerMove } from './useLayerMove'

/** 시전 길이 without an attacker (결정 4): 1000 ms. */
export const NO_CHARACTER_CAST_MS = 1000

const canvases = new WeakMap<Rgba, HTMLCanvasElement>()
function canvasOf(image: Rgba): HTMLCanvasElement {
  const known = canvases.get(image)
  if (known) return known
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
  canvases.set(image, canvas)
  return canvas
}

/**
 * M38 3-3: the layer document as a `draw` effect on the M33 stage. Each layer is drawn back to front on its own, so a
 * 더하기 layer adds onto the character and floor (`lighter`); `pass` splits the layers behind the character from the rest.
 */
export function stageEffectOf(doc: LayeredDoc, sources: SampleSources, castMs: number, solo: string | null, ghost?: { layer: LoopLayer; sources: SampleSources }): StageEffect {
  return {
    kind: 'draw', width: doc.canvas.width, height: doc.canvas.height, anchor: doc.anchor ?? { x: 0, y: 0 }, loop: false,
    durationMs: Math.max(1, effectLength(doc, castMs)),
    draw: (ctx, tMs, pass) => {
      for (const layer of [...doc.layers].reverse()) {
        if (!layer.play || (solo ? layer.id !== solo : layer.hidden)) continue
        if (pass === 'behind' && !layer.play.behind) continue
        if (pass === 'front' && layer.play.behind) continue
        const elapsed = tMs - layer.play.delayMs
        const placed = drawEffectLayer(layer, elapsed, castMs, sources)
        const overlay = ghost?.layer.id === layer.id ? drawEffectLayer(ghost.layer, elapsed, castMs, ghost.sources) : null
        if (!placed && !overlay) continue
        ctx.save()
        ctx.globalCompositeOperation = layer.blend === 'add' ? 'lighter' : 'source-over'
        if (placed) ctx.drawImage(canvasOf(placed.image), placed.x, placed.y)
        if (overlay) {
          ctx.globalAlpha *= 0.65
          ctx.drawImage(canvasOf(overlay.image), overlay.x, overlay.y)
        }
        ctx.restore()
      }
    }
  }
}

/** Reads the asset's `preview.json` and keeps it here, so the cast length follows the attacker the stage shows. */
export function usePreview(root: string, assetId: string): [EffectPreview | null, (next: EffectPreview) => void, string | null] {
  const [preview, setPreview] = useState<EffectPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void window.aixelEffectStage.readPreview(root, assetId).then((r) => { if (alive) setPreview(r.ok ? r.value : { ...DEFAULT_PREVIEW }) })
    return () => { alive = false }
  }, [root, assetId])
  const save = (next: EffectPreview): void => {
    setPreview(next)
    void window.aixelEffectStage.savePreview(root, assetId, next).then((r) => setProblem(r.ok ? null : r.error))
  }
  return [preview, save, problem]
}

/** 공격자 동작 한 번의 길이(결정 4), or 1000 ms without an attacker or before its motion is read. */
export function useCastMs(root: string, preview: EffectPreview | null): number {
  const [castMs, setCastMs] = useState(NO_CHARACTER_CAST_MS)
  const attacker = preview?.backdrop === 'character' ? preview.attacker : null
  useEffect(() => {
    let alive = true
    if (!attacker) { setCastMs(NO_CHARACTER_CAST_MS); return }
    void window.aixelEffectStage.motion(root, attacker.assetId, attacker.motion).then((r) => {
      if (!alive) return
      const total = r.ok ? r.value.frames.reduce((sum, frame) => sum + frame.durationMs, 0) : 0
      setCastMs(total > 0 ? total : NO_CHARACTER_CAST_MS)
    })
    return () => { alive = false }
  }, [root, attacker?.assetId, attacker?.motion])
  return castMs
}

/**
 * 이펙트 레이어 편집의 가운데: the M33 stage (공격자, 동작, 대상, 붙는 곳, 바닥, 판 비교) with the layer document on it,
 * 기준점(이펙트 전체) x/y under it, and the cast length in words. Reports the cast length so the list and bar agree.
 */
export function EffectLayerStage({ root, assetId, view, sources, solo, busy, onEdit, onCast, move }: {
  root: string
  assetId: string
  view: EffectLayeredStageView
  sources: SampleSources
  solo: string | null
  busy: boolean
  onEdit: (edit: Edit) => void
  onCast: (castMs: number) => void
  /** M49: drag the picked layer on the stage and ←→↑↓ while the stage has focus. */
  move: LayerMove
}): React.JSX.Element {
  const { doc } = view
  const [preview, setPreview, problem] = usePreview(root, assetId)
  const castMs = useCastMs(root, preview)
  useEffect(() => onCast(castMs), [castMs])
  const effect = useMemo(() => stageEffectOf(doc, sources, castMs, solo), [doc, sources, castMs, solo])
  const [picked, setPicked] = useState<string | null>(null)
  const other = view.versions.find((version) => `v${version.version}` === picked) ?? null
  const otherSources = useLayerPictures(other?.images ?? {}, '', view.palette)
  const compare: StageCompare | null = view.versions.length ? {
    choices: view.versions.map((version) => ({ key: `v${version.version}`, label: `${version.version}판` })),
    picked: other ? picked : null, onPick: setPicked,
    effect: other ? stageEffectOf(other.doc, otherSources, castMs, null) : null
  } : null
  const anchor = doc.anchor ?? { x: 0, y: 0 }
  const { min, max } = LAYERED_LIMITS.position
  const hasAttacker = preview?.backdrop === 'character' && !!preview.attacker
  const caption = (_sceneMs: number, effectMs: number | null): string => {
    if (effectMs === null) return '이펙트 전이나 끝난 뒤'
    return effectMs <= castMs ? `전체 ${seconds(effectMs)} · 시전 중` : `전체 ${seconds(effectMs)} · 시전 끝난 뒤 ${seconds(effectMs - castMs)}`
  }
  return (
    <section className="layer-center card effect-layer-stage" aria-label="이펙트 무대">
      <div className="layer-head">
        <h3>캐릭터 위 무대</h3>
        <div className="effect-anchor" role="group" aria-label="기준점(이펙트 전체)">
          <span className="hint">십자 · 이펙트 기준점</span>
          <NumberBox label="기준점 x" value={anchor.x} min={min} max={max} disabled={busy} onValue={(x) => onEdit(setAnchor(doc, { x, y: anchor.y }))} />
          <NumberBox label="기준점 y" value={anchor.y} min={min} max={max} disabled={busy} onValue={(y) => onEdit(setAnchor(doc, { x: anchor.x, y }))} />
        </div>
        <span className="hint" data-testid="layer-solo-state">{solo ? `혼자 보기: ${doc.layers.find((item) => item.id === solo)?.name ?? ''}` : `레이어 ${doc.layers.length}개`}</span>
      </div>
      <p className="hint" data-testid="effect-cast-note">{hasAttacker
        ? `시전 · 공격자 동작 한 번 ${castMs}ms`
        : `시전 ${NO_CHARACTER_CAST_MS}ms · 공격자 없음`} · 이펙트 길이 {effectLength(doc, castMs)}ms</p>
      <p className="hint">{problem ?? ' '}</p>
      <p className="hint layer-move" data-testid="layer-move-state" title="화살표 1픽셀 · Shift와 화살표 8픽셀">{move.state}</p>
      <div className={`effect-layer-scroll${move.movable ? ' layer-movable' : ''}${move.dragging ? ' layer-dragging' : ''}`} tabIndex={0}
        aria-label="끌어서 위치 바꾸기"
        onPointerDown={(event) => {
          const canvas = event.target
          if (!(canvas instanceof HTMLCanvasElement) || canvas.dataset.testid !== 'effect-stage-canvas' || !preview) return
          // 무대 그림 칸(640 × 320) 하나가 화면에서 몇 px인지 × 배율 = 이펙트 칸 하나의 화면 크기. 왼쪽 보기는 좌우가 뒤집힙니다.
          move.pointerDown(event, (canvas.getBoundingClientRect().width / STAGE_W) * preview.scale, preview.facing === 'left')
        }}
        onPointerMove={move.pointerMove} onPointerUp={move.pointerUp} onLostPointerCapture={move.pointerUp}
        onKeyDown={move.keyDown} onKeyUp={move.keyUp} onBlur={move.flush}>
        {preview ? <EffectStageHost root={root} assetId={assetId} effect={effect} compare={compare} caption={caption} preview={preview} onPreview={setPreview} narrow compact />
          : <p className="hint">무대를 준비하는 중</p>}
      </div>
    </section>
  )
}
