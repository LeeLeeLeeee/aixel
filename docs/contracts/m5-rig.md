# M5 약속: 부위 리그

M5의 두 조각, M5-rig(코어, 편집기, AI 도구)와 M5-tools(Python, 단계, 내보내기, 이전)가 함께 지킬 약속입니다. 바꿀 일이 생기면 리드를 거쳐 두 조각이 같이 고칩니다.

타입 파일:

- `src/core/methods/pixel/document.ts`: 리그 레이어와 문서에 더한 필드. 모두 선택 필드이고 `M5`라고 적었습니다.
- `src/shared/rig.ts`: 단계 이름, 리그 자세, 06 칸 옮기기, 다른 모델의 부위 판단, 07 방향, AI 도구의 인자
- `src/core/methods/pixel/rigFolder.ts`: Python 실행 폴더에 오가는 JSON
- 덧붙이기만 한 파일: `src/shared/stages.ts`(`Proposal.shapeId`), `src/shared/runs.ts`(`RunTask.rig`, `RunTask.directions`), `src/shared/motions.ts`(`MotionKind`의 `rig`, `MotionPlan.rig`), `src/core/ai/keys.ts`(`KeyGrant.parts`)

근거는 기획 `plan.md`의 4-3, 4-5, 6-1, 6-4, 7절입니다. 옮겨 온 모양은 game-workbench의 다음 파일들입니다.

- 단계 지침: `tools/make/steps/05-joints.md`, `06-parts.md`, `07-directions.md`
- 부위 리그 도구: `tools/make/rig2d.py`(리그 자세), `tools/make/split_pkg/`(자르기와 가려진 곳 채우기)
- 동작 도구: `tools/animate/PART_RIG.md`, `rigmotion.py`
- partrig: `tools/partrig/partrig/data.py`, `schema.py`
- 실제 자료: `examples/sprite-lab/art/make/mouse/06-parts/`, `examples/part-lab/rock_golem/`

## 1. 리그 문서

픽셀 캐릭터 작업 지도에서 모형, 관절, 부위는 한 몸 판을 준비합니다. 모형과 관절은 작업 중에도 각각 끝 조건을 표시합니다. 부위의 「몸 확인하고 확정」에서 `confirmPoseTask`가 사용한 작업본을 함께 판으로 저장합니다. 이때 알림을 남기려면 확정 까닭을 적습니다.

세 칸은 같은 기준 그림을 씁니다. 그림에 저장된 `directions.base`를 먼저 쓰고, 없으면 `characterViewpoint`로 게임 시점과 몸 종류에 맞는 방향을 정합니다. 옆뷰 한 방향의 울타리는 내부에서 `e`를 씁니다. 울타리를 다시 적용할 때 앱은 저장된 방향, 그림 크기와 몸 틀이 현재 기준과 맞는지 검사합니다.

### 1-1. 지금 픽셀 문서에 얹는 방법

M0이 이미 `rig-part` 레이어를 두었습니다. 이 레이어는 부위(`parts`), 부위 모양(`shapes`), 컷마다 놓는 자리(`frames`: 모양, x, y, 앞뒤 `z`, 색 바꾸기)를 가집니다. 그리는 쪽은 모양 그림을 그 자리에 붙이기만 하고 돌리지는 않습니다. 돌린 모습은 각도마다 모양을 따로 만들어 둡니다. partrig의 「변형」과 같은 방식이고, 사람과 AI가 돌린 모양을 칸 단위로 손질할 수 있습니다.

M5는 이 레이어에 다음을 더합니다.

| 더한 것 | 뜻 | game-workbench에서 온 곳 |
|---|---|---|
| `parts` 배열 순서 | 기본 앞뒤 순서. 배열의 첫 부위가 맨 뒤에 그려집니다. 컷의 `z`는 그 컷에서만 순서를 바꿉니다 | `rig.json`의 `slots` 순서, partrig `layers` 순서 |
| `RigPart.anchor`, `pivot` | `anchor`는 부모 부위에 매달리는 칸이고, `pivot`은 이 부위가 도는 칸입니다. 둘 다 기준 자세의 캔버스 좌표이며, 보통은 같습니다 | 06: 그 부위 뼈의 `pivot`. partrig: 부모 모양의 `anchors[자식]`, 이 모양의 `ref` |
| `RigPart.joint`, `bones` | 이 부위가 따라 도는 뼈, 이 부위로 잘린 뼈 전부 | `slots[].bone`, `slots[].bones` |
| `RigPart.role` | `body`, `equip`(무기, 방패), `fx`. `equip`과 `fx`는 뒤를 채우지 않고 몸 검사에서 뺍니다 | partrig `kind`, 06의 무기 규칙 |
| `RigPart.baseShape` | 기준 자세에서 보이는 모양 | partrig `base_variant` |
| `RigPart.thickness` | 처음 자를 때 잰 팔다리 굵기. 다시 채워도 부위가 불어나지 않게 합니다 | `rig.json` `thickness` |
| `RigPart.ramps` | 이 부위가 쓰는 램프 이름 | partrig `colors.json` `parts` |
| `RigShape.pivot`, `anchors` | 모양 그림 안에서 부모에 붙는 칸, 자식이 붙는 칸 | partrig 변형의 `ref`, `anchors` |
| `RigShape.angle` | 기준 모양에서 돌린 각도. 기준 모양과 손으로 만든 모양은 `null` | partrig 변형 이름(`p035_1` = +35.1°) |
| `RigShape.touched` | 짓고 난 뒤 손질한 모양. 다시 지어도 바꾸지 않습니다 | `PART_RIG.md` 「각도가 같은 변형은 손질본을 그대로」 |
| `RigShape.hidden` | 가려진 곳을 어떻게 채웠는지(`open`, `rule`, `drawn`, `hand`)와 칸 수 | `split.py --fill-hidden`, `--take-drawn`, 손 칠 |
| `skeleton` | 05 관절: 몸 종류, 바닥 줄, 키, 뼈(관절 칸, 굵기, 부위), IK, 끝 칸, 기본 자세 | `skeleton.json` + `05-joints/fit.json` |
| `skeleton.slots` | 05의 슬롯: 06이 자를 부위의 앞뒤 순서, 슬롯이 따라 도는 뼈, 슬롯에 든 뼈 전부, 처음부터 숨김인지, 이펙트인지. 뼈와 슬롯은 일대일이 아닙니다(생쥐는 뼈 26개, 슬롯 15개) | `skeleton.json`·`rig.json`의 `slots` |
| `RigPlacement.offset` | 있으면 부모를 따르는 자리입니다. 자리 = 부모 자리 + 부모 모양의 `anchors[부위]` − 이 모양의 `pivot` + `offset`. `x`, `y`는 늘 계산해 둡니다 | partrig 동작의 `anchor`, `offset` |
| `poses` | 컷마다 그 컷을 지은 리그 자세. 없으면 손으로 놓은 컷입니다 | `rig2d.py` `anims/<tag>.json`의 key |
| `moves` | 06의 칸 옮기기 목록(`RigCellMove[]`). 다시 자를 때마다 다시 적용합니다 | `06-parts/edits.json` |

