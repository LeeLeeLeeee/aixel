import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { LIGHT_NAME, LIGHTS, type GameScene, type Light, type SceneChoice, type ScenePart } from '../../shared/gameScene'
import './gameScene.css'

const PARTS = [['background', '배경'], ['floor', '바닥'], ['hero', '주인공']] as const
const EMPTY: GameScene = {
  screen: { width: 320, height: 180 },
  snapshot: { height: 64, hero: null, background: null, floor: null, colors: [], light: 'upperLeft' },
  pictures: { hero: null, background: null, floor: null },
  options: { hero: [], background: [], floor: [] }
}

export function useGameScene(root: string, gameId: string | null, refresh: string) {
  const [loaded, setLoaded] = useState<{ root: string; gameId: string; scene: GameScene }>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const current = useRef(0)
  const change = useCallback(async (patch?: Partial<SceneChoice>) => {
    if (!gameId) return
    const token = ++current.current
    setPending(true)
    setError('')
    const result = await window.aixelStageSetup.gameScene(root, gameId, patch)
    if (current.current !== token) return
    setPending(false)
    if (!result.ok) return setError(result.error)
    setLoaded({ root, gameId, scene: result.scene })
  }, [root, gameId])
  useEffect(() => {
    void change()
    return () => { current.current++ }
  }, [change, refresh])
  const scene = loaded?.gameId === gameId && loaded.root === root ? loaded.scene : null
  const loading = !!gameId && !error && (pending || !scene)
  const warning = gameId ? error || scene?.warning : undefined
  const why = loading ? '장면을 읽는 중' : warning ?? null
  return { scene: scene ?? EMPTY, snapshot: scene?.snapshot, change, why, loading, warning, pending, error }
}

export function heroLabel(scene: GameScene): string {
  const hero = scene.options.hero.find((row) => row.id === scene.snapshot.hero)
  if (hero) return `${hero.name} · ${scene.snapshot.height}px`
  return scene.options.hero.length ? '주인공 고르기 · 기준 키 64px' : '주인공 없음 · 기준 키 64px'
}

export function SceneLight({ state, busy }: { state: ReturnType<typeof useGameScene>; busy: boolean }) {
  const id = useId()
  const { light } = state.scene.snapshot
  const disabled = busy || state.pending
  const [drag, setDrag] = useState<Light | null>(null)
  const shown = drag ?? light
  const at = (event: React.PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - box.left) * 144 / box.width
    return LIGHTS[Math.max(0, Math.min(4, Math.round((x - 16) / 28)))]
  }
  const put = (next: Light) => {
    setDrag(null)
    if (next !== light && !disabled) void state.change({ light: next })
  }
  return <>
    <button className="new-chip" type="button" popoverTarget={id} disabled={disabled} aria-label={`받는 빛 · ${LIGHT_NAME[shown]}`}>
      <svg width="16" height="16" viewBox="-10 -10 20 20" aria-hidden="true">
        <circle r="5" fill="#ffcf61" />
        <path d="M0 -7v-3 M0 7v3 M7 0h3 M-7 0h-3 M5 5l2 2 M-5 -5l-2 -2 M5 -5l2 -2 M-5 5l-2 2" stroke="#ffcf61" strokeWidth="1.6" />
      </svg>{LIGHT_NAME[shown]}
    </button>
    <div id={id} className="new-menu scene-light" popover="auto">
      <svg viewBox="0 0 144 58" role="slider" tabIndex={disabled ? -1 : 0} aria-label="받는 빛" aria-valuemin={0} aria-valuemax={4}
        aria-valuenow={LIGHTS.indexOf(shown)} aria-valuetext={LIGHT_NAME[shown]} aria-disabled={disabled}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          setDrag(at(event))
        }}
        onPointerMove={(event) => { if (drag) setDrag(at(event)) }}
        onPointerUp={(event) => { if (drag) put(at(event)) }}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={(event) => {
          const step = ['ArrowRight', 'ArrowUp'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowDown'].includes(event.key) ? -1 : 0
          if (step) put(LIGHTS[LIGHTS.indexOf(light) + step] ?? light)
        }}>
        <path d="M16 44 Q72 -14 128 44" fill="none" stroke="#ffdf95" strokeDasharray="3 3" />
        {LIGHTS.map((dir, i) => <g key={dir} transform={`translate(${16 + 28 * i} ${15 + 7.25 * (i - 2) ** 2})`}>
          <circle r={shown === dir ? 7 : 3} fill={shown === dir ? '#ffcf61' : '#f1e1be'} />
          {shown === dir && Array.from({ length: 8 }, (_, n) => <path key={n} d="M0 10v3" transform={`rotate(${45 * n})`} stroke="#ffcf61" strokeWidth={2} />)}
        </g>)}
      </svg>
    </div>
  </>
}

export function SceneMenu({ state, busy }: { state: ReturnType<typeof useGameScene>; busy: boolean }) {
  const { scene, change, pending, error } = state
  const disabled = busy || pending
  const selected = (part: ScenePart) => scene.options[part].find((row) => row.id === scene.snapshot[part])
  return <div className="scene-sources">
    {error ? <button type="button" className="btn" onClick={() => void change()}>장면 다시 읽기</button> : null}
    {PARTS.map(([part, name]) => {
      const picture = scene.pictures[part]
      const canChoose = scene.options[part].length > (picture ? 1 : 0)
      const text = selected(part)?.name ?? (scene.options[part].length ? '고르기' : '없음')
      return <label key={part} title={name + ' · ' + text}>
        {picture && <img src={picture.src} alt="" />}
        <span>{name} {canChoose && '▾'}</span>
        <b>{text}</b>
        <select aria-label={`장면 ${name}`} value={scene.snapshot[part] ?? ''} disabled={disabled || !canChoose}
          onChange={(event) => void change({ [part]: event.target.value })}>
          {!picture && <option value="" disabled>{text}</option>}
          {scene.options[part].map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
    })}
  </div>
}
