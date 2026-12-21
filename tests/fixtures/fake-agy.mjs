#!/usr/bin/env node
// A stand-in for `agy -p … --output-format stream-json` (agy 1.5.25) in the M12e tests. Like the real one it leaves
// its pictures in its own conversation folder (AIXEL_AGY_BRAIN/<대화 ID>/, the app's stand-in for
// ~/.gemini/antigravity-cli/brain) and never in the run folder.
// The plan (JSON in AIXEL_FAKE_AGY_PLAN): { pictures?: string[], fail?: string, login?: boolean, waitMs?: number, repeatStart?: boolean, extraStart?: boolean }
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, utimes } from 'node:fs/promises'
import { join } from 'node:path'

const args = process.argv.slice(2)
const plan = JSON.parse(await readFile(process.env.AIXEL_FAKE_AGY_PLAN, 'utf8'))
const out = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const id = randomUUID()

if (!args.includes('-p') || args[args.indexOf('--output-format') + 1] !== 'stream-json' || args[args.indexOf('--mode') + 1] !== 'accept-edits') {
  process.stderr.write(`unexpected arguments: ${args.join(' ')}\n`)
  process.exit(2)
}
if (plan.login) {
  // agy waits up to a minute for a browser login; the app is to stop it.
  process.stderr.write('Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth\n')
  await sleep(60_000)
  process.exit(1)
}
out({ event: 'init', conversation_id: id, init: { model: args[args.indexOf('--model') + 1], cwd: process.cwd() } })
if (plan.fail) {
  out({ event: 'result', result: { conversation_id: id, status: 'ERROR', response: '', error: plan.fail } })
  process.exit(1)
}
const folder = join(process.env.AIXEL_AGY_BRAIN, id)
await mkdir(folder, { recursive: true })
const start = (i) => out({ event: 'step_update', step_update: { conversation_id: id, step_index: i, state: 'ACTIVE', step_type: 'subagent', subagent_info: { subagents: [{ type_name: 'image-generator' }] } } })
for (const [i, picture] of (plan.pictures ?? []).entries()) {
  start(i)
  if (plan.repeatStart) start(i)
  const file = join(folder, `design_${i + 1}_${Date.now()}.png`)
  await copyFile(picture, file)
  // copyFile keeps the source's times on macOS; a picture agy draws is new.
  await utimes(file, new Date(), new Date())
  await sleep(plan.waitMs ?? 30)
}
if (plan.extraStart) {
  start(plan.pictures.length)
  await sleep(30_000)
}
out({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: `가짜 agy가 ${plan.pictures?.length ?? 0}장을 그렸습니다.` } })
