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
| M5 | 진행 중(앞당김) | m5/rig, m5/tools → m5/integrate, gw m5/gw | 합치는 중, 리뷰 고침 |
| M6a | 진행 중(앞당김) | m6a/kinds(core), m6a/tools, gw m6a/gw | 약속 확정 be4219e, 구현 중 |
| M6b | 진행 중(앞당김) | m6b/kinds | 약속 쓰는 중 |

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

## 뒤 판으로 넘긴 것

- 앱 묶음(패키징) 설정이 아직 없음. 만들 때 `resources/stages/gen.sh`와 `python/`을 asar 밖으로 풀어야 실행됨(2026-12-08 claude-b-3 발견).
