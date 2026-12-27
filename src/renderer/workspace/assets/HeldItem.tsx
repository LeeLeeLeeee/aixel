import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import type { GameScene } from '../../../shared/gameScene'
import { loadImage, pixels } from '../../common/images'
import { SceneBackdrop } from '../../library/direct/SceneBackdrop'
import { useItemScene } from '../../stage/tasks/ItemComparison'
import type { HolderPicture, HoldSide, KindPanelView } from '../../../shared/kinds'
import type { CellPoint } from '../../../shared/stages'
import { DragHandle } from '../../scene/DragHandle'
import './finishDirect.css'

const HAND_NAMES = { left: '왼손', right: '오른손' }
const SIDES = ['left', 'right'] as const

export function useHolderView(root: string, holder: KindPanelView['holder'], active: boolean, poses = false) {
  const id = holder?.itemId
  const { picker, scene, why } = useItemScene(root, id ?? '', active && !!id)
  const [motion, setMotion] = useState('')
  const [index, setIndex] = useState(0)
  const [result, setResult] = useState<Awaited<ReturnType<typeof window.aixelStageSetup.holderMotion>>>()
  useEffect(() => {
    if (!active || !id || (!motion && !poses)) return
    setResult(undefined)
    let live = true
    void window.aixelStageSetup.holderMotion(root, id, motion).then(r => { if (live) setResult(r) })
    return () => { live = false }
  }, [root, id, motion, active, poses])
  const cuts = result?.ok ? result.cuts : []
  const reset = (name = '') => { setResult(undefined); setIndex(0); setMotion(name) }
  const loading = !!(motion || poses) && !result
  const note = loading ? '동작을 읽는 중' : result && !result.ok ? result.error : why
  const choices = <>
    {picker}
    {!poses && <select className="ws-btn" aria-label="들 캐릭터 동작" value={motion} onChange={event => reset(event.target.value)}>
      <option value="">기준 그림</option>
      {holder?.motions?.map(name => <option key={name}>{name}</option>)}
    </select>}
    {!poses && !!cuts.length && <select className="ws-btn" aria-label="동작 컷" value={index} onChange={event => setIndex(Number(event.target.value))}>
      {cuts.map((_, i) => <option key={i} value={i}>{i + 1} / {cuts.length}컷</option>)}
    </select>}
    <span>{note || '원래 무기가 함께 보임'}</span>
  </>
  return { choices, scene, cuts, loading, motion, reset, picture: motion ? cuts[index] : holder?.base }
}

export function HolderStage({ picture, scene, name, children }: {
  picture: HolderPicture; scene: GameScene; name?: string; children: ReactNode
}) {
  const { width, height, preview, foot } = picture
  return <div className="f3-picture fd-holder" style={{ '--f3-w': width, '--f3-h': height } as CSSProperties}>
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" height="100%" overflow="visible">
      <SceneBackdrop scene={scene} W={width} foot={foot} px={1} />
    </svg>
    <img src={preview} alt={name} draggable={false} style={{ position: 'relative', zIndex: 1 }} />
    {children}
  </div>
}

/** The item in the holder's hand. Where both hands are known it is dragged to the other one (쥐는 손). */
export function HeldItem({ src, width, height, grip, anchor, hand, side, layer, picture, disabled, onHand }: {
  src: string
  width: number
  height: number
  grip: CellPoint
  anchor?: CellPoint
  hand: CellPoint
  /** The hand it is in now, or null where the picture does not say which one it is. */
  side: HoldSide | null
  layer: 'front' | 'back' | undefined
  picture: HolderPicture
  disabled: boolean
  onHand: (side: HoldSide) => void
}): React.JSX.Element {
  const [drag, setDrag] = useState<{ x: number; y: number; side: HoldSide } | null>(null)
  const [mask, setMask] = useState<{ src: string; image: ImageData }>()
  useEffect(() => {
    if (!picture.head?.length || layer === 'back') return
    let live = true
    void loadImage(src).then(image => { if (live) setMask({ src, image: pixels(image) }) })
    return () => { live = false }
  }, [picture.head, layer, src])
  const left = picture.hands?.left?.at
  const right = picture.hands?.right?.at
  const hands = left && right ? { left, right } : null
  const corner = { x: (drag?.x ?? hand.x) - grip.x, y: (drag?.y ?? hand.y) - grip.y }
  const covered = layer !== 'back' && mask?.src === src && picture.head?.filter(index => {
    const x = index % picture.width - corner.x, y = Math.floor(index / picture.width) - corner.y
    return x >= 0 && x < width && y >= 0 && y < height && mask.image.data[(y * width + x) * 4 + 3]
  }).length
  const place = {
    left: `${corner.x * 100 / picture.width}%`, top: `${corner.y * 100 / picture.height}%`,
    width: `${width * 100 / picture.width}%`, height: `${height * 100 / picture.height}%`
  }
  return <>
    {!!covered && !drag && <span className="fd-head-note">머리 {covered}칸 가림</span>}
    <img className="f3-held-item" src={src} alt="손에 쥔 아이템" draggable={false} style={{ ...place, zIndex: layer === 'back' && !drag ? 0 : 2 }} />
    {anchor && <span className="f3-mark f3-mark-anchor" title="기준점" style={{ zIndex: 3,
      left: `${(corner.x + anchor.x) * 100 / picture.width}%`, top: `${(corner.y + anchor.y) * 100 / picture.height}%` }} />}
    {drag && hands ? SIDES.map((name) => <span key={name} className="fd-drop" data-near={drag.side === name || undefined}
      style={{ left: `${(hands[name].x + 0.5) * 100 / picture.width}%`, top: `${(hands[name].y + 0.5) * 100 / picture.height}%` }}>
      <span className="fd-tag">{HAND_NAMES[name]}</span>
    </span>) : null}
    {hands && side && !disabled ? <DragHandle className="fd-held" aria-label="쥐는 손 끌기" title="다른 손으로 끌기" style={place} aria-disabled={disabled}
      start={(element) => {
        if (disabled) return null
        const bounds = element.parentElement?.getBoundingClientRect()
        if (!bounds?.width) return null
        const scale = picture.width / bounds.width
        return (dx, dy, commit, keyboard) => {
          const at = { x: hand.x + dx * scale, y: hand.y + dy * scale }
          const far = (name: HoldSide): number => Math.hypot(hands[name].x - at.x, hands[name].y - at.y)
          const near = keyboard ? !dx ? side : (hands.left.x < hands.right.x) === (dx < 0) ? 'left' : 'right'
            : far('left') === far('right') ? side : far('left') < far('right') ? 'left' : 'right'
          if (!commit) return setDrag({ ...at, side: near })
          setDrag(null)
          // An arrow key names the hand, even the one shown now: an undo may be about to change it.
          if (keyboard ? dx : near !== side) onHand(near)
        }
      }} cancel={() => setDrag(null)} /> : null}
  </>
}
