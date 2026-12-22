#!/usr/bin/env bash
set -eo pipefail

run_dir=$(cd "${1:?실행 폴더를 지정해 주세요}" && pwd)
count=${2:?시안 수를 지정해 주세요}
if [[ ! "$count" =~ ^([1-9]|1[0-8])$ ]]; then
  printf '%s\n' '그림은 1장부터 18장까지 요청할 수 있습니다.' >&2
  exit 1
fi

mkdir -p "$run_dir/out"
shopt -s nullglob
images=()
if [[ -f "$run_dir/generation-references.txt" ]]; then
  while IFS= read -r ref; do
    [[ "$ref" != */* && -f "$run_dir/$ref" ]] || exit 1
    images+=(-i "$run_dir/$ref")
  done < "$run_dir/generation-references.txt"
else
  for ref in "$run_dir"/reference-*.png "$run_dir"/source-candidate.png "$run_dir"/painted-mask.png; do
    [[ -f "$ref" ]] && images+=(-i "$ref")
  done
fi
effort=${3:-${AIXEL_DRAW_EFFORT:-medium}}
effort=${effort//\\/\\\\}
effort=${effort//\"/\\\"}
prompt=$(cat "$run_dir/prompt.txt")
exec "${AIXEL_CODEX_EXECUTABLE:-codex}" exec -c "model_reasoning_effort=\"$effort\"" -c 'developer_instructions="이 실행에는 개인 규칙과 개인 스킬을 적용하지 않습니다."' --skip-git-repo-check -s workspace-write -C "$run_dir" "${images[@]}" -- \
  "$prompt

위 지시를 따라 내장 image_gen으로 시안 ${count}장을 그리세요. 각 결과 PNG를 out/candidate-1.png부터 out/candidate-${count}.png까지 저장하세요. 직접 생성한 PNG를 각각 확인한 뒤 짧게 보고하세요. 이미지 생성 호출이 HTTP 429(분당 한도)로 거절되면 응답의 「try again in」 시간만큼, 시간이 없으면 60초를 기다린 뒤 거절된 그 그림만 한 번 더 부르세요. 두 번째도 거절되거나 2분 넘게 기다려야 하면 더 부르지 말고 까닭을 적으세요." < /dev/null
