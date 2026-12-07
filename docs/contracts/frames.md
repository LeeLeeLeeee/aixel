# 컷 ID와 프레임 편집 API (M4)

M4-motion과 AI 도구가 컷을 만들고 바꿀 때 쓰는 약속입니다.

## 1. 컷 ID는 프레임의 `id`입니다. 문서 형식은 그대로입니다

- `PixelDocument.frames[].id`가 컷 ID입니다. 지금도 셀(`layers[].cels[<id>]`), 리그 배치(`frames[<id>]`), 태그(`from`, `to`), `RedoRequest.cuts.frameIds`, AI 도구의 `frame` 인자가 모두 이 값으로 프레임을 가리킵니다.
- 프레임의 순서를 바꾸거나 다른 프레임을 지워도 남은 프레임의 `id`는 바뀌지 않습니다. 아래 API는 `id`를 고치는 길을 두지 않습니다.
- 새 컷의 ID는 `newCutId()`가 만듭니다(`randomUUID()`). 지금 문서에 있는 `f1`(.aseprite 읽기), `m1f2`(옮겨 온 에셋), `f1`(PNG 들여오기) 같은 ID는 그대로 둡니다. 순번처럼 보여도 컷 ID일 뿐이고, 그 이름에서 순서를 읽지 않습니다.
- **`schemaVersion`은 2 그대로입니다.** 문서에 새 칸이 없으므로 옛 문서를 바꿀 일이 없습니다. 판 올림과 옛 문서 읽어 올리기는 하지 않습니다.
- 지킬 것: 단계 스크립트나 AI 결과로 새 작업본을 만들 때, 같은 컷이면 앞 문서의 `id`를 이어 써야 합니다. 그래야 「정한 컷만 다시」와 내보내기의 컷 ID가 판을 넘어 맞습니다.

## 2. 프레임과 태그 편집: `src/core/methods/pixel/frameChanges.ts`

`docChanges.ts`(M1)처럼 지금 문서를 받아 편집 묶음 하나의 `EditChange[]`를 돌려줍니다. 저장은 `StageStore.saveEdit({ author, reason, baseHash, changes })`가 합니다. 되돌리기, 다시 하기, 해시 확인, 같은 칸 충돌 거절은 M1 규칙 그대로입니다. 바꾸기는 모두 `value` 종류(`['frames']`, `['tags']`, `['layers']` 전체, 시간은 `['frames', i, 'durationMs']`)라서 새 바꾸기 종류는 없습니다.

```ts
newCutId(): string
addFrame(doc, opts: { at?: number; durationMs?: number; cels?: Record<layerId, { image: BlobRef; x: number; y: number; z?: number }> })
  → { changes: EditChange[]; frameId: string }          // at 생략 = 맨 뒤, 시간 생략 = 앞 컷 시간(없으면 100)
duplicateFrame(doc, frameId, at?) → { changes; frameId } // 셀과 리그 배치는 같은 blob을 가리킴, 바로 뒤에 놓음
deleteFrame(doc, frameId) → EditChange[]                 // 마지막 한 컷은 거절, 그 컷의 셀과 리그 배치도 지움
moveFrame(doc, frameId, toIndex) → EditChange[]
setFrameDuration(doc, frameId, ms) → EditChange[]        // 1–60000ms 정수
setFrameDurations(doc, Record<frameId, ms>) → EditChange[]
addTag(doc, { name, from, to, repeat? }) → EditChange[]  // 이름이 겹치면 거절, repeat 0 = 끝없이 반복(게임의 loop)
renameTag(doc, name, next) / setTagRange(doc, name, from, to) / setTagRepeat(doc, name, repeat) / deleteTag(doc, name)
editTag(doc, name, { name, from, to, repeat })            // 이름, 범위, 반복을 한 바꾸기로
restoreCut(doc, source: PixelDocument, frameId) → EditChange[]  // 한 컷 되돌리기: 그 컷의 셀과 리그 배치, 시간을 source(확정한 판)대로
changedCuts(a: PixelDocument, b: PixelDocument) → { changed: string[]; added: string[]; removed: string[]; reordered: boolean }
```

