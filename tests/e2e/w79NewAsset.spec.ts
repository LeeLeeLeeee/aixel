import { expect, test, type Page } from '@playwright/test'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { documentHash, StageStore } from '../../src/core/stage'
import { libraryPaths, listAssetIds, type Library } from '../../src/core/library'
import { createPalette } from '../../src/core/palette'
import { createCharacter, readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { pngUrl } from '../../src/core/stages/pictures'
import { readKindRequest } from '../../src/core/stages/kinds'
import { readCandidates } from '../../src/core/stages/state'
import { readCandidateDesignStyle } from '../../src/core/stages/stylePrompts'
import { createStyleDraft, publishStyleDraft, putStyleImages, readAssetStyleSnapshot, recordStyleTest, saveStyle } from '../../src/core/styles'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { RUN_IPC } from '../../src/shared/runs'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { STYLE_IPC, type StyleEdit } from '../../src/shared/styles'
import { openNewAsset, openPart, openStart, pickMethod, pickOtherBody } from './newAsset'
import { toTaskScreen, waitForTaskScreen } from './stageScreen'
import { backToLibrary, button, lnFixture, tab } from './w74LnFixture'
import { currentStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const drawings = [1, 2, 3].map((i) => resolve(`tests/fixtures/m2-design/cand${i}.png`))
const styleButton = (page: Page) => page.locator('#new-style')
const nameField = (page: Page) => page.locator('#new-name')
const requestField = (page: Page) => page.locator('#new-request')
const make = (page: Page) => button(page, /^(에셋 만들기|시안 요청 · Codex$)/)
const outcome = (page: Page, name: string) => page.getByRole('region', { name: '한꺼번에 만든 결과' }).getByRole('listitem').filter({ hasText: name })

async function setupStyles(lib: Library) {
  const palette = await createPalette(lib, '먹선 전용 팔레트')
  const draft = await createStyleDraft(lib)
  const bytes = await readFile(drawings[0])
  const representativeImages = await putStyleImages(lib, { draftId: draft.draftId }, [{ bytes, name: '경비병 그림' }])
  const edit: StyleEdit = {
    name: '먹선', description: '선이 뚜렷함', representativeImages,
    paletteRef: { paletteId: palette.paletteId, version: palette.version },
    pixelization: { outline: { mode: 'keep' }, dithering: 'off', edgeMidtones: false }
  }
  const firstTest = await readFile(drawings[1])
  const [firstPicture] = await putStyleImages(lib, draft, [{ bytes: firstTest, name: '첫 저장 전 경비병' }])
  await recordStyleTest(lib, draft, {
    subject: '경비병', edit, version: null, image: firstPicture,
    quickFit: { state: 'failed', error: '시험 변환 실패' }
  })
  const first = await publishStyleDraft(lib, draft.draftId, edit, draft.revision)
  const latest = await saveStyle(lib, first.styleId, first.version, { ...edit, name: '새 먹선', pixelization: { ...edit.pixelization, edgeMidtones: true } })
  const [testPicture] = await putStyleImages(lib, latest, [{ bytes: await readFile(drawings[2]), name: '2판 경비병' }])
  await recordStyleTest(lib, latest, {
    subject: '경비병', edit: latest, version: latest.version, image: testPicture,
    quickFit: { state: 'failed', error: '시험 변환 실패' }
  })
  const ref = { styleId: first.styleId, version: first.version }
  await writeFile(join(libraryPaths.profiles(lib.root), 'quarter.json'), JSON.stringify({
    schemaVersion: 1, gameId: 'quarter', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48,
    tileSize: null, palette: null, styleRef: ref, characters: [], items: []
  }))
  await recordStyleTest(lib, latest, {
    subject: '경비병', edit: { ...latest, description: '저장 전 바꾼 값' }, version: null, image: representativeImages[0],
    quickFit: { state: 'failed', error: '시험 변환 실패' }
  })
  return { first, latest, ref, bytes, firstTest }
}

async function assetNamed(lib: Library, name: string) {
  const assets = await Promise.all((await listAssetIds(lib)).map((id) => openAsset(lib, id)))
  const asset = assets.find(({ meta }) => meta.name === name)
  if (!asset) throw new Error(`에셋이 없습니다. ${name}`)
  return asset
}

async function selectStyle(page: Page, name: string | RegExp) {
  await styleButton(page).click()
  await page.getByRole('group', { name: '고를 화풍' }).getByRole('button', { name }).click()
}

test('게임 기본 화풍의 과거 판, 자세 참고, 붙여넣기, 화풍 편집 왕복', async () => {
  const fixture = await lnFixture('새 에셋 화풍')
  try {
    await fixture.settings()
    const { first, ref, bytes, firstTest } = await setupStyles(fixture.library)
    await fixture.ai.setPlan({ designFiles: drawings })
    await fixture.run(async (page) => {
      await tab(page, '화풍').click()
      await expect(button(page, '새 먹선')).toBeVisible()
      await button(page, '새 먹선').click()
      await expect(page.locator('.style-editor-page')).toBeVisible()
      await button(page, '라이브러리').click()
      await expect(tab(page, '화풍')).toHaveAttribute('aria-selected', 'true')

      await openNewAsset(page)
      await page.locator('#new-profile').selectOption('quarter')
      await expect(styleButton(page)).toContainText('먹선 1판')
      await expect(page.locator('#new-style-status')).toContainText('게임 기본')
      await expect(page.getByAltText('최근 시험 그림', { exact: true })).toHaveAttribute('src', pngUrl(firstTest))
      await styleButton(page).click()
      const defaultStyle = page.getByRole('group', { name: '고를 화풍' }).getByRole('button', { name: /먹선 1판 게임 기본/ })
      await expect(defaultStyle.getByAltText('대표 그림')).toBeVisible()
      await expect(defaultStyle.getByAltText('최근 시험 그림')).toHaveAttribute('src', pngUrl(firstTest))
      const latestStyle = page.getByRole('group', { name: '고를 화풍' }).getByRole('button', { name: /새 먹선 2판/ })
      await expect(latestStyle.getByAltText('최근 시험 그림')).toHaveAttribute('src', pngUrl(await readFile(drawings[2])))
      await defaultStyle.click()
      const posture = page.getByLabel('마네킹 자세 참고')
      const goal = page.getByLabel('이 캐릭터의 목표')
      await openPart(page, 'pose')
      await expect(posture).not.toBeChecked()
      await button(page, '사람형 (두발)').click()
      await expect(goal).toHaveValue('move')
      await goal.selectOption('stand')
      await posture.check()
      await expect(goal).toHaveValue('stand')

      await page.locator('#new-palette').selectOption('none')
      await expect(page.getByText('어울리는 팔레트 먹선 전용 팔레트 1판 · 지금 팔레트와 다름')).toBeVisible()
      await nameField(page).fill('붙여넣은 경비병')
      await openStart(page)
      const pictureInput = page.getByRole('group', { name: '시작할 그림 입력' })
      await pictureInput.evaluate((element, base64) => {
        const picture = new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'paste.png', { type: 'image/png' })
        const data = new DataTransfer()
        data.items.add(picture)
        element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }))
      }, bytes.toString('base64'))
      await expect(page.getByAltText('붙여넣은 시작 그림')).toBeVisible()
      await button(page, '그림 빼기').click()
      await page.evaluate((base64) => {
        const picture = new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' })
        Object.defineProperty(navigator.clipboard, 'read', {
          configurable: true,
          value: async () => [new ClipboardItem({ 'image/png': picture })]
        })
      }, bytes.toString('base64'))
      await pictureInput.getByRole('button', { name: '붙여넣기' }).click()
      await expect(page.getByAltText('붙여넣은 시작 그림')).toBeVisible()
      await make(page).click()
      await waitForTaskScreen(page, '디자인 고르기')
      const pasted = page.getByRole('figure', { name: '붙여넣은 그림' })
      await expect(pasted.getByRole('img', { name: '시안 1' })).toBeVisible()
      await expect(pasted.getByRole('button', { name: '시안 1', exact: true })).toBeEnabled()
      const character = await assetNamed(fixture.library, '붙여넣은 경비병')
      const spec = await readCharacterSpec(character)
      expect(character.meta.initialPose).toBeUndefined()
      expect(character.meta.goal).toBe('stand')
      expect(character.meta.mannequin).toBeFalsy()
      expect(spec).toMatchObject({ styleRef: ref, mannequinReference: true })
      expect(await readCandidates(character)).toMatchObject([{ tool: 'asset' }])
      expect(await readAssetStyleSnapshot(character)).toMatchObject({ ...ref, pixelization: first.pixelization })
      const [representative] = first.representativeImages
      expect(await character.blobs.get(representative)).toEqual(bytes)
      expect(await fixture.calls()).toHaveLength(0)

      await backToLibrary(page)
      await openNewAsset(page)
      await openPart(page, 'pose')
      await expect(page.getByLabel('마네킹 자세 참고')).not.toBeChecked()
      for (const method of ['내 그림 가져오기', '3D']) {
        await pickMethod(page, method)
        await expect(styleButton(page)).toBeDisabled()
        await expect(styleButton(page)).toContainText('고르지 않음')
        await expect(page.locator('#new-style-status')).toContainText('픽셀·2D 그림에서 사용')
      }
      await pickMethod(page, '픽셀')
      await button(page, '이펙트').click()
      for (const mode of ['값으로 만들기', '레이어로 만들기', '스킬 그림 묶음']) {
        await pickMethod(page, mode, '만드는 법')
        await expect(styleButton(page)).toBeDisabled()
      }
      await pickMethod(page, '그림으로 만들기', '만드는 법')
      await expect(styleButton(page)).toBeEnabled()
      await button(page, '아이템').click()
      await openPart(page, 'item')
      await button(page, '들지 않음 (물약, 열쇠)').click()
      await pickMethod(page, '2D 그림')
      await expect(styleButton(page)).toBeEnabled()
      await pickMethod(page, '픽셀')
      await nameField(page).fill('복제 화풍 아이템')
      await requestField(page).fill('낡은 동전')
      await selectStyle(page, '화풍 만들기')
      await page.getByLabel('복제할 화풍').selectOption(first.styleId)
      await button(page, '복제').click()
      await expect(styleButton(page)).toContainText('새 먹선 복제 1판')
      await expect(nameField(page)).toHaveValue('복제 화풍 아이템')
      await expect(requestField(page)).toHaveValue('낡은 동전')
      await make(page).click()
      await expect(page.locator('[data-workspace-design]')).toBeVisible()
      const item = await assetNamed(fixture.library, '복제 화풍 아이템')
      expect((await readKindRequest(item))?.styleRef?.styleId).not.toBe(first.styleId)
      expect(await readAssetStyleSnapshot(item)).toMatchObject({ name: '새 먹선 복제', version: 1, pixelization: { edgeMidtones: true } })

      await backToLibrary(page)
      await openNewAsset(page)
      await button(page, '캐릭터').click()
      await page.locator('#new-profile').selectOption('quarter')
      await expect(styleButton(page)).toContainText('먹선 1판')
      await button(page, '사람형 (두발)').click()
      await page.getByLabel('이 캐릭터의 목표').selectOption('stand')
      await openPart(page, 'pose')
      await page.getByLabel('마네킹 자세 참고').check()
      await nameField(page).fill('자세 시안 경비병')
      await requestField(page).fill('길을 지키는 경비병')
      await make(page).click()
      await expect.poll(async () => (await listAssetIds(fixture.library)).length).toBe(3)
      const posed = await assetNamed(fixture.library, '자세 시안 경비병')
      expect(posed.meta.mannequin).toBeFalsy()
      const pinned = await readAssetStyleSnapshot(posed)
      expect(pinned).toMatchObject(ref)
      try {
        await expect.poll(async () => (await readCandidates(posed)).length, { timeout: 15_000 }).toBe(3)
      } catch (error) {
        // The fixture deletes its library after closing Electron. Preserve evidence even if the app cannot answer IPC.
        const evidence = await Promise.all([item, posed].map(async (asset) => {
          const folder = join(libraryPaths.asset(fixture.library.root, asset.meta.assetId), 'runs')
          const ids = await readdir(folder).catch(() => [])
          const runs = await Promise.all(ids.map(async (id) => {
            const path = join(folder, id)
            const work = join(path, 'work')
            return {
              id,
              activity: await readFile(join(path, 'activity.log'), 'utf8').catch(() => null),
              output: await readFile(join(path, 'output.log'), 'utf8').catch(() => null),
              preparedFiles: await readdir(work).catch(() => []),
              candidateFiles: await readdir(join(work, 'out')).catch(() => [])
            }
          }))
          return { asset: asset.meta.name, runs }
        }))
        const screen = await page.locator('body').innerText({ timeout: 1_000 }).catch(() => null)
        const info = test.info()
        const path = info.outputPath('design-run.json')
        await writeFile(path, JSON.stringify({ evidence, screen }, null, 2))
        await info.attach('새 에셋 시안 실행 기록', { path, contentType: 'application/json' })
        throw error
      }
      const [candidate] = await readCandidates(posed)
      expect(await readCandidateDesignStyle(posed, candidate)).toEqual({
        mannequinReference: true, styleSnapshotId: pinned?.snapshotId
      })
    })
  } finally {
    await fixture.dispose()
  }
})

