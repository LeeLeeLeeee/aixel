import { useEffect, useState, type ReactNode } from 'react'
import { SET_PHASE_LABELS, SET_PHASES, SET_TEMPLATE_LABELS, SET_TEMPLATES, type SetTemplateId } from '../../../shared/effectSets'
import { templateSummary } from '../../../shared/effectTemplates'
import { hitOffset } from '../../../shared/effectStage'
import { effectAnchor, type EffectPlacement } from '../../../shared/kinds'
import { assetViewpoint } from '../../../shared/mannequin'
import { PAINT_EFFECT_EDGE, paintCutLimit } from '../../../shared/paint'
import type { StageDefaults } from '../../../shared/stages'
import { NumberField, type KindForm } from '../KindFields'
import type { GameScene } from '../../../shared/gameScene'
import { heroLabel } from '../GameScene'
import { PixelGrid, sceneHero } from './ItemStage'
import { SceneBackdrop, sceneFrame } from './SceneBackdrop'
import { Beside, Choices, clamp, DirectStage, Grip, near, Part, Tag, type Look, type Scene } from './stage'
import { VIEW_LABELS, viewpointScene } from './viewpoint'

/** 끌면 가까이에서 붙는 캔버스 크기. */
const SNAPS = [16, 24, 32, 48, 64, 96, 128, 256, 384, 512]
const FILM = 640
const PLACES = [['ground', '바닥에 깔림'], ['rise', '바닥에서 솟음'], ['hit', '맞은 자리']] as const
const LOOPS = [['loop', '반복'], ['once', '한 번']] as const
const drawn = (text: string, min: number, max: number): number => clamp(Math.round(Number(text)) || min, min, max)
const numbers = (form: KindForm, edge: number) => ({ w: drawn(form.frameWidth, 8, edge), h: drawn(form.frameHeight, 8, edge), n: drawn(form.frameCount, 1, 64), ms: drawn(form.durationMs, 20, 60000) })
/** 한 컷 시간 자의 길이. 20ms와 60000ms를 함께 담으려고 로그로 늘립니다. */
const rulerOf = (ms: number): number => Math.log(ms / 20) * 34 + 20
const msOf = (width: number): number => {
  const ms = 20 * Math.exp((width - 20) / 34), step = ms < 500 ? 10 : 50
  return clamp(Math.round(ms / step) * step, 20, 60000)
}
const cutOf = (n: number): number => clamp(FILM / n, 9, 60)

