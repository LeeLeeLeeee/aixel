import { checkCommand } from './check'
import { mcpCommand, mcpHttpCommand } from './mcp'
import { previewCommand } from './preview'
import { readCommand } from './read'
import { setCellsCommand } from './setCells'
import { redoCommand, undoCommand } from './undo'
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
  'mcp-http': mcpHttpCommand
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
  aixel mcp-http <라이브러리> --asset id --run 실행ID[,실행ID] [--permission read|edit] [--port N] [--key-file 열쇠.json]
      127.0.0.1에 MCP 서버를 열고 실행마다 열쇠를 하나씩 냅니다.
  (모든 명령에 --stage 단계ID. 비우면 04 손질)
`
