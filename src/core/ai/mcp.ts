import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { KeyRing, RunKey } from './keys'
import { callTool, toolsFor, type ToolContext } from './tools'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { BODY_INSTRUCTIONS } from './bodyTools'

export const MCP_SERVER_NAME = 'aixel'
const VERSION = '0.0.1'

const INSTRUCTIONS = [
  'aixel 픽셀 문서를 고치는 도구입니다. 이 실행의 열쇠가 허용한 에셋과 단계의 작업본만 읽고 고칩니다.',
  '1) pixel_read로 고칠 레이어를 골라 읽고, 문서 해시(baseHash)와 칸 격자를 받습니다.',
  '2) pixel_set_cells·pixel_replace_color·pixel_fill·pixel_copy_region으로 고칩니다. 칸마다 지금 색(before), 직전 해시(baseHash), 이유(reason)가 필요합니다. 하나라도 맞지 않으면 아무것도 바뀌지 않습니다.',
  '3) 거절되면 pixel_read로 다시 읽고 고칩니다. 그사이 사람이 같은 칸을 고쳤을 수 있습니다. 사람의 손질을 덮지 않습니다.',
  '컷(프레임)은 frame 인자에 컷 ID로 고릅니다. 컷 시간은 pixel_set_durations로 바꿉니다. 열쇠가 컷을 정한 실행은 그 컷만 고치고 다른 컷은 잠겨 있습니다.',
  '4) 결과의 전후 그림을 보고 확인합니다. 잘못 고쳤으면 pixel_undo로 이 실행의 최근 편집을 되돌립니다.',
  '5) 판 확정은 사람이 앱에서 합니다. 이 서버에는 확정, 파일 쓰기, 셸 명령 도구가 없습니다.'
].join('\n')

const MANNEQUIN_INSTRUCTIONS = [
  'aixel 캐릭터의 3D 모형(마네킹)을 손질 그림에 맞추는 도구입니다. 이 실행의 열쇠가 허용한 에셋의 모형 작업본만 읽고 고칩니다.',
  '1) mannequin_read로 문서 해시(baseHash), 값 이름과 범위, 지금 값, 04 위 모형 그림을 받습니다.',
  '2) mannequin_pose로 기준 자세의 각도와 위치를, mannequin_set_body로 체형, 관절 위치 보정, 배율, 바닥 기준점을 이름으로 고칩니다. 값마다 지금 값(before)이 필요하고, 범위 밖 값이나 맞지 않는 before가 하나라도 있으면 아무것도 바뀌지 않습니다.',
  '3) mannequin_preview로 고치기 전에 값이 어떻게 보일지 봅니다. 결과의 전후 그림을 보고, 잘못 고쳤으면 pixel_undo로 이 실행의 최근 편집을 되돌립니다.',
  '4) 판 확정은 사람이 앱에서 합니다. 이 서버에는 확정, 파일 쓰기, 셸 명령 도구가 없습니다.'
].join('\n')

const MANNEQUIN_LIBRARY_INSTRUCTIONS = [
  'aixel 라이브러리의 자세 모음이나 모형 동작 하나를 다루는 도구입니다. 이 실행의 열쇠가 허용한 문서만 읽고 고칩니다.',
  '1) mannequin_read로 문서 해시(baseHash), 자세나 컷의 id와 값, 값 이름과 범위, 그림을 받습니다.',
  '2) mannequin_pose로 자세나 키 컷의 값을, mannequin_pose_set으로 자세 더하기, 이름, 지우기, 뒤집기, 반대쪽 복사, 불러오기를, mannequin_cuts(동작)로 컷과 시간, 키, 보간, 반복을 고칩니다. 맞지 않는 before나 범위 밖 값이 하나라도 있으면 아무것도 바뀌지 않습니다.',
  '3) 결과의 전후 그림을 보고, 잘못 고쳤으면 pixel_undo로 이 실행의 최근 편집을 되돌립니다. 판 확정은 사람이 앱에서 합니다.'
].join('\n')

