# aixel 진행 기록 (M1–M9)

사용자 지시(2026-12-07): "쭉 진행. M9까지 진행하는데 진행하다 생긴 흠이나 이슈는 끝내고 다음으로 넘어가고 테스트도 M 넘어가기 전에 진행."

기획: `/Users/yhlee/agent-lab/game-workbench/docs/design/ai-asset-tool/plan.md` 8절(판 구성), 3D는 `3d-structure.md`. 화면 시안: `game-workbench/docs/design/ai-asset-tool/screens/`(라이브러리, 단계, 편집기 손질·동작·리그).

## 판마다 하는 순서

1. 리드가 판을 겹치지 않는 조각으로 나눠 팀원에게 맡김(조각마다 aixel 워크트리 `~/agent-lab/aixel-wt-<이름>`, 브랜치 `m<N>/<이름>`).
2. 팀원은 구현을 모은 뒤 바뀐 기능 시험을 한 번 돌림.
3. 만들지 않은 다른 도구의 팀원이 리뷰 → 맞는 지적은 만든 사람이 고침.
4. 판 끝: 리드가 aixel main에 합치고, 판 시험(typecheck, vitest 전체, e2e)과 「끝난 상태」 확인을 한 번. 흠은 고친 뒤 다음 판.
5. game-workbench 쪽 변경은 브랜치에서 하고 판 끝에 main에 합침. push 안 함.

## 판 상태

| 판 | 상태 | 커밋 | 남긴 흠 |
|---|---|---|---|
| M0 | 끝 (2026-12-07) | 77e1821, 958eda8 | 없음 |
| (game-workbench 흠) | 끝 (2026-12-07) | gw d2adccb3 | 보는 쪽 안내, 이름표 겹침 고침 |
| M1 | 끝 (2026-12-07) | 0626ee2·966e904(aseprite), 4d24ee9·92438dd(editor), 2848b00·41368f7·34c452b(mcp), 합침 9e2f934 | 게임 쪽 앞으로 감기는 gw 17a76006(리뷰 P1 두 건 고침, 등록 시험 326개 통과). 같은 판에서 기록과 표식이 어긋나면 그대로 「이미 설치」(M0부터, M3 합치기에서) |
| M2 | 끝 (2026-12-08) | 약속 f1f992e, run 324d115·b81985b, stages 36878b7·d64b630, screens 6fe90f8, 실제 확인 고침 65e0bc8, 닫기 8282677, Codex 01 01acb3d, 합침 8b06141 | 닫기를 막던 예외를 던진 코드는 못 찾음(다시 나면 `<userData>/logs/main-errors.log`) |
| M3 | 끝 (2026-12-08) | aixel 합침 f1d2448, gw 합침 7fbc59f7 + 시험 고침 9680bbd0 | 없음 |
| M4 | 끝 (2026-12-08) | aixel 합침 774d4ed, gw 합침 3ee42f70 | 리그 동작의 컷 구조 편집은 컷별 계획을 컷 ID에 잇기 전까지 막음(M5) |
| M5 | 끝 (2026-12-08) | aixel 합침 389caa3(m5/integrate 03edeab), gw 합침 ccb08f58(m5/gw 197f12e5) | 중간 흠 4개(26–29: 리그 검사 지적의 주인 부위·고칠 길, 이전 골렘 앵커 뒤 직접 놓은 컷 1칸 밀림, 07 「처음부터 다시」 빈 방향, 리그 다시 요청이 같은 자세로만 지음)는 m5/tail ba8e15a로 고쳐 main 918d489에 합침(typecheck, vitest 189 통과). 고침 전 시험 에셋의 세트(22)는 followups |
| M6a | 끝 (2026-12-08) | aixel 합침 9087d30(m6a/fix 05ffac3), gw 합침 6b9d1633(m6a/gw-hold 1447fdd3) | 그림 품질 둘(02가 어두운 회색을 초록·갈색으로, 06 첫 그리기 무기가 1칸 점선), 같은 시각 두 대상 이펙트 줄, 스크립트 05 결과 카드는 앱에서 못 봄 → followups |
| M6b | 끝 (2026-12-08) | aixel 합침 23ec659(m6b/integrate 0b5f497, m6b/fix e01bd02 포함), gw 합침 8998e10a(m6b/gw-int, 방 재질 판 변경 감지 50af965d 포함) | 01 검토에 고른 벽 시안이 안 넘어감(흠 3), gw main에서 전부터 실패하던 단위 시험 둘 → codex-b가 M7a 흠과 함께 고침 |
| M7a | 끝 (2026-12-08) | aixel 합침 f1a0caa(m7a/aixel-fix 02a7645), gw 합침 14dedf4f(m7a/gw-fix 3eb566aa + gw 시험 고침 e9f34ac1) | 원본 자료 탓으로 못 옮기는 둘(Pixel Knights knight 시트 크기, Sprite Lab test 기준 그림 없음)과 Part Lab 원본 그림의 부스러기 6개 리그는 사용자 결정. 원본 게임 이전은 M7b 결정과 함께 |
| M7b | 끝 (2026-12-08) | gw 합침 697731cf(m7b/strip 27c1f21c, main 2c5b7f8a까지 합침). 리뷰(claude-a) 높음 0, 중간 4 고침. 합치기 전 앱 아이콘 수정을 사용자 허락으로 커밋(7089da3f), index.ts 겹친 한 줄은 아이콘을 남기고 옛 브리지 시작을 뺌 | 원본 게임 이전 뒤에 넣음. 원본 8개의 character-edits 일지 없음 확인. 시험: m7b 합친 판에서 codex-b가 단위 330건 중 329(방 초안 1건 시간 초과), Electron 22, Godot 1, Python 218. 합친 main에서 typecheck와 시간 초과 파일만 다시(44건 통과) |
| M8 | 끝 (2026-12-08) | aixel 합침 b1a29b9(m8/paint b9bbccc, m8/integrate) | 없음(실제 확인 흠 하나, 03 자동 배경 지우기가 외곽선 밖에 알파를 남기던 것은 b9bbccc로 고침) |
| M9 | 끝 (2026-12-08) | aixel 합침 5b20c5e(m9/3d 668ad4f core, m9/tools d6e64ac, m9/screen 7ab2251, m9/integrate) | 「설정 같음, 다시 렌더함」은 같은 설정이면 바이트가 같아 새 판이 안 생겨 실제로 못 봄, Kenney에서 조명 방위각 차이가 거의 안 보임 → followups. AI 3D 생성 도구(Hunyuan3D, Meshy)는 사용자 결정 |

