# M7a 전체 이전

게임이 쓰는 등록 경로를 유지하면서 제작과 손질을 aixel로 옮깁니다. 게임에서 열고 재생한 결과까지 같아야 등록 에셋의 이전이 끝납니다. 차이가 있는 에셋은 두 자료와 비교 기록을 남겨 보류합니다. 공용 JSON 타입은 [migration.ts](../../src/shared/migration.ts)에 있습니다.

## 1. 사본과 계획 파일

계획 하나는 사본 하나와 대상 라이브러리 하나를 짝짓습니다. game-workbench의 일괄 화면은 여러 계획을 모아 사본별로 보여 줍니다. 사본 루트와 라이브러리 루트는 절대 경로입니다. 라이브러리를 열 때 경로와 `libraryId`를 함께 확인합니다. 승인된 사본에서만 실행합니다.

한 사본에서 진행 중인 계획은 하나뿐입니다. 진행 중이란 `pending`, `running`, `failed` 항목이 남았거나, 등록 기록이 `pending`·`installed`·`reverting`인 항목이 있다는 뜻입니다. game-workbench는 `.workbench/aixel-migrations/.lock`을 잡고 다른 계획을 확인한 뒤에 계획을 만들거나 실행합니다. 진행 중인 계획이 있으면 「다른 계획 ○○이 이 사본을 옮기는 중입니다」라고 보이고 시작하지 않습니다.

game-workbench는 사본의 `.workbench/aixel-migrations/<planId>/plan.json`에 `MigrationPlan`을 저장합니다. 에셋마다 하나의 `entries` 항목을 두고 조사 결과와 진행 상태, 준비본, 비교, 등록, 발행, 소유권을 모두 그 항목에 기록합니다. aixel은 조사·준비·비교·발행 결과를 돌려줍니다(4절). game-workbench가 계획을 잠그고 계획·항목 ID와 이전 기록을 확인한 뒤 계획 파일을 원자적으로 갱신합니다. 목록의 수(`MigrationCounts`)는 `entries`에서 계산합니다. 전체 수에는 아직 처리 중이거나 대기 중인 항목도 넣습니다. 조사 때 이미 aixel이 관리하던 항목(`managed`)은 따로 셉니다. 게임에 남기는 자료는 `retained`에서 이유와 참조를 보여 주며 어느 수에도 넣지 않습니다.

각 항목은 원래 경로, 종류, 이름, 참조, 원본 파일 해시, 없었던 관련 경로, 검사 목록과 자료 선정 근거를 기록합니다. 경로는 루트 기준 NFC 문자열이며 구분자는 `/`입니다. 해시는 원본 바이트의 SHA-256 소문자 16진수입니다. 참조 값에는 해당 파일에 적힌 경로 또는 ID를 그대로 남깁니다. 게임 사본·제작·등록 범위는 조사할 때와 같은 규칙으로 열거해, 나중에 추가된 파일도 감지합니다. 루트 밖을 가리키는 경로와 파일은 다루지 않습니다.

제작과 등록 자료가 같은 에셋을 가리키면 한 항목에 묶습니다. `status.json`, 시안 선택·확정 기록, 등록 정보를 보고 마지막 유효한 손질본을 찾습니다. 이름과 수정 시각은 후보를 찾는 데만 씁니다. 후보가 둘 이상 남으면 `ambiguous-source`로 보류하고 후보 경로를 `candidates`에 적습니다. 손질 이력이 없는 항목은 등록 PNG와 재생 시간을 기준으로 삼습니다. 04 패치는 원본과 같이 보존하고, 적용 이력을 확인해 이미 합쳐진 그림에는 다시 적용하지 않습니다. 마지막 손질본과 등록본이 다르면 두 자료와 어긋난 값을 기록하고 보류합니다.

조사는 이미 aixel이 관리하는 에셋을 다시 준비하지 않습니다. 아래 셋 중 하나가 있으면 그 항목을 `managed`로 적고 표시 파일 경로를 `owner`에 남깁니다.

