/** W125: a motion as pictures: one direction as a strip (a list to pick from), or every direction with play and PNG. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PreviewModel, SheetClash, SheetRequest } from '../../shared/mannequinLibrary'
import { motionLength, type MotionDoc } from '../../shared/mannequinMotion'
import type { PoseSession } from '../../shared/motionPose'
import { bodyRows, characterRows, type SheetRow } from '../../shared/motionSheetRows'
import type { CharacterCamera } from '../../shared/mannequin'
import { DIRECTION_WORDS, type Direction } from '../../shared/rig'
import type { BoardRow } from './motionBoard.worker'
import { playMotion } from './motionPlayback'
import { useMotionSheet } from './useMotionSheet'
import { viewWords } from './ViewFilter'

/** The model the sheets are drawn on: a character's, or the plan's own body seen by one camera. */
export type SheetModel = { session: PoseSession; character?: PreviewModel } | { camera: CharacterCamera }
export interface SheetLook { joints: boolean; floor: boolean }

function rowsOf(motion: MotionDoc, model: SheetModel, id?: string): SheetRow[] {
  return 'camera' in model ? bodyRows(motion, model.camera) : characterRows(model.session, motion, id)
}

/** All cuts in the first direction, small. A changed motion takes the place of the old picture once it is drawn. */
export function MotionStrip({ motion, id, model, plans }: {
  motion: MotionDoc; id?: string; model: SheetModel; plans: readonly unknown[]
}): React.JSX.Element {
  const request = useMemo(() => ({ motion, rows: rowsOf(motion, model, id).slice(0, 1), plans, joints: false, floor: false }), [motion, model, id, plans])
  const { rows, error } = useMotionSheet(request)
  const drawn = useRef<BoardRow>(undefined)
  const row = rows[request.rows[0].dir] ?? drawn.current
  useEffect(() => { drawn.current = row }, [row])
  if (error) return <span className="hint">{error}</span>
  return <span className="mb-strip" aria-hidden="true">{row?.cuts.map((pixels, i) => <CutCanvas key={i} row={row} pixels={pixels} zoom={1} />)}</span>
}

/** One motion of a list: its strip, and once pressed its whole sheet with what can be done to it. */
export function MotionCard({ id, name, words, viewpoints, open, picked, disabled, onPick, tools, actions, motion, model, docId, ...sheet }: {
  id: string; name: string; words: string; open: boolean; disabled?: boolean
  viewpoints?: readonly CharacterCamera[]
  /** Its sheet shows beside the list instead of under the row. */
  picked?: boolean
  onPick: () => void; actions: React.ReactNode
  /** What can be set on the card without opening it. */
  tools?: React.ReactNode
  /** Null: nothing to draw (a blank motion, or one this body cannot use). */
  motion: MotionDoc | null; model: SheetModel | null
  /** The library motion whose own look the sheet keeps, with its hash for PNG. */
  docId?: string; hash?: string
} & Omit<React.ComponentProps<typeof MotionSheets>, 'id' | 'hash' | 'motion' | 'model'>): React.JSX.Element {
  return <article className="mb-item" data-open={open || !!picked} data-motion={id} aria-label={name}>
    <button type="button" className="mb-pick" aria-expanded={picked === undefined ? open : undefined} aria-pressed={picked} aria-label={name} disabled={disabled} onClick={onPick}>
      <span className="mb-name">{name}</span>
      <small>{motion ? `${motion.cuts.length}컷 · ${motionLength(motion.cuts)}ms${words && ` · ${words}`}` : words}</small>
      {viewpoints && <small className="mb-tag" data-none={!viewpoints.length || undefined}>{viewWords(viewpoints)}</small>}
      {motion && model && !open ? <MotionStrip motion={motion} id={docId} model={model} plans={sheet.plans} /> : null}
    </button>
    {tools}
    {open ? <div className="mb-tools" role="group" aria-label={`${name} 바꾸기`}>{actions}</div> : null}
    {open && motion && model ? <MotionSheets {...sheet} id={docId} motion={motion} model={model} /> : null}
  </article>
}