/** 정한 시간대로 흐르는 컷 번호. 이것을 쓰는 조각만 다시 그립니다. */
export function useCut(n: number, ms: number, loop: boolean): number {
  const [cut, setCut] = useState(0)
  useEffect(() => {
    if (n === 1) return
    const start = performance.now(), total = n * ms
    let frame = requestAnimationFrame(function tick(now) {
      const at = Math.max(0, now - start), t = loop ? at % total : Math.min(total - 1, at % (total + 900))
      setCut(Math.floor(t / ms))
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [n, ms, loop])
  return Math.min(cut, n - 1)
}
interface RingProps { x: number; y: number; r: number; turn: number; placement?: EffectPlacement; bottom: number }
function Ring({ x, y, r, turn, placement, bottom }: RingProps): React.JSX.Element {
  if (placement === 'rise') return <path className="new-fx" d={`M${x-r} ${bottom}v${-r}a${r} ${r} 0 0 1 ${2*r} 0v${r}`} />
  const ry = r * (placement === 'ground' ? [0.12, 0.5, 1][turn] : placement === 'hit' ? 1 : 0.15 + turn * 0.42)
  return <ellipse className="new-fx" cx={x} cy={placement === 'ground' && turn === 0 ? bottom - ry : y} rx={r} ry={ry} />
}
function Playing({ n, ms, loop, ring, cells }: { n: number; ms: number; loop: boolean; ring: RingProps | null; cells: { x: number; y: number; w: number } }): React.JSX.Element {
  const now = useCut(n, ms, loop), { x, y, w } = cells
  return <>
    {ring ? <Ring {...ring} r={ring.r * (0.3 + (0.7 * (now + 1)) / n)} /> : null}
    {Array.from({ length: n }, (_, i) => <g key={i}>
      <rect className="new-cut" data-on={i === now} x={x + i * w + 1} y={y} width={w - 2} height={46} rx={3} />
      {w > 18 ? <text x={x + (i + 0.5) * w} y={y + 28} textAnchor="middle">{i + 1}</text> : null}
    </g>)}
  </>
}

const CORNERS = [['nw', -1, -1, '왼쪽 위', 'nwse'], ['ne', 1, -1, '오른쪽 위', 'nesw'], ['sw', -1, 1, '왼쪽 아래', 'nesw'], ['se', 1, 1, '오른쪽 아래', 'nwse'], ['e', 1, 0, '오른쪽', 'ew'], ['s', 0, 1, '아래쪽', 'ns']] as const

interface Shared {
  value: KindForm
  onChange: (value: KindForm) => void
  sel: string | null
  onSel: (sel: string | null) => void
  busy: boolean
  children?: ReactNode
}
const effectView = (game: StageDefaults | null) => viewpointScene<KindForm>({
  pickOf: (form) => ({ picked: form.effectView, game: assetViewpoint(game), hasGame: game !== null }),
  put: (form, view) => ({ ...form, effectView: view })
})

/** 새 이펙트의 그림과 레이어: 변과 모서리로 캔버스, 컷 띠의 끝으로 컷 수, 띠 위의 자로 한 컷 시간을 정합니다. */
export function EffectStage({ value, onChange, sel, onSel, busy, game, gameScene, layers, painting, picture, templatePanel, sizeNote, children }: Shared & {
  game: StageDefaults | null
  gameScene?: GameScene
  /** 레이어로 만들 때는 컷이 없습니다. */
  layers: boolean
  /** 2D 그림은 한 변 512까지이고, 게임이 읽는 시트 너비만큼만 컷을 늘립니다. */
  painting: boolean
  picture: string | null
  templatePanel?: ReactNode
  sizeNote?: string | null
}): React.JSX.Element {
  const viewpoint = effectView(game), low = layers ? 260 : 330, edge = painting ? PAINT_EFFECT_EDGE : 256
  const most = (w: number): number => (painting ? paintCutLimit(w) : 64)
  const place = ({ value: form, free, W, H }: Look<KindForm>) => {
    const { w, h, n, ms } = numbers(form, edge), cut = free?.cut ?? cutOf(n)
    const strip = H - 130, foot = strip - 115
    const placement = gameScene ? form.effectPlacement : undefined
    const camera = placement === 'ground' ? assetViewpoint(game) : form.effectView || assetViewpoint(game)
    const anchor = placement ? effectAnchor(w, h, placement, camera) : { x: w / 2, y: h }
    const frame = gameScene && sceneFrame(gameScene, W, strip, 1.5)
    const u = free?.u ?? (gameScene && frame
      ? Math.min(frame.px * 2, 420 / w, (foot - 66) / Math.max(h, gameScene.snapshot.height), anchor.y < h ? 94 / h : Infinity)
      : Math.min(9, 560 / w, (H - low) / h))
    const target = placement === 'hit' && gameScene ? foot - hitOffset(null, gameScene.snapshot.height) * u : foot
    const cy = frame ? target - (anchor.y - h / 2) * u : layers ? H / 2 - 40 : (H - 170) / 2
    const film = free?.film ?? W / 2 - (cut * n) / 2 - 40
    return { placement, camera, anchor, w, h, n, ms, u, cut, film, cy, x: W / 2 - (w * u) / 2, y: cy - (h * u) / 2, strip: frame ? strip : H - 150, foot }
  }
  const sized = (form: KindForm, w: number, h: number): KindForm => {
    const width = clamp(w, 8, edge)
    return { ...form, frameWidth: String(width), frameHeight: String(clamp(h, 8, edge)), ...(numbers(form, edge).n > most(width) ? { frameCount: String(most(width)) } : {}) }
  }
  const timingChoice = (form: KindForm) => !painting && !layers && !form.loop && Number(form.frameCount) > 1
  const suggests = (form: KindForm) => timingChoice(form) && form.suggestTiming
  const words = layers ? ['캔버스 가로', '캔버스 세로'] : ['가로', '세로']

  const scene: Scene<KindForm> = {
    draw(look) {
      const { value: form, drag, W, H } = look, { w, h, n, ms, u, cut, film, cy, x, y, strip, foot, placement, camera, anchor } = place(look)
      const hero = gameScene && sceneHero(gameScene, camera, x - 125, foot, u)
      const turn = placement === 'ground' ? { side: 0, quarter: 1, 'top-down': 2 }[camera] : viewpoint.turnOf(look)
      const ring = { x: W / 2, y: cy, r: Math.min(w, h) * u * 0.42, turn, placement, bottom: foot }
      const cuts = sel === 'film' || sel === 'time', end = film + cut * n, ruler = rulerOf(ms), total = n * ms
      const hots: [string, number, number][] = [['누르면 크기 손잡이', W / 2, y + h * u + (gameScene ? 25 : -14)]]
      if (placement !== 'ground') hots.push(['빈 곳을 끌면 시점', W / 2 + 380, H / 2 - 60])
      if (!layers) hots.push(['끝을 끌면 컷 수', end + 40, strip + 64])
      if (!layers && !suggests(form)) hots.push(['끌면 한 컷 시간', film + ruler / 2 - 30, strip - 52])
      return {
        hots,
        svg: <>
          <rect className="new-clear" data-d={placement === 'ground' ? undefined : 'turn'} x={0} y={0} width={W} height={H} />
          {gameScene && hero && <>
            <svg width={W} height={strip - 54} overflow="hidden">
              <SceneBackdrop key={gameScene.snapshot.background} scene={gameScene} W={W} foot={foot} px={u} />
            </svg>
            <image className="new-pixels" {...hero.image} pointerEvents="none" />
            <Tag x={hero.body.x + hero.body.w / 2} y={hero.body.y - 20} text={heroLabel(gameScene)} />
          </>}
          <Part id="canvas" label={`캔버스 ${w}×${h}px`} on={sel === 'canvas'} outline={<rect x={x} y={y} width={w * u} height={h * u} />}>
            {u > 3 ? <PixelGrid x={x} y={y} w={w * u} h={h * u} cols={w} rows={h} /> : <rect className="new-canvas" x={x} y={y} width={w * u} height={h * u} />}
            {picture ? <image className="new-pixels" href={picture} x={x} y={y} width={w * u} height={h * u} /> : layers ? <Ring {...ring} /> : null}
          </Part>
          <Tag x={W / 2} y={y - 20} text={gameScene ? `${w}×${h}px · 기준 키의 ${Math.round(100 * h / gameScene.snapshot.height)}%` : `${w}×${h}px`} tone={sel === 'canvas' ? 'hot' : ''} />
          {sel === 'canvas' && drag !== 'turn' ? CORNERS.map(([id, sx, sy, word, cursor]) => <Grip key={id} drag={`canvas:${id}`} x={W / 2 + (sx * w * u) / 2} y={cy + (sy * h * u) / 2}
            label={`캔버스 ${word} 끌기`} text={`${w}×${h}px`} cursor={`${cursor}-resize`} />) : null}
          {gameScene && <>
            {placement && <circle cx={x + anchor.x * u} cy={y + anchor.y * u} r={4.5} fill="var(--new-hot)" stroke="white" pointerEvents="none" />}
            <Choices x={Math.min(W - 165, x + w * u + (sel === 'canvas' ? 280 : 175))} y={cy} label="이펙트 자리" options={PLACES} now={placement ?? null}
              onPick={(effectPlacement) => { if (!busy) onChange({ ...form, effectPlacement: effectPlacement === placement ? undefined : effectPlacement }) }} />
          </>}
          {placement === 'ground' ? <Tag x={210} y={foot + 32} text={`${VIEW_LABELS[camera]} · 게임`} />
            : gameScene ? viewpoint.tag(look, 210, foot + 32, onChange)
            : viewpoint.tag(look, W / 2 + (sel === 'canvas' ? 170 : 0), y + h * u + (sel === 'canvas' ? 32 : 24), onChange)}
          {layers ? null : <>
            <Part id="film" drag="film" label={`컷 ${n}개`} on={sel === 'film'} cursor="ew-resize" outline={<rect x={film - 3} y={strip - 4} width={cut * n + 6} height={54} rx={4} />}>
              <Playing n={n} ms={ms} loop={form.loop} ring={picture ? null : ring} cells={{ x: film, y: strip, w: cut }} />
            </Part>
            <Tag x={film + (cut * n) / 2 + (cuts && !drag ? 70 : 0)} y={strip + 64} text={suggests(form) ? `${n}컷` : `${n}컷 · ${(total / 1000).toFixed(total < 1000 ? 2 : 1)}초`} tone={sel === 'film' ? 'hot' : ''} />
            {sel === 'film' ? <Grip drag="film" x={end} y={strip + 23} label="컷 수 끌기" text={`${n}컷`} cursor="ew-resize" /> : null}
            {timingChoice(form) && <Choices x={suggests(form) ? film + 70 : film - 90} y={strip - 30} label="컷 시간" options={[['ai', 'AI 제안'], ['even', '고르게']]} now={form.suggestTiming ? 'ai' : 'even'}
              onPick={(id) => { if (!busy) onChange({ ...form, suggestTiming: id === 'ai' }) }} />}
            {!suggests(form) && <>
            <Part id="time" drag="time" label={`한 컷 ${ms}ms`} on={sel === 'time'} cursor="ew-resize" outline={<path d={`M${film} ${strip - 30}h${ruler}`} />}>
              <rect className="new-clear" x={film - 4} y={strip - 43} width={ruler + 8} height={26} />
              <path className="new-ruler" d={`M${film} ${strip - 36}v12M${film} ${strip - 30}h${ruler}M${film + ruler} ${strip - 36}v12`} />
            </Part>
            {cuts && !drag ? null : <Tag x={film + ruler + 62} y={strip - 30} text={`한 컷 ${ms}ms`} tone={sel === 'time' ? 'hot' : ''} />}
            {sel === 'time' ? <Grip drag="time" x={film + ruler} y={strip - 30} label="한 컷 시간 끌기" text={`${ms}ms`} cursor="ew-resize" /> : null}
            </>}
            <Choices x={end + 84} y={strip + 23} label="재생 고르기" options={LOOPS} now={form.loop ? 'loop' : 'once'} onPick={(id) => { if (!busy) onChange({ ...form, loop: id === 'loop' }) }} />
          </>}
        </>
      }
    },
    fields(look) {
      if (look.drag || (sel !== 'canvas' && sel !== 'film' && sel !== 'time')) return null
      const { value: form } = look, { w, h, n, ms, u, cut, film, cy, y, strip } = place(look), set = (patch: Partial<KindForm>): void => onChange({ ...form, ...patch })
      if (sel === 'canvas') return <>
        <Beside of="canvas:e" x={look.W / 2 + (w * u) / 2 + (layers ? 92 : 72)} y={cy}><fieldset disabled={busy}><NumberField label={words[0]} value={form.frameWidth} onChange={(frameWidth) => set({ frameWidth })} /></fieldset></Beside>
        <Beside of="canvas:s" x={look.W / 2} y={y + h * u + 32}><fieldset disabled={busy}><NumberField label={words[1]} value={form.frameHeight} onChange={(frameHeight) => set({ frameHeight })} /></fieldset></Beside>
        {sizeNote ? <p className="hint hint-warn new-beside-note" style={{ left: look.W / 2, top: Math.max(8, y - 60) }}>{sizeNote}</p> : null}
      </>
      return <>
        <Beside of="film" x={film + (cut * n) / 2 - 54} y={strip + 64}><fieldset disabled={busy}><NumberField label="컷 수" value={form.frameCount} onChange={(frameCount) => set({ frameCount })} /></fieldset></Beside>
        {!suggests(form) && <Beside of="time" x={film + rulerOf(ms) + 84} y={strip - 30}><fieldset disabled={busy}><NumberField label="한 컷 (ms)" value={form.durationMs} onChange={(durationMs) => set({ durationMs })} /></fieldset></Beside>}
      </>
    },
    drags: {
      ...viewpoint.drags,
      canvas: (corner, look) => {
        const { value: form } = look, { w, h, u } = place(look), [, sx, sy] = CORNERS.find(([id]) => id === corner)!
        const snap = (size: number, fine: boolean): number => {
          const at = near(size, SNAPS)
          return Math.round(!fine && Math.abs(at - size) * u < 6 ? at : size)
        }
        return {
          move(dx, dy, fine) {
            const next = { w: sx ? snap(w + (2 * dx * sx) / u, fine) : w, h: sy ? snap(h + (2 * dy * sy) / u, fine) : h }
            if (sx && sy && !fine && Math.abs(next.w - next.h) * u < 7) next.h = next.w
            return { free: { u }, value: sized(form, next.w, next.h) }
          },
          rest: (next) => ({ u: place({ ...look, value: next }).u })
        }
      },
      film: (_arg, look) => {
        const { value: form } = look, { w, n, cut, film } = place(look)
        return {
          move: (dx) => ({ free: { cut, film }, value: { ...form, frameCount: String(clamp(Math.round(n + dx / cut), 1, most(w))) } }),
          rest: (next) => {
            const to = place({ ...look, value: next })
            return { cut: to.cut, film: to.film }
          }
        }
      },
      time: (_arg, look) => {
        const start = rulerOf(place(look).ms)
        return { move: (dx) => ({ free: {}, value: { ...look.value, durationMs: String(msOf(Math.max(20, start + dx))) } }) }
      }
    },
    keys: {
      ...viewpoint.keys,
      canvas: (_corner, dx, dy, big, { value: form }) => {
        const { w, h } = numbers(form, edge), step = big ? 8 : 1
        return sized(form, w + dx * step, h + dy * step)
      },
      film: (_arg, dx, dy, _big, { value: form }) => {
        const { w, n } = numbers(form, edge)
        return { ...form, frameCount: String(clamp(n + (dx || -dy), 1, most(w))) }
      },
      time: (_arg, dx, dy, big, { value: form }) => ({ ...form, durationMs: String(clamp(numbers(form, edge).ms + (dx || -dy) * (big ? 100 : 10), 20, 60000)) })
    },
    panel({ value: form }) {
      if (sel === 'view') return viewpoint.panel(form, onChange)
      if (sel === 'template') return { title: '템플릿', body: templatePanel }
      return null
    }
  }
  return <DirectStage name={layers ? 'effect-layers' : 'effect'} label="이펙트 미리 보기" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>{children}</DirectStage>
}

/** 새 값 이펙트: 가운데에서 고른 시작 모양이 재생되고, 빈 곳을 끌어 시점을 정합니다. */
export function ValueEffectStage({ value, onChange, sel, onSel, busy, game, picture, shape, children }: Shared & { game: StageDefaults | null; picture: ReactNode; shape: string | null }): React.JSX.Element {
  const viewpoint = effectView(game)
  const scene: Scene<KindForm> = {
    draw: (look) => ({
      hots: [['빈 곳을 끌면 시점', look.W / 2 + 280, look.H / 2 - 60]],
      svg: <>
        <rect className="new-clear" data-d="turn" x={0} y={0} width={look.W} height={look.H} />
        {shape ? <Tag x={look.W / 2} y={look.H / 2 + 104} text={shape} /> : null}
        {viewpoint.tag(look, look.W / 2, look.H / 2 + 134, onChange)}
      </>
    }),
    drags: viewpoint.drags, keys: viewpoint.keys,
    panel: ({ value: form }) => (sel === 'view' ? viewpoint.panel(form, onChange) : null)
  }
  return <DirectStage name="effect-values" label="이펙트 미리 보기" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>
    <div className="new-center">{picture}</div>{children}
  </DirectStage>
}

/** 새 스킬 그림 묶음: 템플릿이 채울 네 단계와 만들어질 것. */
export function EffectSetStage({ name, template, busy, onTemplate, children }: {
  name: string; template: SetTemplateId; busy: boolean; onTemplate: (template: SetTemplateId) => void; children?: ReactNode
}): React.JSX.Element {
  const made = templateSummary(template)
  return <div className="new-stage" role="region" aria-label="이펙트 미리 보기">
    <div className="new-center new-set" role="group" aria-label="만들어질 것">
      <ol>{SET_PHASES.map((phase) => {
        const filled = made.find((row) => row.phase === phase)
        return <li key={phase} data-on={!!filled}><b>{SET_PHASE_LABELS[phase]}</b><span>{filled?.name ?? '빈 칸'}</span></li>
      })}</ol>
      <p className="hint">{made.length ? `값 이펙트 ${made.length}개와 묶음 1개` : '묶음 1개'} · 이름 「{name}」</p>
    </div>
    <div className="new-strip" role="radiogroup" aria-label="템플릿">
      {SET_TEMPLATES.map((id) => <button key={id} type="button" role="radio" aria-checked={template === id} disabled={busy} onClick={() => onTemplate(id)}>
        <b aria-hidden="true">{id === 'empty' ? '▱' : '▤'}</b><span>{SET_TEMPLATE_LABELS[id]}</span></button>)}
    </div>
    {children}
  </div>
}
