# M6b 약속: 재질, 타일셋, 벽 세트, 에셋 입력 연결

M6b의 세 조각(M6b-core, M6b-tools, M6b-gw)이 함께 지킬 약속입니다. 바꿀 일이 생기면 리드를 거쳐 조각들이 같이 고칩니다. M6a 약속(`m6a-kinds.md`)의 종류 등록표, 마무리 값 `finish`, 묶음 `kind`를 그대로 쓰고 넓힙니다.

타입 파일(모두 새 파일, M6a 파일은 건드리지 않음):

- `src/shared/tileKinds.ts`: 단계 이름, 종류별 설정, 마무리 값(`TileKindFinish`), 묶음 JSON 모양, 값 범위 검사, 02 캔버스, 까닭을 적고 확정할 수 있는 검사
- `src/shared/assetInputs.ts`: 에셋 입력 연결(받는 자리, 고른 것, 화면 값), 그림 세트(`PictureSet`), 넘기는 것(`AssetOutput`), 확정의 까닭(`ConfirmNote`)
- `src/core/kinds/tileRegistry.ts`: 등록표 항목(`TileKindEntry`), 요청 파일, 다른 에셋 입력 기록(`AssetInputRef`), 그림 방식의 새 연결부 둘(`MethodOutput`, `MethodGraph`)
- `src/core/kinds/tileFolder.ts`: 02 맞춤 방식(`TilePictureFit`), Python 실행 폴더에 오가는 JSON

근거는 기획 `plan.md`의 3절, 4-2, 4-5, 5-3, 5-4, 7절, 8절 M6b 줄과 `3d-structure.md` 8, 9절입니다. 옮겨 온 모양은 game-workbench의 다음 파일들입니다.

- 단계 지침과 도구: `tools/make/steps/05-material.md`, `05-tileset.md`, `05-wall.md`, `material_tile.py`, `material_geometry.py`, `tileset.py`, `tileset_edit.py`, `wall.py`, `kinds/wall.py`, `kinds/finalize.py`, `pixel.py`의 재질·타일셋·벽 갈래
- 설명: `docs/character-maker-architecture.md` 4-7, 4-8, 4-10절
- 종류 값: `app/src/shared/maker/material.ts`, `tileset.ts`, `tilesetRules.json`, `wall.ts`, `wallRules.json`, `kinds.ts`
- 게임 쪽: `app/src/main/assets/staticRegistration.ts`(세 종류 확인), `registrationOutput.ts`(설치 파일), `app/src/main/maker/mapAssetSources.ts`, `roomResources.ts`, `roomMaterialRevisions.ts`(방 편집이 읽는 곳)

`tools/make/material.py`는 팔레트 색을 재질별로 묶는 정리 도구라 이미 aixel `python/material.py`에 있습니다. 재질 종류와는 상관이 없습니다.

## 0. 정한 것 한눈에

- **세 종류 모두 캐릭터의 01–04를 거치고 05 마무리를 덧붙입니다.** 02의 맞춤 방식만 종류마다 다릅니다(재질 `tile`, 타일셋 `island`, 벽 세트 `wall`). 03은 팔레트 맞추기만 하고, 03과 04에 외곽선 검사가 없습니다.
- **05의 문서는 종류마다 모양이 다릅니다.** 재질은 변형마다 컷 하나, 타일셋은 타일마다 컷 하나, 벽 세트는 04 그림 그대로입니다. 어느 컷이 어느 타일인지는 `finish`가 정합니다.
- **에셋 입력 연결은 지금 판 기록에 얹습니다.** 다른 에셋의 판도 `InputRef`(에셋 ID, 단계, 판, 해시)로 적고, 「앞이 바뀜」과 「그대로 쓰기 / 새 판에서 다시」를 같은 규칙으로 씁니다. 바뀌는 곳은 셋입니다. 다른 에셋의 판은 그 에셋의 그림 방식으로 여는 `readAssetOutput`이 엽니다. 최신 판을 찾을 때 받는 자리를 함께 봅니다. 같은 에셋의 앞 판과 다른 에셋의 입력은 입력 열쇠 `inputKey`(단계 ID, `slot:<자리>`)로 구분합니다.
- **그림 세트는 그림 방식이 내는 결과 목록입니다.** 반투명 PNG 한 장도 방향 하나, 프레임 하나짜리 세트입니다. 새 그림 방식 「가져온 그림 세트」(`picture-set`)가 이것을 만들고, 픽셀 에셋의 01이 받습니다. M9의 3D 렌더도 같은 모양을 내므로 픽셀 코드는 출처를 모릅니다.
- **재질 05의 두 갈래:** game-workbench `material_tile.py`처럼 변형이 2–4장이고 02 견본이 있으면 견본에서 자르고, 장수를 못 채우면 실패로 멈춥니다. 변형이 1장이거나 견본이 없으면 무늬를 바꾼 초안에서 시작합니다(2-1, 2-4).
- **확정의 까닭:** game-workbench처럼 재질은 한 장 갈래의 이음새만, 타일셋은 이웃 경계만 실패하면 까닭(1–200자)을 적고 확정할 수 있습니다. 까닭은 문서가 아니라 판 파일(`VersionFile.confirmNote`)에 둡니다.
- **묶음 형식 판은 2 그대로입니다.** 파일 이름은 game-workbench가 이미 고정 이름으로 설치하는 그대로입니다(`tiles.png`, `walls.png` 등). 그래서 가져오기가 이름을 바꿀 필요가 없습니다.

## 1. 종류 등록

### 1-1. 넓히는 곳

M6a가 만든 길에 세 종류를 더합니다. 캐릭터 코드와 M6a 종류의 코드는 고치지 않습니다.

| 지금(M6a) | 넓히는 방법 | 맡는 조각 |
|---|---|---|
| `KIND_STAGES`(`registry.ts`)에 아이템, 소품, 이펙트만 있음 | 새 `src/core/kinds/tileStages.ts`의 `TILE_KIND_STAGES`에 세 항목을 두고, `stageGraph`와 `exportStageOf`(`src/core/stages/kinds.ts`)가 두 표를 함께 찾습니다. | core |
| `stageContext`가 M6a 단계 이름까지만 받음 | `TILE_KIND_STAGE_IDS`(`05-material`, `05-tileset`, `05-wall`)를 더합니다. | core |
| 01–04 실행이 `kind-request.json`의 `fit`을 `input.json`에 넣음 | 세 종류는 `fit`에 `tile`, `island`, `wall`을 넣고 `kindSpec`(`TileStageSpec`)을 함께 넣습니다(2-2). | tools |
| 스크립트 단계의 다시 요청이 스크립트를 다시 돌림 | `StageDef.redoRunner?: 'ai'`를 더합니다. 재질과 타일셋의 05는 처음 채우기가 스크립트이고, 다시 요청(이유만, 칠한 곳만)은 AI 실행입니다(5절). | core |
| 확정이 해시만 받음 | `confirmStage(target, seenHash, note?)`. 까닭을 받는 조건은 2-4절입니다. | core |
| 다른 에셋 입력을 `readPinned`가 거절함(「이 단계는 같은 에셋의 앞 판을 사용합니다」) | `readPinned`는 그대로 같은 에셋의 픽셀 판만 엽니다. 다른 에셋은 새 `readAssetOutput`이 엽니다(3-2). | core |
| 그림 방식이 단계를 정하지 못함 | `DrawingMethod.graph?`(`MethodGraph`)와 `DrawingMethod.output?`(`MethodOutput`)를 더합니다. 픽셀 방식은 `output`만 더하고 그래프는 지금처럼 종류가 정합니다. | core |
| `KIND_CARDS`의 재질, 타일셋, 벽 세트가 꺼져 있음 | 세 종류가 단계와 내보내기까지 되면 `closedWhy`를 `null`로 바꿉니다. 그 전에는 지금 까닭을 그대로 둡니다. | core |

### 1-2. M6a를 합친 뒤 넓힐 줄

지금 M6a-core와 M6a-tools가 같은 파일을 고치는 중이라, 아래 줄은 M6a를 합친 판에서 바꿉니다. 그때까지 M6b 코드는 이 문서의 새 타입을 씁니다.