문서에는 `ramps`(램프 목록)가 더해집니다. 램프는 한 재질의 밝기 단계를 어두운 것부터 적은 목록이고, 색은 모두 `palette` 안에 있어야 합니다. partrig `colors.json`의 `ramps`에서 왔습니다. 07 문서에는 `directions`(`DirectionSet`, 어느 컷이 어느 방향인지)가 더해집니다.

칸 옮기기(`moves`)와 방향 대응(`directions`)을 단계 파일이 아니라 문서에 둡니다. 그래야 되돌리기, 작업본 해시, 확정 판이 같은 상태를 가리킵니다. 컷을 복제하면 그 컷의 `poses`와 방향 대응도 함께 복제되고, 컷을 지우면 함께 지워집니다(`frameChanges.ts`, M5-rig).

**슬롯과 부위:** 05의 `skeleton.slots`가 06의 부위 목록이 됩니다. 슬롯 하나가 부위 하나이고 id가 같습니다(`RigPart.id` = 슬롯 id, `joint` = 슬롯의 뼈, `bones` = 슬롯에 든 뼈). 숨김으로 시작하는 슬롯은 그림이 없어 06 부위가 되지 않고 `skeleton.slots`에만 남습니다. 05에서 관절을 더하거나 지우거나 두 슬롯을 합치면 뼈와 슬롯을 같은 편집 묶음으로 고칩니다. Python용 `rig.json`을 쓸 때 슬롯은 부위 순서대로 쓰고, 부위가 없는 슬롯은 05에서 앞에 있던 슬롯 바로 뒤에 넣습니다.

**앞뒤 순서:** 리그 레이어 안에서 부위는 (`parts` 안의 순번 + `z`, `z`)가 작은 것부터 그립니다. partrig의 (레이어 번호 + 셀 z, 셀 z)와 같은 규칙입니다. 그래서 기본 순서를 바꾸면(`parts` 안에서 옮기기) 모든 컷이 따라가고, 컷의 `z`는 그 컷에서만 바꾼 정도로 남습니다. rig2d `order {슬롯: z}`는 그 컷의 `z`가 됩니다.

**형식 판:** `PIXEL_SCHEMA_VERSION`은 3입니다(`68a6a53`). 지금 읽는 쪽은 모르는 필드를 버리므로, 판을 올리지 않으면 옛 앱이 새 문서를 열고 저장하다 리그 자료가 사라집니다. 판 2 문서는 그대로 읽고 저장할 때 3으로 씁니다. 판 3에만 있는 필드가 없는 문서는 판 2와 판 1(태그가 없을 때)의 정규 형식으로도 해시를 계산해(`legacyDocumentHashes`), 확정 판과 편집 기록에 적힌 옛 해시가 그대로 맞습니다.

### 1-2. 부위 모양 편집

game-workbench의 06 부위 화면(`PartsReview.tsx`, `partEdits.ts`)과 partrig 변형 편집이 하는 일을 넷으로 나눕니다. 넷 다 편집 묶음 하나로 기록하고 되돌릴 수 있습니다.

1. **칸 옮기기**(06): 기준 그림의 칸을 다른 부위로 넘깁니다. 영역 밀기, 올가미, 의심 칸 제안 받기가 모두 이 동작입니다. 합친 그림이 한 칸이라도 바뀌면 거절합니다. 옮긴 칸은 리그 레이어의 `moves`(`RigCellMove[]`)에도 같은 편집 묶음으로 남겨, 다시 잘라도 그대로 적용됩니다. 칸을 옮기며 지운 다른 부위의 가려진 칸은 `clearHidden`에 남아 다시 자른 뒤에도 지워집니다. 지금 부위에만 하는 「가려진 부스러기 지우기」(2번)는 `moves`에 남지 않습니다.
2. **가려진 곳 칠하기**(06): 기준 모양의 가려진 칸만 칠하거나 지웁니다. 가려진 칸은 그 부위 앞에 놓인 부위에 덮인 칸이고, 문서에서 바로 계산합니다. 「가려진 부스러기 지우기」도 이 동작입니다. 보이는 칸을 바꾸면 합친 그림이 달라지므로 거절합니다. 칠하면 `hidden.state`가 `hand`가 됩니다. 다시 자르면 손으로 칠한 가려진 칸은 지금 game-workbench처럼 사라지고, 화면은 자르기 전에 이를 글로 알립니다.
3. **모양 손질**(동작): 돌린 모양은 칸을 자유롭게 고칠 수 있고, 고치면 `touched`가 됩니다. 모양 하나를 고치면 그 모양을 쓰는 모든 컷이 함께 바뀝니다. 동작 지침 6번의 「부위 모양마다 한 번 손질」이 이것입니다.
4. **모양 목록**: 모양을 복제해 새로 만들기, 이름 바꾸기, 지우기가 있습니다. 어느 컷이든 쓰고 있는 모양은 지울 수 없고, 버튼 옆에 「컷 3, 5가 쓰고 있습니다」처럼 까닭을 적습니다.