- 제작 폴더의 `aixel-managed.json`(v1)
- 제작 폴더의 `aixel-draft.json`
- 등록 표식의 `source`

같은 사본의 다른 계획에서 끝나지 않은 항목이 예약한 에셋은 `target-conflict`로 보류합니다. game-workbench가 그 ID 목록을 조사 요청의 `reservedElsewhere`로 넘깁니다.

| 사본 | 먼저 이전할 자료와 확인할 경로 |
| --- | --- |
| Pixel Knights | 등록 캐릭터 `bat`, `knight`, `slime`. Godot 씬이 직접 읽는 `knight/idle.png`, `slime/idle.png` 경로와 게임 속 동작을 확인합니다. |
| Sprite Lab | 등록 캐릭터 8개, 소품 `draft_cave_rock`, 재질 `draft_cave_stone`, 16장 타일셋 `draft_cave_tiles`, 미등록 `mouse_3`. 캐릭터의 04 패치와 `art/make/.animations`의 마지막 편집을 함께 조사합니다. |
| Part Lab | `project.godot`가 없는 리그 연습 사본입니다. 캐릭터 스트립과 `art/`, `skel/`의 부위·동작 자료는 조사에서 명시적으로 짝짓습니다. 보관·시험 자료는 유지합니다. 라이브러리 준비와 비교까지 연습하며 등록 기록과 관리 표식은 쓰지 않습니다. |

실제 게임의 등록·재생 완료 조건은 우선 Pixel Knights와 Sprite Lab 사본에 적용합니다. 세 번째 게임이 정해지면 그 사본에 별도 계획을 만듭니다. Sprite Lab의 `lava-impact`, `ring-1`, `sparks-1`, `trail-1`, `trail-2`는 코드 효과입니다. 이 다섯 효과, `draft_cave_arena`와 `05-map`, 스킬 참조는 game-workbench에 남겨 둡니다. 이전한 에셋을 참조하는 기존 방·스킬은 사본에서 열어 확인합니다.

## 2. 누가 무엇을 쓰는가

| 파일 | 쓰는 앱 | 단계 |
| --- | --- | --- |
| 사본 `.workbench/aixel-migrations/<planId>/plan.json`, `.workbench/aixel-migrations/.lock` | game-workbench | 모든 단계 |
| 라이브러리 `assets/<assetId>/`(작업본, 판, `meta.json`) | aixel 이전 입구 | 준비 |
| 라이브러리 `assets/<assetId>/meta.json`의 `migration`(`MigrationHold`) | aixel 이전 입구 | 준비에서 쓰고 `release`에서 지움 |
| 라이브러리 `assets/<assetId>/migration/bundle/`(비교용 묶음) | aixel 이전 입구 | 준비 |
| 라이브러리 `exports/<assetId>/` | aixel `publish` | 소유권 |
| 사본 등록 폴더의 `.workbench-registration`, 등록 기록 `registered-v2.json`, 등록 저널과 기준 사본 | game-workbench 등록 거래 | 채택 |
| 사본 `art/make/<이름>/aixel-managed.json`(v1) | game-workbench, 등록 잠금 안 | 소유권(등록 항목) |
| 사본 `art/make/<이름>/aixel-draft.json` | game-workbench, 등록 잠금 안 | 소유권(미등록 항목) |

aixel은 게임 사본에 쓰지 않고, game-workbench는 라이브러리에 쓰지 않습니다. 하나씩 옮기는 기존 `aixel migrate`(M3, M5 `--format partrig`)는 지금처럼 스스로 v1 표식을 씁니다. 일괄 이전의 v1은 game-workbench가 씁니다. 두 저장소에서 「`aixel migrate`만 씁니다」라고 적은 주석(aixel `src/core/migrateShared.ts`의 `LOCK_FILE`, game-workbench `app/src/shared/aixelImport.ts`의 `AixelManagedLock`)을 이 표에 맞게 고칩니다.

## 3. 에셋별 진행과 재개

