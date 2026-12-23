import { useEffect, useRef, useState, type DragEvent } from 'react'
import { asArray, asRecord, asString } from '../../../core/json'
import { motionImportDirection, motionPngGroups, type MotionImportSource } from '../../../shared/motionImport'
import { messageOf } from './usePlanWork'
import './motionImport.css'

const filenameOrder = new Intl.Collator(undefined, { numeric: true })

export function MotionImportDialog({ root, assetId, close, done }: {
  root: string; assetId: string; close: () => void; done: (stageId: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [input, setInput] = useState<Awaited<ReturnType<typeof window.aixelMotions.importSources>> | null>(null)
  const [scene, setScene] = useState<MotionImportSource | null>(null)
  const [pngs, setPngs] = useState<File[]>([])
  const [manifest, setManifest] = useState<File | null>(null)
  const [manifestDirections, setManifestDirections] = useState<{ id: string; names: string[] }[]>([])
  const [reordered, setReordered] = useState(false)
  const [dragged, setDragged] = useState<number | null>(null)
  const [smooth, setSmooth] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [pngPreviews, setPngPreviews] = useState<{ id: string; preview: string | null }[]>([])
  const sources = input?.sources
  const viewpoint = input?.viewpoint
  const directions = scene?.directions ?? pngPreviews
  const included = viewpoint ? directions.filter(row => motionImportDirection(row.id, viewpoint)) : []
  const omitted = viewpoint ? directions.filter(row => !motionImportDirection(row.id, viewpoint)) : []
  const canConfirm = viewpoint && included.length > 0 && (scene || pngs.length >= 2)

  useEffect(() => {
    dialog.current?.showModal()
    let active = true
    void window.aixelMotions.importSources({ root, assetId }).then(result => { if (active) setInput(result) }, error => {
      if (active) setError(messageOf(error))
    })
    return () => { active = false }
  }, [root, assetId])

  useEffect(() => {
    const rows = manifestDirections.length ? manifestDirections
      : motionPngGroups(pngs.map(file => file.name))?.directions
        ?? (pngs.length ? [{ id: 'single', names: [pngs[0].name] }] : [])
    const previews = rows.map(({ id, names }) => {
      const file = pngs.find(file => names.includes(file.name))
      return { id, preview: file ? URL.createObjectURL(file) : null }
    })
    setPngPreviews(previews)
    return () => previews.forEach(({ preview }) => { if (preview) URL.revokeObjectURL(preview) })
  }, [pngs, manifestDirections])

  const drop = async (event: DragEvent) => {
    event.preventDefault()
    if (!event.dataTransfer.files.length || busy) return
    const dropped = [...event.dataTransfer.files]
    const next = dropped.filter(file => /\.png$/i.test(file.name)).sort((a, b) => filenameOrder.compare(a.name, b.name))
    const metadata = dropped.filter(file => file.name === 'set.json')
    if (next.length + metadata.length !== dropped.length || metadata.length > 1) {
      setError('컷 PNG와 같은 묶음의 set.json을 놓아 주세요.')
      return
    }
    let rows: typeof manifestDirections = []
    if (metadata[0]) {
      try {
        const data = asRecord(JSON.parse(await metadata[0].text()), 'set.json')
        rows = asArray(data.directions, '방향').map(value => {
          const row = asRecord(value, '방향')
          return {
            id: asString(row.id, '방향 이름'),
            names: asArray(row.frames, '컷').map(frame => asString(asRecord(frame, '컷').file, '컷 파일'))
          }
        })
        const names = rows.flatMap(row => row.names)
        const order = (file: File) => names.includes(file.name) ? names.indexOf(file.name) : names.length
        next.sort((a, b) => order(a) - order(b))
      } catch {
        setError('set.json에서 컷 순서를 읽을 수 없습니다.')
        return
      }
    }
    setScene(null)
    setPngs(next)
    setManifest(metadata[0] ?? null)
    setManifestDirections(rows)
    setReordered(false)
    setError(next.length < 2 ? 'PNG를 두 장 이상 놓아 주세요.' : '')
  }

  const move = (index: number, to: number) => {
    if (to < 0 || to >= pngs.length || index === to || busy) return
    const next = [...pngs]
    const [file] = next.splice(index, 1)
    next.splice(to, 0, file)
    setPngs(next)
    setReordered(true)
  }

  const confirm = async () => {
    if (busy || !canConfirm) return
    setError('')
    setBusy(true)
    try {
      const input = scene ? { scene: scene.version }
        : { files: await Promise.all((manifest ? [...pngs, manifest] : pngs).map(async file => ({ name: file.name, bytes: await file.arrayBuffer() }))), reordered }
      done(await window.aixelMotions.importFrames({ root, assetId }, { ...input, smooth }))
    } catch (error) {
      setError(messageOf(error))
    } finally {
      setBusy(false)
    }
  }

  return <dialog ref={dialog} className="card motion-import" aria-labelledby="motion-import-title"
    onCancel={event => { event.preventDefault(); if (!busy) close() }}
    onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }} onDrop={drop}>
    <h2 id="motion-import-title">동작 가져오기</h2>
    {!!sources?.length && <section className="motion-import-sources" aria-label="확정한 렌더와 그림 세트">
      <h3>확정한 렌더와 그림 세트</h3>
      <ul>{sources.map(row => <li key={row.version.assetId}>
        <button type="button" disabled={busy} aria-pressed={scene === row} onClick={() => {
          setScene(row)
          setPngs([])
          setManifest(null)
          setManifestDirections([])
          setError('')
        }}>
          {row.directions[0].preview && <img className="motion-import-preview" src={row.directions[0].preview} alt="" />}
          {row.name} · {row.directions.length}방향 × {row.cuts}컷
        </button>
      </li>)}</ul>
    </section>}
    <p className="motion-import-drop">PNG 묶음을 이 화면에 끌어 놓으세요.{manifest ? ' · set.json 사용' : ''}
      <small>걷기-se-01.png처럼 이름을 붙이면 방향과 컷 번호를 읽습니다. 컷별 시간과 기준점은 set.json에서 읽습니다.</small>
    </p>
    {pngs.length > 0 && <ol className="motion-import-cuts" aria-label="컷 순서">
      {pngs.map((file, index) => <li key={file.name} tabIndex={0} draggable={!busy}
        title="끌어서 순서 바꾸기 · 화살표 키로도 이동"
        onKeyDown={event => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
          event.preventDefault()
          move(index, index + (event.key === 'ArrowUp' ? -1 : 1))
        }}
        onDragStart={event => { setDragged(index); event.dataTransfer.setData('text/plain', file.name); event.dataTransfer.effectAllowed = 'move' }}
        onDragEnd={() => setDragged(null)}
        onDragOver={event => { if (dragged !== null) event.preventDefault() }}
        onDrop={event => {
          if (dragged === null) return
          event.preventDefault()
          event.stopPropagation()
          move(dragged, index)
          setDragged(null)
        }}>{file.name}</li>)}
    </ol>}
    {directions.length > 0 && viewpoint && [
      { title: '사용할 방향', rows: included },
      { title: '제외할 방향', rows: omitted }
    ].map(({ title, rows }) => <section key={title} aria-label={title} className="motion-import-directions">
      <h3>{title}</h3>
      {rows.length ? <ul>{rows.map(({ id, preview }, index) => <li key={`${id}-${index}`}>
        {preview && <img className="motion-import-preview" src={preview} alt="" />}
        {id === 'single' ? viewpoint.base : id}
      </li>)}</ul> : <p>없음</p>}
    </section>)}
    <label className="motion-import-smooth"><input type="checkbox" checked={smooth} disabled={busy}
      onChange={event => setSmooth(event.currentTarget.checked)} /> 외곽 부드럽게</label>
    {error && <p role="alert">{error}</p>}
    <div className="motion-import-actions">
      <button type="button" disabled={busy} onClick={close}>닫기</button>
      <button type="button" disabled={busy || !canConfirm} onClick={() => void confirm()}>{busy ? '가져오는 중' : '동작으로 확정'}</button>
    </div>
  </dialog>
}
