# M6a 약속: 아이템, 소품, 이펙트

M6a의 세 조각(M6a-core, M6a-tools, M6a-gw)이 함께 지킬 약속입니다. 바꿀 일이 생기면 리드를 거쳐 조각들이 같이 고칩니다.

타입 파일:

- `src/shared/kinds.ts`(새 파일): 종류 단추, 단계 이름, 종류별 요청 설정, 마무리 값(`KindFinish`), 단계 화면의 종류 칸, 묶음 JSON 모양
- `src/core/kinds/registry.ts`(새 파일): 종류 등록표(`KindEntry`), 요청 파일 `kind-request.json`, 02가 그림을 놓는 자리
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
| `method.exportStage`(픽셀은 `04-touch`)를 내보낼 단계로 씀: `summary.ts:41`, `summary.ts:55`, `sendToGame.ts:29`, `sendToGame.ts:48`, `exportBundle.ts:94`, `cli/aixel.ts:99`, `cli/commands/mcp.ts:20`, `aiCommon.ts:41` | 그래프의 `exportStage`를 씁니다. 없으면 지금처럼 그림 방식의 값입니다. 한 곳(`exportStageOf(asset)`)에서 구해 여덟 곳이 부릅니다. | core |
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
| 아이템 | 크기, 손에 드는지, 들 캐릭터 | 없음 | 크기 16, 24, 32, 48. 들 캐릭터는 이 라이브러리의 캐릭터 에셋이고 손에 드는 물건일 때만 고릅니다 |
| 소품 | 차지하는 칸(가로, 세로), 위쪽 여유, 그림자, 시점, 빛, 문틀 | 한 칸 크기(프로필 `tileSize`의 가로와 세로가 같을 때), 시점(`side`면 `side`, `top`이면 `top-down`) | 칸 1–8, 여유 0–8, 한 칸 8–64px(쿼터뷰는 짝수). 빛은 따뜻한 색이나 흰색, 좁게·보통·넓게. 문틀은 1×1만 |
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
- 06 첫 실행: 자세마다 그림 AI가 한 장씩 그립니다. 참조는 game-workbench와 같이 자세 참고 그림(분홍 잡는 점, 노랑 끝점, 파랑 선)과 05의 확정 아이콘입니다. 그다음 `poses-prepare`가 칸과 팔레트로 바꿉니다.
- 06에서 한 자세만 다시 그리려면 「정한 컷만 다시」(`RedoRequest` `cuts`)에 그 자세의 컷을 줍니다.

소품:

| 단계 | id | runner | inputs | editable | kindPanel | 비고 |
|---|---|---|---|---|---|---|
| 01–04 | 아이템과 같음 | | | | | 02는 차지하는 칸과 위쪽 여유로 캔버스를 정하고 바닥에 놓음 |
| 05 마무리 | `05-prop` | script | 04 | 아니오 | `prop` | 기본 기준점(아래 가운데), 기본 영역(바닥 칸 전체), 빛 자리를 넣고 제안 영역을 보여 줌 |

- 내보낼 단계: `05-prop`.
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
- 04의 첫 컷은 02 판의 그림입니다. 프레임 시간은 요청의 `durationMs`로 시작하고, 사람이 타임라인에서 고칩니다.
- 04의 실행 요청은 `MotionRequest` 모양(`name: '이펙트'`, `description`은 요청 글, `frameCount`, `loop`)으로 M4 그리기 실행에 넘깁니다. 동작 단계(`motion-<UUID>`)를 새로 만드는 것은 아닙니다.

### 2-2. 02가 쓰는 기본값

등록표의 `defaults`가 `StageDefaults`를 만듭니다. 02 스크립트는 지금 입력(`width`, `height`, `characterHeight`, 팔레트)을 그대로 받습니다. `input.json`에 `place`만 더합니다.

