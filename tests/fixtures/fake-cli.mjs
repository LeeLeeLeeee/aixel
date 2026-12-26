#!/usr/bin/env node
// A stand-in for Claude, Codex and agy in the runner tests. It finds the aixel MCP server the way
// each CLI is told (Claude: --mcp-config JSON with the Authorization header; Codex: -c mcp_servers.aixel.url and
// the key in AIXEL_RUN_KEY), reads, makes the edits in FAKE_PLAN, and prints the CLI's own stream lines.
// FAKE_PLAN: { edits: [[{x,y,before,after}], ...], frame?, waitAfterFirstMs?, message?, exitCode?, noEnd?, skipRead?, readError?, readRegion?, body?, sketch? }
// rejectedEdits?: [{frame, layer, cells, error}] checks the scope errors before the valid edits.
import { deepStrictEqual, match, strictEqual } from 'node:assert'
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { appendFile, copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const args = process.argv.slice(2)
const codex = args[0] === 'exec'
const agySettings = args.includes('--settings') ? args[args.indexOf('--settings') + 1] : null
const agy = agySettings?.endsWith('/pixelization-settings.json')
const prompt = codex ? args.at(-1) : args[1]
const model = args[args.indexOf(codex ? '-m' : '--model') + 1]
const effort = codex
  ? args.find((arg, i) => args[i - 1] === '-c' && arg.startsWith('model_reasoning_effort='))?.split('"')[1]
  : args.includes('--effort') ? args[args.indexOf('--effort') + 1] : undefined
const plan = JSON.parse(process.env.FAKE_PLAN ?? '{"edits":[]}')
const reviewServers = plan.cleanup ? ['local_tools', 'remote-tools'] : plan.style?.pixelize ? ['aixel', 'other-server'] : []
if (args[0] === 'mcp' && args[1] === 'list') {
  strictEqual(args.includes('--json'), true)
  strictEqual(args.includes('--ignore-user-config'), false)
  strictEqual(process.env.AIXEL_RUN_KEY, undefined)
  process.stdout.write(JSON.stringify(reviewServers.map((name) => ({ name, enabled: true }))))
  process.exit(0)
}
if (prompt?.includes('픽셀화용 영역을 찾습니다') || (codex && prompt?.includes('큰 픽셀 그림'))) {
  if (prompt.includes('큰 픽셀 그림')) {
    await mkdir('out', { recursive: true })
    await copyFile(args[args.indexOf('-i') + 1], join('out', 'candidate-1.png'))
    if (process.env.AIXEL_FAKE_STYLE_CALLS) await appendFile(process.env.AIXEL_FAKE_STYLE_CALLS, '{"kind":"picture"}\n')
    if (plan.pictureEvents) {
      match(prompt, /총 1장까지만/)
      for (const event of plan.pictureEvents) process.stdout.write(JSON.stringify(event) + '\n')
      await new Promise(resolve => setTimeout(resolve, 30000))
    }
  } else {
    const regions = [{ id: 'face', part: 'face', box: { x: .35, y: .25, width: .3, height: .35 }, outline: [[.36,.26],[.63,.26],[.63,.57],[.38,.57]] }]
    const { cuts } = JSON.parse(prompt.split('\n').find((line) => line.startsWith('{"rows":')))
    const mock = JSON.parse(process.env.AIXEL_FAKE_CUTS ?? '{}')
    const text = JSON.stringify(cuts.map(({ cutId, cell }) => ({ cutId, regions: mock[cell]?.regions ?? regions })))
    if (!codex) {
      if (agy) {
        deepStrictEqual(JSON.parse(await readFile(join('.agents', 'mcp_config.json'), 'utf8')).mcpServers, {})
        strictEqual(prompt.includes('image-generator'), false)
        for (const file of ['reference-1.png', 'reference-2.png']) strictEqual(existsSync(file) && prompt.includes(file), true)
      }
      const call = { kind: 'locate', tool: agy ? 'agy' : 'claude' }
      if (process.env.AIXEL_FAKE_STYLE_CALLS) await appendFile(process.env.AIXEL_FAKE_STYLE_CALLS, JSON.stringify(call) + '\n')
      process.stdout.write(JSON.stringify(agy ? { event: 'result', result: { status: 'SUCCESS', response: text } }
        : { type: 'result', subtype: 'success', result: text }) + '\n')
      process.exit(0)
    }
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }) + '\n')
  }
  process.stdout.write(JSON.stringify({ type: 'turn.completed' }) + '\n')
  process.exit(0)
}
if (plan.expectedEffort) strictEqual(effort, plan.expectedEffort)
if (plan.expectedModel) strictEqual(model, plan.expectedModel)
if (plan.expectedAccount) strictEqual(process.env[codex ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'], plan.expectedAccount)
const out = (event) => process.stdout.write(`${JSON.stringify(event)}\n`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
if (plan.loginRequired) {
  process.stderr.write('Not logged in · Please run /login\n')
  process.exit(1)
}

const codexEvents = args.some((arg, i) => arg === '--enable' && args[i + 1] === 'image_generation')
  ? plan.codexDrawEvents ?? plan.codexEvents
  : plan.codexEvents
if (codex && codexEvents) {
  const generated = plan.generatedOriginals ?? [plan.generatedOriginal, plan.generatedSecond].filter(Boolean)
  if (generated.length) {
    const thread_id = randomUUID()
    out({ type: 'thread.started', thread_id })
    const folder = join(process.env.CODEX_HOME, 'generated_images', thread_id)
    await mkdir(folder, { recursive: true })
    for (const [i, path] of generated.entries()) await writeFile(join(folder, `ig_${i}.png`), await readFile(path))
  }
  const saved = plan.savedOriginals ?? [plan.savedOriginal, plan.savedSecond].filter(Boolean)
  if (saved.length) {
    await mkdir('out', { recursive: true })
    for (const [i, path] of saved.entries()) await copyFile(path, join('out', `candidate-${i + 1}.png`))
  }
  if (plan.ignoreTerm) process.on('SIGTERM', () => { if (plan.termFile) writeFileSync(plan.termFile, '') })
  if (plan.pidFile) await writeFile(plan.pidFile, String(process.pid))
  for (const { delayMs, waitForFile, event, stderr } of codexEvents) {
    while (waitForFile && !existsSync(waitForFile)) await sleep(30)
    if (delayMs) await sleep(delayMs)
    if (stderr) process.stderr.write(`${stderr}\n`)
    else out(event)
  }
  if (!plan.continueCodexRun) {
    await sleep(plan.holdMs ?? 0)
    // A helper left in the process group that ignores SIGTERM keeps the output pipes open after the CLI exits.
    if (plan.pipeHolderMs) spawn(process.execPath, ['-e', `process.on('SIGTERM', () => {}); setTimeout(() => {}, ${plan.pipeHolderMs})`], { stdio: ['ignore', 'inherit', 'inherit'] })
    if (plan.pipeHolderMs) await sleep(100)
    process.exit(plan.codexExitCode ?? 0)
  }
}

if (!codex && !agy && plan.claudeEvents) {
  for (const event of plan.claudeEvents) out(event)
  out({ type: 'result', subtype: 'success', result: plan.message })
  process.exit(0)
}

while (plan.waitBeforeOutputFile && !existsSync(plan.waitBeforeOutputFile)) await sleep(30)
if (plan.waitBeforeOutputMs) await sleep(plan.waitBeforeOutputMs)

// codex-cli 0.174.0: `-i` takes every following word up to the next flag, so a prompt right after the pictures
// is read as one more picture unless `--` comes first.
if (codex && args.includes('-i') && !args.slice(args.indexOf('-i')).includes('--')) {
  process.stderr.write('No prompt provided via stdin.\n')
  process.exit(1)
}

// FAKE_PLAN.sketch (M28 몸 그림): [{ png, json?, volume? }] files copied to out/candidate-N.png, .json and
// candidate-N-volume.png (M31 등고선 그림; json left out: no structure). Only a standalone Codex run with image
// generation on draws them.
if (codex && plan.sketch) {
  strictEqual(args.includes('--ignore-user-config') && args.includes('image_generation'), true)
  for (const [i, { png, json, volume }] of plan.sketch.entries()) {
    await copyFile(png, join(process.cwd(), 'out', `candidate-${i + 1}.png`))
    if (json) await copyFile(json, join(process.cwd(), 'out', `candidate-${i + 1}.json`))
    if (volume) await copyFile(volume, join(process.cwd(), 'out', `candidate-${i + 1}-volume.png`))
  }
  // W228: an 8-cut motion sketch also leaves the words and times of its cuts.
  if (plan.moments) await writeFile(join(process.cwd(), 'out', 'moments.json'), JSON.stringify(plan.moments))
  out({ type: 'item.completed', item: { type: 'agent_message', text: plan.message ?? `몸 그림 ${plan.sketch.length}장을 남겼습니다.` } })
  out({ type: 'turn.completed' })
  process.exit(0)
}

// FAKE_PLAN.values (M33c 값 후보): [object | string] written to out/candidate-N.json (a string as it is, so a broken file
// can be tested). Only a standalone Codex run without image generation writes them.
if (codex && plan.values) {
  strictEqual(args.includes('--ignore-user-config') && !args.includes('image_generation'), true)
  for (const [i, value] of plan.values.entries()) {
    await writeFile(join(process.cwd(), 'out', `candidate-${i + 1}.json`), typeof value === 'string' ? value : JSON.stringify(value))
  }
  out({ type: 'item.completed', item: { type: 'agent_message', text: plan.message ?? `값 후보 ${plan.values.length}개를 남겼습니다.` } })
  out({ type: 'turn.completed' })
  process.exit(0)
}

// W72: resolve only the choices in the prompt, using the same JSON stream as Codex.
if (codex && plan.cleanup) {
  const { callsFile, mode, reasons } = plan.cleanup
  strictEqual(args.includes('--ignore-user-config'), false)
  strictEqual(args[args.indexOf('-s') + 1], 'read-only')
  strictEqual(args.includes('approval_policy="never"'), true)
  strictEqual(args.includes('web_search="disabled"'), true)
  for (const feature of ['shell_tool', 'unified_exec', 'image_generation', 'plugins', 'apps', 'hooks']) {
    strictEqual(args[args.indexOf(feature) - 1], '--disable')
  }
  strictEqual(args.filter((arg) => arg.startsWith('mcp_servers.')).join(','), reviewServers.map((name) => `mcp_servers.${name}.enabled=false`).join(','))
  strictEqual(process.env.AIXEL_RUN_KEY, undefined)
  const ids = [...args.at(-1).matchAll(/^(c\d+) \|/gm)].map((row) => row[1])
  const images = args.flatMap((arg, i) => arg === '-i' ? [args[i + 1]] : [])
  strictEqual(images.some((image) => image.endsWith('/original.png')), true)
  for (const image of images) await realpath(image)
  await appendFile(callsFile, `${JSON.stringify({ ids, images })}\n`)
  if (ids.length && mode === 'wait') await sleep(30_000)
  if (mode === 'failLater' && ids.some((id) => Number(id.slice(1)) > 12) && ids.length < 12) {
    process.stderr.write('fake Codex exited after the first group\n')
    process.exit(1)
  }
  const decisions = ids.map((id) => ({ id, choice: 'apply', reason: reasons?.[id] ?? '몸에서 떨어진 점입니다.' }))
  if (mode === 'missing') decisions.pop()
  if (mode === 'duplicate' && decisions.length > 1) decisions[1].id = decisions[0].id
  if (mode === 'badOption' && decisions.length) Object.assign(decisions[0], { choice: 'alternative', optionId: 'o999' })
  const answer = ids.length ? { decisions } : { use: true, reason: '같은 색의 외곽선이 이어집니다.' }
  out({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(answer) } })
  out({ type: 'turn.completed' })
  process.exit(0)
}

// W166: a first picture painted on the grid in two colours: a character from its top row to the floor row, an item or a prop over its whole area.
if (prompt?.includes('게임에서 쓸 기준 그림입니다') && plan.style?.pixelize) {
  const { cells = [], waitMs, error } = plan.style.pixelize
  const images = args.flatMap((arg, i) => arg === '-i' ? [args[i + 1]] : [])
  await appendFile(process.env.AIXEL_FAKE_STYLE_CALLS, JSON.stringify({ kind: 'pixelize', tool: codex ? 'codex' : 'claude', model, effort, prompt, images, pid: process.pid, cwd: process.cwd() }) + '\n')
  const [width, height] = /같은 (\d+)×(\d+) 격자에/.exec(prompt).slice(1).map(Number)
  const [left, right, highest, floor] = /· 한계 x (\d+)~(\d+), y (\d+)~(\d+)/.exec(prompt).slice(1).map(Number)
  const head = /맨 위 (\d+)줄/.exec(prompt)
  const top = head ? Number(head[1]) : highest
  const [line, fillColor] = existsSync('palette.json') ? JSON.parse(await readFile('palette.json', 'utf8')) : ['#14121a', '#c0602e']
  const half = Math.min(Math.floor((right - left) / 2), Math.ceil((floor - top) / 4))
  const rows = Array.from({ length: height }, () => Buffer.alloc(1 + width * 4))
  const paint = (x, y, color) => rows[y].set([1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)).concat(255), 1 + x * 4)
  const [from, to] = head ? [Math.floor(width / 2) - half, Math.floor(width / 2) + half - 1] : [left, right]
  for (let y = top; y <= floor; y++) for (let x = from; x <= to; x++) paint(x, y, y === top || y === floor || x === from || x === to ? line : fillColor)
  for (const { x, y, after } of cells) paint(x, y, after)
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6], 8)
  if (waitMs) await sleep(waitMs)
  if (error) {
    if (codex) out({ type: 'turn.failed', error: { message: error } })
    else process.stderr.write(error + '\n')
    process.exit(1)
  }
  await mkdir('out', { recursive: true })
  await writeFile(join('out', 'cut-1.png'), Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))
  ]))
  if (codex) {
    out({ type: 'item.completed', item: { type: 'agent_message', text: '기준 그림을 그렸습니다.' } })
    out({ type: 'turn.completed' })
  } else out({ type: 'result', subtype: 'success', result: '기준 그림을 그렸습니다.' })
  process.exit(0)
}

