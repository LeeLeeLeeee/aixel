import type { ReactNode } from 'react'
import { latestBodyPlan } from '../../../shared/bodyPlan'
import { initialDrawPose } from '../../../shared/drawPose'
import { ARM_ENDS } from '../../../shared/initialPose'
import { itemMargin, ITEM_SIZES, type ItemSize } from '../../../shared/kinds'
import { assetViewpoint, modelView, resolvePose, type AssetViewpoint } from '../../../shared/mannequin'
import { cameraFor } from '../../../shared/mannequinModel'
import { createMannequinReach } from '../../../shared/mannequinReach'
import { lengthInCells } from '../../../shared/pixelSize'
import type { StageDefaults } from '../../../shared/stages'
import type { GameScene } from '../../../shared/gameScene'
import { heroLabel } from '../GameScene'
import { SceneBackdrop, sceneFrame } from './SceneBackdrop'
import type { KindForm } from '../KindFields'
import { CELLS, drawFigure, handSpot, paintFigure, partBounds, type Bounds } from './figure'
import { clamp, DirectStage, Grip, near, Part, Pills, Tag, type Look, type Scene } from './stage'
import { viewNow, viewpointScene } from './viewpoint'

interface Holder { src: string; all: Bounds; hand: { x: number; y: number } }
const holders = new Map<AssetViewpoint, Holder>()
/** 그 시점으로 선 사람형. 그림 오른쪽에 오는 손을 앞으로 듭니다. */
export function holderAt(camera: AssetViewpoint): Holder {
  const kept = holders.get(camera)
  if (kept) return kept
  const plan = latestBodyPlan('humanoid')!
  const view = modelView(camera, 'biped')
  const standing = drawFigure(plan, view, resolvePose(plan, initialDrawPose(plan, view, false)))
  const spot = (hand: string): { x: number; y: number } => handSpot(standing, standing.pose, hand) ?? { x: 0, y: 0 }
  const hand = spot(ARM_ENDS[0]).x > spot(ARM_ENDS[1]).x ? ARM_ENDS[0] : ARM_ENDS[1]
  const { fit } = standing, { r, u } = cameraFor(view)
  const reach = createMannequinReach(fit, standing.pose, { part: hand, at: 'tip' })
  const raised = reach ? drawFigure(plan, view, reach.aim(reach.origin.clone().addScaledVector(r, 12 / fit.scale).addScaledVector(u, 12 / fit.scale)).pose, fit) : standing
  const holder = { src: paintFigure(raised, 'visible'), all: partBounds(raised, () => true) ?? { left: 26, right: 70, top: 7, bottom: 90 }, hand: handSpot(raised, raised.pose, hand) ?? spot(hand) }
  if (holder.src) holders.set(camera, holder)
  return holder
}

export function sceneHero(scene: GameScene, camera: AssetViewpoint, center: number, foot: number, px: number) {
  const hero = scene.pictures.hero
  const h = scene.snapshot.height * px
  if (hero) {
    const w = hero.width * px
    const body = { x: center - w / 2, y: foot - h, w, h }
    return { body, image: { href: hero.src, x: body.x, y: body.y, width: w, height: h },
      hand: { x: center + w / 2, y: foot - h * 0.55 } }
  }
  const holder = holderAt(camera), { top, bottom, left, right } = holder.all
  const k = h / (bottom - top), x = center - CELLS * k / 2, y = foot - bottom * k
  return { body: { x: x + left * k, y: y + top * k, w: (right - left) * k, h },
    image: { href: holder.src, x, y, width: CELLS * k, height: CELLS * k },
    hand: { x: x + holder.hand.x * k, y: y + holder.hand.y * k } }
}

const SWORD = ['.........##', '........###', '.......###.', '......###..', '.....###...', '.#..###....', '.##.##.....', '..###......', '..###......', '.##.##.....', '##.........']
const POTION = ['...###...', '....#....', '...###...', '..#...#..', '.#.....#.', '.#######.', '.#######.', '.#######.', '..#####..']
function Ghost({ rows, x, y, size }: { rows: readonly string[]; x: number; y: number; size: number }): React.JSX.Element {
  const unit = size / rows.length
  return <path className="new-ghost" d={rows.map((row, j) => [...row].map((cell, i) => (cell === '#' ? `M${x + i * unit} ${y + j * unit}h${unit + 0.3}v${unit + 0.3}h${-unit - 0.3}z` : '')).join('')).join('')} />
}

/** 캔버스 네모와 픽셀 격자. */
export function PixelGrid({ x, y, w, h, cols, rows }: { x: number; y: number; w: number; h: number; cols: number; rows: number }): React.JSX.Element {
  const lines = [
    ...Array.from({ length: Math.max(0, cols - 1) }, (_, i) => `M${x + (w * (i + 1)) / cols} ${y}v${h}`),
    ...Array.from({ length: Math.max(0, rows - 1) }, (_, i) => `M${x} ${y + (h * (i + 1)) / rows}h${w}`)
  ]
  return <><rect className="new-canvas" x={x} y={y} width={w} height={h} /><path className="new-grid" d={lines.join('')} /></>
}

