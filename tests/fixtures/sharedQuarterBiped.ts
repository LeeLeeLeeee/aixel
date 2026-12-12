import { openLibrary } from '../../src/core/library'
import { copyPreparedLibrary } from './libraryBaseline'
import { quarterBiped, quarterBipedStages, type QuarterBipedOptions } from './quarterBiped'

export async function copyQuarterBiped(root: string, pythonPath: string, { ne = true, late = false }: QuarterBipedOptions = {}) {
  const options = { ne, late }
  const { assetId } = await copyPreparedLibrary(['quarterBiped', pythonPath, options], root, async (lib) => {
    const made = await quarterBiped(lib, pythonPath, options)
    return { assetId: made.assetId }
  })
  const lib = await openLibrary(root)
  const { fit, confirmNe, addLateDirections } = quarterBipedStages(lib, pythonPath, assetId, options)
  return { lib, assetId, fit, confirmNe, addLateDirections }
}