- `src/shared/kinds.ts`: `KindSettings`에 `TileKindSettings`, `KindFinish`에 `TileKindFinish`, `KindPanel`에 `TileKindPanel`, `KindAssetJson.kind`에 `TileKind`, `KIND_STAGE_IDS`에 `TILE_KIND_STAGE_IDS`를 더합니다. `KIND_JUDGED_STAGES`에 세 05를, `KIND_DRAFT_FROM_INPUT`에 `05-material`과 `05-wall`을 더합니다.
- `src/core/kinds/registry.ts`: `KindEntry.kind`를 `Exclude<KindId, 'character'>`로, `PictureFit`에 `TilePictureFit`을 더합니다. `KindRequestFile`과 `TileKindRequestFile`을 하나로 합칩니다. 고른 입력은 요청 파일이 아니라 `asset-inputs.json`에 둡니다(3-1). 세 종류 모두 02를 쓰므로 `defaults`는 필수 그대로입니다. M6a 리뷰 10번의 「02 조건」은 이것으로 닫습니다.
- `src/core/kinds/folder.ts`: `KindPyMode`에 `TilePyMode`를 더하고 `python/kinds.py`가 두 모드 묶음을 받습니다.
- `src/core/stage.ts`: `VersionFile.confirmNote?: ConfirmNote`. `InputRef`는 바꾸지 않고, 다른 에셋 입력은 `AssetInputRef`(필드 `slot`, `pick` 덧붙임)로 같은 목록에 넣습니다. 판 파일을 읽는 코드가 입력 목록을 그대로 저장하므로 옛 판은 그대로 읽힙니다.
- `src/shared/stages.ts`: `StageDef.redoRunner`, `StageView.assetInputs?: AssetInputView[]`, `StageView.confirmReason?: { checks: string[] } | null`(까닭을 적으면 확정할 수 있을 때), `UpstreamChange.asset?: AssetUpstream`.
- `src/shared/stages.ts`의 `DesignCandidate.tool`에 `asset`(입력 에셋에서 온 시안)을, `DesignCandidate.assetInputs?: CandidateAssetInput[]`를 더합니다. `UpstreamChange.key: string`(입력 열쇠)을 더하고 `chooseUpstream(target, key, choice, pick?)`의 둘째 인자를 입력 열쇠로 읽습니다(같은 에셋 입력은 지금과 같은 단계 ID). `AixelStagesApi.addTileVariant`, `removeTileVariant`를 더합니다.
- `src/core/stages/state.ts`: 시안 기록 `CandidateRecord`에 `inputs`(`CandidateInputs`), 시안을 고를 때 그 입력을 작업본에 넣기, 앞이 바뀜과 고르기를 `inputKey`로 짝짓기, 01 시안 PNG 조건(`candidateAlphaRule`). `src/core/stages/runs.ts`의 실행 전 입력 확인도 `inputKey`로 짝짓습니다.
- `src/shared/kinds.ts`의 `RunScope`에 `durations: boolean`(컷 시간 도구를 여는지)을 더합니다. M6a의 지금 열쇠는 모두 `scope.cells`와 같은 값입니다.
- `createCharacter`의 요청에 `assetInputs?: AssetInputChoice[]`를 더합니다(캐릭터의 디자인 입력, 3-1).

### 1-3. 새 에셋의 설정 칸

| 종류 | 칸 | 프로필에서 오는 값 | 고를 수 있는 범위 |
|---|---|---|---|
| 재질 | 한 칸 크기, 시점, 반복 방향, 변형 수 | 한 칸 크기(프로필 `tileSize`의 가로와 세로가 같을 때), 시점 | 8–64px, 가로·세로·모두, 1–4종. 기본은 모두, 1종 |
| 타일셋 | 한 칸 크기, 시점, 경계 타일 수, 위 재질, 아래 재질 | 한 칸 크기, 시점 | 8–64px(쿼터뷰는 짝수), 16장이나 47장. 재질은 이 라이브러리의 재질 에셋을 고르거나 말로 설명(1–200자) |
| 벽 세트 | 한 칸 크기, 벽 높이, 조각 수, 견본 방에 세울 캐릭터 | 한 칸 크기 | 짝수 8–64px, 1–4칸, 6장이나 10장. 캐릭터는 고르지 않아도 됨 |

- 프로필이 없으면 한 칸은 16px, 시점은 옆모습입니다. 프로필의 `view`는 `side`와 `top`뿐이라 쿼터뷰는 손으로 고릅니다(M6a 소품과 같음).
- 벽 세트는 쿼터뷰와 위에서 봄(W93) 두 시점입니다. 쿼터뷰는 위 표대로 벽 높이 1–4칸과 조각 6장이나 10장이고, 위에서 봄은 `frontHeight` 1–2칸(기본 1)과 필수 12조각입니다(6절 「위에서 본 벽 세트」). 시점은 선택한 게임 프로필을 따릅니다. 옆모습 게임을 고르면 설정 칸에 까닭을 표시하고 만들기를 막습니다.
- 타일셋의 재질 목록에는 이 라이브러리에서 05가 확정된 재질 가운데 한 칸 크기가 같은 것만 나옵니다. 고르지 못하는 재질은 목록 아래에 이름과 까닭을 적습니다(「돌바닥: 한 칸 크기 32px라 고를 수 없습니다」).
- 타일셋 팔레트는 프로필 팔레트에 두 재질의 색을 더한 것입니다. 64색을 넘으면 만들지 않고 「재질 색을 더하면 71색입니다. 재질이나 게임 팔레트의 색을 줄여 주세요」라고 적습니다.
- 모든 픽셀 에셋(캐릭터 포함)의 새 에셋 칸에 「디자인 입력」 고르기를 더합니다(3-3). 고른 것은 종류와 상관없이 `asset-inputs.json`에 둡니다(3-1).

## 2. 단계 값

### 2-1. 종류별 그래프

세 종류 모두 아래 01–04 뒤에 05가 붙습니다. 01의 시안 고르기, 다시 요청, 검사, 앞이 바뀜은 캐릭터와 같습니다.

| 단계 | id | runner | inputs | editable | 비고 |
|---|---|---|---|---|---|
| 01 디자인 | `01-design` | ai | — (타일셋은 재질 입력 자리, 3절) | 아니오 | 재질: 빈 곳 없는 이음매 없는 무늬 견본. 타일셋: 경계 모양이 모두 있는 섬 견본 한 장. 벽 세트: 조각 틀 참조에 맞춘 조각 그림 |
| 02 픽셀 | `02-pixel` | script | 01 | 아니오 | 맞춤 방식은 2-2. 확정하면 03이 이어 돎 |
| 03 정리 | `03-clean` | script | 02 | 아니오 | 팔레트 맞추기만. 외곽선과 잡티 정리 없음 |
| 04 손질 | `04-touch` | human | 03 | 예 | |

재질:

| 단계 | id | runner | redoRunner | inputs | editable | kindPanel |
|---|---|---|---|---|---|---|
| 05 마무리 | `05-material` | script | ai | 04 | 예 | `material` |

- 단계를 열면 04 판으로 작업본을 만듭니다(컷 하나). 처음 실행(`material-start`)은 game-workbench `material_tile.py`의 두 갈래를 그대로 따르고, 어느 갈래인지 `finish.route`에 남깁니다.
  - **견본 갈래**(`swatch`): 변형이 2–4장이고 04 판에 02 견본 `swatch`가 있을 때입니다. 견본에서 나머지 변형을 잘라 컷 2…n으로 더하고, 컷 1은 04 그림 그대로입니다. 요청한 장수를 못 채우면 실패로 돌려주고 작업본은 컷 하나 그대로입니다. 막는 검사 `swatchVariants`가 「요청 3장 중 함께 쓸 수 있는 타일 2장 · 가장 나쁜 섞은 이음새 1.40 / 1.00」처럼 적습니다. 종류 칸은 「찾은 2장으로 만들기」(`material-start`를 `args.variants: 2`로 다시)를 보이고, 그림을 고치려면 04 손질로 돌아가라고 적습니다. 무늬를 바꾼 초안으로 채우지 않습니다.
  - **한 장 갈래**(`drafts`): 변형이 1장이거나 쓸 수 있는 견본이 없을 때입니다. 나머지 변형은 팔레트 안에서 무늬를 바꾼 초안(`make_variants`)으로 넣고, 사람이 편집기에서 고칩니다.
  - 변형 수는 05 문서의 컷 수입니다. 「찾은 2장으로 만들기」를 했으면 요청 설정보다 적고, 종류 칸에 「요청 3장 · 만든 2장」으로 보입니다.
