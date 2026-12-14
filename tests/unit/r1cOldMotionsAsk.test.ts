import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { OldMotionsAsk } from '../../src/renderer/stage/OldMotionsAsk'

const names = ['걷기', '공격']
const noop = (): void => {}

describe('R1c 옛 기준 그림 경고 한 곳에', () => {
  it('두 화면에서 같은 선택을 제공하고 보내기 가능 상태를 따릅니다', () => {
    for (const className of ['todo-next-buttons', 'motion-actions']) {
      const tree = OldMotionsAsk({ names, className, sendDisabled: false, onSend: noop, onFix: noop })
      expect(tree.props.className).toBe(className)
      const [, send, fix] = tree.props.children
      expect([send.props.children, fix.props.children]).toEqual(['그대로 보내기', '동작 먼저 고치기'])
      expect(send.props.disabled).toBe(false)
    }
    const inline = OldMotionsAsk({ names, className: 'motion-actions', sendDisabled: false, showPrompt: false, onSend: noop, onFix: noop })
    expect(inline.props.children[0]).toBeNull()
  })

  it('「그대로 보내기」와 「동작 먼저 고치기」는 화면이 준 일을 하고, 보내기만 막을 수 있습니다', () => {
    const onSend = vi.fn()
    const onFix = vi.fn()
    const tree = OldMotionsAsk({ names, className: 'motion-actions', sendDisabled: true, onSend, onFix })
    const [, send, fix] = (tree.props as { children: ReactElement<{ disabled?: boolean; onClick: () => void }>[] }).children
    expect(send.props.disabled).toBe(true)
    expect(fix.props.disabled).toBeUndefined()
    send.props.onClick()
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onFix).not.toHaveBeenCalled()
    fix.props.onClick()
    expect(onFix).toHaveBeenCalledTimes(1)
  })
})
