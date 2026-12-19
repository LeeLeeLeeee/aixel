import type { ReferenceControl } from '../../common/DesignReference'
import { useEffect, useRef, useState } from 'react'
import type { EditorTarget } from '../../../shared/editor'
import type { ValueTouchAction } from '../../../shared/effects/editor'
import type { ValueTouch, ValueTouchKey, ValueTouchSample } from '../../../shared/effects/touches'
import { EffectPixelCanvas } from './EffectPixelCanvas'

export const sameCut = (a: ValueTouchKey | null, b: ValueTouchKey | null): boolean =>
  !!a && !!b && a.layerId === b.layerId && a.cutId === b.cutId

function TouchReference({ src, touch }: { src: string; touch: ValueTouch }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    let active = true
    const image = new Image()
    image.onload = () => {
      if (!active) return
      ctx.clearRect(0, 0, touch.basis.width, touch.basis.height)
      ctx.drawImage(image, 0, 0)
      for (const { x, y, color } of touch.pixels) {
        ctx.clearRect(x, y, 1, 1)
        if (color) { ctx.fillStyle = color; ctx.fillRect(x, y, 1, 1) }
      }
    }
    image.src = src
    return () => { active = false }
  }, [src, touch])
  return <canvas ref={canvas} width={touch.basis.width} height={touch.basis.height} aria-label="보관한 손질" />
}

