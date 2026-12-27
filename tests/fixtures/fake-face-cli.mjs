#!/usr/bin/env node
// W245: a stand-in for Codex on the face runs. Reads the job the app left in the run folder, answers with the lines or the
// starting pictures, and prints Codex's own stream lines. FAKE_FACE is a folder with rest.json, peak.json and concept.png.
import { appendFile, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2), given = process.env.FAKE_FACE
if (args[0] === 'mcp') { process.stdout.write('[]'); process.exit(0) }
const out = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)
const prompt = args.at(-1) === '-' ? '' : args.at(-1)
out({ type: 'thread.started', thread_id: '11111111-2222-3333-4444-555555555555' })
await mkdir('out', { recursive: true })
const job = existsSync('job.json') ? JSON.parse(await readFile('job.json', 'utf8')) : null
await appendFile(join(given, 'calls.txt'), `${job?.mode ?? 'concept'} ${job?.cuts?.join(',') ?? ''}\n`)
if (existsSync(join(given, 'wait'))) await new Promise((done) => setTimeout(done, 1500))
if (!job) await copyFile(join(given, 'concept.png'), join('out', 'candidate-1.png'))
else if (job.mode === 'read') await writeFile('values.json', await readFile(join(given, existsSync('rest.json') ? 'peak.json' : 'rest.json')))
else for (const id of job.cuts) await copyFile(`start-${id}.png`, join('out', `${id}.png`))
out({ type: 'item.completed', item: { type: 'agent_message', text: prompt ? '마쳤습니다' : '읽지 못함' } })
out({ type: 'turn.completed' })
