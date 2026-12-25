# M6a 약속: 아이템, 소품, 이펙트

M6a의 세 조각(M6a-core, M6a-tools, M6a-gw)이 함께 지킬 약속입니다. 바꿀 일이 생기면 리드를 거쳐 조각들이 같이 고칩니다.

타입 파일:

- `src/shared/kinds.ts`(새 파일): 종류 단추, 단계 이름, 종류별 요청 설정, 마무리 값(`KindFinish`), 단계 화면의 종류 칸, 묶음 JSON 모양
- `src/core/kinds/registry.ts`(새 파일): 종류 등록표(`KindEntry`), 요청 파일 `kind-request.json`, 02의 맞춤 방식(`PictureFit`), 공용 그리기 입력(`DrawFramesInput`)
- `src/core/kinds/folder.ts`(새 파일): Python 실행 폴더에 오가는 JSON
- 덧붙이기만 한 파일:
  - `src/shared/stages.ts`: `StageDef.kindPanel`, `StageGraph.exportStage`, `StageView.kindPanel`, `AixelStagesApi.setFinish`, `STAGE_IPC.setFinish`
  - `src/shared/stageSetup.ts`: `createAsset`, `STAGE_SETUP_IPC.createAsset`
  - `src/preload/index.ts`: 위 두 IPC를 부르는 줄. main 쪽 처리는 M6a-core가 붙입니다.

근거는 기획 `plan.md`의 3절, 4-2, 4-5, 5-3, 5-4, 7절입니다. 옮겨 온 모양은 game-workbench의 다음 파일들입니다.

- 단계 지침: `tools/make/steps/05-item.md`, `05-prop.md`, `06-poses.md`
- 도구: `tools/make/item.py`, `item_preview.py`, `prop.py`, `prop_preview.py`, `prop_geometry.py`, `poses.py`, `kinds/finalize.py`
- 종류 등록표: `app/src/shared/maker/kinds.ts`, `steps.ts`, `stages.ts`, `prop.ts`, `app/src/shared/weapon.ts`
- 게임 쪽 모양: `app/src/main/assets/staticRegistration.ts`(아이템과 소품 확인), `registrationOutput.ts`(설치 파일), `app/src/shared/play/types.ts`의 `SheetSpec`, `app/src/shared/playAssets.ts`의 `readSheet`(이펙트 시트)

## 0. 정한 것 한눈에

- **종류는 등록표로 들어옵니다.** 단계 그래프, 새 에셋 칸, 라이브러리 목록, 내보내기가 `meta.kind`로 등록표를 찾습니다. 캐릭터 코드는 그대로 두고, 종류를 견주는 `if`를 늘리지 않습니다. M6b의 재질, 타일셋, 벽 세트도 등록표에 한 줄씩 더합니다.
- **아이템과 소품은 캐릭터의 01–04를 그대로 쓰고 마무리를 덧붙입니다.** 이펙트는 01, 02 뒤에 04 프레임(M4 타임라인)과 마무리가 붙습니다.
- **마무리 값(잡는 점, 기준점, 부딪히는 영역, 자세의 점, 반복)은 픽셀 문서의 선택 필드 `finish`에 둡니다.** 그래야 확정, 문서 해시, 되돌리기가 칸과 똑같이 됩니다. `document.ts`를 고치는 일이라 리드 확인이 필요합니다(1-3).
- **묶음 형식 판은 2 그대로입니다.** 지금 game-workbench는 `kind`가 `character`가 아니면 묶음을 거절하므로, 판을 올리지 않아도 옛 가져오기가 새 종류를 잘못 설치하지 않습니다.
- **묶음 파일 이름은 고정입니다**(`item.png`, `prop.png`, `sheet.png`). 기획 5-3 표의 `<이름>.png`와 다릅니다. 까닭은 5절에 있습니다.

## 1. 종류 등록

### 1-1. 지금 캐릭터만 되는 곳과 넓히는 방법

| 지금 | 넓히는 방법 | 맡는 조각 |
|---|---|---|
| `src/core/stages/character.ts:22` `characterGraph`가 캐릭터가 아니면 빈 그래프를 냄 | 새 `src/core/stages/kinds.ts`의 `stageGraph(asset)`(비동기)가 캐릭터는 `characterGraph`로, 다른 종류는 등록표의 `graph`로 넘깁니다. `state.ts:327`과 `character.ts`의 `stageContext`에서 부르는 두 곳을 이 함수로 바꿉니다. | core |
| `character.ts:43` `stageContext`가 01–04 단계 이름만 받음 | M5-tools가 이 목록에 05, 06, 07을 더하는 중입니다. M6a는 같은 자리에 `05-item`, `06-poses`, `05-prop`, `04-frames`, `05-effect`를 더하고, 이 단계들을 여닫는 코드는 `kinds.ts`에 둡니다. | core |
| `runs.ts:93`, `runs.ts:370`, `state.ts:159`가 `readCharacterSpec`으로 02의 기본값을 읽음 | `readCharacterSpec`이 `kind-request.json`이 있으면 그것을 읽습니다. `KindRequestFile`은 `request`, `defaults`, `profile`, `references`가 캐릭터 요청과 같은 모양이라 부르는 쪽은 고치지 않습니다. | core |
| `method.exportStage`(픽셀은 `04-touch`)를 내보낼 단계로 씀: `summary.ts:41`, `summary.ts:55`, `sendToGame.ts:29`, `sendToGame.ts:48`, `exportBundle.ts:94`, `cli/aixel.ts:99`, `cli/commands/mcp.ts:20`, `aiCommon.ts:41` | 한 곳(`exportStageOf(asset)`, `src/core/stages/kinds.ts`)에서 구해 여덟 곳이 부릅니다. M6a 종류는 그래프의 `exportStage`입니다. 캐릭터 갈래는 M5의 `bundleStage` 규칙을 그대로 씁니다: 부위 리그 캐릭터는 06 부위 판을 보내고, 그 판이 쓴 04 판과 같은 06 판을 쓴 07 방향 그림을 함께 묶습니다. M5를 합칠 때 `exportStageOf`의 캐릭터 갈래가 `bundleStage`를 부르고, M5가 `bundleStage`를 부르던 곳(`exportBundle.ts`, `sendToGame.ts`의 보내기와 보낸 판 기록)은 `exportStageOf`를 부릅니다. 합친 뒤 07 방향이 든 06 묶음을 보내고, 라이브러리 목록과 단계 화면의 보내기와 보낸 판 기록이 같은 판을 가리키는지 시험합니다. | core |
| `methods/pixel/index.ts:38` `exportFiles`가 캐릭터만 받음 | 캐릭터가 아니면 `exportBundle.ts`가 등록표의 `exportFiles`를 부릅니다. 픽셀 방식 파일은 고치지 않습니다. | tools |
| `Library.tsx:353–361` 종류 단추가 캐릭터 말고 꺼져 있음 | `KIND_CARDS`를 그립니다. 꺼진 단추 옆에 `closedWhy`를 씁니다. 종류를 고르면 그 종류의 설정 칸이 같은 자리에 나옵니다(배치가 움직이지 않게 칸 높이를 고정). | core |
| `main/library.ts:9` `KIND_LABELS` | 그대로 씁니다. 이미 일곱 종류가 다 있습니다. | — |