// W174: the four weapon poses, painted from the pictures the test gives (base64 PNGs, in the poses' order).
if (codex && plan.poses && prompt?.includes('네 자세에서 똑같이')) {
  const { waitMs, pictures } = plan.poses
  if (waitMs) await sleep(waitMs)
  await mkdir('out', { recursive: true })
  await Promise.all(pictures.map((png, i) => writeFile(join('out', `cut-${i + 1}.png`), Buffer.from(png, 'base64'))))
  out({ type: 'item.completed', item: { type: 'agent_message', text: '네 자세를 그렸습니다.' } })
  out({ type: 'turn.completed' })
  process.exit(0)
}

const stylePixelization = prompt?.includes('픽셀화 초안을 손질합니다') ? plan.style?.pixelize : null

// W79 picture requests. Each mode can return JSON, a PNG, a successful turn without output, or a CLI failure.
if (!stylePixelization && codex && plan.style) {
  let kind = 'design'
  if (prompt.includes('장 전체에서 반복되는 화풍')) kind = 'infer'
  else if (prompt.includes('남길 특징을 최대 5개')) kind = 'features'
  else if (prompt.includes('읽기 전용 검사')) kind = 'check'
  else if (prompt.includes('첫 첨부는 생김새 참고 시안')) kind = 'redraw'
  else if (prompt.includes('시험 그림\n그릴 대상')) kind = 'test'
  else if (prompt.includes('Start with source-candidate.png. Edit only pixels whose mask')) kind = 'boundary'
  const reply = plan.style[kind]
  if (reply) {
    const images = args.flatMap((arg, i) => arg === '-i' ? [args[i + 1]] : [])
    for (const image of images) await realpath(image)
    const call = { kind, prompt, images, effort, pid: process.pid, cwd: process.cwd() }
    await appendFile(process.env.AIXEL_FAKE_STYLE_CALLS, `${JSON.stringify(call)}\n`)
    strictEqual(args.includes('image_generation') && args[args.indexOf('image_generation') - 1] === '--enable', ['test', 'redraw', 'design'].includes(kind))
    if (reply.waitMs) await sleep(reply.waitMs)
    if (reply.error) {
      out({ type: 'turn.failed', error: { message: reply.error } })
      process.exit(1)
    }
    if (reply.png) await copyFile(reply.png, join(process.cwd(), 'out', 'candidate-1.png'))
    const answer = reply.json === undefined ? reply.message : JSON.stringify(reply.json)
    if (answer) out({ type: 'item.completed', item: { type: 'agent_message', text: answer } })
    out({ type: 'turn.completed' })
    process.exit(0)
  }
}