- 02 견본은 02 문서의 참고 레이어 `swatch`로 둡니다. 참고 레이어라 그림 검사와 내보내기에 들어가지 않습니다. 넘기는 길은 아래와 같습니다(`CARRIED_REFERENCE_LAYERS`).
  - 02: `python/stage.py`가 견본이 타일 2×2칸 이상일 때만 결과 그림 옆에 `out/swatch.png`를 씁니다. 코어는 결과 그림으로 몸 레이어를 만들고, `swatch.png`를 blob에 넣어 참고 레이어 `swatch`로 붙입니다.
  - 03: 스크립트 결과를 받을 때 코어가 03이 쓴 02 판에서 참고 레이어 `swatch`를 같은 blob 그대로 새 문서에 붙입니다. 03 Python은 견본을 모릅니다.
  - 04: 03 판에서 작업본을 만들 때 문서를 이어받으므로 남습니다. 「처음부터 다시」도 고른 03 판에서 이어받고, AI 다시 요청은 작업본의 사본이라 남습니다. 칸 편집 도구는 참고 레이어를 고치지 못합니다.
  - 05: `material-start`는 04 확정 판의 `swatch`를 읽고, 그 blob 해시가 04 판의 입력을 따라 올라간 02 판의 `swatch`와 같은지 확인합니다. 다르면 「견본이 02 판과 다릅니다. 02부터 다시 해 주세요」로 멈춥니다.
- 사람은 편집기에서 컷마다 고치고, 고친 뒤 다시 검사(`RunTask` `check`, `material-check`)합니다.

타일셋:

| 단계 | id | runner | redoRunner | inputs | editable | kindPanel |
|---|---|---|---|---|---|---|
| 05 마무리 | `05-tileset` | script | ai | 04 | 예 | `tileset` |

- 작업본은 처음 실행(`tileset-start`)이 만듭니다. 캔버스는 한 타일 크기이고, 컷은 시트 순서의 타일(16장이나 47장), 47장의 아래 바탕, 재질별 변형입니다. 코어가 컷 ID를 만들어 `finish.tiles`, `finish.lower`, `finish.variants`에 넣습니다(M6a 06 자세와 같은 방식).
- 04의 섬 그림은 05 문서의 참고 레이어 `island`로 깝니다. 종류 칸이 섬을 조립해 보일 때 쓰지 않고, 편집기에서 견줄 때만 씁니다.
- 변형 비율(`finish.weights`)은 종류 칸에서 사람이 정하고 `setFinish`로 넣습니다. 처음 값은 game-workbench `tileset.py`의 기본 비율입니다.
- **변형 더하기:** 섬에서 찾은 변형이 0장이어도 사람이 종류 칸의 「위 변형 더하기」, 「아래 변형 더하기」로 컷을 더할 수 있습니다(`AixelStagesApi.addTileVariant(target, side, draftHash)`, game-workbench `TilesetVariantReview.tsx`의 0장 화면과 같은 일).
  - 코어가 그쪽 기본 타일(위는 꽉 찬 타일, 아래는 47장이면 `finish.lower`, 16장이면 타일 0)을 복사한 컷을 더합니다. `finish.variants`와 `finish.weights`(`default_variant_weights`로 다시 셈)도 같은 편집 묶음으로 고칩니다. 지우기는 `removeTileVariant`입니다.
  - 한쪽에 4장까지입니다(`TILESET_VARIANT_LIMIT`, `tilesetRules.json`의 `variants.limit`).
  - 더한 컷은 편집기에서 칠하거나, 「칠한 곳만 다시」나 「이유만 적고 다시」로 그 컷만 AI에게 맡깁니다(5절의 `cuts`).
  - `tileset-check`가 변형마다 투명 영역과 테두리 칸이 기본 타일과 같은지, 안쪽이 기본 타일과 충분히 다른지를 막는 검사로 봅니다(game-workbench `extra_tiles`가 손으로 그린 변형에 거는 조건).
- **섬 옆 변형 견본(47장):** game-workbench는 새 47장 타일셋마다 섬 오른쪽에 위 재질만 칠한 4×4칸 견본을 붙여 요청합니다(`spec.ts`의 `variantPatch: true`, `requests.ts`의 견본 문장). aixel도 47장이면 늘 붙입니다. 코어가 `TileStageSpec.tileset.variantPatch`와 `TilePySpec.tileset.variantPatch`를 47장이면 `true`, 16장이면 `false`로 넣습니다. 01 참조와 02 캔버스(`tilesetCanvas`)에 견본 자리가 들어가고, `tileset-start`가 위 재질 변형을 이 견본에서 찾습니다. 16장은 섬 안의 순수 타일에서 찾습니다.
- **타일 돌리기와 뒤집기:** game-workbench 타일 보기(`TilesetTileReview.tsx`)의 「시계 방향 90°」, 좌우·위아래 뒤집기 보정을 옮깁니다. 마스크가 틀린 타일을 고르면 종류 칸이 돌리거나 뒤집은 모습과 그때의 마스크 검사(`tileset-check`의 `maskTransforms`)를 미리 보여 주고, 적용하면 코어가 그 타일의 컷에 칸 편집 하나로 넣습니다(`AixelStagesApi.transformTile`, `TileTransform`). 칸을 정확히 옮기기만 해서 다시 뽑기가 없습니다. 쿼터뷰는 마름모라 돌리기 없이 뒤집기만 됩니다.

벽 세트:

| 단계 | id | runner | inputs | editable | kindPanel |
|---|---|---|---|---|---|
| 05 마무리 | `05-wall` | script | 04 | 아니오 | `wall` |

- 작업본은 04 판 그대로입니다. 실행(`wall`)이 높은 조각과 낮은 조각을 잘라 두 줄 그림을 `blobs/`에 넣고 `finish.pieces`에 적습니다. 이음 검사와 견본 방 그림을 남깁니다.
- 05에서는 칸을 고치지 않습니다. 이음이 어긋나면 game-workbench처럼 04 손질로 돌아가 고칩니다. 그래서 다시 요청은 스크립트를 다시 돌리는 것뿐이고 `redoRunner`가 없습니다.
- 견본 방에 세울 캐릭터는 그 캐릭터의 내보낼 단계 최신 확정 판을 읽습니다. 입력이 아니라 앞이 바뀜을 띄우지 않습니다. 고르지 않았으면 회색 사람 모양을 세웁니다.

- 위에서 본 「상자 안」 벽 세트(W95)는 같은 단계 그래프에서 01이 재질, 02가 규칙 합성을 맡습니다. 단계별 일과 검사는 [W95 약속](w95-box-wall.md)에 있습니다.

내보낼 단계는 세 종류 모두 자기 05입니다.

### 2-2. 02가 쓰는 기본값과 맞춤 방식

| 종류 | 캔버스 | `fit` | 02 변환 | 02–04의 자리 검사 |
|---|---|---|---|---|
| 재질 | 한 칸×한 칸(`materialCanvas`) | `tile` | 알려진 `(한 칸×2)²` 격자의 칸 대표색으로 견본을 되살립니다. 비율 오차 5%, 칸 일치율 85% 미만이면 `grid` 실패. 견본 안의 타일 창 가운데 이음새 점수가 가장 낮은 창을 고릅니다. 투명한 견본은 거절 | 크기, 팔레트, 빈 칸 없음 |
| 타일셋 | 섬 캔버스, 47장은 섬 옆 변형 견본까지(`tilesetCanvas`) | `island` | 투명 여백이나 한 색 테두리 안의 섬 견본을 찾아 섬 전체(47장은 견본 포함)를 되살립니다. 비율 오차 10%, 칸 일치율 85%. 쿼터뷰는 마름모 끝의 빠진 한 열을 메움 | 크기, 팔레트, 사각 시점은 빈 칸 없음, 쿼터뷰는 마름모 안만 불투명 |
| 벽 세트 | 조각 틀(`wallSlots`) | `wall` | 틀의 조각 자리마다 그림을 읽습니다(game-workbench `kinds/wall.py`의 `normalize`). 그려 넣은 회색 체커 배경은 거절 | 크기, 팔레트, 조각 윤곽 안팎의 투명 칸 |

- `characterHeight`는 세 종류 모두 캔버스 높이입니다. 화면에 보이지 않습니다.
- 팔레트는 요청의 `defaults.palette`(프로필 팔레트)에 02가 쓰는 01 판에 고정된 재질의 색을 더한 것입니다. 코어가 02 실행 때 01 판의 입력 기록에서 구해 `input.json`에 넣습니다. 그래서 01을 새 재질 판으로 다시 하면 02부터 새 색을 씁니다. 프로필 팔레트가 없으면 02가 시안에서 제안한 팔레트에 재질 색을 더합니다(64색 안).
- `personSize: true`입니다. 캔버스는 설정이 정하므로 02가 넓히지 않습니다.
- 01의 참조 그림: 타일셋은 game-workbench `tilesetReference`의 중립색 섬 참조(파랑이 위 재질, 회색이 아래 재질, 검정이 격자)와 고른 재질의 첫 타일입니다. 벽 세트는 조각 틀 참조입니다. 참조 그림은 코어가 만들어 01 실행에 붙입니다. 섬 참조를 만드는 코드는 game-workbench `tileset.ts`의 순수 함수라 TypeScript로 옮깁니다(tools).
- 규칙 표 `tilesetRules.json`과 `wallRules.json`은 aixel의 `resources/rules/`로 옮기고 TypeScript와 Python이 같은 파일을 읽습니다.