/** One MCP server bound to one key: it lists and runs only the tools that key may use. */
export function buildMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: VERSION }, { instructions: ctx.key.methodId !== undefined ? '실행 열쇠가 허용한 도구만 사용해 주세요. 판 확정은 사람이 앱에서 합니다.' : ctx.key.mannequinDoc ? MANNEQUIN_LIBRARY_INSTRUCTIONS : ctx.key.bodyPlan ? BODY_INSTRUCTIONS : ctx.key.stageId === MANNEQUIN_STAGE ? MANNEQUIN_INSTRUCTIONS : INSTRUCTIONS })
  for (const tool of ctx.isLive() ? toolsFor(ctx.key) : []) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, idempotentHint: tool.readOnly, openWorldHint: false }
      },
      async (args: unknown): Promise<CallToolResult> => {
        try {
          const out = await callTool(ctx, tool.name, args)
          return {
            content: [
              { type: 'text', text: out.text },
              ...out.images.flatMap((image) => [
                { type: 'text' as const, text: `그림: ${image.label}` },
                { type: 'image' as const, data: image.png.toString('base64'), mimeType: 'image/png' }
              ])
            ]
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          ctx.onError?.(tool.name, message)
          const hint = tool.readOnly ? ''
            : tool.name === 'pixel_undo' ? '\n아무것도 바뀌지 않았습니다.'
            : tool.name.startsWith('mannequin_') ? '\n아무것도 바뀌지 않았습니다. 다음: mannequin_read로 다시 읽고 새 baseHash와 지금 값(before)으로 고쳐 주세요. 그사이 사람이 고친 값은 덮지 않습니다.'
            : '\n아무것도 바뀌지 않았습니다. 다음: pixel_read로 다시 읽고 새 baseHash와 before로 고쳐 주세요. 그사이 사람이 고친 칸은 덮지 않습니다.'
          return { isError: true, content: [{ type: 'text', text: `${message}${hint}` }] }
        }
      }
    )
  }
  return server
}

/** Headless MCP over stdio for a key made on the spot (`aixel mcp`). stdout carries only MCP messages. */
export async function serveStdio(key: RunKey): Promise<void> {
  const server = buildMcpServer({ key, isLive: () => true })
  await server.connect(new StdioServerTransport())
}

export interface AiHttpServer {
  /** `http://127.0.0.1:<port>/mcp` */
  url: string
  port: number
  close(): Promise<void>
}

const MAX_BODY = 4 * 1024 * 1024

/**
 * The app's MCP server (plan 4-6): only on 127.0.0.1, a free port, and every request must carry a live run
 * key as `Authorization: Bearer <token>`. Each request gets a fresh server bound to that key, so one run never
 * sees another run's assets. Browser pages are refused (any `Origin` header), which also stops DNS rebinding.
 */
export interface AiHttpOptions {
  port?: number
  /** A tool call of a live key was refused; the run launcher keeps these in the run record. */
  onToolError?(key: RunKey, tool: string, message: string): void
  rigBuild?(key: RunKey): ToolContext['rigBuild']
}

export async function startAiHttpServer(keys: KeyRing, opts: AiHttpOptions = {}): Promise<AiHttpServer> {
  const http = createServer((req, res) => {
    handle(keys, opts, req, res).catch((error: unknown) => {
      if (!res.headersSent) reply(res, 500, error instanceof Error ? error.message : String(error))
    })
  })
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(opts.port ?? 0, '127.0.0.1', () => resolve())
  })
  const port = (http.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections()
        http.close(() => resolve())
      })
  }
}

async function handle(keys: KeyRing, opts: AiHttpOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = (req.url ?? '').split('?')[0]
  if (path !== '/mcp') return reply(res, 404, '없는 주소입니다')
  if (req.headers.origin !== undefined) return reply(res, 403, '브라우저에서 온 요청은 받지 않습니다')
  const host = (req.headers.host ?? '').replace(/:\d+$/, '')
  if (host !== '127.0.0.1' && host !== 'localhost') return reply(res, 403, '이 컴퓨터 안의 주소로만 받습니다')
  if (req.method !== 'POST') return reply(res, 405, 'POST만 받습니다', { allow: 'POST' })
  const auth = req.headers.authorization ?? ''
  const token = /^Bearer\s+(\S+)$/i.exec(auth)?.[1]
  let key: RunKey
  try {
    key = keys.resolve(token)
  } catch (error) {
    return reply(res, 401, error instanceof Error ? error.message : String(error))
  }
  const body = await readBody(req)
  const server = buildMcpServer({
    key,
    isLive: () => keys.isLive(key.token),
    track: <T>(work: () => Promise<T>): Promise<T> => keys.track(key.token, work),
    rigBuild: opts.rigBuild?.(key),
    onError: (tool, message) => opts.onToolError?.(key, tool, message)
  })
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  res.on('close', () => {
    void transport.close()
    void server.close()
  })
  await server.connect(transport)
  await transport.handleRequest(req, res, body)
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = chunk as Buffer
    size += buf.length
    if (size > MAX_BODY) throw new Error('요청이 너무 큽니다')
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? (JSON.parse(text) as unknown) : undefined
}

function reply(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers })
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message }, id: null }))
}
