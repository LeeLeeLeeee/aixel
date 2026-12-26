import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_PREVIEW, STAGE_ATTACHES, STAGE_ATTACH_LABELS, STAGE_SCALES, STAGE_SPEEDS, effectDuration,
  type EffectPreview, type EffectStageHostProps, type EffectStageProps, type StageCompareMode, type StageEffect, type StageMotion,
  type StageCharacter, type StagePass, type StageTileset
} from '../../shared/effectStage'
import { cutAt, effectTimeAt, sceneLength, sceneTimeAt, sceneTiming, sizeText, stepScene, type SceneTiming } from './previewScene'
import { ValueNumber } from './ValueFields'
import { gridColors, useCanvasBackground, type CanvasBackground } from '../editor/canvasDisplay'
import { ro } from '../../shared/korean'
import './effectStage.css'

/** 무대 그림의 크기(px). 배율을 바꿔도 무대 칸 크기는 그대로입니다. */
export const STAGE_W = 640
export const STAGE_H = 320
const GROUND = STAGE_H - 56
const MANNEQUIN = { width: 14, height: 32 }
const DISTANCE = 64
/** 바닥마다 뒤 색과 땅 색. 새 프레임 화면(workspace/effects/EffectFloor.tsx)도 같은 색을 씁니다. */
export const FLOOR_COLORS = { light: ['#e6e6e6', '#cfcfcf'], dark: ['#141414', '#202020'], tileset: ['#262626', '#202020'] } as const