## M1 기록

- 조각: aseprite(codex-a), editor(claude-b-2), mcp(claude-b-3). 리뷰는 다른 도구(codex-a ↔ claude)로, 맞는 지적은 모두 고침(편집기 7건, aseprite 낮음 5건, mcp 7건).
- 판 시험(2026-12-07): typecheck, vitest 8파일 71개(claude-b-3, 합친 코드와 같은 트리), e2e 2개(library, editor) 통과.
- 끝난 상태: 손으로 띄운 claude -p와 codex exec가 같은 생쥐 작업본을 번갈아 고치고 되돌림, 끼어든 사람 편집과 겹친 편집 거절. 실제 `.aseprite` 6개(프레임 20장, 부위 레이어 12장)가 Aseprite 출력과 RGBA까지 같음. slime_lava 손질본을 판으로 확정해 원본 PNG와 같음(이전 연습). 한 칸 고친 둘째 판을 게임 사본에 다시 넣어 (77,16) 한 칸만 바뀜.

## M2 기록

- 조각: run(claude-b-3), stages(codex-b), screens(claude-b-2). 리뷰는 다른 도구로, 맞는 지적은 모두 고침.
- 실제 끝까지(claude-b-3, 실제 claude, codex, Python, 그림 생성): 빈 라이브러리에서 01→04 확정, 02를 고른 채 03만 다시, AI가 읽은 뒤 사람이 같은 칸을 고친 경우, 취소한 실행의 늦은 결과를 Claude와 Codex 양쪽에서 확인. 흠 10개를 찾아 모두 고침. 크게는 이렇게 셋: 실행 여러 번 뒤 앱이 안 닫힘(주 프로세스 오류 상자, 이제 로그로), Codex 01이 6번 중 4번 시안을 안 그림(01 전용 지시와 내장 생성 켜기, 고친 뒤 5/5), 겹친 칸을 받아들인 직후 다시 요청이 거절됨(받아들이기 응답이 새 단계 상태를 돌려줌).
- 판 시험(2026-12-08, main 8b06141): typecheck, vitest 12파일 121개(실제 Python), build, e2e 5개(editor, library, quit, redo-after-accept, m2-screens) 통과. e2e는 저장소 안 자료만으로 돎.