기준 그림이나 부위에 넣은 디더링은 동작 컷에도 따라갑니다. 크게 돌린 컷에서는 무늬가 깨질 수 있습니다.

### 1-3. 램프 편집

partrig `colors.json`의 램프는 다음 두 곳에 쓰입니다.

- 부위마다 쓸 수 있는 재질
- 색 검사(회색 램프, 색상 이동)

편집은 넷입니다.

- **단계 색 바꾸기**: 바꾼 색을 쓰던 칸을 문서 전체에서 새 색으로 칠합니다. 픽셀 칸은 물론 모든 부위 모양의 칸도 바뀝니다. 지금의 `editColor`(팔레트 색 고치기)와 같은 길로 가고, 램프 목록도 함께 고칩니다.
- **단계 더하기, 빼기, 순서 바꾸기**: 뺀 색은 팔레트에 남습니다. 팔레트에서 지우는 것은 따로 하는 일입니다.
- **램프 새로 만들기, 이름 바꾸기, 지우기**
- **부위가 쓰는 램프 고르기**(`RigPart.ramps`)

### 1-4. 리그 자세에서 동작 컷으로

game-workbench `PART_RIG.md`의 순서를 따릅니다.

1. 리그 동작 단계(`motion-<UUID>`, `MotionPlan.kind: 'rig'`)는 확정한 06 판의 리그 레이어를 복사해 시작합니다. 모양 그림은 `blobs/`의 같은 파일을 가리킵니다.
2. 계획은 `MotionPlan.rig`(`RigMotionPlan`)입니다. 컷마다 하나씩인 `RigPose`와 컷마다의 `air`, `turn`, `hand`(`cuts`), 동작 전체의 `loop`, `ground`, `travel`, `hit`(타격 컷 id와 IK 사슬)를 담습니다. 핵심 자세만이 아니라 모든 컷을 적습니다. 컷 시간과 자세 이름은 `rows`에, 컷 id는 문서의 프레임 순서에 있습니다.
3. Python `plan`이 그리기 전에 계획 전체를 검사합니다. 일부 컷만 다시 지을 때도 앞뒤 컷과 루프 경계를 함께 검사하고, 적용은 대상 컷에만 합니다. 막는 것은 닿음, 바닥, 디딤 고정, 체중입니다. 꼭 보일 특징과 팔다리가 보이는지는 알림입니다. 이어서 계획을 모르는 다른 모델이 자세 그림을 봅니다.
4. Python `build`가 계획에 나온 각도마다 모양을 돌리고(RotSprite), 컷마다 자리를 정합니다. 코어는 결과를 다음 규칙으로 넣습니다.
   - 같은 부위, 같은 각도의 모양이 이미 있으면 그 모양을 다시 씁니다.
   - `touched`인 모양은 바꾸지 않습니다.
   - 새 모양만 더하고 `frames[컷]`과 `poses[컷]`을 씁니다.
   - M4 컷 ID 규칙대로, 컷이 이미 있으면 그 ID를 그대로 둡니다.
5. 모양마다 한 번 손질하고(1-2의 3), Python `outline`의 외곽선 정리 제안을 칸 단위로 받습니다. 제안은 모양 그림 안의 칸이며 `Proposal.shapeId`로 구분합니다.
6. 다른 모델의 동작 검토와 사용자 재생, 확정은 M4 동작과 같습니다.

**앵커와 기준점을 고치면** 칸은 그대로 두고 좌표만 바꿉니다.

- 앵커(부모에 매달리는 칸)를 `d`만큼 옮기면, 부모의 모든 모양에서 `anchors[이 부위]`를 옮깁니다. 기준 모양은 `d` 그대로, 돌린 모양은 그 모양의 `angle`만큼 돌린 `d`(반올림)입니다. 손질한 모양도 칸은 그대로이고 좌표만 바뀝니다.
- 기준점(이 부위가 도는 칸)을 옮기면 이 부위의 모든 모양에서 `pivot`을 같은 규칙으로 옮깁니다.
- 그다음 부모를 따르는 자리(`offset`이 있는 자리)를 위 식으로 다시 계산합니다. 손으로 놓은 컷과 이전한 컷은 이것으로 바로 다시 움직입니다.
- 앵커를 옮겨 한 컷에서라도 따라 움직인 부위는 그 부위와 자식의 `RigPart.pivot`과 뼈 `pivot`도 같은 칸만큼 옮깁니다. 그다음 `poses`가 있는 컷마다 `move`를 고쳐, 다시 지어도 그 컷에 지금 보이는 자리에 서게 합니다. 캔버스에 직접 놓인 부위는 제자리를 지키고, 따라 움직인 부위는 새 자리에 섭니다. IK로 도는 뼈는 각도가 달라질 수 있습니다.
- `poses`가 있는 컷은 「자세를 다시 지어야 함」이 됩니다. 「다시 짓기」는 같은 자세로 4번만 다시 합니다. 다시 쓰는 모양(손질한 모양 포함)의 자리는 새로 돌린 모양이 아니라 그 모양 자신의 `pivot`으로 계산합니다.
- 방향별 부위(08)에서 겹친 앵커와 기준점을 함께 끌면 `RigPart.joint`가 가리키는 뼈의 기준점도 같은 칸으로 옮깁니다. 해당 손발 관절과 편집 전에 겹쳤던 IK 끝점도 함께 옮깁니다. 뼈 이름으로 저장된 손끝·발끝은 편집 전 기준점과의 간격을 유지한 채 같은 변위만큼 옮깁니다. 이 변경은 한 번에 되돌리고 다시 적용할 수 있으며, 다시 검사는 옮긴 좌표를 씁니다. 따로 둔 IK 끝점은 그대로 두고, 앵커와 기준점을 따로 옮길 때는 이 규칙을 적용하지 않습니다.
- 기본 앞뒤 순서를 바꾸면 위의 순서 규칙대로 모든 컷이 따라갑니다.