### 2-3. 마무리 값

`TileKindFinish`(`src/shared/tileKinds.ts`)입니다. M6a의 `finish`와 같이 픽셀 문서의 선택 필드이고, 바꾸면 `['finish']` 경로의 값 편집 하나가 됩니다.

- 재질: 변형 순서는 문서의 컷 순서입니다(컷 1이 변형 1). `swatch`는 05가 견본의 어디에서 각 변형을 잘랐는지입니다. 혼합 이음새 검사가 이 값을 봅니다.
- 타일셋: `tiles[i]`가 시트 번호 i의 컷입니다. 컷의 순서를 편집기에서 바꿔도 어느 타일인지는 이 값이 정합니다.
- 벽 세트: 두 줄 그림의 blob입니다. 05는 칸을 고치지 않으므로 그림과 어긋나지 않습니다. 그래도 확정할 때 코어가 `finish.pieces`를 만든 실행의 원본 해시가 지금 문서의 칸 해시와 같은지 봅니다.

### 2-4. 확정과 검사

- 04 확정본의 크기, 팔레트, 불투명이 틀리면 05는 「04 손질에서 고쳐 주세요」로 막습니다(M6a와 같음). 그림 주인은 04입니다.
- 재질: 두 갈래 모두 크기, 팔레트, 빈 칸 없음, 변형끼리 충분히 다름(테두리 뺀 안쪽 `max(4, ceil((한 칸−2)² × 0.015))`칸 이상에서 RGB 차이 8 이상)을 막는 검사로 봅니다. 이음새 점수는 1을 넘으면 실패, 0.8을 넘으면 알림입니다.
  - 견본 갈래: 반복 이음새(`selfSeams`)와 변형 쌍을 두 순서로 이어 붙인 섞은 이음새(`mixedSeams`)를 모두 통과해야 확정합니다. 까닭을 적고 넘길 수 없습니다. 가장자리는 변형마다 달라도 됩니다.
  - 한 장 갈래: 반복 축의 같은 쪽 가장자리가 모든 변형에서 같아야 합니다(`edges`, 막음). 이음새(`seams`)만 실패하면 까닭을 적고 확정할 수 있습니다.
  - 05는 변형마다 가로·세로의 이웃 픽셀 쌍에서 RGB가 다른 비율(가장자리 밀도)과 작은 무늬가 차지하는 비율을 잽니다. 변형 하나라도 `resources/rules/materialPattern.json`의 상한인 50%와 12.5% 중 하나를 넘으면 「무늬가 촘촘함」을 표시합니다.
  - 작은 무늬의 크기는 가로나 세로 방향에서 양쪽이 다른 색으로 둘러싸인 같은 색 구간의 길이로 잽니다. 요청문과 검사 모두 한 칸 길이의 1/4을 올림한 값을 최소 크기로 씁니다(16·32·64px에서 4·8·16px). 그보다 짧은 구간의 픽셀은 양쪽 방향에 잡혀도 한 번만 셉니다. 12.5%까지 허용해 고립된 작은 장식과 반복되는 잔무늬를 구분합니다.
  - W94 목표 벽 면의 가장자리 밀도는 40.4%였습니다. 50% 상한은 그보다 조금 더 잔 무늬도 허용합니다. 64px의 2px 교차 무늬는 밀도가 50% 미만이라도 작은 무늬 비율이 상한을 넘습니다.
  - 상자 안 벽 세트의 「재질」은 고른 05 확정판을 벽의 한 칸 크기와 시점, 변형 수에 맞춰 합성에 쓰는 띠로 읽고 같은 기준을 적용합니다. 「굵은 무늬로 다시 요청」은 05와 벽 재질 선택란에서 칠한 곳을 다시 그리는 요청에 이유를 채웁니다. 안내가 떠도 재질을 확정하거나 벽 세트를 만들 수 있습니다.
- 타일셋: 크기, 투명 칸, 팔레트, 마스크(재질 색으로 꼭짓점과 변을 위아래로 나눔, 한 영역이라도 40% 넘게 틀리면 실패), 이웃(실제로 붙을 수 있는 쌍 16장 128쌍, 47장 392쌍, 한 칸이라도 다르면 실패)을 봅니다.
- 벽 세트: 크기, 팔레트, 윤곽, 이음(색이나 줄눈 차이, 모서리 윗면의 어두운 네모)이 모두 통과해야 확정합니다.
- **까닭을 적고 확정:** 막는 검사 가운데 실패한 것이 `REASON_CONFIRMABLE_CHECKS`(재질 `seams`, 타일셋 `neighbours`)뿐이면(재질 `seams`는 한 장 갈래에만 있는 검사입니다) `StageView.confirmReason`이 그 검사들을 알려 줍니다. 화면은 확정 단추 옆에 까닭 칸을 보이고(「이음새 실패가 있습니다. 그대로 확정하려면 까닭을 적어 주세요」), 비어 있으면 단추를 끄고 옆에 그 까닭을 씁니다. 코어는 앞뒤 공백을 뺀 1–200자 까닭과, 그 판에서 실패한 검사 목록이 `note.checks`와 같은지 확인한 뒤 확정합니다. 다른 검사가 실패하면 까닭이 있어도 거절합니다.
- 까닭은 판 파일에만 남고 문서 해시에 들어가지 않습니다. 까닭은 그림이 아니라 확정에 붙는 말이고, 문서에 두면 까닭을 적을 때마다 해시가 바뀌어 검사를 다시 돌려야 하기 때문입니다. 판 목록에 「까닭 적고 확정: …」로 보입니다.

## 3. 에셋 입력 연결

### 3-1. 받는 자리

받는 자리(`AssetInputSlot`)는 코어의 `assetInputSlots(asset)`가 냅니다. 모든 픽셀 에셋에는 디자인 입력을 골랐을 때 `design` 자리가 있고, 타일셋에는 등록표 항목의 `assetInputs(request)`가 `upper`, `lower`를 더합니다. 새 에셋에서 고른 에셋은 종류와 상관없이 `assets/<assetId>/asset-inputs.json`(`AssetInputsFile`)에 둡니다. 캐릭터의 `character-request.json`과 종류의 `kind-request.json`에는 두지 않습니다. 그래서 앱을 다시 연 뒤 캐릭터 01에 처음 들어가도 이 파일로 디자인 입력 시안을 넣습니다.

| 자리 | 받는 단계 | 모양 | 원본 종류 | 언제 |
|---|---|---|---|---|
| `upper`, `lower` | 타일셋 01 | `picture` | 재질 | 그쪽 재질을 에셋으로 골랐을 때(필수) |
| `design` | 모든 픽셀 에셋의 01 | `picture-set` | 아무 종류 | 새 에셋에서 디자인 입력을 골랐을 때(선택) |

원본이 내는 것(`AssetOutput`)은 원본 그림 방식의 `output(doc)`이 만듭니다.

- 픽셀 방식: `picture`. 첫 컷의 본체 그림과 팔레트입니다. 재질이면 변형 1이 첫 타일입니다.
- 가져온 그림 세트 방식: `picture-set`(3-3).
- 3D(M9): 렌더 판의 `picture-set`.

### 3-2. 판 고정과 앞이 바뀜