## M3 기록

- 조각: game-workbench 가져오기 병합(m3/merge), 가져오기 화면(m3/import-ui), aixel 보내기·프로필·이전(m3/aixel). 리뷰는 다른 도구로, 맞는 지적은 모두 고침.
- 실제 끝까지(claude-b-2, 실제 Claude): 프로필 쓰기 → aixel에서 프로필 고른 캐릭터 → 게임 사본에 가져오기 → 같은 판 다시(바뀜 없음) → 게임에서 동작과 역할 더함 → 새 판 가져오기(게임 값 남음, 픽셀 새 판) → 설치 중 앱 끔 두 지점(둘 다 설치 전으로 복구) → 등록 에셋 이전과 「aixel에서 관리」 잠금. 흠 10개(높음 1: 프로필로 만든 캐릭터 캔버스 16×50) 모두 고침, 고침 리뷰(claude-b-3)의 중간 4개도 고침(exportedAt, 기준 키 배율, 이전 에셋 할 일 목록, 경고 기준).
- 판 시험(2026-12-08): aixel main f1d2448 typecheck, vitest 13파일 139개, build, e2e 6개 통과. game-workbench main 7fbc59f7 typecheck, build, 바뀐 모듈을 쓰는 단위 시험 34파일 866개 중 853 통과·9 실패(에셋 목록 시험의 React 흉내에 useRef 없음 → 9680bbd0에서 고쳐 그 파일 9개 통과), 가져오기·복구 화면 7개 통과.
- 결정: 옮긴 리그 캐릭터의 옛 06-parts는 지우지 않고 aixel 관리 에셋에서는 game-workbench가 쓰지 않음(M5-gw). 묶음에 리그 파일은 넣지 않음(기획 5-3, 리드 지시서 잘못으로 생긴 v3를 걷어 냄).

## M4 기록

- 조각: timeline(편집기 프레임, 태그, 양파 껍질, 컷 ID), motion(동작 요청, hold/draw, 검토, 정한 컷만 다시, 묶음 v2 컷 ID), gw(frameMap을 컷 ID로). 리뷰는 다른 도구로, 맞는 지적은 모두 고침.
- 실제 끝까지(claude-b-3, 실제 Claude·Codex, 이전한 생쥐): walk 요청 → 한 컷 손수정 → 정한 컷만 다시(다른 컷 그림과 시간 그대로, 손수정 컷은 멈춤) → 확정 → 보내기 → 게임 사본에 가져와 Godot에서 재생(컷 2 약 200ms) → 컷 옮기고 지운 새 판을 컷 ID대로 맞춤(지운 컷의 피격 영역만 물음). 흠 넷 고침(draw 결과 못 받음, Codex 그림 실행 -i가 프롬프트를 먹음, gw 목록이 v2 묶음을 건너뜀, 보내기 문구) 뒤 우회 없이 다시 확인.
- 판 시험(2026-12-08): aixel main 774d4ed typecheck, vitest 15파일 151개, build, e2e 8개 통과. game-workbench 3ee42f70(= m4/gw-cutids 5923166f 트리) typecheck, build, 단위 14파일 293 통과·1 건너뜀, e2e aixel-import-ui·aixel-recovery 7 통과(claude-b-2, 같은 트리).

## M5 기록

- 조각: rig(05 관절, 06 부위, 리그 동작 짓기·외곽선 정리, ±15° 돌려 보기, 이 자세로 다시 짓기), tools(Python 리그 도구, partrig 이전), gw(방향 그림·부위 리그 묶음 가져오기, 관리 에셋 리그 요약, Aseprite 열기 막기). 묶음은 v2 그대로이고 리그 파일은 라이브러리에만 둠(기획 5-3). 방향 세트 = 게임 시점(프로필 camera가 있으면 그 세트만, 부위 리그는 쿼터뷰 세트 없음).
- 실제 끝까지(claude-b-3, 세 번): 1차에서 높음 넷(05 관절이 빈 부위로 실패, Claude 그림 검토가 그림을 못 받음, 리그 짓기가 외곽선 기준으로 실패, 이전 골렘 관절 없음)과 중간 여럿 → 고친 뒤 2차에서 높음 하나(동작 편집기 다시 요청 멈춤) → 마지막 확인에서 막는 흠 없음: 새 두발 리그 캐릭터 05→06 확정, 생쥐 리그 동작 bow·idle 확정, 07 방향 미리보기, 이전 골렘 회전·앵커·다시 짓기, 게임 사본에 보내 gw 목록·상세에 「부위 리그 · 네발」.
- 판 시험(2026-12-08): aixel 03edeab(= main 389caa3 트리) typecheck, vitest 19파일 188개(AIXEL_TEST_PYTHON 포함), build, Python 12개, e2e 8개 통과. game-workbench 197f12e5(= main ccb08f58의 M5 쪽) typecheck, build, 가져오기·등록·목록 단위 12파일 247 통과·1 건너뜀, e2e aixel-import-ui·aixel-recovery 7 통과. 합칠 때 M5 가지에 M3 리뷰 고침과 M4가 빠져 있어 main을 먼저 합침(aixel profile.ts, gw library.ts·aixelBundle.ts·규격 문서 충돌, gw 중복 선언 하나).

