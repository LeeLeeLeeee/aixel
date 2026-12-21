import { describe, expect, it } from 'vitest'
import { readFitWarnings, type FitRead } from '../../src/renderer/workspace/assets/fitRead'

// review-runrace2 7: reading the warnings again for the same key (the screen opened again) puts the earlier outcome
// away first, so a request waits for this read instead of going with warnings it could add.
describe('맞춤 경고 읽기', () => {
  it('같은 키로 다시 읽는 동안에는 예전 결과를 쓰지 않는다', async () => {
    let shown: FitRead | null = null
    const set = (read: FitRead | null) => { shown = read }
    readFitWarnings('k', async () => ['컷 1: 가장자리'], set)
    await new Promise((done) => setTimeout(done, 0))
    expect(shown).toEqual({ key: 'k', warnings: ['컷 1: 가장자리'] })

    let finish: (warnings: string[]) => void = () => undefined
    readFitWarnings('k', () => new Promise<string[]>((done) => { finish = done }), set)
    expect(shown).toBeNull()
    finish(['컷 1: 가장자리', '컷 2: 크기'])
    await new Promise((done) => setTimeout(done, 0))
    expect(shown).toEqual({ key: 'k', warnings: ['컷 1: 가장자리', '컷 2: 크기'] })
  })
})
