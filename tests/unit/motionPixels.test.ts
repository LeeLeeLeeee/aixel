import { expect, it, vi } from 'vitest'
import type { RunPicturePixels } from '../../src/core/stages/plannedRuns'
import { runPicturePixels } from '../../src/main/picturePixels'
import { motionPixels } from '../../src/main/runner/service'

vi.mock('../../src/main/picturePixels', () => ({ runPicturePixels: vi.fn() }))

it('시트를 Codex가 그려도 동작의 픽셀 손질은 픽셀화 기본인 Sonnet이 한다', async () => {
  const [asset, stageId, , input, services, signal] = [{}, 'motion', null, {}, {}, new AbortController().signal] as unknown as Parameters<RunPicturePixels>
  const drawnBy = { tool: 'codex', model: null, account: null, effort: null } as const
  await motionPixels(async () => ({}))(asset, stageId, drawnBy, input, services, signal)
  expect(vi.mocked(runPicturePixels).mock.lastCall![2]).toMatchObject({ tool: 'claude', model: 'sonnet' })

  const runDefaults = { claude: { account: 'work', model: 'opus' }, codex: { account: null, model: null }, agy: { model: null } }
  await motionPixels(async () => ({ runDefaults }))(asset, stageId, drawnBy, input, services, signal)
  expect(vi.mocked(runPicturePixels).mock.lastCall![2]).toMatchObject({ tool: 'claude', model: 'opus', account: 'work' })
})
