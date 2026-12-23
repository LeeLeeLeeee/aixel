import { useEffect, useState } from 'react'
import type { LibraryPalette } from '../../shared/palettes'
import { STYLE_IMAGE_LIMIT, type LibraryStyle, type StyleEdit, type StyleImageRef, type StyleTarget, type StyleTestResult } from '../../shared/styles'
import { paletteLabel, StyleError, StylePicture, useStylePalette } from './StyleLibraryParts'
import { sameEdit, styleChanges, styleRows } from './styleLibraryModel'

interface Props {
  root: string
  target: StyleTarget
  saved: LibraryStyle | null
  baseline: StyleEdit | null
  sessionTests: string[]
  hasFields: boolean
  images: StyleImageRef[]
  records: StyleTestResult[]
  palettes: LibraryPalette[]
  historyStatus: string
  disabled: boolean
  ready: boolean
  testing: boolean
  onTest: (subject: string) => Promise<string>
  onRemove: (id: string) => Promise<string>
  onAdd: (result: StyleTestResult) => void
}

function useRecordedVersions(root: string, saved: LibraryStyle | null, records: StyleTestResult[]) {
  const [versions, setVersions] = useState<ReadonlyMap<string, number>>(new Map())
  useEffect(() => {
    let live = true
    async function findVersions() {
      let snapshot = saved
      let candidates = records.filter(({ version }) => version === null)
      const matches = new Map<string, number>()
      // An unsaved test may match a later saved version. Keep the first exact match in time.
      while (live && snapshot && candidates.length) {
        const current = snapshot
        candidates = candidates.filter((test) => test.createdAt <= current.updatedAt)
        for (const test of candidates) {
          if (sameEdit(test.edit, current)) matches.set(test.testId, current.version)
        }
        if (current.version === 1 || !candidates.length) break
        const reply = await window.aixelStyles.read(root, current.styleId, current.version - 1)
        snapshot = reply.ok ? reply.value : null
      }
      if (live) setVersions(matches)
    }
    void findVersions().catch(() => {})
    return () => { live = false }
  }, [root, saved, records])
  return versions
}