- 그림이 있는 새 컷(`draw` 갈래 가져오기): 먼저 `ctx.blobs.put(encodePng(rgba), 'png')`로 그림을 넣고, `addFrame(doc, { cels: { [layerId]: { image, x: 0, y: 0 } } })`을 부릅니다. 여러 컷은 앞의 결과 문서에 이어서 만들거나, 한 묶음으로 넣으려면 `changes`를 이어 붙인 뒤 순서대로 적용한 문서에서 다음 컷을 만듭니다(같은 경로를 두 번 바꾸므로 각 `before`가 앞 바꾸기의 `after`와 맞아야 합니다).
- 태그는 위치 범위로 다룹니다. 태그의 첫 컷 뒤부터 끝 컷 앞까지에 컷을 넣으면(빈 컷 추가, 복제) 태그가 늘어납니다. 태그 첫 컷 앞이나 끝 컷 바로 뒤에 넣은 컷은 태그에 들지 않습니다. 그래서 태그의 끝 컷을 복제하거나 끝 컷에서 「빈 컷 추가」를 하면 새 컷은 태그 밖에 놓이고, 넣으려면 동작 범위를 고칩니다. 컷을 지우면 태그가 줄고, 태그의 컷이 다 지워지면 태그도 지워집니다. 옮기기는 태그의 위치 범위를 그대로 둡니다. 옮긴 컷이 범위 밖으로 나가면 그 자리로 밀려 들어온 컷이 태그에 들고, 한 컷짜리 태그도 지워지지 않습니다. `from`과 `to`는 언제나 그 범위 끝의 컷 ID입니다.
- `changedCuts`는 컷마다 시간, 모든 레이어의 셀(blob, 위치, z), 리그 배치를 견줍니다. 「정한 컷만 다시」에서 다른 컷이 바뀌었는지, 손수정한 컷을 덮는지 볼 때 씁니다.

## 3. AI 도구 (6-4절)

- `KeyGrant.cuts?: string[]`를 더합니다. 있으면 그 실행의 고치기 도구(`pixel_set_cells`, `pixel_replace_color`, `pixel_fill`, `pixel_copy_region`, 시간 바꾸기)는 그 컷만 고칩니다. 다른 컷은 「이 실행은 컷 …만 고칩니다」로 거절합니다. 「정한 컷만 다시」 실행은 열쇠를 낼 때 `RedoRequest.cuts.frameIds`를 여기에 넣으면 됩니다(실행기 쪽 연결은 M4-motion).
- 읽기와 고치기의 `frame` 인자는 컷 ID입니다(이미 있음). `pixel_read`는 컷 목록을 「순번 · 컷 ID · 시간 · 속한 동작」으로 보입니다.
- 새 도구 `pixel_set_durations`: `{ durations: { <컷 ID>: ms }, baseHash, reason }`. 한 번에 모두 바꾸거나 하나도 바꾸지 않습니다. 결과에 전후 시간을 적습니다.
- AI가 컷을 더하거나 지우거나 옮기는 도구는 이번에 열지 않습니다. 컷 수는 동작 요청과 단계가 정합니다.

## 4. 편집기

- 편집기는 고른 컷 하나를 보이고 고칩니다. `EditorTarget.stageId`로 단계를 고릅니다(없으면 `04-touch`, 동작은 `motion-<id>`).
- 타임라인은 문서에 컷이 둘 이상이거나 단계가 `motion-`일 때만 나옵니다. 컷 그림, 순번, 시간(ms 칸), 고르기 칸, 동작 띠, 재생과 한 컷씩(‹ ›, 키 `,` `.`), 앞 컷 겹쳐 보기, 복제, 삭제, 앞으로와 뒤로, 빈 컷 추가, 이 컷 되돌리기(확정한 최신 판대로), 동작 만들기와 고치기가 있습니다.
- 「이 컷 되돌리기」는 컷마다 따로 있는 것(칸, 리그 배치, 시간)만 되돌립니다. 레이어 보임이나 팔레트처럼 모든 컷에 걸친 바꾸기는 편집 기록의 되돌리기로 되돌립니다. 그래서 꺼진 까닭도 「이 컷의 칸과 시간이 확정한 판 vN과 같습니다」로 적습니다.
- 「고른 컷만 다시 요청」은 `Editor`의 `onRedoCuts?: (frameIds: string[]) => void`로 고른 컷 ID를 타임라인 순서로 넘깁니다. 없으면 버튼이 꺼지고 까닭을 글로 보입니다.
- 그 단계에서 도는 실행이 「정한 컷만 다시」(`task.redo.kind === 'cuts'`)면 머리줄에 「· 컷 3, 4」, 그 컷 번호 옆에 「AI」를 보입니다. 사람의 편집은 잠그지 않습니다.