7절의 이전 확인(부위 하나의 앵커와 앞뒤 순서를 고쳐 다시 움직여 보기)이 이 길을 씁니다. `rock_golem`에서 앵커와 기본 순서를 하나씩 바꿔 재생하고, 손질한 모양의 칸이 그대로인지 봅니다.

### 1-5. 단계마다의 문서

| 단계 | 작업본 문서 |
|---|---|
| 05 관절 | 04 판 그림(`pixel` 레이어)과, 부위 없이 `skeleton`만 있는 `rig-part` 레이어 하나. 사람은 관절 칸을 끌어 옮깁니다 |
| 06 부위 | 컷 하나. `rig-part` 레이어(부위, 기준 모양, 그 컷의 자리, 05의 `skeleton`, 칸 옮기기 `moves`)와, 04 그림을 숨긴 `reference` 레이어. 합친 그림이 04 판과 같아야 확정됩니다(막는 검사 `recompose`) |
| 07 방향 | 따로 그린 방향마다 컷 하나인 `pixel` 문서. 기준 방향은 06(또는 04) 그림이라 컷이 없습니다. 어느 컷이 어느 방향인지와 뒤집는 방향은 문서의 `directions`(`DirectionSet`)에 둡니다. 뒤집기는 게임이 그릴 때 합니다(기획 6-5) |
| 리그 동작 | 06 판의 리그 레이어를 복사한 문서. 컷마다 자리와 `poses`가 있고 이펙트 레이어(`fx.<이름>`)를 더할 수 있습니다 |

### 1-6. 옛 문서를 읽어 올리기

- **형식 판 1, 2 → 3:** 더할 값이 없습니다. 새 필드가 모두 선택 필드이기 때문입니다. 읽은 뒤 저장할 때 3으로 씁니다.
- **game-workbench 06 리그**(`aixel migrate`, M5-tools)는 아래처럼 옮깁니다.
  - 05: `skeleton.json`과 `05-joints/fit.json` → 05 판의 `skeleton`
  - 06: `06-parts/rig.json`, `parts/<부위>.json` → 06 판. 기호 줄(`rows`)은 `symbols`로 색을 찾아 모양 PNG로 바꿉니다. `edits`는 리그 레이어의 `moves`로 옮깁니다(`clearHidden` 포함).
- **partrig 데이터 폴더**(`parts/parts.json`, `parts/<부위>.<모양>.json`, `motions/<동작>.json`, `colors.json`)는 리그 동작 단계로 옮깁니다(`readPartrig`).
  - 색: `parts.json`의 `palette`(.gpl)와 `colors`(색 파일)를 데이터 폴더 기준으로 읽습니다. 기호의 뜻(`outline`, `stone.2`)을 색 파일로 풀고, 모든 색이 .gpl 팔레트에 있는지 확인합니다. `colors.json`은 `ramps`가 됩니다.
  - 모양: 칸 줄이 있는 변형을 먼저 풀고, 복제 모양(`from`)은 원본의 칸과, 자기에게 없으면 원본의 `ref`와 `anchors`를 받은 뒤 `remap`으로 색을 바꿉니다(`resolveCopies`). 복제 모양에 칸 줄도 있으면 결과와 같아야 합니다.
  - 컷: `motions`의 프레임은 컷과 자리가 됩니다. `anchor`가 있는 자리는 `offset`을 남겨 부모를 따르는 자리로 둡니다. 레이어 번호는 `parts` 순서, 셀 z는 자리의 `z`입니다.
  - 자세: 원본 뼈대(`rig.json`)와 자세 계획(`plans/<동작>.json`)이 함께 있고 프레임 수가 맞으면 뼈대는 `skeleton`, 계획은 `poses`와 `MotionPlan.rig`로 잇습니다. 없으면 기준 모양의 `ref`와 부모 모양의 `anchors`로 사용자 지정 뼈대를 만듭니다. 각 컷은 기존 모양과 부위별 z를 유지합니다. 부모를 따르던 부위는 상대 이동으로 기록하고, 캔버스에 직접 놓은 부위는 `RigPose.fixedParts`에 기록합니다. 돌린 모양(`p130_5`)은 이름의 각도를 그 뼈의 `rot`(부모와의 각도 차이)으로 적어, 뼈가 그 컷에 그린 기준점에 서고 더 돌리면 그 컷의 자세에서 출발하게 합니다. 그 각도의 그림은 기존 모양을 그대로 씁니다. 각도가 없는 이름의 모양만 `attach`로 바꿔 끼웁니다. 이렇게 복원한 계획(`RigMotionPlan.reconstructed`)의 기존 반복과 외곽선 지적은 경고로 남기고, 다시 지을 컷의 새 픽셀은 검사합니다. 다시 지은 컷에서도 지적 칸 둘레 3×3이 마지막 확정 판의 그림과 같으면 원래 그림의 지적으로 보고 경고로 둡니다. 얇아짐 지적은 부위 전체에 대한 지적이라, 그 모양이 확정 판에 그대로 있을 때만 경고로 둡니다. 짓기와 다시 검사가 같은 확정 판과 견주므로, 같은 그림의 지적은 두 곳에서 같게 보입니다.
- **손수정 확인:** 옮긴 결과를 마지막 손수정본과 견줍니다.
  - 06: `06-parts/<char>.aseprite`. 최종 합친 그림과 부위마다의 픽셀을 봅니다. 그래야 뒤에 가린 손수정까지 확인됩니다.
  - 동작: 동작 `.aseprite`의 프레임마다 픽셀과 시간을 봅니다.
  - partrig 파일은 타일맵 레이어입니다(`rock_golem.aseprite`: 타일맵 레이어 12개, 셀 96개). 지금 aixel의 Aseprite 읽기는 타일맵 셀에서 멈추므로, M5-tools가 견주기용으로 타일맵을 읽는 함수를 더합니다. `aseprite.ts`에 덧붙이기만 하고, 들여오기(`importAseprite`)의 동작은 바꾸지 않습니다.
  - 다르면 원래 편집본을 그대로 두고 「이전 완료」 표시를 미룹니다(기획 7절). 맞으면 라이브러리에 게임으로 보낼 묶음 v1을 씁니다.