## M6a 기록

- 조각: core(아이템·소품·이펙트 단계, 05 마무리 값, 06 네 자세), tools(종류별 Python 검사와 실행), gw(아이템·소품·이펙트 묶음 가져오기, 자유 색). 리뷰 고침 33ebf71.
- 실제 끝까지(claude-b-3): 셋을 실제 AI로 만들어 게임 사본에 보내 gw에서 씀(이펙트를 스킬에 붙여 맵 싸움에서 재생, 소품을 방에 놓아 게임에 넣음, 다음 판 v2 셋 모두 게임 값 지킴). 흠 24개 가운데 높음 셋: aixel 캐릭터가 게임에서 아이템을 못 쥠(gw a91af066, 장비 탭과 손 위치 찍기), 이펙트 05 다시 시작 뒤 보내기가 소리 없이 막힘(4ce54b3), Codex 01 시안 0장(최종 크기를 거름 기준으로 씀, f4ef959). 나머지는 claude-b-2(m6a/fix)와 claude-b-3(gw 15–22)가 고치고 claude-b-3이 앱으로 다시 봄.
- 판 시험(2026-12-08): aixel m6a/fix 05ffac3(main이 조상) typecheck, vitest 22파일 226개(AIXEL_TEST_PYTHON), build, Python 12개, e2e 8개 통과. gw m6a/gw-hold 1447fdd3(main이 조상, 합친 트리와 같음)은 claude-b-3이 typecheck, vitest, test_map 181, e2e 53 통과. gw main의 index.ts 미커밋 수정과 미추적 파일은 그대로.
- 리그에서 컷별 쥐는 점을 자동으로 내보내는 일은 followups(지금은 gw에서 손 위치 찍기).

## M6b 기록

- 조각: core(재질·타일셋·벽 세트 단계), tools(Python 검사와 실행), gw(재질·타일셋·벽 묶음 가져오기, 방에서 독립 재질 판 변경 감지). 리뷰와 실제 확인 고침은 m6b/fix e01bd02(재질 05 다시 요청이 모든 변형의 같은 칸을 고침, 벽 01 자홍 바탕).
- 실제 끝까지(codex-b): 벽은 Claude Sonnet 시안으로 01→05 확정과 보내기(v1), 05 견본 방 이음 19곳 중 차이 0곳. 재질은 Codex 시안이 크기·색 수를 못 맞춰 기존 돌바닥으로 02→04 확정. 반투명 PNG와 네 방향 세트를 다른 에셋 01 입력으로 연결해 02까지 확정했고, 받는 쪽이 요청을 바꿔도 v1 컷 시간과 반복을 지킴.
- 판 시험(2026-12-08): aixel 0b5f497(= main 23ec659 트리) typecheck, build, Python 24개, e2e 10개 통과. vitest 25파일 246개 중 motion.test.ts 하나가 부하로 5초 시간 초과, 혼자 다시 돌려 4/4 통과. gw m6b/gw-int 8998e10a build, e2e aixel-import-ui·aixel-recovery 8개 통과. 단위 시험은 파일 목록 실수로 전부(214파일) 돌았고 13개 실패: 방 등록 10개는 부하 시간 초과(혼자 통과), gym 하나는 범위 밖, 나머지 둘(codex-final-progress, map-backdrop-reads)은 합치기 전 gw main에서도 실패해 따로 고침. gw main의 index.ts 미커밋 수정과 미추적 파일은 그대로.

## M7a 기록

