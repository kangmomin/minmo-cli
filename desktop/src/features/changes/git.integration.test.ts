// @vitest-environment node
// 모의 응답으로 검증하기 어려운 Git의 경로 패턴, 인덱스, 연결된 worktree 동작을 실제 저장소에서 검사한다.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { createWorktreeService, DEFAULT_SETTINGS, worktreeId } from '@minmo/core'
import { createFakeGitHub, createFakeTauri } from '../../test/fakes'
import { createGitOps } from './useGit'

const temp = resolve(tmpdir())
let root: string
afterEach(() => {
  if (root && dirname(root) === temp && root.startsWith(join(temp, 'minmo-git-'))) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})

function repository(withInitialCommit = true) {
  root = mkdtempSync(join(temp, 'minmo-git-'))
  const main = join(root, 'main')
  mkdirSync(main)
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'no-config'),
    GIT_AUTHOR_NAME: 'Test',
    GIT_COMMITTER_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  }
  // git hook 에서 테스트를 실행해도 상위 저장소의 인덱스·경로를 상속하지 않는다.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY'])
    Reflect.deleteProperty(env, key)
  const run = (args: string[]) => {
    if (args[0] !== '-C' || !resolve(args[1]).startsWith(root + sep)) throw new Error('테스트 저장소 밖의 명령')
    const result = spawnSync('git', args, { env, encoding: 'utf8', windowsHide: true, timeout: 15000 })
    if (result.error) throw result.error
    return { code: result.status ?? 1, stdout: result.stdout, stderr: result.stderr }
  }
  const git = (cwd: string, ...args: string[]) => {
    const r = run(['-C', cwd, ...args])
    if (r.code !== 0) throw new Error(r.stderr)
    return r.stdout.trim()
  }
  const { tauri } = createFakeTauri({
    gitRun: async (args) => run(args),
    pathExists: async (path) => existsSync(path),
  })
  git(main, 'init', '-b', 'main')
  if (withInitialCommit) {
    writeFileSync(join(main, 'base.txt'), 'base\n')
    git(main, 'add', 'base.txt')
    git(main, 'commit', '-qm', 'initial')
  }
  return { main, git, tauri, ops: createGitOps({ tauri, github: createFakeGitHub() }) }
}

