export function SaveRecovery(p: { reason: string; busy: boolean; resolve(reapply: boolean): void }): React.JSX.Element {
  return <div role="alert" className="tm-right tm-size-warn">
    <strong>{p.reason}</strong>
    <span>최신 판에 내가 바꾼 부분만 다시 적용합니다.</span>
    <button type="button" className="ws-btn" disabled={p.busy} onClick={() => p.resolve(true)}>다시 적용</button>
    <span>최신으로 다시 열면 저장하지 못한 변경을 버립니다.</span>
    <button type="button" className="ws-btn" disabled={p.busy} onClick={() => p.resolve(false)}>최신으로 다시 열기</button>
  </div>
}