export function StyleTestPanel({ root, target, saved, baseline, sessionTests, hasFields, images, records, palettes, historyStatus,
  ready, testing, disabled, onTest, onRemove, onAdd }: Props) {
  const [enteredSubject, setSubject] = useState<string>()
  const subject = enteredSubject ?? records.at(-1)?.subject ?? ''
  const [selectedId, setSelectedId] = useState<string>()
  const [error, setError] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const versions = useRecordedVersions(root, saved, records)
  const selected = records.find(({ testId }) => testId === selectedId) ?? records.at(-1)
  const shown = error ? undefined : selected
  const paletteRef = shown?.edit.paletteRef ?? null
  const palette = useStylePalette(root, paletteRef, palettes)
  const index = records.findIndex(({ testId }) => shown?.testId === testId)
  const previous = index > 0 ? records[index - 1] : undefined
  const changes = shown && previous ? styleChanges(previous.edit, shown.edit) : []
  const added = shown && images.some(({ hash }) => hash === shown.image.hash)
  const representatives = shown?.edit.representativeImages ?? images
  const caption = (test: StyleTestResult, result = false): string => {
    const version = test.version ?? versions.get(test.testId)
    if (version !== undefined) return `${version}판${result ? ' 값' : ''}`
    if (saved) return sessionTests.includes(test.testId) ? '고친 값' : '저장 안 한 값'
    return baseline && sameEdit(baseline, test.edit) ? '초안 값' : '고친 값'
  }

  return <section className="card style-test" aria-label="시험 그림" aria-busy={testing}>
    <div className="style-card-title"><h2>시험 그림</h2><small>기록 {records.length}</small></div>
    <form className="style-test-request" onSubmit={async (event) => {
      event.preventDefault()
      if (!ready || !subject.trim() || disabled) return
      setError('')
      setDeleteError('')
      const failure = await onTest(subject.trim())
      setError(failure)
      if (!failure) setSelectedId(undefined)
    }}>
      <label htmlFor="style-test-subject">그릴 대상</label>
      <input id="style-test-subject" placeholder="예: 오른쪽을 보는 옆모습 여행자 한 명" value={subject}
        disabled={!ready || disabled} onChange={(event) => setSubject(event.target.value)} />
      <button type="submit" className="btn" disabled={!ready || !subject.trim() || disabled}>
        {error ? '다시 요청' : '시험 그림 요청'}
      </button>
      <span className="style-test-attachment style-note">{!hasFields ? '초안 뒤에 켜짐'
        : !ready ? '화풍 이름 필요' : `화풍 참고 · 대표 그림 ${images.length}장`}</span>
    </form>
    <div className="style-test-comparison">
      <div className="style-test-original">
        <StylePicture root={root} target={target} image={shown?.image} label="시험 그림 원본"
          empty={testing ? '시험 그림 그리는 중' : error ? '시험 그림 그리지 못함' : '시험 그림 없음'} />
        <span>{shown ? `시험 ${shown.number} · ${caption(shown, true)}` : ''}</span>
        {shown && <span className="style-note">{shown.subject}</span>}
        {shown?.generationNotice && <span className="style-warning" role="status">{shown.generationNotice}</span>}
        <div role="status" className={error ? 'style-warning' : 'style-note'}>
          {error ? '시험 그림 그리지 못함' : testing ? '시험 그림 그리는 중' : ''}
        </div>
        <StyleError error={error} />
      </div>
      <div className="style-test-fit">
        <span>게임 크기</span>
        <StylePicture root={root} target={target} image={shown?.quickFit.state === 'ready' ? shown.quickFit.image : undefined}
          className="style-pixel" label="게임 크기 그림" empty="없음" />
        <small>64×64{shown ? shown.quickFit.state === 'ready' ? ' · 그림 끝' : ' · 그리지 못함' : ''}</small>
        {shown?.quickFit.state === 'failed' && <StyleError error={shown.quickFit.error} />}
      </div>
      <div className="style-test-representatives">
        <span>대표 그림과 나란히</span>
        <div className="style-test-reps">
          {representatives.length ? representatives.map((image, index) =>
            <StylePicture key={index} root={root} target={target} image={image} />) : <small>대표 그림 없음</small>}
        </div>
        <span className="style-test-changes style-note" role="status">{shown
          ? changes.join(' · ') || (previous ? '앞 시험과 같은 값' : '')
          : ready && !subject.trim() ? '그릴 대상 필요' : ''}</span>
        {shown && (added || images.length >= STYLE_IMAGE_LIMIT) && <span className="style-note" role="status">
          {added ? `더함 · 대표 그림 ${images.length}` : `${STYLE_IMAGE_LIMIT}장 가득`}
        </span>}
        <button type="button" className="btn" disabled={disabled || !shown || added || images.length >= STYLE_IMAGE_LIMIT}
          onClick={() => { if (shown) onAdd(shown) }}>대표 그림으로 더하기</button>
      </div>
    </div>
    <div className="style-test-history">
      <span className="style-note">기록</span>
      <div className="style-history-items" aria-label="시험 그림 기록">
        {records.length ? records.map((test) => <button type="button" key={test.testId} className="btn"
          aria-pressed={shown?.testId === test.testId} disabled={disabled} onClick={() => {
            setSelectedId(test.testId)
            setSubject(test.subject)
            setError('')
            setDeleteError('')
          }}>
          <StylePicture root={root} target={target} image={test.image} label="" />
          <span><span className="style-check" aria-hidden="true">{shown?.testId === test.testId ? '✓' : ''}</span>
            시험 {test.number} · {caption(test)}</span>
        </button>) : <small>{historyStatus || '없음'}</small>}
      </div>
    </div>
    <div className="style-actions style-test-details">
      <button type="button" className="btn" disabled={!shown || disabled} onClick={async () => {
        if (shown && window.confirm(`시험 ${shown.number} · ${caption(shown)} 기록을 지울까요?`)) {
          setDeleteError(await onRemove(shown.testId))
        }
      }}>기록 지우기</button>
      {shown && <details key={shown.testId}>
        <summary>당시 값</summary>
        <dl>
          {styleRows(shown.edit).map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text || '없음'}</dd></div>)}
          <div><dt>어울리는 팔레트</dt><dd>{palette ? paletteLabel(palette) : !paletteRef ? '고르지 않음'
            : `${paletteRef.version}판 · ${palette === null ? '팔레트를 찾을 수 없음' : '팔레트 읽는 중'}`}</dd></div>
        </dl>
      </details>}
      {deleteError && <><span className="style-warning" role="status">기록 지우기 실패</span><StyleError error={deleteError} /></>}
    </div>
  </section>
}
