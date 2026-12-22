/**
 * 다른 화면에서 경로 그리기를 여는 길. 값 편집기(M33a), 프레임 이펙트 요청 칸, 묶음 날아감 칸(M33c)은 App props를 거치지 않고
 * `openPathEditor({ target, use })`를 부릅니다. App이 지금 화면을 기억해 두었다가, 붙이거나 「돌아가기」를 누르면 그 화면으로 돌아갑니다.
 */
import type { PathEditorProps } from '../../shared/effectPaths'

export type PathOpenRequest = Pick<PathEditorProps, 'open' | 'use' | 'target' | 'backdrop'>

const EVENT = 'aixel:open-path'

export function openPathEditor(request: PathOpenRequest = {}): void {
  window.dispatchEvent(new CustomEvent<PathOpenRequest>(EVENT, { detail: request }))
}

export function onOpenPathEditor(listener: (request: PathOpenRequest) => void): () => void {
  const handler = (event: Event): void => listener((event as CustomEvent<PathOpenRequest>).detail)
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}

/** A path drawn for a new effect returns to the saved form, even when an editor menu opened the library. */
export function pathEditorBack<S extends { kind: string }>(back: S, request: PathOpenRequest): S | { kind: 'library' } {
  if (back.kind === 'library' && request.target?.kind === 'valueLayer' && request.target.assetId === null && request.target.newEffect) return { kind: 'library' }
  return back
}