### 1-2. 새 에셋

- 창은 캐릭터면 지금처럼 `createCharacter`를, 다른 종류면 `createAsset(KindAssetRequest)`를 부릅니다.
- `createAsset`은 에셋 폴더에 `kind-request.json`(`KindRequestFile`)을 한 번 씁니다. 프로필의 같은 종류 그림(아이템이면 프로필 `items`)은 캐릭터처럼 에셋 `blobs/`에 복사합니다.
- 프로필 판이 화면에 보인 판과 다르면 만들지 않습니다. `createCharacter`와 같은 문구를 씁니다.
- 요청 뒤에 설정을 바꾸는 길은 M6a에 두지 않습니다. game-workbench의 「크기 바꾸기」(`replaceItem`)에 해당하는 일은 새 에셋으로 다시 만듭니다.

종류별 설정 칸(`KindSettings`)과 기본값:

| 종류 | 칸 | 프로필에서 오는 값 | 고를 수 있는 범위 |
|---|---|---|---|
| 아이템 | 크기, 손에 드는지, 들 캐릭터 | 없음 | 크기 8, 16, 24, 32, 48, 64. 들 캐릭터는 이 라이브러리의 캐릭터 에셋이고 손에 드는 물건일 때만 고릅니다 |
| 소품 | 차지하는 칸(가로, 세로), 위쪽 여유, 시점, 빛, 문틀 | 한 칸 크기(프로필 `tileSize`의 가로와 세로가 같을 때), 시점(`side`면 `side`, `top`이면 `top-down`) | 칸 1–8, 여유 0–8, 한 칸 8–64px(쿼터뷰는 짝수). 빛은 따뜻한 색이나 흰색, 좁게·보통·넓게. 문틀은 1×1만 |
| 이펙트 | 프레임 가로와 세로, 프레임 수, 프레임 시간, 반복 | 없음 | 가로와 세로 8–256칸, 1–64장, 20–60000ms |

프로필이 없으면 소품의 한 칸은 16px, 시점은 옆모습입니다. 쿼터뷰는 지금 프로필에 없어서 손으로 고릅니다(7절).

### 1-3. 마무리 값을 문서에 두기 (리드 확인 필요)

`PixelDocument`에 선택 필드 `finish?: KindFinish`를 더하자고 제안합니다. 타입은 `src/shared/kinds.ts`에 있습니다.

- 05 마무리와 06 자세의 문서에만 있습니다. 01–04와 캐릭터 문서에는 없습니다. M5가 `directions`를 07에만 두는 것과 같은 방식입니다.
- 화면에서 잡는 점을 끌거나 AI가 값을 정하면 `['finish']` 경로의 값 편집 하나가 됩니다. 되돌리기, 편집 기록, 해시 확인은 지금 규칙 그대로입니다.
- 확정하면 그림과 마무리 값이 한 판으로 잠깁니다. 사람이 본 해시에 마무리 값이 들어가므로, 확정 직전에 누가 잡는 점을 옮겼으면 확정을 거절합니다.
- 형식 판은 올리지 않습니다. 옛 문서에는 이 필드가 없을 뿐이고, M5처럼 선택 필드를 읽어 그대로 저장합니다.

`document.ts`는 M5-rig가 고치는 파일입니다. 그래서 M6a-core는 M5를 합친 뒤에 이 필드를 더합니다. 그 전에는 `KindFinish` 타입만 쓰고 문서 읽기에는 손대지 않습니다.

다른 길도 견줘 봤습니다.

- 단계 옆 파일(`stages/05-item/finish.json`): 판과 같이 잠기지 않습니다. 해시와 되돌리기를 따로 만들어야 합니다.
- 단계마다 다른 문서 형식: `StageStore`가 그림 방식의 `parseDocument` 하나만 씁니다. 바탕을 고쳐야 합니다.

### 1-4. M6b가 같은 길로 들어오는 법

- `KindId`와 `KIND_CARDS`에 재질, 타일셋, 벽 세트가 이미 있습니다. M6b는 `closedWhy`를 `null`로 바꾸고 `KindSettings`에 세 갈래를 더합니다.
- 등록표에 `KindEntry`를 하나씩 더합니다(`graph`, `defaults`, `exportStage`, `exportFiles`).
- 마무리 값은 `KindFinish`에 갈래를 더합니다. 재질과 타일셋은 game-workbench의 표시(이음새, 타일 번호)를 이 자리에 둡니다.
- 등록표의 타입도 넓힙니다. 지금 `KindEntry.kind`는 `M6aKind`만 받고, 모든 항목이 02 기본값(`defaults`)을 냅니다. M6b는 `kind`를 캐릭터 아닌 모든 종류로 넓히고, 02를 쓰지 않는 종류(재질 입력에서 시작하는 타일셋 등)가 있으면 `defaults`를 선택으로 바꾸거나 02를 쓰는 조건을 등록표에 둡니다.
- 에셋 입력(재질 → 타일셋, 기획 4-5)은 `StageDef.inputs`가 같은 에셋의 단계만 가리키므로 M6b에서 정합니다. M6a의 「들 캐릭터」는 판을 고정하지 않는 참고라서 입력으로 묶지 않았습니다(2-2).

## 2. 단계 값

### 2-1. 종류별 그래프

모든 종류가 01 디자인으로 시작합니다. 01의 시안 고르기, 다시 요청, 검사, 앞이 바뀜은 캐릭터와 같습니다. 표의 값은 제안이고, M6a-core와 M6a-tools가 실제로 돌려 보고 바꿔도 됩니다. 바꾸면 이 문서를 고칩니다.

아이템:

| 단계 | id | runner | inputs | editable | kindPanel | 비고 |
|---|---|---|---|---|---|---|
| 01 디자인 | `01-design` | ai | — | 아니오 | — | 시안 여러 장 |
| 02 픽셀 | `02-pixel` | script | 01 | 아니오 | — | 크기×크기 캔버스, 가운데에 놓음. 확정하면 03이 이어 돎 |
| 03 정리 | `03-clean` | script | 02 | 아니오 | — | |
| 04 손질 | `04-touch` | human | 03 | 예 | — | |
| 05 마무리 | `05-item` | 손에 들면 ai, 아니면 script | 04 | 아니오 | `item` | 그림은 04 확정본 그대로, `finish.grip`만 정함 |
| 06 자세 | `06-poses` | ai | 05 | 예 | `poses` | 들 캐릭터를 고른 아이템에만 있음 |