describe('Git 실제 인덱스', { timeout: 30000 }, () => {
  it('HEAD가 없는 저장소의 첫 커밋에서도 추가 후 수정한 파일 전체를 표시한다', async () => {
    const { main, git, ops } = repository(false)
    const path = '첫 파일.txt'
    writeFileSync(join(main, path), 'one\n')
    git(main, 'add', path)
    writeFileSync(join(main, path), 'one\ntwo\n')
    const [change] = await ops.status(main)
    expect(change.xy).toBe('AM')
    expect(await ops.diff(main, path, { ...change, added: true })).toContain('+one\n+two')
    await ops.commit(main, [path], 'first', 'main')
    expect(git(main, 'show', `HEAD:${path}`)).toBe('one\ntwo')
  })

  it('대괄호와 한글을 그대로 비교·커밋하고 다른 스테이징은 보존한다', async () => {
    const { main, git, ops } = repository()
    for (const folder of ['i', 'd', '[id]']) {
      mkdirSync(join(main, folder))
      writeFileSync(join(main, folder, '메모 1.md'), `content-${folder}\n`)
    }
    git(main, 'add', 'i')
    const path = '[id]/메모 1.md'
    expect(await ops.status(main)).toContainEqual(expect.objectContaining({ path, untracked: true }))
    const shown = await ops.diff(main, path, { untracked: true })
    expect(shown).toContain('+content-[id]')
    expect(shown).not.toContain('+content-i')
    await ops.commit(main, [path], '선택 파일', 'main')
    expect(git(main, 'diff', '--name-only', '-z', 'HEAD^', 'HEAD')).toBe(path + '\0')
    expect(git(main, 'diff', '--cached', '--name-only', '-z')).toBe('i/메모 1.md\0')
    expect(await ops.status(main)).toContainEqual(expect.objectContaining({ path: 'd/메모 1.md', untracked: true }))
    git(main, 'add', 'd')
    git(main, 'commit', '-qm', 'prepare tracked files')
    for (const folder of ['i', 'd', '[id]']) {
      writeFileSync(join(main, folder, '메모 1.md'), `edited-${folder}\n`)
    }
    const tracked = await ops.diff(main, path)
    expect(tracked).toContain('+edited-[id]')
    expect(tracked).not.toContain('+edited-d')
    await ops.commit(main, [path], '추적 파일', 'main')
    expect(git(main, 'diff', '--name-only', '-z', 'HEAD^', 'HEAD')).toBe(path + '\0')
    expect((await ops.status(main)).map((f) => f.path)).toEqual(['d/메모 1.md', 'i/메모 1.md'])
  })

  it('이름 변경 전후를 함께 반영하고 이미 스테이징된 삭제도 커밋한다', async () => {
    const { main, git, ops } = repository()
    git(main, 'mv', 'base.txt', 'new name.txt')
    const [change] = await ops.status(main)
    expect(change).toMatchObject({ origPath: 'base.txt', path: 'new name.txt', xy: 'R.' })
    expect(await ops.diff(main, change.path, { staged: true, renamedFrom: change.origPath })).toContain('rename from base.txt')
    await ops.commit(main, [change.path], 'rename')
    expect(git(main, 'ls-tree', '--name-only', 'HEAD')).toBe(change.path)
    expect(await ops.status(main)).toEqual([])
    git(main, 'rm', change.path)
    await ops.commit(main, [change.path], 'delete')
    expect(git(main, 'ls-tree', '--name-only', 'HEAD')).toBe('')
    expect(await ops.status(main)).toEqual([])
  })

  it('MM 미리보기와 커밋된 패치가 일치한다', async () => {
    const { main, git, ops } = repository()
    const path = 'base.txt'
    writeFileSync(join(main, path), 'base\nstaged\n')
    git(main, 'add', path)
    writeFileSync(join(main, path), 'base\nstaged\nunstaged\n')
    const [change] = await ops.status(main)
    expect(change.xy).toBe('MM')
    const shown = await ops.diff(main, path, change)
    expect(shown).toContain('+staged\n+unstaged')
    await ops.commit(main, [path], 'both')
    expect(git(main, 'diff', 'HEAD^', 'HEAD')).toBe(shown.trim())
  })

  it('원본 세션은 기존 폴더와 현재 브랜치를 유지하고 이슈 없는 세션은 별도 작업 폴더를 쓴다', async () => {
    const { main, git, tauri } = repository()
    const pathStore = new Map()
    const service = createWorktreeService({
      home: root,
      platform: process.platform === 'win32' ? 'win32' : 'linux',
      getEffective: async () => ({ values: { ...DEFAULT_SETTINGS, mainClonePath: main } }),
      originalFolder: async () => main,
      defaultBranch: async () => 'main',
      tauri,
      pathStore,
    })
    const target = { owner: 'org', repo: 'repo', number: null, key: 'original-0123456789ab', title: '본체' }
    expect(await service.openIssue(target)).toMatchObject({ path: main, branch: 'main' })
    git(main, 'switch', '-c', 'experiment')
    git(main, 'tag', 'experiment')
    expect(await service.currentBranch(main)).toBe('experiment')
    writeFileSync(join(main, 'base.txt'), 'changed\n')
    const branch = await service.openIssue({ ...target, key: 'session-0123456789ab' })
    expect(branch.path).not.toBe(main)
    expect(git(branch.path, 'branch', '--show-current')).toBe('minmo/session-0123456789ab')
    expect(git(branch.path, 'status', '--porcelain')).toBe('')
    expect(git(main, 'branch', '--show-current')).toBe('experiment')
    expect(git(main, 'status', '--porcelain')).toContain('M base.txt')
    expect(pathStore.size).toBe(1)
  })

  it('다른 저장소 안의 빈 하위 폴더를 해당 저장소의 원본으로 대신 사용하지 않는다', async () => {
    const { main, tauri } = repository()
    const child = join(main, 'subdir')
    mkdirSync(child)
    const service = createWorktreeService({
      home: root,
      platform: process.platform === 'win32' ? 'win32' : 'linux',
      getEffective: async () => ({ values: { ...DEFAULT_SETTINGS, mainClonePath: child } }),
      defaultBranch: async () => 'main',
      tauri,
      pathStore: new Map(),
    })
    await expect(service.openIssue({ owner: 'org', repo: 'repo', number: null, key: 'original-0123456789ab', title: '본체' }))
      .rejects.toMatchObject({ code: 'main_not_repo' })
    expect(existsSync(child)).toBe(true)
  })

  it('bare 저장소를 clone한 뒤 원본 작업 폴더는 한 번만 만든다', async () => {
    const { main, git, tauri } = repository()
    const clone = join(root, '_main')
    const actual = tauri.gitRun.getMockImplementation()!
    tauri.gitRun.mockImplementation(async (args, opts) => {
      if (args[0] !== 'clone') return actual(args, opts)
      if (args.at(-1) !== clone) throw new Error('예상하지 못한 clone 경로')
      return actual(['-C', main, ...args.slice(0, -2), main, clone], opts)
    })
    const service = createWorktreeService({
      home: root,
      platform: process.platform === 'win32' ? 'win32' : 'linux',
      getEffective: async () => ({ values: { ...DEFAULT_SETTINGS, mainClonePath: clone } }),
      defaultBranch: async () => 'main',
      tauri,
      pathStore: new Map(),
    })
    const target = { owner: 'org', repo: 'repo', number: null, key: 'original-0123456789ab', title: '본체' }
    const opened = await service.openIssue(target)
    expect(git(clone, 'rev-parse', '--is-bare-repository')).toBe('true')
    expect(existsSync(join(opened.path, 'base.txt'))).toBe(true)
    expect(await service.openIssue({ ...target, key: 'original-0123456789ac' })).toMatchObject({ path: opened.path, created: false, branch: 'main' })
    expect(git(opened.path, 'rev-parse', '--is-bare-repository')).toBe('false')
  })

  function worktreeRepository() {
    const { main, git, tauri } = repository()
    const path = join(root, '작업 폴더')
    const branch = 'issue/1-test'
    git(main, 'worktree', 'add', '-b', branch, path, 'main')
    git(path, 'commit', '--allow-empty', '-qm', 'unpublished')
    const local = git(path, 'rev-parse', 'HEAD')
    const target = { owner: 'org', repo: 'repo', number: 1, key: '1', title: 'test' }
    const service = createWorktreeService({
      home: root,
      platform: process.platform === 'win32' ? 'win32' : 'linux',
      getEffective: async () => ({ values: { ...DEFAULT_SETTINGS, mainClonePath: main } }),
      defaultBranch: async () => 'main',
      tauri,
      pathStore: new Map([[worktreeId(target.owner, target.repo, target.key), { branch, path, main }]]),
    })
    return { main, git, path, branch, local, target, service }
  }

  it('git switch 후 원본으로 돌아가지 않고 작업 폴더만 삭제해 양쪽 미전송 커밋을 보존한다', async () => {
    const { main, git, path, branch, local, target, service } = worktreeRepository()
    git(path, 'switch', '-c', 'other', 'main')
    git(path, 'commit', '--allow-empty', '-qm', 'other work')
    const other = git(path, 'rev-parse', 'HEAD')
    const result = await service.deleteWorktree(target, { requireConfirmation: true })
    if (result.status !== 'needs_confirmation') throw new Error('삭제 확인 누락')
    expect(result.review).toMatchObject({ branch, currentBranch: 'other', head: other, unpushed: 1 })
    expect(await service.deleteWorktree(target, { confirmed: true, review: result.review, deleteBranch: false })).toEqual({
      status: 'deleted',
    })
    expect(existsSync(path)).toBe(false)
    expect(git(main, 'rev-parse', branch)).toBe(local)
    expect(git(main, 'rev-parse', 'other')).toBe(other)
    expect(git(main, 'worktree', 'list', '--porcelain')).not.toContain('refs/heads/other')
  })

  it('원본 브랜치에서 확인 후 커밋이 바뀌면 삭제를 중단하고 다시 확인한 HEAD만 삭제한다', async () => {
    const { main, git, path, branch, target, service } = worktreeRepository()
    // 태그와 이름이 같아도 symbolic-ref --short 의 축약 방식에 영향을 받지 않는다.
    git(main, 'tag', branch, 'main')
    const result = await service.deleteWorktree(target)
    if (result.status !== 'needs_confirmation') throw new Error('미전송 커밋 확인 누락')
    expect(result.unpushed).toBe(1)
    git(path, 'commit', '--allow-empty', '-qm', 'newer')
    await expect(service.deleteWorktree(target, { confirmed: true, review: result.review })).rejects.toThrow()
    expect(existsSync(path)).toBe(true)
    git(main, 'branch', 'backup', `refs/heads/${branch}`)
    expect(await service.deleteWorktree(target)).toEqual({ status: 'deleted' })
    expect(existsSync(path)).toBe(false)
    expect(git(main, 'branch', '--list', branch)).toBe('')
    expect(git(main, 'branch', '--list', 'backup')).toBe('backup')
  })
})
