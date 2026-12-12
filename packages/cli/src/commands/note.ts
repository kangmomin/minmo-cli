// 이슈 메모 — 데스크탑과 같은 서버의 메모를 $EDITOR 로 편집한다
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'

import { ApiError } from '@minmo/api-client'

import { CliError, requireLogin, serverErrorMessage } from '../context'
import type { Ctx } from '../context'
import { parseRef } from '../refs'

async function openEditor(file: string, env: NodeJS.ProcessEnv) {
  const editor = env.VISUAL || env.EDITOR
  if (!editor && process.platform === 'win32') {
    // Why: Windows 11 메모장은 창을 넘기고 바로 끝나기도 해서 끝날 때까지 기다릴 수 없다 — 저장했다고 알려 줄 때까지 기다린다
    const notepad = spawn('notepad.exe', [file], { detached: true, stdio: 'ignore' })
    await once(notepad, 'spawn')
    notepad.unref()
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      await rl.question('메모장에서 저장한 뒤 Enter 를 누르세요(다른 편집기는 EDITOR 환경 변수) ')
    } finally {
      rl.close()
    }
    return
  }
  const cmd = editor || 'vi'
  // Why: 셸용 경로를 JSON으로 인코딩하면 cmd에서 역슬래시까지 두 번 전달된다.
  const fileArg = process.platform === 'win32' ? '"%MINMO_NOTE_FILE%"' : '"$MINMO_NOTE_FILE"'
  const r = /\s/.test(cmd)
    ? spawnSync(`${cmd} ${fileArg}`, { stdio: 'inherit', shell: true, env: { ...process.env, MINMO_NOTE_FILE: file } })
    : spawnSync(cmd, [file], { stdio: 'inherit' })
  // Why: 실행 자체가 실패(ENOENT 등)하면 status 가 null 이다 — Windows 의 code.cmd 같은 셸 스크립트는 셸 없이 실행되지 않는다
  if (r.error)
    throw new CliError(`편집기를 실행할 수 없습니다: ${cmd} (${r.error.message}) — EDITOR 에 전체 경로나 "code --wait" 처럼 지정하세요`)
  if (r.status !== 0) throw new CliError(`편집기가 오류로 끝났습니다: ${cmd}`)
}

// Why: 임시 폴더 안에서도 우리가 만든 파일만 정리한다. 편집기가 만들어 둔 백업은 남긴다.
async function discardFile(file: string, dir: string) {
  await unlink(file).catch(() => undefined)
  await rmdir(dir).catch(() => undefined)
}

async function editFile(initial: string, env: NodeJS.ProcessEnv, edit?: (body: string) => Promise<string>) {
  const dir = await mkdtemp(join(tmpdir(), 'minmo-note-'))
  const file = join(dir, 'note.md')
  try {
    await writeFile(file, edit ? await edit(initial) : initial, { mode: 0o600, flag: 'wx' })
  } catch (e) {
    await rmdir(dir).catch(() => undefined)
    throw e
  }
  try {
    if (!edit) await openEditor(file, env)
    return { body: await readFile(file, 'utf8'), file, dir }
  } catch (e) {
    // Why: 편집기 종료 직후 읽기 잠금 등으로 내용을 확인할 수 없을 때도 파일을 지우지 않는다.
    const edited = await readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? undefined : null))
    if (edited !== undefined && edited !== initial) {
      throw new CliError(`${e instanceof Error ? e.message : String(e)}\n편집한 파일을 남겼습니다. ${file}`)
    }
    if (edited === undefined) await rmdir(dir).catch(() => undefined)
    else await discardFile(file, dir)
    throw e
  }
}

export async function editInEditor(initial: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const result = await editFile(initial, env)
  await discardFile(result.file, result.dir)
  return result.body
}

export async function note(
  ctx: Ctx,
  refText: string,
  opts: { edit?: (body: string) => Promise<string>; env?: NodeJS.ProcessEnv } = {},
): Promise<void> {
  await requireLogin(ctx)
  const ref = parseRef(refText)
  const cur = await ctx.api.getNotes(ref.owner, ref.repo, ref.key).catch((e: unknown) => {
    throw new CliError(serverErrorMessage(e, ctx.server))
  })
  const edited = await editFile(cur.body, opts.env ?? process.env, opts.edit)
  // Why: Windows 편집기가 CRLF로 저장해도 바꾸지 않은 메모를 다시 올리지 않는다.
  const lf = (s: string) => s.replace(/\r\n/g, '\n')
  const body = lf(edited.body)
  if (body === lf(cur.body)) {
    await discardFile(edited.file, edited.dir)
    return ctx.out.log('변경 없음')
  }
  try {
    await ctx.api.putNotes(ref.owner, ref.repo, ref.key, { body, baseUpdatedAt: cur.updatedAt })
  } catch (e) {
    const conflict = e instanceof ApiError && e.code === 'conflict'
    const reason = conflict ? '다른 기기에서 먼저 메모를 바꿨습니다' : serverErrorMessage(e, ctx.server)
    const kind = conflict ? 'conflict' : 'recovery'
    const name = `note-${kind}-${ref.owner}-${ref.repo}-${ref.key}-${randomUUID()}.md`
    let keep = join(ctx.paths.configDir, name)
    try {
      await writeFile(keep, body, { mode: 0o600, flag: 'wx' })
      await discardFile(edited.file, edited.dir)
    } catch {
      // Why: 구성 폴더에 쓸 수 없다면 편집 파일 자체가 유일한 사본이다.
      keep = edited.file
    }
    throw new CliError(`${reason}\n내 내용은 ${keep} 에 보관했습니다. 다시 \`minmo note ${refText.trim()}\` 로 열어 합쳐 주세요.`)
  }
  await discardFile(edited.file, edited.dir)
  ctx.out.log('메모를 저장했습니다')
}