- 내보낼 단계: 06이 있으면 `06-poses`, 없으면 `05-item`.
- 06 문서는 크기×크기 프레임 넷입니다. 프레임 순서는 `held`, `raised`, `swing_a`, `swing_b`이고, 어느 컷이 어느 자세인지는 `finish.poses.<자세>.frameId`가 정합니다.
- 06은 두 걸음입니다.
  1. **그리기 실행**(`RunTask` `stage`): 자세마다 그림 AI가 한 장씩 그립니다. 참조는 game-workbench와 같이 자세 참고 그림(분홍 잡는 점, 노랑 끝점, 파랑 선)과 05의 확정 아이콘입니다. 앱이 `poses-prepare`로 칸과 팔레트로 바꾸고, 결과를 받아들이면 작업본에 컷 넷이 생깁니다. 이때 코어가 컷 ID를 새로 만들어 `finish.poses.<자세>.frameId`에 넣고, 점은 `grip: null`, `tip: null`로 비워 둡니다. 화면은 「네 자세에 잡는 점과 끝점을 찍어 주세요」를 보입니다.
  2. **점 찍기**: 사람이 화면에서 찍거나, 점 찍기 실행(점이 빈 작업본에서 다시 `RunTask` `stage`)으로 AI가 `finish_set`으로 찍습니다. 점 찍기 실행의 열쇠는 칸을 못 고칩니다(4절). 찍은 뒤 `poses-check`가 검사합니다.
- 06에서 한 자세만 다시 그리려면 「정한 컷만 다시」(`RedoRequest` `cuts`)에 그 자세의 컷을 줍니다. 그 자세의 점은 다시 비웁니다.

소품:

| 단계 | id | runner | inputs | editable | kindPanel | 비고 |
|---|---|---|---|---|---|---|
| 01–04 | 아이템과 같음 | | | | | 02는 차지하는 칸과 위쪽 여유로 캔버스를 정하고 바닥에 놓음 |
| 05 마무리 | `05-prop` | script | 04 | 아니오 | `prop` | 기본 기준점(아래 가운데), 기본 영역(바닥 칸 전체), 빛 자리를 넣고 제안 영역을 보여 줌 |
| 06 상태 | `06-states` | ai | 05 | 예 | `states` | 열림, 부서짐, 뒤집힘 그림. `kind-request.json`에 `states`가 있을 때만 있음 (W160) |

- 내보낼 단계: `05-prop`. 06 상태를 한 번 확정한 뒤에는 `06-states`.
- `kind-request.json`의 `states`는 소품이 가진 상태 이름을 `open`, `broken`, `flipped` 순서로 적습니다. 상태가 없으면 열쇠를 적지 않고, 단계와 묶음이 전과 같습니다. 레이어 소품과 문틀에는 상태를 만들지 않습니다.
- 06 문서는 상태마다 한 컷이고 `finish: { "kind": "states", "states": { "open": "<컷 ID>" } }`를 가집니다. 입력은 확정한 05입니다. 05를 다시 확정하면 「앞이 바뀜」으로 알리고, 06을 새 05에 맞춰 다시 확정할 때까지 게임에 보내지 않습니다.
- 성공 연출(W214)은 05에서 여는 별도 편집 단계 `prop-animation`에 저장합니다. 컷을 두 개 이상 확정하면 05와 함께 보내고, 한 컷만 남겨 확정하면 연출을 뺍니다. 05의 기준점이나 충돌만 바꾸면 그대로 쓰고, 그림이 바뀌면 다시 확정할 때까지 보내지 않습니다. 다시 열면 그려 둔 컷을 새 그림에 맞춰 옮깁니다. 레이어 소품과 문틀에는 만들지 않습니다.
- 확정한 픽셀 아이템의 「이 판으로 소품 만들기」(W214)는 보이는 픽셀을 그대로 복사해 04와 05를 확정한 새 소품을 만듭니다. `meta.json`의 `variantOf`와 `kind-request.json`의 `copiedFrom`에 원본 판을 적고, `copiedFrom`에는 원본 기준점과 그림을 옮긴 거리도 적습니다. 아이템은 바닥에서 떠 있을 수 있으므로 이 소품은 `fit: "object"`로 검사합니다.
- AI는 한 번에 한 상태를 그립니다. 요청에는 05의 그림을 여백을 둔 정사각형에 키워 붙입니다. 앱은 받은 그림을 소품 칸으로 줄이고, 지금 모습이 선 바닥과 가로 자리에 맞춰 옮긴 뒤 그림판 크기로 자릅니다.
- game-workbench는 에이전트가 그림을 보고 영역을 고쳤습니다. aixel에서는 사람이 화면에서 끌어 고치므로 runner를 script로 했습니다. 제안 영역(아래 세 줄의 불투명한 칸)은 화면에 「제안 영역 쓰기」로 보이고 저절로 들어가지 않습니다.

이펙트:

| 단계 | id | runner | inputs | editable | kindPanel | 비고 |
|---|---|---|---|---|---|---|
| 01 디자인 | `01-design` | ai | — | 아니오 | — | 한 장면(가장 큰 순간)의 시안 |
| 02 픽셀 | `02-pixel` | script | 01 | 아니오 | — | 프레임 크기 캔버스, 가운데에 놓음. 확정해도 03으로 이어 돌지 않음 |
| 04 프레임 | `04-frames` | ai | 02 | 예 | `effect-frames` | M4 동작의 그리기(`draw`) 실행으로 프레임 수만큼 그림. 편집기는 M4 타임라인 |
| 05 마무리 | `05-effect` | script | 04 | 아니오 | `effect` | `finish.anchor`(기본 프레임 가운데)와 `finish.loop`. 검사는 TypeScript |

- 내보낼 단계: `05-effect`.
- 03 정리를 두지 않은 까닭: 03은 외곽선을 다듬는데, 이펙트는 빛과 번짐이 많아 외곽선 규칙이 맞지 않습니다.
- 04의 첫 컷은 02 판의 그림입니다. 단계를 열면 코어가 02 판으로 한 컷짜리 작업본을 만듭니다. 프레임 시간은 요청의 `durationMs`로 시작하고, 사람이 타임라인에서 고칩니다.
- 지금 M4 그리기(`src/core/stages/motionRuns.ts`)는 캐릭터 04 판과 동작 계획을 읽고, 빈 동작 문서에 AI가 그린 첫 컷부터 넣습니다. 컷은 24장까지입니다. 그래서 M6a-tools가 그리기 부분을 공용 함수로 떼어 내고, 입력을 `DrawFramesInput`(`src/core/kinds/registry.ts`)으로 받게 합니다.
  - `source`: 그릴 바탕 판. 동작은 04 판, 이펙트는 02 판입니다.
  - `firstCut`: `draw`면 지금처럼 모든 컷을 그립니다(동작). `source`면 첫 컷은 바탕 판 그림 그대로 두고 2번째 컷부터 그립니다(이펙트).
  - `rows`: 컷마다 자세 설명과 시간. 이펙트는 요청의 프레임 수만큼, 시간은 `durationMs`입니다.
  - `maxCuts`: 동작 24, 이펙트 64. 요청 검사와 그리기 모두 이 값을 씁니다.
  - `firstCut`이 `source`이고 컷이 한 장이면 CLI를 부르지 않습니다. 작업본은 이미 02 그림 한 컷입니다.
