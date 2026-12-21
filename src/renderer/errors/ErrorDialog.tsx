import type { SettingsTab } from '../common/StageSettings'
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ErrorCode, ErrorCrop, ErrorOccurrence, ErrorOccurrenceSummary } from '../../shared/errors'
import { openSettingsOnArrival } from '../workspace/place'
import { ErrorPicture } from './ErrorPicture'
import { ErrorNavigationContext, occurrenceDestinations, type ErrorDestination, type LeaveForError } from './errorNavigation'
import { errorInput, errorPage, errorRaw, errorStage, errorTime, occurrenceRows, ERROR_PAGE_SIZE, type ErrorListing } from './errorView'

const toolNames: Record<string, string> = { codex: '코덱스', claude: '클로드', agy: '에이지와이' }
const locale = new Intl.NumberFormat('ko-KR')
const pixelCauses: Partial<Record<ErrorCode, string>> = {
  'grid-mixed': '견본의 칸 안에 색이 섞여 픽셀 격자를 찾지 못했습니다.',
  'grid-size': '견본의 칸 수가 필요한 칸 수와 다릅니다.',
  'frame-mismatch': '견본이 그림을 넣을 자리에 맞지 않습니다.',
  'face-empty': '색을 채워야 하는 견본 면에 투명한 칸이 남았습니다.',
  'empty-painted': '투명하게 남아야 하는 빈 곳 자리에 색이 칠해졌습니다.'
}

function summaryName(row: ErrorOccurrenceSummary, app: boolean): string {
  const { assetName, runNumber } = row.target
  if (app) return '앱 전체'
  return [assetName || (!runNumber ? '이 라이브러리' : null), runNumber && `실행 ${runNumber}`].filter(Boolean).join(' · ')
}

function stageOf(row: ErrorOccurrenceSummary): string | undefined {
  return errorStage(row.target.stageId, row.target.stageName)
}

function errorOperation(row: ErrorOccurrenceSummary): string {
  return stageOf(row) ?? errorStage(undefined, row.operationLabel) ?? '작업 실패'
}

type Props = {
  root: string | null
  listing: ErrorListing | null
  readError: boolean
  initialId?: string
  close(): void
  reload(): void
  openSettings(tab: SettingsTab): void
  leaveForError?: LeaveForError
}

