#!/usr/bin/env node
// W166: a stand-in for the AI painting a motion on the game's grid: the poses it was sent, in the character's colour.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'

const dir = process.argv.at(-1)
mkdirSync(join(dir, 'out'), { recursive: true })
for (const { number } of JSON.parse(readFileSync(join(dir, 'job.json'), 'utf8')).cuts) {
  const cut = PNG.sync.read(readFileSync(join(dir, `pose-${number}.png`)))
  for (let i = 0; i < cut.data.length; i += 4) if (cut.data[i + 3]) cut.data.set([224, 164, 88, 255], i)
  writeFileSync(join(dir, 'out', `cut-${number}.png`), PNG.sync.write(cut))
}
