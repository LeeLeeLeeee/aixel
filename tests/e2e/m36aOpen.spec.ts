/// <reference lib="dom" />

import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import type { OpenRequest } from '../../src/shared/openRequest'
import { openNewAsset, pickMethod } from './newAsset'
import { button, tab } from './w74LnFixture'
import { toStageScreen } from './stageScreen'
import { writeTestSettings } from './taskFixture'

const ELECTRON = createRequire(__filename)('electron') as unknown as string
const APP = join(__dirname, '..', '..')

async function library(temp: string, name: string): Promise<{ root: string; assetId: string }> {
  registerBuiltinMethods()
  const lib = await createLibrary(join(temp, name), name)
  const image = blankImage(16, 16)
  for (let y = 4; y < 14; y++) for (let x = 5; x < 11; x++) setPixel(image, x, y, '#c0602e')
  const png = join(temp, `${name}.png`)
  await writeFile(png, encodePng(image))
  const { assetId } = await importPicture(lib, png, { name: `${name} 인형`, palette: ['#c0602e'] })
  return { root: lib.root, assetId }
}

/** What game-workbench does: a handoff start of this app with the request; 0 = the running window took it. */
function handOff(userData: string, request: OpenRequest): Promise<number | null> {
  return new Promise((done) => {
    const child = spawn(ELECTRON, ['.'], { cwd: APP, stdio: 'ignore',
      env: { ...process.env, AIXEL_USER_DATA: userData, AIXEL_OPEN: JSON.stringify(request), AIXEL_OPEN_HANDOFF: '1' } })
    child.once('exit', (code) => done(code))
  })
}