| 단계 | 진행 조건과 기록 | 중단 뒤 처리 |
| --- | --- | --- |
| 준비 | game-workbench가 원본 해시를 확인하고 계획에 에셋 ID를 먼저 예약합니다. aixel은 그 ID로 에셋을 만들고 `meta.json`에 `migration`(`state: 'preparing'`)을 씁니다. 이때 `lastExportVersion`을 하나 올려 그 번호를 `exportVersion`으로 예약합니다. 등록 항목은 예약한 번호로 비교용 묶음을 `assets/<assetId>/migration/bundle/`에 만듭니다. 그 뒤 `state`를 `prepared`로 바꾸고 단계·판 번호·작업본 해시와 묶음(`MigrationBundle`)을 돌려줍니다. | 숨은 준비 폴더 `assets/.asset-<assetId>`가 남았으면 지우고 처음부터 만듭니다. 에셋 폴더가 있고 `migration`의 `planId`·`entryId`가 이 항목과 같으면 그 에셋을 그대로 씁니다. 이때 `preparing`이면 예약한 번호로 묶음만 다시 만듭니다. 에셋 폴더가 있는데 `migration`이 없거나 다른 항목의 것이면 `target-conflict`로 보류합니다. 이미 준비한 판은 다시 만들지 않습니다. |
| 비교 | aixel이 준비본을 조사할 때 정한 원본 및 등록본과 견줍니다. 등록 전 검사 중 하나라도 다르거나 확인할 수 없으면 보류합니다. 비교 기록에는 읽은 준비본의 머리와 묶음 파일 해시(`MigrationComparison.prepared`)를 남깁니다. | 비교 기록을 다시 쓰기 전에 원본 해시와 준비본의 머리, 묶음 파일 해시를 확인합니다. 원본이 바뀌었으면 `source-changed`, 준비본이 바뀌었으면 `prepared-changed`로 보류합니다. 새 기준은 보류 항목을 다시 조사할 때 정합니다. |
| 채택 | game-workbench가 거래 ID를 계획에 적고(`registration.state: 'pending'`) 등록 잠금을 잡습니다. 원래 경로에서 등록 기록과 기준 사본을 만들고 거래를 커밋합니다(`installed`). 그다음 설치 파일과 실제 재생을 확인해 `adopted`로 적습니다. 미등록과 연습 항목은 이 단계를 건너뜁니다. | `pending`인데 그 거래의 저널이 없으면 설치를 시작하지 않은 것으로 보고 처음부터 합니다. 저널이 있으면 거래 ID로 game-workbench 등록 저널을 복구하고 계획과 등록 기록을 다시 읽습니다. 커밋된 설치는 `installed`로 이어 쓰고, 되돌린 설치는 잠금 안에서 원본 해시를 다시 확인한 뒤 재개합니다. 복구에 사람의 선택이 필요한 충돌(`RegistrationConflict`)이 나면 실패가 아니라 `target-conflict`로 보류합니다. `installed`이면 재생 확인부터 다시 합니다. `reverting`이면 되돌리는 거래를 복구해 마칩니다. |
| 소유권 | 등록 항목은 차례대로 다음을 합니다. (1) aixel `publish`로 비교용 묶음을 바이트 그대로 `exports/<assetId>/`에 옮기고 계획에 `published`를 적습니다. (2) game-workbench가 등록 잠금 안에서 `aixel-managed.json`(v1)을 씁니다. 제작 폴더가 없는 등록 에셋은 이 단계를 건너뜁니다. 그런 에셋은 채택에서 쓴 등록 표식의 `source`가 소유권 표식입니다. (3) aixel `release`(`complete`)로 `migration` 기록을 지웁니다. 미등록 항목은 game-workbench가 `aixel-draft.json`을 쓴 뒤 `release`합니다. 원래 자료와 표식이 맞는지 읽어 확인한 뒤 완료로 적습니다. 연습 항목은 비교를 통과하면 `release`하고 완료로 적습니다. | `publish`는 `exports/<assetId>/export.json`이 예약한 번호이고 파일 해시가 같으면 그대로 성공을 돌려줍니다. 번호가 같은데 내용이 다르면 `target-conflict`로 보류합니다. 같은 거래와 에셋·판의 표식은 재사용합니다. 소유권이 다르거나 사용자가 파일을 바꿨으면 덮어쓰지 않고 보류합니다. `release`는 기록이 이미 없으면 성공입니다. |

