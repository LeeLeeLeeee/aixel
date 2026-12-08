import { useEffect, useRef, useState } from 'react'
import type { EditorTarget } from '../../shared/editor'

/**
 * 01–03 stage pictures of a 3D asset come from the off-screen renderer's stored preview. When the stage's settings have
 * none yet, this asks for one (once per settings hash) and calls `onDrawn` so the screen reads the stage again.
 * Returns the words to show beside the picture in a fixed place, or null when the stored preview is there.
 */
export function useScenePreview(target: EditorTarget, enabled: boolean, key: string | null, onDrawn: () => void): string | null {
  const [words, setWords] = useState<string | null>(null)
  const asked = useRef(new Map<string, string | null>())
  const drawn = useRef(onDrawn)
  drawn.current = onDrawn
  useEffect(() => {
    if (!enabled || !key) return setWords(null)
    let active = true
    void (async () => {
      const state = await window.aixelScene.previewState(target)
      if (!active) return
      if (!state.ok) return setWords(`미리보기 상태를 읽지 못했습니다. ${state.error}`)
      if (!state.value) return setWords('작업본이 없어 미리보기가 없습니다.')
      if (state.value.stored) return setWords(null)
      const hash = state.value.settingsHash
      if (asked.current.has(hash)) return setWords(asked.current.get(hash) ?? '미리보기를 아직 그리지 않았습니다.')
      asked.current.set(hash, '미리보기 그리는 중')
      setWords('미리보기 그리는 중')
      const result = await window.aixelScene.preview(target, hash)
      const failed = result.ok ? null : `미리보기를 그리지 못했습니다. ${result.error}`
      asked.current.set(hash, failed)
      if (result.ok) drawn.current()
      if (active) setWords(failed)
    })()
    return () => { active = false }
  }, [target, enabled, key])
  return words
}
