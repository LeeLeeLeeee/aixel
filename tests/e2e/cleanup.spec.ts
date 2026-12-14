import { _electron as electron, expect, test } from '@playwright/test'
import { cp, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { createLibrary } from '../../src/core/library'
import type { CleanupPreview } from '../../src/shared/migration'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'

const shots = process.env.AIXEL_E2E_SHOTS
const DAY = 24 * 60 * 60 * 1000

function picture(color: string): Buffer {
  const image = blankImage(16, 16)
  for (let i = 4; i < 12; i++) setPixel(image, i, i, color)
  return encodePng(image)
}

/** Every regular file under `dir`, relative to it. */
async function files(dir: string, base = dir): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await files(path, base))
    else if (entry.isFile()) out.push(relative(base, path))
  }
  return out
}

/** The newest preview the app saved under `.cleanup/`: the list the person was shown and 「지우기」 removes. */
async function lastPreview(root: string): Promise<CleanupPreview> {
  const dir = join(root, '.cleanup')
  const saved = await Promise.all((await readdir(dir)).filter((name) => name.endsWith('.json'))
    .map(async (name) => JSON.parse(await readFile(join(dir, name), 'utf8')) as CleanupPreview))
  return saved.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

/** Moves every file time and design date of a library copy ten days back, as if it had been left that long. */
async function age(dir: string): Promise<void> {
  const then = new Date(Date.now() - 10 * DAY)
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) await age(path)
    else if (entry.isFile()) {
      if (entry.name === 'candidates.json') {
        const list = JSON.parse(await readFile(path, 'utf8')) as { createdAt: string }[]
        await writeFile(path, JSON.stringify(list.map((c) => ({ ...c, createdAt: new Date(Date.parse(c.createdAt) - 10 * DAY).toISOString() })), null, 2))
      }
      await utimes(path, then, then)
    }
  }
}

// A character with three designs (one chosen) and a loose picture file, ten days old. Set AIXEL_E2E_LIBRARY to clean a
// copy of a real library instead, aged the same ten days (the library itself is never touched), AIXEL_E2E_SHOTS to save
// screenshots.
test('library cleanup: preview, then remove only what the preview showed', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-'))
  try {
    const given = process.env.AIXEL_E2E_LIBRARY
    let root = join(temp, 'lib')
    let chosen: string | null = null
    if (given) {
      await cp(given, root, { recursive: true })
      await age(root)
    } else {
      const lib = await createLibrary(root, '시험')
      const { asset } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
      const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
      const added = await appendDesignCandidates(target, ['#aa3030', '#30aa30', '#3030aa'].map((c) => ({ bytes: picture(c), tool: 'claude' })))
      await pickCandidate(target, added[1].id)
      chosen = join(asset.dir, 'blobs', `${added[1].blob}.png`)
      await asset.blobs.put(picture('#888888'), 'png')
      await age(lib.root)
      root = lib.root
    }
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 1100 })
    await page.getByRole('tab', { name: '정리', exact: true }).click()
    const card = page.locator('section.cleanup-card')
    await expect(card).toContainText('미리보기 전')
    const remove = card.getByRole('button', { name: /지우기/ })
    await expect(remove).toBeDisabled()
    await expect(card.getByRole('button', { name: '미리보기' })).toBeEnabled()
    // Both boxes in one read: two separate reads can straddle a layout change above the card and differ by its shift.
    const buttonTop = (): Promise<number> => card.evaluate((node) => {
      const button = Array.from(node.querySelectorAll('button')).find((b) => /지우기/.test(b.textContent ?? ''))!
      return button.getBoundingClientRect().y - node.getBoundingClientRect().y
    })
    const before = await buttonTop()
    await card.scrollIntoViewIfNeeded()
    if (shots) await card.screenshot({ path: join(shots, '1-cleanup-before.png') })

    await card.getByRole('button', { name: '미리보기' }).click()
    await expect(card).not.toContainText('미리보기 전')
    if (!given) {
      await expect(card).toContainText('고르지 않은 옛 시안2개')
      await expect(card).toContainText('쓰는 곳 없는 그림 파일1개')
    }
    await expect(remove).toBeEnabled()
    expect(await buttonTop()).toBe(before)
    await card.getByText('지울 파일 펼쳐 보기').click()
    if (shots) await card.screenshot({ path: join(shots, '2-cleanup-preview.png') })

    await card.getByRole('button', { name: '7일', exact: true }).click()
    await card.getByRole('button', { name: '30일', exact: true }).click()
    await expect(remove).toBeDisabled()
    await expect(card.getByRole('button', { name: '30일', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await card.getByRole('button', { name: '7일', exact: true }).click()
    // The files the preview listed, and every other library file (except the app's own preview records) before removing.
    const targets = new Set((await lastPreview(root)).targets.map((t) => t.path))
    if (!given) expect(targets.size).toBe(3)
    const present = (await files(root)).filter((path) => !path.startsWith('.cleanup/'))
    await remove.click()
    await expect(card.getByRole('status')).toContainText(`파일 ${targets.size}개`)
    await expect(remove).toBeDisabled()
    await expect(card).toContainText('미리보기 전')
    expect(await buttonTop()).toBe(before)
    if (shots) await card.screenshot({ path: join(shots, '3-cleanup-done.png') })
    if (chosen) expect((await stat(chosen)).isFile()).toBe(true)
    const gone = present.filter((path) => targets.has(path))
    expect(gone.sort()).toEqual([...targets].sort())
    for (const path of present) expect(await exists(join(root, path)), path).toBe(!targets.has(path))
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('switching libraries invalidates the previous cleanup preview', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-'))
  try {
    const a = await createLibrary(join(temp, 'a'), '이전 라이브러리')
    const b = await createLibrary(join(temp, 'b'), '다음')
    await createCharacter(b.root, { name: '병사', request: '병사', gameId: null })
    const { asset } = await createCharacter(a.root, { name: '기사', request: '기사', gameId: null })
    const loose = await asset.blobs.put(picture('#888888'), 'png')
    await age(a.root)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: a.root } })
    try {
      await app.evaluate(({ dialog }, root) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
      }, b.root)
      const page = await app.firstWindow()
      await page.getByRole('tab', { name: '정리', exact: true }).click()
      const card = page.locator('section.cleanup-card')
      const remove = card.getByRole('button', { name: /지우기/ })
      await card.getByRole('button', { name: '미리보기' }).click()
      await expect(remove).toBeEnabled()
      await page.getByRole('button', { name: '다른 라이브러리 열기' }).click()
      await expect(page.getByRole('heading', { name: '다음 라이브러리', exact: true })).toBeVisible()
      await expect(remove).toBeDisabled()
      await expect(card.getByRole('button', { name: '미리보기' })).toBeEnabled()
      expect((await stat(join(asset.dir, 'blobs', `${loose.hash}.png`))).isFile()).toBe(true)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
