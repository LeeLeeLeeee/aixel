import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PathListItem } from '../../shared/effectPaths'
import type { StageCompare } from '../../shared/effectStage'
import { COLOR_PRESETS, COLOR_PRESET_LABELS, type ColorPreset } from '../../shared/effectSets'
import type { EffectEditorAction, EffectEditorView } from '../../shared/effects/editor'
import type { PathRef } from '../../shared/effects/paths'
import { newEffectLayer, STYLE_LABEL, TEMPLATES, type StartShape } from '../../shared/effects/params'
import type { EffectFile, EffectLayer } from '../../shared/effects/types'
import { ValueEffectsWorkspace } from '../workspace/effects/ValueEffectsWorkspace'
import type { MethodEditorProps } from '../editor/methodEditors'
import { EffectSendDialog, useEffectSendGame } from './EffectSendDialog'
import { openPathEditor } from './pathNav'
import { valueStageEffect } from './valueStageEffect'
import './valueEditor.css'

type Action = EffectEditorAction extends infer T ? T extends { hash: string } ? Omit<T, 'hash'> : never : never

function assignLayerOrder(layers: EffectLayer[]): EffectLayer[] {
  return layers.map((layer, i) => ({ ...layer, order: layer.order < 0 ? i - layers.length : i }))
}

export function ValueEditor({ target, onBack, onOpen, note }: MethodEditorProps & {
  onOpen: (assetId: string) => void; note?: string | null
}): React.JSX.Element {
  const { root, assetId, stageId } = target
  const [view, setView] = useState<EffectEditorView | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [paths, setPaths] = useState<PathListItem[] | null>(null)
  const [path, setPath] = useState<PathRef | null>(null)
  const [revisions, setRevisions] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const gameCheck = useEffectSendGame(root, view?.profile?.gameId ?? null)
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
  const addLayer = (kind: StartShape | 'stroke'): void => {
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
  const baked = layers.filter((layer) => !layer.hidden && view.touchStatuses.some((touch) => touch.layerId === layer.id && touch.state === 'attached'))
  const gameId = gameCheck.selected
  const sendDialog = sending && latest !== undefined ? <EffectSendDialog root={root} title={document.name} entries={[{ assetId, version: latest }]}
      summary={baked.length ? `컷 그림으로 구워 보내기 · ${baked.map(({ style }) => STYLE_LABEL[style]).join(', ')}` : undefined}
      gameCheck={gameCheck} onClose={() => setSending(false)}
      onEdit={(editedId) => { setSending(false); if (editedId !== assetId) onOpen(editedId) }} onSent={() => void reload()} /> : null

  return <ValueEffectsWorkspace target={target} view={view} gameId={gameId} profileRevision={gameCheck.revision} layers={layers} selected={selected} busy={busy}
    note={error ?? message} compare={compare} onCompare={setCandidateCompare} onBack={onBack}
    onPick={setSelectedId} onAdd={addLayer} onLayer={updateLayer} onLayers={updateLayers} onMove={moveLayer} onCopy={copyLayer}
    onDrawPath={() => { if (selected?.style === 'stroke') drawPath(selected) }}
    onUse={useCandidate} onSeed={changeSeed} onExtra={openExtra} onSave={() => void act({ type: 'save' })}
    onUndo={undo} onRedo={redo} onSend={() => setSending(true)} onTouch={act}
    extras={paths ? pathOptions : form ? extraForm : null} dialog={sendDialog} />
}