- **고정:** 새 에셋에서 원본을 고를 때 화면이 보여 준 판(원본의 내보낼 단계 최신 확정 판)을 `AssetInputChoice.version`에 적습니다. 그림 세트의 `pick`(방향, 프레임 순번, 시간)은 이 판에서 고른 것입니다. 받는 단계가 원본을 처음 쓸 때(타일셋 01의 첫 시안 요청, 디자인 입력의 첫 시안)는 최신 판이 아니라 이 판을 `AssetInputRef`로 작업본의 `inputs`에 적습니다. 그사이 원본에 새 판이 생겼으면 처음 열 때부터 앞이 바뀜이 뜹니다. 그 단계를 확정하면 판 파일의 `inputs`에도 남습니다. 확정된 판이 없는 원본은 고를 수 없습니다.
- **열기:** 다른 에셋의 판은 `readPinned`가 아니라 `readAssetOutput(root, ref)`(`ReadAssetOutput`)가 엽니다. `readPinned`는 지금처럼 같은 에셋의 픽셀 판만 엽니다. `readAssetOutput`은 같은 라이브러리에서 원본 에셋을 열고, 원본의 그림 방식(`meta.method`)으로 판 파일을 읽어 해시를 확인한 뒤 그 방식의 `output(doc, 원본 문맥)`을 돌려줍니다. 그래서 그림 세트 판을 픽셀 문서로 읽는 일이 없습니다. 다른 라이브러리의 에셋은 고를 수 없습니다. 판은 지우지 않으므로 원본에 새 판이 생겨도 예전 입력으로 계속 열립니다.
- **PNG 주인:** `AssetOutput`의 blob 해시는 원본 에셋의 `blobs/`에 있습니다. 받는 에셋이 그 그림을 시안이나 문서에 넣을 때(디자인 입력 시안, 타일셋 01의 재질 첫 타일 참조, 07 참고 그림)는 PNG를 자기 `blobs/`에 복사하고 자기 해시를 씁니다. 그래서 원본이 지워져도 받는 에셋의 작업본, 시안, 확정 판은 그대로 열립니다.
- **시안마다 입력 판:** 01 시안은 만들어질 때의 입력을 기록합니다(`CandidateRecord.inputs`, `CandidateInputs`). 실행이 그린 시안은 그 실행이 고정한 입력, 디자인 입력 시안은 그 `AssetInputRef`, 손으로 넣은 시안은 그때 작업본의 입력입니다. 시안을 고르면 코어가 시안과 그 시안의 입력을 함께 작업본에 넣습니다(`DraftOrigin.inputs`). 그래서 v1 재질로 받은 시안을 v2로 다시 요청한 뒤에 골라도 01은 v1을 입력으로 확정하고, 02 팔레트와 05 마스크 검사는 v1 재질을 읽습니다. 입력 기록이 없는 옛 시안은 빈 목록입니다. 단계 화면은 시안 아래에 「위 재질 돌바닥 v1」처럼 보입니다(`DesignCandidate.assetInputs`).
- **앞이 바뀜:** 최신 입력을 찾을 때(`newestInputs`) 같은 에셋의 앞 단계와 함께 받는 자리의 원본 최신 확정 판을 봅니다. 고정한 판보다 새 판이 있으면 `upstream-changed`입니다. 캔버스가 달라 칸을 견주지 않고 `UpstreamChange.asset.text`에 「재질 「돌바닥」 v3 → v4」를 씁니다.
- **고르기:** 「그대로 쓰기」(`keep`)와 「새 판에서 다시」(`restart`)는 M2와 같습니다. 01에서 「새 판에서 다시」는 새 입력으로 시안을 요청하는 것입니다. 있던 시안은 남습니다.
- **입력 열쇠:** 앞이 바뀜, 「그대로 쓰기」와 「새 판에서 다시」, 다음 실행의 입력 고르기, 실행 전 확인은 모두 `inputKey(input)`로 짝을 찾습니다. 같은 에셋의 입력은 단계 ID, 다른 에셋의 입력은 `slot:<자리>`입니다. 그래서 타일셋의 위와 아래가 같은 재질이어도 따로 알리고 따로 고릅니다. `UpstreamChange.key`가 이 값이고, `chooseUpstream`의 둘째 인자도 이 값입니다.
- **그림 세트의 새 판:** 그림 세트 자리의 「새 판에서 다시」는 고른 방향과 프레임 순번이 새 판에도 있는지 먼저 봅니다. 있으면 시간을 새 판에서 다시 읽어 `pick`을 고칩니다. 없으면 실행을 막고 「새 판에 se 3번째 컷이 없습니다. 방향과 컷을 다시 골라 주세요」를 적습니다. 화면은 새 판에서 다시 고르게 하고, 고른 것을 `chooseUpstream(target, key, 'restart', pick)`으로 보냅니다.
- **원본이 없을 때:** 원본 에셋을 찾을 수 없으면 `AssetInputView.problem`에 「입력 에셋 「돌바닥」을 찾을 수 없습니다」를 쓰고, 그 입력이 필요한 실행을 막습니다. 이미 확정한 판은 그대로 열립니다.
- **돌고 도는 입력 막기:** 자기 자신, 또는 입력을 따라가다 자기에게 돌아오는 에셋은 고를 수 없습니다.
- **뒤 단계가 원본을 쓰는 법:** 02 팔레트, 05 마스크 검사처럼 뒤 단계가 원본을 읽을 때는 자기 판의 입력을 따라 01 판까지 올라가 거기 고정된 판을 씁니다(`pinnedAssetInputs(asset, version)`). 그래서 01을 다시 하지 않는 한 뒤 단계는 같은 재질 판을 봅니다.

### 3-3. 그림 세트와 「가져온 그림 세트」 방식

`PictureSet`(`src/shared/assetInputs.ts`)은 3d-structure.md 8절의 결과 목록입니다. 시점, 기준 방향, 방향마다 프레임(PNG blob, 재생 시간, 찍은 시각), 캔버스 크기, 기준점, 반복 여부를 담습니다. 한 세트의 프레임은 모두 캔버스와 기준점이 같습니다.

새 그림 방식 `picture-set`(「가져온 그림 세트」)을 더합니다.

- 문서는 `PictureSet` 그대로입니다. 팔레트와 투명도 규칙이 없어 반투명 PNG도 그대로 담습니다.
- 그래프는 방식이 정합니다(`MethodGraph`): 단계 하나 `01-import`(runner human, 편집 없음). 사람이 그림을 넣고 확정합니다. 새 그림을 넣으면 새 판이 됩니다.
- 넣는 길: 새 에셋 화면의 그림 방식 「가져온 그림 세트」와 CLI `aixel import-set <폴더나 PNG>`. 폴더면 `set.json`(`PictureSetFile`)과 PNG를 읽고, PNG 한 장이면 방향 `single`, 프레임 하나, 100ms입니다.
- 확정을 막는 검사: 필요한 방향과 프레임 수, 방향 중복, PNG 크기가 모두 같음, 빈 컷, 재생 시간 20–60000ms. 3D 렌더 판의 검사와 같은 항목입니다.
- 종류(`meta.kind`)는 그 세트가 그린 것(캐릭터, 소품 등)입니다. 게임에 보내지 않습니다. 라이브러리 목록에는 「가져온 그림 세트 · 4방향 · 3컷」으로 보이고 보내기 단추는 꺼 두고 옆에 「그림 세트는 다른 에셋의 입력으로만 씁니다」를 씁니다.

### 3-4. 받는 쪽: 방향과 재생 시간

픽셀 에셋의 새 에셋 칸에서 디자인 입력으로 그림 세트 에셋을 고르면, 받는 에셋이 무엇을 쓸지(`PictureSetPick`)도 고릅니다.

- `design`: 01이 시작할 그림. 기준 방향의 프레임 하나입니다. 01 단계를 처음 열면 코어가 이 그림을 시안으로 넣습니다(`tool: 'asset'`, 설명 「그림 세트 「기사 렌더」 v2 · se · 1번째 컷」). 02는 지금처럼 알파 128을 기준으로 불투명을 나눕니다. 픽셀 코드는 그림이 어디서 왔는지 모릅니다.
- **시안 PNG 조건:** 지금 01은 완전히 투명한 칸이 하나 이상 있는 시안만 받습니다. M6b부터는 받는 종류와 출처로 정합니다(`candidateAlphaRule`). 캐릭터, 아이템, 소품, 이펙트가 그린 시안은 지금처럼 투명한 배경이 있어야 합니다. 디자인 입력에서 온 시안(`tool: 'asset'`)과 재질, 타일셋, 벽 세트의 시안은 알파 128 이상인 칸이 하나 이상이면 받습니다. 시안 PNG는 그대로 두고, 불투명을 나누는 일은 02가 합니다(재질은 투명한 견본을 02가 거절). 벽 세트는 game-workbench처럼 불투명한 단색 `#FA00FA` 바탕에 그리고(`01-wall.md`), 02(`kinds_wall.normalize`)가 그 바탕을 투명으로 바꿉니다(M6b 고침, 실제 확인에서 Claude가 지시서대로 그린 자홍 바탕 시안을 01이 거절함).
- `directions`: 받는 에셋이 뒤에서 쓸 방향과 프레임, 프레임마다 재생 시간. 시간은 세트에서 복사해 둡니다.
- 고른 것은 01의 `AssetInputRef.pick`에 판과 함께 남고, 단계 화면의 `assetInputs`에 보입니다(「se 1·2·3컷 · 100, 120, 80ms · 반복」).
- 동작 요청 화면은 받는 에셋에 디자인 입력이 있으면 「그림 세트의 컷 시간 쓰기」를 보입니다. 누르면 고른 방향의 프레임 수와 시간으로 동작 계획의 줄(`DrawFramesInput.rows`의 `durationMs`)을 채웁니다. 07 방향 단계는 고른 다른 방향 그림을 참고 그림으로 붙입니다(M5를 합친 뒤).

