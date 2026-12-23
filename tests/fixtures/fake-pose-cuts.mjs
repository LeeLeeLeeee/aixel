#!/usr/bin/env node
// W166: a stand-in for the AI painting a motion on the game's grid: the poses it was sent, in the character's colour.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

const dir = process.argv.at(-1)
mkdirSync(join(dir, 'out'), { recursive: true })
const { width, height, palette, poseZoom, cuts } = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'))
const orange = [224, 164, 88]
const far = (color) => color.reduce((sum, value, i) => sum + (value - orange[i]) ** 2, 0)
// The palette's own colour nearest to orange.
const paint = palette?.map((color) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16))).sort((a, b) => far(a) - far(b))[0] ?? orange
for (const { number } of cuts) {
  const pose = PNG.sync.read(readFileSync(join(dir, `pose-${number}.png`)))
  const cut = new PNG({ width, height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (pose.data[(y * pose.width + x) * poseZoom * 4 + 3]) cut.data.set([...paint, 255], (y * width + x) * 4)
  }
  writeFileSync(join(dir, 'out', `cut-${number}.png`), PNG.sync.write(cut))
}