| 종류 | 캔버스 | `characterHeight`(그림 키) | `place` |
|---|---|---|---|
| 아이템 | 크기×크기 | 크기 − 2 | `center` |
| 소품 | 옆모습과 탑다운은 가로 칸×한 칸, (세로 칸 + 여유)×한 칸. 쿼터뷰는 game-workbench `propCanvas`의 식 | 캔버스 높이 − 1 | `bottom` |
| 이펙트 | 프레임 가로×세로 | 프레임 세로 − 2 | `center` |

- `characterHeight`는 이름이 캐릭터 키지만, 이 종류들에서는 「그림이 차지할 높이」로 읽습니다. 이름은 바꾸지 않습니다.
- `place`가 없으면 지금처럼 바닥(`bottom`)입니다. 캐릭터 요청은 고치지 않습니다.
- 팔레트와 색 수는 캐릭터와 같이 프로필에서 옵니다.
- 사람이 크기를 직접 적은 경우(`personSize`)와 넓히기(`widen`)는 캐릭터에만 둡니다.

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

### 2-4. 확정과 검사

- 05 마무리는 game-workbench와 같이 그림 검사(크기와 여백, 팔레트, 투명도 0과 255, 외곽선 빈 곳)가 실패하면 확정을 막습니다. 까닭은 「04 손질에서 고쳐 주세요」로 적습니다. 그림은 04가 주인이기 때문입니다.
- 아이템: 손에 드는 물건은 잡는 점이 그림 안의 불투명한 칸이어야 확정됩니다. 들 캐릭터가 있으면 무기 길이가 자세 칸 한도를 넘는지 검사합니다(game-workbench `poseLength`, 막음). 캐릭터 키와 무기 길이, 자루 두께는 알림입니다.
- 소품: 기준점이 그림 안(경계 포함)에, 영역이 바닥 칸 안에 있어야 확정됩니다.
- 06 자세: 자세마다 크기와 여백, 팔레트, 두 점이 불투명한 칸 위, 길이가 아이콘과 2px 이내, 각도가 기준과 10° 이내, 자세끼리 길이 차이 2px 이내를 막는 검사로 봅니다. 외곽선 빈 곳과 2×2 외곽선 뭉침은 알림입니다(game-workbench와 같음).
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

05 아이템(손에 드는 물건)의 AI 실행은 `review/grip.png`를 보고 잡는 점을 `finish_set`으로 정한 뒤 다시 검사하고 멈춥니다. 확정은 사람이 합니다. 실행의 열쇠는 그 단계의 `finish`만 엽니다. 06 자세에서는 칸 편집 도구(`pixel_set_cells` 등)도 엽니다. 단계 지침은 `resources/stages/05-item.md`, `06-poses.md`, `05-prop.md`, `04-frames.md`, `05-effect.md`에 game-workbench 지침을 옮겨 씁니다. Aseprite와 `status.py` 이야기는 뺍니다.

## 5. 내보내기 묶음

판은 2 그대로이고 `export.json.kind`가 종류를 알려 줍니다. `export.json`의 다른 필드(`libraryId`, `assetId`, `exportVersion`, `name`, `files`, `profile`)는 캐릭터와 같습니다. `motions`는 빈 객체이고, `rig`는 `{ body: null, weaponPart: false, hasPartRig: false }`입니다.

| 종류 | 파일 | 그림이 나오는 판 |
|---|---|---|
| 아이템 | `asset.json`, `item.png`, `item.json`. 자세가 있으면 `item.poses.png`(크기×4 가로, 크기 세로) | `item.png`와 `grip`은 05 확정본. 자세는 06 확정본이고, 그 판이 가리키는 05 판의 아이콘을 함께 냄 |
| 소품 | `asset.json`, `prop.png`, `prop.json` | 05 확정본 |
| 이펙트 | `asset.json`, `sheet.png`(프레임 가로×수, 프레임 세로), `effect.json` | 05 확정본 |

