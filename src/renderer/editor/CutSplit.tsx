import { useEffect, useRef, useState } from 'react'
import { areaCells, areaOf, type Area } from '../../core/methods/pixel/tools'
import type { EditorFrame, EditorTarget, EditorView } from '../../shared/editor'

interface SplitCut {
  frameId: string
  area: Area | null
  /** `check`: the person has not said yet whether what was found is right. */
  state: 'check' | 'right' | 'empty'
  sure: boolean
}
export interface Split { layerId: string; docHash: string; cuts: SplitCut[] }

/**
 * 「여러 컷에서 떼기」: the shape chosen in one cut is looked for in the others, each found one is the selection of its
 * cut (mended with the same tools), and the person says cut by cut whether it is right.
 */
export function useCutSplit({ split, setSplit, target, view, layerId, selection, select, selectCut, act, setNote }: {
  split: Split | null
  setSplit: (split: Split | null) => void
  target: EditorTarget
  view: EditorView | null
  layerId: string | null
  selection: Area | null
  select: (area: Area | null) => void
  selectCut: (frameId: string) => void
  act: (action: { type: 'cellsToLayer'; layerId: string; cuts: { frameId: string; cells: { x: number; y: number }[] }[]; keep: false; expectedHash: string }) => void
  setNote: (note: { text: string; refused: boolean }) => void
}) {
  const [finding, setFinding] = useState(false)
  const latest = useRef('')
  latest.current = `${view?.docHash}/${view?.frameId}/${layerId}`
  const shownCut = useRef(view?.frameId)

  const withSelection = (now: Split, frameId: string | undefined): SplitCut[] => now.cuts.map((cut) => cut.frameId === frameId ? { ...cut, area: selection } : cut)
  // The selection belongs to the cut shown: it is put away with the cut left and taken out again with the cut opened.
  useEffect(() => {
    const left = shownCut.current
    shownCut.current = view?.frameId
    if (!split || left === view?.frameId) return
    const cuts = withSelection(split, left)
    setSplit({ ...split, cuts })
    select(cuts.find(({ frameId }) => frameId === view?.frameId)?.area ?? null)
  }, [view?.frameId])
  useEffect(() => {
    if (!split || (split.docHash === view?.docHash && split.layerId === layerId)) return
    setSplit(null)
    setNote({ text: split.docHash === view?.docHash ? '레이어를 바꿔 여러 컷에서 떼기를 그만둠' : '그림이 바뀌어 여러 컷에서 떼기를 그만둠', refused: false })
  }, [view?.docHash, layerId])

  const start = async (frameIds: string[]): Promise<void> => {
    if (!view || !layerId || !selection || finding) return
    const [from, asked] = [view.frameId, latest.current]
    setFinding(true)
    const found = await window.aixelEditor.editorFindShape(target, layerId, from, areaCells(view, selection), frameIds.filter((id) => id !== from))
      .finally(() => setFinding(false))
    if (latest.current !== asked) return
    if (!found.ok) return setNote({ text: found.error, refused: true })
    const cuts = view.frames.flatMap(({ id }): SplitCut[] => {
      if (id === from) return [{ frameId: id, area: selection, state: 'right', sure: true }]
      const cut = found.cuts.find(({ frameId }) => frameId === id)
      return cut ? [{ frameId: id, area: areaOf(view, new Set(cut.cells)), state: cut.cells.length ? 'check' : 'empty', sure: cut.sure }] : []
    })
    setSplit({ layerId, docHash: found.docHash, cuts })
    const missing = cuts.filter(({ state }) => state === 'empty').map(({ frameId }) => view.frames.findIndex(({ id }) => id === frameId) + 1)
    setNote({ text: missing.length ? `컷 ${missing.join(', ')}에서는 못 찾아 비워 둠 · 직접 골라도 됨` : '찾은 모양을 컷마다 확인해 주세요', refused: false })
    const next = cuts.find(({ state }) => state === 'check')
    if (next) selectCut(next.frameId)
  }

  const say = (state: 'right' | 'empty'): void => {
    if (!split || !view) return
    const cuts = split.cuts.map((cut): SplitCut => cut.frameId !== view.frameId ? cut
      : state === 'right' && selection ? { ...cut, area: selection, state } : { ...cut, area: null, state: 'empty' })
    setSplit({ ...split, cuts })
    if (state === 'empty') select(null)
    const at = cuts.findIndex(({ frameId }) => frameId === view.frameId)
    const next = [...cuts.slice(at + 1), ...cuts.slice(0, at)].find((cut) => cut.state === 'check')
    if (next) selectCut(next.frameId)
  }

  const apply = (): void => {
    if (!split || !view) return
    const cuts = withSelection(split, view.frameId).flatMap(({ frameId, area, state }) => area && state === 'right'
      ? [{ frameId, cells: areaCells(view, area).map((i) => ({ x: i % view.width, y: Math.floor(i / view.width) })) }] : [])
    setSplit(null)
    setNote({ text: `${cuts.length}컷에서 한 레이어로 뗌`, refused: false })
    act({ type: 'cellsToLayer', layerId: split.layerId, cuts, keep: false, expectedHash: split.docHash })
  }

  return {
    finding, start,
    panel: split && view ? <CutSplitPanel view={view} cuts={withSelection(split, view.frameId)} selectCut={selectCut} say={say} apply={apply} close={() => setSplit(null)} /> : null
  }
}