/** 그림 주소들을 불러 둡니다. 다 불러오기 전에는 있는 것만 그립니다. */
function useImages(urls: readonly string[]): Map<string, HTMLImageElement> {
  const [images, setImages] = useState(() => new Map<string, HTMLImageElement>())
  const key = urls.join('\n')
  useEffect(() => {
    let alive = true
    const next = new Map<string, HTMLImageElement>()
    let left = urls.length
    if (!left) setImages(next)
    for (const url of urls) {
      const image = new Image()
      const done = (): void => {
        if (image.naturalWidth) next.set(url, image)
        if (--left === 0 && alive) setImages(new Map(next))
      }
      image.onload = done
      image.onerror = done
      image.src = url
    }
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return images
}

interface Placed {
  attacker: { x: number; height: number }
  target: { x: number; height: number } | null
  anchor: { x: number; y: number }
}

/** 공격자, 대상 발 자리와 붙는 곳(무대 px, 뒤집기 전). */
export function placeScene(preview: EffectPreview, attackerHeight: number, targetHeight: number | null, distance: number): Placed {
  const s = preview.scale
  if (preview.backdrop === 'plain') return { attacker: { x: STAGE_W / 2, height: 0 }, target: null, anchor: { x: STAGE_W / 2, y: STAGE_H / 2 } }
  const span = distance * s
  const ax = Math.round(STAGE_W / 2 - span / 2)
  const tx = ax + span
  const target = targetHeight !== null ? { x: tx, height: targetHeight } : null
  const th = targetHeight ?? attackerHeight
  const front = { x: ax + Math.round(attackerHeight * 0.45 * s), y: GROUND - Math.round(attackerHeight * 0.55 * s) }
  const anchor = preview.attach === 'attacker' ? { x: ax, y: GROUND - Math.round((attackerHeight / 2) * s) }
    : preview.attach === 'feet' ? { x: ax, y: GROUND }
    : preview.attach === 'target' ? { x: tx, y: GROUND - Math.round((th / 2) * s) }
    : preview.attach === 'ground' ? { x: target ? tx : front.x, y: GROUND }
    : target ? { x: tx - Math.round(th * 0.25 * s), y: GROUND - Math.round(th * 0.55 * s) } : front
  return { attacker: { x: ax, height: attackerHeight }, target, anchor }
}

function drawEffect(ctx: CanvasRenderingContext2D, effect: StageEffect, t: number, at: { x: number; y: number }, s: number,
  images: Map<string, HTMLImageElement>, pass: StagePass): void {
  const left = at.x - effect.anchor.x * s
  const top = at.y - effect.anchor.y * s
  if (effect.kind === 'frames') {
    if (pass === 'behind') return
    const cut = cutAt(effect.frames.map((f) => f.durationMs), t, effect.loop ? 'loop' : 'once')
    const image = cut === null ? undefined : images.get(effect.frames[cut].image)
    if (image) ctx.drawImage(image, left, top, effect.width * s, effect.height * s)
    return
  }
  ctx.save()
  ctx.translate(left, top)
  ctx.scale(s, s)
  effect.draw(ctx, t, pass)
  ctx.restore()
}

function drawCharacter(ctx: CanvasRenderingContext2D, motion: StageMotion | null, cut: number, footX: number, s: number, images: Map<string, HTMLImageElement>): void {
  const frame = motion?.frames[cut]
  const image = frame && images.get(frame.image)
  if (motion && image) {
    ctx.drawImage(image, footX - motion.foot.x * s, GROUND - motion.foot.y * s, motion.width * s, motion.height * s)
    return
  }
  // 마네킹: 캐릭터가 없을 때 자리만 보입니다.
  ctx.fillStyle = '#6b6b6b'
  const w = MANNEQUIN.width * s
  const h = MANNEQUIN.height * s
  ctx.fillRect(footX - w / 2, GROUND - h * 0.78, w, h * 0.78)
  ctx.beginPath()
  ctx.arc(footX, GROUND - h * 0.88, w * 0.42, 0, Math.PI * 2)
  ctx.fill()
}

function drawFloor(ctx: CanvasRenderingContext2D, preview: EffectPreview, tile: HTMLImageElement | undefined, quarter: boolean, useCanvasBackdrop: boolean): void {
  const s = preview.scale
  ctx.clearRect(0, 0, STAGE_W, STAGE_H)
  if (!useCanvasBackdrop) {
    ctx.fillStyle = FLOOR_COLORS[preview.floor.kind][0]
    ctx.fillRect(0, 0, STAGE_W, STAGE_H)
  }
  if (preview.floor.kind === 'tileset' && tile) {
    // 타일 그림 한 장을 통째로 되풀이합니다. 쿼터뷰 마름모는 반 칸 아래, 반 칸 옆으로 엇갈려 맞물립니다.
    const w = tile.naturalWidth * s
    const h = tile.naturalHeight * s
    const rowStep = quarter ? h / 2 : h
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, GROUND, STAGE_W, STAGE_H - GROUND)
    ctx.clip()
    for (let row = 0, y = GROUND - (quarter ? h / 2 : 0); y < STAGE_H; row++, y += rowStep) {
      const shift = quarter && row % 2 ? w / 2 : 0
      for (let x = shift - (quarter ? w : 0); x < STAGE_W; x += w) ctx.drawImage(tile, x, y, w, h)
    }
    ctx.restore()
  } else if (useCanvasBackdrop || preview.backdrop === 'character') {
    ctx.fillStyle = FLOOR_COLORS[preview.floor.kind][1]
    ctx.fillRect(0, GROUND, STAGE_W, STAGE_H - GROUND)
  }
}

function drawGrid(ctx: CanvasRenderingContext2D, preview: EffectPreview, tileSize: number, background: CanvasBackground | null, hasGround: boolean): void {
  const step = tileSize * preview.scale
  const groundColor = preview.floor.kind === 'light' ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.14)'
  const skyColor = background ? gridColors(background)[0] : groundColor
  ctx.strokeStyle = skyColor
  if (hasGround && skyColor !== groundColor) {
    const boundary = GROUND / STAGE_H
    const grid = ctx.createLinearGradient(0, 0, 0, STAGE_H)
    grid.addColorStop(0, skyColor)
    grid.addColorStop(boundary, skyColor)
    grid.addColorStop(boundary, groundColor)
    grid.addColorStop(1, groundColor)
    ctx.strokeStyle = grid
  }
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let x = (STAGE_W / 2) % step; x < STAGE_W; x += step) { ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, STAGE_H) }
  for (let y = GROUND % step; y < STAGE_H; y += step) { ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(STAGE_W, Math.round(y) + 0.5) }
  ctx.stroke()
}

function drawCross(ctx: CanvasRenderingContext2D, at: { x: number; y: number }): void {
  ctx.strokeStyle = '#ff5a5a'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(at.x - 6, at.y + 0.5); ctx.lineTo(at.x + 7, at.y + 0.5)
  ctx.moveTo(at.x + 0.5, at.y - 6); ctx.lineTo(at.x + 0.5, at.y + 7)
  ctx.stroke()
}

function Pills<T extends string | number>({ label, values, value, words, onPick, disabled }: {
  label: string; values: readonly T[]; value: T; words: (v: T) => string; onPick: (v: T) => void; disabled?: boolean
}): React.JSX.Element {
  return (
    <div className="fxs-pills" role="group" aria-label={label}>
      <span className="hint">{label} · {words(value)}</span>
      <span className="fxs-pill-row">
        {values.map((v) => (
          <button key={String(v)} type="button" className="pill" aria-pressed={v === value} disabled={disabled} onClick={() => onPick(v)}>{words(v)}</button>
        ))}
      </span>
    </div>
  )
}

const timesWord = (v: number): string => `${v}×`

