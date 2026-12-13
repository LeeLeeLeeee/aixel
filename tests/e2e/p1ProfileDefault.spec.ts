import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { openNewAsset } from './newAsset'

// 1-2: the new-asset form shows its game profile without opening 「더 정하기」, and starts from the profile picked last,
// not the first one by name.
test('1-2: 새 에셋의 게임 프로필은 접지 않고 보이고, 지난번에 고른 것으로 시작한다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-p1-profile-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    for (const [gameId, name] of [['game-a', '가 게임'], ['game-b', '나 게임']]) {
      await writeJsonAtomic(join(libraryPaths.profiles(lib.root), `${gameId}.json`), {
        schemaVersion: 1, gameId, name, version: 1, view: 'side', tileSize: { width: 16, height: 16 },
        palette: ['#14121a', '#c0602e'], style: null, referenceHeight: 44, characters: [], items: []
      })
    }
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await openNewAsset(page)
      const profile = page.locator('#new-profile')
      await expect(profile).toBeVisible()
      await expect(profile).toHaveValue('game-a')
      await profile.selectOption('game-b')
      await page.reload()
      await openNewAsset(page)
      await expect(page.locator('#new-profile')).toHaveValue('game-b')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