### 3-5. 입력 연결 시험 (기획 8절 M6b, 3d-structure.md 9절)

1. 반투명 PNG 한 장(알파 0인 칸 없이 가장자리 64, 본체 255)을 `aixel import-set`으로 넣고 확정합니다. 그 세트를 디자인 입력으로 고른 새 캐릭터의 01에 시안이 생기고, 02가 통과합니다. 픽셀 방식 파일(`src/core/methods/pixel/`, `python/stage.py`의 캐릭터 갈래)은 이 시험을 위해 바꾸지 않습니다.
2. 4방향 × 3프레임 세트(시간 100, 120, 80ms)를 넣고, 받는 에셋에서 `se`와 3프레임을 고릅니다. 01 판의 `pick`과 단계 화면의 `assetInputs`, 동작 요청에서 채운 계획 줄의 시간이 세트와 같은지 봅니다.
3. 원본 세트에 새 판을 확정한 뒤 받는 에셋을 다시 열면 01에 「앞이 바뀜」이 뜨고, 「그대로 쓰기」 뒤에도 예전 입력으로 열립니다.
4. 재질 → 타일셋: 재질을 고른 타일셋을 만들고, 재질 05에 새 판을 확정하면 타일셋 01에 앞이 바뀜이 뜹니다. 「새 판에서 다시」 뒤의 02 팔레트에 새 재질 색이 들어갑니다.
5. 시안별 입력: 재질 v1로 타일셋 01 시안을 받고, 재질 v2를 확정한 뒤 「새 판에서 다시」로 시안을 더 받습니다. v1 시안을 골라 01을 확정하면 01 판의 입력이 v1이고, 02 팔레트가 v1 재질 색을 씁니다.
6. 위아래 재질: 위와 아래에 다른 재질을 고른 타일셋과 같은 재질을 고른 타일셋에서, 한쪽 재질만 새 판을 내면 그 자리만 앞이 바뀜이 뜨고, 한쪽의 「그대로 쓰기」가 다른 쪽 선택을 바꾸지 않습니다.
7. 디자인 입력 판: 그림 세트 v1에서 컷을 고른 뒤 v2를 확정하고 받는 에셋을 처음 열면, 01 시안은 v1 컷이고 앞이 바뀜이 뜹니다. v2에 고른 컷이 없으면 「새 판에서 다시」가 다시 고르기를 요구합니다.
8. 디자인 입력을 고른 캐릭터를 만들고 앱을 다시 연 뒤 01에 처음 들어가도 시안이 생깁니다.

## 4. Python 경계

02–04는 `python/stage.py`, 05는 `python/kinds.py <폴더>`입니다. 폴더 모양과 필드는 `src/core/kinds/tileFolder.ts`에 있습니다.

| mode | 입력 | 결과(`out/`) | 옮겨 올 곳 |
|---|---|---|---|
| 02–04 `fit: tile` | 시안, `kindSpec.material` | 한 타일, 견본이 타일 2×2칸 이상이면 `out/swatch.png`(코어가 참고 레이어 `swatch`로 넣음, 2-1), 검사 | `pixel.py`의 `material_grid`와 재질 갈래 |
| 02–04 `fit: island` | 시안, `kindSpec.tileset` | 섬 그림, 검사 | `pixel.py`의 `tileset_grid`, `inspect_tileset_diamond`, `tileset_geometry.py` |
| 02–04 `fit: wall` | 시안, `kindSpec.wall` | 조각 틀 그림, 검사 | `kinds/wall.py`의 `normalize`, `picture_checks`, `wall_geometry.py` |
| `material-start` | `picture.png`, `swatch.png`, `args.variants` | 견본 갈래: `tiles/<n>.png`와 자른 자리, 장수를 못 채우면 실패와 `swatchVariants` 검사. 한 장 갈래: 무늬를 바꾼 초안 | `material_tile.py`의 견본 자르기와 `make_variants` |
| `material-check` | `tiles/<n>.png`, `args.swatch` | `checks.json`, `result.material`, `review/tiled-3x3-4x.png` 등 | `material_tile.py`의 검사, `material_geometry.py` |
| `tileset-start` | `picture.png`, `materials/<side>.png` | `sheet/<번호>.png`, `sheet/lower.png`, `variants/`, 고친 칸 수 | `tileset.py`의 첫 실행(자르기, 경계 맞추기, 변형 찾기) |
| `tileset-check` | `island.png`, `sheet/`, `variants/`, `materials/`, `args.weights` | `checks.json`, `result.tileset`, `review/island.png`, `review/harmonized.png` | `tileset.py`의 검사 |
| `wall` | `picture.png`, `actor.png` | `walls.png`, `walls-low.png`, `checks.json`, `result.wall.seams`, `review/room.png` | `wall.py`, `kinds/wall.py` |

- `in.json.spec`은 game-workbench `spec.json`의 필드 이름(`kind`, `material`, `tileset`, `wall`, `criteria.palette.colors`)을 씁니다.
- `checks.json`과 `result.failure`는 M6a와 같은 모양입니다.
- **마스크 색(`tileset-check`):** game-workbench `material_colours`처럼 두 출처를 합칩니다. 04 확정 섬(`island.png`)의 순수 위 타일과 순수 아래 타일 안쪽에서 색 분포를 구하고, 재질 에셋으로 고른 쪽은 그 재질 첫 타일(`materials/<side>.png`)의 색 가운데 섬에 없는 색을 더합니다. 말로 고른 쪽은 `materials/` 파일이 없어 섬의 색만 씁니다.
- 쓰지 않는 것: Aseprite 저장과 왕복 검사, `status.py`의 상태와 시도 보관(`_attempt-<n>/`), `edits.json`의 고칠 곳 표시, `tile-patches.json`, `--save-weights`. 표시와 칸 고치기는 편집기와 AI 실행이 맡고, 비율은 `finish.weights`가 맡습니다. `tileset_edit.py`의 회전과 뒤집기는 코어의 칸 편집으로 옮기고(2-1), 미리 보기의 마스크 검사만 `tileset-check`가 합니다.
- 벽 세트의 견본 방은 game-workbench에서 게임에 등록된 캐릭터를 세웠습니다. aixel은 설정의 캐릭터 그림(`actor.png`)을 쓰고, 없으면 회색 사람 모양을 그립니다.

## 5. AI 실행과 열쇠 범위

M6a의 `RunScope`를 그대로 씁니다. 세 종류에는 `finish_set`을 쓰는 AI 실행이 없습니다. 타일 묶음(`finish.tiles`)과 변형 비율은 사람이 정합니다.

| 실행 | 권한 | 칸 편집 | `finish_set` |
|---|---|---|---|
| 01 디자인(세 종류) | 지금 규칙 | — | — |
| 05 재질 다시 요청(칠한 곳만) | `edit` | 모든 변형에서 같은 위치의 보호되지 않은 칸 | 못 함 |
| 05 타일셋 다시 요청 | `edit` | 칠한 칸이 든 타일의 컷만(`cuts`) | 못 함 |
| 05 검토(`RunTask` `check`) | `read` | 못 함 | 못 함 |
| 05 벽 세트 | 스크립트라 열쇠 없음 | — | — |

- 두 05의 다시 요청 열쇠는 칸 편집만 엽니다. 컷 시간 도구(`pixel_set_durations`)는 도구 목록에서 빼고, 불러도 문서를 바꾸지 않고 거절합니다(`RunScope.durations: false`, 1-2). 재질과 타일셋의 컷은 시간이 없는 타일이기 때문입니다.
- 재질은 「칠한 곳만 다시」로 요청합니다. AI는 모든 변형에서 칠한 위치를 받고 이음새와 줄눈을 보호합니다. 타일셋은 화면에서 고른 타일의 칠한 칸을 요청에 담습니다. game-workbench의 `fix.tiles`에 해당합니다.
- 단계 지침은 `resources/stages/05-material.md`, `05-tileset.md`, `05-wall.md`에 game-workbench 지침을 옮겨 씁니다. Aseprite, `status.py`, `edits.json` 이야기는 뺍니다. AI는 고친 뒤 다시 검사하고 멈춥니다. 까닭을 대신 적거나 확정하지 않습니다.
- 종류별 01 프롬프트는 game-workbench `requests.ts`의 재질, 타일셋, 벽 문장을 옮깁니다(뼈대, 자세, 의상 지시 없음).