- 동작 단계(`motion-<UUID>`)를 새로 만드는 것은 아닙니다. 동작 화면과 계획(`plan`)도 쓰지 않습니다.

### 2-2. 02가 쓰는 기본값

등록표의 `defaults`가 `StageDefaults`와 맞춤 방식 `fit`(`PictureFit`)을 만듭니다. 둘 다 `kind-request.json`에 저장되고, 02 실행과 03, 04의 검사(다시 검사 포함)가 매번 이 파일에서 읽어 `input.json`에 `fit`을 넣습니다. 그래서 요청을 저장하고 다시 열어도 같은 규칙이 적용됩니다.

지금 02는 그림을 `characterHeight`에 맞춰 늘리거나 줄이고, 그 키에 못 미치면 실패하며, 가장자리 한 칸이 비지 않으면 막습니다. 캐릭터에는 맞지만 낮고 넓은 소품이나 작은 아이템은 game-workbench와 다르게 변환됩니다. 그래서 맞춤 방식을 종류별로 둡니다(game-workbench `character-maker-architecture.md` 4-5, 4-6절).

| `fit` | 쓰는 종류 | 02 변환 | 02, 03, 04의 자리 검사 |
|---|---|---|---|
| `stand`(없으면 이것) | 캐릭터 | 지금 그대로: 키를 `characterHeight`에 맞추고 바닥에 세움 | 지금 그대로: 키, 1칸 투명 여백 |
| `object` | 아이템, 이펙트 | 긴 축을 기준으로 줄여 둘레 1칸 여백 안에 넣고 가운데 둠. 이미 들어가는 작은 그림은 키우지 않음 | 키 검사 대신 비어 있지 않음, 둘레 1칸 투명 여백 |
| `floor` | 소품 | 긴 축을 기준으로 줄이고 작은 그림은 키우지 않음. 가로 가운데에 두고 불투명한 맨 아래 줄을 캔버스 맨 아래 줄에 붙임 | 비어 있지 않음, 위와 양옆 1칸 투명 여백, 아래는 바닥에 닿음 |

| 종류 | 캔버스 | `characterHeight` |
|---|---|---|
| 아이템 | 크기×크기 | 크기 − 2(쓰지 않지만 화면 글에 보임) |
| 소품 | 옆모습과 탑다운은 가로 칸×한 칸, (세로 칸 + 여유)×한 칸. 쿼터뷰는 game-workbench `propCanvas`의 식 | 캔버스 높이 − 1 |
| 이펙트 | 프레임 가로×세로 | 프레임 세로 − 2 |

- 캐릭터 요청은 고치지 않습니다. `fit`이 없으면 `stand`입니다.
- 팔레트와 색 수는 캐릭터와 같이 프로필에서 옵니다.
- 세 종류의 기본값은 `personSize: true`입니다. 캔버스는 종류 설정이 정하므로 02가 넓히지 않습니다(`widen`은 캐릭터에만).
- M6a-tools는 낮고 넓은 그림(소품 2×1칸에 가로로 긴 시안)과 작은 그림(아이템 48칸에 16칸짜리 시안)을 각각 02에 넣어, 키우지 않고 여백과 바닥 규칙대로 놓이는지 시험합니다.

「들 캐릭터」는 그래프의 입력이 아닙니다. 06 실행과 검사가 그 캐릭터의 최신 확정 그림을 읽어 키와 무기 길이를 견주는 데만 씁니다. 캐릭터에 새 판이 생겨도 06에 「앞이 바뀜」을 띄우지 않습니다.

### 2-3. `stages.ts`와 `runs.ts`에 더한 것

- `StageDef.kindPanel`: 단계 화면이 그림 옆에 보일 종류 칸입니다. 없으면 지금 화면 그대로입니다.
- `StageGraph.exportStage`: 게임에 보내고 라이브러리 목록에 보일 단계입니다. 없으면 그림 방식의 값(`04-touch`)입니다.
- `StageView.kindPanel`(`KindPanelView`): 지금 마무리 값, 소품의 제안 영역과 한 칸 크기, 마무리 스크립트가 그린 검토 그림입니다.
- `AixelStagesApi.setFinish(target, finish, draftHash)`, `STAGE_IPC.setFinish`: 화면에서 옮긴 마무리 값을 값 편집 하나로 작업본에 넣습니다. 확정 전 되돌리기는 편집 기록의 되돌리기를 씁니다.
- `runs.ts`에는 더한 것이 없습니다. 아래 일은 지금 실행 요청으로 됩니다.
  - 05의 첫 실행: `RunTask` `stage`(스크립트 단계는 `{ type: 'app', job: 'script' }`, 손에 드는 아이템은 AI).
  - 06 자세 한 장, 04 프레임 몇 장만 다시: `RedoRequest` `cuts`.
  - 마무리 값을 고친 뒤 다시 검사: `RunTask` `check`.

M5도 `RunTask` `stage`에 필드를 더하는 중이지만 M6a는 이 줄을 건드리지 않습니다. 그래서 두 조각이 합칠 때 부딪치지 않습니다.

### 2-5. AI 실행 결과의 마무리 값 받아들이기

AI 실행은 따로 떨어진 AI 작업본에 쓰고, 받아들이면 `takeRun`(`src/core/aiDraft.ts`)이 결과를 사람의 작업본으로 옮깁니다. 지금 `compareRun`과 `takeRun`은 그림 칸만 견주고 옮깁니다. 그래서 잡는 점만 정한 05 실행은 칸 차이가 0이고, 받아들여도 잡는 점이 들어가지 않습니다. M5 리그 받아들이기(m5-rig.md 4-1)와 같은 방식으로 마무리 경계를 더합니다.

- `compareRun`은 실행을 시작할 때, AI 결과, 지금 작업본의 `finish`를 견주어 달라진 값을 글로 보여 줍니다(`FinishChange`, 예: 「잡는 점 (7, 20) → (8, 21)」, 「자세 2개의 점이 바뀜」). 실행 결과 화면(`RunResult`)에 `finish?: FinishChange`를 더합니다.
- M6a에서는 동시 편집을 합치지 않습니다. 지금 작업본의 `finish`가 실행을 시작할 때와 같을 때만 AI의 `finish`를 통째로 넣습니다. 칸도 받아들이면 칸 편집과 같은 편집 묶음 하나로 넣습니다. 해시와 실행 상태는 저장 잠금 안에서 확인합니다.
- 그사이 사람이 `finish`를 고쳤으면 `finish`는 넣지 않고 까닭을 적습니다: 「실행을 시작한 뒤 잡는 점을 옮겨서 AI가 정한 점을 넣지 않았습니다. 그림 칸만 받아들이거나 실행을 다시 하세요」. 칸은 지금처럼 따로 받아들일 수 있습니다.
- `aiDraft.ts`는 M5-rig가 고치는 파일이라 core가 M5를 합친 뒤 리그 경계 옆에 더합니다.

