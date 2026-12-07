# 생쥐 2 리그 고정 자료

game-workbench에서 만든 생쥐 2의 기준 PNG, 05 관절 자료, 06 리그와 손질 기록을 사용한다. `moves.json`은 06의 `edits.json` 이름을 바꾼 것이다. `skeleton.json`에는 Python 경계에서 팔레트를 읽을 수 있도록 06과 같은 `symbols`를 넣었다. 테스트 자세는 서로 다른 컷 ID와 시간을 가진 등록 자세 두 장이다.

`expected.json`은 game-workbench `7fbc59f7`의 `split --joints`, `--recut`, `--fill-hidden`, `motion_check.py`, `rig_partrig.py`로 만든 결과에서 검사 ID와 통과 여부, 부위별 불투명 칸 수, 프레임 검사 값을 기록했다. 모델 보기(`look`)와 Aseprite 검사는 별도 경로라 여기서 비교하는 Python 결과에서 뺐다. 지은 프레임의 외곽선 위반은 원본 `outline_rules.py`에서 0건이었다.