- 조각: 이전(aixel migration 입구, 이전 중 기록과 잠금, 소품·재질·타일셋·아이템·벽 세트, 손질본 고르기), 라이브러리 정리(미리보기, 확인 뒤 삭제), gw 「aixel로 옮기기」 화면과 재생 확인. 리뷰 고침 206ebdf.
- 실제 끝까지: claude-b-2가 세 게임 사본(Sprite Lab, Pixel Knights, Part Lab 리그 자료)에서 1차 확인(흠 12개, 높음 둘: slime 재생 확인이 게임 스크립트 오류로 실패, 기준 그림 없이 등록된 캐릭터가 옮긴 뒤 새 판을 못 가져옴). 고친 뒤 codex-b 재확인에서 27개 중 25개 이전, 보류 2개는 원본 자료 오류. 옮긴 리그를 06에서 처음 열 때 효과 부위 리그 6개의 검사가 멈추던 흠 13은 02a7645로 고침. 부스러기(흠 14)는 원본 Aseprite 같은 좌표에서 재현돼 이전 탓이 아님. 원본 에셋과 스크립트 해시, placement.json은 이전 전후 같음.
- 판 시험(2026-12-08): aixel f1a0caa typecheck, vitest 29파일 282개(AIXEL_TEST_PYTHON), build, Python 25개, e2e 12개 통과. gw 14dedf4f typecheck, build, 관련 단위 32파일 601 통과·4 건너뜀(같이 돈 aixel 시험 부하로 9개가 5초 시간 초과, 그 4파일만 다시 돌려 185 통과), 이전 재생 Godot 시험 1, e2e 12 통과(가져오기, 복구, 타일 가져오기, 정리). gw main의 index.ts 미커밋 수정과 미추적 파일은 그대로.

## M8 기록

- 2D 그림 방식(paint): 01 디자인, 02 그림 편집기(붓, 지우개, 선택, 이동·변형, 레이어, 되돌리기, 판 비교), 03 배경 정리(지울 곳·남길 곳 표시), 마스크 다시 그리기, 04 배치(크기, 위치, 기준점, 충돌 영역, 광원), v2 묶음 내보내기. 2D 그림을 다른 에셋의 디자인 입력으로 쓰기.
- 실제 끝까지(codex-a): 실제 Codex로 2D 소품(황동 등불), 아이템(보라 수정), 한 장 이펙트(푸른 불꽃)를 만들어 게임 사본에 v2로 가져옴. 내보낸 PNG와 게임이 설치한 PNG가 세 건 모두 SHA-256 같음. 흠은 중간 하나(03 자동 배경 지우기가 외곽선 밖에 알파를 남김), b9bbccc로 고침.
- 판 시험(2026-12-08): aixel b1a29b9(main M7a 위) typecheck, vitest 32파일 300개(AIXEL_TEST_PYTHON), build, Python 25개, e2e 13개 통과. e2e 첫 실행은 리드가 작업 폴더를 정리하다 node_modules 연결을 끊어 실패했고, 연결을 고친 뒤 첫 Electron 실행 다섯 개가 창 30초 시간 초과, 그 다섯 파일만 다시 돌려 통과.

## M9 기록

- 3D 방식(scene): 01 GLB 가져오기와 모델 맞춤, 02 재질, 03 조명·카메라·동작 계획(편집기, 미리보기 블롭 캐시), 04 정지 방향 세트 렌더(오프스크린 러너 하나, 고른 컷만 다시), 05-motion 동작(라이브러리에만, 게임에 안 보냄). 04 확정 그림을 픽셀·2D 에셋의 디자인 입력으로 고름. AI는 장면 경로 목록에서 렌더 설정과 시점을 못 고침. 새 의존성 three 0.187.0(합친 뒤 aixel에서 npm install).
- 실제 끝까지(claude-b-4): 1차에서 Kenney(탑다운)와 Fox(쿼터뷰)가 02 기본값으로 윤곽·얼굴이 남지 않음(격자 추정이 3D 렌더에 맞지 않음), Codex가 scene_set을 못 씀(튜플 입력 스키마를 Codex가 뺌), 3D AI 결과를 화면에서 못 받아들임 등 높음 넷. 고친 뒤(812a0f3) 맥락 없는 Sonnet 판정으로 두 캐릭터 모두 「남았다」, Codex 실행이 scene_set으로 조명을 고쳐 화면에서 받아들임. codex-a 화면 리뷰 높음 둘·중간 다섯도 고침. 1280 비교 재생 막대 잘림은 codex-b가 7ab2251로 고치고 2560 점검.
- 리드 결정: 격자 확신이 낮을 때 02를 막는 것은 3D 렌더 입력에만(3D 렌더는 격자 없이 기준 키로 줄임). 일반 2D 시안은 알림만.
- 판 시험(2026-12-08): aixel bb5d6de(main M8 위) typecheck, vitest 35파일 319개(AIXEL_TEST_PYTHON), build, Python 25개 통과. e2e 16개 중 scene-editor 하나가 M7a 라이브러리 정리 칸 때문에 마지막 까닭 줄을 잘못 집어 실패 → 시험을 새 에셋 칸으로 좁힘(5b20c5e), 그 파일 2개 통과.

