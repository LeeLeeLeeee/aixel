import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { asArray, asRecord, asString } from '../../../shared/json'
import { MOTION_PNG_DURATION_MS, motionImportDirection, motionPngGroups, motionPngName, type MotionImportPreview, type MotionImportSource } from '../../../shared/motionImport'
import { DIRECTION_WORDS, type Direction } from '../../../shared/rig'
import { messageOf } from './usePlanWork'
import './motionImport.css'

const filenameOrder = new Intl.Collator(undefined, { numeric: true })
type PngDirection = { id: string; names: string[] }
type PngManifest = { file: File; directions: (PngDirection & { durations: (number | null)[] })[]; loop: boolean }

function MotionPreview({ frames, loop }: MotionImportPreview) {
  const [cut, setCut] = useState(0)
  const [playing, setPlaying] = useState(true)
  useEffect(() => {
    setCut(0)
    setPlaying(true)
  }, [frames])
  useEffect(() => {
    if (!playing || !frames[cut]) return
    const timer = window.setTimeout(() => {
      if (!loop && cut === frames.length - 1) setPlaying(false)
      else setCut((cut + 1) % frames.length)
    }, frames[cut].durationMs)
    return () => window.clearTimeout(timer)
  }, [frames, cut, loop, playing])
  const frame = frames[cut] ?? frames[0]
  return <section className="motion-import-player" aria-label="재생 미리 보기">
    <div className="motion-import-player-image">
      {frame.preview && <img src={frame.preview} alt="재생 중인 컷" />}
    </div>
    <div>
      <h3>재생 미리 보기</h3>
      <p>{Math.min(cut + 1, frames.length)}/{frames.length}컷 · {frame.durationMs}ms</p>
      <button type="button" className="ws-btn" onClick={() => {
        if (!playing) setCut(0)
        setPlaying(!playing)
      }}>{playing ? '멈추기' : '처음부터 재생'}</button>
    </div>
  </section>
}

