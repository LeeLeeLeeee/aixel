import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { LibraryPalette } from '../../shared/palettes'
import {
  STYLE_INFERENCE_MIN_IMAGES, STYLE_TEST_LIMIT, type LibraryStyle, type StyleDraft, type StyleEdit, type StyleFields,
  type StyleImageRef, type StyleInferenceCancelInput, type StyleListItem, type StyleTarget, type StyleTestResult, type StyleUsage
} from '../../shared/styles'
import { StyleImageInput } from '../common/StyleImageInput'
import { styleDraftSaver } from '../common/styleDraftSaver'
import { LibraryEditorFrame } from './LibraryEditorFrame'
import { useProfileRefresh } from '../useFocus'
import { StyleFieldsForm } from './StyleFieldsForm'
import { StyleError, StyleUseList } from './StyleLibraryParts'
import { StyleTestPanel } from './StyleTestPanel'
import { errorText, MANUAL_FIELDS, sameEdit, styleUses, value } from './styleLibraryModel'
import './styleLibrary.css'

interface Props {
  root: string
  target?: StyleTarget
  onBack: () => void
  onLibrary: () => void
  onSaved?: (style: LibraryStyle) => void
  showUsage?: boolean
}

type DraftContents = Pick<StyleDraft, 'fields' | 'representativeImages' | 'inferred'>
const inferenceMinimum = `서로 다른 그림 ${STYLE_INFERENCE_MIN_IMAGES}장부터`

export function StyleEditor(props: Props) {
  return <StyleEditorScreen key={JSON.stringify([props.root, props.target])} {...props} />
}

async function openStyle(root: string, target?: StyleTarget): Promise<StyleDraft | LibraryStyle> {
  const api = window.aixelStyles
  if (!target) return value(await api.createDraft(root))
  if ('styleId' in target) return value(await api.read(root, target.styleId))
  const draft = value(await api.listDrafts(root)).find((item) => item.draftId === target.draftId)
  if (!draft) throw new Error('화풍 초안을 찾을 수 없습니다.')
  return draft
}

