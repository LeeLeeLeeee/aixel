import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { sendEffect } from '../../src/core/sendEffects'
import { documentHash, StageStore } from '../../src/core/stage'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import type { EffectFile } from '../../src/shared/effects/types'

test('검사 기준 게임을 바꾸고 반복 몸통을 보낸다', async () => {
  registerBuiltinMethods()
  const fixture = process.env.AIXEL_M33D_FIXTURE_DIR
  const temp = await mkdtemp(join(fixture ?? tmpdir(), 'aixel-effect-'))
  const name = '광맥 불씨'
  try {
    const lib = await createLibrary(join(temp, 'lib'), '이펙트 보내기 시험')
    const layer = newEffectLayer('body', { ...TEMPLATES.orb, params: {
      ...TEMPLATES.orb.params, color: '#3a7bd5', core: '#8fd3ff', radius: 5, pulse: 80, pulseMs: 100
    } })
    layer.follow = 'anchor'
    const asset = await createEffectValues(lib, { name, document: { version: 2, id: 'effect-test', name, description: '', layers: [layer] } })
    const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
    await stage.commitVersion('human')
    const profile = {
      schemaVersion: 1, gameId: 'ember-miner', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      palette: ['#0b0a0c', '#3a7bd5', '#8fd3ff'], style: null, referenceHeight: 44, characters: [], items: []
    }
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'ember-miner.json'), profile)
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'different.json'), { ...profile, gameId: 'different', palette: ['#000000', '#ffffff'] })
    const userData = join(temp, 'user')
    await mkdir(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name, exact: true }).click()
      await expect(page.getByText(/붙은 곳을 따라가는 층/)).toBeVisible()
      const send = page.getByRole('button', { name: '게임에 보내기', exact: true }).first()
      await send.click()
      const dialog = page.getByRole('dialog', { name: `게임에 보내기 · ${name}` })
      await expect(dialog.getByText('보낼 예정')).toBeVisible()
      const game = dialog.getByLabel('검사 기준 게임')
      await game.selectOption('different')
      await expect(dialog.getByText(/팔레트 밖 색/)).toBeVisible()
      await expect(dialog.getByRole('button', { name: '1개 보내기' })).toBeDisabled()
      // Keep 판 1 pinned in the dialog while another caller publishes 판 2.
      const { document: before } = await stage.readDraft()
      const after = { ...before, description: '투사체 몸통' }
      const change = { type: 'effect-values', before, after }
      await stage.applyEdit({ author: 'human', reason: '설명 추가', baseHash: documentHash(before), changes: [change] })
      await stage.commitVersion('human')
      expect(await sendEffect(lib, { assetId: asset.meta.assetId, version: 2 }, 'ember-miner')).toEqual({ state: 'sent', exportVersion: 1 })
      await game.selectOption('ember-miner')
      await expect(dialog.getByText(/붙은 곳을 따라가는 층/)).toBeVisible()
      await expect(dialog.getByText(/5장 · 20ms · 반복/)).toBeVisible()
      const oldVersion = dialog.getByText('알림 · 지금 게임에 간 판 2보다 옛 판입니다.')
      await expect(oldVersion).toBeVisible()
      await expect(dialog.getByRole('button', { name: '1개 보내기' })).toBeEnabled()
      if (fixture) await page.screenshot({ path: join(fixture, 'aixel-send.png') })
      await dialog.getByRole('button', { name: '1개 보내기' }).click()
      await expect(dialog.getByText('보냄', { exact: true })).toBeVisible()
      await expect(oldVersion).toBeHidden()
      await expect(dialog.getByText(/Godot용 시트 굽기/)).toBeVisible()
      const bundle = libraryPaths.export(lib.root, asset.meta.assetId)
      expect(JSON.parse(await readFile(join(bundle, 'effect.json'), 'utf8'))).toMatchObject({ sheet: { frameCount: 5, loop: true } })
      await dialog.getByRole('button', { name: '닫기' }).click()
      await send.click()
      await expect(dialog.getByText(`${name} 판 2`, { exact: true })).toBeVisible()
      await game.selectOption('ember-miner')
      await expect(dialog.getByRole('button', { name: '1개 보내기' })).toBeEnabled()
      await dialog.getByRole('button', { name: '1개 보내기' }).click()
      await expect(dialog.getByText('보냄', { exact: true })).toBeVisible()
      expect(JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8'))).toMatchObject({ exportVersion: 3 })
      if (fixture) await writeFile(join(fixture, 'fixture.json'), JSON.stringify({ library: lib.root, name, assetId: asset.meta.assetId }))
    } finally {
      await app.close()
    }
  } finally {
    if (!fixture) await rm(temp, { recursive: true, force: true })
  }
})