## 2. 단계 값

- `src/shared/rig.ts`가 단계 이름을 정합니다: `RIG_STAGES = ['05-joints', '06-parts']`, `DIRECTIONS_STAGE = '07-directions'`, 화면 이름 `RIG_STAGE_LABELS`(「05 관절」, 「06 부위」, 「07 방향」). `StageBranch`에는 이미 `rig`, `directions`, `motion`이 있어 고치지 않았습니다.
- 그래프는 M5-tools가 `src/core/stages/character.ts`에 더합니다. 아래 값은 제안이며, M5-tools가 실제로 돌려 보고 바꿔도 됩니다.

| 단계 | branch | runner | inputs | editable | 비고 |
|---|---|---|---|---|---|
| 05 관절 | `rig` | `ai` | 04 | 예 | `propose`로 초안을 만들고 AI가 그림에 맞춥니다. 사람이 끌어 고치고 확정 |
| 06 부위 | `rig` | `script` | 05 | 예 | `recut`가 자르고 채웁니다. 가려진 곳 그리기와 지적 고치기는 AI 실행 |
| 07 방향 | `directions` | `ai` | 06(부위 캐릭터) 또는 04 | 예 | 방향마다 그림 AI 후보 → `direction-fit` → 다른 모델 검토 → 손질(아래 07 절차) |
| 리그 동작 | `motion` | `ai` | 06 | 예 | `motion-<UUID>`, `MotionKind` `rig` |

- **부위 캐릭터인지:** 05와 06은 부위로 움직일 캐릭터에만 있습니다. M5-tools가 에셋 `meta.json`의 선택 필드 `partRig`(`biped`, `quadruped`, `custom`)에 두기로 정했습니다. 없는 옛 에셋은 종전대로입니다. 05가 `skeleton.body`를 이 값으로 채우고, 다르면 검사가 막습니다. 편집기도 리그 기능을 보일지 이 값으로 정합니다.
- **방향 세트가 있는지:** 07은 방향 세트가 있는 캐릭터에만 있습니다(game-workbench `status.py`가 요청의 `directions`를 보는 것과 같음). 세트는 에셋 `meta.json`의 선택 필드 `directionSet`(`top-down`, `quarter`)에 둡니다. 없으면 04(부위 캐릭터면 06)가 마지막 단계입니다. 새 에셋 화면에서 고르거나, 나중에 단계 화면의 「방향 그림 더하기」(`addDirections`)로 더합니다. 옆모습 게임과 프로필 없는 캐릭터는 세트를 쓰지 않고, 쿼터뷰 세트는 부위 캐릭터와 함께 쓰지 않습니다(`directionSetProblem`). 게임에서 옮겨 온 방향 그림(`assetFields.directions`)이 있는 에셋에도 더하지 않습니다.
- **07 절차**(game-workbench `07-directions.md`):
  - 방향 묶음은 `top-down`(기준 `e`나 `s`, 쓸 수 있는 방향 `e s n w`)과 `quarter`(기준 `se`, `se ne sw nw`)입니다(`DIRECTION_SETS`). `drawn`에는 기준 방향을 빼고 따로 그린 방향만 둡니다. 뒤집는 방향은 그린 방향이 아니어야 하고, 기준이나 그린 방향을 가리켜야 합니다. 내보낼 때 `asset.json`의 `drawn`에는 기준 방향을 앞에 더합니다.
  - 그리기 전에 참조 둘을 준비합니다. 첫째는 방향용 참조(그 각도의 몸 모양), 둘째는 확정 그림입니다. 요청에는 그 각도에서 보일 것과 가려질 것, 무기를 쥔 손을 적습니다. 부위 캐릭터면 관절 기준 자세와 장비를 지키라고 적습니다.
  - `direction-fit`으로 맞춘 뒤, 다른 모델이 기준 그림과 결과만 보고 같은 캐릭터인지, 정말 그 방향을 보는지 판단합니다. 그다음 `direction-check`의 숫자 검사를 봅니다.
- `runs.ts`에 더한 것:
  - `RunTask` `stage`에 `rig?: RigRunJob`이 붙습니다. `job`은 `draw-hidden`이나 `fix-look`이고, 대상 부위를 `parts`로 받습니다.
  - 같은 자리에 `directions?: Direction[]`가 붙습니다(그릴 방향만 고르기).
  - Python 단계 스크립트는 지금처럼 `RunWorker` `{ type: 'app', job: 'script' }`로 돕니다.
- `stages.ts`에 더한 것: `Proposal.shapeId`. 이 값이 있으면 제안 칸은 그 모양 그림 안의 칸입니다.
- `motions.ts`에 더한 것: `MotionKind`의 `rig`, `MotionPlan.rig`.
- `keys.ts`에 더한 것: `KeyGrant.parts`. 이 값이 있으면 리그 편집 도구가 다른 부위의 모양, 자리, 앵커를 거절합니다(06 「이 부위만 다시」). 컷을 묶는 `cuts`와 함께 쓸 수 있습니다.
- 단계 파일:
  - `stages/06-parts/look.json`: `RigLookJson`. 검사 결과라 되돌리기 대상이 아닙니다. 지금 리그의 해시가 `rigHash`와 다르면 「지난 결과」로 보입니다.
  - `stages/06-parts/look-accepted.json`: `RigLookAccepted[]`. 사람이 넘어가기로 한 지적과 까닭입니다. 다음 검사에서도 빼고, `look.json`의 원문 답과 함께 찾아볼 수 있습니다.
  - 칸 옮기기와 방향 대응은 단계 파일이 아니라 문서에 있습니다(1-1).