const CORNERS = [['nw', -1, -1, '왼쪽 위', 'nwse'], ['ne', 1, -1, '오른쪽 위', 'nesw'], ['sw', -1, 1, '왼쪽 아래', 'nesw'], ['se', 1, 1, '오른쪽 아래', 'nwse']] as const

/** 새 아이템: 네모의 모서리로 캔버스 크기, 손이나 바닥에 놓아 손에 들기, 캐릭터를 눌러 들 캐릭터를 정합니다. */
export function ItemStage({ value, onChange, sel, onSel, busy, game, gameScene, characters, startPicture, children }: {
  value: KindForm
  onChange: (value: KindForm) => void
  sel: string | null
  onSel: (sel: string | null) => void
  busy: boolean
  game: StageDefaults | null
  gameScene: GameScene
  characters: readonly { assetId: string; name: string }[]
  startPicture: string | null
  children?: ReactNode
}): React.JSX.Element {
  const pickOf = (form: KindForm) => ({ picked: form.itemView, game: assetViewpoint(game), hasGame: game !== null })
  const viewpoint = viewpointScene<KindForm>({ pickOf, put: (form, itemView) => ({ ...form, itemView }) })
  /** 긴 변이 가장 길 때의 px. 들 캐릭터를 정하면 네 자세로 돌려도 들어가게 작아집니다. */
  const longest = (form: KindForm) => form.itemSize - 2 * itemMargin(form.itemSize, !!form.madeFor)
  const longestWords = (form: KindForm) => `긴 변 최대 ${longest(form)}px`
  const setHeld = (form: KindForm, held: boolean): KindForm => ({ ...form, held, ...(!held && { madeFor: '' }) })
  /** 아이템과 캐릭터를 같은 비율로 놓습니다. `px`는 게임 1px의 화면 크기입니다. */
  const place = ({ value: form, free, W, H }: Look<KindForm>) => {
    const tall = Math.max(gameScene.snapshot.height, form.itemSize + (form.held ? gameScene.snapshot.height * 0.55 : 0))
    const frame = sceneFrame(gameScene, W, H, (H - 230) / tall)
    const foot = free?.foot ?? frame.foot, px = free?.px ?? frame.px
    const { image, body, hand } = sceneHero(gameScene, viewNow(pickOf(form)), W / 2 - 120, foot, px)
    const floor = { x: W / 2 + 120, y: foot }
    const at = (held: boolean, size: number) => (held ? { x: hand.x + size * px * 0.38, y: hand.y - size * px * 0.3 } : { x: floor.x, y: foot - (size * px) / 2 })
    return { image, body, px, foot, hand, floor, at }
  }
  const scene: Scene<KindForm> = {
    draw(look) {
      const { value: form, free, drag, W, H } = look, { itemSize: size, held } = form
      const { image, body, px, foot, hand, floor, at } = place(look)
      const spot = free?.x === undefined ? at(held, size) : { x: free.x, y: free.y }
      const side = (free?.size ?? size) * px, gap = itemMargin(size, !!form.madeFor) * px, left = spot.x - side / 2, top = spot.y - side / 2
      const who = characters.find(({ assetId }) => assetId === form.madeFor), moving = drag === 'carry'
      return {
        hots: [['빈 곳을 끌면 시점', W / 2 + 20, foot + 36], ['모서리를 끌면 크기', left + side - 10, top + side + 16],
          [held ? '바닥에 내려놓으면 들지 않음' : '손에 쥐여 주면 손에 듦', spot.x, spot.y], ['누르면 들 캐릭터', body.x + body.w / 2, body.y - 18]],
        svg: <>
          <rect className="new-clear" data-d="turn" x={0} y={0} width={W} height={H} />
          <SceneBackdrop key={gameScene.snapshot.background} scene={gameScene} W={W} foot={foot} px={px} />
          <Part id="holder" label={`들 캐릭터 ${who?.name ?? '고르지 않음'}`} on={sel === 'holder'} outline={<rect x={body.x - 6} y={body.y - 6} width={body.w + 12} height={body.h + 12} rx={6} />}>
            <rect className="new-clear" {...{ x: body.x, y: body.y, width: body.w, height: body.h }} />
            <image className="new-pixels" {...image} />
          </Part>
          <Tag x={body.x + body.w / 2} y={foot + 18} text={heroLabel(gameScene)} tone={sel === 'holder' ? 'hot' : ''} />
          {who && <Tag x={body.x + body.w / 2} y={foot + 44} text={`들 캐릭터 ${who.name} · 자세 4개`} />}
          {moving ? <>
            <circle className="new-drop" data-on={held} cx={hand.x} cy={hand.y} r={26} /><Tag x={hand.x} y={hand.y - 42} text="손에 듦" tone={held ? 'hot' : 'dim'} />
            <path className="new-snap" data-on={!held} d={`M${floor.x - 110} ${foot}h220`} /><Tag x={floor.x} y={foot + 18} text="들지 않음" tone={held ? 'dim' : 'hot'} />
          </> : null}
          <Part id="item" drag="carry" label={`아이템 ${size}×${size}px, ${held ? '손에 듦' : '들지 않음'}`} on={sel === 'item'} cursor="grab" outline={<rect x={left} y={top} width={side} height={side} />}>
            <PixelGrid x={left} y={top} w={side} h={side} cols={size} rows={size} />
            {startPicture ? <image className="new-pixels" href={startPicture} x={left + gap} y={top + gap} width={side - 2 * gap} height={side - 2 * gap} />
              : <Ghost rows={held ? SWORD : POTION} x={left + gap} y={top + gap} size={side - 2 * gap} />}
          </Part>
          {drag?.startsWith('size') ? ITEM_SIZES.map((n) => <rect key={n} className="new-snap" data-on={n === size} x={spot.x - (n * px) / 2} y={spot.y - (n * px) / 2} width={n * px} height={n * px} />) : null}
          <Tag x={spot.x} y={top - 18} text={`${size}×${size}px`} tone={sel === 'item' ? 'hot' : ''} />
          {sel === 'item' && !moving ? CORNERS.map(([id, sx, sy, word, cursor]) => <Grip key={id} drag={`size:${id}`} x={spot.x + (sx * side) / 2} y={spot.y + (sy * side) / 2}
            label={`크기 ${word} 모서리`} text={`${size}px`} cursor={`${cursor}-resize`} />) : null}
          {moving ? null : viewpoint.tag(look, W / 2, Math.min(H - 24, foot + 56), onChange)}
        </>
      }
    },
    drags: {
      ...viewpoint.drags,
      carry: (_arg, look) => {
        const { value: form } = look, { at } = place(look), size = form.itemSize, from = at(form.held, size), hand = at(true, size), floor = at(false, size)
        return {
          move(dx, dy) {
            const free = { x: from.x + dx, y: from.y + dy }
            return { free, value: setHeld(form, Math.hypot(hand.x - free.x, hand.y - free.y) <= Math.hypot(floor.x - free.x, floor.y - free.y)) }
          },
          rest: (next) => at(next.held, size)
        }
      },
      size: (corner, look) => {
        const { value: form } = look, { at, px, foot } = place(look), from = at(form.held, form.itemSize)
        const [, sx, sy] = CORNERS.find(([id]) => id === corner)!
        return {
          move(dx, dy) {
            const size = clamp(form.itemSize + (dx * sx + dy * sy) / px, 8, 68)
            return { free: { ...from, size, px, foot }, value: { ...form, itemSize: near(size, ITEM_SIZES) as ItemSize } }
          },
          rest: (next) => {
            const to = place({ ...look, value: next, free: null })
            return { ...to.at(next.held, next.itemSize), size: next.itemSize, px: to.px, foot: to.foot }
          }
        }
      }
    },
    keys: {
      ...viewpoint.keys,
      size: (_corner, dx, dy, _big, { value: form }) => {
        const itemSize = ITEM_SIZES[ITEM_SIZES.indexOf(form.itemSize) + (dx || -dy)]
        return itemSize ? { ...form, itemSize } : null
      },
      carry: (_arg, dx, dy, _big, { value: form }) => setHeld(form, dx < 0 || dy < 0)
    },
    panel({ value: form }) {
      if (sel === 'view') return viewpoint.panel(form, onChange)
      if (sel === 'item') {
        return {
          title: '아이템', body: <>
            <Pills label="캔버스 크기" options={ITEM_SIZES.map((n) => [n, `${n}×${n}px`] as const)} now={form.itemSize} disabled={busy} onPick={(itemSize) => onChange({ ...form, itemSize })}
              hint={`${longestWords(form)}${game?.tileSize ? ` · ${lengthInCells(longest(form), game.tileSize, true)}` : ''}${form.madeFor ? ' · 네 자세로 돌릴 자리를 남깁니다' : ''}`} />
            <Pills label="손에 들기" options={[[true, '손에 듦 (칼, 횃불)'], [false, '들지 않음 (물약, 열쇠)']]} now={form.held} disabled={busy} onPick={(held) => onChange(setHeld(form, held))} />
          </>
        }
      }
      if (sel !== 'holder') return null
      return {
        title: '들 캐릭터', body: form.held ? <>
          <select id="new-made-for" className="input" aria-label="들 캐릭터" value={form.madeFor} disabled={busy} onChange={(event) => onChange({ ...form, madeFor: event.target.value })}>
            <option value="">고르지 않음</option>
            {characters.map(({ assetId, name }) => <option key={assetId} value={assetId}>{name}</option>)}
          </select>
          <p className="hint">{form.madeFor ? `자세 4개 · ${form.itemSize}×${form.itemSize}px에서 ${longestWords(form)}` : characters.length ? '' : '캐릭터 없음'}</p>
        </> : <p className="hint">손에 드는 아이템만 고를 수 있습니다.</p>
      }
    }
  }
  return <DirectStage name="item" label="아이템 미리 보기" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>{children}</DirectStage>
}
