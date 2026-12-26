import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { EditorFrame, EditorView } from '../../shared/editor'
import type { EffectChoice, SetEffectData } from '../../shared/effectSets'
import { DEFAULT_PREVIEW, type EffectPreview, type StageMotion } from '../../shared/effectStage'
import { footCenter, opaqueBox } from '../../shared/mannequinHandles'
import { EffectStage } from '../effects/EffectStage'
import { useLoadedImages } from '../effects/EffectThumb'
import { loadLayerPictures } from '../effects/layeredStageEffect'
import { OVERLAY_ATTACHES, overlayEffect, type OverlayPart, type OverlaySide } from '../effects/overlayEffect'
import { frameImages, phaseStageEffect } from '../effects/setSequence'
import { playRange } from './Timeline'
import './effectOverlay.css'

const SIDES = ['front', 'behind'] as const
const SIDE_LABELS: Readonly<Record<OverlaySide, string>> = { front: '앞', behind: '뒤' }
const METHOD_LABELS: Readonly<Record<EffectChoice['method'], string>> = { layers: '레이어', frames: '그림', values: '값' }
const ATTACH_LABELS: Readonly<Record<OverlayPart['attach'], string>> = { feet: '발밑', attacker: '몸 가운데', contact: '몸 앞' }

interface Choice { assetId: string; startCut: number; attach: OverlayPart['attach'] }
interface Setup { picks: Record<OverlaySide, Choice>; preview: EffectPreview }

const NO_PICK: Choice = { assetId: '', startCut: 1, attach: 'feet' }
/** 동작마다 마지막으로 얹은 것. 컷을 고치고 다시 열어도 남고, 앱을 닫으면 사라집니다. 문서에는 쓰지 않습니다. */
const remembered = new Map<string, Setup>()

function framePixels(cells: EditorFrame['cells'], width: number, height: number): ImageData {
  const image = new ImageData(width, height)
  cells.forEach((color, i) => {
    if (!color) return
    const rgb = parseInt(color.slice(1, 7), 16)
    image.data.set([rgb >> 16, (rgb >> 8) & 255, rgb & 255, 255], i * 4)
  })
  return image
}

/** 지금 편집 중인 컷들(확정 전 작업본)을 무대의 동작으로. 발 자리와 키는 첫 컷에서 잽니다. */
function editedMotion(frames: readonly EditorFrame[], width: number, height: number): StageMotion {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  const pictures = frames.map(({ cells }) => framePixels(cells, width, height))
  const box = pictures[0] ? opaqueBox(pictures[0]) : null
  return {
    width, height,
    frames: pictures.map((pixels, i) => {
      ctx.putImageData(pixels, 0, 0)
      return { image: canvas.toDataURL(), durationMs: frames[i].durationMs }
    }),
    foot: box ? { x: footCenter(pictures[0], box), y: box.bottom + 1 } : { x: Math.round(width / 2), y: height },
    heightCells: box ? box.bottom - box.top + 1 : height
  }
}

/** W231: 동작 화면의 「이펙트 얹어 보기」 단추와 그 창. */
export function EffectOverlayAction({ view, stageId, tag }: { view: EditorView; stageId: string; tag: string | null }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className="ws-btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>이펙트 얹어 보기</button>
    {open ? <EffectOverlay view={view} stageId={stageId} tag={tag} onClose={() => setOpen(false)} /> : null}
  </>
}