- `asset.json`(`KindAssetJson`)은 `version: 1`, `kind`, 제작 팔레트 `palette: { file: null, colors }`만 담습니다. 동작이 없습니다.
- `item.json`(`ItemJson`): `size`, `grip`(`[x, y]`나 `null`), 자세가 있으면 `poseSet`(`version: 1`, `sheet: "item.poses.png"`, 자세마다 `cell`, `grip`, `tip`, `angle`). `poseSet.madeFor`와 `combat`은 넣지 않습니다. 둘 다 게임이 정합니다.
- 자세가 있는 아이템은 `export.json.madeFor`에 `{ assetId, name }`을 적습니다. 들 캐릭터의 aixel 에셋 ID와 제작 이름입니다. 게임은 이 ID로 설치한 캐릭터 폴더를 찾아 `poseSet.madeFor`에 씁니다.
- `prop.json`(`PropJson`)은 game-workbench `prop.json` 그대로입니다: `footprint`, `tileSize`, `anchor`, `collision`, 있으면 `light`(`color`, `radius`, `at`)와 `exitFrame`. 위쪽 여유, 그림자, 시점은 aixel의 제작 설정이라 넣지 않습니다. game-workbench도 등록된 소품에서는 이 셋을 읽지 않습니다.
- `effect.json`(`EffectJson`)은 `sheet`만 담습니다: `file: "sheet.png"`, `frameWidth`, `frameHeight`, `frameCount`, `durations`(04 문서의 프레임 시간), `loop`, `anchor: { x, y }`. `display`는 픽셀이라 뺍니다. `id`, `name`, `description`, `style`, 스킬 연결은 게임이 정합니다.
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
3. **설치 기록과 복구:** 아이템과 소품은 지금 등록 기록(`.workbench-registration`, `source`, 설치 일지, `recoverAixelImports`)을 그대로 씁니다. 이펙트 폴더에는 지금 등록 기록이 없습니다. 그래서 같은 기록과 일지를 이펙트 폴더에도 두는 일이 가장 큽니다.
4. **셋 비교와 필드 병합:** 지난 설치, 지금 게임, 새 묶음을 견주는 규칙은 캐릭터와 같습니다. 필드 주인은 다음과 같습니다.
   - `item.json`: `size`, `grip`, `poseSet`(빼기 `madeFor`)는 aixel. `combat`, `poseSet.madeFor`는 게임.
   - `prop.json`: 모든 필드가 aixel. 게임이 소품 파일을 고친 적이 있으면 캐릭터 파일처럼 지킬지 바꿀지 묻습니다.
   - `effect.json`: `sheet`만 aixel. `version`, `id`, `name`, `description`, `style`, 그리고 여러 층 이펙트(`version: 2`)의 다른 층은 게임. 여러 층이면 `style`이 `sheet`이고 `file`이 `sheet.png`인 층의 `sheet`만 바꿉니다.
5. **들 캐릭터 찾기:** `export.json.madeFor.assetId`로 게임에 설치된 캐릭터를 찾아 `poseSet.madeFor`에 그 폴더 이름을 씁니다. 그 캐릭터가 게임에 없으면 설치를 막고 「자세를 만든 캐릭터 <이름>을 먼저 가져와 주세요」라고 적습니다.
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
| `src/renderer/library/` 종류 단추와 종류별 설정 칸(새 파일 `KindFields.tsx`), `src/renderer/stage/kinds/`(새 폴더: 아이템, 자세, 소품, 이펙트 칸) | core |
| `python/kinds.py`와 그 아래 모듈(`kinds_item.py`, `kinds_prop.py`, `kinds_poses.py`, `prop_geometry.py`), `python/stage.py`의 `place` 덧붙이기 | tools |
| `src/core/kinds/run.ts`(새 파일: 실행 폴더 쓰기, Python 부르기, 결과 받기), `src/core/kinds/effectChecks.ts`, 등록표의 `exportFiles`(`src/core/kinds/export.ts`) | tools |
| `src/core/exportBundle.ts`의 덧붙이기(캐릭터가 아니면 등록표의 `exportFiles`, `export.json.madeFor`, 자세 판 확인) | tools |
| `src/core/ai/finishTools.ts`, `src/core/ai/tools.ts` 등록 한 줄, `resources/stages/` 지침 다섯 개와 종류별 01 프롬프트 | tools |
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
