import { describe, expect, it } from 'vitest'
import { QUIT_DEADLINE_MS, QUIT_SAVE_LIMIT_MS, quitStep } from '../../src/main/quitStep'

// review-runrace2 10: words still being saved keep the app past the runs' 10 seconds, up to the lock wait; a window
// that keeps refusing to close (its map save never ends) does not keep the app forever.
describe('앱 닫기', () => {
  it('실행을 멈추고 창이 닫히면 닫는다', () => {
    expect(quitStep({ elapsedMs: 0, stopped: true, saving: false, windows: 0 })).toBe('quit')
    expect(quitStep({ elapsedMs: 0, stopped: false, saving: false, windows: 0 })).toBe('wait')
    expect(quitStep({ elapsedMs: QUIT_DEADLINE_MS, stopped: false, saving: false, windows: 0 })).toBe('exit')
  })

  it('남은 저장이 있으면 10초가 지나도 잠금 대기 상한까지 기다린다', () => {
    expect(quitStep({ elapsedMs: QUIT_DEADLINE_MS + 1, stopped: true, saving: true, windows: 0 })).toBe('wait')
    expect(quitStep({ elapsedMs: QUIT_SAVE_LIMIT_MS, stopped: true, saving: true, windows: 0 })).toBe('exit')
  })

  it('닫기를 거부하는 창도 상한이 지나면 기다리지 않는다', () => {
    expect(quitStep({ elapsedMs: QUIT_DEADLINE_MS + 1, stopped: true, saving: false, windows: 1 })).toBe('wait')
    expect(quitStep({ elapsedMs: QUIT_SAVE_LIMIT_MS, stopped: true, saving: false, windows: 1 })).toBe('exit')
  })

  it('runexit: 닫기를 요청했는데 10초가 지나도 앱이 남아 있으면(will-quit 거부) 바로 끝낸다', () => {
    const asked = { stopped: true, saving: false, windows: 0, quitAsked: true }
    expect(quitStep({ ...asked, elapsedMs: QUIT_DEADLINE_MS - 1 })).toBe('quit')
    expect(quitStep({ ...asked, elapsedMs: QUIT_DEADLINE_MS })).toBe('exit')
  })

  it('runexit: 닫기를 요청한 뒤에도 저장 중인 글이나 창이 있으면 10초가 지나도 기존처럼 기다린다', () => {
    expect(quitStep({ elapsedMs: QUIT_DEADLINE_MS + 1, stopped: true, saving: true, windows: 0, quitAsked: true })).toBe('wait')
    expect(quitStep({ elapsedMs: QUIT_DEADLINE_MS + 1, stopped: true, saving: false, windows: 1, quitAsked: true })).toBe('wait')
    expect(quitStep({ elapsedMs: QUIT_SAVE_LIMIT_MS, stopped: true, saving: true, windows: 0, quitAsked: true })).toBe('exit')
  })

  it('runexit: 저장이 10초를 넘겨 끝난 뒤 처음 닫을 때는 보통 닫기로 닫는다', () => {
    expect(quitStep({ elapsedMs: QUIT_DEADLINE_MS + 1, stopped: true, saving: false, windows: 0 })).toBe('quit')
  })
})