### 2-4. 확정과 검사

- 05 마무리는 game-workbench와 같이 그림 검사(크기와 여백, 팔레트, 투명도 0과 255, 외곽선 빈 곳)가 실패하면 확정을 막습니다. 까닭은 「04 손질에서 고쳐 주세요」로 적습니다. 그림은 04가 주인이기 때문입니다.
- 아이템: 손에 드는 물건은 잡는 점이 그림 안의 불투명한 칸이어야 확정됩니다. 들 캐릭터가 있으면 무기 길이가 자세 칸 한도를 넘는지 검사합니다(game-workbench `poseLength`, 막음). 캐릭터 키와 무기 길이, 자루 두께는 알림입니다.
- 소품: 기준점이 그림 안(경계 포함)에, 영역이 바닥 칸 안에 있어야 확정됩니다.
- 06 자세: 네 자세에 잡는 점과 끝점이 모두 있고, 네 자세가 문서에 있는 서로 다른 컷을 가리켜야 확정됩니다. 그다음 자세마다 크기와 여백, 팔레트, 두 점이 불투명한 칸 위, 길이가 아이콘과 2px 이내, 각도가 기준과 10° 이내, 자세끼리 길이 차이 2px 이내를 막는 검사로 봅니다. 외곽선 빈 곳과 2×2 외곽선 뭉침은 알림입니다(game-workbench와 같음).
- 이펙트: 프레임 크기 1024 이하, 프레임 수 1–64, 프레임 시간 20–60000ms, 기준점이 프레임 안(경계 포함), 투명도 0과 255, 팔레트를 막는 검사로 봅니다. 게임의 `readSheet`가 거절하는 값을 미리 막는 것입니다.

## 3. Python 경계

코어가 실행 폴더에 PNG와 `in.json`을 꺼내고 `python/kinds.py <폴더>`를 부릅니다. Python은 문서를 모르고 결과를 `out/`에 씁니다. 마지막으로 `out/result.json`(`KindPyResult`)을 씁니다. 코어는 입력 해시(`sourceHash`)가 지금 작업본과 같은지 확인한 뒤 결과를 값 편집 하나로 넣습니다(기획 4-7). 폴더 모양과 필드는 `src/core/kinds/folder.ts`에 있습니다.

| mode | 입력 | 결과(`out/`) | 옮겨 올 곳 |
|---|---|---|---|
| `item` | `picture.png`, `args.grip`, 들 캐릭터가 있으면 `character.png`와 `args.characterHeight` | `checks.json`, `result.item`(game-workbench `item.json` 모양), `review/icon-{1,4}x-{light,dark}.png`, 손에 들면 `review/grip.png` | `item.py`, `item_preview.py`, `kinds/finalize.py`의 그림 검사 |
| `prop` | `picture.png`, 정한 값(`anchor`, `collision`, `lightAt`) | `checks.json`, `result.prop`(`prop.json` 모양), `result.suggestedCollision`, `review/placement-{1,4}x-{light,dark}.png` | `prop.py`, `prop_preview.py`, `prop_geometry.py` |
| `poses-prepare` | `sources/<자세>.png`, `icon.png`, `args.iconGrip` | `frames/<자세>.png`, `review/<자세>-grid.png` | `poses.py --prepare` |
| `poses-outline` | `frames/<자세>.png`, `args.poses` | `proposals.json`(`Proposal[]`), `review/<자세>-outline-4x.png` | `poses.py --pose P --outline` |
| `poses-check` | `frames/<자세>.png`, `icon.png`, `args.points`, `character.png` | `checks.json`, `result.item`(`poseSet` 포함, `madeFor` 뺌) | `poses.py`의 검사와 내보내기 절반 |

- `in.json.spec`은 game-workbench `spec.json`의 필드 이름을 씁니다(`kind`, `char`, `item`, `prop`, `criteria.palette.colors`, `criteria.outline`). `char`는 Python이 쓰는 파일 이름 앞부분이고 언제나 `item`이나 `prop`입니다. 그래서 옮겨 온 코드가 읽던 그대로 읽습니다.
- 좌표는 game-workbench처럼 `[x, y]` 배열입니다. 코어가 문서의 `{x, y}`로 바꿉니다.
- `checks.json`은 지금 `python/stage.py`처럼 Python이 `StageCheck[]` 모양으로 바로 씁니다. 막는 검사는 `level: 'block'`입니다.
- 실패는 `result.failure`에 `python/stage.py`의 `failure.json`과 같은 다섯 필드로 적습니다.
- 쓰지 않는 것: Aseprite 저장과 왕복 검사(`aseprite_check`), `status.py`의 상태 기록, `patches.json` 적용, `grip.json`과 `placement.json` 이어받기. 상태와 이어받기는 aixel 단계와 문서가 맡습니다. 06의 칸 손질은 편집기나 AI 도구의 칸 편집이고, Python은 손질한 결과를 `frames/<자세>.png`로 받아 검사만 합니다.
- 이펙트는 Python을 부르지 않습니다. 옮겨 올 game-workbench 제작 도구가 없고 검사가 간단해서 코어(`src/core/kinds/effectChecks.ts`)가 합니다.
- 다른 모델이 자세 넷을 보는 검토(`poses.py --look`)는 M4 동작 검토와 같은 길로 실행기가 합니다. Python은 그림만 준비합니다.

## 4. AI 도구

마무리 값을 AI가 정할 때 쓰는 도구 둘을 더합니다. 새 파일 `src/core/ai/finishTools.ts`에 두고, `src/core/ai/tools.ts`에는 등록 한 줄만 더합니다. 기획 6-4의 여덟 가지 약속을 지킵니다.

- `finish_read`: 지금 작업본의 `finish`와 검토 그림(좌표 눈금이 있는 큰 그림)을 줍니다.
- `finish_set`: `finish`를 바꿉니다. 바꾸기 전 값(`before`)과 직전 해시를 함께 받아, 하나라도 다르면 아무것도 바꾸지 않습니다. 결과에 전후 검토 그림을 붙입니다. 그림 칸은 바꾸지 못합니다.

05 아이템(손에 드는 물건)의 AI 실행은 `review/grip.png`를 보고 잡는 점을 `finish_set`으로 정한 뒤 다시 검사하고 멈춥니다. 확정은 사람이 합니다.

