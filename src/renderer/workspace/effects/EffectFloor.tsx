import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { StageFloor, StageTileset } from '../../../shared/effectStage'
import { sceneGround, type GameScene } from '../../../shared/gameScene'
import { SceneBackdrop } from '../../library/direct/SceneBackdrop'
import { sceneHero } from '../../library/direct/ItemStage'
import { FLOOR_COLORS } from '../../effects/EffectStage'

const FLOORS = [['light', '밝게'], ['dark', '어둡게'], ['tileset', '타일셋']] as const

/** 시간표 「바닥」 줄의 이름 칸: 바닥 셋 중 하나. 「타일셋」이면 이름 자리에서 어느 타일셋인지 고른다. */
export function FloorPicker({ floor, tilesets, disabled, onFloor }: {
  floor: StageFloor; tilesets: StageTileset[]; disabled: boolean; onFloor(floor: StageFloor): void
}): React.JSX.Element {
  const tileset = floor.kind === 'tileset' ? tilesets.find(({ assetId }) => assetId === floor.assetId) : undefined
  return <div className="fx-floor-row">
    {floor.kind === 'tileset' ? <select className="fx-floor-name" aria-label="바닥 타일셋" title={tileset?.name} disabled={disabled}
      value={tileset?.assetId ?? ''} onChange={(event) => onFloor({ kind: 'tileset', assetId: event.currentTarget.value })}>
      {tileset ? null : <option value="">바닥 · 타일셋 없음</option>}
      {tilesets.map(({ assetId, name }) => <option key={assetId} value={assetId}>바닥 · {name}</option>)}
    </select> : <span className="fx-floor-name">바닥</span>}
    <div className="fx-choice" role="group" aria-label="바닥">
      {FLOORS.map(([kind, label]) => <button key={kind} type="button" aria-pressed={floor.kind === kind}
        disabled={disabled || (kind === 'tileset' && !tilesets.length)} title={kind === 'tileset' && !tilesets.length ? '타일셋 에셋 없음' : undefined}
        onClick={() => {
          if (kind === floor.kind) return
          onFloor(kind === 'tileset' ? { kind, assetId: tilesets[0].assetId } : { kind })
        }}>{label}</button>)}
    </div>
  </div>
}

/**
 * The floor behind the picture, over the whole canvas. The ground starts at the effect's anchor, where the character's
 * feet are, so it follows the picture when the canvas is scrolled, zoomed or resized.
 */
export function EffectFloor({ onArea, floor, tileset, zoom, groundY, scene, hero, heroX, children }: {
  scene?: GameScene; hero?: boolean; heroX?: number
  onArea?: (node: HTMLDivElement | null) => void
  floor: StageFloor; tileset?: StageTileset; zoom: number; groundY: number; children: React.ReactNode
}): React.JSX.Element {
  const area = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState({ left: 0, top: 0 })
  const [tile, setTile] = useState<{ src: string; width: number; height: number } | null>(null)
  const src = scene ? undefined : tileset?.tile
  useEffect(() => {
    if (!src) return
    let live = true
    const image = new Image()
    image.onload = () => { if (live) setTile({ src, width: image.naturalWidth, height: image.naturalHeight }) }
    image.src = src
    return () => { live = false }
  }, [src])

  // After every render: choosing a cut, playing or comparing swaps the picture's element.
  useLayoutEffect(() => {
    const box = area.current
    const art = box?.querySelector('.ed-art, .fx-preview-art')
    if (!box || !art) return
    const measure = (): void => {
      const from = box.getBoundingClientRect()
      const { left, top } = art.getBoundingClientRect()
      setAt((old) => old.left === left - from.left && old.top === top - from.top ? old : { left: left - from.left, top: top - from.top })
    }
    measure()
    const sizes = new ResizeObserver(measure)
    sizes.observe(box)
    sizes.observe(art)
    box.addEventListener('scroll', measure, true)
    return () => { sizes.disconnect(); box.removeEventListener('scroll', measure, true) }
  })

  const [back, ground] = FLOOR_COLORS[floor.kind]
  const shown = tile?.src === src ? tile : null
  const width = (shown?.width ?? 0) * zoom
  const height = (shown?.height ?? 0) * zoom
  // 쿼터뷰 마름모는 반 칸 아래, 반 칸 옆으로 엇갈려 맞물린다(옛 무대와 같음).
  const starts = tileset?.quarter ? [[0, -height / 2], [width / 2, 0]] : [[0, 0]]
  const foot = at.top + groundY * zoom
  const w = scene ? scene.screen.width * zoom : 0
  const h = scene ? scene.screen.height * zoom : 0
  const center = heroX === undefined ? -54 * zoom : at.left + heroX * zoom - (area.current?.clientWidth ?? 0) / 2
  const line = scene ? sceneGround(scene.screen.height) * zoom : 0
  const setArea = useCallback((node: HTMLDivElement | null) => {
    area.current = node
    onArea?.(node)
  }, [onArea])
  return <div data-scene={!!scene || undefined} className="fx-stage" ref={setArea} data-floor={floor.kind} style={{ background: `var(--ws-canvas-background, ${back})` }}>
    {scene ? <svg width={w} height={h} style={{ position: 'absolute', left: '50%', marginLeft: -w / 2, top: foot - line }}>
      <SceneBackdrop scene={scene} W={w} foot={line} px={zoom} />
      {hero && <image className="new-pixels" {...sceneHero(scene, 'side', w / 2 + center, line, zoom).image} />}
    </svg> : <div className="fx-ground" aria-hidden="true" style={{ top: foot, background: shown ? back : ground,
      ...(shown && { backgroundImage: starts.map(() => `url(${shown.src})`).join(), backgroundSize: `${width}px ${height}px`,
        backgroundPosition: starts.map(([x, y]) => `${at.left + x}px ${y}px`).join() }) }} />}
    {children}
  </div>
}
