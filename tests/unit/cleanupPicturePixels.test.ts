import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import electron from 'electron'
import { PNG } from 'pngjs'
import { build } from 'vite'
import { beforeAll, expect, it } from 'vitest'

// Capture only the picture component in a hidden Chromium renderer with a temporary profile.
const render = `
const { app, BrowserWindow } = require('electron')
const dir = __dirname
app.setPath('userData', dir)
app.setPath('sessionData', dir)
app.commandLine.appendSwitch('force-device-scale-factor', '1')
if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'headless')
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 448, height: 224, useContentSize: true,
    webPreferences: { offscreen: true, backgroundThrottling: false } })
  const contents = win.webContents
  contents.on('console-message', event => { if (event.level === 'error') console.error(event.message) })
  await win.loadFile(require('node:path').join(dir, 'fixture.html'))
  const frames = await contents.executeJavaScript(\`(async () => {
    const frame = () => new Promise(requestAnimationFrame)
    while (document.querySelectorAll('.pic-cell-marks').length < 3) await frame()
    await frame()
    await frame()
    return [...document.querySelectorAll('.pic-frame')].map(el => {
      const { x, y, width } = el.getBoundingClientRect()
      return { x, y, width }
    })
  })()\`)
  contents.debugger.attach('1.3')
  const { data } = await contents.debugger.sendCommand('Page.captureScreenshot', { captureBeyondViewport: true })
  console.log(JSON.stringify({ data, frames }))
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
`

const orange = [249, 115, 22]
const gray = [128, 128, 128]
const maxDifference = (a: number[], b: number[]) => Math.max(...a.map((value, i) => Math.abs(value - b[i])))
let frames: { x: number; y: number; width: number }[]
let png: PNG

beforeAll(async () => {
  const executable: unknown = electron
  if (typeof executable !== 'string') throw new Error('The picture raster test must run under Node.js')
  const dir = await mkdtemp(join(tmpdir(), 'aixel-picture-pixels-'))
  try {
    const css = await readFile(join(__dirname, '../../src/renderer/stage/stage.css'), 'utf8')
    await build({
      configFile: false, logLevel: 'silent', publicDir: false, oxc: { jsx: { runtime: 'automatic', development: false } },
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      build: {
        outDir: dir, lib: { entry: join(__dirname, '../fixtures/cleanupPicture.ts'), formats: ['iife'], name: 'Fixture', fileName: () => 'fixture.js' }
      }
    })
    await Promise.all([
      writeFile(join(dir, 'render.cjs'), render),
      writeFile(join(dir, 'fixture.html'), `<style>${css}\nbody { margin: 0; display: flex; }</style><body><script src="fixture.js"></script></body>`)
    ])
    const { stdout } = await promisify(execFile)(executable, [join(dir, 'render.cjs')], { timeout: 10_000 })
    const output = JSON.parse(stdout)
    frames = output.frames
    png = PNG.sync.read(Buffer.from(output.data, 'base64'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 15_000)

function pixel(frame: number, x: number, y: number): number[] {
  const origin = frames[frame]
  const start = ((origin.y + y) * png.width + origin.x + x) * 4
  return [...png.data.subarray(start, start + 3)]
}

it('주황과 검정, 흰 바탕 위에서 정리 표시가 보이고 확대 시 칸 경계를 지킨다', () => {
  for (const { x, y, background } of [
    { x: 6, y: 6, background: orange },
    { x: 30, y: 6, background: [0, 0, 0] },
    { x: 30, y: 30, background: [255, 255, 255] }
  ]) {
    const pixels = Array.from({ length: 6 }, (_, dy) => pixel(0, x, y + dy))
    expect(Math.max(...pixels.map((value) => maxDifference(value, background)))).toBeGreaterThan(100)
    expect(pixel(0, x - 1, y)).toEqual(background)
    expect(pixel(0, x, y - 1)).toEqual(background)
    expect(pixel(0, x, y + 6)).toEqual(background)
  }
  expect(maxDifference(pixel(0, 17, 6), orange)).toBeGreaterThan(100)
  expect(pixel(0, 18, 6)).toEqual(orange)
})

it('512px 그림을 128px로 줄여도 떨어진 칸과 가장자리의 표시가 3×3 화면 픽셀을 차지한다', () => {
  expect(frames[1].width).toBe(128)
  for (const [x, y] of [[63, 63], [125, 125]]) {
    const rows = Array.from({ length: 3 }, (_, dy) => Array.from({ length: 3 }, (_, dx) => pixel(1, x + dx, y + dy)[0]))
    expect(Math.min(...rows.flat())).toBeLessThan(48)
    expect(Math.max(...rows.flat())).toBeGreaterThan(208)
    expect(rows.every((row) => row.some((red) => Math.abs(red - gray[0]) > 80))).toBe(true)
    expect([0, 1, 2].every((col) => rows.some((row) => Math.abs(row[col] - gray[0]) > 80))).toBe(true)
  }
  expect(pixel(1, 62, 63)).toEqual(gray)
  expect(pixel(1, 127, 0)).toEqual(gray)
})

it('칠하기 화면에서 정리 칸, 칠한 칸, 겹친 칸이 서로 다르게 보인다', () => {
  const clean = [pixel(2, 8, 6), pixel(2, 8, 8), pixel(2, 8, 11)]
  const overlap = [pixel(2, 20, 6), pixel(2, 20, 8), pixel(2, 20, 11)]
  const painted = [pixel(2, 32, 6), pixel(2, 32, 8), pixel(2, 32, 11)]
  expect(painted[0]).toEqual(painted[1])
  expect(painted[1]).toEqual(painted[2])
  expect(maxDifference(painted[1], orange)).toBeGreaterThan(100)
  expect(painted[1][2]).toBeGreaterThan(painted[1][0])
  expect(clean[1]).toEqual(gray)
  expect(overlap[1]).toEqual(painted[1])
  for (const colors of [clean, overlap]) {
    expect(maxDifference(colors[0], colors[2])).toBeGreaterThan(100)
  }
})
