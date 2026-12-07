import { callTool } from '../../core/ai/tools'
import { intOption, localKey, type Command } from './aiCommon'

/** `aixel check`: prints problem cells; exits 1 when a blocking check fails. */
export const checkCommand: Command = async (args) => {
  const key = await localKey(args, 'read')
  const out = await callTool({ key, isLive: () => true }, 'pixel_checks', { frame: args.options.frame, version: intOption(args.options, 'version') })
  console.log(out.text)
  if (out.blocking) process.exitCode = 1
}
