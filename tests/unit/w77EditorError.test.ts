import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PixelDocumentError } from '../../src/core/methods/pixel/document'
import { editorError } from '../../src/main/editorErrors'
import { ErrorDetail, errorDetailOf } from '../../src/renderer/editor/ErrorDetail'
import type { EditorResult } from '../../src/shared/editor'

const render = (detail: string | undefined): string =>
  renderToStaticMarkup(createElement(ErrorDetail, { detail, className: 'ed-open-detail' }))

describe('W77 Z4: an editor failure is a short line with the original error folded under 자세한 오류', () => {
  it('folds the errorDetail the main process makes for a failed open', () => {
    const failed: EditorResult = { ok: false, ...editorError(new PixelDocumentError('픽셀 문서: 프레임 id가 겹칩니다'), true), view: null }
    expect(failed.ok || failed.error).toBe('컷 정보가 겹침')
    const markup = render(errorDetailOf(failed))
    expect(markup).toBe('<details class="ed-open-detail"><summary>자세한 오류</summary><pre>픽셀 문서: 프레임 id가 겹칩니다</pre></details>')
  })

  it('shows nothing when the main process gives the short line alone', () => {
    const plain: EditorResult = { ok: false, ...editorError(new Error('울타리는 기본 자세에서만 고칠 수 있습니다'), false), view: null }
    expect(errorDetailOf(plain)).toBeUndefined()
    expect(render(errorDetailOf(plain))).toBe('')
    expect(errorDetailOf({ ok: false, error: '저장 실패', errorDetail: '  ', view: null })).toBeUndefined()
  })
})
