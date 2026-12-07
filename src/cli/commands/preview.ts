import { writeFile } from 'node:fs/promises'
import { callTool } from '../../core/ai/tools'
import { intOption, localKey, need, type Command } from './aiCommon'

const BACKGROUNDS = ['checker', 'light', 'dark', 'transparent']

/** `aixel preview --out x.png`: the composite at the chosen scale (×1 when --scale is absent), optional flip and backdrop. */
export const previewCommand: Command = async (args) => {
  const out = need([args.options.out], 0, '--out(저장할 PNG)')
  const background = args.options.background ?? 'transparent'
  if (!BACKGROUNDS.includes(background)) throw new Error(`--background는 ${BACKGROUNDS.join(', ')} 가운데 하나입니다`)
  const scale = intOption(args.options, 'scale') ?? 1
  const key = await localKey(args, 'read')
  const result = await callTool({ key, isLive: () => true }, 'pixel_preview', {
    frame: args.options.frame,
    version: intOption(args.options, 'version'),
    scale,
    background,
    flip: args.options.flip === 'yes'
  })
  const image = result.images[result.images.length - 1]
  await writeFile(out, image.png)
  console.log(`${result.text}\n저장했습니다(×${scale}): ${out}`)
}
