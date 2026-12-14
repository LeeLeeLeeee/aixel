import { wordJosa } from '../../shared/korean'

/** 「걷기, 공격은 옛 기준 그림입니다.」 */
export function oldMotionsWords(names: readonly string[]): string {
  return `${names.join(', ')}${wordJosa(names.at(-1) ?? '', '은', '는')} 옛 기준 그림입니다.`
}

/**
 * W60m: asked before sending a character whose motions are on an older 기준 그림 (단계 화면 and 동작 화면). Only the
 * words and the two buttons are shared (R1c); when it shows, what is busy and what the buttons do stay with each screen.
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
      {showPrompt ? <p className="hint hint-warn">{oldMotionsWords(names)} 그대로 보내면 게임에서 동작마다 그림이 달라 보입니다.</p> : null}
      <button type="button" className="btn" disabled={sendDisabled} onClick={onSend}>그대로 보내기</button>
      <button type="button" className="btn" onClick={onFix}>동작 먼저 고치기</button>
    </div>
  )
}
