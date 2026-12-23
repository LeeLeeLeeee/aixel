#!/usr/bin/env node
// W132: a stand-in for every AI a new character asks on its way to a walk: the design, the other directions and the
// motion sheets. PICTURES holds `design.png` and `<direction>.png`; anything else goes to fake-cli.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const here = import.meta.dirname
const at = args.includes('-C') ? args[args.indexOf('-C') + 1] : process.cwd()
const request = existsSync(join(at, 'prompt.txt')) ? readFileSync(join(at, 'prompt.txt'), 'utf8') : ''
const prompt = `${request}\n${args.at(-1)}`
const pictures = process.env.PICTURES
const pass = (file, extra = []) => {
  const run = spawnSync(process.execPath, [join(here, file), ...args, ...extra], { stdio: 'inherit' })
  if (run.status) process.exit(run.status)
}
const done = () => { console.log(JSON.stringify({ type: 'turn.completed' })); process.exit(0) }

if (existsSync(join(at, 'job.json'))) { pass('fake-pose-cuts.mjs', [at]); done() }
const directions = [...prompt.matchAll(/^out\/(candidate-\d+\.png) · (\w+)/gm)]
if (prompt.includes('확정 그림은') && directions.length) {
  mkdirSync(join(at, 'out'), { recursive: true })
  for (const [, file, dir] of directions) copyFileSync(join(pictures, `${dir}.png`), join(at, 'out', file))
  done()
}
const designs = prompt.match(/서로 다른 시안 (\d+)장을 그립니다/)
if (designs) {
  mkdirSync(join(at, 'out'), { recursive: true })
  for (let n = 1; n <= Number(designs[1]); n++) copyFileSync(join(pictures, 'design.png'), join(at, 'out', `candidate-${n}.png`))
  done()
}
pass('fake-cli.mjs')