// FAKE_PLAN.directCuts: the picture left for each one asked for on the grid, in order; null: the AI leaves it out.
if (codex && plan.directCuts && existsSync('job.json')) {
  strictEqual(args[args.indexOf('image_generation') - 1], '--disable')
  const { cuts } = JSON.parse(await readFile('job.json', 'utf8'))
  strictEqual(cuts.length, plan.directCuts.length)
  await mkdir('out', { recursive: true })
  for (const [i, file] of plan.directCuts.entries()) if (file) await copyFile(file, join('out', `cut-${cuts[i].number}.png`))
  await appendFile(process.env.AIXEL_FAKE_STYLE_CALLS, JSON.stringify({ kind: 'direct', prompt }) + '\n')
  out({ type: 'turn.completed' })
  process.exit(0)
}

if (codex && plan.directCutFile) {
  const { cuts } = JSON.parse(await readFile('job.json', 'utf8'))
  strictEqual(cuts.length, 1)
  await mkdir('out', { recursive: true })
  await copyFile(plan.directCutFile, join('out', `cut-${cuts[0].number}.png`))
  out({ type: 'turn.completed' })
  process.exit(0)
}

if (codex && plan.tilePackFiles) {
  await mkdir("out", { recursive: true })
  for (const [name, file] of Object.entries(plan.tilePackFiles)) await copyFile(file, join('out', name))
  out({ type: 'turn.completed' })
  process.exit(0)
}