- **06 독립 검토 규칙**(game-workbench `06-parts.md`):
  - 다른 모델에게는 부위 이름만 알려 주고 같은 그림으로 두 번 따로 묻습니다. 팔다리가 넷보다 많으면 넷 이하씩 나눠 묻습니다(`asks`).
  - 두 번 모두 같은 부위와 종류를 짚었거나(`both`), 한 번이라도 `visible`로 적은 지적만 알림으로 올립니다.
  - `look-accepted.json`에 있는 지적은 알림에서 빼고 까닭을 남깁니다.

## 3. Python 경계

코어가 실행 폴더에 파일을 꺼내고 `python/rig.py <mode> <폴더>`를 부릅니다. Python은 문서를 모릅니다. 결과는 `out/` 아래에 쓰고, 마지막으로 `out/result.json`(`RigPyResult`)을 씁니다. 코어는 결과를 편집 묶음 하나로 넣습니다(기획 4-7).

- `sourceHash`는 폴더를 꺼낸 문서의 해시입니다. 칸 옮기기와 방향 대응이 문서 안에 있어서 해시 하나가 모든 입력을 가리킵니다.
- 넣기 직전, 저장 잠금 안에서 작업본 해시, 실행 열쇠가 아직 유효한지, 실제로 달라지는 부위와 컷이 열쇠 범위 안인지(4절)를 다시 확인합니다.
- 변환은 `rigFolderIo.ts`(`68a6a53`)에 있습니다. `writeRigFolder`, `readRigFolder`, `writePartrig`, `readPartrig`, `writePoses`, `fitFromSkeleton`, `applyFit`.
- `poses.json`은 계획 파일 하나입니다. 다시 짓는 컷이 일부여도 모든 컷을 담고, 대상 컷은 `args.cuts`(컷 id)로 줍니다. Python이 이 파일을 rig2d 키와 계획 검사 입력으로 각각 바꿉니다.

```text
<실행 폴더>/
  in.json          RigPyRequest: mode, sourceHash, args
  base.png         기준 그림(몸 레이어만 합친 것)
  rig.json         RigFolderJson: game-workbench 06-parts/rig.json v1 모양 그대로
  parts/<부위>.json RigFolderPart: {at, rows}
  fit.json         05에서만
  moves.json       06에서만: 문서의 moves를 꺼낸 것(rig.json의 edits와 같음)
  poses.json       리그 동작: 계획 파일 하나(RigPosesJson, game-workbench plans/<동작>.json 모양)
  shapes/          리그 동작: 지금 있는 모양 (partrig parts.json, <부위>.<모양>.json, angle 포함)
  out/             Python의 결과
```

| mode | args | 결과(`out/`) | 옮겨 올 곳 |
|---|---|---|---|
| `propose` | — | `fit.json` | `split.py --propose` |
| `joints` | `limb?`(뼈 이름 앞부분) | `review/joints-8x.png`, `review/joints-<limb>-16x.png`, `checks.json` | `split.py --joints` |
| `recut` | — | `rig.json`(thickness 포함), `parts/*.json`, `recompose.png`, `review/*.png`, `checks.json` | `split.py --recut` |
| `fill-hidden` | — | `parts/*.json`, `checks.json` | `split.py --fill-hidden` |
| `draw-hidden` | `parts?` | `draw/<부위>-v<n>.in.png`, `.prompt.txt`, `.in.json`, `draw/whole.png` | `split.py --draw-hidden` |
| `take-drawn` | `name` | `parts/<부위>.json`, `draw/<name>.take.json` | `split.py --take-drawn` |
| `look-input` | `group?` | `look/*.png`, `look/prompt.txt` | `split.py --look`(모델을 부르는 일은 코어의 실행기가 함) |
| `plan` | `keep?`(꼭 보일 색) | `check.json`, `sheet.png`, `feedback.md` | `rigmotion.py plan`, `motion_check.py` |
| `build` | `keep?`, `cuts?`(다시 지을 컷 id) | `parts/parts.json`, `parts/<부위>.<모양>.json`(새 모양만), `motions/<동작>.json`(프레임 `label`은 컷 id), `check.json` | `rigmotion.py build`, `rig_partrig.py` |
| `outline` | `shapes?` | `proposals.json`(모양 칸 제안) | `rigmotion.py rigoutline` |
| `direction-fit` | `direction`, `candidate`, 모형이 있으면 `targetHeight`, `targetBottom`, `targetCx`(M10f: 모형을 그 방향으로 돌려 투영한 키, 발 줄, 가운데) | `<방향>.png` | `directions.py <방향> --from` |
| `direction-check` | — (모형이 있으면 작업 폴더의 `targets.json`을 읽음) | `checks.json`, `review/directions.png` | `directions.py --check` |
| `turn` | `bone`, `degrees`(각도 글자 배열, 예: `["-15", "0", "15"]`), `pose`(이 컷 자세 전체의 JSON 글자: `rot`, `world`, `move`, `ik`, `attach`(null만), `order`. 06은 `"{}"`. 고른 뼈는 이 자세를 푼 각도에서 돌고, 그 뼈가 든 IK 사슬은 푼 각도로 고정) | `turn/<i>.png`(각도 차례, 캔버스 크기 1배) | `rig2d.compose`(편집기의 「±15° 돌려 보기」) |

- 검사 결과 `checks.json`은 지금 단계들처럼 `StageCheck[]`로 바꿔 넣습니다. 06에서 막는 검사는 game-workbench와 같이 `recompose`(0칸)와 `crumbs`(0)이고, W75부터 `partReach`(모형보다 넓은 부위: 가려진 칸이 그 부위 모형 윤곽에서 6칸 넘게 벗어난 수가 30칸과 윤곽 칸 수보다 많음, 까닭을 적으면 넘김)도 막습니다. `partReach`는 `model.json`이 있을 때만 냅니다. `aseprite` 검사는 Aseprite를 쓰지 않으므로 뺍니다. 나머지(`joints`, `misassigned`, `emptyParts`, `whole`, `stub`, `flex`, `look`)는 알림입니다.
- 「칸 하나를 누가 그렸나」(`rigwhere`)는 Python을 부르지 않고 코어가 문서의 자리에서 바로 셉니다.
- 쓰지 않는 것: Aseprite 실행과 Lua, game-workbench 경로, `status.py`의 상태 기록. 상태는 aixel 단계가 압니다.