/**
 * M33b 미리 보기 무대. 캐릭터 동작 위에서 시작 컷에 이펙트를 터뜨리고, 배율·바닥·느리게·컷 넘기기·뒤집기·판 비교를 둡니다.
 * 무대 그림, 재생 줄, 크기 줄은 자리를 잡아 두어 재생하거나 설정을 바꿔도 화면이 밀리지 않습니다.
 */
interface WorkspaceStage {
  time: number
  effectTime?: number
  settings: { open: boolean; toggle(): void }
  comparison?: { mode: StageCompareMode; position: number; opacity: number; onPosition(position: number): void }
  overlay?: (place: { x: number; y: number; scale: number; facing: 'left' | 'right' }) => React.ReactNode
}

/** 무대 그림 위에 얹는 것. `x`, `y`는 붙는 곳(무대 px, 뒤집은 뒤), `centred`는 공격자와 대상이 무대 가운데를 사이에 두고 벌어지는지. */
type StageMark = (place: { x: number; y: number; scale: number; facing: 'left' | 'right'; centred: boolean }) => React.ReactNode

/** W231 이펙트 얹어 보기: 무대와 재생만. 캐릭터, 시작 컷, 붙는 자리는 부르는 쪽이 정합니다. */
interface OverlayStage {
  /** 이펙트가 동작보다 길면 동작도 되풀이합니다. */
  motionLoop: boolean
}

