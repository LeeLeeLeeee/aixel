#!/usr/bin/env node
// W99 k4: a stand-in for the AI drawing a planned motion's sheet. It reads the request's 「N열 × M행 시트, 칸 K개.」 and
// tiles a private copy from the plan step. The sheet worker only gets the detail board.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

const [, , source, ...args] = process.argv
const dir = args.at(-1)
const images = args.filter((_, i) => args[i - 1] === '-i')
assert.equal(images[0], join(dir, 'reference-01.png'))
assert.ok(images.slice(1).every(file => /\/(target|neighbor)-\d+\.png$/.test(file)))
assert.ok(!existsSync(join(dir, 'base.png')) && !existsSync(join(dir, 'pixel-reference.png')))
const board = PNG.sync.read(readFileSync(images[0]))
assert.deepEqual([board.width, board.height], [768, 640])
const prompt = readFileSync(join(dir, 'prompt.txt'), 'utf8')
const [, columns, rows, count] = prompt.match(/(\d+)열 × (\d+)행 시트, 칸 (\d+)개/).map(Number)
assert.ok(prompt.includes('부분 그림판') && prompt.includes('요청 하나에 그림 생성 1번'))
const mock = JSON.parse(process.env.AIXEL_FAKE_CUTS ?? '{}')
const original = PNG.sync.read(readFileSync(source))
const cellW = original.width * 4
const cellH = original.height * 4
const sheet = new PNG({ width: cellW * columns, height: cellH * rows })
for (let n = 0; n < count; n++) {
  const base = mock[n + 1] ? PNG.sync.read(readFileSync(mock[n + 1].path)) : original
  const x0 = (n % columns) * cellW
  const y0 = Math.floor(n / columns) * cellH
  for (let y = 0; y < cellH; y++) {
    for (let x = 0; x < cellW; x++) {
      const from = (Math.floor(y / 4) * base.width + Math.floor(x / 4)) * 4
      const to = ((y0 + y) * sheet.width + x0 + x) * 4
      base.data.copy(sheet.data, to, from, from + 4)
    }
  }
}
mkdirSync(join(dir, 'out'), { recursive: true })
writeFileSync(join(dir, 'out', 'candidate-1.png'), PNG.sync.write(sheet))