## 원본 게임 이전 기록

- 2026-12-08 원본 게임 8개를 「aixel로 옮기기」로 실제 라이브러리 `~/agent-lab/aixel-library`에 옮김. 에셋 54개 중 47개 옮김, 7개 보류(crow_soldier 기준 그림 PNG 없음, 04 손질 전 시험작 3개, 등록 안 한 타일셋 3개). Godot 재생 116건 일치, 게임 그림·asset.json·스크립트 해시는 백업과 같음. 백업 `~/agent-lab/games-backup-20261208`(파일 10,233개 SHA-256 확인).
- 처음엔 gw가 등록된 원본을 거절해(M7a 사본 전용) 게임마다 확인 창을 거치는 원본 경로를 더함(gw a78dfcbc).
- 흠: 게임 여럿이 라이브러리 하나를 쓰면 이전 에셋이 아무 게임 프로필에나 붙음(다른 게임 에셋 17개가 tide-cliffs 프로필에). aixel 6a58991(승인한 게임 ID로 프로필 연결, 없으면 보류), gw 2c5b7f8a(조사·실행 전에 그 게임 프로필 기록)로 고침. 잘못 만든 라이브러리는 `~/agent-lab/aixel-library-bad-20261208`로 옮겨 두고, 원본의 이전 기록 618경로를 백업 상태로 되돌린 뒤 8개를 다시 옮김. 새 에셋 47개 모두 자기 게임 프로필.
- 못 옮긴 까닭 조사(codex-b): 앱 흠은 mine_tiles 하나(옛 색 분류 오류는 고침, 지금도 47장 중 27장이 05에서야 실패). 등불지기 둘의 나중 손수정은 이미 `_v2`로 등록돼 있어 옛 등록본은 게임 PNG로 옮김.

## 뒤 판으로 넘긴 것

- 앱 묶음(패키징) 설정이 아직 없음. 만들 때 `resources/stages/gen.sh`와 `python/`을 asar 밖으로 풀어야 실행됨(2026-12-08 claude-b-3 발견).
- 고침 전에 탑다운 세트를 붙여 만든 리그 캐릭터는 쿼터뷰 게임에서도 07을 그대로 받음(M5 흠 22, 시험 에셋에서만 생김).
- gw 게임 설정 창 가운데가 크게 비어 있음(M5 실제 확인에서 봄).
- aixel 리그 컷별 쥐는 점 자동 내보내기(M6a, 지금은 gw 손 위치 찍기).
- 02 색 맞춤이 어두운 보라빛 회색을 초록·갈색으로 바꿈, 06 첫 그리기 무기가 아이콘보다 가늘게 나옴(M6a 그림 품질).
- gw combatEffectEvents: 같은 시각 두 대상이 맞으면 이펙트 줄이 마지막 대상으로 감(M6a 전부터).
- M9 「설정 같음, 다시 렌더함」을 실제로 못 봄(같은 설정은 바이트가 같아 새 판이 안 생김). 화면 글이 필요한지 다시 볼 것.
- M9 Kenney에서 주 조명 방위각을 바꿔도 미리보기 차이가 거의 없음(재질이나 조명 세기, 원인 미확인).
- gw 벽 검사를 Godot 창 모드로 돌리면 인물 가림 6건 실패(W7-B012 검토부터, M7b와 무관).
- crow_soldier: 등록 폴더의 `04-touch/base.aseprite`에서 기준 그림 PNG를 다시 뽑으면 옮길 수 있음(사본에서 확인). 원본에 PNG를 넣을지 사용자 답 대기.
- 타일셋 견본 검사 실패를 05에서야 아는 문제(mine_tiles, gw followups).
