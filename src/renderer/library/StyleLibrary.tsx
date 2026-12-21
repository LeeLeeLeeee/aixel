import { useEffect, useState } from 'react'
import type { LibraryPalette } from '../../shared/palettes'
import type { StyleDraft, StyleListItem, StyleUsage } from '../../shared/styles'
import { useProfileRefresh } from '../useFocus'
import { StylePicture, paletteLabel, useStylePalette } from './StyleLibraryParts'
import { errorText, gameName, styleUses, value } from './styleLibraryModel'
import './styleLibrary.css'

interface Props {
  root: string
  onOpenStyle: (styleId: string, showUsage?: boolean) => void
  onNewStyle: () => void
  onOpenDraft: (draftId: string) => void
}

function StyleRow({ root, style, palettes, onOpen, onDelete, confirm, busy, usageError }: {
  root: string; style: StyleListItem; palettes: LibraryPalette[]; onOpen: () => void; onDelete: () => void
  confirm: boolean; busy: boolean; usageError: string
}) {
  const { styleId, name, latestTest, representativeImages } = style
  const palette = useStylePalette(root, style.paletteRef, palettes)
  const [count, setCount] = useState<number | null>()
  useEffect(() => {
    let live = true
    void window.aixelStyles.tests(root, { styleId }).then(
      (result) => { if (live) setCount(result.ok ? result.value.length : null) }, () => { if (live) setCount(null) })
    return () => { live = false }
  }, [root, styleId, latestTest?.testId])

  return <li className="style-library-row">
    <StylePicture root={root} target={style} image={latestTest?.image} label={`${name} 최근 시험 그림`} empty="시험 그림 없음" className="style-library-latest" />
    <button type="button" className="btn style-name-button" onClick={onOpen}>{name}</button>
    <div className="style-library-reps">
      {representativeImages.length ? representativeImages.map((image, index) =>
        <StylePicture key={index} root={root} target={style} image={image} />) : <span>대표 그림 없음</span>}
    </div>
    <span className="style-note">{style.version}판 · 대표 그림 {representativeImages.length}
      {' · '}{count === null ? '시험 기록 읽기 실패' : count === undefined ? '시험 기록 읽는 중' : `시험 그림 ${count}`}
      {' · '}{usageError ? '사용처 읽기 실패' : styleUses(style)}</span>
    <div className="style-library-palette"><span className="style-note">어울리는 팔레트</span>
      <span>{palette ? paletteLabel(palette) : !style.paletteRef ? '고르지 않음' : palette === null ? '팔레트를 찾을 수 없음' : '읽는 중'}</span>
    </div>
    <button type="button" className="btn" disabled={busy || !!usageError} onClick={onDelete}
      aria-label={`${name} ${confirm ? '지우기 확인' : '지우기'}`}>{confirm ? '지우기 확인' : '지우기'}</button>
  </li>
}

export function StyleLibrary(props: Props) {
  return <StyleLibraryScreen key={props.root} {...props} />
}

