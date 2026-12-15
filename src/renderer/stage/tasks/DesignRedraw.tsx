import { useEffect, useRef, useState } from 'react'
import type { DesignPreview } from '../../../shared/characterTasks'
import type { DesignCandidateRedraw, DesignFeature, DesignRedrawAction, DesignRedrawView, DesignStyleSeen, StageTarget } from '../../../shared/stages'
import type { StyleRedrawResult } from '../../../shared/styles'
import { useTaskDiff } from './TaskCompare'

/**
 * W79 디자인 고르기 (시안 Features…FailedFit, SideBySide): 남길 특징, 다시 그리기와 그만두기, 시안·게임 크기 미리보기·다시
 * 그린 안 비교와 받기/버리기, 쓸 그림, 대표 그림과 나란히. The state lives in the asset (aixelDesignRedraw); the AI
 * answers come from aixelStyles (suggestFeatures, redraw, cancelRedraw).
 */

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export const UNREADABLE_STYLE = '화풍 사본 읽을 수 없음'

export const FEATURE_COLORS = ['#7cc7ff', '#ffc23d', '#f5a3ff', '#8ef0a8', '#ff8f70', '#c0b3ff', '#ffe58a', '#9ad7d0']

export const styleWord = (style: Pick<DesignStyleSeen, 'name' | 'version'> | null): string =>
  !style ? '화풍 없음' : style.version ? `${style.name} ${style.version}판` : style.name

/** The asset's 다시 그리기 view, read again whenever one of its stages changes. */
export function useDesignRedrawView(root: string, assetId: string): {
  view: DesignRedrawView | null
  error: string | null
  reload: () => void
  set: (view: DesignRedrawView) => void
  act: (action: DesignRedrawAction) => Promise<string | null>
} {
  const target: StageTarget = { root, assetId, stageId: '01-design' }
  const [view, setView] = useState<DesignRedrawView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tries, setTries] = useState(0)
  const seq = useRef(0)
  useEffect(() => {
    let live = true
    const read = (): void => {
      const mine = ++seq.current
      void window.aixelDesignRedraw.read(target).then((r) => {
        if (!live || mine !== seq.current) return
        if (r.ok) {
          setView(r.view)
          setError(null)
        } else setError(r.error)
      }, (e: unknown) => live && setError(errorText(e)))
    }
    read()
    const off = window.aixelStages.onStageChanged((stage) => {
      if (stage.assetId === assetId) read()
    })
    return () => {
      live = false
      off()
    }
  }, [root, assetId, tries])
  // An action's answer is the newest state: reads started before it ends are dropped (they may have read the old file).
  const act = async (action: DesignRedrawAction): Promise<string | null> => {
    try {
      const r = await window.aixelDesignRedraw.act(target, action)
      seq.current++
      if (!r.ok) return r.error
      setView(r.view)
      return null
    } catch (e) {
      return errorText(e)
    }
  }
  return { view, error, reload: () => setTries((n) => n + 1), set: setView, act }
}

type Box = { x: number; y: number; width: number; height: number }

type Fit = NonNullable<DesignPreview['fit']>
type Size = { width: number; height: number }

/**
 * 리뷰 9: the 시안's body the converter kept and where it put it in the game picture, each as 0–1 of its picture, so a
 * feature box on the 시안 goes to the 게임 크기 미리보기 the way the conversion moved it. Null when the converter did not say.
 */
export function fitShares(view: Pick<DesignPreview, 'fit' | 'sourceSize' | 'gameSize'> | null): { from: Box; to: Box } | null {
  if (!view?.fit) return null
  return { from: boxToShare(view.fit.source, view.sourceSize), to: boxToShare(view.fit.result, view.gameSize) }
}