function CutSplitPanel({ view, cuts, selectCut, say, apply, close }: {
  view: EditorView
  cuts: SplitCut[]
  selectCut: (frameId: string) => void
  say: (state: 'right' | 'empty') => void
  apply: () => void
  close: () => void
}): React.JSX.Element {
  const left = cuts.filter(({ state }) => state === 'check').length
  const taken = cuts.filter(({ state, area }) => state === 'right' && area).length
  const here = cuts.find(({ frameId }) => frameId === view.frameId)
  return <section className="ed-cut-split" role="region" aria-label="여러 컷에서 떼기">
    <header><strong>여러 컷에서 떼기</strong><span>{left ? `확인할 컷 ${left}` : '모두 확인함'}</span></header>
    <ul>{cuts.map((cut) => {
      const at = view.frames.findIndex(({ id }) => id === cut.frameId)
      const word = cut.state === 'right' ? '맞음' : cut.state === 'empty' ? '비움' : cut.sure ? '확인 전' : '크기 다름'
      return <li key={cut.frameId}><button type="button" aria-pressed={cut === here} onClick={() => selectCut(cut.frameId)}>
        <CutThumb view={view} frame={view.frames[at]} area={cut.area} />
        <span>컷 {at + 1}</span><span data-state={cut.state}>{word}</span>
      </button></li>
    })}</ul>
    <p>틀리면 고르기 도구로 더하거나 뺀 뒤 「맞음」</p>
    <div className="ed-cut-split-row">
      <button type="button" className="ws-btn" disabled={!here?.area} onClick={() => say('right')}>맞음</button>
      <button type="button" className="ws-btn" disabled={!here} onClick={() => say('empty')}>이 컷은 비우기</button>
    </div>
    <div className="ed-cut-split-row">
      <button type="button" className="ws-btn ws-btn-primary" disabled={left > 0 || taken === 0} onClick={apply}>{taken}컷에서 떼기</button>
      <button type="button" className="ws-btn ws-btn-quiet" onClick={close}>그만두기</button>
    </div>
  </section>
}

/** The painted part of the cut, with only the chosen cells at full strength. */
function CutThumb({ view: { width, height }, frame, area }: { view: EditorView; frame: EditorFrame; area: Area | null }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const painted = frame.cells.flatMap((color, i) => color ? [{ x: i % width, y: Math.floor(i / width) }] : [])
    const [left, top] = [Math.min(...painted.map(({ x }) => x)), Math.min(...painted.map(({ y }) => y))]
    if (painted.length) {
      ctx.canvas.width = Math.max(...painted.map(({ x }) => x)) - left + 1
      ctx.canvas.height = Math.max(...painted.map(({ y }) => y)) - top + 1
    }
    const chosen = new Set(area ? areaCells({ width, height }, area) : [])
    frame.cells.forEach((color, i) => {
      if (!color) return
      ctx.globalAlpha = chosen.has(i) ? 1 : 0.22
      ctx.fillStyle = color
      ctx.fillRect(i % width - left, Math.floor(i / width) - top, 1, 1)
    })
  }, [width, height, frame, area])
  return <canvas ref={canvas} width={width} height={height} aria-hidden="true" />
}
