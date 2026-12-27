import { useEffect, useState, type ComponentProps, type CSSProperties } from 'react'
import type { StageMotion } from '../../../shared/effectStage'
import type { KindFinish } from '../../../shared/kinds'
import type { CellPoint } from '../../../shared/stages'
import { loadImage, pixels } from '../../common/images'
import { clamp, DragHandle } from '../../scene/DragHandle'
import type { GameScene } from '../../../shared/gameScene'
import { heroLabel, SceneMenu, type useGameScene } from '../../library/GameScene'
import { SceneBackdrop } from '../../library/direct/SceneBackdrop'
import { EffectFloor } from './EffectFloor'
import { EffectPreviewCanvas } from './EffectWorkspaceCanvas'
import { HandleTags } from './HandleTags'
import '../assets/stageWorkspace.css'
import '../assets/finishDirect.css'
import './effectFinish.css'

export type EffectFinishValue = Extract<KindFinish, { kind: 'effect' }>
/** Where a hit lands on the character: a little above the middle of its height. */
const HIT_HEIGHT = 0.45
/** The side of the square the character is shown in, in screen pixels. */
const HIT_BOX = 240

/** 마무리 of a drawn effect: the cut with its 기준점 to drag, and the effect laid on a character's hit spot by that point. */
export function EffectFinishCanvas({ preview, floor, scene, inScene, hit, showHero, onBoard, finish, locked, character, characterName, onAnchor }: {
  preview: Omit<ComponentProps<typeof EffectPreviewCanvas>, 'mark' | 'beside'>
  floor: Pick<ComponentProps<typeof EffectFloor>, 'floor' | 'tileset' | 'onArea'>
  scene: ReturnType<typeof useGameScene>
  inScene: boolean
  hit: boolean
  showHero: boolean
  onBoard: (board: boolean) => void
  finish: EffectFinishValue
  locked: boolean
  character: StageMotion | null
  characterName: string | null
  onAnchor: (at: CellPoint, byKey: boolean) => void
}): React.JSX.Element {
  const { zoom, flip = false, current, frames: { width, height } } = preview
  const [drag, setDrag] = useState<{ base: EffectFinishValue; at: CellPoint } | null>(null)
  const at = drag?.base === finish ? drag.at : finish.anchor
  const move = (x: number, y: number): CellPoint => ({ x: clamp(Math.round(x), 0, width), y: clamp(Math.round(y), 0, height) })
  const place = (next: CellPoint, byKey = false): void => {
    setDrag(null)
    onAnchor(next, byKey)
  }
  // 보는 쪽 · 왼쪽 shows the picture mirrored, and the point with it.
  const position: CSSProperties = { left: (flip ? width - at.x : at.x) * zoom, top: at.y * zoom }
  // The click surface is beside the handle, not around it: letting go after Esc is not a click on the picture.
  const mark = <>
    <div data-picture className="fxf-mark" style={locked ? undefined : { cursor: 'crosshair' }} onClick={(event) => {
      if (locked) return
      const bounds = event.currentTarget.getBoundingClientRect()
      const x = (event.clientX - bounds.left) / zoom
      place(move(flip ? width - x : x, (event.clientY - bounds.top) / zoom))
    }} />
    {drag ? <><i className="fxf-guide fxf-guide-x" style={{ top: position.top }} /><i className="fxf-guide fxf-guide-y" style={{ left: position.left }} /></> : null}
    <DragHandle data-handle="anchor" className="f3-handle f3-mark-anchor fxf-anchor" aria-label="기준점 끌기" title="기준점" style={position} aria-disabled={locked}
      start={() => locked ? null : (dx, dy, commit, keyboard) => {
        const scale = keyboard ? 1 : 1 / zoom
        const next = move(finish.anchor.x + (flip ? -dx : dx) * scale, finish.anchor.y + dy * scale)
        if (commit) place(next, keyboard)
        else setDrag({ base: finish, at: next })
      }} cancel={() => setDrag(null)}>+</DragHandle>
  </>
  const groundY = at.y + (hit ? Math.round(scene.scene.snapshot.height * (1 - HIT_HEIGHT)) : 0)
  const anchor = inScene ? { x: hit ? at.x : width / 2 - 54, y: groundY } : at
  const hero = scene.scene.pictures.hero
  const target = character ? { ...character, body: character.frames[0]?.image } : hero && {
    ...hero, body: hero.src, foot: { x: hero.width / 2, y: hero.height }
  }
  return <EffectFloor {...floor} zoom={zoom} groundY={groundY} heroX={hit ? flip ? width - at.x : at.x : undefined} scene={inScene ? scene.scene : undefined} hero={showHero}>
    <EffectPreviewCanvas {...preview} frames={{ ...preview.frames, anchor }} mark={mark} beside={<>
      {!inScene && target ? <HitPreview character={target} name={characterName ?? heroLabel(scene.scene)} src={current.preview} width={width} height={height} anchor={at} flip={flip} /> : null}
      <HandleTags of="anchor" first={['anchor']} held={drag ? 'anchor' : null} disabled={locked} tags={[{ key: 'anchor', label: '기준점', numbers: [
        { name: 'X', value: at.x, min: 0, max: width, save: (x) => place({ ...at, x: Math.round(x) }) },
        { name: 'Y', value: at.y, min: 0, max: height, save: (y) => place({ ...at, y: Math.round(y) }) }
      ] }]} />
    </>} />
    {scene.snapshot && <div className="fx-choice fxf-modes">
      <button type="button" aria-pressed={inScene} onClick={() => onBoard(false)}>장면에서 보기</button>
      <button type="button" aria-pressed={!inScene} onClick={() => onBoard(true)}>그림판</button>
    </div>}
    {inScene && <SceneMenu state={scene} busy={locked} sun={false} />}
  </EffectFloor>
}

