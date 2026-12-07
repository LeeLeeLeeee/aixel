import { readFile } from 'node:fs/promises'
import { asArray, asRecord } from './json'
import { isHexColor } from './png'

/** Reads palette colours from a GIMP `.gpl` file or a JSON file (`{ palette: { colors } }`, `{ colors }` or an array). */
export async function readPaletteFile(path: string): Promise<string[]> {
  const text = await readFile(path, 'utf8')
  const colors = path.toLowerCase().endsWith('.gpl') ? parseGpl(text) : parseJsonPalette(JSON.parse(text) as unknown)
  if (colors.length === 0) throw new Error(`팔레트에 색이 없습니다: ${path}`)
  return [...new Set(colors)]
}

function parseGpl(text: string): string[] {
  const colors: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\b/.exec(line)
    if (!m) continue
    colors.push(`#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`)
  }
  return colors
}

function parseJsonPalette(value: unknown): string[] {
  const list = Array.isArray(value) ? value : pickColors(asRecord(value, '팔레트 JSON'))
  return asArray(list, '팔레트 colors').map((c, i) => {
    const lower = typeof c === 'string' ? c.toLowerCase() : c
    if (!isHexColor(lower)) throw new Error(`팔레트 colors[${i}]가 #rrggbb 꼴이 아닙니다`)
    return lower
  })
}

function pickColors(raw: Record<string, unknown>): unknown {
  if (raw.palette !== undefined) return asRecord(raw.palette, '팔레트 JSON palette').colors
  return raw.colors
}
