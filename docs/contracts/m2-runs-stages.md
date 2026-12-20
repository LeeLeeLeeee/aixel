# M2 약속: 실행과 단계 타입

M2의 세 조각이 같이 지키는 타입입니다. 실행기(M2-run)와 단계(M2-stages)는 이 값을 만들고, 화면(M2-screens)은 읽기만 합니다. 바꿀 일이 생기면 리드를 거쳐 세 조각이 같이 고칩니다.

- `src/shared/stages.ts`: 단계 그래프, 판, 단계 상태, 앞이 바뀜, 다시 요청, 01 시안, 검사와 제안, 게임 프로필이 없을 때의 기본값, 단계 화면 API
- `src/shared/runs.ts`: 실행 시작 요청, 실행 상태, 결과와 겹친 칸, 받아들이기와 버리기, 대기열, 실행 API

두 파일은 창(renderer)에서도 읽으므로 코어나 Node 모듈을 가져오지 않습니다. 코어의 `InputRef`와 같은 값은 같은 모양으로 따로 적었습니다.

근거: 기획 `plan.md` 4-5, 4-6, 6-3. 옮겨 온 모양은 game-workbench의 `app/src/shared/maker/stages.ts`, `steps.ts`, `files.ts`(검사), `app/src/shared/agents.ts`와 `app/src/main/agents/runner.ts`(실행 상태, 대기열)입니다.

## 누가 만들고 누가 읽나

| 타입 | 만드는 쪽 | 읽는 쪽 |
|---|---|---|
| `StageGraph`, `StageDef` | 단계(`src/core/stages/`), 종류와 그림 방식으로 고름 | 화면, 실행기(실행할 단계 확인) |
| `StageVersionRow`, `InputVersionRef` | 단계. 판 파일 `versions/v<N>.json`에서 읽음 | 화면, 내보내기 |
| `StageState`, `UpstreamChange` | 단계. 판의 입력 해시와 앞 단계의 최신 판을 견줌 | 화면, 라이브러리 줄 |
| `UpstreamChoice` | 화면(사람이 고름) | 단계 |
| `RedoRequest`, `DesignRedo` | 화면 | 실행기(실행 시작 요청 안), 단계(시작 판 정하기) |
| `DesignCandidates`, `DesignCandidate` | 실행기가 그린 시안을 단계가 기록 | 화면 |
| `CheckReport`, `StageCheck`, `Proposal` | 단계(Python 검사 JSON, TypeScript 검사) | 화면, 편집기 검사 칸과 제안 줄 |
| `StageDefaults`, `NO_PROFILE_DEFAULTS` | 단계. 프로필이 있으면 프로필 값, 없으면 기본값 | 새 에셋 요청, 02 픽셀 |
| `StageView` | 단계. 실행 쪽 값은 `activeRunId`로만 이음 | 화면 |
| `RunStartRequest`, `RunTask`, `RunWorker` | 화면, CLI | 실행기 |
| `RunView`, `RunProgress`, `RunFailure` | 실행기 | 화면, CLI |
| `RunResult`, `RunCell`, `OverlapCell` | 실행기. 겹친 칸은 코어 `src/core/aiDraft.ts`가 찾음 | 화면 |
| `RunAcceptRequest`, `OverlapPick` | 화면 | 실행기 |
| `RunAcceptResult` | 실행 IPC. 성공하면 갱신한 단계 화면을 함께 보냄 | 화면 |
| `RunQueueView`, `RunLog` | 실행기 | 화면(라이브러리 실행 줄, 자세히), CLI |

## 정한 것