`status.step`은 중단된 작업을 보여 주는 값입니다. 재개할 때는 `assetId`, `prepared`, `comparison`, `registration`, `published`, `ownership`에 남은 기록과 실제 파일을 확인해 이어갈 위치를 정합니다.

- `execute`와 `resume`은 대기 항목과 중단된 실행을 처리합니다.
- `retry-failed`는 기술 오류로 실패한 항목만 다시 시도합니다.
- `recheck`는 고른 보류 항목을 다시 조사합니다. 선정 근거나 해시가 바뀌면 이전 비교를 새 기준에 쓰지 않습니다. 사람이 고른 값은 `MigrationRecheck`로 넘깁니다. 손질본 후보를 골랐으면 `lastEdit`, 보류 중에 aixel에서 준비본을 손질했으면 다음 비교에 쓸 머리 `prepared`입니다. 다시 비교할 때 비교용 묶음은 같은 예약 번호로 다시 만듭니다.
- 완료와 `managed` 항목은 모든 명령에서 건너뜁니다.

출처 누락이나 읽기 실패, 손질본 선택의 모호함, 표현할 수 없는 값, 비교·등록·재생 차이, 원본이나 준비본의 변경, 기존 소유권 충돌은 보류 사유입니다. 보류 기록에는 사유(`reason`)와 설명(`message`) 외에 사람이 할 일(`fix`)을 적습니다. 예를 들면 「손질본 둘 중 하나를 골라 「다시 조사」를 누르세요」입니다. 고를 것이 있으면 `candidates`에 적습니다. 저장이나 프로세스 오류처럼 같은 기준으로 다시 시도할 수 있는 문제는 실패로 적고 단계와 까닭을 보여 줍니다.

### 이전 중인 에셋 (라이브러리 쪽)

aixel은 `meta.json`의 `migration`으로 이전 중인 에셋을 압니다. 게임 사본의 계획 파일을 읽지 않습니다.

- `migration`이 있는 동안 aixel은 그 에셋의 내보내기를 거절합니다. 비교용 묶음이 예약 번호를 쓰므로, 그사이 다른 내용이 같은 번호로 나가지 않게 하려는 것입니다.
- `state`가 `preparing`이나 `prepared`이면 편집, 실행, 확정도 거절합니다. 화면과 CLI는 「게임 사본 <sourceRoot>에서 이전 중입니다(계획 <planId>)」를 까닭으로 보입니다.
- 항목이 보류되면 game-workbench가 `release`(`deferred`)를 부릅니다. 그러면 `state`가 `deferred`가 되어 사람이 aixel에서 준비본을 손질할 수 있습니다. 내보내기는 계속 막힙니다.
- 준비를 마칠 때 aixel은 그때의 확정 판을 `migration.heads`에 적습니다. 보류 뒤 「다시 조사」에서 확정 판이 `heads`와 같으면 준비본을 고르지 않아도 그대로 다시 비교합니다. 판이 달라졌으면 `prepared-changed`로 보류하고 고를 판을 묻습니다. `heads`가 없는 옛 기록도 판을 묻습니다.
- 사람이 그 항목의 이전을 그만두면 game-workbench가 `release`(`abandoned`)를 부릅니다. 기록은 지워지고 에셋은 보통 에셋으로 남습니다. 예약한 번호는 쓰지 않은 채로 넘어갑니다.
- 정리(5절)는 `migration`이 있는 에셋과 그 비교용 묶음을 건드리지 않습니다.

### 등록 잠금과 파일 보존

