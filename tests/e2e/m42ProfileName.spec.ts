import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { openNewAsset } from './newAsset'

// M42: a game added in game-workbench has a uuid ID; its profile carries the game name, and the new-asset profile list
// shows that name instead of the ID.
test('M42: 게임 프로필 목록은 uuid 대신 게임 이름을 보인다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m42-profile-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const id = 'f5a44689-0c1e-4d2b-9a7f-1b2c3d4e5f60'
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), `${id}.json`), {
      schemaVersion: 1, gameId: id, name: '잉걸 광부', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      palette: ['#14121a', '#c0602e'], style: null, referenceHeight: 44, characters: [], items: []
    })
    for (const [gameId, folderName, version] of [['z1', '숲', 1], ['z2', '동굴', 4], ['z3', '숲', 1]] as const) {
      await writeJsonAtomic(join(libraryPaths.profiles(lib.root), `${gameId}.json`), {
        schemaVersion: 1, gameId, name: '달빛', folderName, version, view: 'side', tileSize: null,
        palette: null, style: null, referenceHeight: 44, characters: [], items: []
      })
    }
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await openNewAsset(page)
      await expect(page.locator('#new-profile option').first()).toHaveText('잉걸 광부 1판 · 팔레트 2색 · 캐릭터 키 44px')
      await expect(page.locator('#new-profile')).toHaveValue(id)
      await expect(page.locator('#new-profile option[value="z1"]')).toContainText('달빛 · 숲 · 1판 · z1')
      await expect(page.locator('#new-profile option[value="z3"]')).toContainText('달빛 · 숲 · 1판 · z3')
      await expect(page.locator('#new-profile option[value="z2"]')).toContainText('달빛 · 동굴 · 4판')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