## 4. AI 도구

`pixel_*`와 같은 MCP 서버에 `RIG_TOOLS`를 더합니다. 인자는 `RigToolArgs`입니다.

| 도구 | 하는 일 | 쓸 수 있는 단계 |
|---|---|---|
| `rig_read` | 부위 트리, 앵커와 기준점, 앞뒤 순서, 모양 목록, 가려진 곳 상태, 뼈대, 한 컷의 자리와 자세. 크게 그린 그림과, 요청한 모양의 칸 색 글자 격자를 함께 줍니다(약속 6) | 모두 |
| `rig_where` | 한 컷의 캔버스 칸을 어느 부위, 어느 모양의 어느 칸이 그렸는지 | 모두 |
| `rig_checks` | 그 단계의 리그 검사 | 모두 |
| `rig_set_joints` | 관절, IK 끝, 끝 칸 옮기기 | 05 |
| `rig_shape_cells` | 모양 그림의 칸 칠하기. 06 기준 모양은 가려진 칸만 됩니다 | 06, 리그 동작 |
| `rig_move_cells` | 기준 그림의 칸을 다른 부위로. 합친 그림이 바뀌면 거절 | 06 |
| `rig_set_part` | 부위의 앵커, 기준점, 기본 앞뒤 순서 | 06, 리그 동작 |
| `rig_set_placement` | 한 컷에서 한 부위의 모양, 자리, 앞뒤 | 리그 동작 |
| `rig_pose` | 컷의 자세를 정하고 그 컷을 다시 짓기(1-4의 4) | 리그 동작 |
| `pixel_set_ramp` | 램프 단계 바꾸기(1-3) | 모두 |

편집 도구는 모두 기획 6-4의 약속 여덟 가지를 지킵니다.

- 바꿀 값마다 지금 값(`before`)을 같이 받고, 하나라도 다르면 아무것도 바꾸지 않습니다.
- 직전 결과의 해시(`baseHash`)를 받아, 그사이 문서가 바뀌었으면 거절합니다.
- 한 번의 호출은 모두 적용되거나 하나도 적용되지 않습니다.
- 되돌리기는 지금의 `pixel_undo`로 합니다.
- 결과에는 바뀐 컷의 전후 그림을 붙입니다.
- 팔레트 밖 색과 확정한 판은 도구가 막습니다.
- 열쇠 범위는 실행 열쇠가 정합니다. `stageId`가 위 표의 단계를 정하고, `cuts`가 컷을, `parts`가 부위를 묶습니다. 인자에 적힌 부위와 컷이 아니라 **실제로 달라지는** 부위와 컷으로 확인합니다. 도구는 편집을 사본에 먼저 적용하고 그림이 달라지는 부위와 컷을 모두 구합니다.
  - 모양 칠하기: 그 모양을 쓰는 모든 컷이 달라집니다. 범위 밖 컷도 쓰는 모양이면 거절하고, 「컷 5도 이 모양을 써서 고칠 수 없습니다. 모양을 복제해 이 컷에만 쓰세요」처럼 까닭을 적습니다.
  - 칸 옮기기: 주는 부위와 받는 부위가 모두 범위 안이어야 합니다.
  - 자세, 앵커, 기준점: 따라 움직이는 자식 부위까지 셉니다.
  - 램프 편집과 기본 앞뒤 순서: 문서 전체가 달라질 수 있어, 달라지는 것이 모두 범위 안일 때만 됩니다.
- 임의 스크립트는 받지 않습니다. `rig_pose`는 정해진 Python `build`만 앱 안에서 부릅니다.

거절 문구는 쉬운 한국어로 까닭을 씁니다. 예: 「이 칸은 보이는 칸이라 06에서 바꿀 수 없습니다(합친 그림이 달라짐)」.

### 4-1. AI 실행의 리그 편집 받아들이기

AI 실행은 따로 떨어진 AI 작업본에 씁니다. 받아들이면 `takeRun`이 그 결과를 사람의 작업본으로 옮깁니다. 지금 `compareRun`은 `pixel`과 `fx` 셀만 견주고 `takeRun`은 칸 편집만 옮기므로, 리그만 고친 실행은 받아들여도 아무것도 들어가지 않습니다. M5-rig가 `src/core/aiDraft.ts`에 리그 경계를 더합니다.

- `compareRun`은 실행 시작 때, AI 결과, 지금 작업본의 리그 레이어를 견주어 달라진 부위와 컷을 글로 보여 줍니다(「부위 2개, 컷 3개가 바뀜」).
- M5에서는 동시 리그 편집을 합치지 않습니다. 지금 작업본의 리그(리그 레이어와 `ramps`)가 실행을 시작할 때와 같을 때만, AI 결과의 리그 변경을 편집 묶음 하나로 적용합니다. 해시와 실행 상태를 저장 잠금 안에서 확인합니다.
- 그사이 사람이 리그를 고쳤으면 적용하지 않고 까닭을 적습니다. 예: 「실행을 시작한 뒤 이 리그를 고쳐서 AI 결과를 그대로 넣을 수 없습니다. 다시 견주거나 실행을 다시 하세요」. 칸 편집은 지금처럼 따로 받아들일 수 있습니다.

## 5. 내보내기 묶음: v2 그대로, 리그 요약과 방향 그림만 더함

리그 자료는 aixel 라이브러리에만 둡니다(기획 5-3절, 10절 표). 편집 원본, `rig.json`, 부위 JSON, 부위 레이어 PNG는 묶음에 넣지 않습니다. 게임 코드는 `rig.json`을 읽지 않고, game-workbench 목록은 M3부터 `export.json.rig` 요약을 씁니다. 그래서 묶음 v3는 없습니다.

```text
exports/<assetId>/
  export.json               version 2, rig 요약 포함
  asset.json                directions 포함(방향이 있을 때)
  기준그림.png               확정 판의 합친 그림
  기준그림-<방향>.png         직접 그린 방향마다
  <동작>.png                 리그 동작도 지금처럼 가로 시트(컷 ID)
```