- game-workbench는 채택 대상의 등록 폴더와 제작 폴더를 잠그고, 등록 저널에 어느 이전 항목이 쓰는지 기록합니다. 진행 중인 항목은 옛 제작 명령과 화면에서 쓰기를 막고 상태와 까닭을 보여 줍니다. 같은 파일을 쓰는 이전도 한 번에 하나만 진행합니다. 등록 저널에 진행 중인 이전이 있으면 같은 사본에서 해당 에셋을 일반 가져오기로 설치하는 것도 막습니다.
- 잠금 안에서 원본과 등록 대상의 해시를 다시 읽습니다. 동등한 첫 이전에서는 현재 등록 PNG를 제자리에서 채택합니다. aixel이 묶음 PNG를 다시 인코딩하더라도 기존 등록 바이트를 보존합니다. 거래가 쓰는 등록 기록·표식·기준 사본은 원본 해시와 따로 검증합니다. 저널이 기록한 변경과 일치하지 않는 파일은 복구 중에도 덮지 않습니다.
- 채택은 비교용 묶음을 보통 가져오기로 설치했을 때와 같은 등록 기록과 저널을 남깁니다. 다만 PNG 바이트는 제자리 그대로입니다. 그래야 다음 판을 가져올 때 game-workbench의 기존 설치 읽기(`readInstalledAixel`)가 이어받습니다. 남길 것은 6절의 game-workbench 목록에 적었습니다.
- 커밋 뒤 재생 확인에서 차이가 나면 되돌리는 거래를 하나 더 실행합니다(`reverting`). 이 거래는 첫 거래가 쓴 파일을 저널의 `before` 해시로 돌립니다. 대상은 등록 기록, 표식, 기준 사본이고, 제자리에서 채택한 PNG는 쓰지 않았으므로 건드리지 않습니다. 첫 거래의 `after`와 지금 해시가 다른 파일은 덮지 않고 `target-conflict`로 보류합니다. 다 되돌리면 `replay-differs`로 보류합니다.
- 기존 game-workbench 등록 거래에 기준 사본과 `registered-v2.json`, `.workbench-registration`의 `source`를 넣습니다. 거래가 남긴 등록 기준 해시는 원래 등록 폴더 기준이며, 묶음 해시는 묶음 기준입니다. 관리 표식이 맞을 때까지 진행 중 잠금을 유지합니다.
- 제작 폴더가 있는 등록 에셋은 `art/make/<이름>/aixel-managed.json`에 기존 v1 형식을 씁니다. M3에서 v1은 「옮겼고 첫 가져오기를 기다림」이었습니다. 일괄 이전에서는 `source`와 등록 기록이 갖춰진 뒤 쓰므로 「이전 완료」입니다. game-workbench는 등록 기록이 있으면 v1의 `gameFiles`를 가져오기 기준으로 쓰지 않으므로 두 뜻이 부딪치지 않습니다. v1의 `gameFiles`에는 채택한 등록 기준 해시를, `bundleFiles`에는 발행한 묶음의 해시를 적습니다. `motions`에는 등록 동작 이름과 묶음의 동작 ID를 연결합니다. 기존 M3 v1 표식도 계속 읽으며, `source`가 없는 M3 에셋에는 기존 첫 가져오기 절차를 적용합니다.
- 미등록 작업은 같은 이름의 제작 폴더에 `aixel-draft.json`(`MigrationDraftOwnership`)을 씁니다. `aixel-managed.json`과 다른 파일이므로 기존 v1 리더와 부딪치지 않습니다. game-workbench는 이 파일도 「aixel에서 관리」 잠금으로 읽습니다(6절). 게임 등록이나 내보낸 판은 만들지 않습니다. aixel 작업본에는 제작 진행 상태와 편집 자료를 유지합니다. 나중에 이 에셋을 aixel에서 내보내 처음 가져오면 새 등록으로 설치합니다. 옛 제작 폴더는 `aixel-draft.json`과 함께 기록으로 남습니다.

## 4. aixel 입구와 종류별 준비·비교

