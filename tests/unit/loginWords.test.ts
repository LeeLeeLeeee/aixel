import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { legacyErrorCode } from '../../src/core/errorCauses'
import { runPictureReview } from '../../src/main/runner/pictureRun'
import { runNeedsLogin, type RunView } from '../../src/shared/runs'
import { tempDir } from './helpers'

afterEach(() => vi.unstubAllEnvs())

const failed = (detail: string) => ({ state: 'failed', worker: { type: 'cli', choice: { tool: 'claude' } }, failure: { reason: '실행 결과를 정리하지 못했습니다.', detail } }) as unknown as RunView

// Claude Code's own words for a login that is missing, ended or cannot be renewed.
it.each([
  'Not logged in · Please run /login', 'Session expired. Please run /login to sign in again.', 'OAuth refresh token is no longer valid; run /login to re-authenticate',
  'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login`'
])('W148: 「%s」을 로그인 문제로 읽는다', (text) => {
  expect(runNeedsLogin(failed(text))).toBe(true)
  expect(legacyErrorCode(text, 'claude')).toBe('login-required')
})

it('W148: 요금제 안내의 /login은 로그인 문제로 읽지 않는다', () => {
  expect(runNeedsLogin(failed('You are already on the highest individual plan. For additional usage, run /login to switch to an API usage-billed account.'))).toBe(false)
})

it.each([
  ['표준 출력', `echo '{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login"}'`],
  ['오류 출력', `echo 'Not logged in · Please run /login' >&2`]
])('W148: 그림을 읽는 Claude가 %s으로 말한 로그인 오류를 버리지 않는다', async (_where, say) => {
  const bin = await tempDir()
  await writeFile(join(bin, 'claude'), `#!/bin/sh\n${say}\nexit 1\n`)
  await chmod(join(bin, 'claude'), 0o755)
  vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`)
  const review = runPictureReview({ tool: 'claude', account: null, model: null, effort: null }, bin, new AbortController().signal, 20)
  const error = await review({ prompt: '보기', images: [] }).then(() => null, (e: Error) => e)
  expect(error?.message).toContain('Not logged in')
  expect(runNeedsLogin(failed(error!.message))).toBe(true)
})
