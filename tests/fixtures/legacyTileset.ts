import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { libraryPaths } from '../../src/core/library'

const exec = promisify(execFile)
const fixtures = {
  motion: '52e5c340-8e55-4487-b4aa-f971c2b1d1c0',
  quarter: '8a4cda8a-bc7d-4963-a8d4-c5b00c160cb8'
}

// These 05 confirmations were saved by cabb533c, before 01/02 stopped running for old tilesets.
export async function installLegacyTileset(root: string, kind: keyof typeof fixtures) {
  const id = fixtures[kind]
  const dir = join(libraryPaths.assets(root), id)
  await mkdir(dir, { recursive: true })
  await exec('tar', ['-xzf', join(process.cwd(), 'tests', 'fixtures', 'w180', `legacy-${kind}.tgz`), '-C', dir])
  return id
}