function HitPreview({ character, name, src, width, height, anchor, flip }: {
  character: Pick<StageMotion, 'width' | 'height' | 'foot'> & { body: string }; name: string | null; src: string; width: number; height: number; anchor: CellPoint; flip: boolean
}): React.JSX.Element {
  const { body } = character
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
  return <figure data-avoid className="fxf-hit" aria-label="맞은 자리에서 보기">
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

export function EffectFinishFields({ width, height, finish, bottom, preview, scene, hit, onHit, locked, onFit }: {
  hit: boolean; onHit: (hit: boolean) => void
  width: number; height: number; finish: EffectFinishValue; bottom: number; preview?: string; scene?: GameScene; locked: boolean; onFit: () => void
}): React.JSX.Element {
  const { anchor: { y }, loop } = finish
  const gap = bottom - y
  const span = Math.max(48, width + 8, height + 12)
  const ground = span - Math.max(12, height - y)
  const sample = (anchor: number) => <svg viewBox={`0 0 ${span} ${span}`} aria-hidden="true">
    {scene ? <SceneBackdrop scene={scene} W={span} foot={ground} px={1} />
      : <rect y={ground} width={span} height={span - ground} fill="#595959" />}
    <image href={preview} x={Math.floor((span - width) / 2)} y={ground - anchor} width={width} height={height} />
    {bottom > anchor && <rect y={ground} width={span} height={bottom - anchor} fill="#fa524750" />}
  </svg>
  return <section className="f3-kind-properties" aria-label="이펙트 속성">
    <h2>이펙트 속성</h2>
    <dl className="f3-properties-values">
      <div><dt>그림판 크기</dt><dd>{width}×{height}px</dd></div>
      <div><dt>반복</dt><dd>{loop ? '반복' : '한 번'}</dd></div>
    </dl>
    {scene && <div className="fx-choice" role="group" aria-label="이펙트 위치">
      <button type="button" aria-pressed={!hit} onClick={() => onHit(false)}>바닥</button>
      <button type="button" aria-pressed={hit} onClick={() => onHit(true)}>맞은 자리</button>
    </div>}
    {!hit && bottom > 0 && <>
      <div className="fxf-sample" data-warn={gap > 0}>
        {sample(y)}
        <b>지금 · Y {y}</b>
        <span>{gap > 0 ? `${gap}칸 묻힘` : gap < 0 ? `${-gap}칸 뜸` : '땅에 닿음'}</span>
      </div>
      <button className="fxf-sample" type="button" aria-label="땅에 맞춤" disabled={locked || !gap} onClick={onFit}>
        {sample(bottom)}
        <b>땅에 맞춤</b>
        <span>{gap ? `Y ${y} → ${bottom}` : `Y ${bottom}`}</span>
      </button>
    </>}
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