- **단계 상태는 다섯입니다:** `empty`, `working`, `review`, `confirmed`, `upstream-changed`. 「막힘」은 따로 두지 않았습니다. `review`이면서 막는 검사가 하나라도 실패했으면 `StageView.blocked`가 1 이상이고, 화면은 이때 「막힘」이라고 씁니다. 실행이 실패해 멈춘 경우는 `activeRunId`가 가리키는 실행의 `state: 'failed'`로 압니다.
- **도는 중인지는 실행이 압니다.** `StageView`에는 실행 ID만 있고, 진행률과 마지막 로그 줄은 `RunView`에 있습니다. 같은 값을 두 곳에 두지 않으려는 것입니다.
- **판은 지우지 않습니다.** 다시 요청과 「새 앞 판에서 다시」는 시안, 작업본, 판을 지우지 않습니다. 예전 손질본은 새 작업본의 참고 레이어로 깔립니다.
- **다시 요청의 시작점:** `reason`과 `painted`는 지금 작업본에서, `restart`는 그 단계의 입력 판에서 깨끗이 시작합니다. 화면의 「범위」 줄(「칠한 곳 109칸 · 지금 작업본에서 · Codex」, 「그림 전체 · 03 정리 v2에서 새로 · Codex」)은 이 값과 `RunWorker`로 씁니다.
- **실행에 쓸 앞 판:** 02 픽셀·03 정리의 단계 실행과 앞 판에서 새로 시작하는 다시 요청은 `RunStartRequest.inputVersion`으로 앞 단계의 확정 판을 고를 수 있습니다. 생략하면 최신 확정 판을 씁니다. 예를 들어 03을 실행하면서 `inputVersion: 2`를 보내면 02 픽셀 v2로 03만 돌립니다.
- **`cuts`(정한 컷만 다시)는 M4입니다.** M2에서는 실행기가 까닭을 붙여 거절합니다.
- **01 디자인의 다시 요청은 새 시안을 받습니다.** `DesignRedo.count`장을 받아 시안 줄 끝에 붙이고, 지금 시안은 남습니다. `fromCandidate`가 있으면 그 시안을 고쳐 다시 그립니다.
- **실행 하나는 AI 작업본 하나입니다.** 실행기는 시작할 때 `seenDraftHash`의 작업본을 복사합니다. 끝나면 결과를 세 묶음으로 나눕니다.
  - `aiCells`: AI만 고친 칸. 받아들이면 그대로 들어갑니다.
  - `mineCount`: 그사이 사람만 고친 칸 수. 그대로 남습니다.
  - `overlaps`: 둘 다 고쳐 색이 다른 칸. 받아들이기 전에 칸마다 `mine`이나 `ai`를 골라야 합니다.
- **받아들이기는 해시를 확인합니다.** `RunAcceptRequest`의 `aiHash`와 `draftHash`가 지금과 다르면, 또는 겹친 칸 가운데 고르지 않은 칸이 있으면 거절합니다. 사람이 결과를 본 뒤 작업본이 바뀌어도 모르고 덮지 않습니다.
- **다음 요청은 갱신된 해시를 씁니다.** 화면은 `acceptRun` 응답의 `stage`에서 작업본 해시를 바로 읽습니다. 02·03의 스크립트 결과가 최신 확정 판과 같으면 기존 판을 유지합니다.
- **취소와 늦은 결과:** 취소하거나 같은 단계에 다시 요청하면 이전 실행은 `canceled`가 되고 열쇠가 끊깁니다. 그 뒤에 온 결과는 받지 않고 `lateResultRefused: true`로 남깁니다. 실패하거나 취소된 실행의 AI 작업본은 버리고 기록만 남깁니다.
- **대기열은 CLI 실행과 앱 안 작업이 같이 씁니다.** `RunWorker`가 `cli`(Claude, Codex, agy와 계정, 모델)이거나 `app`(Python 단계 스크립트, M9의 렌더)입니다. 취소 규칙도 같습니다.
- **게임 프로필이 없으면 `NO_PROFILE_DEFAULTS`를 씁니다:** 옆모습, 64×64 캔버스, 캐릭터 키 48칸, 팔레트는 고른 디자인에서 32색 안으로 제안. 값은 game-workbench의 사람 틀 키(64)와 작은 틀(48)을 보고 정한 제안입니다. 단계 담당이 실제로 돌려 보고 바꿔도 됩니다.
- **실행 번호:** `RunView.number`는 라이브러리 안에서 1씩 늘고 다시 쓰지 않습니다. 화면의 「실행 7」이 이 값입니다.

## 자세 초안을 다듬은 동작 판

방향마다 `versions/v<N>.json`에 아래 값을 함께 씁니다. 첫 확정 전에는 캐릭터에 저장한 동작 사본과 설정의 동작 ID, 자세 판, 이름이 모두 맞아야 합니다. 확정한 뒤에는 판의 `source`로 구분합니다.

