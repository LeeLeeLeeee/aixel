# W82 오류 표시 IPC

위 줄의 「오류 n」은 앱 전역과 현재 라이브러리에서 아직 확인할 **원인 묶음 수**를 표시합니다. 라이브러리 없이도 앱 전역 오류를 볼 수 있습니다. 모달의 묶음은 확인한 발생도 포함합니다. 상태줄 검사의 막힘·알림, 취소, 실행 교체, 이미 보낸 판은 여기서 세지 않습니다.

## 호출

타입과 채널 상수는 `src/shared/errors.ts`, preload는 `window.aixelErrors`에 둡니다. 모든 조회에서 `root: string | null`을 받으며, `null`은 앱 전역만 뜻합니다. 목록은 최신 발생 시각부터, 묶음 안에서는 최신 발생부터 정렬합니다.

| 메서드 | 채널 | 반환 |
| --- | --- | --- |
| `list(root)` | `errors:list` | `{ unread: number; groups: ErrorGroup[] }` |
| `group(root, key)` | `errors:group` | `ErrorOccurrenceSummary[]`. 사라진 묶음은 빈 배열 |
| `detail(root, id)` | `errors:detail` | `ErrorOccurrence \| null` |
| `crop(root, id)` | `errors:crop` | `ErrorCrop \| null` |
| `acknowledge(root, ids)` | `errors:acknowledge` | `void`. 화면에서 확인한 발생 ID만 보냅니다 |
| `retry(root, id)` | `errors:retry` | `{ ok: true } \| { ok: false; error: string }`. `action.kind === 'retry-run'`인 실행에만 사용합니다 |
| `onChanged(listener)` | `errors:changed` | 구독 해제 함수. 기록·확인·실행 실패 때 인자 없이 호출합니다. 현재 root로 목록을 다시 읽습니다 |

`ErrorGroup`은 `{ key, operation, code, label, latestAt, count, unread }`입니다. 묶음 키는 불투명 문자열입니다. 작업 종류와 실패 코드를 묶고, 도구·인증 오류는 도구와 계정도 구분합니다. `operation`은 내부 식별자, `label`은 원인 문구입니다.

`ErrorOccurrenceSummary`는 `{ id, groupKey, at, unread, operationLabel, target }`입니다. 대상 `target`에는 해당되는 `assetId, assetName, stageId, stageName, versionId, runId, runNumber, gameId, tool, account, cutLabel, layerLabel, groupId`가 있습니다. `ErrorOccurrence`는 위 필드와 `{ code, label, raw, action, location? }`을 반환합니다. `raw`는 길이를 제한하고 인증 정보를 가린 원문으로, 펼칠 때 표시합니다.

`action`은 `{ kind, label }`입니다. `kind`는 `open-place | retry-run | tool-settings | login | python-settings | send-status | none` 중 하나입니다. 창에서 여는 행동은 `target`과 `location`을 사용합니다. 실행 재시도 결과는 기존 실행 목록에서 확인하고, 모달 개폐와 확인은 화면에서 결정합니다.

## 위치와 부위 그림

`location`은 `{ place?, spot?, picture? }`입니다. `place`는 W81 `WorkspacePlace`의 저장 대상 필드(`assetId, stageId, versionId?, motionId?, direction?, frameId?, layerId?`), `spot`은 `WorkspaceSpot`(`frameId?, layerId?, cells?`)입니다. 좌표는 0부터 시작합니다. `spot.cells`는 작업 문서의 컷 좌표입니다.

`picture`는 `{ bounds, cells, cellCount, sheetBounds? }`입니다. `bounds`는 원본 그림의 `{ x, y, w, h }`, `cells`는 문제 지점, `cellCount`는 전체 문제 지점 수입니다. `sheetBounds`는 보내기 검사에서 시트 안 컷 영역을 나타냅니다. 그림 좌표는 PNG의 좌상단 기준입니다. 확대할 때는 `crop`에서 받은 잘린 PNG(`png`, data URL), 그 원본 범위(`bounds`), 잘린 PNG 안의 `cells`, 전체 `cellCount`를 사용합니다. PNG가 사라졌으면 `null`입니다.

숲길 타일의 예에서 `list(root)`는 「견본의 칸 경계를 읽지 못했습니다」(2건), 「견본 면에 빈 칸이 있습니다」(2건)를 돌려줍니다. 한 묶음에서 지금 보이는 두 발생 ID를 `acknowledge`에 넘기면 그 묶음의 미확인 수가 0이 됩니다. 다음 실행에서 같은 원인의 실패가 오면 묶음에 다시 미확인 1건이 생깁니다. 옛 실행의 좌표는 저장된 정보 또는 같은 입력에 대한 격자 검사로 확인할 수 있을 때만 표시합니다.

실행 기록은 `runs/**/run.json`에서 읽고 입력 그림과 검사의 좌표는 해당 실행의 `work/`에서 찾습니다. 실행 밖 기록은 라이브러리별로 저장하며 라이브러리 쓰기가 실패하면 앱 데이터에 보관합니다. 확인은 앱 데이터에 라이브러리 ID별로 저장합니다. renderer에 파일 경로를 넘기지 않으며, 그림 요청에는 발생 ID만 받습니다.