## 6. 내보내기 묶음

판은 2 그대로이고 `export.json.kind`가 종류를 알립니다. 다른 필드는 M6a와 같습니다(`motions` 빈 객체, `rig`는 리그 없음).

| 종류 | 파일 | 만드는 법 |
|---|---|---|
| 재질 | `asset.json`, `tiles.png`, `material.json` | `tiles.png`는 05 확정본의 컷을 순서대로 가로로 이음(한 칸×변형 수, 한 칸). 변형 수는 05 확정본의 컷 수 |
| 타일셋 | `asset.json`, `tiles.png`, `lower.png`, `tileset.json`, 변형이 있으면 `variants.png` | `tiles.png`는 `finish.tiles` 순서로 8열 시트, 쓰지 않는 마지막 칸은 투명. `lower.png`는 47장이면 `finish.lower`, 16장이면 타일 0. `variants.png`는 위 변형 다음 아래 변형을 가로 한 줄로(game-workbench `validateTilesetVariants`의 크기를 지킴) |
| 벽 세트 | `asset.json`, `walls.png`, `walls-low.png`, `wall.json` | 두 PNG는 `finish.pieces`의 blob. `wall.json`은 설정과 `wallRules.json`으로 만듦 |

- `asset.json`(`TileKindAssetJson`)은 `version: 1`, `kind`, 제작 팔레트만 담습니다. 동작(`tiles`, `lower`, `walls`, `walls-low`)은 게임이 씁니다.
- `material.json`(`MaterialJson`)과 `tileset.json`(`TilesetJson`)의 검사 값(이음새 점수, 이웃 차이, 쌍 수)은 확정 판 문서 해시의 검사 결과(`checks/<해시>.json`)에서 읽습니다. 없으면 그 판으로 `material-check`나 `tileset-check`를 다시 돌려 얻습니다. 같은 그림이면 같은 값이 나옵니다.
- 타일셋은 `export.json.materials`(`TilesetExportFields`)에 위아래 재질을 적습니다. 재질 에셋이면 aixel 에셋 ID와 제작 이름, 말이면 그 설명입니다. 게임이 방의 지형을 합칠 때 같은 재질을 알아보는 데 씁니다(7절 3).
- `.aseprite`, 검토 그림, 02 견본, 05 실행 기록은 넣지 않습니다.
- 묶음 규격 문서(game-workbench `export-bundle-spec.md`)의 종류별 절은 M6b-tools가 이 절대로 더해 씁니다.
- **위에서 본 벽 세트 (W93):** 위에서 본 게임의 벽 세트는 `walls.png`와 `wall.json`(`version: 2`, `view: "top-down"`, `frontHeight`, 조각마다 `flipX`)을 보냅니다. 기준은 game-workbench `docs/design/ai-asset-tool/export-bundle-spec.md`의 「위에서 본 벽 세트 (W93)」입니다. 조각 이름과 순서, 필수 12개, 뒤집기 짝, 모서리·T자 표는 `resources/rules/topWallRules.json`이며 game-workbench `app/src/shared/maker/topWallRules.json`과 같은 내용입니다. `frontHeight`는 조각 그림의 세로 칸 수(윗면 포함)이고, 칸 위로 솟은 부분에 그릴 수 있는 role은 같은 파일의 `raised` 목록입니다. 쿼터뷰 벽 세트의 `wall.json` `version: 1`과 두 PNG는 바이트까지 그대로 둡니다.
- **문틀 소품 (W93):** 소품 `prop.json`의 `exitFrame: true`에 선택 필드 `exitSide`(`up`·`down`·`side`), `exitState`(`closed`·`open`·`locked`), `exitSet`(한 벌 이름)을 셋 모두 넣거나 모두 뺍니다. 기준은 같은 문서의 소품 절입니다.

## 7. 게임 쪽(M6b-gw)

M6a-gw가 아이템, 소품, 이펙트에 만든 길을 넓힙니다. 세 종류를 받으려면 아래가 필요합니다.

1. **묶음 읽기:** `kind`가 `material`, `tileset`, `wall`인 v2 묶음을 받습니다. 종류별 파일 목록이 `files`와 정확히 같아야 합니다. 확인은 묶음의 PNG와 JSON끼리만 합니다. 지금 확인 함수는 제작 설정(`spec`)을 받으므로, 설정을 JSON에서 만들어 넘깁니다.
   - 재질: `readMaterialOutput(material.json, { tileSize, repeat, variants })`와 `tiles.png` 크기(한 칸×변형 수, 한 칸)
   - 타일셋: `readTilesetOutput(tileset.json, { layout, tileSize, view, ... })`, `tiles.png`와 `lower.png` 크기, `variants`가 있으면 `validateTilesetVariants`
   - 벽 세트: `wallOutputSizes(wall.json, { view, tileSize, height: high.height / tileSize, layout: columns })`와 두 PNG 크기
2. **설치 자리와 이름:** 아이템과 소품처럼 캐릭터 폴더 아래 `aixel_<…>` 폴더에 설치합니다. 파일 이름은 묶음 그대로입니다. `asset.json`은 게임이 씁니다: `kind`, `displayName`, 동작(재질 `tiles`, 타일셋 `tiles`와 `lower`, 벽 세트 `walls`와 `walls-low`의 프레임 크기, 지금 등록기의 `generatedMotions`와 같음), 제작 팔레트.
3. **방 편집이 읽는 곳:** 지금 지도 자원 목록(`mapAssetSources.ts`, `roomResources.ts`)은 타일셋과 벽 세트를 제작 폴더(`art/make/<이름>`의 `spec.json`, `status.json`)에서 읽습니다. aixel에서 온 에셋은 제작 폴더가 없으므로 설치 폴더의 `tileset.json`, `wall.json`과 등록 기록에서 읽게 합니다. 재질은 이미 설치 폴더의 `material.json`을 읽습니다.
   - 타일셋의 위아래 재질 정체는 aixel 재질에서 온 것만 `aixel:<libraryId>/<assetId>`로 합니다. 같은 라이브러리의 재질은 설치 여부나 폴더 이름과 상관없이 같은 지형으로 합쳐집니다. 게임에 원래 있던 지형 ID(`asset:<이름>`, `words:<설명>`)는 그대로 두고, 방 편집은 두 형식을 모두 받습니다. 등록 기록에 `export.json.materials`를 남겨 다음 가져오기와 목록이 씁니다.
   - 방의 「재질이 바뀜」(`roomMaterialRevisions.ts`)은 설치 폴더 파일의 해시를 보므로 새 판을 가져오면 그대로 뜹니다. 시험으로 확인합니다.
4. **설치 기록과 복구:** 아이템, 소품과 같이 지금 등록 기록(`.workbench-registration`, `source`, 설치 일지, `recoverAixelImports`)을 씁니다.
5. **셋 비교와 필드 병합:** 세 종류의 파일은 모두 aixel 것입니다. 게임에서 고친 파일이 있으면 캐릭터 파일처럼 지킬지 바꿀지 묻습니다. 벽 세트의 두 PNG는 지금 등록기처럼 짝으로 지키거나 바꿉니다(한쪽만 바꾸지 않음).
   - **고른 뒤 최종 조합 검사:** 파일마다 고른 뒤, 실제로 게임 폴더에 남을 조합(지킨 게임 파일과 받을 묶음 파일)을 1번의 확인 함수로 다시 봅니다. 게임 등록기의 마지막 확인(`staticRegistration.ts`의 지킨 PNG 크기와 설정 대조, `variants.png` 확인)과 같은 일입니다. 맞지 않으면 설치 일지를 쓰기 전에 멈추고 「게임에서 지킨 `variants.png`(2장)와 새 `tileset.json`(3장)이 맞지 않습니다. 둘을 같이 지키거나 같이 바꿔 주세요」처럼 파일 이름을 적습니다. 게임이 쓰는 `asset.json`의 동작 프레임 크기도 최종 PNG에서 정하고 같이 확인합니다.
   - **예전 묶음에만 있던 파일:** 새 묶음에 없는 선택 파일(지금은 타일셋의 `variants.png`)은 최종 `tileset.json`이 정합니다. 최종 `tileset.json`에 `variants`가 없으면 aixel이 설치했던 `variants.png`를 다른 바꾸는 파일처럼 원본 보관 뒤 지웁니다. 게임에서 고친 `variants.png`이면 지킬지 지울지 묻고, 지키려면 `tileset.json`도 지켜야 합니다(위 조합 검사).