| 필드 | 뜻 |
|---|---|
| `source` | `'model-draft'` |
| `poseVersion` | 초안을 만든 자세 판 번호 |
| `draftHash` | 다듬기 전 깊이 명암까지 입힌 초안 문서의 해시. 확정한 그림은 `documentHash`로 구분합니다. |
| `resultChecks` | 컷마다 `id`와 `checks`에 빈칸, 중심, 바닥, 디딤, 팔레트 밖 색의 지적 수를 저장합니다. |
| `review` | 이 방향의 작업본 해시와 기준 판에 맞는 검토 기록의 해시. 검토를 건너뛰면 `'skipped'`를 씁니다. |

옛 판에는 이 필드를 추가하지 않습니다. 해당 판의 그림과 기준 판에 맞는 검토 기록이 있으면 「검토함」으로 읽습니다. 옛 동작을 확정할 때는 검토가 필요합니다.

다듬은 컷을 모두 받은 방향만 묶어서 확정합니다. 자세가 바뀐 컷은 다시 다듬거나 그대로 두기로 정해야 합니다. 다섯 검사에서 지적이 남으면 사람이 「지적 남긴 채 확정」을 고를 수 있습니다. `pictureIssueOverride.count`에는 지적이 있는 컷별 검사 항목 수를 남깁니다. 검토의 「아니요」에는 확정 까닭도 필요합니다.

모든 방향이 검사를 통과한 뒤에만 판을 씁니다. 쓰다가 실패하면 저장한 판은 유지하고 실패한 방향을 알립니다. 다음 확정에서는 그림과 자세 판이 그대로인 확정본을 건너뜁니다.

## 시안 화면과 값

시안 사진은 `game-workbench/docs/design/ai-asset-tool/screens/shots/`에 있습니다.

| 시안 | 보이는 것 | 값 |
|---|---|---|
| `1-library` | 에셋마다 지금 단계와 상태(내 차례, 작업 중, 실행 기다림, 막힘, 앞이 바뀜), 「AI 실행 1개 도는 중 · 1개 기다림」 | 에셋의 첫 미확정 `StageView`의 `state`와 `blocked`. 실행 줄은 `RunQueueView.running`과 `waiting`의 개수 |
| `1a-library-exported` | 게임에 보낸 판, 안 보낸 판 | `StageVersionRow.exported` |
| `1b-library-no-profile-empty-request` | 프로필 없음, 「요청 글을 적어야 만들 수 있습니다」 | `NO_PROFILE_DEFAULTS`. 빈 요청 글의 까닭은 화면이 씀 |
| `2-0-stage-design`, `2-0a-design-cand1` | 시안 3장, 하나를 보고 있음 | `DesignCandidates.candidates`, `pickedId`, 상태 `review` |
| `2-0b-design-confirmed` | 「시안 3을 01 디자인 v1로 확정함」, 02가 실행을 기다림 | 01의 `versions[].candidateId`, 01 `confirmed`, 02 `empty`와 `queued` 실행 |
| `2-1-stage-review` | 결과 확인, 막는 검사 5개 통과, 알리기만 하는 검사 | 상태 `review`, `CheckReport.checks`의 `level`, `ok`, `amount`(줄 끝의 「2칸」, 「31개」) |
| `2-1a-paint-0`, `2-1b-paint-109` | 칠한 곳 0칸이면 다시 요청을 못 함, 109칸이면 보냄 | `RedoRequest` `painted`의 `cells`. 0칸 까닭은 화면이 씀 |
| `2-1c-scratch` | 처음부터 다시, 입력 판에서 새로 | `RedoRequest` `restart` |
| `2-1d-confirmed`, `2-1e-exported` | v2 확정, 게임에 보낸 판 | `StageVersionRow`의 `version`, `inputs`, `exported` |
| `2-1f-side-marks` | 검사 칸 표시, 누르면 그 칸으로 | `StageCheck.cells`, `cellCount`, `frameId` |
| `2-1g-against-up` | 앞 단계의 판과 견주기 | `StageVersionRow.inputs`, `StageView.draft.startedFrom` |
| `2-1h-canceled` | 「실행 7을 취소했습니다 · 작업본은 그대로입니다」 | `RunView` `canceled`, `cancelReason` |
| `2-2-stage-running` | 실행 중, 진행, 「방금 1칸을 고쳤습니다」 | `RunView` `running`, `progress`. 사람이 고친 칸은 `StageView.draft.changedCells` |
| `2-3-stage-result` | AI 작업본 결과, 이유 목록, 전후 비교 | `RunView` `done`, `decision: 'waiting'`, `RunResult`의 `aiCells`, `edits`, 미리보기 둘 |
| `2-3a-overlap-mine`, `2-3b-overlap-ai` | 겹친 칸 1개, 내 것이나 AI 것을 고름 | `RunResult.overlaps`, `OverlapPick.keep` |
| `2-4-stage-blocked`, `2-4a-blocked-check2` | 막힘, 실행 12 실패, 막는 검사 1개 | `StageView.blocked`, `RunView.failure`, `StageCheck` `level: 'block'` |
| `2-5-stage-changed` | 앞이 바뀜, 04 v1과 v2의 바뀐 칸 | 상태 `upstream-changed`, `UpstreamChange`의 `used`, `latest`, `changedCells` |
| `2-5a-changed-keep`, `2-5b-changed-restart` | 그대로 씀, 새 앞 판에서 다시 | `UpstreamChoice` `keep`, `restart` |
| `3-1a-proposal`, `3-1b-proposal-taken2` | 편집기의 정리 제안 줄, 칸 단위로 받기 | `Proposal`, `StageCheck.proposalId` |
| `3-1c-run-done` | 편집기 머리에 「실행 8 · Codex 끝남 · 단계 화면에서 확인」 | `RunView` `done`, `decision: 'waiting'` |

