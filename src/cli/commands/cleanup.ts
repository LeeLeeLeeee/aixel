import { applyCleanup, CATEGORIES, previewCleanup } from '../../core/cleanup'
import { openLibrary } from '../../core/library'
import { CLEANUP_CATEGORY_WORDS, sizeWords } from '../../shared/cleanup'

export const CLEANUP_USAGE = `  aixel cleanup <라이브러리> [--days 7]
      지울 수 있는 파일(고르지 않은 옛 시안, 검토 캐시, 쓰는 곳 없는 그림 파일)을 미리 보여 줍니다. 지우지는 않습니다.
      --days보다 오래된 것만 고릅니다. 쓰는 곳 없는 그림 파일은 적어도 24시간 지난 것만 고릅니다.
  aixel cleanup <라이브러리> --apply <미리보기 ID>
      확인한 미리보기의 파일 가운데 지금도 지울 수 있는 것만 지웁니다.`

export async function runCleanup(root: string, options: Record<string, string>): Promise<void> {
  if (options.apply) {
    const lib = await openLibrary(root)
    const result = await applyCleanup({ previewId: options.apply, library: { root: lib.root, libraryId: lib.info.libraryId } })
    const bytes = result.removed.reduce((sum, t) => sum + t.bytes, 0)
    console.log(`지웠습니다: 파일 ${result.removed.length}개 · ${sizeWords(bytes)}`)
    for (const t of result.removed) console.log(`  ${t.path}`)
    if (result.skipped.length) console.log(`건너뛴 파일 ${result.skipped.length}개`)
    for (const { target, message } of result.skipped) console.log(`  ${target.path} · ${message}`)
    return
  }
  const days = options.days === undefined ? 7 : Number(options.days)
  const { preview } = await previewCleanup(root, { olderThanDays: days })
  console.log(`미리보기 ${preview.previewId} · ${days}일보다 오래된 것 · 지울 파일 ${preview.targets.length}개 · ${sizeWords(preview.bytes)}`)
  for (const category of CATEGORIES) {
    const { files, bytes } = preview.totals[category]
    console.log(`  ${CLEANUP_CATEGORY_WORDS[category]}: ${files}개 · ${sizeWords(bytes)}`)
  }
  for (const t of preview.targets) console.log(`${t.path}  ${CLEANUP_CATEGORY_WORDS[t.category]}  ${sizeWords(t.bytes)}`)
  for (const b of preview.blocked) console.log(`살피지 못함 · ${CLEANUP_CATEGORY_WORDS[b.category]} · ${b.scope}: ${b.message}`)
  if (preview.targets.length) console.log(`\n지우려면: aixel cleanup ${root} --apply ${preview.previewId}`)
}