export function ErrorDialog({ root, listing, readError, initialId, close, reload, openSettings, leaveForError }: Props): React.JSX.Element {
  const modal = useRef<HTMLDialogElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const enlarge = useRef<HTMLButtonElement>(null)
  const restore = useRef(false)
  const labelId = useId()
  const navigation = useContext(ErrorNavigationContext)
  const api = window.aixelErrors
  const [initial, setInitial] = useState<ErrorOccurrence | null | undefined>(initialId ? undefined : null)
  const [chosenGroup, setChosenGroup] = useState<string | null>(null)
  const [chosenId, setChosenId] = useState<string | null>(initialId ?? null)
  const [page, setPage] = useState(0)
  const [rows, setRows] = useState<{ selection: string; values: ErrorOccurrenceSummary[] } | null>(null)
  const [rowError, setRowError] = useState(false)
  const [detail, setDetail] = useState<ErrorOccurrence | null>(null)
  const [detailState, setDetailState] = useState<{ id: string; error: boolean } | null>(null)
  const [crop, setCrop] = useState<{ id: string; picture: ErrorCrop | null } | null>(null)
  const [rawId, setRawId] = useState<string | null>(null)
  const [zoom, setZoom] = useState(false)
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const [localRead, setLocalRead] = useState<Set<string>>(() => new Set())
  const alive = useRef(false)
  useLayoutEffect(() => {
    const element = modal.current
    alive.current = true
    element?.showModal()
    return () => { alive.current = false; element?.close() }
  }, [])
  useLayoutEffect(() => {
    if (zoom) back.current?.focus()
    else if (restore.current) {
      restore.current = false
      enlarge.current?.focus()
    }
  }, [zoom])
  useEffect(() => {
    if (!initialId) return
    let live = true
    void api.detail(root, initialId).then((found) => {
      if (live) setInitial(found)
    }, () => { if (live) setInitial(null) })
    return () => { live = false }
  }, [api, root, initialId])

  const groups = listing?.groups
  const group = groups?.find((item) => item.selection === chosenGroup)
    ?? groups?.find((item) => item.key === initial?.groupKey && item.scope === 'library')
    ?? groups?.find((item) => item.unread > 0) ?? groups?.[0]
  useEffect(() => {
    if (!group || initial === undefined) return
    let live = true
    setRowError(false)
    void occurrenceRows(api, root, group).then((values) => {
      if (live) setRows({ selection: group.selection, values })
    }, () => { if (live) setRowError(true) })
    return () => { live = false }
  }, [api, root, group, initial])
  const currentRows = rows?.selection === group?.selection ? rows?.values : undefined
  const values = currentRows?.map((row) => localRead.has(row.id) ? { ...row, unread: false } : row) ?? []
  const initiallySelected = chosenId === initialId && initialId !== undefined && page === 0
    ? values.findIndex(({ id }) => id === initialId) : -1
  const { visible, unread, totalUnread, page: shownPage, pages } = errorPage(values,
    initiallySelected < 0 ? page : Math.floor(initiallySelected / ERROR_PAGE_SIZE))
  const selected = visible.find(({ id }) => id === chosenId) ?? visible[0]
  const selectedId = selected?.id
  const scopeRoot = group?.scope === 'app' ? null : root
  useEffect(() => setRawId(null), [scopeRoot, selectedId])
  useEffect(() => {
    if (!selectedId) return
    let live = true
    void api.detail(scopeRoot, selectedId).then((found) => {
      if (!live) return
      setDetail(found)
      setDetailState({ id: selectedId, error: false })
      if (found?.location?.picture) {
        void api.crop(scopeRoot, selectedId).then(
          (picture) => { if (live) setCrop({ id: selectedId, picture }) },
          () => { if (live) setCrop({ id: selectedId, picture: null }) }
        )
      } else setCrop({ id: selectedId, picture: null })
    }, () => { if (live) setDetailState({ id: selectedId, error: true }) })
    return () => { live = false }
  }, [api, scopeRoot, selectedId, listing])

  const occurrence = selected && detail?.id === selected.id ? detail : null
  const raw = rawId === selectedId
  const picture = crop && crop.id === selectedId ? crop.picture : null
  const location = occurrence?.location
  const spot = location?.spot
  const located = location?.picture || spot?.cells?.length || spot?.frameId || spot?.layerId
  const app = group?.scope === 'app'
  const destinations = occurrence && occurrenceDestinations(occurrence)
  const openPlace = destinations && destinations.place && navigation?.canOpen(destinations.place) ? destinations.place : null
  const jump = root && picture && openPlace && occurrence?.location?.place && navigation &&
    // The tile screen displays the marked run input in its canvas, in the input's coordinate space.
    navigation.canOpen({ ...openPlace, picture: true }) ? openPlace : null
  const openDestination = (destination: ErrorDestination, mode?: 'picture' | 'request'): void => {
    const arrival = mode === 'picture' && root && picture && occurrence ? { root, crop: picture, occurrence } : undefined
    const open = (): boolean => {
      if (!navigation?.open(destination, arrival)) return false
      if (mode === 'request' && root && destination.stageId) openSettingsOnArrival(root, destination.assetId, destination.stageId)
      return true
    }
    if (!(leaveForError ? leaveForError(open) : open())) {
      setMessage('지금은 화면을 열 수 없습니다. 그리던 작업을 먼저 마쳐 주세요.')
      return
    }
    close()
  }
  const resetDetail = (): void => { setRawId(null); setZoom(false); setMessage('') }
  const movePage = (next: number): void => { setPage(next); setChosenId(null); resetDetail() }

  const acknowledge = async (): Promise<void> => {
    if (!unread.length || working) return
    setWorking(true)
    setMessage('')
    try {
      await api.acknowledge(scopeRoot, unread)
      if (!alive.current) return
      setLocalRead((previous) => new Set([...previous, ...unread]))
      reload()
    } catch {
      if (alive.current) setMessage('확인 상태를 저장하지 못했습니다.')
    } finally {
      if (alive.current) setWorking(false)
    }
  }

  const retry = async (id: string): Promise<void> => {
    setWorking(true)
    setMessage('')
    try {
      const result = await api.retry(scopeRoot, id)
      if (!alive.current) return
      if (result.ok) close()
      else setMessage('다시 실행하지 못했습니다. 실행 목록을 확인해 주세요.')
    } catch {
      if (alive.current) setMessage('다시 실행하지 못했습니다. 실행 목록을 확인해 주세요.')
    } finally {
      if (alive.current) setWorking(false)
    }
  }

  const action = occurrence?.action
  const chooseDesign = destinations && destinations.design && navigation?.canOpen(destinations.design) ? destinations.design : null
  const send = destinations && destinations.send && navigation?.canOpen(destinations.send) ? destinations.send : null
  const cause = occurrence && pixelCauses[occurrence.code]
  const designActions = action?.kind === 'open-place' && cause ? chooseDesign : null
  const renderAction = (): React.JSX.Element | null => {
    if (jump || designActions) return null
    if (action?.kind === 'retry-run' && occurrence) {
      return <button type="button" className="btn-primary" disabled={working} onClick={() => void retry(occurrence.id)}>{action.label}</button>
    }
    if (action?.kind === 'python-settings' || action?.kind === 'tool-settings' || action?.kind === 'login') {
      return <button type="button" className="btn-primary" onClick={() => openSettings(action.kind === 'python-settings' ? 'python' : 'ai')}>
        {action.kind === 'python-settings' ? action.label : '설정 열기'}
      </button>
    }
    if (action?.kind === 'send-status' && send) return <button type="button" className="btn-primary" onClick={() => openDestination(send)}>보내기 상태 열기</button>
    if (action?.kind === 'open-place' && openPlace) return <button type="button" className="btn-primary" onClick={() => openDestination(openPlace)}>작업 열기</button>
    return null
  }
  const actionButton = renderAction()
  const pictureTitle = picture?.recheckedLabel ? '다시 검사한 자리' : '문제 자리'
  const rechecked = picture?.recheckedLabel && <span>현재 검사 결과 · {picture.recheckedLabel}</span>

  return <dialog className="err-dialog" ref={modal} aria-labelledby={labelId}
    onCancel={(event) => { event.preventDefault(); close() }}>
    <header className="err-head">
      {zoom && picture && <button type="button" className="btn" ref={back} onClick={() => { restore.current = true; setZoom(false) }}>‹ 묶음 목록</button>}
      <h2 id={labelId}>{zoom && picture && occurrence
        ? `${occurrence.target.runNumber ? `실행 ${occurrence.target.runNumber} · ` : ''}${pictureTitle}`
        : listing ? `오류 · 확인하지 않은 원인 묶음 ${listing.unread} · 발생 ${listing.count}` : '오류'}</h2>
      <button type="button" className="btn" onClick={close}>닫기</button>
    </header>
    {zoom && picture && occurrence ? <div className="err-zoom">
      <div className="err-picture-scroll"><ErrorPicture crop={picture} enlarged /></div>
      <div className="err-zoom-detail">
        <strong>{occurrence.label}</strong>
        {rechecked}
        <span>{locale.format(picture.cellCount)} 중 {locale.format(picture.cells.length)} 표시</span>
        <span className="err-muted">입력 그림 {picture.bounds.x}–{picture.bounds.x + picture.bounds.w} × {picture.bounds.y}–{picture.bounds.y + picture.bounds.h} · 4배</span>
        {message && <p role="status">{message}</p>}
        {jump && <button type="button" className="btn-primary" onClick={() => openDestination(jump, 'picture')}>그 자리 열기</button>}
      </div>
    </div> : <div className="err-body">
      <nav className="err-groups" aria-label="원인 묶음">
        {(['library', 'app'] as const).map((scope) => {
          if (scope === 'library' && !root) return null
          const items = groups?.filter((item) => item.scope === scope) ?? []
          return <section key={scope}>
            <h3>{scope === 'library' ? '이 라이브러리' : '앱 전체'}{listing ? ` · ${items.length}묶음` : ''}</h3>
            {items.map((item) => <button type="button" key={item.selection} className="err-group" aria-pressed={item === group}
              data-read={item.unread === 0} onClick={() => { setChosenGroup(item.selection); movePage(0) }}>
              <strong>{item.label}</strong>
              <span>{item.count}건 <b className={item.unread ? 'err-new' : ''}>{item.unread ? `새 ${item.unread}` : '확인함'}</b> {errorTime(item.latestAt)}</span>
            </button>)}
          </section>
        })}
      </nav>
      <div className="err-main">
        <div className="err-scroll">
          {readError ? <p role="status">오류 목록을 읽지 못했습니다. <button type="button" className="btn" onClick={reload}>다시 읽기</button></p> : null}
          {rowError ? <p role="status">발생을 읽지 못했습니다. <button type="button" className="btn" onClick={reload}>다시 읽기</button></p> : null}
          {initialId && initial === null && <p role="status">이 실행의 오류 기록을 찾지 못했습니다.</p>}
          {!group ? <p role="status">{listing ? '기록된 오류가 없습니다.' : '오류 목록 읽는 중…'}</p>
            : !currentRows ? <p role="status">발생 읽는 중…</p> : <>
              <div className="err-occurrences" aria-label="발생">
                {visible.map((row) => <button type="button" key={row.id} className="err-occurrence" aria-pressed={row.id === selectedId}
                  onClick={() => { setChosenId(row.id); resetDetail() }}>
                  <strong>{summaryName(row, app)}</strong>
                  <span className="err-muted">{[errorInput(row), errorOperation(row)].filter(Boolean).join(' · ')}</span>
                  <time className="err-muted">{errorTime(row.at)}</time>
                  <b className={row.unread ? 'err-new' : 'err-muted'}>{row.unread ? '새' : '확인함'}</b>
                </button>)}
                {!visible.length && <p>기록된 발생이 없습니다.</p>}
              </div>
              {pages > 1 && <div className="err-pages">
                <button type="button" className="btn" disabled={shownPage === 0} onClick={() => movePage(shownPage - 1)}>이전</button>
                <span>{shownPage + 1} / {pages}</span>
                <button type="button" className="btn" disabled={shownPage + 1 === pages} onClick={() => movePage(shownPage + 1)}>다음</button>
              </div>}
            </>}
          {selected && detailState?.id === selectedId && (!occurrence || detailState.error)
            ? <p role="status">선택한 발생을 읽지 못했습니다.</p>
            : selected && !occurrence ? <p role="status">선택한 발생 읽는 중…</p> : null}
          {occurrence ? <section className="err-detail" aria-label="선택한 발생">
            <h3>{occurrence.label}</h3>
            {cause && <p>{cause}</p>}
            <dl>
              {!stageOf(occurrence) && <><dt>작업</dt><dd>{errorOperation(occurrence)}</dd></>}
              {occurrence.target.assetName && !app ? <><dt>에셋</dt><dd>{occurrence.target.assetName}</dd></>
                : <><dt>범위</dt><dd>{app ? '앱 전체' : '이 라이브러리'}</dd></>}
              {stageOf(occurrence) && <><dt>단계</dt><dd>{stageOf(occurrence)}</dd></>}
              <dt>{occurrence.target.runNumber ? '실행' : '시각'}</dt>
              <dd>{[occurrence.target.runNumber && `실행 ${occurrence.target.runNumber}`, toolNames[occurrence.target.tool ?? ''],
                errorTime(occurrence.at)].filter(Boolean).join(' · ')}</dd>
              {errorInput(occurrence) && <><dt>입력</dt><dd>{errorInput(occurrence)}</dd></>}
              {occurrence.target.cutLabel && <><dt>컷</dt><dd>{occurrence.target.cutLabel}</dd></>}
              {occurrence.target.layerLabel && <><dt>레이어</dt><dd>{occurrence.target.layerLabel}</dd></>}
            </dl>
            {picture ? <div className="err-preview">
              <ErrorPicture crop={picture} />
              <div><strong>{pictureTitle}</strong>
                {rechecked}
                <span className="err-muted">{locale.format(picture.cellCount)} 중 {locale.format(picture.cells.length)} 표시</span>
                <button type="button" className="btn" ref={enlarge} onClick={() => { setMessage(''); setZoom(true) }}>확대해 보기</button></div>
            </div> : <p className="err-muted">{location?.picture && crop?.id !== selectedId
              ? '문제 자리 읽는 중…' : located ? '그림 없음 · 위치 기록 있음' : '그림 없음 · 위치 기록 없음'}</p>}
            {group?.operation === 'blocks:save' && <p>덩어리로 가서 다시 시도</p>}
            {action?.kind === 'login' && <p>쓰던 실행기에 로그인한 뒤 다시 실행해 주세요.</p>}
            {!actionButton && !jump && !designActions && action && <p>{action.label}</p>}
            <button type="button" className="err-raw-toggle" aria-expanded={raw} onClick={() => setRawId(raw ? null : occurrence.id)}>원문 {raw ? '접기' : '펼치기'}</button>
            {raw && <><p className="err-muted">인증 정보 · 경로 가림</p><pre>{errorRaw(occurrence.raw) || '기록된 원문이 없습니다.'}</pre></>}
          </section> : null}
        </div>
        {group ? <footer className="err-foot">
          {message && <p role="status">{message}</p>}
          <span className="err-muted">{totalUnread ? `이 묶음 새 ${totalUnread}${unread.length === totalUnread ? ' · 다 보임' : ''}` : currentRows?.length ? '확인함' : ''}</span>
          {!!unread.length && <button type="button" className="btn" disabled={working} onClick={() => void acknowledge()}>
            보이는 발생 {unread.length}건 확인
          </button>}
          {designActions && <>
            {!jump && <button type="button" className="btn" onClick={() => openDestination(designActions, 'request')}>시안 다시 요청</button>}
            <button type="button" className={jump ? 'btn' : 'btn-primary'} onClick={() => openDestination(designActions)}>다른 시안 고르기</button>
          </>}
          {actionButton}
          {jump && <button type="button" className="btn-primary" onClick={() => openDestination(jump, 'picture')}>그 자리 열기</button>}
        </footer> : null}
      </div>
    </div>}
  </dialog>
}
