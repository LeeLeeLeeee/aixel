import { _electron as electron, expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { openNewAsset, openStart } from './newAsset'
import { writeTestSettings } from './taskFixture'

const ELECTRON = createRequire(__filename)('electron') as unknown as string
const APP = join(__dirname, '..', '..')

/** What game-planner does: a handoff start of this app with the request; 0 = the running window took it. */
function handOff(userData: string, request: object): Promise<number | null> {
  return new Promise((done) => {
    const child = spawn(ELECTRON, ['.'], { cwd: APP, stdio: 'ignore',
      env: { ...process.env, AIXEL_USER_DATA: userData, AIXEL_OPEN: JSON.stringify(request), AIXEL_OPEN_HANDOFF: '1' } })
    child.once('exit', (code) => done(code))
  })
}

async function library(temp: string, name: string): Promise<string> {
  const lib = await createLibrary(join(temp, name), name)
  await mkdir(libraryPaths.profiles(lib.root), { recursive: true })
  for (const [gameId, label] of [['a-game', '먼저 나오는 게임'], ['lantern', '등불 게임']]) {
    await writeFile(join(libraryPaths.profiles(lib.root), `${gameId}.json`), JSON.stringify({
      schemaVersion: 1, gameId, name: label, version: 1, view: 'side', tileSize: { width: 16, height: 16 }, palette: ['#102030', '#c0602e', '#f0e0c0'],
      style: null, referenceHeight: 32, characters: [], items: []
    }))
  }
  return lib.root
}

const assetIds = (root: string): Promise<string[]> => readdir(libraryPaths.assets(root)).then((names) => names.filter((name) => !name.startsWith('.')), () => [])

test('W208 기획에서 온 요청은 새 에셋 화면을 채우기만 하고, 만들면 기획의 표시가 남는다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w208-'))
  const userData = join(temp, 'user-data')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const [a, b] = [await library(temp, 'A'), await library(temp, 'B')]
    await writeTestSettings(userData)
    const lantern = { library: a, screen: 'new-asset', kind: 'character', name: '등불지기', request: '낡은 외투를 입고 등불을 든 사람', gameId: 'lantern', plan: { id: 'plan-1', piece: 'person-1' } }
    // 떠 있는 창이 없을 때: 요청을 들고 새로 뜹니다.
    app = await electron.launch({ args: ['.'], env: { ...process.env, AIXEL_USER_DATA: userData, AIXEL_LIBRARY: '', AIXEL_OPEN: JSON.stringify(lantern) } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const name = page.locator('#new-name')
    const request = page.locator('#new-request')
    const game = page.locator('#new-profile')
    const mark = page.locator('.new-planned')
    const note = page.locator('.open-note')
    const kind = (label: string) => page.getByRole('navigation', { name: '종류' }).getByRole('button', { name: label, exact: true })
    await expect(name).toHaveValue('등불지기')
    await expect(request).toHaveValue('낡은 외투를 입고 등불을 든 사람')
    await expect(game).toHaveValue('lantern')
    await expect(kind('캐릭터')).toHaveAttribute('aria-pressed', 'true')
    await expect(mark).toContainText('기획에서 온 요청')
    expect(await assetIds(a)).toEqual([])
    if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'aixel-new-asset.png') })

    // 틀린 요청: 까닭을 말하고 화면은 그대로입니다.
    expect(await handOff(userData, { ...lantern, name: '' })).toBe(0)
    await expect(note).toContainText('새 에셋 요청을 열지 않음 · 이름은')
    expect(await handOff(userData, { ...lantern, library: b, gameId: 'gone', name: '그림자' })).toBe(0)
    await expect(note).toContainText('이 라이브러리에 그 게임이 없습니다 (게임 ID gone).')
    await expect(name).toHaveValue('등불지기')

    // 손대지 않은 요청은 묻지 않고 다음 요청으로 바뀝니다. 다른 종류에는 앞의 글과 표시가 따라가지 않습니다.
    expect(await handOff(userData, { ...lantern, kind: 'item', name: '등불', request: '작은 놋쇠 등불', plan: { id: 'plan-1', piece: 'item-1' } })).toBe(0)
    await expect(name).toHaveValue('등불')
    await expect(kind('아이템')).toHaveAttribute('aria-pressed', 'true')
    await kind('소품').click()
    await expect(name).toHaveValue('')
    await expect(mark).toHaveCount(0)

    // 사람이 적던 글이 있으면 먼저 묻습니다.
    await name.fill('내 상자')
    const crate = { ...lantern, kind: 'prop', name: '나무 상자', request: '모서리가 닳은 상자', plan: { id: 'plan-1', piece: 'prop-1' } }
    const ask = page.getByRole('alertdialog', { name: '적던 새 에셋' })
    expect(await handOff(userData, crate)).toBe(0)
    await ask.getByRole('button', { name: '계속 적기' }).click()
    await expect(name).toHaveValue('내 상자')
    expect(await handOff(userData, crate)).toBe(0)
    await ask.getByRole('button', { name: '버리고 열기' }).click()
    await expect(name).toHaveValue('나무 상자')

    // 시작할 그림으로 만듭니다(AI 없음). 표시는 meta.json에 남고, 다음 새 에셋에는 남지 않습니다.
    await kind('캐릭터').click()
    await expect(name).toHaveValue('등불지기')
    await expect(mark).toBeVisible()
    const image = blankImage(16, 16)
    for (let y = 4; y < 14; y++) for (let x = 5; x < 11; x++) setPixel(image, x, y, '#c0602e')
    await openStart(page)
    await page.locator('#new-start-menu input[type=file]').setInputFiles({ name: 'start.png', mimeType: 'image/png', buffer: Buffer.from(encodePng(image)) })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '에셋 만들기', exact: true }).click()
    await expect.poll(() => assetIds(a)).toHaveLength(1)
    const [assetId] = await assetIds(a)
    const meta = JSON.parse(await readFile(join(libraryPaths.asset(a, assetId), 'meta.json'), 'utf8')) as Record<string, unknown>
    expect(meta).toMatchObject({ name: '등불지기', kind: 'character', plannedAs: lantern.plan, profile: { gameId: 'lantern' } })
    await expect(page.locator('.new-screen')).toHaveCount(0)

    // 다른 라이브러리의 요청은 그 라이브러리에서 채워집니다.
    expect(await handOff(userData, { ...lantern, library: b, name: '그림자', plan: { id: 'plan-1', piece: 'person-2' } })).toBe(0)
    await expect(name).toHaveValue('그림자')
    await expect(page.locator('.new-head')).toContainText('라이브러리 · B')
    await mark.getByRole('button', { name: '잇지 않기' }).click()
    await expect(mark).toHaveCount(0)
    await expect(name).toHaveValue('그림자')
    expect(await assetIds(b)).toEqual([])

    // 만든 뒤 사람이 여는 새 에셋은 비어 있습니다.
    expect(await handOff(userData, { library: a, screen: 'asset', assetId })).toBe(0)
    await expect(page.locator('.new-screen')).toHaveCount(0)
    expect(await handOff(userData, { library: a, screen: 'path' })).toBe(0)
    await page.getByRole('button', { name: '돌아가기', exact: true }).click()
    await openNewAsset(page)
    await expect(name).toHaveValue('')
    await expect(mark).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