if (codex && plan.nativeBoundary) {
  const { width, height } = JSON.parse(await readFile('tile-band.json', 'utf8'))
  const source = await readFile('source-candidate.png')
  deepStrictEqual([source.readUInt32BE(16), source.readUInt32BE(20)], [width, height])
  await mkdir('out', { recursive: true })
  await copyFile('source-candidate.png', join('out', 'candidate-1.png'))
  out({ type: 'turn.completed' })
  process.exit(0)
}

if (codex && (plan.designFile || plan.designFiles)) {
  for (const [i, file] of (plan.designFiles ?? [plan.designFile]).entries()) await copyFile(file, join(process.cwd(), 'out', `candidate-${i + 1}.png`))
  out({ type: 'turn.completed' })
  process.exit(0)
}

// A stage run without the aixel server (motion drawing and review): the stage reads the run folder afterwards.
const standalone = agy ? false : codex ? !args.some((arg) => arg.startsWith('mcp_servers.aixel.url=')) : !JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.aixel
if (standalone) {
  // A Claude picture-only review opens each picture it may read (Read(/<path>) rules), unless FAKE_PLAN.skipRead.
  const reads = codex || plan.skipRead ? [] : args.filter((a) => /^Read\(\/\/.+\)$/.test(a)).map((a) => a.slice('Read(/'.length, -1))
  if (plan.expectedImage) {
    const file = codex ? args[args.indexOf('-i') + 1] : reads[0]
    strictEqual(await realpath(file), await realpath(join(process.cwd(), plan.expectedImage)))
  }
  for (const [i, file] of reads.entries()) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `read-${i}`, name: 'Read', input: { file_path: file } }] } })
    // FAKE_PLAN.readError: every Read fails with this text, then Claude runs out of turns.
    out({ type: 'user', message: { content: [plan.readError
      ? { type: 'tool_result', tool_use_id: `read-${i}`, is_error: true, content: plan.readError }
      : { type: 'tool_result', tool_use_id: `read-${i}`, content: [{ type: 'image' }] }] } })
  }
  if (codex && plan.message) out({ type: 'item.completed', item: { type: 'agent_message', text: plan.message } })
  // FAKE_PLAN.noEnd with readError: Claude exits 0 without its end report.
  if (!codex && plan.readError) { if (!plan.noEnd) out({ type: 'result', subtype: 'error_max_turns', is_error: true }) }
  else out(codex ? { type: 'turn.completed' } : { type: 'result', subtype: 'success', result: plan.message ?? '가짜 실행을 끝냈습니다' })
  process.exit(0)
}