## 아직 정하지 않은 것

- 편집기에서 제안을 칸 단위로 받는 동작은 편집 묶음으로 기록합니다. 그 요청 모양은 M2-screens가 편집기 `EditorAction`에 더할 때 정하고 리드에게 알립니다.
- 실행 하나가 여러 단계를 이어 도는 경우(02 확정 뒤 03 자동)는 단계마다 실행을 따로 만드는 것으로 둡니다. 실행기 담당이 다르게 하려면 리드에게 알립니다.

## AI 대기 시간과 그림 생성 기록

- 캐릭터의 지금 할 일 줄에는 실행 시작 뒤 흐른 시간을 분과 초로 표시한다. 대기열에 있는 동안은 등록 시각부터 잰다.
- 「보통」은 같은 에셋에서 단계와 작업 종류(`task.kind`)가 같은 CLI 실행 중 성공한 최근 5건의 소요 시간 중앙값이다. 동작마다 다른 `motion-…` 단계 ID는 한 종류로 묶는다. 다른 실행의 시트를 다시 처리한 실행(`sheetRunId`가 자신의 `runId`와 다름)과 빈 컷 채우기(`fillFrom`)는 제외한다.
- 시작과 종료 시각이 모두 있고 `endedAt - startedAt`이 양수인 기록을 종료 시각순으로 고른다. 기록이 5건 미만이면 있는 만큼 쓴다. 짝수 건이면 가운데 두 값의 평균을 쓴다. 1분 미만은 초 단위로 반올림해 최소 1초로, 1분 이상은 분 단위로 반올림해 표시한다. 기록이 없으면 「보통」을 생략한다.
- 상단의 「받을 결과」는 현재 라이브러리에서 완료 후 결정을 기다리는 에셋 CLI 실행 수다. 관절·부위는 실행이 완료돼도 현재 덩어리 기록에 받기 전 후보가 남아 있으면 한 건으로 센다. `RunQueueView.pending`은 최근 실행 목록의 개수 제한을 받지 않는다.
- 계획에 따라 동작 시트를 그릴 때 요청당 그림 생성 허용치는 `resources/rules/motionPlan.json`의 `generationLimit`을 따른다. 프롬프트와 실행 기록에 같은 값을 쓴다.
- CLI가 구조화된 이벤트로 생성을 확인해 주면 `RunProgress.generation`에 확인한 횟수(`count`)와 요청 당시 허용치(`limit`)를 함께 남긴다. Codex는 완료된 `image_generation` 도구 호출을, Claude는 지정한 생성 명령과 연결된 성공 결과를 센다. 실행 안에서 같은 호출 ID는 한 번만 센다.
- 확인할 수 없거나 이전 기록에 필드가 없으면 횟수를 추정하지 않는다. 확인한 횟수가 허용치를 넘었을 때만 경고한다. 실행과 결과 받기는 그대로 진행한다.