export function MotionSheets({ root, id, hash, motion, model, plans, look, zoom, direction, onDirection }: {
  root: string
  /** Without a hash the motion is the app's own and has no PNG to save. */
  id?: string; hash?: string
  motion: MotionDoc; model: SheetModel; plans: readonly unknown[]
  look: SheetLook; zoom: 1 | 2 | 4
  direction: Direction; onDirection: (direction: Direction) => void
}): React.JSX.Element {
  const { joints, floor } = look
  const request = useMemo(() => ({ motion, rows: rowsOf(motion, model, id), plans, joints, floor }), [motion, model, id, plans, joints, floor])
  const { rows, error } = useMotionSheet(request)
  const directions = request.rows
  const active = directions.find(({ dir }) => dir === direction)?.dir ?? directions[0].dir
  const [playing, setPlaying] = useState(false)
  const [cut, setCut] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveNote, setSaveNote] = useState('')
  const [clash, setClash] = useState<{ request: SheetRequest; result: SheetClash } | null>(null)
  useEffect(() => { setClash(null) }, [request, zoom])
  const from = useRef(0)
  from.current = cut
  useEffect(() => {
    if (!playing) return
    return playMotion(motion, from.current, setCut, () => setPlaying(false))
  }, [motion, playing])

  const save = async (request: SheetRequest): Promise<void> => {
    if (!id) return
    setSaving(true)
    setSaveNote('')
    setClash(null)
    try {
      const result = await window.aixelMannequinLibrary.saveSheet(root, id, request)
      if (!result.ok) setSaveNote(result.error)
      else if (!result.value) setSaveNote('저장 취소')
      else if (result.value.kind === 'clash') setClash({ request, result: result.value })
      else setSaveNote(`PNG 시트 저장 · ${result.value.folder}${result.value.outside.length ? ` · 잘린 컷 ${result.value.outside.join(', ')}` : ''}`)
    } finally { setSaving(false) }
  }
  const character = 'camera' in model ? undefined : model.character
  const columnWidth = Math.max(72, ...Object.values(rows).map(({ width }) => width * zoom + 12))
  const seen = playing || cut < motion.cuts.length ? cut : 0
  return (
    <div className="mb-sheets">
      <div className="mb-tools">
        <button type="button" className="btn" disabled={!rows[active]} onClick={() => setPlaying(!playing)}>{playing ? '멈춤' : '재생'}</button>
        <span>{DIRECTION_WORDS[active]} · {seen + 1}/{motion.cuts.length}컷 · {motion.loop ? '반복' : '한 번'}</span>
        <span className="hint" role="status">{saveNote || (!error && !directions.every(({ dir }) => rows[dir]) ? '시트 그리는 중…' : '')}</span>
      </div>
      {error ? <p role="alert">시트 읽기 실패 · {error}</p> : null}
      {clash ? <div className="mb-tools" role="group" aria-label="기존 PNG 시트 확인">
        <span>{clash.result.folder} · 덮어쓸 파일 {clash.result.overwrite.length}개{clash.result.remove.length ? ` · 지울 컷 ${clash.result.remove.join(', ')}` : ''}</span>
        <button type="button" className="btn" onClick={() => void save({ ...clash.request, folder: clash.result.folder, replace: true })}>덮어쓰기</button>
        <button type="button" className="btn" onClick={() => setClash(null)}>취소</button>
      </div> : null}
      {directions.map(({ dir, flip, fit }) => {
        const row = rows[dir]
        return <section key={dir} data-sheet-direction={dir} className="mb-row" aria-label={DIRECTION_WORDS[dir]}>
          <div className="mb-row-tools">
            <button type="button" className="btn" aria-pressed={active === dir} onClick={() => { if (active !== dir) { onDirection(dir); setCut(0) } }}>{DIRECTION_WORDS[dir]}</button>
            {flip ? <small>{DIRECTION_WORDS[flip]} 뒤집기</small> : null}
            {hash ? <button type="button" className="btn" disabled={saving || !row} onClick={() => void save({
              hash, direction: dir, elevation: fit.view.elevation, zoom, joints, floor, flipFrom: flip,
              preview: character ? { assetId: character.assetId, version: character.version } : null, ...(character && { posed: true })
            })}>PNG로 저장</button> : null}
          </div>
          <div className="mb-cuts" style={{ gridAutoColumns: columnWidth }}>
            {motion.cuts.map(({ id, ms }, i) => {
              return <figure key={id} className="mb-cut" aria-current={active === dir && seen === i ? 'true' : undefined}>
                <div className="mb-picture" style={{ height: row ? row.height * zoom : 62 }}>
                  {row ? <CutCanvas row={row} pixels={row.cuts[i]} zoom={zoom} /> : null}
                </div>
                <figcaption>{i + 1} · {ms}ms</figcaption>
              </figure>
            })}
          </div>
        </section>
      })}
    </div>
  )
}

function CutCanvas({ row: { width, height }, pixels, zoom }: { row: BoardRow; pixels: ArrayBuffer; zoom: number }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    canvas.current?.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0)
  }, [pixels, width, height])
  return <canvas ref={canvas} width={width} height={height} style={{ width: width * zoom, height: height * zoom }} />
}
