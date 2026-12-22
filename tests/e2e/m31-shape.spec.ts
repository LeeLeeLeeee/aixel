import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary } from '../../src/core/library'
import type { PartBuild } from '../../src/shared/mannequin'
import { exprValue } from '../../src/shared/mannequinModel'
import { registerBuiltinMethods } from '../../src/core/methods'

// M31: 몸통이 캡슐인 고래 몸 틀에서, 사람이 몸 틀 편집기의 「모양」으로 몸통을 상자로 바꾸면 「폭」 조절이 나오고,
// 폭을 넓히면 위에서 본 그림이 넓어진다. 캡슐로 돌리면 폭이 사라지고, 되돌리기는 한 걸음씩 간다. 미리보기 자리는 그대로다.
// 라이브러리는 임시 폴더. AIXEL_E2E_SHOTS: 화면을 남깁니다.

/** The model's extent on the 1× guide, in cells: along the canvas (the whale's length, seen from above) and down it (across the body). */
const extent = (page: Page): Promise<{ wide: number; tall: number }> => page.getByLabel('가이드 1배').evaluate((canvas: HTMLCanvasElement) => {
  const { width, height } = canvas
  const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
  let left = width, right = -1, top = height, bottom = -1
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] === 0) continue
    const x = ((i - 3) / 4) % width
    const y = Math.floor((i - 3) / 4 / width)
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  return { wide: right - left + 1, tall: bottom - top + 1 }
})

test('M31 부위 모양 바꾸기: 캡슐 몸통을 상자로, 폭을 넓히면 위에서 본 그림이 넓어짐', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m31-shape-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  if (shots) await mkdir(shots, { recursive: true })
  try {
    const root = join(temp, 'lib')
    await createLibrary(root, 'M31 시험')
    // A 고래 whose 몸 앞 is a capsule, as a body drafted with round parts would be.
    const lib = await openLibrary(root)
    const planId = await startBodyPlan(lib, { example: 'whale' }, '')
    await actBodyPlan(lib, planId, { type: 'edit', hash: (await openBodyPlan(lib, planId)).hash, edit: { type: 'shape', part: 'body_1', shape: 'capsule' } })
    // Free the capsule's radius from the shared body height so this screen edits only the box's depth.
    const path = join(root, 'mannequin', 'bodies', planId, 'draft.json')
    const file = JSON.parse(await readFile(path, 'utf8')) as { document: { body: { id: string; value: number }[]; parts: (PartBuild & { id: string })[] } }
    const main = file.document.parts.find(({ id }) => id === 'body_1')!.shapes[0]
    if (main.kind !== 'capsule') throw new Error('몸 앞이 캡슐이 아닙니다')
    main.r = exprValue(main.r, Object.fromEntries(file.document.body.map(({ id, value }) => [id, value])))
    await writeFile(path, JSON.stringify(file))
    const planName = (await openBodyPlan(lib, planId)).draft.label
    const userData = join(temp, 'user')
    await mkdir(userData)
    const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[0] !== 'CLAUDE_CONFIG_DIR' && entry[1] !== undefined)
    await writeTestSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...Object.fromEntries(inherited), AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const shot = async (name: string): Promise<void> => {
        if (shots) await page.screenshot({ path: join(shots, `m31-shape-${name}.png`) })
      }
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const status = page.locator('.bp-message')
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      await page.locator('.mannequin-card').getByRole('button', { name: planName, exact: true }).click()
      await expect(page.locator('h1')).toHaveText('몸 틀 · 편집기')
      await page.getByLabel('보는 쪽').selectOption('top')
      await page.getByRole('navigation', { name: '부위 나무' }).getByRole('button', { name: /^몸 앞/ }).click()

      const shape = page.getByLabel('몸 앞 모양', { exact: true })
      const depth = page.getByRole('group', { name: '몸 앞 폭', exact: true })
      await expect(shape).toHaveValue('capsule')
      await expect(depth).toHaveCount(0)
      const preview = await page.locator('.bp-preview').boundingBox()

      // 상자: 폭 appears, starting square across at the 굵기.
      await shape.selectOption({ label: '상자' })
      await expect(status).toHaveText('고침: 모양 바꾸기: 몸 앞 캡슐 → 상자')
      await expect(shape).toHaveValue('box')
      await expect(depth).toBeVisible()
      await expect(button('되돌리기')).toHaveAttribute('title', '되돌리기: 모양 바꾸기: 몸 앞 캡슐 → 상자')
      const square = await extent(page)
      await shot('1-box')

      // 폭 넓게 twice: seen from above the body gets wider across (down the canvas) and no longer.
      const widen = depth.getByRole('button', { name: '넓게 ×1.25' })
      await widen.click()
      await expect.poll(async () => (await extent(page)).tall).toBeGreaterThan(square.tall)
      const once = await extent(page)
      await widen.click()
      await expect.poll(async () => (await extent(page)).tall).toBeGreaterThan(once.tall)
      await expect(status).toHaveText('고침: 부위 놓기: 몸 앞 깊이 ×1.25')
      const wide = await extent(page)
      expect(Math.abs(wide.wide - square.wide)).toBeLessThanOrEqual(1)
      await shot('2-wider')
      // The previews never move while the shape and its controls change.
      expect(await page.locator('.bp-preview').boundingBox()).toEqual(preview)

      // Back to 캡슐: 폭 goes with it (the side fins stay where 폭 moved them: a shape change moves no joint); undo walks
      // back one step at a time to the wide box.
      await shape.selectOption({ label: '캡슐' })
      await expect(status).toHaveText('고침: 모양 바꾸기: 몸 앞 상자 → 캡슐')
      await expect(depth).toHaveCount(0)
      await button('되돌리기').click()
      await expect(status).toHaveText('되돌림: 모양 바꾸기: 몸 앞 상자 → 캡슐')
      await expect(shape).toHaveValue('box')
      await expect(depth).toBeVisible()
      await expect.poll(async () => (await extent(page)).tall).toBe(wide.tall)

      // 900 창: the shape row and 폭 stay reachable, the previews in place.
      await page.setViewportSize({ width: 900, height: 900 })
      await expect(shape).toBeVisible()
      await expect(depth).toBeVisible()
      await shot('3-900')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
