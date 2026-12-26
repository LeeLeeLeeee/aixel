import { useEffect, useRef, useState } from 'react'
import type { Point } from '../../core/methods/pixel/tools'
import type { EditorAction, EditorTarget, EditorView } from '../../shared/editor'
import { nearestPaletteColor } from '../../shared/layered/color'
import { partPicture, type Part } from '../../shared/partDrawer'
import type { HandleTag } from '../workspace/effects/HandleTags'

interface Placing {
  part: Part
  x: number
  y: number
  /** One of its pictures for every cut, or one after another. */
  picture: number | 'each'
  colors: 'add' | 'match' | null
  wide: boolean
}

/** 「부품 서랍」: the kept parts, and where a copy of the picked one goes. Nothing is saved until 「넣기」. */
export function usePartDrawer({ target, view, ground, checked, act, setNote, replaces }: {
  target: EditorTarget
  view: EditorView | null
  ground: number | null
  checked: readonly string[]
  act: (action: EditorAction) => void
  setNote: (note: { text: string; refused: boolean }) => void
  /** The layer the part takes the place of; null adds it on top. */
  replaces?: { id: string; name: string } | null
}) {
  const [parts, setParts] = useState<Part[] | null>(null)
  const [placing, setPlacing] = useState<Placing | null>(null)
  const grab = useRef<{ cell: Point; x: number; y: number } | null>(null)

  const load = async (): Promise<void> => {
    const found = await window.aixelEditor.editorParts(target)
    if (!found.ok) return setNote({ text: found.error, refused: true })
    setParts(found.parts)
    if (found.unreadable) setNote({ text: `읽지 못한 부품 ${found.unreadable}개`, refused: true })
  }
  const close = (): void => {
    setParts(null)
    setPlacing(null)
  }
  const pick = (part: Part): void => {
    if (!view) return
    setPlacing({ part, x: Math.floor(view.width / 2) + part.fromMiddle, y: (ground ?? view.height) - part.aboveGround,
      picture: part.layers[0].cuts.length > 1 && checked.length > 1 ? 'each' : 0, colors: null, wide: checked.length > 1 })
  }
  const remove = async (part: Part): Promise<void> => {
    if (!window.confirm(`「${part.name}」 부품을 서랍에서 지울까요? 이미 넣은 그림은 그대로 남습니다.`)) return
    const done = await window.aixelEditor.editorRemovePart(target, part.id)
    if (!done.ok) return setNote({ text: done.error, refused: true })
    await load()
  }

  const count = placing?.part.layers[0].cuts.length ?? 0
  const frames = !view || !placing ? [] : placing.wide && checked.length ? view.frames.filter(({ id }) => checked.includes(id)).map(({ id }) => id) : [view.frameId]
  const cuts = frames.map((frameId, i) => ({ frameId, picture: placing?.picture === 'each' ? i % count : placing?.picture ?? 0 }))
  const used = placing ? [...new Set(cuts.map(({ picture }) => picture))].map((picture) => partPicture(placing.part, picture)) : []
  const missing = view && placing ? [...new Set(cuts.flatMap(({ picture }) => placing.part.layers.flatMap((layer) => layer.cuts[picture].cells)))]
    .filter((color): color is string => color !== null && !view.palette.includes(color)) : []
  const spots = (cells: (string | null)[]) => !placing ? [] : cells.flatMap((color, i) => color
    ? [{ x: placing.x + i % placing.part.width, y: placing.y + Math.floor(i / placing.part.width), color }] : [])
  const out = !!view && used.some((cells) => spots(cells).some(({ x, y }) => x < 0 || y < 0 || x >= view.width || y >= view.height))
  const why = out ? '캔버스 밖으로 나감' : missing.length && !placing?.colors ? '팔레트에 없는 색을 어떻게 할지 고르기' : null
  const here = cuts.find(({ frameId }) => frameId === view?.frameId)
  const preview = view && placing && here ? {
    bright: true as const,
    cells: spots(partPicture(placing.part, here.picture)).filter(({ x, y }) => x >= 0 && y >= 0 && x < view.width && y < view.height)
      .map((cell) => placing.colors === 'match' && missing.includes(cell.color) ? { ...cell, color: nearestPaletteColor(cell.color, view.palette) } : cell)
  } : null

  const insert = (): void => {
    if (!placing || why) return
    act({ type: 'insertPart', partId: placing.part.id, x: placing.x, y: placing.y, cuts, colors: placing.colors ?? 'match', ...(replaces && { replaces: replaces.id }) })
    setNote({ text: replaces ? `「${replaces.name}」 자리에 「${placing.part.name}」 끼움` : `「${placing.part.name}」 ${cuts.length}컷에 넣음`, refused: false })
    close()
  }
  const change = (next: Partial<Placing>): void => setPlacing((now) => now && { ...now, ...next })

  return {
    isOpen: parts !== null, placing: placing !== null, preview, load, close,
    frame: placing ? { x: placing.x, y: placing.y, width: placing.part.width, height: placing.part.height } : null,
    tags: !view || !placing ? [] : [{ key: 'part', label: '부품', numbers: [
      { name: '가로', value: placing.x, min: -placing.part.width, max: view.width, save: (x) => change({ x: Math.round(x) }) },
      { name: '세로', value: placing.y, min: -placing.part.height, max: view.height, save: (y) => change({ y: Math.round(y) }) }
    ] }] satisfies HandleTag[],
    moveTo: (x: number, y: number) => change({ x, y }),
    back: () => placing ? setPlacing(null) : close(),
    nudge: (dx: number, dy: number) => setPlacing((now) => now && { ...now, x: now.x + dx, y: now.y + dy }),
    drag: (kind: 'down' | 'move' | 'up', cell: Point): void => {
      if (!placing) return
      if (kind === 'down') grab.current = { cell, x: placing.x, y: placing.y }
      const from = grab.current
      if (from) change({ x: from.x + cell.x - from.cell.x, y: from.y + cell.y - from.cell.y })
      if (kind === 'up') grab.current = null
    },
    panel: parts === null || !view ? null : <section className="ed-parts" role="region" aria-label="부품 서랍">
      <header><strong>{placing ? `「${placing.part.name}」 ${replaces ? '끼우기' : '넣기'}` : replaces ? `「${replaces.name}」 대신 끼울 부품` : '부품 서랍'}</strong>
        <button type="button" className="ws-btn ws-btn-quiet" onClick={close}>닫기</button></header>
      {!placing ? parts.length ? <ul>{parts.map((part) => <li key={part.id}>
        <button type="button" onClick={() => pick(part)}>
          <PartThumb part={part} cut={0} />
          <span>{part.name}</span>
          <small>{part.width}×{part.height} · 그림 {part.layers[0].cuts.length}장{part.layers.length > 1 ? ` · 레이어 ${part.layers.length}` : ''}</small>
        </button>
        <button type="button" className="ws-btn ws-btn-quiet" aria-label={`${part.name} 지우기`} onClick={() => void remove(part)}>지우기</button>
      </li>)}</ul> : <p>레이어나 묶음 메뉴의 「부품으로 저장」으로 넣어 두면 다른 에셋에서도 꺼내 씁니다.</p> : <>
        {count > 1 ? <div className="ed-parts-pictures" role="group" aria-label="그림">
          <button type="button" className="ws-btn" aria-pressed={placing.picture === 'each'} onClick={() => change({ picture: 'each' })}>컷마다 차례로</button>
          {placing.part.layers[0].cuts.map((_, i) => <button key={i} type="button" className="ws-btn" aria-label={`${i + 1}번 그림`} title={`${i + 1}번 그림`}
            aria-pressed={placing.picture === i} onClick={() => change({ picture: i })}><PartThumb part={placing.part} cut={i} /></button>)}
        </div> : null}
        {view.frames.length > 1 ? <div className="wa-seg ed-cut-scope" role="group" aria-label="넣을 컷">
          <button type="button" aria-pressed={!placing.wide || !checked.length} onClick={() => change({ wide: false })}>이 컷만</button>
          <button type="button" aria-pressed={placing.wide && checked.length > 0} disabled={!checked.length} title={checked.length ? undefined : '시간표에서 컷에 표시하기 먼저'}
            onClick={() => change({ wide: true })}>고른 컷{checked.length ? ` ${checked.length}` : ''}</button>
        </div> : null}
        <p>그림에서 끌거나 화살표로 옮기기</p>
        {missing.length ? <div className="ed-parts-colors">
          <span>팔레트에 없는 색 {missing.length} {missing.slice(0, 10).map((color) => <i key={color} style={{ background: color }} />)}</span>
          <div className="wa-seg ed-cut-scope" role="group" aria-label="팔레트에 없는 색">
            <button type="button" aria-pressed={placing.colors === 'add'} disabled={view.palette.length + missing.length > 256} onClick={() => change({ colors: 'add' })}>팔레트에 더하기</button>
            <button type="button" aria-pressed={placing.colors === 'match'} onClick={() => change({ colors: 'match' })}>가까운 색으로</button>
          </div>
        </div> : null}
        {out ? <p role="alert">부품이 캔버스 밖으로 나가 있음</p> : null}
        <div className="ed-parts-row">
          <button type="button" className="ws-btn ws-btn-primary" disabled={!!why} title={why ?? undefined} onClick={insert}>{replaces ? '바꿔 끼우기' : cuts.length > 1 ? `${cuts.length}컷에 넣기` : '넣기'}</button>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setPlacing(null)}>목록으로</button>
        </div>
      </>}
    </section>
  }
}

function PartThumb({ part, cut }: { part: Part; cut: number }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, part.width, part.height)
    partPicture(part, cut).forEach((color, i) => {
      if (!color) return
      ctx.fillStyle = color
      ctx.fillRect(i % part.width, Math.floor(i / part.width), 1, 1)
    })
  }, [part, cut])
  return <canvas ref={canvas} width={part.width} height={part.height} aria-hidden="true" />
}
