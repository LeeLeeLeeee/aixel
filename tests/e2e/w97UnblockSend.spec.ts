import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExportJson } from '../../src/core/exportBundle'
import { openAsset } from '../../src/core/asset'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { GameProfile } from '../../src/core/profile'
import { StageStore } from '../../src/core/stage'
import { defaultsFor, readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { exportStageOf } from '../../src/core/stages/kinds'
import { versionRef } from '../../src/core/stages/state'
import { EXPORT_IPC } from '../../src/shared/api'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { pauseIpc } from './taskFixture'
import { tallCopy } from './w81AssetFixture'
import { openStage } from './w82Tabs'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('onboarding')

const topDirections = { set: 'top-down', base: 's', drawn: { e: 'f1', n: 'f1' }, flip: {} } as const
const quarterDirections = { set: 'quarter', base: 'se', drawn: { ne: 'f1' }, flip: {} } as const

const sideDirection = '옆모습 1장 · 게임에서 왼쪽을 볼 때 좌우 반전'

for (const scenario of [
  { name: '프로필 없는 옆모습', file: 'side', expected: [sideDirection], files: [], publish: true },
  { name: '프로필이 옆모습으로 바뀐 쿼터뷰', file: 'quarter-changed', linked: true, expected: ['기준 방향 1장'] },
  { name: '방향 세트가 있는 쿼터뷰', file: 'quarter', directions: quarterDirections, expected: ['오른쪽 위', '왼쪽 아래', '왼쪽 위'], files: ['ne'], flip: { sw: 'se', nw: 'ne' }, publish: true },
  { name: '프로필과 방향 세트가 있는 탑뷰', file: 'top', linked: true, directions: topDirections, expected: ['오른쪽', '위쪽(뒷면)', '왼쪽'], files: ['e', 'n'], flip: { w: 'e' }, publish: true },
  { name: '미리보기와 옆모습 프로필이 늦게 오는 경우', file: 'side-delayed', linked: true, delayed: true, expected: [sideDirection] }
]) {
  test(`W97 ⑥ ${scenario.name}에서 방향과 보내기 단추 확인`, async () => {
    const { fixture, assetId, open } = await tallCopy('W97 방향 확인')
    try {
      const gameId = 'w97-send-directions'
      const gameName = '방향 시험 게임'
      const profile: GameProfile = {
        schemaVersion: 1, gameId, name: gameName, version: 2, view: scenario.file === 'top' ? 'top' : 'side', camera: scenario.file === 'top' ? 'top-down' : 'side',
        tileSize: { width: 32, height: 32 }, palette: null, style: null, referenceHeight: 64, characters: [], items: []
      }
      const asset = await openAsset(fixture.library, assetId)
      const spec = await readCharacterSpec(asset)
      if (scenario.linked) {
        const original: GameProfile = scenario.delayed || scenario.file === 'top' ? profile : { ...profile, version: 1, view: 'top', camera: 'quarter' }
        await writeCharacterSpec(asset, { ...spec, profile: original, defaults: defaultsFor(original) })
        await writeFile(join(asset.dir, 'meta.json'), JSON.stringify({ ...asset.meta, profile: { gameId, version: original.version } }))
        await writeFile(join(libraryPaths.profiles(fixture.library.root), gameId + '.json'), JSON.stringify(profile))
      } else {
        await writeCharacterSpec(asset, { ...spec, profile: null, defaults: defaultsFor(null) })
        await writeFile(join(asset.dir, 'meta.json'), JSON.stringify({ ...asset.meta, profile: null }))
      }

      if (scenario.directions) {
        const baseStage = await exportStageOf(asset)
        if (!baseStage) throw new Error('기준 단계 없음')
        const base = await new StageStore<PixelDocument>(asset, baseStage).latestVersion()
        if (!base) throw new Error('기준 판 없음')
        const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
        const document = {
          ...base.document,
          directions: withFlips({ ...scenario.directions, drawn: Object.fromEntries(Object.keys(scenario.directions.drawn).map(direction => [direction, base.document.frames[0].id])) })
        }
        const input = versionRef(asset, base)
        await directions.createDraft(document, 'human', { inputs: [input], startedFrom: input })
        await directions.commitVersion('human')
      }

      await open(async (page, app) => {
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.getByRole('button', { name: '톨', exact: true }).first().click()
        await expect(page.locator('.ws-map')).toBeVisible()
        const box = page.getByRole('region', { name: '게임에 보내기', exact: true })
        const plan = box.getByRole('region', { name: '보낼 것' })
        const receiving = box.getByText(/^받는 곳 ·/)
        const send = page.locator('.ws-next')
        try {
          if (scenario.delayed) {
            const waitingPreview = await pauseIpc(app, EXPORT_IPC.inspectCharacterSend, { all: true })
            const waitingProfile = await pauseIpc(app, STAGE_SETUP_IPC.listProfiles, { all: true })
            await openStage(page, /^보내기$/)
            await Promise.all([waitingPreview.wait(), waitingProfile.wait()])
            await expect(send).toBeDisabled()
            await expect(plan).toHaveCount(0)
            const initial = await send.boundingBox()
            await waitingPreview.resume()
            await expect(send).toBeEnabled()
            await expect(receiving).toContainText('game-workbench')
            await waitingProfile.resume()
            await expect(receiving).toContainText(gameName)
            expect(await send.boundingBox()).toEqual(initial)
          } else {
            await openStage(page, /^보내기$/)
          }
          await expect(receiving).toContainText(scenario.linked ? gameName : 'game-workbench')
          await expect(plan.getByRole('button', { name: /^기준 그림 · 1판/ })).toBeVisible()
          await expect(plan).toContainText('동작 없음 · 자세만')
          await expect(box.getByRole('heading', { name: '게임 연결' })).toBeHidden()
          await receiving.click()
          for (const label of scenario.expected) {
            if (scenario.directions) await expect(plan.getByRole('button', { name: new RegExp(`^${label.replace(/[()]/g, '\\$&')} ·`) })).toBeVisible()
            else await expect(box.getByText(label, { exact: true })).toBeVisible()
          }
          if (scenario.publish) {
            await expect(send).toHaveText('보내기')
            await send.click()
            await expect(box.getByRole('region', { name: '보낸 묶음' })).toContainText('1번째 묶음')
            const manifest: ExportJson = JSON.parse(await readFile(join(fixture.bundleDir(assetId), 'export.json'), 'utf8'))
            expect(manifest.profile?.gameId ?? null).toBe(scenario.linked ? gameId : null)
            expect(Object.keys(manifest.files).filter(file => /^기준그림-[a-z]+\.png$/.test(file)).sort()).toEqual(
              (scenario.files ?? []).map(direction => `기준그림-${direction}.png`).sort()
            )
            const bundleAsset = JSON.parse(await readFile(join(fixture.bundleDir(assetId), 'asset.json'), 'utf8'))
            if (scenario.directions) expect(bundleAsset.directions).toMatchObject({
              base: scenario.directions.base, flip: scenario.flip
            })
            else expect(bundleAsset.directions).toBeUndefined()
          }
        } finally {
          const file = `09-01-${scenario.file}.png`
          const dir = process.env.W97_WALK_SHOTS
          await page.screenshot({ path: dir ? join(dir, file) : test.info().outputPath(file), scale: 'css', animations: 'disabled' })
        }
      })
    } finally {
      await fixture.dispose()
    }
  })
}
