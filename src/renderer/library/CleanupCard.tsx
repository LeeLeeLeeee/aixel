import { useState } from 'react'
import type { LibraryView } from '../../shared/api'
import { CLEANUP_CATEGORY_WORDS, sizeWords, type CleanupView } from '../../shared/cleanup'
import type { CleanupCategory, CleanupResult } from '../../shared/migration'

const DAYS = [1, 7, 30] as const
const UNREFERENCED_PICTURE = '어느 에셋도 쓰지 않는 그림 파일'
const CATEGORIES: CleanupCategory[] = ['unused-design', 'review-cache', 'unreferenced-blob']

/** `assets/<id>/…` → the asset's name and the rest of the path. */
function whose(path: string, names: Record<string, string>): { name: string; rest: string } {
  const [, id = '', ...rest] = path.split('/')
  return { name: names[id] ?? id, rest: rest.join('/') }
}

/** 라이브러리 정리 (M7a): a preview first; removing takes the preview the person looked at. */
export function CleanupCard({ library }: { library: LibraryView }): React.JSX.Element {
  const [days, setDays] = useState<number>(7)
  const [view, setView] = useState<CleanupView | null>(null)
  const [viewDays, setViewDays] = useState<number | null>(null)
  const [result, setResult] = useState<CleanupResult | null>(null)
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const preview = view?.preview ?? null

  const look = async (): Promise<void> => {
    setBusy('preview')
    setError(null)
    setResult(null)
    try {
      const r = await window.aixelCleanup.preview(library.root, days)
      if (!r.ok) {
        setError(r.error)
        setView(null)
        return
      }
      setView(r.view)
      setViewDays(days)
    } finally {
      setBusy(null)
    }
  }

  const remove = async (): Promise<void> => {
    if (!preview) return
    setBusy('apply')
    setError(null)
    try {
      const r = await window.aixelCleanup.apply({ previewId: preview.previewId, library: preview.library })
      if (!r.ok) {
        setError(r.error)
        return
      }
      setResult(r.result)
      setView(null)
    } finally {
      setBusy(null)
    }
  }

  const removeWhy = busy === 'apply' ? '지우는 중입니다…'
    : busy === 'preview' ? '라이브러리를 살피는 중입니다…'
    : result ? '다시 지우려면 새 미리보기를 보세요.'
    : !preview ? '먼저 미리보기로 지울 파일을 확인해 주세요.'
    : viewDays !== days ? '기준을 바꿨습니다. 다시 미리보기를 보세요.'
    : preview.targets.length === 0 ? '지울 파일이 없습니다.'
    : null
  const removedBytes = result?.removed.reduce((sum, t) => sum + t.bytes, 0) ?? 0
  const skippedText = result?.skipped.length ? ` 건너뛴 파일 ${result.skipped.length}개는 아래에 까닭을 적었습니다.` : ''

  return (
    <section className="card cleanup-card">
      <h2>라이브러리 정리</h2>
      <div className="pill-row cleanup-days" role="group" aria-label="고를 기준">
        <span className="hint">이보다 오래된 것만</span>
        {DAYS.map((d) => (
          <button key={d} type="button" className="pill" aria-pressed={days === d} disabled={busy !== null} onClick={() => setDays(d)}>
            {d}일
          </button>
        ))}
      </div>
      <dl className="export-facts cleanup-facts">
        {CATEGORIES.map((category) => (
          <div key={category} className="cleanup-fact">
            <dt>{CLEANUP_CATEGORY_WORDS[category]}</dt>
            <dd>{preview ? `${preview.totals[category].files}개 · ${sizeWords(preview.totals[category].bytes)}` : '미리보기 전'}</dd>
          </div>
        ))}
        <div className="cleanup-fact">
          <dt>합계</dt>
          <dd>{preview ? `${preview.targets.length}개 · ${sizeWords(preview.bytes)}` : '미리보기 전'}</dd>
        </div>
      </dl>
      <div className="run-actions">
        <button type="button" className="btn" disabled={busy !== null} onClick={() => void look()}>미리보기</button>
        <button type="button" className="btn" disabled={removeWhy !== null} onClick={() => void remove()}>
          {preview && preview.targets.length && removeWhy === null ? `${preview.targets.length}개 파일 지우기 (${sizeWords(preview.bytes)})` : '지우기'}
        </button>
      </div>
      <p className={error ? 'hint hint-warn why-slot' : 'hint why-slot'}>
        {error ?? (result
          ? `파일 ${result.removed.length}개, ${sizeWords(removedBytes)}를 지웠습니다.${skippedText} 다시 지우려면 새 미리보기를 보세요.`
          : removeWhy ?? '미리보기에서 본 파일 가운데 지금도 지울 수 있는 것만 지웁니다. 확정판, 작업본, 고른 시안, 내보낸 묶음, 이전 중인 에셋은 지우지 않습니다.')}
      </p>
      {preview && preview.blocked.length ? (
        <ul className="cleanup-blocked hint hint-warn">
          {preview.blocked.map((b, i) => (
            <li key={i}>살피지 못함 · {CLEANUP_CATEGORY_WORDS[b.category]} · {b.scope.startsWith('assets/') ? whose(`${b.scope}/`, view?.assetNames ?? {}).name : b.scope}: {b.message}</li>
          ))}
        </ul>
      ) : null}
      {preview && preview.targets.length ? (
        <details className="export-folder">
          <summary>지울 파일 펼쳐 보기</summary>
          <ul className="export-list cleanup-list">
            {preview.targets.map((t) => {
              if (t.category === 'unreferenced-blob') {
                return <li key={t.path} title={t.path}>{UNREFERENCED_PICTURE} · {sizeWords(t.bytes)}</li>
              }
              const { name, rest } = whose(t.path, view?.assetNames ?? {})
              return (
                <li key={t.path}>
                  {name} · {CLEANUP_CATEGORY_WORDS[t.category]} · {sizeWords(t.bytes)}
                  <span className="hint mono">{rest}</span>
                </li>
              )
            })}
          </ul>
        </details>
      ) : null}
      {result?.skipped.length ? (
        <details className="export-folder">
          <summary>건너뛴 파일 펼쳐 보기</summary>
          <ul className="export-list cleanup-list">
            {result.skipped.map(({ target, message }) => (
              <li key={target.path} title={target.category === 'unreferenced-blob' ? target.path : undefined}>
                {target.category === 'unreferenced-blob' ? UNREFERENCED_PICTURE : CLEANUP_CATEGORY_WORDS[target.category]} · {message}
                {target.category !== 'unreferenced-blob' ? <span className="hint mono">{target.path}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}