`before`와 해시 검사는 값이 그사이 바뀌었는지만 봅니다. 무엇을 바꿔도 되는지는 열쇠가 정합니다. 지금 실행기는 AI 작업본에 일반 편집 열쇠를 주므로, 열쇠(`KeyGrant`, `src/core/ai/keys.ts`)에 `scope?: RunScope`(`src/shared/kinds.ts`)를 더하고 칸 편집 도구와 `finish_set`이 둘 다 이 범위를 지킵니다. 범위를 벗어난 요청은 저장 전에 거절합니다.

| 실행 | 권한 | 칸 편집 | `finish_set` |
|---|---|---|---|
| 05 아이템 실행 | `edit` | 못 함 | `grip`만 |
| 05, 06의 검토 실행(`RunTask` `check`) | `read` | 못 함 | 못 함 |
| 06 그리기 실행 | `edit` | 모든 컷 | 못 함(점은 비워 둠) |
| 06 점 찍기 실행 | `edit` | 못 함 | 네 자세의 `grip`, `tip` |
| 06 「정한 컷만 다시」 | `edit` | 고른 컷만(`cuts`) | 고른 컷에 묶인 자세의 `grip`, `tip`만 |
| 04 프레임 실행 | `edit` | 지금 규칙(`cuts`) | 못 함 |

- 어느 실행에서든 `finish_set`은 자세에 묶인 컷(`frameId`)을 바꾸지 못합니다. 다른 자세의 점을 옮기는 요청도 거절합니다.
- 05 소품과 05 이펙트는 스크립트 실행이라 열쇠가 없습니다. 단계 지침은 `resources/stages/05-item.md`, `06-poses.md`, `05-prop.md`, `04-frames.md`, `05-effect.md`에 game-workbench 지침을 옮겨 씁니다. Aseprite와 `status.py` 이야기는 뺍니다.

## 5. 내보내기 묶음

판은 2 그대로이고 `export.json.kind`가 종류를 알려 줍니다. `export.json`의 다른 필드(`libraryId`, `assetId`, `exportVersion`, `name`, `files`, `profile`)는 캐릭터와 같습니다. `motions`는 빈 객체이고, `rig`는 `{ body: null, weaponPart: false, hasPartRig: false }`입니다.

| 종류 | 파일 | 그림이 나오는 판 |
|---|---|---|
| 아이템 | `asset.json`, `item.png`, `item.json`. 자세가 있으면 `item.poses.png`(크기×4 가로, 크기 세로) | `item.png`와 `grip`은 05 확정본. 자세는 06 확정본이고, 그 판이 가리키는 05 판의 아이콘을 함께 냄 |
| 소품 | `asset.json`, `prop.png`, `prop.json`, 상태가 있으면 `states/<상태>.png`, 성공 연출이 있으면 `prop.animation.png` | 05 확정본, 상태 그림은 그 05에서 만든 06 확정본, 성공 연출은 확정한 `prop-animation` |
| 프레임 이펙트 | `asset.json`, `sheet.png`(프레임 가로×수, 프레임 세로), `effect.json` | 05 확정본 |
| 값 이펙트 | `asset.json`, `effect.json` | 고른 확정판의 층 문서 |

- `asset.json`(`KindAssetJson`)은 `version: 1`, `kind`, 제작 팔레트 `palette: { file: null, colors }`만 담습니다. 동작이 없습니다.
- `item.json`(`ItemJson`): `size`, `grip`(`[x, y]`나 `null`), 자세가 있으면 `poseSet`(`version: 1`, `sheet: "item.poses.png"`, 자세마다 `cell`, `grip`, `tip`, `angle`). `poseSet.madeFor`와 `combat`은 넣지 않습니다. 둘 다 게임이 정합니다.
- 자세가 있는 아이템은 `export.json.madeFor`에 `{ assetId, name }`을 적습니다. 들 캐릭터의 aixel 에셋 ID와 제작 이름입니다. 게임은 이 ID로 설치한 캐릭터 폴더를 찾아 `poseSet.madeFor`에 씁니다.
- `prop.json`(`PropJson`)은 game-workbench `prop.json` 그대로입니다: `footprint`, `tileSize`, `anchor`, `collision`, 있으면 `light`(`color`, `radius`, `at`)와 `exitFrame`. 상태 그림이 있으면 `states: { "open": { "file": "states/open.png" } }`를 맨 끝에 더합니다. 상태 그림은 `prop.png`와 크기, 기준점, 팔레트가 같습니다. 성공 연출이 있으면 `animation: { "sheet": "prop.animation.png", "frameCount", "durations", "loop": false }`를 더합니다. 시트는 `prop.png` 크기의 칸을 가로 한 줄로 이은 것이고 너비는 16384px까지입니다. 위쪽 여유와 시점은 aixel의 제작 설정입니다. 옛 제작 설정의 `shadow` 값은 읽을 때 무시합니다.
- 프레임 이펙트의 `effect.json`(`EffectJson`)은 `sheet`만 담습니다: `file: "sheet.png"`, `frameWidth`, `frameHeight`, `frameCount`, `durations`(04 문서의 프레임 시간), `loop`, `anchor: { x, y }`. `display`는 픽셀이라 뺍니다. `id`, `name`, `description`, `style`, 스킬 연결은 게임이 정합니다.
- 값 이펙트의 `effect.json`은 `version: 2` 층 문서 전체를 담습니다. 확정판의 층 순서, 앞뒤, 따라감, 숨김, 그리기 경로, 색과 시드를 그대로 보냅니다. Workbench가 가져올 때 Godot용 시트를 굽습니다. 값 묶음에는 제작 팔레트를 생략할 수 있습니다.

스킬 그림 묶음은 별도 `kind: "effect-set"`으로 보냅니다. `asset.json`은 종류와 버전 1을, `set.json`은 버전 1과 `phases`를 담습니다. `phases`의 `cast`, `travel`, `hit`, `end`는 보낸 이펙트의 aixel ID이며, 비운 칸의 값은 `null`입니다. 각 이펙트 묶음은 고른 확정판의 파일과 자체 `export.json`을 갖추어 `effects/<aixel ID>/`에 들어갑니다. 바깥 `export.json`의 `files`에는 안쪽 파일도 모두 SHA-256과 함께 기록합니다.

