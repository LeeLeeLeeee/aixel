import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { assetPaths, openAsset } from '../../src/core/asset'
import { createCharacter } from '../../src/core/stages/character'
import { button, lnFixture } from './w74LnFixture'

test('캐릭터 메뉴에서 다시 할 단계를 확인하고 몸 설정을 바꿨다가 복원한다', async () => {
  const f = await lnFixture('몸 설정')
  try {
    const { asset } = await createCharacter(f.library.root, {
      name: '설정 시험', gameId: null, request: '사람', partRig: 'biped', initialPose: 't'
    })
    const meta = assetPaths.meta(asset.dir)
    const original = await readFile(meta, 'utf8')
    await f.run(async page => {
      await button(page, '설정 시험').click()
      const name = page.locator('.ws-character-name')
      const open = async () => {
        await name.click()
        await button(page, '몸 종류·시작 자세 바꾸기').click()
        return page.getByRole('dialog', { name: '몸 종류·시작 자세 바꾸기' })
      }
      let dialog = await open()
      await expect(dialog.getByText('쓸 설정 · 현재 1번')).toBeVisible()
      await expect(dialog.getByText(/시안부터 새로 작업합니다/)).toBeVisible()
      await expect(dialog.getByText(/손수정, 보낸 묶음을 보존/)).toBeVisible()
      await dialog.getByRole('button', { name: '취소' }).click()
      expect(await readFile(meta, 'utf8')).toBe(original)
      dialog = await open()
      await dialog.getByLabel('몸 종류').selectOption('quadruped')
      await dialog.getByLabel('시작 자세 설명').fill('네 발로 서기')
      await dialog.getByRole('button', { name: '새 설정으로 바꾸기' }).click()
      await expect(dialog).toBeHidden()
      await expect.poll(async () => (await openAsset(f.library, asset.meta.assetId)).meta.partRig).toBe('quadruped')
      dialog = await open()
      await expect(dialog.getByText('쓸 설정 · 현재 2번')).toBeVisible()
      await dialog.getByLabel('설정', { exact: true }).selectOption('1')
      await dialog.getByRole('button', { name: '이전 설정으로 돌아가기' }).click()
      await expect(dialog).toBeHidden()
      await expect.poll(async () => (await openAsset(f.library, asset.meta.assetId)).meta.initialPose).toBe('t')
      expect(await f.calls()).toEqual([])
    })
  } finally {
    await f.dispose()
  }
})