export function ValueTouchCanvas({ reference: designReference, target, hash, gameId, profileRevision, cut, attached, detached, occupied, colorCheck, color, busy, act, onCancel }: {
  reference: ReferenceControl; target: EditorTarget; hash: string; gameId: string | null; cut: ValueTouchKey | null; attached?: ValueTouch; detached?: ValueTouch
  profileRevision: number | null
  occupied: boolean; colorCheck: number; color: string | null; busy: boolean; act: (action: ValueTouchAction, hash: string) => Promise<boolean>; onCancel: () => void
}): React.JSX.Element {
  const paintHost = useRef<HTMLDivElement>(null)
  const [failedPaint, setFailedPaint] = useState(0)
  const [sampleRead, setSample] = useState<{ key: string; sample?: ValueTouchSample; error?: string } | null>(null)
  const [referenceRead, setReference] = useState<{ key: string; src?: string; error?: string } | null>(null)
  const [dismissed, setDismissed] = useState<{ key: string; colors: string[] } | null>(null)
  const layerId = cut?.layerId
  const cutId = cut?.cutId
  const sampleKey = JSON.stringify([hash, gameId, profileRevision, layerId, cutId])
  const sample = sampleRead?.key === sampleKey ? sampleRead.sample : undefined
  const detachedLayer = detached?.layerId
  const detachedCut = detached?.cutId
  const referenceKey = JSON.stringify([hash, detachedLayer, detachedCut])
  const reference = referenceRead?.key === referenceKey ? referenceRead : null

  useEffect(() => {
    if (!layerId || !cutId) return
    let active = true
    void window.aixelEffectEditor.sample(target, { layerId, cutId, hash, gameId }).then((result) => {
      if (active) setSample(result.ok ? { key: sampleKey, sample: result.value } : { key: sampleKey, error: result.error })
    })
    return () => { active = false }
  }, [target, layerId, cutId, hash, gameId, sampleKey])
  useEffect(() => {
    if (!detachedLayer || !detachedCut) return
    let active = true
    void window.aixelEffectEditor.touchReference(target, { layerId: detachedLayer, cutId: detachedCut, hash }).then((result) => {
      if (active) setReference(result.ok ? { key: referenceKey, src: result.value } : { key: referenceKey, error: result.error })
    })
    return () => { active = false }
  }, [target, detachedLayer, detachedCut, hash, referenceKey])

  if (detached) {
    const basis = sample?.basis
    const pixels = basis ? detached.pixels.map(({ x, y, color }) => ({
      x: x + detached.basis.origin.x - basis.origin.x, y: y + detached.basis.origin.y - basis.origin.y, color
    })).filter(({ x, y }) => x >= 0 && y >= 0 && x < basis.width && y < basis.height) : []
    return <div className="d4-touch-compare" aria-label="끊긴 손질 비교">
      <div className="d4-touch-pair">
        <figure><figcaption>보관한 손질</figcaption>
          {reference?.src ? <TouchReference src={reference.src} touch={detached} /> : <p>{reference?.error ?? '읽는 중'}</p>}
        </figure>
        <figure><figcaption>고른 컷</figcaption>
          {sample ? <img src={sample.baseline} alt="고른 컷의 값 그림" /> : <p>{sampleRead?.key === sampleKey ? sampleRead.error : '시간표에서 컷을 골라 주세요.'}</p>}
        </figure>
      </div>
      <div className="d4-actions">
        {occupied ? <span>이미 손질이 있는 컷입니다.</span> : sample ? <span>붙일 픽셀 {pixels.length}/{detached.pixels.length}개</span> : null}
        <button type="button" className="ws-btn" disabled={!sample || !cut || occupied || !pixels.length || busy} onClick={async () => {
          if (cut && sample && await act({ type: 'reattach-touch', from: detached, key: cut, fingerprint: sample.basis.fingerprint, pixels }, hash)) onCancel()
        }}>여기에 다시 붙이기</button>
        <button type="button" className="ws-btn" disabled={busy} onClick={async () => {
          if (window.confirm('보관한 손질을 버릴까요?') && await act({ type: 'discard-touch', key: detached }, hash)) onCancel()
        }}>손질 버리기</button>
        <button type="button" className="ws-btn" onClick={onCancel}>닫기</button>
      </div>
    </div>
  }
  if (!sample || !cut) return <div className="d4-center" role="status">
    {sampleRead?.key === sampleKey ? sampleRead.error : cut ? '표본 컷 읽는 중' : '시간표에서 손질할 컷을 골라 주세요.'}
  </div>

  const { basis } = sample
  const colorCheckKey = JSON.stringify([sampleKey, colorCheck])
  const ignored = dismissed?.key === colorCheckKey ? dismissed.colors : []
  const outside = sample.outside.filter((entry) => !ignored.includes(entry.color))
  return <>
    <div className="d4-paint-plane" ref={paintHost}>
      <EffectPixelCanvas reference={designReference} host={paintHost} key={`${sampleKey}/${failedPaint}`} label="값 표본 컷 손질" width={basis.width} height={basis.height}
        picture={sample.composite} color={color} disabled={busy || occupied} onPaint={(stroke) => {
          const pixels = new Map((attached?.pixels ?? []).map((pixel) => [pixel.y * basis.width + pixel.x, pixel]))
          for (const pixel of stroke) pixels.set(pixel.y * basis.width + pixel.x, pixel)
          void act({ type: 'write-touch', key: cut, fingerprint: basis.fingerprint, pixels: [...pixels.values()] }, hash)
            .then((ok) => { if (!ok) setFailedPaint((count) => count + 1) })
        }} />
    </div>
    {outside.length ? <details key={colorCheckKey} className="d4-color-check" open={colorCheck > 0}>
      <summary>팔레트 밖 색 {outside.length}개</summary>
      {outside.map(({ color, count, suggested }) => <div className="d4-actions" key={color}>
        <span className="d4-color-chip" style={{ backgroundColor: color }} title={color} /> <span>{color} · {count}픽셀</span>
        <span className="d4-color-chip" style={{ backgroundColor: suggested }} title={suggested} />
        <button type="button" className="ws-btn" disabled={busy || occupied} onClick={() => void act({
          type: 'map-touch-color', gameId, key: cut, fingerprint: basis.fingerprint, from: color, to: suggested
        }, hash)}>제안 색 받기</button>
        <button type="button" className="ws-btn" onClick={() => setDismissed({ key: colorCheckKey, colors: [...ignored, color] })}>그대로</button>
      </div>)}
    </details> : null}
  </>
}
