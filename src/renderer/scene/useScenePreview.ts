import { useEffect, useRef, useState } from 'react'
import type { EditorTarget } from '../../shared/editor'

/**
 * 01–03 stage pictures of a 3D asset come from the off-screen renderer's stored preview. When the stage view says the
 * shown settings have none (`missing`), this asks for one once per settings hash and calls `onDrawn` so the screen
 * reads the stage again. Returns the words to show beside the picture in a fixed place, or null when it is there.
 */
export function useScenePreview(target: EditorTarget, settingsHash: string | null, missing: boolean, onDrawn: () => void): string | null {
  const [words, setWords] = useState<string | null>(null)
  const asked = useRef(new Map<string, string | null>())
  const drawn = useRef(onDrawn)
  drawn.current = onDrawn
  const shown = useRef(settingsHash)
  shown.current = settingsHash
  useEffect(() => {
    if (!settingsHash || !missing) return setWords(null)
    if (asked.current.has(settingsHash)) return setWords(asked.current.get(settingsHash) ?? '저장 미리보기 없음')
    asked.current.set(settingsHash, '미리보기 그리는 중')
    setWords('미리보기 그리는 중')
    void window.aixelScene.preview(target, settingsHash).then((result) => {
      const failed = result.ok ? null : `저장 미리보기 실패 · ${result.error} · 직접 고치기에서 다시 그리기`
      asked.current.set(settingsHash, failed)
      if (result.ok) drawn.current()
      // Only the settings still shown say how their preview went.
      if (shown.current === settingsHash) setWords(failed)
    })
  }, [target, settingsHash, missing])
  return words
}
