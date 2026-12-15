import { describe, expect, it } from 'vitest'
import { shownError } from '../../src/renderer/common/StyleImageInput'

describe('picture field error text', () => {
  it('shows short Korean text and keeps the file error in the detail', () => {
    const moved = Object.assign(new Error("ENOENT: no such file or directory, open '/tmp/사라진.png'"), { code: 'ENOENT' })
    expect(shownError(moved, '파일을 읽지 못함')).toEqual({ text: '파일을 읽지 못함', detail: moved.message })
    expect(shownError(new Error('그림이 아님'), '파일을 읽지 못함')).toEqual({ text: '그림이 아님' })
    expect(shownError(new Error('그림을 2장까지 더 넣을 수 있습니다.'), '파일을 읽지 못함')).toEqual({ text: '그림을 2장까지 더 넣을 수 있습니다.' })
    expect(shownError('끊김', '그림을 읽을 수 없음')).toEqual({ text: '그림을 읽을 수 없음', detail: '끊김' })
  })
})
