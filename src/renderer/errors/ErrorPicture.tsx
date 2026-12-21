import { useContext, useLayoutEffect, useRef } from 'react'
import type { ErrorCrop } from '../../shared/errors'
import { ErrorNavigationContext } from './errorNavigation'

export function ErrorPicture({ crop, enlarged = false }: { crop: ErrorCrop; enlarged?: boolean }): React.JSX.Element {
  const pixels = useRef<HTMLCanvasElement>(null)
  const { w, h } = crop.bounds
  useLayoutEffect(() => {
    const context = pixels.current?.getContext('2d')
    if (!context) return
    context.clearRect(0, 0, w, h)
    context.fillStyle = '#ff5148'
    for (const { x, y } of crop.cells) context.fillRect(x, y, 1, 1)
  }, [crop, w, h])
  const scale = enlarged ? 4 : Math.min(208 / w, 153 / h)
  return <div className="err-picture" style={{ width: w * scale, height: h * scale }}>
    <img src={crop.png} alt="문제 자리 입력 그림" />
    <canvas ref={pixels} className="err-pixels" width={w} height={h} aria-label="문제 픽셀 표시" />
  </div>
}

export function ErrorCanvasArrival({ root, assetId, stageId }: {
  root: string; assetId: string; stageId: string
}): React.JSX.Element | null {
  const navigation = useContext(ErrorNavigationContext)
  const arrival = navigation?.arrival
  const place = arrival?.occurrence.location?.place
  if (!arrival || arrival.root !== root || place?.assetId !== assetId || place.stageId !== stageId) return null
  const { recheckedLabel } = arrival.crop
  const title = recheckedLabel ? '다시 검사한 자리' : '실행 입력의 문제 자리'
  return <section className="err-work-picture" aria-label={title}>
    <div><strong>{title} · 4배</strong><button type="button" className="ws-btn"
      onClick={navigation.clearArrival}>작업 그림으로 돌아가기</button></div>
    {recheckedLabel && <span>현재 검사 결과 · {recheckedLabel}</span>}
    <div className="err-picture-scroll"><ErrorPicture crop={arrival.crop} enlarged /></div>
  </section>
}