function StyleEditorScreen({ root, target: entry, onBack, onLibrary, onSaved, showUsage }: Props) {
  const api = window.aixelStyles
  const open = useRef<Promise<StyleDraft | LibraryStyle> | null>(null)
  const [testingTab, setTestingTab] = useState(false)
  const [draft, setDraft] = useState<StyleDraft | null>(null)
  const [saved, setSaved] = useState<LibraryStyle | null>(null)
  const [fields, setFields] = useState<StyleFields | null>(null)
  const [images, setImages] = useState<StyleImageRef[]>([])
  const [ai, setAi] = useState<StyleEdit | null>(null)
  const [started, setStarted] = useState(false)
  const [inference, setInference] = useState<'idle' | 'running' | 'failed' | 'stopped'>('idle')
  const [inferError, setInferError] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const inferenceRequest = useRef<StyleInferenceCancelInput | null>(null)
  const [records, setRecords] = useState<StyleTestResult[]>([])
  const [sessionTests, setSessionTests] = useState<string[]>([])
  const [historyRead, setHistoryRead] = useState<{ key: string; error: string }>()
  const [paletteList, setPaletteList] = useState<LibraryPalette[]>([])
  const [paletteError, setPaletteError] = useState('')
  const [paletteReload, setPaletteReload] = useState(0)
  const [sources, setSources] = useState<StyleListItem[]>([])
  const [source, setSource] = useState('')
  const [sourceError, setSourceError] = useState('')
  const [usage, setUsage] = useState<StyleUsage | null>(null)
  const [usageError, setUsageError] = useState('')
  const usageRef = useRef<HTMLElement>(null)
  const profileRefresh = useProfileRefresh(root)
  const [activity, setActivity] = useState<'save' | 'test' | 'remove' | 'leave' | 'stop' | null>(null)
  const [importing, setImporting] = useState(false)
  const [leaveConfirmation, setLeaveConfirmation] = useState<{ back: () => void; overDialog: boolean }>()
  const leaveDialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = leaveDialog.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [leaveConfirmation])
  const [error, setError] = useState('')
  const [draftError, setDraftError] = useState('')
  const [message, setMessage] = useState('')
  const [conflict, setConflict] = useState<LibraryStyle | null>(null)
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const [added, setAdded] = useState('')
  const draftSaver = useRef<ReturnType<typeof styleDraftSaver> | null>(null)
  const draftContents = useRef<DraftContents | null>(null)
  const writes = useRef(Promise.resolve(true))
  const [reload, setReload] = useState(0)
  const [historyReload, setHistoryReload] = useState(0)

  const styleId = saved?.styleId
  const draftId = draft?.draftId
  const target = styleId ? { styleId } : draftId ? { draftId } : null
  const edit: StyleEdit | null = fields && { ...fields, name: fields.name.trim(), representativeImages: images }
  const dirty = !!edit && !!saved && !sameEdit(edit, saved)
  useEffect(() => { if (!dirty) setLeaveConfirmation(undefined) }, [dirty])
  const working = activity !== null || inference === 'running'
  const busy = working || importing
  const enoughImages = new Set(images.map(({ hash }) => hash)).size >= STYLE_INFERENCE_MIN_IMAGES
  const loading = !target && !error
  const first = !!draft && !started
  const historyKey = JSON.stringify([styleId, draftId, historyReload])
  const historyError = historyRead?.key === historyKey ? historyRead.error : ''
  const historyReady = historyRead?.key === historyKey && !historyError

  useEffect(() => {
    let live = true
    open.current ??= openStyle(root, entry)
    void open.current.then((document) => {
      if (!live) return
      if ('styleId' in document) {
        setSaved(document)
        setFields(document)
      } else {
        draftSaver.current = styleDraftSaver(async (next) => value(await api.saveDraft(root, next)), document)
        draftContents.current = { fields: document.fields, representativeImages: document.representativeImages, inferred: document.inferred }
        setDraft(document)
        setFields(document.fields)
        setAi(document.inferred ?? null)
        setStarted(document.fields !== null)
      }
      setImages(document.representativeImages)
    }, (error) => { if (live) setError(errorText(error)) })
    return () => { live = false }
  }, [api, root, entry, reload])

  useEffect(() => {
    if (!styleId && !draftId) return
    let live = true
    const current = styleId ? { styleId } : { draftId: draftId! }
    void api.tests(root, current).then(value).then((items) => {
      if (!live) return
      setRecords(items)
      setHistoryRead({ key: historyKey, error: '' })
    }, (error) => {
      if (!live) return
      setHistoryRead({ key: historyKey, error: errorText(error) })
    })
    return () => { live = false }
  }, [api, root, styleId, draftId, historyKey])

  useEffect(() => {
    let live = true
    void window.aixelPalettes.list(root).then(value).then((palettes) => {
      if (!live) return
      setPaletteList(palettes)
      setPaletteError('')
    }, (error) => { if (live) setPaletteError(errorText(error)) })
    return () => { live = false }
  }, [root, paletteReload, profileRefresh])

  useEffect(() => {
    if (!first) return
    let live = true
    void api.list(root).then(value).then((result) => {
      if (!live) return
      setSources(result.styles)
      setSourceError('')
    }, (error) => { if (live) setSourceError(errorText(error)) })
    return () => { live = false }
  }, [api, root, first, profileRefresh])

  useEffect(() => {
    if (inference !== 'running') return
    const startedAt = Date.now()
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [inference])

  useEffect(() => {
    if (!styleId) return
    let live = true
    void api.usage(root, styleId).then(value).then((result) => {
      if (!live) return
      setUsageError('')
      setUsage(result)
    }, (error) => { if (live) setUsageError(errorText(error)) })
    return () => { live = false }
  }, [api, root, styleId, profileRefresh])

  useEffect(() => {
    if (showUsage && usageRef.current) usageRef.current.focus()
  }, [showUsage, styleId])

  function queueDraftSave(change: Partial<DraftContents>) {
    const saver = draftSaver.current
    if (!saver || !draftContents.current) return
    const contents = { ...draftContents.current, ...change }
    draftContents.current = contents
    writes.current = saver.update((latest) => ({ ...latest, ...contents })).then(() => {
      setDraftError('')
      return true
    }, (error) => {
      setDraftError(errorText(error))
      return false
    })
  }

  async function flushDraft(): Promise<boolean> {
    if (await writes.current) return true
    queueDraftSave({})
    return writes.current
  }

  function changeFields(next: StyleFields) {
    setFields(next)
    setAdded('')
    setMessage('')
    queueDraftSave({ fields: next })
  }

  function changeImages(representativeImages: StyleImageRef[]) {
    setImages(representativeImages)
    setAdded('')
    setMessage('')
    queueDraftSave({ representativeImages })
  }

  async function infer() {
    if (!draft || !enoughImages || busy) return
    const request = { root, target: { draftId: draft.draftId }, runId: crypto.randomUUID() }
    inferenceRequest.current = request
    setStarted(true)
    setElapsed(0)
    setInference('running')
    setInferError('')
    try {
      const result = await api.infer({ ...request, images })
      if (inferenceRequest.current !== request) return
      if (!result.ok && result.canceled) {
        setInference('stopped')
        return
      }
      const inferred = { ...(fields ?? MANUAL_FIELDS), ...value(result) }
      const baseline = { ...inferred, representativeImages: images }
      setAi(baseline)
      setFields(inferred)
      setInferError('')
      queueDraftSave({ fields: inferred, inferred: baseline })
      setInference('idle')
    } catch (error) {
      if (inferenceRequest.current !== request) return
      setInferError(errorText(error))
      setInference('failed')
    } finally {
      if (inferenceRequest.current === request) inferenceRequest.current = null
    }
  }

  async function stopInference() {
    const request = inferenceRequest.current
    if (!request || activity) return
    setActivity('stop')
    setInferError('')
    try {
      value(await api.cancelInfer(request))
      if (inferenceRequest.current === request) {
        inferenceRequest.current = null
        setInference('stopped')
      }
    } catch (error) {
      setInferError(errorText(error))
    } finally {
      setActivity(null)
    }
  }

  function leave(back: () => void, discard = false): boolean {
    if (busy) return false
    if (dirty && !discard) {
      if (!leaveConfirmation) setLeaveConfirmation({ back, overDialog: !!document.querySelector('dialog:modal') })
      return false
    }
    setLeaveConfirmation(undefined)
    if (!draft) {
      back()
      return true
    }
    void leaveDraft(draft, back, discard)
    return false
  }

  async function leaveDraft(draft: StyleDraft, back: () => void, discard: boolean): Promise<void> {
    setActivity('leave')
    setError('')
    try {
      if (discard || (!images.length && !fields)) {
        await writes.current
        value(await api.discardDraft(root, draft.draftId))
      } else if (!(await flushDraft())) {
        return
      }
      back()
    } catch (error) {
      setError(errorText(error))
    } finally {
      setActivity(null)
    }
  }

  function finishFirst(style: LibraryStyle) {
    draftSaver.current = null
    draftContents.current = null
    setSaved(style)
    setDraft(null)
    setFields(style)
    setImages(style.representativeImages)
    setDraftError('')
    setMessage('1판 저장됨')
    onSaved?.(style)
  }

  async function duplicate() {
    const existing = sources.find((style) => style.styleId === source)
    if (!existing || busy) return
    setActivity('save')
    setError('')
    try {
      if (!(await flushDraft())) return
      const style = value(await api.duplicate(root, { styleId: existing.styleId, version: existing.version }, `${existing.name} 복제`))
      setRecords([])
      finishFirst(style)
      if (draft && !images.length) value(await api.discardDraft(root, draft.draftId))
    } catch (error) {
      setError(errorText(error))
    } finally {
      setActivity(null)
    }
  }

  async function save() {
    if (!edit?.name || busy) return
    setActivity('save')
    setError('')
    setMessage('')
    try {
      if (!saved && draft) {
        if (!(await flushDraft())) return
        const latest = draftSaver.current?.latest() ?? draft
        finishFirst(value(await api.publishDraft(root, draft.draftId, edit, latest.revision)))
        return
      }
      if (!saved) return
      const response = await api.save(root, saved.styleId, saved.version, edit)
      if (!response.ok) {
        const latest = await api.read(root, saved.styleId)
        if (latest.ok && latest.value.version !== saved.version) {
          setConflict(latest.value)
          setError(response.error)
          return
        }
      }
      const next = value(response)
      setSaved(next)
      setFields(next)
      setImages(next.representativeImages)
      setSessionTests([])
      setLeaveConfirmation(undefined)
      setMessage(`${next.version}판 저장됨`)
    } catch (error) {
      setError(errorText(error))
    } finally {
      setActivity(null)
    }
  }

  async function requestTest(subject: string): Promise<string> {
    if (!target || !edit?.name || busy || !historyReady) return ''
    setActivity('test')
    try {
      const version = saved && !dirty ? saved.version : null
      const result = value(await api.test({ root, target, subject, version, edit }))
      setRecords((items) => [...items, result].slice(-STYLE_TEST_LIMIT))
      if (saved && version === null) setSessionTests((ids) => [...ids, result.testId].slice(-STYLE_TEST_LIMIT))
      return ''
    } catch (error) {
      return errorText(error)
    } finally {
      setActivity(null)
    }
  }

  async function removeTest(testId: string): Promise<string> {
    if (!target || busy || !historyReady) return ''
    setActivity('remove')
    try {
      value(await api.removeTest(root, target, testId))
      setRecords((items) => items.filter((item) => item.testId !== testId))
      return ''
    } catch (error) {
      return errorText(error)
    } finally {
      setActivity(null)
    }
  }

  async function removeStyle() {
    if (!saved || busy) return
    if (!confirmRemoval) {
      setConfirmRemoval(true)
      return
    }
    setActivity('remove')
    setError('')
    setConfirmRemoval(false)
    try {
      const result = value(await api.remove(root, saved.styleId))
      if (result.deleted) onBack()
      else setUsage(result)
    } catch (error) {
      setError(errorText(error))
    } finally {
      setActivity(null)
    }
  }

  const title = saved?.name ?? '새 화풍'
  const canTest = !!edit?.name
  const blocked = !!usage && (usage.assets.length > 0 || usage.profiles.length > 0)
  const stage = activity === 'stop' ? '초안 채우기 그만두는 중'
    : inference === 'running' ? `초안 채우는 중 · ${elapsed}초`
    : inference === 'failed' ? '초안 채우지 못함'
    : inference === 'stopped' ? '초안 채우기 그만둠' : ''
  const inferenceStatus = draft && <div className="style-actions style-inference-status">
    <span role="status" className={inferError ? 'style-warning' : ''}>{stage}</span>
    <StyleError error={inferError} />
    {stage && inference !== 'running' && <div className="style-actions style-inference-actions">
      <button type="button" className="btn" onClick={() => {
        setTestingTab(false)
        setInference('idle')
        setInferError('')
        changeFields(MANUAL_FIELDS)
      }} disabled={busy}>직접 채우기</button>
      {!enoughImages && <span className="style-note">{inferenceMinimum}</span>}
      <button type="button" className="btn btn-primary" disabled={!enoughImages || busy} onClick={() => void infer()}>다시 시도</button>
    </div>}
  </div>
  const saveStatus = activity === 'save' ? '저장하는 중'
    : conflict ? `최신 판 ${conflict.version}판 · 지금 고친 값은 다시 읽으면 지워집니다.`
    : first && !enoughImages ? inferenceMinimum
    : message || (target && !first && !canTest && fields ? '화풍 이름 필요'
      : saved ? dirty ? '바뀜 · 저장 전' : '바뀐 값 없음' : '')

  const pictureInput = target && <section className={`card style-representative ${first ? 'style-representative-start' : ''}`}
    aria-label={first ? '그림 넣기' : undefined}>
    <div className="style-card-title"><h2>{first ? '그림 넣기' : '대표 그림'}</h2><small>{images.length}장</small></div>
    <StyleImageInput root={root} target={target} images={images} disabled={working} minImages={first ? STYLE_INFERENCE_MIN_IMAGES : undefined}
      minimumStatus={inferenceMinimum} onChange={changeImages} onBusyChange={setImporting} />
    {added && <span className="style-note" role="status">{added}</span>}
  </section>

  const leaveControls = dirty && leaveConfirmation && <>
    <span className="style-warning" role="status">저장하지 않은 수정이 있습니다.</span>
    <button type="button" className="btn" disabled={busy} onClick={() => leave(leaveConfirmation.back, true)}>수정 버리고 나가기</button>
    <button type="button" className="btn" onClick={() => setLeaveConfirmation(undefined)}>계속 고치기</button>
  </>
  return <LibraryEditorFrame className="style-editor" onLeave={leave} top={{
    root,
    localWork: inference === 'running' ? '초안 채우는 중' : activity === 'test' ? '시험 그림 그리는 중' : undefined,
    crumbs: [
      { label: '라이브러리', onClick: () => void leave(onLibrary), disabledWhy: busy ? '처리 중' : null },
      { label: '화풍', onClick: () => void leave(onBack), disabledWhy: busy ? '처리 중' : null },
      { label: title }
    ]
  }}>
    <header className="style-editor-heading">
      <h1>{title}</h1>
      <span className="style-note" role="status">{saved
        ? `${saved.version}판${usage ? ` · ${styleUses(usage)}` : ''}` : ai ? '초안 채움' : fields ? '저장 전' : ''}</span>
      {target && !first && <div className="lib-tabs" role="tablist" aria-label="화풍 편집">
        <button type="button" className="lib-tab" role="tab" aria-selected={!testingTab} onClick={() => setTestingTab(false)}>화풍 기준</button>
        <button type="button" className="lib-tab" role="tab" aria-label="시험 그림" aria-selected={testingTab} onClick={() => setTestingTab(true)}>시험 그림{activity === 'test' && ' · 요청 중'}</button>
      </div>}
    </header>
    <main className="page style-editor-page">
      {loading && <span role="status">화풍 읽는 중</span>}
      {!target && error && <div className="style-actions">
        <span role="status">{error}</span>
        <button className="btn" type="button" onClick={() => { setError(''); open.current = null; setReload((n) => n + 1) }}>다시 읽기</button>
      </div>}
      {target && (first ? <div className="style-editor-grid style-start">
        {pictureInput}
        <div className="style-editor-column">
          <section className="card style-next" aria-label="다음 순서">
            <h2>다음 순서</h2>
            <ul><li>서로 다른 그림 {STYLE_INFERENCE_MIN_IMAGES}장 이상 넣기</li><li>AI 초안 채우기</li><li>시험 그림으로 값 다듬기</li><li>저장 · 1판</li></ul>
          </section>
          <section className="card style-duplicate" aria-label="복제">
            <h2>복제</h2>
            <div className="style-actions">
              <select aria-label="복제할 화풍" value={source} disabled={busy} onChange={(event) => setSource(event.target.value)}>
                <option value="">고르지 않음</option>
                {sources.map((style) => <option key={style.styleId} value={style.styleId}>{style.name} · {style.version}판</option>)}
              </select>
              <button type="button" className="btn" disabled={!source || busy} onClick={() => void duplicate()}>복제</button>
              <span className="style-note">{sourceError ? '복제할 화풍을 읽을 수 없음' : !source ? '고를 화풍 필요' : ''}</span>
              <StyleError error={sourceError} />
            </div>
          </section>
        </div>
      </div> : <div className="style-editor-grid">
        <div className="style-editor-column" role="tabpanel" aria-label="화풍 기준" hidden={testingTab}>
          <StyleFieldsForm root={root} fields={fields} baseline={saved ?? ai} palettes={paletteList} ai={!!ai && !saved} disabled={busy}
            paletteError={paletteError} onRetryPalettes={() => setPaletteReload((n) => n + 1)}
            status={!testingTab && inferenceStatus} onChange={changeFields} />
          {saved && <section className="card style-usage" aria-label="이 화풍을 쓰는 에셋" ref={usageRef} tabIndex={-1}>
            <div className="style-card-title"><h2>이 화풍을 쓰는 에셋</h2><small>{usage?.assets.length}</small></div>
            {usage && <StyleUseList usage={usage} />}
            <div className="style-actions">
              <button type="button" className="btn" disabled={busy || !usage || blocked || !!usageError}
                onClick={() => void removeStyle()}>{confirmRemoval ? '화풍 지우기 확인' : '화풍 지우기'}</button>
              {confirmRemoval && <button type="button" className="btn" onClick={() => setConfirmRemoval(false)}>취소</button>}
              <span className="style-warning" role="status">{usageError ? `지울 수 없음 · ${usageError}`
                : blocked ? `지울 수 없음 · ${styleUses(usage)}` : confirmRemoval ? '화풍과 시험 기록을 지웁니다.' : ''}</span>
            </div>
          </section>}
        </div>
        {pictureInput}
        <div className="style-editor-column" role="tabpanel" aria-label="시험 그림" hidden={!testingTab}>
          {testingTab && stage && inferenceStatus}
          <StyleTestPanel root={root} target={target} records={historyReady ? records : []} ready={canTest} baseline={ai}
            saved={saved} sessionTests={sessionTests} hasFields={!!fields} images={images} palettes={paletteList}
            testing={activity === 'test'} disabled={busy || !historyReady} historyStatus={historyReady || historyError ? '' : '시험 기록 읽는 중'}
            onTest={requestTest} onRemove={removeTest} onAdd={(test) => {
              changeImages([...images, { ...test.image, name: `시험 ${test.number}` }])
              setTestingTab(false)
              setAdded(`시험 ${test.number} 더함`)
            }} />
          {historyError && <div className="style-actions"><span role="status">시험 기록 읽기 실패</span><StyleError error={historyError} />
            <button type="button" className="btn" disabled={busy} onClick={() => setHistoryReload((n) => n + 1)}>기록 다시 읽기</button></div>}
        </div>
      </div>)}
    </main>
    <footer className="style-editor-footer">
      <div className="style-actions">
        <button type="button" className="btn" disabled={activity !== null || importing} onClick={() => {
          if (inference === 'running') void stopInference()
          else void leave(onBack)
        }}>{saved ? '취소' : '그만두기'}</button>
        {draft && <button type="button" className="btn" disabled={busy} onClick={() => {
          if (window.confirm('화풍 초안을 버릴까요?')) void leave(onBack, true)
        }}>초안 버리기</button>}
        {leaveConfirmation?.overDialog ? <dialog ref={leaveDialog} className="card open-request-confirm"
          role="alertdialog" aria-label="저장하지 않은 화풍 수정" onCancel={(event) => {
            event.preventDefault()
            setLeaveConfirmation(undefined)
          }}>{leaveControls}</dialog> : leaveControls}
      </div>
      <div className="style-actions style-footer-right">
        {dirty && usage && usage.assets.length > 0 && <span className="style-note">쓰는 에셋 {usage.assets.length} · 기존 판 유지</span>}
        <span className="style-note" role="status">{(target && (error || draftError)) || saveStatus}</span>
        {conflict && <button type="button" className="btn" disabled={busy} onClick={() => {
          setSaved(conflict)
          setFields(conflict)
          setImages(conflict.representativeImages)
          setLeaveConfirmation(undefined)
          setConflict(null)
          setError('')
        }}>최신 판 다시 읽기</button>}
        {first ? <button type="button" className="btn btn-primary" disabled={!enoughImages || busy} onClick={() => void infer()}>초안 채우기</button>
          : target && <button type="button" className="btn btn-primary" disabled={!canTest || busy || !!conflict || (!!saved && !dirty)}
            onClick={() => void save()}>{saved ? dirty ? `새 판 저장 · ${saved.version + 1}판` : '저장' : '저장 · 1판'}</button>}
      </div>
    </footer>
  </LibraryEditorFrame>
}