game-workbench는 `aixel migration <명령> <라이브러리> --request <요청 JSON 파일>`로 부르고, 표준 출력의 `MigrationCommandResult`를 읽습니다. 보류(`deferred`)와 실패(`failed`)도 이 결과로 옵니다. 끝 코드 0이 아니면 실패로 적습니다.

| 명령 | 요청 | 돌려주는 값 |
| --- | --- | --- |
| `survey` | `MigrationSurveyRequest` | `MigrationSurveyResult` |
| `prepare` | `MigrationPrepareRequest` | `MigrationPrepared` |
| `compare` | `MigrationCompareRequest` | `MigrationComparison` |
| `publish` | `MigrationPublishRequest` | `MigrationBundle`(발행한 것) |
| `release` | `MigrationReleaseRequest` | 없음(`value: null`) |

M3 `migrate`의 04·06 변환과 비교, M5 `migrate --format partrig`의 부위·동작 변환, M1 `import-aseprite`의 작업본 읽기를 `prepare`와 `compare`에서 씁니다. 일괄 경로의 `prepare`는 예약 ID에 저장하고, 게임 쪽 표식을 쓰지 않으며, 공개 내보내기도 하지 않습니다. `compare`는 준비 기록의 정확한 판을 읽습니다. 재개는 3절의 기록으로 이 두 단계로 돌아갑니다. 등록 아이템·소품은 M6a, 재질·타일셋·벽 세트는 M6b의 단계 확정값과 입력 관계를 채웁니다. 아이템의 네 자세(`poseSet`)는 들 캐릭터가 이미 이 라이브러리에 있을 때(게임 쪽 관리 표식이나 같은 계획의 이전 중 기록)만 06 자세로 잇고, 없으면 `missing-source`로 보류합니다. 아이템·방향·벽 세트·시트형 효과는 별도 견본으로도 검증합니다.

| 범위 | 기록할 비교 |
| --- | --- |
| 픽셀 에셋 | 캔버스, 컷 수·순서, 디코딩한 RGBA, 편집 가능한 레이어. 완전 투명한 칸의 RGB는 무시합니다. 정적 에셋은 제작 상태와 그림도 견줍니다. |
| 동작 | 이름, 컷별 시간(ms), 반복, 위치·기준점. 등록 스트립과 마지막 손질본을 함께 확인합니다. |
| 부위 캐릭터 | 기준 그림과 동작의 합성 픽셀과 시간, 부위 이름·모양·기준점·앵커·겹침 순서·컷별 자세. 복제본에서 앵커와 앞뒤 순서를 각각 바꾸고 같은 컷을 다시 지어 예상 부위가 움직이는지, 되돌린 뒤 원본과 같은지 확인합니다. |
| 방향 | 방향마다 PNG를 견주고 기준 방향, 그린 방향, 뒤집기 등 방향 대응을 검사합니다. |
| 아이템·소품 | 아이템의 자세별 합성(`item-poses`), 그립·끝점·기준점·방향(`item-points`). 소품의 기준점(`prop-anchor`)과 충돌 영역(`collision`). |
| 시트형 이펙트 | 픽셀, 컷 순서와 시간, 중심, 반복, 효과를 쓰는 스킬의 재생. |
| 재질·타일셋·벽 세트 | 재질의 반복 방향, 변형의 순서·비율. 타일셋의 16/47 배치 ID·마스크·낮은 그림·변형과 위아래 재질 연결. 벽의 높이, 일반·낮은 시트, 조각별 픽셀·순서·이음새. |
| 게임 | 설치 뒤 경로·참조와 실제 재생. 기존 방의 배치와 지형을 열어 `asset:`·`words:` 지형과 `aixel:<libraryId>/<assetId>` 연결을 확인합니다. |

