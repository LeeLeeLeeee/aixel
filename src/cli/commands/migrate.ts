import { openLibrary } from '../../core/library'
import { migrateRegistered } from '../../core/migrate'
import { MigrationDeferred } from '../../core/migrateShared'
import { migratePartrig } from '../../core/migratePartrig'

export async function runMigrate(library: string, folder: string, name: string, options: Record<string, string>) {
  const lib = await openLibrary(library)
  try {
    if (options.format === 'partrig') {
      const result = await migratePartrig(lib, folder, name, options.rig, options.profile)
      const exported = result.exportVersion === null
        ? `게임으로 보낼 묶음은 만들지 못했습니다(${result.exportError}). 에셋은 옮겼으니 다시 옮기지 말고 「aixel export ${library} ${result.assetId}」로 묶음만 다시 만드세요`
        : `내보내기 판 ${result.exportVersion}`
      console.log(`옮겼습니다: ${name} → assetId ${result.assetId}\n06 부위 v1 확정 · ${exported}`)
      for (const motion of result.motions) console.log(`- ${motion.name} ${motion.frames}컷 · ${result.against}와 픽셀·시간 같음`)
      return
    }
    if (options.format) throw new Error(`모르는 이전 형식: ${options.format}`)
    const result = await migrateRegistered(lib, folder, name, { gameId: options.profile })
    const stageLabel = result.stageId === '06-parts' ? '06 부위' : '04 손질'
    console.log(`옮겼습니다: ${result.lock.name} → assetId ${result.assetId}\n${stageLabel} v${result.version} 확정 · 내보내기 판 ${result.exportVersion} · 잠금 파일 ${result.lockPath}`)
    for (const m of result.motions) console.log(`- ${m.name} ${m.frames}컷 · ${m.checkedAgainst.join(', ')}와 픽셀·시간 같음`)
    for (const note of result.notes) console.log(`참고 · ${note}`)
  } catch (error) {
    if (!(error instanceof MigrationDeferred)) throw error
    console.error(error.message)
    for (const note of error.notes) console.error(`참고 · ${note}`)
    process.exitCode = 2
  }
}
