#!/usr/bin/env node
// W126: a stand-in for the AI drawing a whole motion: the model sheet it was sent, in the character's colour.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { PNG } from 'pngjs'

const args = process.argv.slice(2)
const dir = args.at(-1)
const images = args.filter((_, i) => args[i - 1] === '-i')
assert.deepEqual(images.slice(0, 2).map((file) => basename(file)), ['reference-01.png', 'reference-02.png'])
assert.ok(images.slice(2).every((file) => /\/(target|neighbor)-\d+\.png$/.test(file)))
const sheet = PNG.sync.read(readFileSync(images[1]))
for (let i = 0; i < sheet.data.length; i += 4) {
  const empty = sheet.data[i] === 255 && sheet.data[i + 1] === 255 && sheet.data[i + 2] === 255
  sheet.data.set(empty ? [0, 0, 0, 0] : [224, 164, 88, 255], i)
}
mkdirSync(join(dir, 'out'), { recursive: true })
writeFileSync(join(dir, 'out', 'candidate-1.png'), PNG.sync.write(sheet))
