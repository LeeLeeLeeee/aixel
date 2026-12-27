import { useId, useRef, useState } from 'react'
import { sceneGround, type GameScene } from '../../../shared/gameScene'
import { clamp, Tag } from './stage'

/** The screen, hero, tile and new object all use this many display pixels per game pixel. */
export function sceneFrame(scene: GameScene, W: number, H: number, limit: number) {
  const { width, height } = scene.screen
  const px = Math.max(0.1, Math.min((W - 300) / width, (H - 92) / height, limit))
  const foot = Math.round(H - 90 - Math.max(80, (height - sceneGround(height)) * px))
  return { px, foot }
}

export function SceneBackdrop({ scene, W, foot, px }: {
  scene: GameScene; W: number; foot: number; px: number
}) {
  const id = useId()
  const { width, height } = scene.screen
  const { background, floor } = scene.pictures
  const [pan, setPan] = useState(0)
  const drag = useRef({ start: 0, offset: 0, scale: 1 })
  const max = Math.max(0, (background?.width ?? 0) - width)
  const offset = Math.min(pan, max)
  const ground = sceneGround(height)
  const left = Math.round((W - width * px) / 2), top = foot - ground * px
  return <>
    <svg x={left} y={top} width={width * px} height={height * px} viewBox={`0 0 ${width} ${height}`} overflow="hidden" pointerEvents="none">
      <rect width={width} height={height} fill="#1e2124" />
      {background && <image className="new-pixels" href={background.src} x={-offset} width={background.width} height={background.height} />}
      {floor ? <>
        <defs><pattern id={id} patternUnits="userSpaceOnUse" y={ground} width={floor.width} height={floor.height}>
          <image className="new-pixels" href={floor.src} width={floor.width} height={floor.height} />
        </pattern></defs>
        <rect y={ground} width={width} height={height - ground} fill={`url(#${id})`} />
      </> : <path d={`M0 ${ground}h${width}`} stroke="#999" vectorEffect="non-scaling-stroke" />}
    </svg>
    {max > 0 && <>
      <rect className="new-clear" x={left} y={top} width={width * px} height={height * px * 0.48} cursor="grab"
        onPointerDown={(event) => {
          event.stopPropagation()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { start: event.clientX, offset, scale: event.currentTarget.getBoundingClientRect().width / width }
        }}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
          setPan(clamp(drag.current.offset + (drag.current.start - event.clientX) / drag.current.scale, 0, max))
        }} />
      <Tag x={left + 76} y={top + 22} text="↔ 배경 끌기" />
    </>}
  </>
}