let url
let token
let agyMcp
if (agy) {
  const config = JSON.parse(await readFile(join(process.cwd(), '.agents', 'mcp_config.json'), 'utf8'))
  agyMcp = config.mcpServers.aixel
  url = agyMcp.serverUrl
  token = agyMcp.headers.Authorization.replace('Bearer ', '')
} else if (codex) {
  const urlArg = args.find((a) => a.startsWith('mcp_servers.aixel.url='))
  url = JSON.parse(urlArg.slice('mcp_servers.aixel.url='.length))
  token = process.env.AIXEL_RUN_KEY
  out({ type: 'thread.started' })
} else {
  const config = JSON.parse(args[args.indexOf('--mcp-config') + 1])
  url = config.mcpServers.aixel.url
  token = config.mcpServers.aixel.headers.Authorization.replace('Bearer ', '')
  out({ type: 'system', subtype: 'init', model: 'fake' })
  // Like the real CLI, an edit run opens the pictures it was given; the app refuses a touch-up that did not.
  for (const file_path of plan.skipRead ? [] : args.filter((a) => /^Read\(\/\/.+\)$/.test(a)).map((a) => a.slice('Read(/'.length, -1))) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `open-${file_path}`, name: 'Read', input: { file_path } }] } })
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `open-${file_path}`, content: [{ type: 'image' }] }] } })
  }
}