export function EffectStage(props: EffectStageProps & { workspace?: WorkspaceStage; fixedAttachment?: boolean; overlay?: OverlayStage; mark?: StageMark }): React.JSX.Element {
  const background = useCanvasBackground()
  const { effect, preview, onPreview, characters, loadMotion, tilesets, tileSize, compare, caption, workspace } = props
  const distance = props.targetDistance ?? DISTANCE
  const set = useCallback((change: Partial<EffectPreview>) => onPreview({ ...preview, ...change }), [preview, onPreview])

  const [motion, setMotion] = useState<StageMotion | null>(null)
  const [motionWhy, setMotionWhy] = useState<string | null>(null)
  const [targetMotion, setTargetMotion] = useState<StageMotion | null>(null)
  const attackerKey = preview.attacker ? `${preview.attacker.assetId}|${preview.attacker.motion}` : ''
  useEffect(() => {
    let alive = true
    setMotion(null)
    setMotionWhy(null)
    if (preview.attacker) {
      void loadMotion(preview.attacker.assetId, preview.attacker.motion).then((m) => {
        if (!alive) return
        setMotion(m)
        setMotionWhy(m ? null : '동작 읽기 실패 · 모형 표시')
      })
    }
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attackerKey])
  useEffect(() => {
    let alive = true
    setTargetMotion(null)
    const target = characters.find((c) => c.assetId === preview.target)
    if (target?.motions[0]) void loadMotion(target.assetId, target.motions[0].stageId).then((m) => { if (alive) setTargetMotion(m) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview.target, characters])

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [localMode, setMode] = useState<StageCompareMode>(workspace ? 'slide' : 'off')
  const [localPos, setPos] = useState(50)
  const [localAlpha, setAlpha] = useState(50)
  const comparison = workspace?.comparison
  const mode = comparison?.mode ?? localMode
  const pos = comparison?.position ?? localPos
  const alpha = comparison?.opacity ?? localAlpha
  const other = compare?.effect ?? null
  const comparing = mode !== 'off' && other !== null
  const onCharacters = preview.backdrop === 'character'
  const motionDurations = useMemo(() => (onCharacters && motion ? motion.frames.map((f) => f.durationMs) : []), [onCharacters, motion])
  const effectMs = effect ? effectDuration(effect) : 0
  const timing: SceneTiming = useMemo(() => sceneTiming(motionDurations, preview.startCut, effectMs, effect?.loop ?? false,
    effect?.kind === 'frames' ? effect.frames.map((f) => f.durationMs) : [], comparing && other ? {
      effectMs: effectDuration(other), effectLoop: other.loop,
      effectCuts: other.kind === 'frames' ? other.frames.map((f) => f.durationMs) : []
    } : undefined), [motionDurations, preview.startCut, effectMs, effect, comparing, other])
  const length = sceneLength(timing)

  // 재생: 실제 시간을 느리게 재생한 무대 시각으로. 멈추면 그 자리에 남습니다.
  const [playing, setPlaying] = useState(true)
  const [repeat, setRepeat] = useState(true)
  const [sceneMs, setSceneMs] = useState(0)
  const clock = useRef({ startReal: 0, startScene: 0, on: false })
  useEffect(() => {
    if (!playing || props.workspace) return
    clock.current = { startReal: performance.now(), startScene: sceneMs, on: true }
    let frame = 0
    const tick = (now: number): void => {
      const { startReal, startScene, on } = clock.current
      if (!on) return
      setSceneMs(sceneTimeAt(now - startReal + startScene / preview.speed, preview.speed, length, repeat))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => {
      clock.current.on = false
      cancelAnimationFrame(frame)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, preview.speed, length, repeat, !!props.workspace])
  const shownMs = Math.min(props.workspace?.time ?? sceneMs, length - 1)
  // 멈춘 뒤 한 컷씩. 재생 중 타이머가 같은 틈에 시각을 덮지 않게 먼저 끕니다.
  const step = (dir: 1 | -1): void => {
    clock.current.on = false
    setPlaying(false)
    setSceneMs((ms) => stepScene(timing, Math.min(ms, length - 1), dir))
  }

  const floor = preview.floor
  const tileset = floor.kind === 'tileset' ? tilesets.find((t) => t.assetId === floor.assetId) : undefined
  const urls = useMemo(() => {
    const list: string[] = []
    for (const m of [motion, targetMotion]) if (m) list.push(...m.frames.map((f) => f.image))
    for (const e of [effect, other]) if (e?.kind === 'frames') list.push(...e.frames.map((f) => f.image))
    if (tileset) list.push(tileset.tile)
    return list
  }, [motion, targetMotion, effect, other, tileset])
  const images = useImages(urls)

  const attackerHeight = onCharacters && motion ? motion.heightCells : MANNEQUIN.height
  const placed = placeScene(preview, attackerHeight, onCharacters && preview.target ? targetMotion?.heightCells ?? MANNEQUIN.height : null, distance)
  const motionCut = motionDurations.length ? cutAt(motionDurations, shownMs, props.overlay?.motionLoop ? 'loop' : 'hold') : null
  const effectT = props.workspace?.effectTime ?? effectTimeAt(timing, shownMs)
  const effectCut = effect?.kind === 'frames' && effectT !== null ? cutAt(effect.frames.map((f) => f.durationMs), effectT, effect.loop ? 'loop' : 'once') : null

  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const s = preview.scale
    ctx.imageSmoothingEnabled = false
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    const tile = tileset ? images.get(tileset.tile) : undefined
    const workspaceBackground = props.workspace ? background : null
    drawFloor(ctx, preview, tile, tileset?.quarter ?? false, workspaceBackground !== null)
    if (preview.grid) drawGrid(ctx, preview, tileSize, workspaceBackground, !!workspaceBackground || !!tile || preview.backdrop === 'character')
    const mirror = (): void => { if (preview.facing === 'left') ctx.setTransform(-1, 0, 0, 1, STAGE_W, 0) }
    mirror()
    const effectAt = (e: StageEffect, time: number | null, clip: [number, number] | null, opacity: number, pass: StagePass): void => {
      if (time === null) return
      ctx.save()
      if (clip) {
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.beginPath()
        ctx.rect(clip[0], 0, clip[1] - clip[0], STAGE_H)
        ctx.clip()
        mirror()
      }
      ctx.globalAlpha = opacity
      drawEffect(ctx, e, time, placed.anchor, s, images, pass)
      ctx.restore()
    }
    const line = Math.round((pos / 100) * STAGE_W)
    // 값 층의 「캐릭터 뒤」(순서 0 미만)는 캐릭터 아래, 나머지는 위에 그립니다.
    const effects = (pass: StagePass): void => {
      if (comparing && other) {
        const otherT = props.workspace?.effectTime ?? effectTimeAt(timing, shownMs, 'compare')
        if (mode === 'slide') {
          effectAt(other, otherT, [0, line], 1, pass)
          if (effect) effectAt(effect, effectT, [line, STAGE_W], 1, pass)
        } else {
          effectAt(other, otherT, null, 1, pass)
          if (effect) effectAt(effect, effectT, null, alpha / 100, pass)
        }
      } else if (effect) {
        effectAt(effect, effectT, null, 1, pass)
      }
    }
    effects('behind')
    if (onCharacters) {
      ctx.save()
      ctx.globalAlpha = preview.characterOpacity
      if (placed.target) drawCharacter(ctx, targetMotion, 0, placed.target.x, s, images)
      drawCharacter(ctx, motion, motionCut ?? 0, placed.attacker.x, s, images)
      ctx.restore()
    }
    effects('front')
    if (preview.cross) drawCross(ctx, placed.anchor)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
  })

  // 글
  const attacker = characters.find((c) => c.assetId === preview.attacker?.assetId) ?? null
  const cutCount = motion?.frames.length ?? 0
  const size = effect ? sizeText({ width: effect.width, height: effect.height }, onCharacters && motion ? motion.heightCells : null) : null
  const where = [
    motionCut !== null ? `동작 컷 ${motionCut + 1}` : null,
    effect?.kind === 'frames' ? (effectCut !== null ? `이펙트 컷 ${effectCut + 1}` : '이펙트 없음') : null,
    `${Math.round(shownMs)} / ${Math.round(length)}ms`
  ].filter(Boolean).join(' · ')
  const compareLabel = compare?.choices.find((c) => c.key === compare.picked)?.label ?? null
  const compareText = !compare ? '' : mode === 'off' ? '비교 끔 · 지금 판'
    : !compare.picked ? '고른 판 없음' : !other ? `${compareLabel} 불러오는 중`
    : mode === 'slide' ? `왼쪽 · ${compareLabel} ↔ 오른쪽 · 지금 판` : `위 · 지금 판 · 아래 · ${compareLabel}`

  const pickAttacker = (assetId: string): void => {
    const c = characters.find((x) => x.assetId === assetId)
    set({ attacker: c?.motions[0] ? { assetId: c.assetId, motion: c.motions[0].stageId } : null, startCut: 1 })
  }

  const sceneFields = <>
    <Pills label="바탕" values={['character', 'plain'] as const} value={preview.backdrop} words={(v) => (v === 'character' ? '캐릭터 위' : '원본 크기')}
      onPick={(v) => set({ backdrop: v })} />
    <Pills label="바닥" values={['tileset', 'light', 'dark'] as const} value={floor.kind}
      words={(v) => (v === 'tileset' ? '타일셋' : v === 'light' ? '밝게' : '어둡게')}
      onPick={(v) => set({ floor: v === 'tileset' ? (tilesets[0] ? { kind: 'tileset', assetId: tilesets[0].assetId } : floor) : { kind: v } })} />
    <select className="input input-sm" aria-label="타일셋" disabled={floor.kind !== 'tileset'} value={tileset?.assetId ?? ''}
      onChange={(e) => set({ floor: { kind: 'tileset', assetId: e.target.value } })}>
      {tilesets.length ? tilesets.map((t) => <option key={t.assetId} value={t.assetId}>{t.name}</option>) : <option value="">타일셋 에셋 없음</option>}
    </select>
    <label className="fxs-field"><span className="hint">공격자</span>
      <select className="input input-sm" aria-label="공격자" disabled={!onCharacters} value={preview.attacker?.assetId ?? ''} onChange={(e) => pickAttacker(e.target.value)}>
        <option value="">모형</option>
        {characters.map((c) => <option key={c.assetId} value={c.assetId}>{c.name}</option>)}
      </select>
    </label>
    <div className="fxs-two">
      <label className="fxs-field"><span className="hint">동작</span>
        <select className="input input-sm" aria-label="동작" disabled={!onCharacters || !attacker} value={preview.attacker?.motion ?? ''}
          onChange={(e) => preview.attacker && set({ attacker: { assetId: preview.attacker.assetId, motion: e.target.value }, startCut: 1 })}>
          {attacker ? attacker.motions.map((m) => <option key={m.stageId} value={m.stageId}>{m.name}</option>) : <option value="">없음</option>}
        </select>
      </label>
      {workspace ? null : <label className="fxs-field"><span className="hint">시작 컷</span>
        <select className="input input-sm" aria-label="시작 컷" disabled={!onCharacters || cutCount === 0} value={preview.startCut}
          onChange={(e) => set({ startCut: Number(e.target.value) })}>
          {(cutCount ? Array.from({ length: cutCount }, (_, i) => i + 1) : [preview.startCut]).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>}
    </div>
    {!props.fixedAttachment ? <label className="fxs-field"><span className="hint">붙는 곳</span>
      <select className="input input-sm" aria-label="붙는 곳" disabled={!onCharacters} value={preview.attach} onChange={(e) => set({ attach: e.target.value as EffectPreview['attach'] })}>
        {STAGE_ATTACHES.map((a) => <option key={a} value={a}>{STAGE_ATTACH_LABELS[a]}</option>)}
      </select>
    </label> : null}
    <label className="fxs-field"><span className="hint">대상</span>
      <select className="input input-sm" aria-label="대상" disabled={!onCharacters} value={preview.target ?? ''} onChange={(e) => set({ target: e.target.value || null })}>
        <option value="">없음</option>
        {characters.map((c) => <option key={c.assetId} value={c.assetId}>{c.name}</option>)}
      </select>
    </label>
    <Pills label="보는 쪽" values={['right', 'left'] as const} value={preview.facing} words={(v) => (v === 'right' ? '오른쪽' : '왼쪽')}
      onPick={(v) => set({ facing: v })} />
    <p className="hint">미리 보기 전용 · 에셋에 저장 · 왼쪽은 캐릭터와 이펙트 반전</p>
    <p className="hint why-slot">{motionWhy ?? (characters.length ? '' : '동작이 있는 캐릭터 없음 · 모형 표시')}</p>
  </>
  const overlays = <>
    <span className="hint">겹쳐 그리기</span>
    <button type="button" className="pill" aria-pressed={preview.grid} onClick={() => set({ grid: !preview.grid })}>격자 {preview.grid ? '켬' : '끔'}</button>
    <button type="button" className="pill" aria-pressed={preview.cross} onClick={() => set({ cross: !preview.cross })}>붙는 점 {preview.cross ? '켬' : '끔'}</button>
  </>
  const gridNote = <p className="hint">타일 격자 {tileSize}×{tileSize} · 십자 · {props.fixedAttachment ? '붙는 점' : '붙는 곳'}</p>
  const canvasBox = (
    <div className="fxs-canvas-box">
      <div className="fxs-canvas-fit">
        <canvas ref={canvas} width={STAGE_W} height={STAGE_H} className="fxs-canvas" data-testid="effect-stage-canvas"
          aria-label={effect ? '이펙트 미리 보기' : '이펙트 없음'} />
        {props.workspace?.overlay?.({
          x: preview.facing === 'left' ? STAGE_W - placed.anchor.x : placed.anchor.x,
          y: placed.anchor.y, scale: preview.scale, facing: preview.facing
        })}
        {props.mark?.({
          x: preview.facing === 'left' ? STAGE_W - placed.anchor.x : placed.anchor.x,
          y: placed.anchor.y, scale: preview.scale, facing: preview.facing, centred: preview.backdrop !== 'plain'
        })}
        {comparing && mode === 'slide' ? <>
          <div className="fxs-divider" style={{ left: `${pos}%` }} aria-hidden="true" />
          {comparison ? <input type="range" className="d4-compare-divider" aria-label="비교 경계" aria-valuetext={`${pos}%`}
            min={0} max={100} value={pos} onChange={(event) => comparison.onPosition(event.currentTarget.valueAsNumber)} /> : null}
        </> : null}
        <span className="chip chip-wait fxs-tag fxs-tag-left" style={{ visibility: comparing ? 'visible' : 'hidden' }}>{compareLabel ?? '판'}</span>
        <span className="chip chip-wait fxs-tag fxs-tag-right" style={{ visibility: comparing ? 'visible' : 'hidden' }}>지금</span>
        {!effect ? <span className="fxs-empty hint">이펙트 없음</span> : null}
      </div>
    </div>
  )
  const playControls = <>
    <p data-avoid className="hint fxs-caption" data-testid="fxs-caption">{caption ? caption(shownMs, effectT) : ''}</p>
    <div data-avoid className="fxs-play">
      <button type="button" className="btn btn-sm fxs-play-btn" onClick={() => { if (playing) clock.current.on = false; setPlaying(!playing) }}>{playing ? '멈춤' : '재생'}</button>
      <button type="button" className="btn btn-sm" onClick={() => step(-1)}>◀ 컷</button>
      <button type="button" className="btn btn-sm" onClick={() => step(1)}>컷 ▶</button>
      <input type="range" aria-label="시간" min={0} max={Math.max(0, Math.round(length) - 1)} value={Math.round(shownMs)}
        onChange={(e) => { clock.current.on = false; setPlaying(false); setSceneMs(e.currentTarget.valueAsNumber) }} />
    </div>
    <p data-avoid className="fxs-where" data-testid="fxs-where">{where}</p>
  </>
  const strip = (
    <div className="fxs-strip" aria-label="동작 컷">
      {onCharacters && motion ? motion.frames.map((f, i) => (
        <button key={i} type="button" className="fxs-strip-cut" aria-pressed={i + 1 === preview.startCut} onClick={() => set({ startCut: i + 1 })} title={`시작 컷을 ${i + 1}${ro(i + 1)}`}>
          <img src={f.image} alt={`동작 컷 ${i + 1}`} />
          <span className={i + 1 === preview.startCut || i === motionCut ? 'strong' : 'hint'}>
            {[String(i + 1), i + 1 === preview.startCut ? '시작' : null, i === motionCut ? '지금' : null].filter(Boolean).join(' · ')}
          </span>
        </button>
      )) : <span className="hint">{onCharacters ? '동작 컷 없음' : '이펙트 원본 크기'}</span>}
    </div>
  )
  const viewRow = (
    <div className="fxs-row">
      <Pills label="속도" values={STAGE_SPEEDS} value={preview.speed} words={timesWord} onPick={(v) => set({ speed: v, timelineSpeed: undefined })} />
      <Pills label="배율" values={STAGE_SCALES} value={preview.scale} words={timesWord} onPick={(v) => set({ scale: v })} />
      <Pills label="반복" values={['on', 'off'] as const} value={repeat ? 'on' : 'off'} words={(v) => (v === 'on' ? '켬' : '끔')}
        onPick={(v) => { setRepeat(v === 'on'); if (v === 'on') setPlaying(true) }} />
    </div>
  )
  const compared = compare?.choices.findIndex(({ key }) => key === compare.picked) ?? -1
  const comparePick = compare ? <>
    {workspace && compare.choices.length > 1 ? <>
      <button type="button" className="ws-btn" disabled={compared <= 0} onClick={() => compare.onPick(compare.choices[compared - 1].key)}>이전 비교</button>
      <button type="button" className="ws-btn" disabled={compared >= compare.choices.length - 1}
        onClick={() => compare.onPick(compare.choices[compared + 1].key)}>다음 비교</button>
    </> : null}
    <label className="fxs-field"><span className="hint">견줄 것</span>
      <select className="input input-sm" aria-label="견줄 판" value={compare.picked ?? ''} onChange={(e) => compare.onPick(e.target.value || null)}>
        <option value="">고르지 않음</option>
        {compare.choices.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
      </select>
    </label>
    <Pills label="보기" values={['off', 'slide', 'overlay'] as const} value={mode}
      words={(v) => (v === 'off' ? '끔' : v === 'slide' ? '밀어 보기' : '겹쳐 보기')} onPick={setMode} />
    <label className="fxs-field"><span className="hint">가운데 선 · {pos}%</span>
      <input type="range" min={0} max={100} value={pos} aria-label="가운데 선" onChange={(e) => { setPos(e.currentTarget.valueAsNumber); setMode('slide') }} />
    </label>
    <label className="fxs-field"><span className="hint">투명도 · {alpha}%</span>
      <input type="range" min={0} max={100} value={alpha} aria-label="투명도" onChange={(e) => { setAlpha(e.currentTarget.valueAsNumber); setMode('overlay') }} />
    </label>
  </> : null
  const sizeCard = (
    <div className="card">
      <h3>크기</h3>
      <p className="fxs-size" data-testid="fxs-size">{size?.line ?? '이펙트 없음'}</p>
      <p className="hint fxs-notice">
        {size?.notice ? <><span className="chip chip-changed">알림</span> {size.notice} · 보내기 가능</> : ''}
      </p>
    </div>
  )

  if (props.workspace) return <section className="effect-stage d4-stage" aria-label="미리 보기 무대">
    {canvasBox}
    <div className="d4-stage-options">
      <button type="button" className="ws-btn" aria-expanded={props.workspace.settings.open} onClick={props.workspace.settings.toggle}>장면 설정</button>
      {compare && !comparison ? <div className="fxs-compare-row" aria-label="판 비교">{comparePick}</div> : null}
      {props.workspace.settings.open ? <div className="card d4-stage-settings">
        <Pills label="배율" values={STAGE_SCALES} value={preview.scale} words={timesWord} onPick={(v) => set({ scale: v })} />
        <ValueNumber label="캐릭터 투명도" unit="%" value={100 - Math.round(preview.characterOpacity * 100)}
          min={0} max={100} step={1} onValue={(value) => set({ characterOpacity: (100 - Math.round(value)) / 100 })} />
        <div className="fxs-scene">{sceneFields}</div>
        {onCharacters && motion ? <><p className="hint">시작 컷</p>{strip}</> : null}
      </div> : null}
    </div>
  </section>

  if (props.overlay) return <section className="effect-stage fxs-narrow" aria-label="미리 보기 무대">
    <div className="fxs-middle">
      {canvasBox}
      {playControls}
      <div className="fxs-row">
        {viewRow}
        <Pills label="바닥" values={['light', 'dark'] as const} value={floor.kind === 'light' ? 'light' : 'dark'} words={(v) => (v === 'light' ? '밝게' : '어둡게')}
          onPick={(v) => set({ floor: { kind: v } })} />
        <Pills label="보는 쪽" values={['right', 'left'] as const} value={preview.facing} words={(v) => (v === 'right' ? '오른쪽' : '왼쪽')}
          onPick={(v) => set({ facing: v })} />
      </div>
    </div>
  </section>

  if (props.compact) {
    // M45 좁은 칸(값 편집기, 레이어 이펙트): 무대와 재생만 펼치고, 장면·속도·배율·크기는 무대 위에 여는 칸으로. 지금 값은 한 줄 글로.
    const summary = [
      onCharacters ? `캐릭터 위 · ${attacker?.name ?? '모형'}${props.fixedAttachment ? '' : ` · ${STAGE_ATTACH_LABELS[preview.attach]}`}` : '원본 크기',
      `속도 ${preview.speed}× · 배율 ${preview.scale}× · 반복 ${repeat ? '켬' : '끔'}`,
      size?.line ?? null, size?.notice ? `알림: ${size.notice}` : null
    ].filter(Boolean).join(' · ')
    return (
      <section className="effect-stage fxs-narrow fxs-compact" aria-label="미리 보기 무대">
        <div className="fxs-middle">
          <div className="fxs-head">
            <span className="strong">무대</span>
            <span className="fxs-pill-row">
              {overlays}
              <button type="button" className="btn btn-sm" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(!settingsOpen)}>
                {settingsOpen ? '설정 닫기' : '장면·보기 설정'}
              </button>
            </span>
          </div>
          {canvasBox}
          {playControls}
          <p className="hint fxs-summary" data-testid="fxs-summary" title={summary}>{summary}</p>
          {compare ? <div className="fxs-compare-row" aria-label="판 비교">{comparePick}</div> : null}
          {settingsOpen ? <div className="card fxs-settings" role="group" aria-label="장면·보기 설정">
            {viewRow}
            {strip}
            <div className="fxs-scene">{sceneFields}</div>
            {gridNote}
            {compare ? <p className="hint" data-testid="stage-compare-text">{compareText}</p> : null}
          </div> : null}
        </div>
      </section>
    )
  }

  return (
    <section className={props.narrow ? 'effect-stage fxs-narrow' : 'effect-stage'} aria-label="미리 보기 무대">
      <div className="card fxs-scene">
        <h3>장면</h3>
        {sceneFields}
      </div>

      <div className="fxs-middle">
        <div className="fxs-head">
          <span className="strong">무대</span>
          <span className="fxs-pill-row">{overlays}</span>
        </div>
        {gridNote}
        {canvasBox}
        {playControls}
        {strip}
        {viewRow}
      </div>

      <div className="fxs-side">
        {compare ? (
          <div className="card">
            <h3>판 비교</h3>
            {comparePick}
            <p className="hint why-slot" data-testid="stage-compare-text">{compareText}</p>
          </div>
        ) : null}
        {sizeCard}
      </div>
    </section>
  )
}

/** 에셋 하나에 붙은 무대: `preview.json`, 캐릭터, 타일셋을 읽어 `EffectStage`를 그립니다. */
export function EffectStageHost(props: EffectStageHostProps & { workspace?: WorkspaceStage; fixedAttachment?: boolean; mark?: StageMark }): React.JSX.Element {
  const { root, assetId } = props
  const api = window.aixelEffectStage
  const [own, setOwn] = useState<EffectPreview | null>(null)
  const [scene, setScene] = useState<{ characters: StageCharacter[]; tilesets: StageTileset[]; tileSize: number } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void api.scene(root, assetId).then((r) => {
      if (!alive) return
      if (r.ok) setScene(r.value)
      else setProblem(r.error)
    })
    if (!props.preview) void api.readPreview(root, assetId).then((r) => { if (alive) setOwn(r.ok ? r.value : { ...DEFAULT_PREVIEW }) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, assetId])
  const preview = props.preview ?? own
  const onPreview = (next: EffectPreview): void => {
    if (props.onPreview) return props.onPreview(next)
    setOwn(next)
    void api.savePreview(root, assetId, next).then((r) => { if (!r.ok) setProblem(r.error) })
  }
  const loadMotion = useCallback(async (character: string, stageId: string) => {
    const r = await api.motion(root, character, stageId)
    return r.ok ? r.value : null
  }, [api, root])
  if (!preview || !scene) {
    return <section className="effect-stage effect-stage-loading" aria-label="미리 보기 무대"><p className="hint">{problem ?? '무대를 준비하는 중'}</p></section>
  }
  return (
    <>
      <EffectStage effect={props.effect} preview={preview} onPreview={onPreview} characters={scene.characters} loadMotion={loadMotion}
        tilesets={scene.tilesets} tileSize={scene.tileSize} compare={props.compare} caption={props.caption} targetDistance={props.targetDistance}
        narrow={props.narrow} compact={props.compact} workspace={props.workspace} fixedAttachment={props.fixedAttachment} mark={props.mark} />
      {problem ? <p className="hint">{problem}</p> : null}
    </>
  )
}
