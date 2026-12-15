import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PathListItem } from '../../shared/effectPaths'
import type { StageCompare } from '../../shared/effectStage'
import { COLOR_PRESETS, COLOR_PRESET_LABELS, type ColorPreset } from '../../shared/effectSets'
import type { EffectEditorAction, EffectEditorView } from '../../shared/effects/editor'
import type { PathRef } from '../../shared/effects/paths'
import { newEffectLayer, START_SHAPES, STYLE_LABEL, TEMPLATES, type StartShape } from '../../shared/effects/params'
import type { EffectFile, EffectLayer } from '../../shared/effects/types'
import { useStageSettings } from '../common/StageSettings'
import { ValueEffectsWorkspace } from '../workspace/effects/ValueEffectsWorkspace'
import type { MethodEditorProps } from '../editor/methodEditors'
import { EffectSendDialog, EffectSendNext, EffectSendTodo } from './EffectSendDialog'
import { EffectStageHost } from './EffectStage'
import { ValueCandidates } from './ValueCandidates'
import { openPathEditor } from './pathNav'
import { ValueFields } from './ValueFields'
import { valueStageEffect } from './valueStageEffect'
import './valueEditor.css'

type Action = EffectEditorAction extends infer T ? T extends { hash: string } ? Omit<T, 'hash'> : never : never

function assignLayerOrder(layers: EffectLayer[]): EffectLayer[] {
  return layers.map((layer, i) => ({ ...layer, order: layer.order < 0 ? i - layers.length : i }))
}

function LayersTimeline({ layers, onPick }: { layers: EffectLayer[]; onPick: (id: string) => void }): React.JSX.Element {
  const duration = Math.max(1, ...layers.map((layer) => layer.delayMs + layer.params.lifeMs))
  return <div className="value-timeline">
    <div className="value-timeline-label"><strong>레이어 시간 띠</strong><span>0–{duration} ms</span></div>
    {layers.map((layer, i) => <button type="button" className="value-time-row" style={{ minHeight: 36 }} key={layer.id} onClick={() => onPick(layer.id)}
      aria-label={`${i + 1} ${STYLE_LABEL[layer.style]}, ${layer.delayMs}–${layer.delayMs + layer.params.lifeMs} 밀리초`}>
      <span>{i + 1}</span><span className="value-time-track">
        <span className="value-time-span" style={{ left: `${100 * layer.delayMs / duration}%`, width: `${100 * layer.params.lifeMs / duration}%` }} />
      </span>
    </button>)}
  </div>
}

