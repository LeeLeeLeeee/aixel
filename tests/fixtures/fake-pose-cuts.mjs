#!/usr/bin/env node
// W166: a stand-in for the AI painting a motion on the game's grid: the poses it was sent, in the character's colour.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

const dir = process.argv.at(-1)
mkdirSync(join(dir, 'out'), { recursive: true })
const { width, height, poseZoom, cuts } = JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8'))
for (const { number } of cuts) {
  const pose = PNG.sync.read(readFileSync(join(dir, `pose-${number}.png`)))
  const cut = new PNG({ width, height })
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (pose.data[(y * pose.width + x) * poseZoom * 4 + 3]) cut.data.set([224, 164, 88, 255], (y * width + x) * 4)
  }
  writeFileSync(join(dir, 'out', `cut-${number}.png`), PNG.sync.write(cut))
}