async function withMcp(work) {
  const client = new Client({ name: 'fake', version: '0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  try {
    return await work(client)
  } finally {
    await client.close()
  }
}

async function call(name, input) {
  const result = await withMcp((client) => client.callTool({ name, arguments: input }))
  return result.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')
}

if (prompt?.includes('번 컷을 부위 층별로 다듬으세요.')) {
  const frame = / frame=(\S+)의 합성/.exec(prompt)[1]
  const layer = /뒤부터 층 순서는 (.+?)입니다\./.exec(prompt)[1].split(', ')[0]
  const images = codex ? args.filter((_, i) => args[i - 1] === '-i') : args.filter(a => /^Read\(\/\//.test(a)).map(a => a.slice(6, -1))
  if (!agy) strictEqual(images.length, prompt.includes('양옆 주요 컷') ? 6 : 4)
  if (!codex) for (const file_path of images) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: file_path, name: 'Read', input: { file_path } }] } })
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: file_path, content: [{ type: 'image' }] }] } })
  }
  const exposed = await withMcp(client => client.listTools())
  deepStrictEqual(exposed.tools.map(t => t.name).sort(), ['pixel_checks', 'pixel_preview', 'pixel_read', 'pixel_set_cells'])
  const text = await call('pixel_read', { frame, layer, scale: 1 })
  const baseHash = /baseHash\): (\w+)/.exec(text)[1]
  if (plan.polish?.mark) {
    const allowed = JSON.parse(/층별 허용색은 (.+)입니다\./.exec(prompt)[1])
    plan.polish.cells = [{ x: 0, y: 0, before: null, after: allowed[layer][0] }]
  }
  if (plan.polish?.cells) {
    const applied = await call('pixel_set_cells', { frame, layer, baseHash, cells: plan.polish.cells, reason: '부위 손질' })
    match(applied, /고쳤습니다/)
  }
  if (plan.polish?.waitMs) await sleep(plan.polish.waitMs)
  out(codex ? { type: 'turn.completed' } : agy ? { event: 'result', result: { status: 'SUCCESS', response: layer } } : { type: 'result', subtype: 'success', result: layer })
  process.exit(0)
}

