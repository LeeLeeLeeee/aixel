import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { StylePixelization } from '../shared/styles'

interface PixelizationStyleRules {
  heading: string
  outline: Record<StylePixelization['outline']['mode'], string>
  dithering: Record<StylePixelization['dithering'], string>
  edgeMidtones: { on: string; off: string }
}

/** The 화풍's own pixel values for a picture painted from nothing; without an outline of its own the size's rule holds, and an effect has none. */
export async function drawingStyle(resourceRoot: string, style: StylePixelization | undefined, outline = true): Promise<string> {
  if (!style) return ''
  const { style: rules } = JSON.parse(await readFile(join(resourceRoot, 'resources/stages/pixelize.json'), 'utf8')) as { style: PixelizationStyleRules }
  return [
    rules.heading,
    ...(outline && style.outline.mode !== 'keep' ? [rules.outline[style.outline.mode].replace('{{color}}', style.outline.mode === 'one-color' ? style.outline.color : '')] : []),
    rules.dithering[style.dithering],
    rules.edgeMidtones[style.edgeMidtones ? 'on' : 'off']
  ].join('\n')
}