- `export.json.rig`는 문서에서 씁니다. `body`는 `skeleton.body`이고, `weaponPart`는 무기 부위가 있는지, `hasPartRig`는 부위가 하나라도 있는지입니다.
- 리그 동작의 partrig 자료(돌린 모양, 자세)도 묶음에 넣지 않습니다. 게임은 시트만 재생합니다.
- `.aseprite`는 넣지 않습니다(기획 6-5).
- 방향(방향 전용 v2 확장): 기준 방향의 그림은 `기준그림.png` 하나뿐이고 `기준그림-<기준 방향>.png`는 만들지 않습니다. `기준그림-<방향>.png`는 따로 그린 방향(`DirectionSet.drawn`의 키)마다 하나입니다. 뒤집는 방향은 파일이 없습니다. `asset.json.directions.drawn`은 기준 방향을 앞에 더한 목록입니다.
- 묶음 규격 문서(game-workbench `docs/design/ai-asset-tool/export-bundle-spec.md`)의 방향 확장은 M5-tools(codex-a)가 더합니다. game-workbench 가져오기가 방향 그림을 받게 하는 일은 M5-gw(codex-b)가 합니다.
- `rigFolderIo.ts`의 `writeRigFolder`와 `writePartrig`는 Python 실행 폴더와 이전 비교에만 씁니다. 내보내기에는 쓰지 않습니다.

## 6. 조각 나누기

지시서의 경계가 맞습니다. 파일 경계를 아래처럼 더 자르기를 제안합니다.

| 파일 | 맡는 조각 |
|---|---|
| `src/core/methods/pixel/document.ts` 리그 부분(읽기와 쓰기, 형식 판 3) | M5-rig |
| `src/core/methods/pixel/rigChanges.ts`(새 파일: 칸 옮기기, 가려진 곳, 모양 목록, 앵커와 순서, 자리, 램프 편집 묶음) | M5-rig |
| `src/core/methods/pixel/rigFolderIo.ts`(새 파일: 문서 ↔ 실행 폴더 변환, 기호 줄 ↔ PNG, partrig 자료 읽기) | M5-rig. M5-tools가 단계와 이전에서 부르므로 가장 먼저 커밋합니다 |
| `src/core/ai/rigTools.ts`(새 파일), `src/core/ai/tools.ts`에 등록 한 줄 | M5-rig |
| `src/renderer/editor/` 리그 화면 | M5-rig |
| CLI의 리그 읽기와 고치기 명령 | M5-rig |
| `python/rig.py`와 그 아래 모듈 | M5-tools |
| `src/core/stages/`(05, 06, 07, 리그 동작 갈래), `resources/stages/05-joints.md`, `06-parts.md`, `07-directions.md`, 동작 지침의 리그 갈래 | M5-tools |
| `src/core/exportBundle.ts`, `src/core/methods/pixel/index.ts`의 내보내기(v2, 리그 요약과 방향 그림) | M5-tools |
| `src/core/migrate.ts`와 `aixel migrate`의 리그 이전 | M5-tools. 변환은 `rigFolderIo.ts`를 씁니다 |

겹칠 수 있는 곳이 세 군데 있습니다.

- **`rigFolderIo.ts`:** M5-tools의 단계와 이전 코드가 이 파일에 기댑니다. 그래서 M5-rig가 2단계 첫 커밋으로 변환을 내고 커밋 번호를 알립니다. 그 전에 M5-tools는 `rigFolder.ts`의 타입만 보고 Python 쪽부터 합니다.
- **`src/core/stages/motions.ts`:** 리그 동작의 계획 저장은 M5-tools가 맡고, 편집기에서 「다시 짓기」를 누르는 길은 M5-rig가 맡습니다. M5-rig는 `rig_pose`와 같은 코어 함수를 `rigChanges.ts`에 두고, M5-tools는 Python `build`를 돌린 뒤 그것을 부릅니다.

  ```ts
  rebuildCuts(doc: PixelDocument, ctx: MethodContext, opts: {
    layerId: string
    cuts: string[]                 // 다시 지을 컷 id
    plan: RigMotionPlan            // 계획 전체. 대상 컷의 poses[cut]를 이것으로 씀
    built: { parts: PartrigPartsJson; variants: PartrigVariantJson[]; motion: PartrigMotionJson }  // build의 out/
  }): Promise<EditChange[]>        // 편집 묶음 하나의 변경들
  ```

  `motion.frames[].label`은 컷 id입니다. 같은 부위와 각도의 모양이 있으면 다시 쓰고, `touched` 모양은 바꾸지 않고, 새 모양만 더하고, 대상 컷의 자리와 `poses`만 씁니다. 대상 밖 컷의 자리를 건드리면 던집니다.
- **`src/core/methods/pixel/frameChanges.ts`:** 컷 복제와 삭제가 `poses`와 `directions`를 함께 다루도록 M5-rig가 고칩니다.
- **`src/shared/api.ts`, preload, `src/main/index.ts`:** 둘 다 덧붙이기만 합니다.

## 7. 아직 정하지 않은 것

- **부위 캐릭터라는 값을 둘 곳:** M5-tools가 정해 리드에게 알립니다(2절).
- **05 화면 시안:** 리그 화면 시안(`3-3-editor-rig`, `3-3a-anchors-off`, `3-3b-check2-merged`)에는 06 부위와 앵커만 있고 05 관절 화면은 없습니다. 05는 시안의 문법(상태는 글로, 화면이 움직이지 않음)대로 M5-rig가 만들고 사진으로 보고합니다.
- **`plan`의 다른 모델 보기:** 계획 검사의 「다른 모델이 자세 그림을 봄」은 M4 동작 검토(`clip.py look`과 같은 길)를 그대로 씁니다. 실행기에 새 일을 더하지 않는다고 봅니다. 다르게 해야 하면 M5-tools가 알립니다.
