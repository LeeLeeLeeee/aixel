#!/usr/bin/env node
// W99 k4: a stand-in for the AI drawing a planned motion's sheet. It reads the request's 「N열 × M행 시트, 칸 K개.」 and
// tiles the 기준 그림 (reference-01.png, drawn at 4× the original size) into the first K cells of out/candidate-1.png.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

const dir = process.argv[2]
const prompt = readFileSync(join(dir, 'prompt.txt'), 'utf8')
const [, columns, rows, count] = prompt.match(/(\d+)열 × (\d+)행 시트, 칸 (\d+)개/).map(Number)
const base = PNG.sync.read(readFileSync(join(dir, 'reference-01.png')))
const [, scale] = prompt.match(/첨부 (\d+)배 확대/).map(Number)
const cellW = base.width / scale * 4
const cellH = base.height / scale * 4
const sheet = new PNG({ width: cellW * columns, height: cellH * rows })
for (let n = 0; n < count; n++) {
  const x0 = (n % columns) * cellW
  const y0 = Math.floor(n / columns) * cellH
  for (let y = 0; y < cellH; y++) {
    for (let x = 0; x < cellW; x++) {
      const from = (Math.floor(y * scale / 4) * base.width + Math.floor(x * scale / 4)) * 4
      const to = ((y0 + y) * sheet.width + x0 + x) * 4
      base.data.copy(sheet.data, to, from, from + 4)
    }
  }
}
mkdirSync(join(dir, 'out'), { recursive: true })
writeFileSync(join(dir, 'out', 'candidate-1.png'), PNG.sync.write(sheet))