6. **화면 글:** 가져오기 화면의 묶음 요약을 종류별로 씁니다: 「재질 16px · 모두 반복 · 변형 3」, 「타일셋 47장 · 16px · 탑다운 · 위 돌바닥, 아래 물」, 「벽 세트 쿼터뷰 · 높이 2칸 · 조각 6」.
7. **목록:** `scan.ts`가 설치한 재질, 타일셋, 벽 세트에도 `source`를 읽어 「aixel에서 관리」를 보입니다.
8. **옛 편집본:** 설치 폴더에 예전 `tiles.aseprite`나 `walls.aseprite`가 있으면 남겨 두고 쓰지 않습니다(M5-gw의 옛 `06-parts`와 같은 결정). 가져오기 계획에 「예전 편집본은 남기고 쓰지 않습니다」를 적습니다.

## 8. 조각 나누기

| 파일 | 맡는 조각 |
|---|---|
| `src/core/kinds/tileStages.ts`(새 파일: 세 항목의 `graph`, `defaults`, `exportStage`, `assetInputs`), `stageGraph`와 `exportStageOf`가 두 표를 찾게 하기 | core |
| 05 작업본 만들기: 재질은 04 판으로(두 갈래와 「찾은 n장으로 만들기」), 타일셋은 첫 실행 결과를 컷과 `finish`로, 벽 세트는 04 판으로. 02 견본을 03, 04로 넘기기(`CARRIED_REFERENCE_LAYERS`). 타일셋 변형 더하기와 지우기. 결과 받아들이기와 05 확정 조건 | core |
| 에셋 입력 연결: `readAssetOutput`, `asset-inputs.json`과 `assetInputSlots`, `newestInputs`, `inputKey`로 짝짓기, 앞이 바뀜, 돌고 도는 입력 막기, `pinnedAssetInputs`, 시안별 입력(`CandidateRecord.inputs`), 01 시안 PNG 조건, `StageView.assetInputs` | core |
| 확정의 까닭: `confirmStage`의 `note`, `VersionFile.confirmNote`, `StageView.confirmReason`, 판 목록 글 | core |
| `StageDef.redoRunner`와 다시 요청의 AI 실행 연결 | core |
| `DrawingMethod.output`, `graph` 연결부와 픽셀 방식의 `output` | core |
| 타일 돌리기와 뒤집기(`transformTile`, 칸 편집 하나) | core |
| `picture-set` 그림 방식(문서, 01-import 단계, 검사, 미리보기), `aixel import-set`, 새 에셋의 그림 세트 넣기 | core |
| 디자인 입력: 새 에셋 칸, 01 시안으로 넣기, `pick` 기록, 동작 요청의 「그림 세트의 컷 시간 쓰기」 | core |
| 화면: 세 종류의 설정 칸(재질 고르기 목록 포함), 종류 칸 셋(재질 반복 보기와 가장자리 띠, 타일셋 섬과 시트 보기와 비율, 벽 견본 방), 단계 화면의 입력 줄과 까닭 칸 | core |
| `python/stage.py`의 `fit` 셋과 03 팔레트만, 04 검사 | tools |
| `python/kinds.py`의 다섯 모드와 그 아래 모듈(`kinds_material.py`, `kinds_tileset.py`, `kinds_wall.py`, `material_geometry.py`, `tileset_geometry.py`, `wall_geometry.py`), `resources/rules/` 두 표 | tools |
| `src/core/kinds/tileRun.ts`(실행 폴더 쓰기, Python 부르기, 결과 받기), 섬 참조와 벽 틀 참조 그림(TypeScript) | tools |
| `src/core/kinds/tileExport.ts`(등록표의 `exportFiles`), `exportBundle.ts`의 `export.json.materials` 덧붙이기 | tools |
| `resources/stages/` 지침 셋과 종류별 01 프롬프트 | tools |
| game-workbench `export-bundle-spec.md`의 종류별 절 | tools |
| game-workbench `aixelBundle.ts`, `aixelImport.ts`의 종류 갈래, `aixelKinds.ts`(M6a-gw 파일)에 세 종류 확인, 지도 자원 목록, 가져오기 화면 글, `scan.ts` | gw |

순서와 겹치는 곳:

- core와 tools는 이 타입만 보고 동시에 시작할 수 있습니다. tools는 `finish`가 문서에 들어오기 전까지 `TileKindFinish` 값을 받는 함수로 만듭니다.
- **M6a와 겹치는 파일:** `src/shared/kinds.ts`, `src/core/kinds/registry.ts`, `src/core/kinds/folder.ts`, `src/core/stages/kinds.ts`, `python/kinds.py`, `python/stage.py`의 `fit`, `exportBundle.ts`. M6b는 M6a를 합친 판에서 1-2절의 줄을 바꾸고, 그 전에는 새 파일에만 씁니다.
- **바탕 파일:** `src/core/stage.ts`(`confirmNote`), `src/core/stages/state.ts`(`newestInputs`, 앞이 바뀜과 `inputKey`, 시안 입력, 01 시안 PNG 조건), `src/core/stages/runs.ts`(실행 전 입력 확인, 스크립트 결과의 참고 레이어), `src/core/method.ts`(`output`, `graph`), `src/shared/stages.ts`. 다른 판과 겹칠 수 있어 core가 고치기 전에 리드에게 알립니다.
- gw는 묶음 모양(6절)만 정해지면 시험용 묶음을 손으로 만들어 먼저 할 수 있습니다. 방 편집이 읽는 곳(7절 3)은 등록기와 따로 시험합니다.
- 화면 시안에는 세 종류의 종류 칸과 입력 줄이 없습니다. core는 시안의 문법(상태는 글로, 배치가 움직이지 않음, 꺼진 단추 옆에 까닭)대로 만들고 사진으로 보고합니다.

## 9. 정하지 않은 것과 지시서와 다르게 한 것

- **지시서의 「재질: 이음새 없는 타일, 타일셋: 칸 나누기와 이음, 벽 세트: 조각과 방향」:** 벽 세트의 「방향」은 조각의 이음 방향(`wallRules.json`의 이웃 마스크)입니다. 캐릭터의 방향 그림 세트와는 다릅니다. 벽 세트는 쿼터뷰와 위에서 봄 두 시점을 만듭니다(W93). 위에서 봄의 조각 방향은 `topWallRules.json`의 role입니다.
- **바탕을 고쳐야 하는 일:** 다른 에셋을 여는 `readAssetOutput`, 판 파일의 `confirmNote`, 그림 방식의 `output`과 `graph`, `StageDef.redoRunner`, 시안 기록의 `inputs`, `inputKey`로 짝짓기, 01 시안 PNG 조건, 스크립트 결과의 참고 레이어 넘기기. 모두 덧붙이기지만 바탕 파일이라 리드 확인이 필요합니다.
- **「가져온 그림 세트」를 그림 방식으로 둔 까닭:** 반투명 PNG와 시간이 붙은 방향 세트는 픽셀 문서에 담을 수 없습니다(팔레트 강제, 투명도 0과 255). 그렇다고 바탕에 따로 저장 길을 만들면 M9의 3D 렌더 판과 두 길이 생깁니다. 그림 방식 하나로 두면 3D가 같은 `output`을 내고, 받는 쪽은 한 길만 압니다.
- **타일 돌리기와 섬 옆 변형 견본을 옮기는 까닭:** 둘 다 game-workbench 제작 화면이 지금 쓰는 기능입니다. 변형 견본은 새 47장 타일셋마다 저절로 켜지고(`spec.ts:135`), 변형 요청 단추도 이것을 봅니다(`TilesetOutput.tsx:104`). 돌리기와 뒤집기는 타일 보기 화면의 보정 단추입니다(`TilesetTileReview.tsx`). 게임 세 개(`examples/`)에는 타일셋이 `sprite-lab`의 16장 하나뿐이고, 그 제작 폴더에 보정 표시(`05-tileset/edits.json`)가 없어 실제로 쓴 흔적은 없습니다. 그래도 M6b 끝난 상태가 「제작 화면이 하던 일을 맵 말고 모두」이므로 옮깁니다. 90° 돌리기는 칸을 그대로 옮기므로 픽셀 규칙(자유 회전과 다시 뽑기 금지)과 부딪치지 않습니다.
- **캐릭터 07 방향 그림을 다른 에셋에 넘기기:** 지시서의 예였지만, 07은 M5를 합친 뒤에 있습니다. 픽셀 방식의 `output`이 07 판에서 `picture-set`을 내는 일은 M5를 합친 뒤 붙이고, M6b의 시험은 가져온 그림 세트로 합니다.
- **쿼터뷰 프로필:** M6a와 같이 프로필에 `quarter`가 없어 손으로 고릅니다.
- **재질과 타일셋 이전(`aixel migrate`):** M7a에서 합니다.
