import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'

export default async function setup(project: TestProject) {
  let root: string
  const newRun = async () => {
    root = await mkdtemp(join(tmpdir(), 'aixel-test-baselines-'))
    project.provide('libraryBaselines', root)
  }
  await newRun()
  project.onTestsRerun(async () => {
    await rm(root, { recursive: true, force: true })
    await newRun()
  })
  return () => rm(root, { recursive: true, force: true })
}
