import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { saveAssetMeta } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { readExportPreview } from '../../src/core/sendToGame'
import { documentHash, StageStore } from '../../src/core/stage'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { motionStageId, settingsPath, type MotionSettings } from '../../src/core/stages/motions'
import { versionRef } from '../../src/core/stages/state'
import { actPixelTask, confirmPixelTask } from '../../src/core/stages/taskCleanup'
import { requirePrereqs } from './prereqs'
import { openTaskSend } from './stageScreen'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, launchTaskApp, openPage, pythonPath, RED, spirit, touchWorkspace } from './w74Tasks'

requirePrereqs('python')

test('W203: 남은 손질을 알리고, 기준 그림과 동작의 색을 이어서 확정해 보낸다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('기준 그림 색')
  try {
    const fake = await prepareFakeAi(dirname(fixture.userData))
    await fake.setPlan({ message: JSON.stringify({ requested: true, natural: true, summary: '색 수정 검토', issues: [] }) })
    const { asset, target } = await spirit(fixture.library.root)
    const { assetId } = asset.meta
    const task = { ...target('04-touch'), taskId: 'pixel' } as const
    const pixelTask = async () => (await readCharacterTasks(task)).tasks.find(({ id }) => id === 'pixel')!
    await actPixelTask(task, { kind: 'prepare' }, { pythonPath })
    await confirmPixelTask(task, { confirmHash: (await pixelTask()).confirmHash! })
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const base = (await touch.latestVersion())!
    const source = versionRef(asset, base)
    const id = randomUUID()
    asset.meta.motions['걷기'] = id
    const walk = new StageStore<PixelDocument>(asset, motionStageId(id))
    await walk.createDraft(base.document, 'human', { inputs: [source], startedFrom: null })
    await writeJsonAtomic(settingsPath(walk), {
      request: { name: '걷기', description: '', frameCount: 1, loop: true }, source, plan: { kind: 'draw', rows: [] }
    } satisfies MotionSettings)
    await walk.commitVersion('human')
    asset.meta.profile = { gameId: 'game-1', version: 1 }
    await saveAssetMeta(asset)
    await writeJsonAtomic(join(libraryPaths.profiles(fixture.library.root), 'game-1.json'), {
      schemaVersion: 1, gameId: 'game-1', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      palette: ['#14121a', '#a8502a'], style: null, referenceHeight: 44, characters: [], items: []
    })
    await actPixelTask(task, { kind: 'edit', finalHash: (await readCharacterTasks(task)).pixel!.finalHash }, { pythonPath })
    const { document } = await touch.readDraft()
    await touch.applyEdit({ author: 'human', baseHash: documentHash(document), changes: [
      { type: 'cells', layerId: document.layers[0].id, frameId: document.frames[0].id, cells: [{ x: 20, y: 30, before: RED, after: null }] } as never
    ] })

    const app = await launchTaskApp(fixture.userData, fixture.library.root, fake.env)
    try {
      const page = await openPage(app)
      await button(page, '정령').first().click()
      const openSend = async () => {
        await openTaskSend(page)
        await page.getByRole('combobox', { name: '받는 게임' }).selectOption('game-1')
      }
      await openSend()
      await expect(page.getByRole('button', { name: /고치러 가기/ })).toHaveText([/^걷기/, /^기준 그림/])
      const fix = page.getByRole('dialog', { name: '게임 팔레트에 맞춰 색 고치기' })
      const openBase = () => page.getByRole('button', { name: new RegExp(`^기준 그림 · ${RED}`) }).click()
      await openBase()
      const blocked = fix.getByRole('region', { name: '확정할 수 없는 까닭' })
      await expect(blocked).toContainText('아직 확정하지 않은 작업')
      await expect(blocked.getByRole('listitem')).toHaveText(['손질 그림'])
      await expect(fix.getByRole('button', { name: /한 번에 바꾸기/ })).toHaveCount(0)
      await blocked.getByRole('button', { name: '픽셀 손질 열기' }).click()
      await expect(fix).toHaveCount(0)
      await expect(touchWorkspace(page)).toBeVisible()
      expect(await touch.listVersions()).toEqual([1])
      await touch.undo()

      await openSend()
      await openBase()
      await expect(fix).toContainText('동작 1개는 옛 기준 판으로 남습니다.')
      const apply = fix.getByRole('button', { name: '고른 컷 1개 한 번에 바꾸기' })
      const confirm = fix.getByRole('button', { name: '새 판으로 확정' })
      await apply.click()
      await confirm.click()
      await expect(fix).toHaveCount(0)
      expect(await pixelTask()).toMatchObject({ hasDraft: false, confirmWhy: '이미 확정한 판입니다.' })
      await page.getByRole('button', { name: new RegExp(`^걷기 · ${RED}`) }).click()
      await fix.getByRole('button', { name: '옛 기준 그대로 쓰기' }).click()
      await apply.click()
      await confirm.click()
      await fix.getByRole('button', { name: '그림 검토 요청' }).click()
      await confirm.click()
      await expect(fix).toHaveCount(0)
      expect((await readExportPreview(fixture.library, assetId, 'game-1')).blockers).toEqual([])
      await page.locator('.ws-next').filter({ hasText: /^보내기$/ }).click()
      const old = page.getByRole('button', { name: '그대로 보내기' })
      const sent = page.getByRole('region', { name: '보낸 묶음', exact: true })
      await expect(old.or(sent)).toBeVisible()
      if (await old.isVisible()) await old.click()
      await expect(sent).toContainText('1번째 묶음')
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