function StyleLibraryScreen({ root, onOpenStyle, onNewStyle, onOpenDraft }: Props) {
  const [styles, setStyles] = useState<StyleListItem[] | null>(null)
  const [drafts, setDrafts] = useState<StyleDraft[]>([])
  const [palettes, setPalettes] = useState<LibraryPalette[]>([])
  const [unreadable, setUnreadable] = useState(0)
  const [listError, setListError] = useState('')
  const [usageError, setUsageError] = useState('')
  const [recoveryError, setRecoveryError] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [draftError, setDraftError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const profileRefresh = useProfileRefresh(root)
  const [confirm, setConfirm] = useState<string>()
  const [blocked, setBlocked] = useState<{ style: StyleListItem; usage: StyleUsage }>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    const fail = (error: unknown) => { if (live) setListError(errorText(error)) }
    const failDraft = (error: unknown) => { if (live) setDraftError(errorText(error)) }
    void window.aixelStyles.list(root).then(value).then((result) => {
      if (!live) return
      setStyles(result.styles)
      setUnreadable(result.unreadable.length)
      setUsageError(result.usageError ?? '')
      setRecoveryError(result.recoveryError ?? '')
      setListError('')
    }, fail)
    void window.aixelStyles.listDrafts(root).then(value).then((result) => {
      if (!live) return
      setDrafts(result.filter((draft) => draft.publicationConflict || draft.fields || draft.representativeImages.length))
      setDraftError('')
    }, failDraft)
    void window.aixelPalettes.list(root).then((result) => { if (live && result.ok) setPalettes(result.value) }, () => {})
    return () => { live = false }
  }, [root, refresh, profileRefresh])

  async function remove(style: StyleListItem) {
    setBusy(true)
    setDeleteError('')
    setBlocked(undefined)
    setConfirm(undefined)
    try {
      if (confirm === style.styleId) {
        const result = value(await window.aixelStyles.remove(root, style.styleId))
        if (!result.deleted) setBlocked({ style, usage: result })
        else setStyles((items) => items?.filter((item) => item.styleId !== style.styleId) ?? null)
        setRefresh((n) => n + 1)
        return
      }
      const usage = value(await window.aixelStyles.usage(root, style.styleId))
      if (usage.assets.length || usage.profiles.length) setBlocked({ style, usage })
      else setConfirm(style.styleId)
    } catch (error) {
      setDeleteError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  return <section className="card style-library" aria-label="화풍 목록">
    <h2>화풍 <small>{styles ? `${styles.length}개` : ''}</small></h2>
    {styles && styles.length > 0 && <ul className="style-library-rows">
      {styles.map((style) => <StyleRow key={style.styleId} root={root} style={style} palettes={palettes}
        onOpen={() => onOpenStyle(style.styleId)} onDelete={() => void remove(style)} confirm={confirm === style.styleId} busy={busy} usageError={usageError} />)}
    </ul>}
    <div className="style-actions style-library-actions">
      <span role="status">{listError ? `화풍 목록 읽기 실패 · ${listError}` : styles?.length === 0 ? '화풍 없음' : !styles ? '화풍 읽는 중' : ''}</span>
      <button type="button" className={`btn ${styles?.length === 0 ? 'btn-primary' : ''}`} onClick={onNewStyle}>새 화풍</button>
    </div>
    {drafts.length > 0 && <section className="style-drafts" aria-label="저장 전 초안">
      <h3>저장 전 초안</h3>
      {drafts.map((draft) => <button type="button" key={draft.draftId} className="btn" onClick={() => onOpenDraft(draft.draftId)}>
        {draft.fields?.name || '새 화풍 초안'} · 대표 그림 {draft.representativeImages.length}장 · 이어서{draft.publicationConflict ? ' (공개 뒤 남은 작업)' : ''}
      </button>)}
      {drafts.some((draft) => draft.publicationConflict) && <p role="status">
        1판은 저장됐지만 초안에 추가 작업이 남아 있습니다. 해당 화풍의 저장된 판과 초안을 확인해 주세요.
      </p>}
    </section>}
    <div className="style-actions style-library-status">
      <span className="style-warning" role="status">{blocked
        ? `「${blocked.style.name}」 지울 수 없음 · ${styleUses(blocked.usage)}${blocked.usage.profiles.length
          ? ` · ${[...new Set(blocked.usage.profiles.map(gameName))].join(', ')} · game-workbench › 게임 설정 › 게임 화풍` : ''}`
        : confirm ? '한 번 더 누르면 화풍과 시험 기록을 지웁니다.' : unreadable ? `화풍 ${unreadable}개 읽기 실패` : ''}</span>
      {blocked && <button type="button" className="btn" onClick={() => onOpenStyle(blocked.style.styleId, true)}>쓰는 에셋 보기</button>}
      {confirm && <button type="button" className="btn" onClick={() => setConfirm(undefined)}>취소</button>}
      {deleteError && <span role="status">지울 수 없음 · {deleteError}</span>}
      {draftError && <span role="status">초안 읽기 실패 · {draftError}</span>}
      {usageError && <span role="status">지울 수 없음 · {usageError}</span>}
      {recoveryError && <span role="status">{recoveryError}</span>}
      {(listError || draftError || usageError || recoveryError) && <>
        <button type="button" className="btn" onClick={() => setRefresh((n) => n + 1)}>다시 읽기</button>
      </>}
    </div>
  </section>
}