/** A feature box on the 시안 placed on the 게임 크기 미리보기 through the conversion's kept body and its place. */
export function mapBox(box: Box, from: Box, to: Box): Box {
  return {
    x: to.x + (box.x - from.x) / from.width * to.width,
    y: to.y + (box.y - from.y) / from.height * to.height,
    width: box.width / from.width * to.width,
    height: box.height / from.height * to.height
  }
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = src
  })
}

function pixels(image: HTMLImageElement, size: Size, draw: (ctx: CanvasRenderingContext2D) => void): ImageData | null {
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  draw(ctx)
  return ctx.getImageData(0, 0, size.width, size.height)
}

/**
 * 리뷰 8: 줄인 시안과 실루엣 겹침. The 시안 is shrunk into the game picture where the conversion put its kept body, then
 * its silhouette and the 다시 그린 안's are compared: shared ÷ either, in percent. Null while counting or without both.
 */
export function useSilhouetteOverlap(shrink: { src: string; fit: Fit; size: Size } | null, redrawn: string | null): number | null {
  const [value, setValue] = useState<{ key: string; value: number | null } | null>(null)
  const key = shrink && redrawn ? `${shrink.src}|${JSON.stringify([shrink.fit, shrink.size])}|${redrawn}` : ''
  useEffect(() => {
    if (!shrink || !redrawn) return
    let live = true
    void Promise.all([loadImage(shrink.src), loadImage(redrawn)]).then(([source, drawn]) => {
      if (!live) return
      if (!source || !drawn || drawn.naturalWidth !== shrink.size.width || drawn.naturalHeight !== shrink.size.height) return setValue({ key, value: null })
      const { source: s, result: r } = shrink.fit
      const x = pixels(source, shrink.size, (ctx) => ctx.drawImage(source, s.x, s.y, s.width, s.height, r.x, r.y, r.width, r.height))
      const y = pixels(drawn, shrink.size, (ctx) => ctx.drawImage(drawn, 0, 0))
      if (!x || !y) return setValue({ key, value: null })
      let both = 0
      let either = 0
      for (let i = 3; i < x.data.length; i += 4) {
        const p = x.data[i] >= 128
        const q = y.data[i] > 0
        if (p && q) both++
        if (p || q) either++
      }
      setValue({ key, value: either ? Math.round(both / either * 100) : null })
    })
    return () => {
      live = false
    }
  }, [key])
  return value?.key === key ? value.value : null
}