- 파일 이름을 고정한 까닭: game-workbench는 설치한 폴더 이름으로 파일 이름을 정합니다(`<폴더>.png`, `<폴더>.poses.png`, 그리고 `poseSet.sheet`도 그 이름이어야 함). aixel은 게임의 폴더 이름을 모르고, 제작 이름은 바뀔 수 있습니다. 그래서 묶음은 고정 이름으로 내고, 가져오기가 설치하면서 이름을 바꿉니다. 캐릭터의 `기준그림.png`와 같은 방식입니다.
- 자세가 옛 05 판에서 만들어졌으면 보내기를 거절합니다. 이때 까닭은 「06 자세가 05 마무리 v1에서 만들어졌습니다. 06을 다시 확정한 뒤 보내 주세요」처럼 적습니다. 동작은 옛 판이어도 함께 보내는데 자세는 막는 까닭이 있습니다. 아이콘 크기나 잡는 점이 바뀌면 자세의 길이와 각도 검사가 맞지 않게 되고, 게임은 그 어긋남을 고칠 길이 없습니다.
- `.aseprite`, 자세 원본(`sources/`), 검토 그림은 넣지 않습니다.
- 묶음 규격 문서(game-workbench `docs/design/ai-asset-tool/export-bundle-spec.md`)의 종류별 절은 M6a-tools가 이 절대로 고쳐 씁니다.

## 6. 게임 쪽(M6a-gw)

지금 game-workbench 가져오기는 캐릭터만 받습니다(`aixelBundle.ts`의 `readAixelBundle`이 `kind !== 'character'`를 거절). 세 종류를 받으려면 아래가 필요합니다.

1. **묶음 읽기:** `kind`가 `item`, `prop`, `effect`인 v2 묶음을 받습니다. `motions`가 비어 있어도 되고, 종류별 파일 목록이 `files`와 정확히 같아야 합니다. 확인은 PNG와 JSON끼리만 합니다. 지금 `staticRegistration.ts`의 확인은 제작 폴더의 `spec.json`과 견주는데, 묶음에는 `spec.json`이 없기 때문입니다.
   - 아이템: `item.png`가 `size`×`size`, `grip`이 그림 안, `poseSet`이 있으면 `isWeaponPoseSet`의 규칙(`madeFor` 빼고)과 `item.poses.png` 크기
   - 소품: `anchor`와 `collision`이 `prop.png` 크기 안(경계 포함), `footprint`와 `tileSize`가 범위 안, `light`가 있으면 `isPropLight`
   - 이펙트: `effect.json.sheet`를 `readSheet`로 읽어 문제가 없고, `sheet.png` 크기가 프레임 가로×수, 프레임 세로
2. **설치 자리와 이름:**
   - 아이템과 소품은 캐릭터처럼 캐릭터 폴더 아래 `aixel_<…>` 폴더에 설치합니다. `asset.json`은 게임이 씁니다(`kind`, `displayName`, 폴더 이름의 한 프레임 동작, 제작 팔레트). 그림은 `<폴더>.png`, 자세는 `<폴더>.poses.png`로 이름을 바꾸고 `poseSet.sheet`도 그 이름으로 고칩니다.
   - 이펙트는 `assets/effects/<id>/`에 `effect.json`과 `sheet.png`로 설치합니다. `id`는 `^[a-z][a-z0-9-]{0,47}$`를 지켜야 하므로 `aixel-<UUID를 32진수로 쓴 26자>`처럼 만듭니다.
   - 이펙트를 처음 설치할 때는 `version: 2` 이펙트를 만듭니다. 게임의 저장 코드가 `version: 1`은 고치지 못하기 때문입니다. 머리 값은 `id`, `name`(제작 이름, 40자 안), `description: ''`이고, 층은 하나입니다: ID `aixel`, `style: 'sheet'`, `sheet`는 묶음 값, 나머지 층 필드는 게임이 새 시트 층에 주는 기본값입니다.
3. **설치 기록과 복구:** 아이템과 소품은 지금 등록 기록(`.workbench-registration`, `source`, 설치 일지, `recoverAixelImports`)을 그대로 씁니다. 이펙트 폴더에는 지금 등록 기록이 없습니다. 그래서 같은 기록과 일지를 이펙트 폴더에도 두는 일이 가장 큽니다.
   - 지금 복구는 aixel ID에서 캐릭터 등록 경로를 구하고, 가져오기 목록은 `asset.json`을 읽습니다. 이펙트는 그 자리에 없습니다. 그래서 설치 일지와 등록 기록에 `kind`와 설치 대상(게임 폴더 기준 경로, 예: `assets/effects/aixel-…`)을 적고, 복구와 목록과 다음 가져오기가 모두 이 대상으로 찾아갑니다. 목록은 이펙트면 `effect.json`을 읽습니다.
   - 시험: 이펙트 설치를 중간에 끊고 앱을 다시 열어 복구되는지, 설치한 이펙트에 새 판을 가져와 갱신되는지 각각 봅니다.
4. **셋 비교와 필드 병합:** 지난 설치, 지금 게임, 새 묶음을 견주는 규칙은 캐릭터와 같습니다. 필드 주인은 다음과 같습니다.
   - `item.json`: `size`, `grip`, `poseSet`(빼기 `madeFor`)는 aixel. `combat`, `poseSet.madeFor`는 게임.
   - `prop.json`: 모든 필드가 aixel. 게임이 소품 파일을 고친 적이 있으면 캐릭터 파일처럼 지킬지 바꿀지 묻습니다.
   - `effect.json`: 층 `aixel`의 `sheet`만 aixel. `version`, `id`, `name`, `description`, 그 층의 다른 필드, 다른 층은 게임.
   - 갱신할 층은 ID `aixel`인 층입니다. 게임에서 그 층을 지웠거나 이름을 바꿨으면 `style: 'sheet'`인 층이 하나일 때 그 층을, 여럿이면 가져오기를 막고 까닭을 적습니다.
   - 시트 층은 모두 같은 `sheet.png`를 읽습니다. 새 시트의 프레임 크기와 수가 다른 시트 층과 다르면, 덮기 전에 가져오기 계획에 층마다 보이고(「층 trail: 48×48 6장 → 새 시트 32×32 8장」) 그 층의 `frameWidth`, `frameHeight`, `frameCount`, `durations`도 새 값으로 바꿀지 묻습니다. 바꾸지 않으면 가져오지 않습니다.
   - 게임 쪽 이펙트가 `version: 1`이면(손으로 바꾼 경우) 가져오기를 막고 「옛 형식 이펙트라 바꿀 수 없습니다」라고 적습니다.
5. **들 캐릭터 찾기:** 첫 설치는 묶음과 같은 `libraryId`에서 온 캐릭터 가운데 `export.json.madeFor.assetId`인 것을 설치 기록으로 찾아, `poseSet.madeFor`에 그 폴더 이름을 씁니다. 그 캐릭터가 게임에 없으면 첫 설치를 막고 「자세를 만든 캐릭터 <이름>을 먼저 가져와 주세요」라고 적습니다.
   - 갱신 때는 게임의 지금 `poseSet.madeFor`와 묶음이 가리키는 캐릭터 폴더를 견줍니다. 같으면 그대로 둡니다. 다르면(게임에서 다른 캐릭터를 골랐으면) 게임의 선택을 기본으로 지키고, 가져오기 계획에 「게임에서 고른 들 캐릭터 A를 그대로 둡니다. aixel은 B에 맞춰 만들었습니다」와 B로 바꾸는 선택을 보입니다.
   - 갱신 때 묶음의 캐릭터가 게임에 없으면 막지 않습니다. 지금 게임 연결을 그대로 두고 계획에 그 사실을 적습니다.