// W79 pixelization checks each CLI's launch and edits only the temporary draft over MCP.
if (stylePixelization) {
  const design = join(process.cwd(), 'design.png')
  const tools = ['pixel_read', 'pixel_set_cells', 'pixel_replace_color', 'pixel_fill', 'pixel_copy_region', 'pixel_undo', 'pixel_checks', 'pixel_preview']
  const option = (name) => args[args.indexOf(name) + 1]
  let tool
  if (codex) {
    tool = 'codex'
    strictEqual(option('-i'), design)
    strictEqual(option('-s'), 'read-only')
    for (const feature of ['shell_tool', 'unified_exec', 'image_generation', 'plugins', 'apps', 'hooks']) {
      strictEqual(args[args.indexOf(feature) - 1], '--disable')
    }
    strictEqual(args.includes('mcp_servers.other-server.enabled=false'), true)
    strictEqual(args.includes('mcp_servers.aixel.enabled=false'), false)
    strictEqual(args.includes('mcp_servers.aixel.enabled_tools=' + JSON.stringify(tools)), true)
  } else if (agy) {
    tool = 'agy'
    match(prompt, /view_file.*design\.png/)
    strictEqual(option('--mode'), 'accept-edits')
    strictEqual(args.includes('--dangerously-skip-permissions'), false)
    const settings = JSON.parse(await readFile(agySettings, 'utf8'))
    strictEqual(settings.toolPermission, 'request-review')
    strictEqual(settings.allowNonWorkspaceAccess, false)
    strictEqual(settings.permissions.deny.includes('command(*)'), true)
    strictEqual(settings.permissions.deny.includes('write_file(*)'), true)
    deepStrictEqual(settings.permissions.allow, tools.map((name) => `mcp(aixel/${name})`))
    deepStrictEqual(agyMcp.enabledTools, tools)
    deepStrictEqual(agyMcp.tools, Object.fromEntries(tools.map((name) => [name, { eager: true }])))
  } else {
    tool = 'claude'
    strictEqual(prompt.includes(`- ${design}`), true)
    strictEqual(args.includes('--strict-mcp-config'), true)
    strictEqual(option('--permission-mode'), 'dontAsk')
    strictEqual(option('--tools'), 'Read')
    strictEqual(option('--setting-sources'), '')
    const picture = join(process.cwd(), 'picture.png')
    const images = existsSync(picture) ? [design, picture] : [design]
    deepStrictEqual(args.slice(args.indexOf('--allowedTools') + 1), [...images.map((path) => `Read(/${path})`), 'mcp__aixel'])
    for (const file_path of images) {
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: file_path, name: 'Read', input: { file_path } }] } })
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: file_path, content: [{ type: 'image' }] }] } })
    }
  }
  await realpath(design)
  const exposed = await withMcp((client) => client.listTools())
  deepStrictEqual(exposed.tools.map(({ name }) => name).sort(), [...tools].sort())
  const callLog = { kind: 'pixelize', tool, model, effort, prompt, images: [design], pid: process.pid, cwd: process.cwd(),
    ...(agy && { timeout: args[args.indexOf('--print-timeout') + 1] }) }
  await appendFile(process.env.AIXEL_FAKE_STYLE_CALLS, JSON.stringify(callLog) + '\n')

  const { cells = [], waitMs, error } = stylePixelization
  const read = (x, y) => call('pixel_read', { layer: 'body', region: { x, y, width: 1, height: 1 }, scale: 1 })
  const first = await read(0, 0)
  match(first, /baseHash\): (\w+)/)
  const baseHash = /baseHash\): (\w+)/.exec(first)[1]
  if (cells.length) {
    const changes = []
    for (const { x, y, after } of cells) {
      const text = await read(x, y)
      const symbol = text.split('\n').find((line) => line.startsWith(`${y} `))?.split(' ')[1]
      const legend = text.split('\n').find((line) => line.startsWith('색 기호: '))?.split(' ')
      const before = symbol === '.' ? null : legend?.find((entry) => entry.startsWith(`${symbol}=`))?.split('=')[1]
      if (before === undefined) throw new Error('읽은 칸의 색이 없습니다.')
      changes.push({ x, y, before, after })
    }
    const applied = await call('pixel_set_cells', { layer: 'body', baseHash, cells: changes, reason: '픽셀화 손질 시험' })
    match(applied, /고쳤습니다/)
  }
  const preview = await withMcp((client) => client.callTool({ name: 'pixel_preview', arguments: {} }))
  strictEqual(preview.content.some(({ type }) => type === 'image'), true)
  if (waitMs) await sleep(waitMs)
  if (error) {
    if (codex) out({ type: 'turn.failed', error: { message: error } })
    else process.stderr.write(error + '\n')
    process.exit(1)
  }
  if (codex) out({ type: 'turn.completed' })
  else if (agy) out({ event: 'result', result: { status: 'SUCCESS', response: '픽셀화 손질을 마쳤습니다.' } })
  else out({ type: 'result', subtype: 'success', result: '픽셀화 손질을 마쳤습니다.' })
  process.exit(0)
}