/** A picture with the feature boxes drawn over it; `draw` turns the pointer into a box maker. */
export function FeaturePicture({ src, alt, features, shown, draw, onDrawn, pending, pixel = false }: {
  src: string | null
  alt: string
  features: { feature: DesignFeature; color: string; box: Box }[]
  shown: boolean
  draw: boolean
  onDrawn?: (box: Box) => void
  pending?: Box | null
  pixel?: boolean
}): React.JSX.Element {
  const img = useRef<HTMLImageElement>(null)
  const [start, setStart] = useState<{ x: number; y: number } | null>(null)
  const [now, setNow] = useState<Box | null>(null)
  const at = (e: React.PointerEvent): { x: number; y: number } | null => {
    const rect = img.current?.getBoundingClientRect()
    if (!rect || !rect.width || !rect.height) return null
    return { x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)), y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)) }
  }
  const boxOf = (a: { x: number; y: number }, b: { x: number; y: number }): Box =>
    ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) })
  const drawn = now ?? pending ?? null
  if (!src) return <div className="redraw-picture redraw-empty"><span className="hint">없음</span></div>
  return (
    <div className="redraw-picture">
      <div className={draw ? 'redraw-frame redraw-drawing' : 'redraw-frame'}
        onPointerDown={draw ? (e) => {
          const p = at(e)
          if (!p) return
          e.currentTarget.setPointerCapture(e.pointerId)
          setStart(p)
          setNow({ ...p, width: 0, height: 0 })
        } : undefined}
        onPointerMove={draw && start ? (e) => {
          const p = at(e)
          if (p) setNow(boxOf(start, p))
        } : undefined}
        onPointerUp={draw && start ? (e) => {
          const p = at(e)
          const box = p ? boxOf(start, p) : null
          setStart(null)
          setNow(null)
          if (box && box.width > 0.01 && box.height > 0.01) onDrawn?.(box)
        } : undefined}>
        <img ref={img} src={src} alt={alt} draggable={false} className={pixel ? 'redraw-pixel' : undefined} />
        {shown ? features.map(({ feature, color, box }) => (
          <span key={feature.id} className="redraw-box" style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%`, borderColor: color }}>
            <span className="redraw-box-name" style={{ background: color }}>{feature.name}</span>
          </span>
        )) : null}
        {drawn ? <span className="redraw-box redraw-box-new" style={{ left: `${drawn.x * 100}%`, top: `${drawn.y * 100}%`, width: `${drawn.width * 100}%`, height: `${drawn.height * 100}%` }} /> : null}
      </div>
    </div>
  )
}

export type FeatureEdit =
  | { kind: 'move'; id: string; box: Box | null }
  | { kind: 'add'; name: string; box: Box | null }

/** 남길 특징 card (Features, FeatureEdit, FeatureAdd): rows of a fixed height, scrolled inside; one edit at a time. */
export function FeatureCard({ record, edit, setEdit, locked, suggest, onSave, attach, redraw }: {
  record: DesignCandidateRedraw | null
  edit: FeatureEdit | null
  setEdit: (edit: FeatureEdit | null) => void
  locked: boolean
  suggest: { busy: boolean; error: string | null; empty: boolean; run: () => void }
  onSave: (features: DesignFeature[], removed: DesignFeature[]) => void
  attach: string
  redraw: React.ReactNode
}): React.JSX.Element {
  const features = record?.features ?? []
  const removed = record?.removed ?? []
  const editing = edit !== null
  const off = locked || editing || !record
  const count = `${features.length}${removed.length ? ` · 빠짐 ${removed.length}` : ''}${edit?.kind === 'add' ? ' · 더하는 중' : ''}`
  const commit = (): void => {
    if (!edit || !edit.box) return
    if (edit.kind === 'move') {
      onSave(features.map((f) => f.id === edit.id ? { ...f, box: edit.box! } : f), removed)
    } else {
      if (!edit.name.trim()) return
      onSave([...features, { id: crypto.randomUUID(), name: edit.name.trim(), note: '', box: edit.box, added: true }], removed)
    }
    setEdit(null)
  }
  return (
    <section className="card redraw-features" aria-label="남길 특징">
      <h3>남길 특징 <span className="hint">{record ? count : '고른 시안 없음'}</span></h3>
      <div className="redraw-feature-list">
        {features.map((f, i) => {
          const moving = edit?.kind === 'move' && edit.id === f.id
          return (
            <div key={f.id} className="redraw-feature-row">
              <span className="redraw-dot" style={{ background: FEATURE_COLORS[i % FEATURE_COLORS.length] }} aria-hidden="true" />
              <span className="strong redraw-feature-name">{f.name}</span>
              <span className="hint redraw-feature-note">{moving ? '옮기는 중' : f.added ? '더함' : f.note}</span>
              {moving ? (
                <button type="button" className="btn redraw-fixed" aria-label={`${f.name} 끝`} disabled={!edit.box} onClick={commit}>끝</button>
              ) : (
                <button type="button" className="btn redraw-fixed" aria-label={`${f.name} 옮기기`} disabled={off} onClick={() => setEdit({ kind: 'move', id: f.id, box: null })}>옮기기</button>
              )}
              <button type="button" className="btn redraw-fixed" aria-label={`${f.name} 빼기`} disabled={off}
                onClick={() => onSave(features.filter(({ id }) => id !== f.id), [...removed, f])}>빼기</button>
            </div>
          )
        })}
        {removed.map((f) => (
          <div key={f.id} className="redraw-feature-row">
            <span className="redraw-dot redraw-dot-off" aria-hidden="true" />
            <span className="strong redraw-feature-name">{f.name}</span>
            <span className="hint redraw-feature-note">빠짐</span>
            <button type="button" className="btn redraw-fixed" aria-label={`${f.name} 되살리기`} disabled={off}
              onClick={() => onSave([...features, f], removed.filter(({ id }) => id !== f.id))}>되살리기</button>
          </div>
        ))}
        {edit?.kind === 'add' ? (
          <div className="redraw-feature-row">
            <span className="redraw-dot redraw-dot-new" aria-hidden="true" />
            <input className="redraw-feature-input" aria-label="새 특징 이름" placeholder="이름" value={edit.name} autoFocus
              onChange={(e) => setEdit({ ...edit, name: e.currentTarget.value })} />
            <span className="hint redraw-feature-note">{edit.box ? '상자 그림' : '상자 그리는 중'}</span>
            <button type="button" className="btn redraw-fixed" aria-label="새 특징 끝" disabled={!edit.box || !edit.name.trim()} onClick={commit}>끝</button>
            <button type="button" className="btn redraw-fixed" aria-label="새 특징 취소" onClick={() => setEdit(null)}>취소</button>
          </div>
        ) : null}
        {record && record.features === null && !editing ? (
          <div className="redraw-feature-row">
            <span className="hint redraw-feature-note" role="status">{suggest.busy ? '제안 받는 중' : suggest.error ? '제안 받지 못함' : '제안 없음'}</span>
            <button type="button" className="btn" disabled={off || suggest.busy} onClick={suggest.run}>{suggest.error ? '제안 다시 받기' : '제안 받기'}</button>
          </div>
        ) : null}
        {record && record.features !== null && suggest.empty && !features.length && !removed.length && !editing
          ? <p className="hint">제안 없음 · 특징 더하기</p> : null}
        {suggest.error && !editing ? <ErrorDetail text={suggest.error} /> : null}
      </div>
      <p className="hint redraw-attach">{attach}</p>
      <div className="redraw-feature-buttons">
        <button type="button" className="btn" disabled={off} onClick={() => setEdit({ kind: 'add', name: '', box: null })}>특징 더하기</button>
        {redraw}
      </div>
    </section>
  )
}

export function ErrorDetail({ text }: { text: string }): React.JSX.Element {
  return (
    <details className="redraw-error">
      <summary className="btn">오류 상세</summary>
      <p className="hint">{text}</p>
    </details>
  )
}

type Side = '시안' | '게임 크기 미리보기' | '다시 그린 안'

/**
 * 비교 (시안 Compare): two of 시안, 게임 크기 미리보기 and 다시 그린 안, 밀어 보기 or 겹쳐 보기 with 투명도, 실제 크기·4배·8배,
 * 어둡게·밝게. Opens on 게임 크기 미리보기 ↔ 다시 그린 안.
 */
export function RedrawCompare({ pictures, size, onClose }: {
  pictures: Record<Side, string | null>
  size: { width: number; height: number }
  onClose: () => void
}): React.JSX.Element {
  const available = (Object.keys(pictures) as Side[]).filter((k) => pictures[k])
  const [left, setLeft] = useState<Side>(pictures['게임 크기 미리보기'] ? '게임 크기 미리보기' : '시안')
  const [right, setRight] = useState<Side>('다시 그린 안')
  const [zoom, setZoom] = useState(size.width * 8 <= 640 ? 8 : 4)
  const [dark, setDark] = useState(true)
  const [mode, setMode] = useState<'side' | 'wipe' | 'overlay'>('wipe')
  const [wipe, setWipe] = useState(50)
  const [opacity, setOpacity] = useState(60)
  const [a, b] = mode === 'overlay' ? ['아래', '위'] : ['왼쪽', '오른쪽']
  const pick = (value: Side, set: (s: Side) => void) => (
    <select className="redraw-select" value={value} onChange={(e) => set(e.currentTarget.value as Side)}>
      {(['시안', '게임 크기 미리보기', '다시 그린 안'] as Side[]).map((s) => <option key={s} value={s} disabled={!available.includes(s)}>{s}</option>)}
    </select>
  )
  const w = size.width * zoom
  const h = size.height * zoom
  const layer = (side: Side, style: React.CSSProperties) => pictures[side]
    ? <img src={pictures[side]!} alt="" draggable={false} className={side === '시안' ? 'redraw-compare-img' : 'redraw-compare-img redraw-pixel'} style={{ width: w, height: h, ...style }} />
    : null
  return (
    <section className="redraw-compare" aria-label="다시 그린 안 비교">
      <div className="redraw-compare-bar">
        <label className="hint" aria-label={`${a} 그림`}>{a} {pick(left, setLeft)}</label>
        <label className="hint" aria-label={`${b} 그림`}>{b} {pick(right, setRight)}</label>
        <label className="hint">크기
          <select className="redraw-select" aria-label="크기" value={zoom} onChange={(e) => setZoom(Number(e.currentTarget.value))}>
            <option value={1}>실제 크기</option>
            <option value={4}>4배</option>
            <option value={8}>8배</option>
          </select>
        </label>
        <div className="seg" role="group" aria-label="배경">
          <button type="button" aria-pressed={dark} onClick={() => setDark(true)}><span className="redraw-mark">{dark ? '✓' : ''}</span>어둡게</button>
          <button type="button" aria-pressed={!dark} onClick={() => setDark(false)}><span className="redraw-mark">{dark ? '' : '✓'}</span>밝게</button>
        </div>
        <button type="button" className="btn" onClick={onClose}>비교 닫기</button>
      </div>
      <div className="redraw-compare-bar">
        <div className="seg" role="group" aria-label="비교 방식">
          <button type="button" aria-pressed={mode === 'side'} onClick={() => setMode('side')}>나란히 · {mode === 'side' ? '켬' : '끔'}</button>
          <button type="button" aria-pressed={mode === 'wipe'} onClick={() => setMode('wipe')}>밀어 보기 · {mode === 'wipe' ? '켬' : '끔'}</button>
          <button type="button" aria-pressed={mode === 'overlay'} onClick={() => setMode('overlay')}>겹쳐 보기 · {mode === 'overlay' ? '켬' : '끔'}</button>
        </div>
        <label className="hint">밀기 <input type="range" min={0} max={100} value={wipe} disabled={mode !== 'wipe'} aria-label="밀기" onChange={(e) => setWipe(e.currentTarget.valueAsNumber)} /></label>
        <label className="hint">투명도 <input type="range" min={0} max={100} value={opacity} disabled={mode !== 'overlay'} aria-label="투명도" aria-valuetext={`${opacity}%`} onChange={(e) => setOpacity(e.currentTarget.valueAsNumber)} /></label>
      </div>
      <div className={dark ? 'redraw-compare-stage' : 'redraw-compare-stage redraw-light'}>
        <div className="redraw-compare-labels">
          <span className="strong">{a} · {left}</span>
          <span className="strong">{b} · {right}</span>
        </div>
        {mode === 'side' ? (
          <div className="redraw-compare-side">
            <div className="redraw-compare-box" style={{ width: w, height: h }}>{layer(left, {})}</div>
            <div className="redraw-compare-box" style={{ width: w, height: h }}>{layer(right, {})}</div>
          </div>
        ) : (
          <div className="redraw-compare-box" style={{ width: w, height: h }}>
            {layer(left, {})}
            {layer(right, mode === 'wipe' ? { clipPath: `inset(0 0 0 ${wipe}%)` } : { opacity: opacity / 100 })}
            {mode === 'wipe' ? <span className="redraw-wipe-line" style={{ left: `${wipe}%` }} /> : null}
          </div>
        )}
      </div>
    </section>
  )
}

/** The 다시 그린 안 card beside the comparison: 새로 그린 그림 → 맞춘 그림, counts, the features to look at, 받기/버리기. */
export function RedrawResultCard({ result, previewSrc, shrink, features, palette, busy, onDecide }: {
  result: { original: string; fitted: string; width: number; height: number; colors: number; outside: number | null }
  previewSrc: string | null
  /** The 시안 and where the conversion put its body (줄인 시안), or null while the 게임 크기 미리보기 is not there. */
  shrink: { src: string; fit: Fit; size: Size } | null
  features: DesignFeature[]
  palette: boolean
  busy: boolean
  onDecide: ((take: boolean) => void) | null
}): React.JSX.Element {
  const diff = useTaskDiff(previewSrc, result.fitted)
  const overlap = useSilhouetteOverlap(shrink, result.fitted)
  return (
    <section className="card redraw-result" aria-label="다시 그린 안">
      <h3>다시 그린 안</h3>
      <div className="redraw-result-pair">
        <figure><img src={result.original} alt="새로 그린 그림" /><figcaption className="hint">새로 그린 그림</figcaption></figure>
        <span className="hint" aria-hidden="true">→</span>
        <figure><img className="redraw-pixel" src={result.fitted} alt="다시 그린 안" /><figcaption className="hint">{result.width}×{result.height} · {result.colors}색</figcaption></figure>
      </div>
      <div className="task-line"><span className="hint">게임 크기 미리보기와 다른 픽셀</span><span>{previewSrc ? diff ? `${diff.length.toLocaleString()}개` : '세는 중' : '미리보기 없음'}</span></div>
      <div className="task-line"><span className="hint">줄인 시안과 실루엣 겹침</span><span>{shrink ? overlap === null ? '세는 중' : `${overlap}%` : '미리보기 없음'}</span></div>
      {palette ? <div className="task-line"><span className="hint">팔레트 밖 색</span><span>{result.outside ?? 0}개</span></div> : null}
      <h4>남길 특징 · 비교로 확인</h4>
      <div className="redraw-feature-list redraw-check-list">
        {features.length ? features.map((f, i) => (
          <div key={f.id} className="redraw-feature-row">
            <span className="redraw-dot" style={{ background: FEATURE_COLORS[i % FEATURE_COLORS.length] }} aria-hidden="true" />
            <span className="strong redraw-feature-name">{f.name}</span>
            <span className="hint redraw-feature-note">확인 필요</span>
          </div>
        )) : <p className="hint">남길 특징 없음</p>}
      </div>
      {onDecide ? (
        <div className="redraw-decide">
          <button type="button" className="btn" disabled={busy} onClick={() => onDecide(false)}>버리기</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onDecide(true)}>받기</button>
        </div>
      ) : null}
    </section>
  )
}

/** 대표 그림 of the fixed 판, one under another beside the work picture (SideBySide). */
export function StyleImagesColumn({ style, on }: { style: DesignStyleSeen | null; on: boolean }): React.JSX.Element {
  return (
    <div className="redraw-style-column" style={on && style ? undefined : { visibility: 'hidden' }} aria-hidden={!on || !style}>
      <span className="strong">대표 그림 · {styleWord(style)}</span>
      {style?.images.map((image) => <img key={image.hash} src={image.src} alt={`대표 그림 ${image.name}`} />)}
    </div>
  )
}

/** 「대표 그림과 나란히 · 켬/끔」, off with the reason when the 판 is not there to show. */
export function SideBySideToggle({ style, on, setOn, unreadable = false }: {
  style: DesignStyleSeen | null
  on: boolean
  setOn: (on: boolean) => void
  /** 리뷰 12: the 화풍 사본 the picture was asked with cannot be read. */
  unreadable?: boolean
}): React.JSX.Element {
  const why = unreadable ? UNREADABLE_STYLE : !style ? '화풍 없음' : style.missing ? '찾을 수 없음' : null
  return (
    <span className="redraw-toggle-wrap">
      <button type="button" className="btn" aria-pressed={on && !why} disabled={why !== null} onClick={() => setOn(!on)}>
        대표 그림과 나란히 · {on && !why ? '켬' : '끔'}
      </button>
      {why ? <span className="hint">{why}</span> : null}
    </span>
  )
}

/**
 * The AI answers and takes feature boxes in whole pixels of the 시안 (E); the screen keeps them as 0–1 of the picture
 * so they can be drawn on any size.
 */
export function boxToShare(box: Box, size: { width: number; height: number }): Box {
  return { x: box.x / size.width, y: box.y / size.height, width: box.width / size.width, height: box.height / size.height }
}

export function boxToPixels(box: Box, size: { width: number; height: number }): Box {
  const x = Math.min(size.width - 1, Math.max(0, Math.round(box.x * size.width)))
  const y = Math.min(size.height - 1, Math.max(0, Math.round(box.y * size.height)))
  return {
    x, y,
    width: Math.max(1, Math.min(size.width - x, Math.round(box.width * size.width))),
    height: Math.max(1, Math.min(size.height - y, Math.round(box.height * size.height)))
  }
}

/** Sends one 다시 그리기 and records its answer; a late answer for another run is dropped by the main process. */
export async function runRedraw(root: string, assetId: string, candidate: { id: string; width: number; height: number }, features: DesignFeature[],
  act: (action: DesignRedrawAction) => Promise<string | null>): Promise<string | null> {
  const candidateId = candidate.id
  const runId = crypto.randomUUID()
  const started = await act({ kind: 'start', candidateId, runId })
  if (started) return started
  let result: StyleRedrawResult
  try {
    const r = await window.aixelStyles.redraw({ root, assetId, stageId: '01-design', candidateId, runId,
      features: features.map(({ id, name, note, box }) => ({ id, name, note, box: boxToPixels(box, candidate) })) })
    result = r.ok ? r.value : { state: 'draw-failed', error: r.error }
  } catch (e) {
    result = { state: 'draw-failed', error: errorText(e) }
  }
  return act({ kind: 'finish', candidateId, runId, result })
}

/** What 「새 판으로 다시」 or 「다른 화풍 고르기」 would ask: the exact 판 and the lines of the confirmation. */
export interface RestyleAsk {
  title: string
  confirm: string
  styleRef: { styleId: string; version: number }
  from: string | null
  to: string | null
  line: string
}

/**
 * The asset line on the task screens (NewVersion, MissingStyle): 「화풍 먹선 2판」, then 「새 판 3판 있음」 with 「새 판으로
 * 다시」, or 「찾을 수 없음」 with 「다시 찾기」 and 「다른 화풍 고르기」. 화풍 없는 에셋 says 「화풍 없음」.
 */
export function StyleAssetLine({ root, name, view, onReload, onAsk }: {
  root: string
  name: string
  view: DesignRedrawView | null
  onReload: () => void
  onAsk: (ask: RestyleAsk) => void
}): React.JSX.Element {
  const style = view?.style ?? null
  const [choosing, setChoosing] = useState<{ id: string; options: { styleId: string; version: number; name: string; image: string | null }[]; error: string | null } | null>(null)
  const openChoices = async (): Promise<void> => {
    setChoosing({ id: '', options: [], error: null })
    const r = await window.aixelStyles.list(root).catch((e: unknown) => ({ ok: false as const, error: errorText(e) }))
    if (!r.ok) return setChoosing({ id: '', options: [], error: r.error })
    const options = await Promise.all(r.value.styles.map(async (s) => {
      const first = s.representativeImages[0]
      const image = first ? await window.aixelStyles.readImage(root, { styleId: s.styleId }, first).then((x) => x.ok ? x.value : null, () => null) : null
      return { styleId: s.styleId, version: s.version, name: s.name, image }
    }))
    setChoosing({ id: options[0] ? `${options[0].styleId}|${options[0].version}` : '', options, error: options.length ? null : '화풍 없음' })
  }
  const chosen = choosing?.options.find((o) => `${o.styleId}|${o.version}` === choosing.id) ?? null
  return (
    <div className="asset-line">
      <span className="asset-name">{name}</span>
      <span className="hint">캐릭터 · 픽셀</span>
      <span className="hint" aria-hidden="true">·</span>
      <span className="strong redraw-asset-style">{style ? `화풍 ${styleWord(style)}` : '화풍 없음'}</span>
      {style?.missing ? (
        <>
          <span className="chip chip-blocked">찾을 수 없음</span>
          <button type="button" className="btn" onClick={onReload}>다시 찾기</button>
          {choosing ? (
            <span className="redraw-choose">
              <select className="redraw-select" aria-label="다른 화풍" value={choosing.id} disabled={!choosing.options.length}
                onChange={(e) => setChoosing({ ...choosing, id: e.currentTarget.value })}>
                {choosing.options.map((o) => <option key={o.styleId} value={`${o.styleId}|${o.version}`}>{o.name} · {o.version}판</option>)}
              </select>
              {choosing.error ? <span className="hint">{choosing.error}</span> : null}
              <button type="button" className="btn" disabled={!chosen} onClick={() => {
                if (!chosen) return
                onAsk({ title: `${chosen.name} ${chosen.version}판으로 다시`, confirm: '이 화풍으로 다시', styleRef: { styleId: chosen.styleId, version: chosen.version },
                  from: style.images[0]?.src ?? null, to: chosen.image, line: `${styleWord(style)} → ${chosen.name} ${chosen.version}판` })
                setChoosing(null)
              }}>고르기</button>
              <button type="button" className="btn" onClick={() => setChoosing(null)}>취소</button>
            </span>
          ) : <button type="button" className="btn" onClick={() => void openChoices()}>다른 화풍 고르기</button>}
        </>
      ) : style?.newer ? (
        <>
          <span className="chip chip-wait">새 판 {style.newer.version}판 있음</span>
          <button type="button" className="btn" onClick={() => onAsk({
            title: `${style.name} ${style.newer!.version}판으로 다시`, confirm: '새 판으로 다시', styleRef: { styleId: style.styleId, version: style.newer!.version },
            from: style.images[0]?.src ?? null, to: style.newer!.image,
            line: [`${style.version}판 → ${style.newer!.version}판`, ...style.newer!.changes].join(' · ')
          })}>새 판으로 다시</button>
        </>
      ) : null}
    </div>
  )
}

/** The confirmation over a dark layer (NewVersion): 시안부터 새로 요청, and what stays with the old 판. */
export function RestyleDialog({ ask, oldVersion, busy, error, onCancel, onConfirm }: {
  ask: RestyleAsk
  oldVersion: string
  busy: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  return (
    <div className="redraw-dialog-layer">
      <section className="card redraw-dialog" role="dialog" aria-modal="true" aria-label={ask.title}>
        <h3>{ask.title}</h3>
        <div className="redraw-dialog-pair">
          {ask.from ? <img src={ask.from} alt="지금 화풍 대표 그림" /> : <span className="redraw-dialog-empty hint">없음</span>}
          <span className="hint" aria-hidden="true">→</span>
          {ask.to ? <img src={ask.to} alt="새 화풍 대표 그림" /> : <span className="redraw-dialog-empty hint">없음</span>}
          <span className="hint">{ask.line}</span>
        </div>
        <p className="strong">시안부터 새로 요청</p>
        <p className="hint">지금 그림은 {oldVersion} 작업으로 남음</p>
        {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
        <div className="redraw-decide">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>취소</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onConfirm}>{ask.confirm}</button>
        </div>
      </section>
    </div>
  )
}
