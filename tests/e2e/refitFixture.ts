import { expect } from '@playwright/test'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { confirmPoseTask, preparePose } from '../../src/core/stages/poseTaskWork'
import type { CharacterTaskTarget } from '../../src/shared/characterTasks'

export async function prepareRefitCopy(target: CharacterTaskTarget): Promise<void> {
  // The onboarding copy predates the stored starting cut used by the refit preview.
  const options = { pythonPath: process.env.AIXEL_TEST_PYTHON }
  await preparePose(target, { kind: 'calculate', newCut: true }, options)
  const { pose } = await readCharacterTasks(target)
  if (pose?.recut) {
    await preparePose(target, { kind: 'calculate', decision: { kind: 'fresh', sourceHash: pose.recut.sourceHash } }, options)
  }
  const ready = await readCharacterTasks(target)
  const task = ready.tasks.find(({ id }) => id === 'pose')
  expect(task?.confirmHash, task?.confirmWhy ?? '시험용 몸을 확정할 수 있어야 합니다.').toBeTruthy()
  const checks = ready.pose?.confirmReason?.checks
  await confirmPoseTask(target, {
    confirmHash: task!.confirmHash!,
    ...(checks && { note: { reason: '시험용 몸을 확인했습니다.', checks } })
  })
}