export function ValueEditor({ target, onBack, onOpen, note }: MethodEditorProps & {
  onOpen: (assetId: string) => void; note?: string | null
}): React.JSX.Element {
  const { root, assetId, stageId } = target
  const { settings } = useStageSettings()
  const [classic, setClassic] = useState(false)
  const [view, setView] = useState<EffectEditorView | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [kindToAdd, setKindToAdd] = useState<StartShape | 'stroke'>('ring')
  const [paths, setPaths] = useState<PathListItem[] | null>(null)
  const [path, setPath] = useState<PathRef | null>(null)
  const [revisions, setRevisions] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState<{ id: string | null } | null>(null)
  const [sendGame, setSendGame] = useState<{ id: string | null } | null>(null)
  const [sentVersion, setSentVersion] = useState<number | null>(null)
  const [form, setForm] = useState<'shape' | 'variant' | null>(null)
  const [formName, setFormName] = useState('')
  const [preset, setPreset] = useState<ColorPreset>('ice')
  const [error, setError] = useState<string | null>(note ?? null)
  const [message, setMessage] = useState<string | null>(null)
  const [candidateCompare, setCandidateCompare] = useState<StageCompare | null>(null)
  const [compareVersion, setCompareVersion] = useState<number | null>(null)
  const [comparison, setComparison] = useState<EffectFile | null>(null)
  const pending = useRef(false)
  const api = window.aixelEffectEditor
  const reload = useCallback(async () => {
    const result = await api.open({ root, assetId, stageId })
    if (result.ok) setView(result.value)
    else setError(result.error)
  }, [api, root, assetId, stageId])

  useEffect(() => { void reload() }, [reload])
  useEffect(() => {
    if (compareVersion === null) return
    let active = true
    void api.version({ root, assetId, stageId }, compareVersion).then((result) => {
      if (!active) return
      if (result.ok) setComparison(result.value)
      else setError(result.error)
    })
    return () => { active = false }
  }, [api, assetId, compareVersion, root, stageId])

  const run = useCallback(async (task: () => Promise<void>) => {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      await task()
      return true
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }, [])
  const act = useCallback(async (action: Action, hash = view?.hash): Promise<boolean> => {
    if (!hash) return false
    return run(async () => {
      const result = await api.act({ root, assetId, stageId }, { ...action, hash })
      if (!result.ok) {
        await reload()
        throw new Error(result.error)
      }
      setView(result.value)
    })
  }, [api, assetId, reload, root, run, stageId, view?.hash])
  const document = view?.document
  const palettes = view?.palettes
  const workingEffect = useMemo(() => document?.layers.some((layer) => !layer.hidden)
    ? valueStageEffect(document, palettes) : null, [document, palettes])
  const comparedEffect = useMemo(() => comparison ? valueStageEffect(comparison, palettes) : null, [comparison, palettes])
  const useCandidate = useCallback((file: EffectFile): void => {
    if (document) void act({ type: 'edit', document: { ...file, id: document.id, name: document.name }, reason: '값 후보 쓰기' })
  }, [act, document])

  if (!view || !document) return <main className="page">
    <button type="button" className="btn" onClick={onBack}>라이브러리</button>
    <p role={error ? 'alert' : 'status'}>{error ?? '값 이펙트 여는 중'}</p>
  </main>

  const layers = [...document.layers].sort((a, b) => a.order - b.order)
  const selected = layers.find((layer) => layer.id === selectedId) ?? layers[0]
  const latest = view.versions.at(-1)
  const edit = (next: EffectFile, reason: string) => void act({ type: 'edit', document: next, reason })
  const updateLayers = (next: EffectLayer[], reason: string) => edit({ ...document, layers: next }, reason)
  const updateLayer = (next: EffectLayer, reason: string) => updateLayers(layers.map((layer) => layer.id === next.id ? next : layer), reason)
  const layerId = () => `layer-${crypto.randomUUID()}`
  const addLayer = (kind: StartShape | 'stroke' = kindToAdd): void => {
    if (kind === 'stroke') {
      void run(async () => {
        const result = await window.aixelEffectPath.list(root)
        if (!result.ok) throw new Error(result.error)
        setPaths(result.value.paths)
        setPath(null)
        setRevisions([])
      })
      return
    }
    const layer = newEffectLayer(layerId(), TEMPLATES[kind])
    setSelectedId(layer.id)
    updateLayers(assignLayerOrder([...layers, layer]), '층 더하기')
  }
  const moveLayer = (index: number, by: -1 | 1): void => {
    const next = [...layers]
    const from = next[index]
    const to = next[index + by]
    if (!from || !to || (from.order < 0) !== (to.order < 0)) return
    next[index] = to
    next[index + by] = from
    updateLayers(assignLayerOrder(next), '층 순서 바꾸기')
  }
  const copyLayer = (index: number): void => {
    const copy = { ...layers[index], id: layerId() }
    setSelectedId(copy.id)
    updateLayers(assignLayerOrder([...layers.slice(0, index + 1), copy, ...layers.slice(index + 1)]), '층 복제')
  }
  const compare: StageCompare | null = candidateCompare ?? (view.versions.length ? {
    choices: view.versions.map((version) => ({ key: String(version), label: `${version}판` })),
    picked: compareVersion === null ? null : String(compareVersion),
    onPick: (key) => { setComparison(null); setCompareVersion(key ? Number(key) : null) },
    effect: comparedEffect
  } : null)
  const drawPath = (layer?: Extract<EffectLayer, { style: 'stroke' }>): void => {
    void run(async () => {
      const result = await window.aixelEffectStage.readPreview(root, assetId)
      const preview = result.ok ? result.value : null
      openPathEditor({
        target: { kind: 'valueLayer', assetId, name: document.name, layerId: layer?.id },
        open: layer?.path,
        use: 'weaponTip',
        backdrop: preview?.attacker ? {
          characterAssetId: preview.attacker.assetId, motion: preview.attacker.motion, startCut: preview.startCut
        } : undefined
      })
    })
  }
  const pickPath = (pathId: string): void => {
    setPath(null)
    setRevisions([])
    if (!pathId) return
    void run(async () => {
      const result = await window.aixelEffectPath.revisions(root, pathId)
      if (!result.ok) throw new Error(result.error)
      setRevisions(result.value)
      const revision = result.value[0]
      if (revision !== undefined) setPath({ pathId, revision })
    })
  }
  const attachPath = (ref: PathRef): void => {
    void run(async () => {
      const result = await window.aixelEffectPath.attach(root, ref, { kind: 'valueLayer', assetId, name: document.name })
      if (!result.ok) throw new Error(result.error)
      setPaths(null)
      await reload()
    })
  }
  const startForm = (next: 'shape' | 'variant'): void => {
    setForm(next)
    setFormName(document.name)
  }
  const saveExtra = (): void => {
    const name = formName.trim()
    if (!name) return
    void run(async () => {
      if (form === 'shape') {
        const result = await window.aixelStartShapes.saveFrom(root, { assetId, name })
        if (!result.ok) throw new Error(result.error)
        setMessage(`시작 모양 저장 · ${result.value.name}`)
      } else if (form === 'variant') {
        const result = await window.aixelEffectSets.makeEffectVariant(root, assetId, { name, swap: { kind: 'preset', preset } })
        if (!result.ok) throw new Error(result.error)
        onOpen(result.value.assetId)
      }
      setForm(null)
    })
  }

  const pathOptions = paths ? <div className="value-row">
      {paths.length ? <select className="input" aria-label="붙일 경로" value={path?.pathId ?? ''} onChange={(event) => pickPath(event.target.value)}>
        <option value="">경로 고르기</option>
        {paths.map(({ pathId, name }) => <option key={pathId} value={pathId}>{name}</option>)}
      </select> : <span className="hint">저장한 경로 없음</span>}
      {path ? <>
        <select className="input" aria-label="붙일 경로 판" value={path.revision}
          onChange={(event) => setPath({ ...path, revision: Number(event.target.value) })}>
          {revisions.map((revision) => <option key={revision} value={revision}>{revision}판</option>)}
        </select>
        <button type="button" className="btn" onClick={() => attachPath(path)}>경로 붙이기</button>
      </> : null}
      <button type="button" className="btn" onClick={() => drawPath()}>경로 그리기</button>
      <button type="button" className="btn" onClick={() => setPaths(null)}>취소</button>
    </div> : null
  const extraForm = form ? <div className="value-row">
      <label>이름 <input className="input" maxLength={40} value={formName} onChange={(event) => setFormName(event.target.value)} /></label>
      {form === 'variant' ? <select className="input" aria-label="바꿀 색" value={preset}
        onChange={(event) => setPreset(event.target.value as ColorPreset)}>
        {COLOR_PRESETS.map((color) => <option key={color} value={color}>{COLOR_PRESET_LABELS[color]}</option>)}
      </select> : null}
      <button type="button" className="btn" disabled={!formName.trim()} onClick={saveExtra}>{form === 'shape' ? '시작 모양 저장' : '변형 만들기'}</button>
      {form === 'shape' ? <span className="hint">보이는 레이어 {layers.filter((layer) => !layer.hidden).length}개 저장</span> : null}
      <button type="button" className="btn" onClick={() => setForm(null)}>취소</button>
    </div> : null
  const undo = (): void => { if (view.undoId) void act({ type: 'undo', id: view.undoId }) }
  const redo = (): void => { if (view.redoId) void act({ type: 'redo', id: view.redoId }) }
  const changeSeed = (): void => edit({ ...document, seed: crypto.getRandomValues(new Uint32Array(1))[0] }, '흩어지는 모양 바꾸기')
  const openExtra = (extra: 'shape' | 'variant'): void => {
    startForm(extra)
    if (extra === 'variant') setFormName(`${document.name} 얼음`.slice(0, 40))
  }
  const workspace = !!settings?.workspace && !classic
  const baked = workspace ? layers.filter((layer) => !layer.hidden && view.touchStatuses.some((touch) => touch.layerId === layer.id && touch.state === 'attached')) : []
  const gameId = sendGame ? sendGame.id : view.profile?.gameId ?? null
  const sendDialog = sending && latest !== undefined ? <EffectSendDialog root={root} title={document.name} entries={[{ assetId, version: latest }]}
      summary={baked.length ? `컷 그림으로 구워 보내기 · ${baked.map(({ style }) => STYLE_LABEL[style]).join(', ')}` : undefined}
      defaultGameId={sending.id} onGameChange={(id) => setSendGame({ id })} onClose={() => setSending(null)}
      onEdit={(editedId) => { setSending(null); if (editedId !== assetId) onOpen(editedId) }} onSent={() => { setSentVersion(latest); void reload() }} /> : null

  if (workspace) return <ValueEffectsWorkspace target={target} view={view} gameId={gameId} layers={layers} selected={selected} busy={busy}
    note={error ?? message} compare={compare} onCompare={setCandidateCompare} onBack={onBack} onClassic={() => setClassic(true)}
    onPick={setSelectedId} onAdd={addLayer} onLayer={updateLayer} onLayers={updateLayers} onMove={moveLayer} onCopy={copyLayer}
    onDrawPath={() => { if (selected?.style === 'stroke') drawPath(selected) }}
    onUse={useCandidate} onSeed={changeSeed} onExtra={openExtra} onSave={() => void act({ type: 'save' })}
    onUndo={undo} onRedo={redo} onSend={() => setSending({ id: gameId })} onTouch={act}
    extras={paths ? pathOptions : form ? extraForm : null} dialog={sendDialog} />

  return <main className="page value-editor">
    <header className="card value-header">
      <div className="value-row">
        <button type="button" className="btn" onClick={onBack}>라이브러리</button>
        <div><h1>{document.name}</h1><span className="hint">
          값 이펙트 · {latest === undefined ? '확정 판 없음' : `${latest}판`}{view.dirty ? ' · 고친 것 있음' : ''}
        </span></div>
      </div>
      <div className="value-row">
        <button type="button" className="btn" disabled={busy || !view.undoId}
          onClick={undo}>되돌리기</button>
        <button type="button" className="btn" disabled={busy || !view.redoId}
          onClick={redo}>다시 하기</button>
        <button type="button" className="btn-primary" disabled={busy || !view.dirty || view.blockers.length > 0}
          onClick={() => void act({ type: 'save' })}>판으로 저장</button>
        <button type="button" className="btn" disabled={busy || latest === undefined} onClick={() => setSending({ id: gameId })}>게임에 보내기</button>
      </div>
    </header>
    <p className="value-notice hint" role={error ? 'alert' : 'status'}>{error ?? message}</p>
    <div className="value-editor-grid">
      <div className="value-column">
        <section className="card" aria-label="레이어">
          <h2>레이어</h2>
          <fieldset className="value-editable" disabled={busy}>
            <div className="value-row">
              <select className="input" aria-label="더할 레이어" value={kindToAdd} onChange={(event) => {
                setKindToAdd(event.target.value as StartShape | 'stroke')
                setPaths(null)
              }}>
                {START_SHAPES.map((style) => <option key={style} value={style}>{STYLE_LABEL[style]}</option>)}
                <option value="stroke">{STYLE_LABEL.stroke}</option>
              </select>
              <button type="button" className="btn" onClick={() => addLayer()}>레이어 추가</button>
              <button type="button" className="btn" disabled={!workingEffect} onClick={() => startForm('shape')}>시작 모양으로 저장</button>
              <button type="button" className="btn" disabled={latest === undefined}
                onClick={() => openExtra('variant')}>색 변형 만들기</button>
            </div>
            {pathOptions}
            {extraForm}
            {!layers.length ? <p className="hint">레이어 없음</p> : null}
            {layers.map((layer, i) => <div className="value-row value-layer" key={layer.id}>
              <button type="button" className="btn" aria-pressed={selected?.id === layer.id} onClick={() => setSelectedId(layer.id)}>
                {i + 1}. {STYLE_LABEL[layer.style]}<span className="value-layer-picked" aria-hidden={selected?.id !== layer.id}> · 고름</span>
              </button>
              <span>{layer.delayMs} ms · {layer.order < 0 ? '뒤' : '앞'}</span>
              <button type="button" className="btn" onClick={() => updateLayer({ ...layer, hidden: layer.hidden ? undefined : true }, '층 보임 바꾸기')}>
                {layer.hidden ? '숨김' : '보임'}
              </button>
              <button type="button" className="btn" aria-label="레이어 위로" disabled={i === 0 || (layers[i - 1].order < 0) !== (layer.order < 0)}
                onClick={() => moveLayer(i, -1)}>↑</button>
              <button type="button" className="btn" aria-label="레이어 아래로" disabled={i === layers.length - 1 || (layers[i + 1].order < 0) !== (layer.order < 0)}
                onClick={() => moveLayer(i, 1)}>↓</button>
              {layer.style === 'stroke' ? <button type="button" className="btn" onClick={() => drawPath(layer)}>경로 그리기</button> : null}
              <button type="button" className="btn" onClick={() => copyLayer(i)}>복제</button>
              <button type="button" className="btn" onClick={() => updateLayers(layers.filter(({ id }) => id !== layer.id), '층 지우기')}>지우기</button>
            </div>)}
            {layers.length ? <LayersTimeline layers={layers} onPick={setSelectedId} /> : null}
          </fieldset>
        </section>
        {selected ? <section className="card"><fieldset className="value-editable" disabled={busy}>
          <ValueFields key={selected.id} layer={selected} palettes={view.palettes} seed={document.seed} onChange={updateLayer} />
        </fieldset></section> : null}
      </div>
      <div className="value-column">
        <EffectStageHost root={root} assetId={assetId} effect={workingEffect} compare={compare} narrow compact />
        <button type="button" className="btn" disabled={busy || !workingEffect}
          onClick={changeSeed}>다른 모양</button>
        {view.blockers.length ? <section className="card">
          <h2>저장하기 전에</h2>
          <ul>{view.blockers.map((blocker) => <li key={blocker}>{blocker}</li>)}</ul>
        </section> : null}
        {latest !== undefined ? <section className="card">
          <h2>할 일</h2>
          {sentVersion === latest ? <EffectSendNext /> : <EffectSendTodo root={root} assetId={assetId}
            version={latest} defaultGameId={gameId} />}
        </section> : null}
        <ValueCandidates root={root} assetId={assetId} working={document} palettes={view.palettes}
          onUse={useCandidate} onCompare={setCandidateCompare} />
      </div>
    </div>
    {sendDialog}

  </main>
}
