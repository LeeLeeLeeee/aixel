import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareFirstPicture, readFirstPicture, type FirstPicture } from '../../src/core/kinds/firstDraw'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { inspectPixelization } from '../../src/core/stages/pixelization'
import { DARK, RED, tempDir } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')
const tools = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3' }
const worker = { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: null } }

function block(width: number, height: number, [left, top, right, bottom]: number[], color = RED): Buffer {
  const image = blankImage(width, height)
  for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) setPixel(image, x, y, color)
  return encodePng(image)
}

async function started(picture: FirstPicture) {
  const folder = await tempDir()
  const run = await prepareFirstPicture(folder, picture, { ...tools, worker })
  await mkdir(join(folder, 'out'), { recursive: true })
  return { folder, run, answer: (png: Buffer) => writeFile(join(folder, 'out/cut-1.png'), png) }
}

const design = block(200, 200, [20, 20, 179, 179])

it('물약(16칸)은 시안만 받아 작은 크기의 규칙으로 그리고, 앱은 가운데로 옮기기만 한다', async () => {
  const picture: FirstPicture = { size: { kind: 'item', width: 16, height: 16 }, design, palette: [RED, DARK], maxColors: 32, request: '그릴 것 · 물약' }
  const { folder, run, answer } = await started(picture)
  expect((await readdir(folder)).filter((name) => name.endsWith('.png'))).toEqual(['design.png'])
  expect(run.prompt).toContain('그릴 것 · 물약')
  expect(run.prompt).toContain('윤곽과 알아볼 특징 한두 개')
  expect(run.prompt).toContain('10색까지만')
  expect(run.prompt).toContain('긴 변 11칸 이상 · 한계 x 1~14, y 1~14')
  expect(run.prompt).not.toMatch(/undefined|\{\{|바닥 줄 \d/)

  await answer(block(16, 16, [6, 6, 11, 11]))
  expect(await run.followUp()).toContain('긴 변 6칸(11칸 이상이어야 함)')
  await answer(block(16, 16, [1, 1, 6, 12]))
  expect(await run.followUp()).toBeNull()
  const { png, palette, warnings } = await readFirstPicture(folder, picture, tools)
  expect(inspectPixelization(decodePng(png), palette, 'item')).toMatchObject({ left: 5, right: 10, first: 2, last: 13, outside: 0 })
  expect(warnings).toEqual([])
})

it('상자(32칸)는 맨 아랫줄에 놓고, 팔레트가 없으면 그린 색을 팔레트로 쓴다', async () => {
  const picture: FirstPicture = { size: { kind: 'prop', width: 32, height: 32 }, design, palette: null, maxColors: 32, request: '그릴 것 · 상자' }
  const { folder, run, answer } = await started(picture)
  expect(run.prompt).toContain('바닥 줄 31, 긴 변 25칸 이상 · 한계 x 1~30, y 1~31')
  expect(run.prompt).toContain('시안에서 재질마다 대표색을 골라 16색까지만')
  await answer(block(32, 32, [2, 10, 29, 28]))
  expect(await run.followUp()).toContain('바닥 줄(31)보다 3줄 떠 있음')
  const { png, palette, warnings } = await readFirstPicture(folder, picture, tools)
  expect(palette).toEqual([RED])
  expect(inspectPixelization(decodePng(png), palette, 'prop')).toMatchObject({ left: 2, right: 29, first: 13, last: 31, actual: 19 })
  expect(warnings).toEqual([expect.stringContaining('떠 있음')])
})
