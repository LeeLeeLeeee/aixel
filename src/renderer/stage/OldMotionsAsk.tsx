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

export function OmittedMotionsAsk({ names, confirming, hasOlder, disabled, onSend, onCancel }: {
  names: readonly string[]
  confirming: boolean
  hasOlder: boolean
  disabled: boolean
  onSend: () => void
  onCancel: () => void
}) {
  return (
    <section className="card" aria-label="전에 보냈지만 빠진 동작">
      <h3>전에 보냈지만 빠진 동작 {names.length}개</h3>
      <p>{names.join(', ')}</p>
      <p>game-workbench에서 가져올 때 게임에 있는 동작을 남길지 묻습니다.</p>
      {confirming && <div className="send-action-buttons" role="group" aria-label="이전 동작이 빠진 묶음 보내기">
        {hasOlder && <p className="hint hint-warn">옛 기준 동작도 포함됩니다. 게임에서 동작별 모양이 달라질 수 있습니다.</p>}
        <button type="button" className="btn" disabled={disabled} onClick={onSend}>이대로 보내기</button>
        <button type="button" className="btn" onClick={onCancel}>취소</button>
      </div>}
    </section>
  )
}