조사는 검사와 위치의 짝(`MigrationPlannedCheck`)을 `basis.checks`에 적습니다. 위치는 원본 경로, 동작, 컷 번호(1부터), 컷 ID, 방향입니다. 통과하려면 짝마다 위치가 같은 `same` 결과가 있어야 합니다. 그래서 빠진 동작이나 컷이 있으면 통과하지 않습니다. 차이는 원래 값과 옮긴 값 또는 어긋난 칸 수와 함께 남깁니다. 비교할 값을 얻을 수 없으면 `unavailable`에 까닭을 적습니다. 게임·방·스킬 재생처럼 설치가 필요한 검사는 채택 단계의 `registration.verification`에 기록합니다.

## 5. 라이브러리 정리

aixel은 미리보기에서 삭제 후보 파일의 라이브러리 상대 경로, 범주, 바이트 수와 범주별 파일 수·용량을 보여 줍니다. 참조를 읽을 수 없어 살피지 못한 범위와 이유도 함께 보여 줍니다. 사용자가 확인한 `previewId`를 넘겨야 삭제를 시작합니다. aixel은 미리보기를 라이브러리 루트의 `.cleanup/<previewId>.json`에 저장합니다. 이 파일은 정리만 읽고 참조 검색에서 빠지며, 삭제를 마치면 지웁니다. 그래서 같은 `previewId`로 두 번 지울 수 없습니다.

| 범주 | 삭제 후보 |
| --- | --- |
| 오래된 시안 | `candidatesBefore`보다 오래되고 선택 이력이 없는 시안 파일. 시안과 부속 파일의 관계를 확인하고 한 묶음으로 처리합니다. 시안 그림 blob도 파일 시각이 `blobsBefore`보다 오래된 것만 고릅니다. 다른 쓰기가 같은 그림을 막 다시 넣었다면 곧 참조할 수 있어서입니다. |
| 검토 캐시 | 보존 자료에서 다시 만들 수 있는 검토 캐시 파일. `candidatesBefore`보다 오래된 것만. |
| 참조 없는 blobs | 라이브러리 전체에서 참조가 없는 `blobs/` 파일 중 파일 시각이 `blobsBefore`보다 오래된 것. `blobsBefore`는 미리보기 시각보다 24시간 이상 앞입니다. |

선택 이력은 단계 파일(작업본, 판, 시도, AI 작업본)이나 끝나지 않은 실행(대기, 실행 중, 받을지 정하지 않은 결과)이 그 시안 ID를 적은 것입니다. 남는 시안이 다시 그린 원본 시안(`fromCandidate`)도 남깁니다. 끝난 실행의 `run.json`이 적어 둔 시안 ID는 만든 기록일 뿐이라 선택 이력으로 치지 않습니다.

blob은 편집을 저장하기 전에 먼저 들어갑니다. 앱 안의 칠하기도, 다른 프로세스의 AI 실행도 그렇습니다. 그래서 막 넣고 아직 참조하지 않은 blob은 24시간 유예로 지키고, 참조는 지우기 직전에 다시 읽습니다.

아래는 보존하고 정리 대상에서 뺍니다.

- 확정판, 손수정 원본과 기록
- 작업본과 되돌리기·다시 적용 기록
- 선택한 시안과 선택 이력
- 진행 중인 실행과 아직 받을 수 있는 실행 결과(AI 작업본 단계 폴더 포함)
- `exports/` 아래 발행한 묶음 전부와 단계 폴더의 내보내기 기록
- `meta.json`에 `migration`이 있는 에셋 전체와 그 `migration/bundle/`
- 숨은 폴더(`assets/.asset-*`, `exports/.tmp-*`, `exports/.old-*`)
- 위 자료가 참조하는 그림과 데이터

라이브러리 전체 잠금은 없습니다. 정리는 에셋마다 그 에셋의 그래프 잠금(`.stage-graph-lock`)과 모든 단계 잠금(`stages/<id>/.lock`)을 잡습니다. 그 안에서 확정판, 작업본, 실행, `migration`까지 참조를 다시 읽습니다. 미리보기 대상 중 경로·범주·해시가 같고 계속 지울 수 있는 파일만 지웁니다. 새 후보는 다음 미리보기에서 다룹니다. 참조를 읽을 수 없는 범위에서는 삭제를 중단합니다. 다른 에셋의 blob도 가리킬 수 있는 참조가 읽히지 않으면 라이브러리 전체의 blob 삭제를 멈춥니다. 결과에 지운 파일과 건너뛴 파일의 까닭을 남깁니다.