test('시안 요청 IPC가 거부되어도 만든 에셋을 엽니다', async () => {
  const fixture = await lnFixture('시안 요청 연결 오류')
  try {
    await fixture.settings()
    await fixture.run(async (page, app) => {
      await app.evaluate(({ ipcMain }, channel) => {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => { throw new Error('시안 연결 시험 오류') })
      }, RUN_IPC.start)

      await openNewAsset(page)
      await nameField(page).fill('만든 경비병')
      await requestField(page).fill('녹슨 투구를 쓴 경비병')
      await make(page).click()

      await expect(page.getByText(/에셋은 만들었습니다.*시안 연결 시험 오류/)).toBeVisible()
      await expect.poll(() => listAssetIds(fixture.library)).toHaveLength(1)
    })
  } finally {
    await fixture.dispose()
  }
})

test('묶음 화풍과 줄별 예외, 대기열, 생성·전송·실행 실패와 해당 시안만 다시 요청', async () => {
  const fixture = await lnFixture('묶음 화풍과 실행')
  const hold = join(fixture.dir, 'release-designs')
  try {
    await fixture.settings()
    const { latest, ref } = await setupStyles(fixture.library)
    await fixture.ai.setPlan({ holdFile: hold, exitCode: 7 })
    await fixture.run(async (page, app) => {
      try {
        await app.evaluate(({ ipcMain }, channels) => {
          const handlers = (ipcMain as unknown as {
            _invokeHandlers: Map<string, (...args: unknown[]) => unknown>
          })._invokeHandlers
          const create = handlers.get(channels.create)!
          const start = handlers.get(channels.start)!
          const batchRuns = handlers.get(channels.batchRuns)!
          const reads: number[] = []
          ipcMain.on('w79:d:batch-reads', (_event, reply: (counts: number[]) => void) => reply(reads))
          handlers.set(channels.batchRuns, (event, root, ids) => {
            reads.push((ids as string[]).length)
            if (reads.length === 1) throw new Error('시안 상태 시험 오류')
            return batchRuns(event, root, ids)
          })
          let refused = false
          handlers.set(channels.create, (event, input) => {
            if ((input as { name: string }).name === '등록 실패 줄') return { ok: false, error: '등록 시험 오류' }
            return create(event, input)
          })
          handlers.set(channels.start, (event, input) => {
            if (!refused) { refused = true; return { ok: false, error: '시안 전송 시험 오류' } }
            return start(event, input)
          })
        }, { create: STAGE_SETUP_IPC.createCharacter, start: RUN_IPC.start, batchRuns: RUN_IPC.batchRuns })

        await openNewAsset(page)
        await page.locator('#new-profile').selectOption('quarter')
        await button(page, '여러 개 한꺼번에').click()
        await expect(styleButton(page)).toContainText('먹선 1판')
        const names = ['전송 실패 줄', '최신 화풍 줄', '화풍 없는 줄', '기본 화풍 넷', '기본 화풍 다섯', '기본 화풍 여섯', '기본 화풍 일곱', '등록 실패 줄']
        for (const [index, name] of names.entries()) {
          const n = index + 1
          const row = page.getByLabel(`${n}번째 이름`)
          if (await row.count() === 0) await button(page, '줄 더하기').click()
          await row.fill(name)
          await page.getByLabel(`${n}번째 요청 글`).fill('녹슨 투구를 쓴 경비병')
        }
        const latestRow = page.getByLabel('2번째 화풍')
        const noneRow = page.getByLabel('3번째 화풍')
        await latestRow.selectOption({ label: '새 먹선 2판' })
        await noneRow.selectOption({ label: '고르지 않음' })
        await button(page, '모든 줄 묶음 화풍으로').click()
        await expect(latestRow).toHaveValue('inherit')
        await expect(noneRow).toHaveValue('inherit')
        await expect(page.getByLabel('2번째 이름')).toHaveValue(names[1])
        await latestRow.selectOption({ label: '새 먹선 2판' })
        await noneRow.selectOption({ label: '고르지 않음' })
        await selectStyle(page, /새 먹선 2판/)
        await selectStyle(page, /먹선 1판/)
        await expect(latestRow).toHaveValue(`${latest.styleId}@2`)
        await expect(noneRow).toHaveValue('none')

        await expect(page.locator('#new-asset-why')).toContainText('먹선 1판 6줄 · 새 먹선 2판 1줄 · 고르지 않음 1줄')
        await button(page, /^8개 만들기/).click()
        await expect(outcome(page, names[0])).toContainText('에셋 만듦 · 시안 요청 실패')
        await expect(outcome(page, names[0])).toContainText('시안 전송 시험 오류')
        await expect(outcome(page, names[6])).toContainText('만듦 · 시안 상태 읽기 실패')
        await button(page, '시안 상태 다시 읽기').click()
        await expect(outcome(page, names[1])).toContainText('만듦 · 시안 만드는 중')
        await expect(outcome(page, names[1])).toContainText(/실행 중 · \d+초/)
        await expect(outcome(page, names[6])).toContainText('만듦 · 시안 대기')
        await expect(outcome(page, names[6])).toContainText('대기열 1')
        expect(await app.evaluate(({ ipcMain }) => {
          let counts: number[] = []
          ipcMain.emit('w79:d:batch-reads', null, (value: number[]) => { counts = value })
          return counts
        })).toEqual([6, 6])
        await expect(page.getByLabel('한꺼번에 만든 결과').locator('.lib-notice-head')).toContainText('대기 1줄 · 만드는 중 5줄')
        await expect(outcome(page, names[7])).toContainText('등록 시험 오류')
        const before = (await listAssetIds(fixture.library)).sort()
        expect(before).toHaveLength(7)
        expect(await readAssetStyleSnapshot(await assetNamed(fixture.library, names[0]))).toMatchObject(ref)
        expect(await readAssetStyleSnapshot(await assetNamed(fixture.library, names[1]))).toMatchObject({ version: 2 })
        expect(await readAssetStyleSnapshot(await assetNamed(fixture.library, names[2]))).toBeNull()
        expect((await readCharacterSpec(await assetNamed(fixture.library, names[0])))?.mannequinReference).toBeUndefined()
        await writeFile(hold, '')
        await expect(outcome(page, names[1])).toContainText('만듦 · 시안 실패')
        await expect(outcome(page, names[6])).toContainText('만듦 · 시안 실패')

        await outcome(page, names[1]).getByRole('button', { name: '디자인 고르기 열기' }).click()
        await waitForTaskScreen(page, '디자인 고르기')
        await expect(page.locator('.ws-state')).toHaveText('실행 실패')
        await backToLibrary(page)
        await expect(outcome(page, names[1])).toContainText('만듦 · 시안 실패')

        await fixture.ai.setPlan({ designFiles: drawings })
        await outcome(page, names[1]).getByRole('button', { name: '시안 요청만 다시' }).click()
        await expect(outcome(page, names[1])).toContainText('만듦 · 시안 나옴', { timeout: 20_000 })
        await expect(outcome(page, names[1])).toContainText('시안 3장 · 고를 차례')
        const retried = await assetNamed(fixture.library, names[1])
        const [candidate] = await readCandidates(retried)
        expect(await readCandidateDesignStyle(retried, candidate)).toEqual({
          mannequinReference: false, styleSnapshotId: (await readAssetStyleSnapshot(retried))?.snapshotId
        })
        await expect(outcome(page, names[0])).toContainText('시안 전송 시험 오류')
        expect((await listAssetIds(fixture.library)).sort()).toEqual(before)
        await outcome(page, names[1]).getByRole('button', { name: '디자인 고르기 열기' }).click()
        await waitForTaskScreen(page, '디자인 고르기')
        await expect(page.getByRole('region', { name: '그림', exact: true }).getByRole('button', { name: /^시안 [123]$/ })).toHaveCount(3)
        await backToLibrary(page)
        await expect(outcome(page, names[1])).toContainText('시안 나옴')
        await outcome(page, names[7]).getByRole('button', { name: '남은 줄 고치기' }).click()
        await expect(page.getByLabel('2번째 이름')).toHaveValue(names[7])
      } finally {
        await writeFile(hold, '')
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('한꺼번에 만든 캐릭터의 손질을 확정한 뒤 모형을 열고 같은 결과로 돌아감', async () => {
  const fixture = await lnFixture('한꺼번에 만든 캐릭터 손질')
  try {
    await fixture.settings({ pythonPath: process.env.AIXEL_TEST_PYTHON })
    await fixture.ai.setPlan({ designFiles: drawings })
    await fixture.run(async (page) => {
      await openNewAsset(page)
      await button(page, '여러 개 한꺼번에').click()
      await button(page, '사람형 (두발)').click()
      await expect(page.getByLabel('이 캐릭터의 목표')).toHaveValue('move')
      const names = ['첫 손질 병정', '기다리는 병정']
      for (const [index, name] of names.entries()) {
        await page.getByLabel(`${index + 1}번째 이름`).fill(name)
        await page.getByLabel(`${index + 1}번째 요청 글`).fill('녹슨 투구를 쓴 경비병')
      }
      await button(page, /^2개 만들기/).click()
      const result = outcome(page, names[0])
      await expect(result).toContainText('시안 나옴', { timeout: 30_000 })
      await result.getByRole('button', { name: '디자인 고르기 열기' }).click()
      await waitForTaskScreen(page, '디자인 고르기')
      await button(page, '시안 1').click()
      await button(page, '시안 1로 확정').click()
      await expect(currentStage(page)).toHaveText('남길 특징')
      await button(page, '건너뛰기').click()
      await fixture.ai.setPlan({ style: { pixelize: {} } })
      await button(page, '픽셀화 요청 · AI').click()
      await button(page, '받기 · 손질로').click({ timeout: 60_000 })
      await toTaskScreen(page, '픽셀 손질')
      await button(page, '픽셀 손질 확정').click({ timeout: 60_000 })
      const asset = await assetNamed(fixture.library, names[0])
      const touch = new StageStore(asset, '04-touch')
      await expect.poll(() => touch.listVersions()).toEqual([1])
      await expect(page.locator('.ws-state')).toHaveText('확정 1판')
      await expect(page.locator('.ws-next')).toHaveText('모형 맞추기')
      await page.locator('.ws-map [data-tab=blocks]').click()
      await expect(currentStage(page)).toHaveText('모형')
      // Opening 모형 for the first time makes its draft; blocks read before that are refused as changed.
      await expect.poll(() => new StageStore(asset, MANNEQUIN_STAGE).hasDraft()).toBe(true)
      await page.evaluate(async (target) => {
        const opened = await window.aixelBlocks.open(target)
        if (!opened.ok) throw new Error(opened.error)
        const { direction, ink, sheet } = opened.value.directions[0]
        sheet.paint.brush[ink[0]] = sheet.items[0].id
        const saved = await window.aixelBlocks.save(target, { hash: opened.value.hash, direction, sheet })
        if (!saved.ok) throw new Error(saved.error)
      }, { root: fixture.library.root, assetId: asset.meta.assetId })
      await backToLibrary(page)
      await expect(result).toContainText('시안 나옴')
      await expect(outcome(page, names[1])).toBeVisible()
      await result.getByRole('button', { name: '디자인 고르기 열기' }).click()
      await waitForTaskScreen(page, '디자인 고르기')
      await toTaskScreen(page, '픽셀 손질')
      await button(page, '직접 칠하기').click()
      await button(page, '연필').first().click()
      const canvas = page.locator('.ed-hit').first()
      await expect(canvas).toBeVisible()
      const before = documentHash((await touch.readDraft()).document)
      const box = (await canvas.boundingBox())!
      await canvas.click({ position: { x: box.width * 0.15, y: box.height * 0.15 } })
      await expect.poll(async () => documentHash((await touch.readDraft()).document)).not.toBe(before)
      await button(page, '픽셀 손질로 돌아가기').click()
      await button(page, '픽셀 손질 확정').click({ timeout: 60_000 })
      await expect.poll(() => touch.listVersions()).toEqual([1, 2])
      await expect(page.locator('.ws-state')).toHaveText('확정 2판 · 1판보다 1픽셀 바뀜')
      await expect(currentStage(page)).toHaveText('손질')
    })
  } finally {
    await fixture.dispose()
  }
})

test('몸 틀이 없는 자세 참고는 등록을 막고 기존 에셋에서는 끌 수 있음', async () => {
  const fixture = await lnFixture('몸 틀 없는 자세 참고')
  try {
    await fixture.settings()
    const input = { name: '몸 틀 없는 캐릭터', request: '갑옷을 입은 경비병', gameId: null }
    await expect(createCharacter(fixture.library.root, { ...input, mannequinReference: true }))
      .rejects.toThrow('자세를 그릴 몸 틀이 없습니다')
    expect(await listAssetIds(fixture.library)).toEqual([])
    const { asset } = await createCharacter(fixture.library.root, input)
    const spec = await readCharacterSpec(asset)
    await writeCharacterSpec(asset, { ...spec, mannequinReference: true })

    await fixture.run(async (page) => {
      await openNewAsset(page)
      await pickOtherBody(page, '몸 틀 없음 (나중에 더할 수 있음)')
      await requestField(page).fill(input.request)
      await openPart(page, 'pose')
      await page.getByLabel('마네킹 자세 참고').check()
      await expect(make(page)).toBeDisabled()
      await expect(page.locator('#new-asset-why')).toHaveText('마네킹 자세 참고 · 몸 틀 필요')
      await button(page, '여러 개 한꺼번에').click()
      await page.getByLabel('1번째 요청 글').fill(input.request)
      await expect(button(page, /^1개 만들기/)).toBeDisabled()
      await button(page, '그만두기').click()

      await button(page, input.name).click()
      await page.locator('[data-workspace-design] .ic-btn[aria-label=설정]').click()
      const posture = page.getByLabel('마네킹 자세 참고')
      await expect(posture).toBeChecked()
      await posture.click()
      await expect(posture).not.toBeChecked()
      await expect.poll(() => readCharacterSpec(asset)).toEqual({ ...spec, mannequinReference: false })
      await posture.click()
      await expect(page.getByText(/자세를 그릴 몸 틀이 없습니다/)).toBeVisible()
      await expect(posture).not.toBeChecked()
      await backToLibrary(page)
      await button(page, input.name).click()
      await page.locator('[data-workspace-design] .ic-btn[aria-label=설정]').click()
      await expect(posture).toBeEnabled()
      await expect(posture).not.toBeChecked()
    })
  } finally {
    await fixture.dispose()
  }
})

test('게임 기본 화풍을 기다리는 줄이 있으면 묶음을 만들기 전에 멈춤', async () => {
  const fixture = await lnFixture('묶음 기본 화풍 읽기')
  try {
    const { latest } = await setupStyles(fixture.library)
    await fixture.ai.setPlan({ designFiles: drawings })
    await fixture.run(async (page, app) => {
      await app.evaluate(({ ipcMain }, channel) => {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => new Promise((accept) => {
          ipcMain.once('w79:d:fail-game-style', () => accept({ ok: false, error: '게임 기본 화풍 시험 오류' }))
        }))
      }, STYLE_IPC.gameStyle)
      await openNewAsset(page)
      await button(page, '여러 개 한꺼번에').click()
      for (const [index, name] of ['묶음 화풍 줄', '개별 화풍 줄'].entries()) {
        await page.getByLabel(`${index + 1}번째 이름`).fill(name)
        await page.getByLabel(`${index + 1}번째 요청 글`).fill('녹슨 투구의 경비병')
      }
      await page.getByLabel('2번째 화풍').selectOption({ label: '새 먹선 2판' })
      await page.locator('#new-profile').selectOption('quarter')
      const batchMake = button(page, /^2개 만들기/)
      await expect(page.locator('#new-asset-why')).toHaveText('게임 기본 화풍 읽는 중')
      await expect(batchMake).toBeDisabled()
      await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.emit('w79:d:fail-game-style'))).toBe(true)
      await expect(page.locator('#new-asset-why')).toHaveText('게임 기본 화풍 읽기 실패')
      await expect(batchMake).toBeDisabled()
      expect(await listAssetIds(fixture.library)).toEqual([])
      await page.getByLabel('1번째 화풍').selectOption({ label: '고르지 않음' })
      await expect(batchMake).toBeEnabled()
      await batchMake.click()
      await expect(outcome(page, '묶음 화풍 줄')).toBeVisible()
      await expect(outcome(page, '개별 화풍 줄')).toBeVisible()
      expect(await readAssetStyleSnapshot(await assetNamed(fixture.library, '묶음 화풍 줄'))).toBeNull()
      expect(await readAssetStyleSnapshot(await assetNamed(fixture.library, '개별 화풍 줄')))
        .toMatchObject({ styleId: latest.styleId, version: 2 })
    })
  } finally {
    await fixture.dispose()
  }
})

test('새 캐릭터의 팔 끝을 끌어 시안 요청에 보냅니다', async () => {
  const fixture = await lnFixture('새 캐릭터 팔 자세')
  try {
    await writeFile(join(libraryPaths.profiles(fixture.library.root), 'quarter.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'quarter', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48,
      tileSize: null, palette: null, style: null, characters: [], items: []
    }))
    await fixture.ai.setPlan({ designFiles: drawings })
    await fixture.run(async (page) => {
      await openNewAsset(page)
      await page.locator('#new-profile').selectOption('quarter')
      await nameField(page).fill('팔을 들어 길을 가리키는 기사')
      await requestField(page).fill('철갑을 입고 길을 안내하는 기사')
      await openPart(page, 'pose')
      const pose = page.locator('.new-stage-panel')
      await pose.getByRole('button', { name: '팔 벌리기' }).click()
      const handle = page.getByRole('slider', { name: '오른팔 끝 끌기' })
      await expect(handle).toBeVisible()
      await handle.scrollIntoViewIfNeeded()
      const center = async () => {
        const box = (await handle.boundingBox())!
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      }
      const start = await center()
      const shots = process.env.AIXEL_E2E_SHOTS
      if (shots) await page.screenshot({ path: join(shots, 'new-arm-before.png') })
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x + 18, start.y - 36, { steps: 5 })
      await expect.poll(async () => (await center()).y).toBeLessThan(start.y - 8)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect.poll(center).toEqual(start)
      await expect(pose.getByRole('button', { name: '팔 벌리기' })).toHaveAttribute('aria-pressed', 'true')

      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x + 18, start.y - 36, { steps: 5 })
      await page.mouse.up()
      await pose.getByText('자세 안내', { exact: true }).click()
      await expect(pose.getByText('가이드 그림에 맞춰 두 팔과 팔꿈치의 각도를 유지합니다.', { exact: false })).toBeVisible()
      await pose.getByText('자세 안내', { exact: true }).click()
      await expect(pose.getByRole('button', { name: '팔 벌리기' })).toHaveAttribute('aria-pressed', 'false')
      if (shots) await page.screenshot({ path: join(shots, 'new-arm-after.png') })
      await make(page).click()
      await expect.poll(() => listAssetIds(fixture.library)).toHaveLength(1)
      const asset = await assetNamed(fixture.library, '팔을 들어 길을 가리키는 기사')
      expect(asset.meta.initialPose).toMatchObject({ base: 't', angles: { 'arm_l_up.spread': 90 } })
      expect(asset.meta.initialPose).not.toMatchObject({ angles: { 'arm_r_up.spread': 90, 'arm_r_up.raise': 0, 'arm_r_lo.bend': 0 } })
      await expect.poll(async () => (await readCandidates(asset)).length, { timeout: 15_000 }).toBe(3)
      expect(JSON.stringify(await fixture.calls())).toContain('-arm-pose.png')
    })
  } finally {
    await fixture.dispose()
  }
})