const lastLibrary = async (userData: string): Promise<string> => (JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8')) as { lastLibrary: string }).lastLibrary
const pathCanvas = (page: Page) => page.getByTestId('path-canvas')

test('M36a 리뷰: 열기 요청은 저장 안 한 경로를 묻고, 실패하면 화면과 마지막 라이브러리를 그대로 두고, 요청마다 새 편집기로 엽니다', async () => {
  test.setTimeout(120_000)
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m36a-'))
  const userData = join(temp, 'user-data')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const a = await library(temp, 'A')
    const b = await library(temp, 'B')
    app = await electron.launch({ args: ['.'], env: { ...process.env, AIXEL_USER_DATA: userData, AIXEL_LIBRARY: '' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    // A 게임에서 경로 그리기를 열고 모양을 바꿉니다(저장 안 함).
    expect(await handOff(userData, { library: a.root, screen: 'path' })).toBe(0)
    await expect(pathCanvas(page)).toBeVisible()
    await page.getByRole('button', { name: '이펙트 모양', exact: true }).click()
    expect(await lastLibrary(userData)).toBe(a.root)

    // B 라이브러리에 없는 에셋: 글로 알리고, 그리던 경로와 마지막 라이브러리는 그대로(막힘 2, 5).
    expect(await handOff(userData, { library: b.root, screen: 'asset', assetId: a.assetId })).toBe(0)
    await expect(page.getByRole('status').filter({ hasText: `이 라이브러리에 그 에셋이 없습니다 (aixel ID ${a.assetId}).` })).toBeVisible()
    await expect(page.getByRole('button', { name: '이펙트 모양', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(await lastLibrary(userData)).toBe(a.root)

    // B 게임의 경로 그리기: 먼저 묻습니다. 「계속 그리기」면 아무것도 바뀌지 않습니다(막힘 2).
    expect(await handOff(userData, { library: b.root, screen: 'path' })).toBe(0)
    const ask = page.getByRole('alertdialog', { name: '그리던 경로 · 저장 전' })
    await expect(ask).toContainText('저장 전 경로 1개')
    await expect(ask).toBeVisible()
    await ask.getByRole('button', { name: '계속 그리기' }).click()
    await expect(page.getByRole('button', { name: '이펙트 모양', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(await lastLibrary(userData)).toBe(a.root)

    // 「버리고 열기」: B 라이브러리의 새 편집기, A의 모양은 따라오지 않습니다(막힘 1).
    expect(await handOff(userData, { library: b.root, screen: 'path' })).toBe(0)
    await ask.getByRole('button', { name: '버리고 열기' }).click()
    await expect(page.getByRole('button', { name: '이펙트 모양', exact: true })).toHaveAttribute('aria-pressed', 'false')
    expect(await lastLibrary(userData)).toBe(b.root)

    // 점을 저장한 뒤 이름과 뜻만 바꿔도 저장 창 위에서 묻고, 계속하면 입력값을 보존합니다.
    await page.getByRole('button', { name: '이펙트 모양', exact: true }).click()
    await page.getByRole('button', { name: '점 잇기', exact: true }).click()
    const canvas = pathCanvas(page)
    const box = (await canvas.boundingBox())!
    await canvas.click({ position: { x: box.width * 0.46, y: box.height * 0.5 } })
    await canvas.click({ position: { x: box.width * 0.54, y: box.height * 0.5 } })
    const saveButton = page.getByRole('button', { name: '판으로 저장', exact: true })
    const save = page.getByRole('dialog', { name: '경로 저장', exact: true })
    const name = save.getByLabel('경로 이름')
    const meaning = save.getByLabel('경로 뜻')
    await saveButton.click()
    await name.fill('저장한 이름')
    await save.getByRole('button', { name: '저장', exact: true }).click()
    await page.getByRole('dialog', { name: '이 경로 사용' }).getByRole('button', { name: '닫기', exact: true }).click()
    await saveButton.click()
    await name.fill('입력 중인 이름')
    await meaning.fill('입력 중인 뜻')
    expect(await handOff(userData, { library: a.root, screen: 'path' })).toBe(0)
    await expect(ask).toBeVisible()
    await expect(ask.and(page.locator('dialog:modal'))).toBeVisible()
    if (process.env.W102_SHOTS) await page.screenshot({ path: join(process.env.W102_SHOTS, 'path-save-open-confirm.png') })
    await ask.getByRole('button', { name: '계속 그리기' }).click()
    await expect(name).toHaveValue('입력 중인 이름')
    await expect(meaning).toHaveValue('입력 중인 뜻')
    await expect(ask).toHaveCount(0)
    expect(await lastLibrary(userData)).toBe(b.root)
    await page.keyboard.press('Escape')

    // 그리던 것이 없으면 묻지 않고 엽니다.
    expect(await handOff(userData, { library: b.root, screen: 'asset', assetId: b.assetId })).toBe(0)
    await expect(page.getByText('B 인형').first()).toBeVisible()
    await expect(pathCanvas(page)).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

test('W70s: 동작 열기 요청은 단계 화면과 같은 기준으로 확정 판을 기다립니다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w70s-'))
  const userData = join(temp, 'user-data')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root, assetId } = await library(temp, 'A')
    await writeTestSettings(userData)
    app = await electron.launch({ args: ['.'], env: { ...process.env, AIXEL_USER_DATA: userData, AIXEL_LIBRARY: '' } })
    const page = await app.firstWindow()
    const request: OpenRequest = { library: root, screen: 'motions', assetId, motion: '걷기' }
    const openNote = page.locator('.open-note')

    expect(await handOff(userData, request)).toBe(0)
    await expect(openNote).toContainText('손질을 먼저 확정해 주세요.')
    // The imported character has only a 손질 draft. Compare the handoff's reason with the one on that stage.
    await toStageScreen(page, '손질')
    const button = page.getByRole('button', { name: '동작 · 손질 확정 뒤', exact: true })
    await expect(button).toBeDisabled()
    const why = await button.getAttribute('title')
    expect(why).toBeTruthy()
    await expect(openNote).toContainText(why!)
    const motion = page.getByRole('button', { name: '동작 없음 · 걷기', exact: true })
    await expect(motion).toHaveCount(0)

    const asset = await openAsset(await openLibrary(root), assetId)
    await new StageStore<PixelDocument>(asset, '04-touch').commitVersion('human')

    expect(await handOff(userData, request)).toBe(0)
    await expect(motion).toBeVisible()
    await expect(page.getByRole('textbox', { name: '동작 이름' })).toHaveValue('걷기')
    await expect(openNote).toContainText('「걷기」 동작 없음')
    await expect(page.getByRole('button', { name: '모형 맞추기', exact: true })).toBeEnabled()
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

test('W102 앱에서 연 경로는 새 에셋으로, 게임에서 연 경로는 목록으로 돌아간다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w102-path-return-'))
  const userData = join(temp, 'user-data')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = await library(temp, 'A')
    await writeTestSettings(userData)
    app = await electron.launch({ args: ['.'], env: { ...process.env, AIXEL_USER_DATA: userData, AIXEL_LIBRARY: '' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    expect(await handOff(userData, { library: root, screen: 'path' })).toBe(0)
    await tab(page, '팔레트').click()
    await tab(page, /^에셋 /).click()
    await openNewAsset(page)
    await button(page, '이펙트').click()
    await pickMethod(page, '값으로 만들기', '만드는 법')
    const name = page.getByLabel('이름', { exact: true })
    const request = page.getByLabel('말로 요청 (선택)')
    await name.fill('손으로 그린 불꽃')
    await request.fill('푸른 테두리')
    await button(page, '선으로 모양 그리기').click()
    await expect(pathCanvas(page)).toBeVisible()
    await button(page, '돌아가기').click()
    await expect(name).toHaveValue('손으로 그린 불꽃')
    await expect(request).toHaveValue('푸른 테두리')

    await button(page, '선으로 모양 그리기').click()
    await expect(pathCanvas(page)).toBeVisible()
    await expect(button(page, '이펙트 모양')).toHaveAttribute('aria-pressed', 'true')
    expect(await handOff(userData, { library: root, screen: 'path' })).toBe(0)
    await expect(button(page, '이펙트 모양')).toHaveAttribute('aria-pressed', 'false')
    await button(page, '돌아가기').click()
    await expect(page.locator('.new-screen')).toBeHidden()
    await expect(button(page, 'A 인형')).toBeVisible()
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