// FAKE_PLAN.body (M12d): a 몸 틀 run reads the 06 parts, proposes these choices, waits waitMs and looks at the preview.
if (plan.body) {
  const baseHash = /baseHash\): (\w+)/.exec(await call('body_read_parts', {}))?.[1]
  await call('body_propose', { baseHash, choices: plan.body.choices, reason: plan.body.reason })
  if (plan.body.waitMs) await sleep(plan.body.waitMs)
  await call('body_preview', {})
  out(codex ? { type: 'turn.completed' } : { type: 'result', subtype: 'success', result: '몸 틀 초안을 지었습니다' })
  process.exit(0)
}

if (plan.modelPose) {
  for (const pose of [plan.modelPose].flat()) {
    const baseHash = /baseHash\): (\w+)/.exec(await call('mannequin_read', {}))?.[1]
    match(await call('mannequin_pose', { baseHash, ...pose }), /고쳤습니다/)
  }
  if (plan.movementCheck) {
    const text = await call('mannequin_preview', { check: true })
    match(await call('mannequin_preview', { check: true }), /이미 한 번/)
    out({ type: 'item.completed', item: { type: 'agent_message', text } })
  }
  out(codex ? { type: 'turn.completed' } : { type: 'result', subtype: 'success', result: '모형을 맞췄습니다' })
  process.exit(0)
}

let hash = /baseHash\): (\w+)/.exec(await call('pixel_read', { frame: plan.frame, layer: 'body', region: plan.readRegion }))?.[1]
for (const { error, ...edit } of plan.rejectedEdits ?? []) {
  match(await call('pixel_set_cells', { ...edit, baseHash: hash, reason: '범위 밖 편집 시험' }), new RegExp(error))
}
for (const [i, cells] of plan.edits.entries()) {
  try {
    const text = await call('pixel_set_cells', { frame: plan.frame, layer: 'body', baseHash: hash, reason: `가짜 편집 ${i + 1}`, cells })
    hash = /baseHash\): (\w+)/.exec(text)?.[1] ?? hash
    out(codex ? { type: 'item.completed', item: { type: 'agent_message', text: `편집 ${i + 1}` } } : { type: 'assistant', message: { content: [{ type: 'text', text: `편집 ${i + 1}` }] } })
  } catch (error) {
    process.stderr.write(`call failed: ${error.message}\n`)
  }
  if (i === 0 && plan.waitAfterFirstMs) await sleep(plan.waitAfterFirstMs)
}
if (codex && plan.message) out({ type: 'item.completed', item: { type: 'agent_message', text: plan.message } })
if (!plan.noEnd) {
  out(codex ? { type: 'turn.completed' } : { type: 'result', subtype: 'success', result: '가짜 실행을 끝냈습니다' })
}
process.exit(plan.exitCode ?? 0)
