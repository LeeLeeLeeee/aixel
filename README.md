# aixel

게임에 쓸 그림 에셋을 AI에게 요청하고, 단계마다 결과와 검사를 확인하고, 직접 고치는 데스크톱 앱입니다. 지금은 M0 판입니다. 라이브러리, 픽셀 문서, 저장과 기록, 내보내기 묶음까지가 코어에 있고, 앱 창은 라이브러리의 에셋 목록만 보여 줍니다. 편집기(M1)와 단계 화면(M2)은 아직 없습니다.

기획: game-workbench 저장소의 `docs/design/ai-asset-tool/plan.md`. 내보내기 묶음 규격: game-workbench의 `docs/design/ai-asset-tool/export-bundle-spec.md`.

## 실행

```sh
npm install          # .npmrc의 legacy-peer-deps로 설치합니다(npm 10의 peer 계산 오류 우회)
npm run dev          # 앱 창
npm run build        # out/ 에 앱과 CLI를 빌드
npm run typecheck
npm test             # 코어 단위 시험(vitest)
npm run test:e2e     # 빌드하고 앱 창 시험
```

앱은 마지막으로 연 라이브러리를 엽니다. 환경변수 `AIXEL_LIBRARY`가 있으면 그 폴더를 엽니다.

시험은 Pillow와 NumPy가 든 Python 3.10 이상을 자동으로 찾습니다. `AIXEL_TEST_PYTHON`에 실행 파일 경로를 지정하면 해당 Python만 검사합니다. 지정한 Python을 쓸 수 없으면 Python이 필요한 시험만 준비물이 없는 것으로 처리합니다.

저장소 밖의 준비물이 필요한 시험 파일은 맨 위에서 `requirePrereqs(...)`로 선언합니다(단위 시험은 `tests/testPrereqs.ts`, 화면 시험은 `tests/e2e/prereqs.ts`). 손으로 켜는 시험은 `requirePrereqsWhen('<켜는 변수>', ...)`로 선언해, 그 변수를 줄 때만 준비물을 요구합니다. 이번에 고른 시험(화면 시험은 `-g` 같은 이름 필터까지 적용한 결과)이 선언한 준비물 중 하나라도 없으면, 시험을 시작하기 전에 없는 것을 모두 알리고 실패합니다. Playwright에서 `--reporter`로 출력 형식을 바꿔도 준비물 검사는 유지됩니다. 건너뛰려면 `AIXEL_TEST_SKIP_MISSING=onboarding,gw`(또는 `all`)를 줍니다. 그때는 해당 파일의 시험이 이유를 달고 건너뜁니다(단위 시험은 파일을 읽지 않고 이유 한 줄로 남습니다).

| 준비물 | 환경변수 | 기본 위치 |
|---|---|---|
| python | `AIXEL_TEST_PYTHON` | PATH·pyenv·Homebrew에서 자동으로 찾음 |
| onboarding | `AIXEL_W74_ONBOARDING` | `~/agent-lab/_lead/w69/kit/온보딩` |
| dali | `AIXEL_E2E_DALI_SOURCE` | `~/agent-lab/_lead/w100p/b11-lib/library` |
| gw, gw-app | `AIXEL_GW_ROOT` | 이 저장소 옆 `../game-workbench`(gw는 시험이 읽는 파일 목록 `GW_FILES`가 모두 있어야 하고, gw-app은 그 안의 `app/out` 빌드) |

워크트리에는 옆에 game-workbench가 없으므로 `AIXEL_GW_ROOT`를 지정합니다. 상대 경로는 시험을 시작한 폴더 기준입니다. game-workbench 파일을 새로 읽는 시험은 `gwFile`로 경로를 만들고 그 파일을 `GW_FILES`에 더합니다.

`AIXEL_E2E_SHOTS`처럼 그림을 남기는 폴더 변수(`tests/testRun.ts`의 목록)를 주면, 실행마다 그 아래 `<YYYYMMDD-HHMMSS>-<가지>-<임의 6자>` 폴더에 씁니다. 실행기가 이름을 정하며 외부에서 넘긴 `AIXEL_TEST_RUN`은 무시합니다. 같은 초에 시작한 실행끼리도 폴더가 겹치지 않습니다. Playwright 결과도 `test-results/<같은 이름>`에 남으므로 이전 실행의 그림을 덮지 않습니다.

`QUIET_WINDOW=1`을 주면 앱이 Dock에 나오지 않고 맨 앞으로 오지도 않아, 쓰던 창의 포커스를 가져가지 않습니다. 창은 투명하고 마우스도 통과하므로, 화면은 Playwright 같은 도구로 찍어서 봅니다. 화면 시험은 이 값을 자동으로 넣습니다. 확인하려고 앱을 직접 띄울 때도 `QUIET_WINDOW=1 npm start`처럼 씁니다.

