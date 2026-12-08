import { checkCommand } from './check'
import { mcpCommand, mcpHttpCommand } from './mcp'
import { previewCommand } from './preview'
import { readCommand } from './read'
import { rigCommand } from './rig'
import { setCellsCommand } from './setCells'
import { redoCommand, undoCommand } from './undo'
import { runCommand } from './run'
import type { Command } from './aiCommon'

/** Headless reading, editing, checking and the AI tool servers (M1-mcp). */
export const AI_COMMANDS: Record<string, Command> = {
  read: readCommand,
  'set-cells': setCellsCommand,
  undo: undoCommand,
  redo: redoCommand,
  check: checkCommand,
  preview: previewCommand,
  mcp: mcpCommand,
  'mcp-http': mcpHttpCommand,
  run: runCommand,
  rig: rigCommand
}

export const AI_USAGE = `
  aixel read <라이브러리> <assetId> [--layer id] [--frame id] [--region x,y,w,h] [--version N] [--png out.png]
      문서를 읽어 문서 해시, 레이어, 칸 색 글자 격자를 보여 줍니다(AI 도구 pixel_read와 같음).
  aixel set-cells <라이브러리> <assetId> --layer id --base 문서해시 --cells '[{"x":1,"y":2,"before":"#aabbcc","after":null}]' [--frame id] [--reason 이유]
      사람 편집으로 칸을 고칩니다. before가 하나라도 다르거나 해시가 다르면 아무것도 바꾸지 않습니다.
  aixel undo|redo <라이브러리> <assetId>
      가장 최근 편집을 되돌리거나 다시 합니다.
  aixel check <라이브러리> <assetId> [--frame id] [--version N]
      검사 결과를 칸 위치와 함께 보여 줍니다. 확정을 막는 문제가 있으면 끝 코드 1.
  aixel preview <라이브러리> <assetId> --out 그림.png [--scale N] [--flip yes] [--background light|dark|checker] [--version N]
  aixel mcp <라이브러리> --asset id[,id] --run 실행ID [--permission read|edit]
      앱 없이 stdio로 AI 도구(MCP)를 엽니다. 그 에셋과 단계의 작업본만 다룹니다.
  aixel mcp <라이브러리> --mannequin poses:<id>|motion:<id> --run 실행ID [--permission read|edit]
      (자세 모음이나 모형 동작 하나에 묶은 모형 도구. mcp-http도 같습니다)
  aixel mcp-http <라이브러리> --asset id --run 실행ID[,실행ID] [--permission read|edit] [--port N] [--key-file 열쇠.json]
      127.0.0.1에 MCP 서버를 열고 실행마다 열쇠를 하나씩 냅니다.
  aixel run <라이브러리> <assetId> --tool claude|codex [--account 계정] [--model 모델] [--effort 깊이]
      [--reason 이유 | --painted "x,y x,y" --reason 이유 | --check 질문] [--pick mine|ai|none | --discard yes]
      앱과 같은 대기열, 열쇠, AI 작업본으로 실행 하나를 돌립니다. 끝나면 결과(AI 칸, 겹친 칸)를 보여 주고,
      --pick이면 겹친 칸을 모두 그쪽으로 골라 받아들이고, --discard yes면 버립니다.
      확인용: --human-after-edit 레이어,x,y,#색 (AI의 첫 편집 뒤 사람이 단계 작업본의 칸을 고침),
      --cancel-on-edit yes [--cut-delay 초] (AI의 첫 편집 뒤 취소. 열쇠는 바로 끊고 프로그램은 그 초 뒤에 끝냄)
  aixel run <라이브러리> <assetId> --tool claude|codex --stage 단계ID --method-payload '요청 JSON'
      [--detail '받아들일 선택 JSON' | --discard yes] [--json 결과.json]
      그림 방식에 등록된 AI 실행을 돌립니다. --json으로 방식별 비교 자료와 미리보기를 저장합니다.
  aixel rig <라이브러리> <assetId> <도구> [--args '{"baseHash":"…","reason":"…",…}'|@인자.json] [--png out.png]
      부위 리그 AI 도구를 앱 없이 부릅니다(read, where, checks, set-joints, shape-cells, move-cells, set-part,
      set-placement, pose, ramp). 인자와 거절 규칙은 AI 도구와 같고, 편집 기록에는 run:cli로 남습니다.
      리그 단계는 --stage로 고릅니다(05-joints, 06-parts, motion-<ID>).
  (모든 명령에 --stage 단계ID. 비우면 04 손질)
`