6. **화면 글:** 가져오기 화면의 묶음 요약을 종류별로 씁니다(예: 「아이템 32×32 · 잡는 점 있음 · 자세 4」, 「소품 2×1칸 · 빛 냄」, 「이펙트 48×48 · 6장 · 반복」). 처음 설치의 추천 값(역할, 게임 크기)은 캐릭터에만 있습니다.
7. **목록:** `scan.ts`가 설치한 아이템, 소품, 이펙트에도 `source`를 읽어 「aixel에서 관리」를 보입니다.

## 7. 조각 나누기

지시서의 세 조각이 맞습니다. 파일 경계를 아래처럼 제안합니다.

| 파일 | 맡는 조각 |
|---|---|
| `src/core/stages/kinds.ts`(새 파일: `stageGraph`, 종류 단계 여닫기와 확정, `createKindAsset`), `src/core/kinds/registry.ts`의 등록표 값(`graph`, `defaults`, `exportStage`) | core |
| `character.ts`, `state.ts`의 덧붙이기(그래프 찾기, 단계 이름 목록, `kind-request.json` 읽기) | core. M5-tools를 합친 뒤에 합니다 |
| `exportStageOf(asset)`와 그것을 부르는 여덟 곳(1-1 표) | core |
| `document.ts`의 `finish` 필드(1-3, 리드 확인 뒤), `src/core/kinds/finishChanges.ts`(새 파일: `finish` 값 편집과 범위 확인) | core |
| `src/main/stages.ts`의 `createAsset`, `setFinish` 처리 | core |
| `src/core/aiDraft.ts`의 마무리 경계(2-5절), `src/shared/runs.ts`의 `RunResult.finish` 덧붙이기 | core. M5를 합친 뒤에 합니다 |
| 06 그리기 결과를 컷 넷과 빈 점으로 받기(2-1절), 06 확정 조건 | core |
| `src/renderer/library/` 종류 단추와 종류별 설정 칸(새 파일 `KindFields.tsx`), `src/renderer/stage/kinds/`(새 폴더: 아이템, 자세, 소품, 이펙트 칸) | core |
| `python/kinds.py`와 그 아래 모듈(`kinds_item.py`, `kinds_prop.py`, `kinds_poses.py`, `prop_geometry.py`), `python/stage.py`의 `fit` 덧붙이기 | tools |
| `src/core/kinds/run.ts`(새 파일: 실행 폴더 쓰기, Python 부르기, 결과 받기), `src/core/kinds/effectChecks.ts`, 등록표의 `exportFiles`(`src/core/kinds/export.ts`) | tools |
| `src/core/exportBundle.ts`의 덧붙이기(캐릭터가 아니면 등록표의 `exportFiles`, `export.json.madeFor`, 자세 판 확인) | tools |
| `src/core/ai/finishTools.ts`, `src/core/ai/tools.ts` 등록 한 줄, `resources/stages/` 지침 다섯 개와 종류별 01 프롬프트 | tools |
| 열쇠 범위: `src/core/ai/keys.ts`의 `KeyGrant.scope` 덧붙이기, 실행기가 4절 표대로 범위를 주는 줄, 칸 편집 도구의 범위 확인 | tools |
| M4 그리기를 공용 함수로 떼어 `DrawFramesInput`을 받게 하기(2-1절 이펙트) | tools |
| `python/stage.py`의 `fit`(2-2절)과 02, 03, 04 실행이 `kind-request.json`의 `fit`을 `input.json`에 넣는 줄 | tools |
| game-workbench `export-bundle-spec.md`의 종류별 절 | tools |
| game-workbench `app/src/main/assets/aixelBundle.ts`, `aixelImport.ts`의 종류 갈래, 새 파일 `aixelKinds.ts`(종류별 확인, 이름 바꾸기, 필드 병합), 이펙트 설치 기록, 가져오기 화면 글, `scan.ts` | gw |

순서와 겹치는 곳:

- core와 tools는 1단계 타입만 보고 동시에 시작할 수 있습니다. tools는 `finish`가 문서에 들어오기 전까지 Python과 `effectChecks.ts`, `export.ts`를 `KindFinish` 값을 받는 함수로 만듭니다.
- **M5와 겹치는 파일:** `character.ts`, `state.ts`, `runs.ts`, `exportBundle.ts`, `document.ts`, `tools.ts`, `python/stage.py`. M6a는 모두 덧붙이기만 하고, `character.ts`와 `state.ts`, `document.ts`는 M5를 합친 판에서 고칩니다.
- gw는 묶음 모양(5절)만 정해지면 시험용 묶음을 손으로 만들어 먼저 할 수 있습니다. 실제 묶음으로 맞춰 보는 것은 tools의 `export.ts`가 나온 뒤입니다.
- 화면 시안에는 종류 칸(마무리, 자세, 이펙트 프레임)이 없습니다. core는 시안의 문법대로 만들고 사진으로 보고합니다.

## 8. 정하지 않은 것과 지시서와 다르게 한 것

- **지시서의 「아이템: 01 → 02 픽셀 → 마무리」와 다름:** 아이템과 소품도 03 정리와 04 손질을 거칩니다. game-workbench의 05 마무리가 확정한 `04-touch/base.png`를 입력으로 받고, aixel의 편집기도 04에서 열리기 때문입니다.
- **이펙트의 03을 뺐습니다**(2-1).
- **문서에 `finish`를 더하는 일**은 리드 확인이 필요합니다(1-3).
- **쿼터뷰 소품:** 게임 프로필의 `view`는 `side`와 `top`뿐입니다. 쿼터뷰 게임의 소품은 사람이 시점을 고릅니다. 프로필에 `quarter`를 더할지는 game-workbench 프로필 쓰기를 맡은 쪽과 정합니다.
- **들 캐릭터가 무기를 쥔 모습:** game-workbench는 기준 그림의 손 정보로 무기를 쥐어 준 모습을 보여 줍니다. aixel 캐릭터의 손 정보는 M5 리그에서 나오므로, 06 화면의 「쥔 모습」은 M5를 합친 뒤에 붙입니다. 그 전에는 캐릭터 그림과 무기를 나란히 같은 배율로 보입니다.
- **아이템과 소품 이전(`aixel migrate`):** M7a에서 합니다. 지금 `migrate.ts`는 캐릭터만 옮깁니다.
- **이펙트의 여러 층:** 게임에서 이펙트를 여러 층(`version: 2`)으로 바꾼 뒤 새 판을 가져오면 시트 층만 바꿉니다(6절 4). 시트 층이 없으면 가져오기를 막고 까닭을 적습니다.
