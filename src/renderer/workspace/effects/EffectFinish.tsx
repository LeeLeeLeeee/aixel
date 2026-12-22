import { useEffect, useState, type ComponentProps, type CSSProperties } from 'react'
import type { StageMotion } from '../../../shared/effectStage'
import type { KindFinish } from '../../../shared/kinds'
import type { CellPoint } from '../../../shared/stages'
import { loadImage, pixels } from '../../common/images'
import { ValueNumber } from '../../effects/ValueFields'
import { clamp, DragHandle } from '../../scene/DragHandle'
import { EffectPreviewCanvas } from './EffectWorkspaceCanvas'
import '../assets/stageWorkspace.css'
import '../assets/finishDirect.css'
import './effectFinish.css'

export type EffectFinishValue = Extract<KindFinish, { kind: 'effect' }>
/** Where a hit lands on the character: a little above the middle of its height. */
const HIT_HEIGHT = 0.45
/** The side of the square the character is shown in, in screen pixels. */
const HIT_BOX = 240

/** 마무리 of a drawn effect: the cut with its 기준점 to drag, and the effect laid on a character's hit spot by that point. */
export function EffectFinishCanvas({ preview, finish, why, character, characterName, onAnchor }: {
  preview: Omit<ComponentProps<typeof EffectPreviewCanvas>, 'mark' | 'beside'>
  finish: EffectFinishValue
  /** Why the values cannot be changed now, or null. */
  why: string | null
  character: StageMotion | null
  characterName: string | null
  onAnchor: (at: CellPoint) => void
}): React.JSX.Element {
  const { zoom, flip = false, current, frames: { width, height } } = preview
  const [drag, setDrag] = useState<{ base: EffectFinishValue; at: CellPoint; held: boolean } | null>(null)
  // The dropped point stays put until the save answers.
  useEffect(() => { if (!why) setDrag(null) }, [why])
  const at = drag?.base === finish ? drag.at : finish.anchor
  const move = (x: number, y: number): CellPoint => ({ x: clamp(Math.round(x), 0, width), y: clamp(Math.round(y), 0, height) })
  const place = (next: CellPoint): void => {
    if (next.x === finish.anchor.x && next.y === finish.anchor.y) return setDrag(null)
    setDrag({ base: finish, at: next, held: false })
    onAnchor(next)
  }
  // 보는 쪽 · 왼쪽 shows the picture mirrored, and the point with it.
  const position: CSSProperties = { left: (flip ? width - at.x : at.x) * zoom, top: at.y * zoom }
  // The click surface is beside the handle, not around it: letting go after Esc is not a click on the picture.
  const mark = <>
    <div className="fxf-mark" style={why ? undefined : { cursor: 'crosshair' }} onClick={(event) => {
      if (why) return
      const bounds = event.currentTarget.getBoundingClientRect()
      const x = (event.clientX - bounds.left) / zoom
      place(move(flip ? width - x : x, (event.clientY - bounds.top) / zoom))
    }} />
    {drag?.held ? <><i className="fxf-guide fxf-guide-x" style={{ top: position.top }} /><i className="fxf-guide fxf-guide-y" style={{ left: position.left }} /></> : null}
    <DragHandle className="f3-handle f3-mark-anchor fxf-anchor" aria-label="기준점 끌기" title="기준점" style={position} aria-disabled={!!why}
      start={() => why ? null : (dx, dy, commit, keyboard) => {
        const scale = keyboard ? 1 : 1 / zoom
        const next = move(finish.anchor.x + (flip ? -dx : dx) * scale, finish.anchor.y + dy * scale)
        if (commit) place(next)
        else setDrag({ base: finish, at: next, held: true })
      }} cancel={() => setDrag(null)}>+<span className="fd-tag">기준점 {at.x}, {at.y}</span></DragHandle>
  </>
  return <EffectPreviewCanvas {...preview} mark={mark} beside={character
    ? <HitPreview character={character} name={characterName} src={current.preview} width={width} height={height} anchor={at} flip={flip} /> : null} />
}