export function MotionImportDialog({ root, assetId, close, done }: {
  root: string; assetId: string; close: () => void; done: (stageId: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [input, setInput] = useState<Awaited<ReturnType<typeof window.aixelMotions.importSources>> | null>(null)
  const [scene, setScene] = useState<MotionImportSource | null>(null)
  const [scenePreview, setScenePreview] = useState<MotionImportPreview | null>(null)
  const [files, setFiles] = useState<File[]>([])
  const [order, setOrder] = useState<number[]>([])
  const [pngUrls, setPngUrls] = useState<Map<File, string>>(new Map())
  const [manifest, setManifest] = useState<PngManifest | null>(null)
  const [name, setName] = useState('')
  const [reordered, setReordered] = useState(false)
  const [dragged, setDragged] = useState<number | null>(null)
  const [smooth, setSmooth] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const sources = input?.sources
  const viewpoint = input?.viewpoint
  const pngs = useMemo(() => order.map(index => ({
    file: files[index], preview: pngUrls.get(files[index]) ?? null
  })), [files, order, pngUrls])
  const pngRows = useMemo(() => {
    const names = pngs.map(({ file }) => file.name)
    return manifest?.directions ?? motionPngGroups(names)?.directions ?? (names.length ? [{ id: 'single', names }] : [])
  }, [manifest, pngs])
  const directions = scene?.directions ?? pngRows.map(({ id, names }) => ({
    id, preview: pngs.find(({ file }) => names.includes(file.name))?.preview ?? null
  }))
  const included = viewpoint ? directions.filter(row => motionImportDirection(row.id, viewpoint)) : []
  const omitted = viewpoint ? directions.filter(row => !motionImportDirection(row.id, viewpoint)) : []
  const defaultName = scene?.name.normalize('NFC') ?? motionPngName(files.map(file => file.name))
  const pngPreview = useMemo(() => {
    const base = viewpoint?.camera === 'side' ? 'e' : viewpoint?.base
    const row = pngRows.find(({ id }) => id === base || id === 'single')
    if (!row) return null
    const times = manifest?.directions.find(({ id }) => id === row.id)?.durations
    const entries = row.names.map((name, index) => ({
      index: pngs.findIndex(({ file }) => file.name === name),
      durationMs: times ? times[index] : MOTION_PNG_DURATION_MS
    }))
    if (reordered || !manifest) entries.sort((a, b) => a.index - b.index)
    const frames = entries.flatMap(({ index, durationMs }) => {
      const preview = pngs[index]?.preview
      return preview && durationMs !== null ? [{ preview, durationMs }] : []
    })
    return frames.length === row.names.length && frames.length > 0 ? { frames, loop: manifest?.loop ?? true } : null
  }, [viewpoint, pngRows, pngs, manifest, reordered])
  const preview = scene ? scenePreview : pngPreview
  const canConfirm = viewpoint && name.trim() && included.length > 0 && (scene || pngs.length >= 2)

  useEffect(() => {
    dialog.current?.showModal()
    let active = true
    void window.aixelMotions.importSources({ root, assetId }).then(result => { if (active) setInput(result) }, error => {
      if (active) setError(messageOf(error))
    })
    return () => { active = false }
  }, [root, assetId])

  useEffect(() => {
    const urls = new Map(files.map(file => [file, URL.createObjectURL(file)]))
    setPngUrls(urls)
    return () => { for (const url of urls.values()) URL.revokeObjectURL(url) }
  }, [files])

  useEffect(() => {
    setScenePreview(null)
    if (!scene) return
    let active = true
    void window.aixelMotions.importPreview({ root, assetId }, scene.version).then(result => {
      if (active) setScenePreview(result)
    }, error => {
      if (active) setError(messageOf(error))
    })
    return () => { active = false }
  }, [root, assetId, scene])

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
    let parsed: PngManifest | null = null
    const [manifestFile] = metadata
    if (manifestFile) {
      try {
        const data = asRecord(JSON.parse(await manifestFile.text()), 'set.json')
        const directions = asArray(data.directions, '방향').map(value => {
          const row = asRecord(value, '방향')
          const frames = asArray(row.frames, '컷').map(value => asRecord(value, '컷'))
          return {
            id: asString(row.id, '방향 이름'),
            names: frames.map(frame => asString(frame.file, '컷 파일')),
            durations: frames.map(({ durationMs }) =>
              typeof durationMs === 'number' && Number.isInteger(durationMs) && durationMs >= 20 && durationMs <= 60000 ? durationMs : null)
          }
        })
        parsed = { file: manifestFile, directions, loop: data.loop !== false }
        const names = directions.flatMap(row => row.names)
        const order = (file: File) => names.includes(file.name) ? names.indexOf(file.name) : names.length
        next.sort((a, b) => order(a) - order(b))
      } catch {
        setError('set.json에서 컷 순서를 읽을 수 없습니다.')
        return
      }
    }
    setScene(null)
    setFiles(next)
    setOrder(next.map((_file, index) => index))
    setManifest(parsed)
    setName(motionPngName(next.map(file => file.name)))
    setReordered(false)
    setError(next.length < 2 ? 'PNG를 두 장 이상 놓아 주세요.' : '')
  }

  const move = (index: number, to: number) => {
    if (to < 0 || to >= pngs.length || index === to || busy) return
    const next = [...order]
    const [fileIndex] = next.splice(index, 1)
    next.splice(to, 0, fileIndex)
    setOrder(next)
    setReordered(true)
  }

  const confirm = async () => {
    if (busy || !canConfirm) return
    setError('')
    setBusy(true)
    try {
      const orderedFiles = pngs.map(({ file }) => file)
      if (manifest) orderedFiles.push(manifest.file)
      const request = scene ? { scene: scene.version }
        : { files: await Promise.all(orderedFiles.map(async file => ({ name: file.name, bytes: await file.arrayBuffer() }))), reordered }
      done(await window.aixelMotions.importFrames({ root, assetId }, { ...request, ...(name !== defaultName && { name }), smooth }))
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
        <button type="button" className="ws-btn" disabled={busy} aria-pressed={scene === row} onClick={() => {
          setScene(row)
          setFiles([])
          setOrder([])
          setManifest(null)
          setName(row.name.normalize('NFC'))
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
      {pngs.map(({ file, preview }, index) => <li key={order[index]} tabIndex={0} title={file.name}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          move(index, index + (event.key === 'ArrowLeft' ? -1 : 1))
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
        }}>
        {preview && <img src={preview} alt={file.name} draggable={!busy} />}
        <span>{manifest ? manifest.directions.flatMap(row => row.durations.filter((_ms, cut) => row.names[cut] === file.name))
          .map(ms => ms === null ? '시간 없음' : `${ms}ms`).join(' · ') || '시간 없음' : `${MOTION_PNG_DURATION_MS}ms`}</span>
      </li>)}
    </ol>}
    {directions.length > 0 && viewpoint && [
      { title: '사용할 방향', rows: included },
      { title: '제외할 방향', rows: omitted }
    ].map(({ title, rows }) => <section key={title} aria-label={title} className="motion-import-directions">
      <h3>{title}</h3>
      {rows.length ? <ul>{rows.map(({ id, preview }, index) => <li key={`${id}-${index}`}>
        {preview && <img className="motion-import-preview" src={preview} alt="" />}
        {DIRECTION_WORDS[(id === 'single' ? viewpoint.base : id) as Direction] ?? id}
      </li>)}</ul> : <p>없음</p>}
    </section>)}
    {preview && <MotionPreview {...preview} />}
    {(scene || pngs.length > 0) && <label className="motion-import-name">동작 이름
      <input className="input" value={name} disabled={busy} onChange={event => { setName(event.currentTarget.value); setError('') }} />
    </label>}
    <label className="motion-import-smooth"><input type="checkbox" checked={smooth} disabled={busy}
      onChange={event => setSmooth(event.currentTarget.checked)} /> 외곽 부드럽게</label>
    {error && <p role="alert">{error}</p>}
    <div className="motion-import-actions">
      <button type="button" className="ws-btn" disabled={busy} onClick={close}>닫기</button>
      <button type="button" className="ws-next" disabled={busy || !canConfirm} onClick={() => void confirm()}>{busy ? '가져오는 중' : '동작으로 확정'}</button>
    </div>
  </dialog>
}
