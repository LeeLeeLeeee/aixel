export function oldMotionsWords(names: readonly string[]): string {
  return `옛 기준 · ${names.join(', ')}.`
}

/**
 * W60m: asked before sending a character whose motions are on an older 기준 그림 on 「게임에 보내기」.
 */
export function OldMotionsAsk({ names, className, sendDisabled, onSend, onFix, showPrompt = true }: {
  names: readonly string[]
  className: string
  sendDisabled: boolean
  onSend: () => void
  onFix: () => void
  showPrompt?: boolean
}) {
  return (
    <div className={className} role="group" aria-label="옛 기준 동작과 함께 보내기">
      {showPrompt ? <p className="hint hint-warn">{oldMotionsWords(names)} 게임에서 동작별 모양이 달라질 수 있습니다.</p> : null}
      <button type="button" className="btn" disabled={sendDisabled} onClick={onSend}>그대로 보내기</button>
      <button type="button" className="btn" onClick={onFix}>동작 먼저 고치기</button>
    </div>
  )
}