function EffectOverlay({ view, stageId, tag, onClose }: { view: EditorView; stageId: string; tag: string | null; onClose: () => void }): React.JSX.Element {
  const { root, assetId } = view
  const key = `${root}|${assetId}|${stageId}`
  const dialog = useRef<HTMLDialogElement>(null)
  const range = useMemo(() => playRange(view, tag), [view, tag])
  const motion = useMemo(() => editedMotion(range.frames, view.width, view.height), [range, view.width, view.height])
  const [setup, setSetup] = useState<Setup>(() => remembered.get(key) ?? {
    picks: { front: NO_PICK, behind: NO_PICK },
    preview: { ...DEFAULT_PREVIEW, attacker: { assetId, motion: stageId }, attach: 'feet', cross: false, grid: false }
  })
  const [choices, setChoices] = useState<EffectChoice[] | null>(null)
  const [effects, setEffects] = useState<Record<string, SetEffectData>>({})
  const [problem, setProblem] = useState<string | null>(null)
  const { picks, preview } = setup

  useEffect(() => { remembered.set(key, setup) }, [key, setup])
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  useEffect(() => {
    let live = true
    void window.aixelEffectSets.choices(root).then((r) => {
      if (!live) return
      if (r.ok) setChoices(r.value)
      else setProblem(`이펙트 목록 읽기 실패 · ${r.error}`)
    })
    return () => { live = false }
  }, [root])
  const wanted = [...new Set(SIDES.map((side) => picks[side].assetId).filter(Boolean))].sort().join('|')
  useEffect(() => {
    if (!choices || !wanted) return
    let live = true
    for (const id of wanted.split('|')) {
      const choice = choices.find((c) => c.assetId === id)
      if (!choice || effects[id]) continue
      void window.aixelEffectSets.phaseEffect(root, id, choice.latestVersion).then(async (r) => {
        if (r.ok) await loadLayerPictures(r.value)
        if (!live) return
        if (r.ok) setEffects((now) => ({ ...now, [id]: r.value }))
        else setProblem(`「${choice.name}」 읽기 실패 · ${r.error}`)
      })
    }
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, choices, wanted])

  const images = useLoadedImages(useMemo(() => frameImages(Object.values(effects).map((effect) => ({ effect }))), [effects]))
  const effect = useMemo(() => overlayEffect(SIDES.flatMap((side) => {
    const { assetId: id, startCut, attach } = picks[side]
    const data = effects[id]
    return data ? [{ side, startCut: Math.min(startCut, range.frames.length), attach, effect: phaseStageEffect(data) }] : []
  }), motion, !range.once, images), [picks, effects, motion, range, images])
  const characters = useMemo(() => [{ assetId, name: view.assetName, motions: [{ stageId, name: view.stageLabel }] }], [assetId, stageId, view.assetName, view.stageLabel])
  const loadMotion = useCallback(async () => motion, [motion])

  const pick = (side: OverlaySide, change: Partial<Choice>): void => {
    setProblem(null)
    setSetup((now) => ({ ...now, picks: { ...now.picks, [side]: { ...now.picks[side], ...change } } }))
  }
  /** 앞에 골랐지만 게임에서 캐릭터 뒤에 나오는 층의 수. */
  const behindLayers = (data: SetEffectData | undefined): number =>
    data?.kind === 'layers' ? data.doc.layers.filter((layer) => !layer.hidden && layer.play?.behind).length
      : data?.kind === 'values' ? data.file.layers.filter((layer) => !layer.hidden && layer.order < 0).length : 0

  return <dialog ref={dialog} className="fx-overlay" aria-label="이펙트 얹어 보기" onKeyDown={(event) => event.stopPropagation()}
    onCancel={(event) => { event.preventDefault(); onClose() }}>
    <header><strong>이펙트 얹어 보기 · {view.assetName}</strong><button type="button" className="ws-btn" onClick={onClose}>닫기</button></header>
    <div className="fx-overlay-main">
      <EffectStage effect={effect} preview={preview} onPreview={(next) => setSetup((now) => ({ ...now, preview: next }))} characters={characters}
        loadMotion={loadMotion} tilesets={[]} tileSize={32} targetDistance={0} overlay={{ motionLoop: !range.once }} />
      <div className="fx-overlay-sides">
        {SIDES.map((side) => {
          const now = picks[side]
          const label = SIDE_LABELS[side]
          const behind = side === 'front' ? behindLayers(effects[now.assetId]) : 0
          return <fieldset key={side} aria-label={`${label} 이펙트`}>
            <legend>{label}</legend>
            <select className="ws-input" aria-label={`${label} 이펙트 고르기`} value={now.assetId} disabled={!choices?.length}
              onChange={(event) => pick(side, { assetId: event.currentTarget.value })}>
              <option value="">없음</option>
              {choices?.map((c) => <option key={c.assetId} value={c.assetId}>{c.name} · {METHOD_LABELS[c.method]}</option>)}
            </select>
            <label>시작 컷
              <select className="ws-input" aria-label={`${label} 시작 컷`} value={Math.min(now.startCut, range.frames.length)} disabled={!now.assetId}
                onChange={(event) => pick(side, { startCut: Number(event.currentTarget.value) })}>
                {range.frames.map(({ id }, i) => <option key={id} value={i + 1}>{i + 1}</option>)}
              </select>
            </label>
            <label>붙는 자리
              <select className="ws-input" aria-label={`${label} 붙는 자리`} value={now.attach} disabled={!now.assetId}
                onChange={(event) => pick(side, { attach: OVERLAY_ATTACHES.find((a) => a === event.currentTarget.value) ?? 'feet' })}>
                {OVERLAY_ATTACHES.map((a) => <option key={a} value={a}>{ATTACH_LABELS[a]}</option>)}
              </select>
            </label>
            <p>{behind ? `층 ${behind}개는 캐릭터 뒤` : ''}</p>
          </fieldset>
        })}
        <p role="status">{problem ?? (choices && !choices.length ? '확정한 이펙트 없음' : '보기 전용 · 캐릭터와 게임에 보낼 파일은 그대로')}</p>
      </div>
    </div>
  </dialog>
}
