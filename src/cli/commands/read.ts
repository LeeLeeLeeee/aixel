import { callTool } from '../../core/ai/tools'
import { intOption, localKey, printOutput, rectOption, type Command } from './aiCommon'

/** `aixel read`: the same text and pictures the AI tool pixel_read gives. */
export const readCommand: Command = async (args) => {
  const key = await localKey(args, 'read')
  const { layer, frame } = args.options
  const out = await callTool({ key, isLive: () => true }, 'pixel_read', {
    layer,
    frame,
    region: rectOption(args.options, 'region'),
    scale: intOption(args.options, 'scale'),
    version: intOption(args.options, 'version')
  })
  await printOutput(out, args.options.png)
}
