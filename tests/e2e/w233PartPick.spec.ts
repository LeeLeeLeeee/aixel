// W233 부위 화면: 부위는 그림에서 고르고, 그 부위의 일은 옆에 뜨며, 1280×800과 1440×900에서 스크롤이 없다.
import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'

requirePrereqs('python', 'onboarding')

/** Scrolling boxes, cut words and buttons that reach outside the window. */
const tooBig = (page: Page): Promise<string[]> => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('body *')).flatMap((el) => {
  const style = getComputedStyle(el), box = el.getBoundingClientRect()
  if (!el.getClientRects().length || style.visibility === 'hidden') return []
  const x = el.scrollWidth - el.clientWidth, y = el.scrollHeight - el.clientHeight
  const scrolls = /auto|scroll/.test(style.overflowX) && x > 0 || /auto|scroll/.test(style.overflowY) && y > 0
  const cut = style.textOverflow === 'ellipsis' && x > 0
  const outside = el.tagName === 'BUTTON' && (box.right > innerWidth || box.bottom > innerHeight)
  return scrolls || cut || outside ? [`${el.tagName}.${el.className}`] : []
}))

test('W233 · 부위를 그림에서 고르고 옆의 카드에서 고친다', async () => {
  const { fixture, open } = await tallCopy('w233-part-pick', { keepMotions: true })
  const shot = async (page: Page, name: string): Promise<void> => {
    const dir = process.env.AIXEL_E2E_SHOTS
    if (dir) await page.screenshot({ path: join(dir, `parts-${name}.png`), scale: 'css' })
  }
  try {
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).click()
      await page.getByRole('navigation', { name: '단계 지도' }).getByRole('button', { name: /^부위 / }).click()
      const card = page.getByRole('region', { name: '고른 부위' })
      const title = card.locator('header strong')
      for (const [width, height] of [[1440, 900], [1280, 800]]) {
        await page.setViewportSize({ width, height })
        await expect(card).toBeInViewport({ ratio: 1 })
        await expect.poll(() => tooBig(page), { message: `${width}` }).toEqual([])
        await expect(page.locator('.ws-character-tools, .ws-timeline > *')).toHaveCount(0)
        await shot(page, String(width))
      }
      const hit = (await page.locator('.ed-hit').boundingBox())!
      const zoom = hit.width / 64
      expect(zoom).toBeGreaterThanOrEqual(8)
      const at = (x: number, y: number): [number, number] => [hit.x + (x + .5) * zoom, hit.y + (y + .5) * zoom]

      await page.mouse.move(...at(26, 20))
      await expect(page.locator('.pp-name')).toHaveText('머리')
      await shot(page, 'hover')
      await page.mouse.click(...at(26, 20))
      await expect(title).toHaveText('머리')
      await page.mouse.move(...at(2, 2))
      await expect(page.locator('.pp-name')).toHaveCount(0)
      // The card keeps off every drawn cell of the rows it stands beside.
      const box = (await card.boundingBox())!
      const covered = await page.evaluate(({ box, hit }) => {
        const canvas = document.querySelector<HTMLCanvasElement>('canvas.ed-layer')!, ctx = canvas.getContext('2d')!, k = canvas.width / hit.width
        const left = Math.max(0, box.x - hit.x), right = Math.min(hit.width, box.x + box.width - hit.x)
        if (right <= left) return 0
        const { data } = ctx.getImageData(left * k, Math.max(0, box.y - hit.y) * k, (right - left) * k, box.height * k)
        return data.filter((v, i) => i % 4 === 3 && v > 200).length
      }, { box, hit })
      expect(covered).toBe(0)

      // Keys: the next part, and a part the picture cannot show.
      await card.getByRole('button', { name: '다음 부위' }).focus()
      await page.keyboard.press('Enter')
      await expect(title).not.toHaveText('머리')
      await page.locator('.pp-unseen summary').focus()
      await page.keyboard.press('Enter')
      await page.getByRole('group', { name: '가려진 부위' }).getByRole('button', { name: '왼 위팔 · 가려짐' }).focus()
      await shot(page, 'unseen')
      await page.keyboard.press('Enter')
      await expect(title).toHaveText('왼 위팔')
      await card.getByRole('button', { name: '가려진 곳 칠하기' }).click()
      await expect(page.getByRole('button', { name: '연필', exact: true })).toHaveAttribute('aria-pressed', 'true')

      // Only problems are listed, and a pressed one is told beside its part instead of in the list.
      await page.locator('.ws-checks-btn').click()
      const list = page.getByRole('dialog', { name: '검사 목록' })
      await expect(list.getByText('통과')).toHaveCount(0)
      await shot(page, 'problems')
      await list.getByRole('button', { name: '부위 배정' }).click()
      await expect(list).toHaveCount(0)
      // The suspect pixels are marked, each group with the button that gives it to the part it belongs to.
      const moves = card.getByRole('button', { name: /픽셀 → / })
      await expect(moves).toHaveCount(4)
      await card.getByRole('button', { name: '목 1픽셀 → 머리', exact: true }).click()
      await expect(moves).toHaveCount(3)
      await page.getByRole('button', { name: /^되돌리기/ }).click()
      await expect(moves).toHaveCount(4)
      await expect(card).toBeInViewport({ ratio: 1 })
      await shot(page, 'problem')
      await page.locator('.ws-checks-btn').click()
      await list.getByRole('button', { name: '팔다리 굽힘' }).click()
      await card.getByRole('button', { name: '꺾어 보기' }).click()
      await expect(page.locator('aside[aria-label="꺾어 보기"] img')).toBeVisible()
      await expect.poll(() => tooBig(page)).toEqual([])
      await shot(page, 'bend')

      await page.getByRole('button', { name: '더 보기' }).click()
      const more = page.getByRole('group', { name: '더 보기' })
      for (const name of ['검토 표시', '부위 경계', '관절 점', '부위 펼쳐 보기', '부위 범위', '모양', '팔레트', '숨긴 부위 모두 보이기', '기준 그림과 비교'])
        await expect(more.getByRole('button', { name, exact: true })).toBeVisible()
      await expect.poll(() => tooBig(page)).toEqual([])
      await shot(page, 'more')
    })
  } finally {
    await fixture.dispose()
  }
})
