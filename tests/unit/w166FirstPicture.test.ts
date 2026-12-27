import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { firstArea, prepareStills, readStills, type StillJob } from '../../src/core/stages/stillDraw'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const tools = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3' }
const worker = { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: null } }
let folder: string
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'aixel-first-')) })
afterEach(() => rm(folder, { recursive: true, force: true }))

function block(width: number, height: number, [left, top, right, bottom]: number[], color = '#c0602e'): Rgba {
  const image = blankImage(width, height)
  for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) setPixel(image, x, y, color)
  return image
}

it('시안에 떨어진 희미한 먼지가 모서리나 바닥에 있어도 붙어 있는 부드러운 가장자리까지 잰다', () => {
  const design = block(80, 80, [24, 20, 55, 51])
  for (const x of [23, 56]) design.data[(32 * 80 + x) * 4 + 3] = 1
  design.data[3] = 1
  for (let x = 0; x < 5; x++) design.data[(79 * 80 + x) * 4 + 3] = 1
  expect(firstArea(design, { width: 64, height: 64 }, 32, 62).wide).toBe(34)
})

it('아주 옅은 연기와 떨어진 빛 한 점도 남긴다', () => {
  const design = block(80, 80, [20, 20, 51, 51])
  for (let i = 3; i < design.data.length; i += 4) if (design.data[i]) design.data[i] = 2
  design.data[(32 * 80 + 58) * 4 + 3] = 64
  design.data[(79 * 80 + 4) * 4 + 3] = 1
  expect(firstArea(design, { width: 64, height: 64 }, 32, 62).wide).toBe(39)
})

it('첫 그림은 시안만 주고, 정한 키와 바닥 줄과 색 수에서 어긋난 것을 한 번 고치게 한다', async () => {
  const design = block(200, 200, [50, 0, 149, 199])
  const canvas = { width: 40, height: 40 }
  design.data[3] = 1
  const area = firstArea(design, canvas, 28, 38)
  // Half as wide as tall: 14 cells, and 15% of the height's share to spare on each side.
  expect(area).toEqual({ top: 11, wide: 14, limit: { left: 10, right: 30, top: 6, bottom: 38 } })
  const job: StillJob = { base: blankImage(40, 40), design: encodePng(design), palette: null, maxColors: 2, zoom: 8, stills: [{ id: 'base', name: '사냥꾼', ...area }] }
  const run = await prepareStills(folder, job, { ...tools, worker }, { rules: ['캐릭터', '작은 캐릭터'], compare: '얼굴, 비율', request: '요청', given: [] })
  expect(JSON.parse(await readFile(join(folder, 'job.json'), 'utf8')).designBox).toEqual([50, 0, 150, 200])
  expect(run).toMatchObject({ direct: true, images: [join(folder, 'design.png')] })
  expect(run.prompt).toContain('맨 위 11줄, 바닥 줄 38, 가장 넓은 곳이 약 14칸 · 한계 x 10~30, y 6~38')
  expect(run.prompt).toContain('재질마다 대표색을 골라 2색까지만')
  expect(run.prompt).toContain('키가 40칸 이상이면 최종 격자에서 폭이 3칸 이하인 부위만 1칸 굵게 그립니다.')
  expect(run.prompt).toContain('키가 40칸 미만이면 줄인 폭을 가장 가까운 정수 칸으로 반올림합니다.')
  expect(run.prompt).toContain('팔은 다리보다 굵지 않게 그립니다.')
  expect(run.prompt).toContain('허벅지를 4칸, 무릎 아래를 3~4칸')
  expect(run.prompt).not.toMatch(/undefined|\{\{/)
  expect((await readdir(folder)).sort()).toEqual(['design.png', 'job.json', 'prompt.txt'])

  await mkdir(join(folder, 'out'))
  const answer = (image: Rgba) => writeFile(join(folder, 'out/cut-1.png'), encodePng(image))
  const small = block(40, 40, [14, 14, 26, 36])
  setPixel(small, 14, 14, '#101010')
  setPixel(small, 15, 14, '#202020')
  await answer(small)
  expect(await run.followUp()).toContain('1컷: 바닥 줄(38)보다 2줄 떠 있음 / 맨 위가 정한 줄(11)보다 3줄 낮음 / 쓴 색 3개(2개까지)')
  const right = block(40, 40, [14, 11, 26, 38])
  await answer(right)
  expect(await run.followUp()).toBeNull()
  const notes: string[] = []
  expect(await readStills(folder, job, tools, (note) => notes.push(note))).toEqual([encodePng(right)])
  expect(notes).toEqual([])
  expect(await readFile(join(folder, 'design.png'))).toEqual(encodePng(design))
})

it('떠 있는 그림은 바닥 줄 대신 긴 변을 잰다', async () => {
  const job: StillJob = { base: blankImage(16, 16), design: encodePng(block(20, 20, [0, 0, 19, 19])), palette: ['#c0602e'], zoom: 8, stills: [{ id: 'base', name: '물약', limit: { left: 1, right: 14, top: 1, bottom: 14 }, floats: true, least: 12 }] }
  const run = await prepareStills(folder, job, { ...tools, worker }, { rules: [], compare: '윤곽', request: '요청', given: [] })
  expect(run.prompt).toContain('물약: 긴 변 12칸 이상 · 한계')
  await mkdir(join(folder, 'out'))
  await writeFile(join(folder, 'out/cut-1.png'), encodePng(block(16, 16, [5, 4, 9, 11])))
  expect(await run.followUp()).toContain('1컷: 긴 변 8칸(12칸 이상이어야 함)')
  await writeFile(join(folder, 'out/cut-1.png'), encodePng(block(16, 16, [5, 2, 9, 13])))
  expect(await run.followUp()).toBeNull()
})