## 화면 없는 명령

`npm run build` 뒤에 `bin/aixel`로 부릅니다.

```sh
bin/aixel init <라이브러리> [--name 이름]
bin/aixel import-picture <라이브러리> <그림.png> [--name 이름] [--kind character] [--palette 팔레트.gpl|asset.json]
bin/aixel confirm <라이브러리> <assetId>     # 사람이 작업본을 판으로 확정
bin/aixel export <라이브러리> <assetId>      # exports/<assetId>/ 에 내보내기 묶음
bin/aixel list <라이브러리>
```

`import-picture`는 그림 한 장(예: 등록된 캐릭터의 `기준그림.png`)을 새 픽셀 에셋의 04 손질 작업본으로 들여옵니다. 같은 폴더에 `asset.json`이 있으면 이름(`displayName`)과 팔레트(`palette.colors`)를 거기서 읽습니다. 확정은 하지 않습니다. `.aseprite` 읽기는 M1입니다.

## 라이브러리 폴더

```text
<라이브러리>/
  library.json                    schemaVersion, libraryId, 이름
  assets/<assetId>/
    meta.json                     종류, 그림 방식, 제작 이름, 동작 이름별 motionId, 마지막 내보내기 판
    blobs/<sha256>.<ext>          그림과 그 밖의 파일(모델 파일 등). 내용 해시 이름으로 한 번만 씀
    stages/<단계>/
      draft.json                  작업본(기획의 document.json). 맨 위에 schemaVersion
      edits/<묶음 id>.json        편집 묶음 기록
      versions/v<N>.json          확정한 판. 다시 쓰지 않음
  profiles/<gameId>.json          게임 프로필(게임 앱이 씀, aixel은 읽기만)
  exports/<assetId>/              공개한 내보내기 묶음(export.json, asset.json, 기준그림.png)
```

게임 프로필은 기존 `style` 설명을 유지하고, 선택한 기본 화풍을 `styleRef: { styleId, version }` 또는 `styleRef: null`로 기록합니다. aixel은 라이브러리 `styles/<styleId>/vN.json`에서 지정된 판을 읽습니다.

## 코어 (`src/core`)

Electron을 모르는 TypeScript입니다. 앱과 CLI가 같은 코어를 씁니다.

- **저장 순서.** 새 blob, 편집 기록, 마지막에 `draft.json`을 임시 파일에 써서 이름 바꾸기. 중간에 꺼지면 옛 작업본이 그대로입니다(`fsx.ts`, `stage.ts`).
- **편집 묶음.** id, 누가(`human`, `run:<id>`, `tool:<이름>`), 언제, 이유, 바꾸기 전과 뒤 문서 해시, 바꾼 내용. 바꾼 내용은 그림 방식의 바꾸기(픽셀은 `cells`: 칸마다 before와 after)나 경로로 값을 바꾸는 `value`입니다. `value`는 칸이 없는 장면 값(3D)도 담습니다. 사람이 아니면 이유가 꼭 있어야 하고, 되돌리기와 다시 하기는 최근 묶음부터 합니다(`edits.ts`, `stage.ts`).
- **편집 약속.** 문서 해시가 그사이 바뀌었거나 칸 하나라도 before가 다르면 아무것도 바꾸지 않습니다. 팔레트 밖 색은 거절합니다. 판 확정은 사람만 합니다.
- **픽셀 문서.** 레이어 종류 넷: `pixel`(프레임마다 셀), `rig-part`(부위 트리, 앵커와 기준점, 모양 목록, 프레임마다 배치와 색 바꾸기), `fx`(이름이 `fx.`로 시작, 기준 그림과 몸 검사에서 빠짐), `reference`(밑그림, 편집 안 함). `methods/pixel/document.ts`.
- **그림 방식 등록.** 바탕은 문서 속을 모릅니다. 방식이 열기(문서 확인), 자기 바꾸기 적용, 미리보기 PNG, 검사 위치 찍기, 내보내기 파일을 줍니다(`method.ts`). 지금은 픽셀 하나가 등록됩니다.
- **내보내기 묶음.** 확정한 마지막 판으로 숨은 임시 폴더에 다 쓰고, 다시 읽어 해시를 확인한 뒤 이름을 바꿔 공개합니다. 내보내기 판은 늘기만 하고 동작의 motionId는 바뀌지 않습니다(`exportBundle.ts`).