## 6. 구현 배정

조각은 셋입니다. 정리는 이전 입구가 정하는 `migration` 기록을 읽으므로, aixel 이전 조각의 `MigrationHold` 쓰기와 거절 규칙이 먼저 들어가야 합니다.

**aixel 이전**

- `aixel migration` 입구 다섯 개(4절)
- 예약 ID로 에셋을 만드는 입구. 지금 `createAsset`은 ID를 스스로 만듭니다.
- `AssetMeta`에 `migration?: MigrationHold`를 더하고 `parseAssetMeta`가 읽게 하기. 그 기록의 쓰기와 지우기, 판 번호 예약
- 기록이 있는 동안 내보내기·편집·실행·확정을 거절하고 까닭을 보이기(화면과 CLI)
- 비교용 묶음 만들기와 바이트 그대로 발행하기
- 종류별 변환과 비교
- 조사의 기존 소유 확인(`managed`, `reservedElsewhere`)

**aixel 정리**

- 참조 읽기, 에셋별 잠금, 미리보기와 확인 뒤 삭제 명령·화면
- 5절의 보존 목록과 blob 유예

**game-workbench** (코드는 아직이며, 아래가 필요한 것입니다)

- 사본 목록과 일괄 명령·진행 화면. 수는 `MigrationCounts`로, 보류는 `fix`와 `candidates`로 보이고 「다시 조사」에서 `MigrationRecheck`를 받습니다.
- 사본당 진행 중인 계획 하나(`.workbench/aixel-migrations/.lock`)와 `reservedElsewhere` 넘기기
- 계획 저장과 `aixel migration` 호출, 결과 반영. 보류되면 `release`(`deferred`)를, 사람이 그만두면 `release`(`abandoned`)를 부릅니다.
- 기존 경로 채택. 보통 가져오기와 같은 등록 기록을 남깁니다. 즉 `.workbench/aixel-imports/<assetId>/registered-v2.json`의 `source`, `bundleHash`(game-workbench가 묶음을 읽어 계산하는 기존 해시. 비교용 묶음과 발행한 묶음은 바이트가 같으므로 값도 같음), `aixelBundleFiles`(= `MigrationBundle.files`), `aixelMotions`, `aixelLayout`, `aixelCutIds`를 씁니다. 저널은 `complete` 상태로, `files`에 `asset.json`, 표식, 기록의 `files`가 모두 들어갑니다. 제자리 PNG는 `before`와 `after`가 같은 항목으로 넣습니다.
- 커밋 뒤 재생 차이에 쓰는 되돌리는 거래와 그 복구(`reverting`)
- 관리 쓰기 잠금과 저널 복구. 저널이 없는 `pending` 거래는 시작 전으로 봅니다. `RegistrationConflict`는 `target-conflict` 보류로 적습니다.
- 실제 재생 확인
- `aixel-managed.json`(v1)과 `aixel-draft.json` 쓰기
- `aixel-draft.json` 읽기:
  - `readManagedLock`을 쓰는 곳(제작 화면 잠금, `aixelManagedLock` IPC, 자동 실행 목록 `agentTarget.ts`)이 이 파일도 「aixel에서 관리」로 읽습니다.
  - `readMigratedAixel`은 이 파일을 건너뜁니다.
  - 이 에셋의 첫 가져오기는 새 등록으로 설치합니다.
- `docs/design/ai-asset-tool/import-contract.md`의 `AixelManagedLock` 설명과 `app/src/shared/aixelImport.ts` 주석을 2절의 쓰는 쪽과 3절의 v1 뜻에 맞게 고치기
- 비교 직후와 채택 도중에 중단한 뒤 같은 계획을 이어서 같은 판과 경로가 쓰이는지 사본에서 확인하기