function HitPreview({ character, name, src, width, height, anchor, flip }: {
  character: StageMotion; name: string | null; src: string; width: number; height: number; anchor: CellPoint; flip: boolean
}): React.JSX.Element {
  const body = character.frames[0]?.image
  const [top, setTop] = useState<{ body: string; y: number } | null>(null)
  useEffect(() => {
    if (!body) return
    let live = true
    void loadImage(body).then((image) => {
      const { data, width: w } = pixels(image)
      let first = 0
      while (first < data.length && data[first + 3] === 0) first += 4
      if (live) setTop({ body, y: first < data.length ? Math.floor(first / 4 / w) : 0 })
    }, () => undefined)
    return () => { live = false }
  }, [body])
  const { foot } = character
  const head = top?.body === body ? top.y : 0
  const hit = { x: foot.x, y: head + (foot.y - head) * HIT_HEIGHT }
  // Everything the effect covers around the character, at the largest whole zoom that fits the box.
  const left = Math.min(0, hit.x - anchor.x), above = Math.min(0, hit.y - anchor.y)
  const wide = Math.max(character.width, hit.x - anchor.x + width) - left
  const tall = Math.max(character.height, hit.y - anchor.y + height) - above
  const zoom = Math.max(1, Math.floor(Math.min(HIT_BOX / wide, HIT_BOX / tall)))
  const percent = (value: number, of: number): string => `${100 * value / of}%`
  return <figure className="fxf-hit" aria-label="맞은 자리에서 보기">
    <div className="fxf-hit-box" style={{ width: HIT_BOX, height: HIT_BOX, transform: flip ? 'scaleX(-1)' : undefined }}>
    <div className="fxf-person" style={{ width: character.width * zoom, height: character.height * zoom,
      left: (HIT_BOX - wide * zoom) / 2 - left * zoom, top: (HIT_BOX - tall * zoom) / 2 - above * zoom }}>
      <img src={body} alt={name ?? '캐릭터'} draggable={false} />
      <img src={src} alt="맞은 자리의 이펙트" draggable={false} style={{
        left: percent(hit.x - anchor.x, character.width), top: percent(hit.y - anchor.y, character.height),
        width: percent(width, character.width), height: percent(height, character.height)
      }} />
      <i style={{ left: percent(hit.x, character.width), top: percent(hit.y, character.height) }} />
    </div>
    </div>
    <figcaption>기준점을 맞은 자리에 맞춘 모습{name ? ` · ${name}` : ''}</figcaption>
  </figure>
}

export function EffectFinishFields({ width, height, finish, why, onFinish }: {
  width: number; height: number; finish: EffectFinishValue; why: string | null; onFinish: (next: EffectFinishValue) => void
}): React.JSX.Element {
  const { anchor, loop } = finish
  return <section className="f3-kind-properties" aria-label="이펙트 속성">
    <h2>기준점</h2>
    <fieldset className="fd-fields" aria-label="기준점" disabled={!!why}>
      <ValueNumber key={`x${anchor.x}`} label="x" value={anchor.x} min={0} max={width} step={1} slider={false}
        onValue={(x) => onFinish({ ...finish, anchor: { ...anchor, x: Math.round(x) } })} />
      <ValueNumber key={`y${anchor.y}`} label="y" value={anchor.y} min={0} max={height} step={1} slider={false}
        onValue={(y) => onFinish({ ...finish, anchor: { ...anchor, y: Math.round(y) } })} />
    </fieldset>
    <dl className="f3-properties-values">
      <div><dt>그림판 크기</dt><dd>{width}×{height}px</dd></div>
      <div><dt>반복</dt><dd>{loop ? '반복' : '한 번'}</dd></div>
    </dl>
  </section>
}

/** 시간표의 「반복」 줄: the arrow from the last cut back to the first, or a stop after the last one. */
export function LoopSwitch({ loop, disabled, onLoop }: { loop: boolean; disabled: boolean; onLoop: () => void }): React.JSX.Element {
  return <button type="button" className="fxf-loop-switch" role="switch" aria-checked={loop} aria-label="반복" disabled={disabled} onClick={onLoop}>
    <strong>{loop ? '반복' : '한 번'}</strong>
  </button>
}

export function loopCells(cutIds: string[], loop: boolean): Record<string, React.ReactNode> {
  return Object.fromEntries(cutIds.map((id, index) => [id, <span key={id} className="fxf-loop" data-loop={loop || undefined}
    data-first={index === 0 || undefined} data-last={index === cutIds.length - 1 || undefined}>
    {loop ? index === 0 ? '◀ 처음으로' : null : index === cutIds.length - 1 ? '끝' : null}
  </span>]))
}
