import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { assetPaths, openAsset } from '../../src/core/asset'
import { readPublishedBundle, writeExportBundle } from '../../src/core/exportBundle'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { pixelDocument } from '../../src/core/stages/pictures'
import { switchRigConfiguration } from '../../src/core/stages/rigConfigurations'
import { seedTouch } from '../fixtures/rigCharacter'
import { openTaskSend } from './stageScreen'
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


test('몸 설정을 바꿔 이전 동작이 빠지는 묶음은 확인을 눌러야 보낸다', async () => {
  const f = await lnFixture('동작 보내기 확인')
  try {
    const { asset } = await createCharacter(f.library.root, {
      name: '동작 시험', gameId: null, request: '사람', partRig: 'biped', initialPose: 'down'
    })
    const target = { root: f.library.root, assetId: asset.meta.assetId }
    const image = blankImage(16, 16)
    setPixel(image, 8, 12, '#2d4258')
    const picture = await asset.blobs.put(encodePng(image), 'png')
    const doc = pixelDocument(16, 16, ['#2d4258'], picture)
    const frame = doc.frames[0].id
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft({ ...doc, tags: ['기준그림', '걷기'].map(name => ({
      name, from: frame, to: frame, direction: 'forward', repeat: 0
    })) }, 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    expect((await writeExportBundle(f.library, target.assetId)).exportJson.motions['걷기']).toBeDefined()
    await switchRigConfiguration(target, {
      expected: 1, body: { partRig: 'quadruped' }, initialPose: { description: '네 발로 서기' }, reuseBasis: false
    })
    const current = await openAsset(f.library, target.assetId)
    await seedTouch(current, image)

    await f.run(async page => {
      await button(page, '동작 시험').click()
      await openTaskSend(page)
      const omitted = page.getByRole('region', { name: '전에 보냈지만 빠진 동작' })
      await expect(omitted).toContainText('걷기')
      const send = page.getByRole('region', { name: '지금 할 일' }).getByRole('button', { name: '게임에 보내기', exact: true })
      const confirm = omitted.getByRole('group', { name: '이전 동작이 빠진 묶음 보내기' })
      await send.click()
      await expect(confirm).toBeVisible()
      await confirm.getByRole('button', { name: '취소' }).click()
      expect((await readPublishedBundle(current))?.exportJson.exportVersion).toBe(1)
      await send.click()
      await confirm.getByRole('button', { name: '이대로 보내기' }).click()
      await expect(page.getByRole('region', { name: 'aixel 보관함' })).toContainText('2번째 묶음')
      expect((await readPublishedBundle(current))?.exportJson.motions['걷기']).toBeUndefined()
      expect(await f.calls()).toEqual([])
    })
  } finally {
    await f.dispose()
  }
})
