// 화면·편집기·작업 폴더 경계에서의 회귀 검사
import { expect, test, type Page } from '@playwright/test'

import { fixture, login, routeGitHub, routeServer } from './fixtures'

async function openIssue(page: Page, settings: Record<string, string> = {}) {
  await routeServer(page, (_req, path) => {
    if (!path.endsWith('/settings/effective')) return
    const body = fixture<{ values: Record<string, string> }>('effective-project-override.json')
    Object.assign(body.values, settings)
    return { status: 200, body }
  })
  await routeGitHub(page)
  await login(page)
  for (const testId of ['org-node-my-org', 'repo-node-my-org/widgets']) {
    const button = page.getByTestId(testId)
    await expect(button).toBeVisible()
    if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click()
  }
  const row = page.getByTestId('issue-row-42')
  await row.click()
  await expect(page.getByTestId('issue-branch')).toBeVisible()
  return row
}

test('기본 보기와 간단히 보기에서 작업 공간 제목을 유지하고 삭제 버튼의 글자를 읽을 수 있다', async ({ page }) => {
  const row = await openIssue(page)
  const title = page.getByRole('heading', { level: 1, name: 'minmo 작업 공간' })
  await expect(title).toHaveCount(1)
  await page.getByTestId('compact-toggle').click()
  await expect(title).toHaveCount(1)
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'worktree 삭제' }).click()
  const button = page.getByRole('dialog', { name: 'worktree 삭제' }).getByRole('button', { name: '삭제', exact: true })
  const contrast = await button.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d')!
    const lum = (color: string) => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (c) => c / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const style = getComputedStyle(el)
    const [hi, lo] = [lum(style.backgroundColor), lum(style.color)].sort((a, b) => b - a)
    return (hi + 0.05) / (lo + 0.05)
  })
  expect(contrast).toBeGreaterThanOrEqual(4.5)
})

test('저장 안 한 파일이 있으면 삭제 전에 목록과 선택지를 표시하고 저장 후에도 폴더를 유지한다', async ({ page }) => {
  const other = await page.context().newPage()
  const row = await openIssue(page)
  await openIssue(other)
  const remove = async () => {
    await row.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'worktree 삭제' }).click()
  }
  await page.getByRole('tab', { name: '파일', exact: true }).click()
  await page.getByText('README.md', { exact: true }).first().click()
  const editor = page.locator('.cm-content')
  await editor.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' 첫 번째 초안')
  await expect(page.getByText(/저장 안 됨/)).toBeVisible()
  await remove()
  const dialog = page.getByRole('dialog', { name: 'worktree 삭제' })
  await expect(dialog).toContainText('저장하지 않은 파일 1개')
  await expect(dialog).toContainText('README.md')
  await expect(dialog.getByRole('checkbox', { name: /로컬 브랜치도 삭제/ })).not.toBeChecked()
  const viewport = page.viewportSize()!
  await page.setViewportSize({ width: 320, height: 568 })
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  for (const name of ['취소', '저장 후 닫기', '변경 버리고 삭제']) {
    await expect(dialog.getByRole('button', { name })).toBeInViewport({ ratio: 1 })
  }
  const details = dialog.getByRole('group', { name: '삭제 전 확인' })
  await details.focus()
  await expect(details).toBeFocused()
  await dialog.getByRole('button', { name: '취소' }).click()
  await page.setViewportSize(viewport)
  await expect(editor).toContainText('첫 번째 초안')
  await expect(row).toHaveAttribute('data-worktree', 'true')
  // 같은 출처의 다른 창이 공유 잠금을 보유하면 이 창에서 그 초안을 버릴 수 없어야 한다.
  await other.getByRole('tab', { name: '파일', exact: true }).click()
  await other.getByText('src', { exact: true }).first().click()
  await other.getByText('index.ts', { exact: true }).first().click()
  const secondEditor = other.locator('.cm-content')
  await secondEditor.click()
  await other.keyboard.insertText('다른 창의 편집본')
  await expect(other.getByText(/저장 안 됨/)).toBeVisible()
  await remove()
  await expect(dialog.getByRole('alert')).toContainText('다른 창에서 편집')
  await dialog.getByRole('button', { name: '닫기' }).click()
  await expect(secondEditor).toContainText('다른 창의 편집본')
  await other.keyboard.press('Control+s')
  await expect(other.getByText(/저장했습니다/)).toBeVisible()
  await expect(editor).toContainText('첫 번째 초안')
  await remove()
  await expect(dialog).toContainText('저장하지 않은 파일 1개')
  await dialog.getByRole('button', { name: '저장 후 닫기' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(secondEditor).toContainText('다른 창의 편집본')
  await other.close()
  await expect(page.getByText(/저장 안 됨/)).toHaveCount(0)
  await expect(row).toHaveAttribute('data-worktree', 'true')
  await page.getByRole('button', { name: '다시 불러오기', exact: true }).click()
  await expect(editor).toContainText('첫 번째 초안')

  await editor.click()
  await page.keyboard.insertText(' 버릴 초안')
  await expect(page.getByText(/저장 안 됨/)).toBeVisible()
  await page.getByRole('tab', { name: '변경', exact: true }).click()
  await remove()
  await dialog.getByRole('button', { name: '변경 버리고 삭제' }).click()
  await expect(row).not.toHaveAttribute('data-worktree', 'true')
  const removals = await page.evaluate(() => window.__MINMO_MOCK__?.gitCalls.filter((args) => args.includes('remove')))
  expect(removals).toHaveLength(1)
  expect(await page.evaluate(() => window.__MINMO_MOCK__?.gitCalls.some((args) => args.includes('update-ref')))).toBe(false)
})

test('터미널에서 브랜치를 바꾸면 두 브랜치를 표시하고 작업 폴더만 삭제한다', async ({ page }) => {
  const row = await openIssue(page)
  const current = 'fix/작업-' + 'a'.repeat(100)
  await page.evaluate((branch) => {
    const map = JSON.parse(localStorage.getItem('minmo-ui') ?? '{}').state.worktreePathMap as Record<string, { path: string }>
    window.__MINMO_MOCK__!.setWorktreeBranch(map['my-org/widgets#42'].path, branch)
  }, current)
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'worktree 삭제' }).click()
  const dialog = page.getByRole('dialog', { name: 'worktree 삭제' })
  await expect(dialog).toContainText('원본 브랜치 feat/42')
  await expect(dialog).toContainText(`현재 브랜치 ${current}`)
  await expect(dialog).toContainText('두 브랜치는 모두 유지합니다')
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 568 })
  const details = dialog.getByRole('group', { name: '삭제 전 확인' })
  await expect.poll(() => details.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  const remove = dialog.getByRole('button', { name: '삭제', exact: true })
  await expect(remove).toBeInViewport({ ratio: 1 })
  await remove.click()
  await expect(dialog).toHaveCount(0)
  await expect(row).not.toHaveAttribute('data-worktree', 'true')
  const calls = await page.evaluate(() => window.__MINMO_MOCK__!.gitCalls)
  expect(calls.filter((args) => args.includes('remove'))).toHaveLength(1)
  expect(calls.some((args) => args.includes('update-ref'))).toBe(false)
})

test('로컬 브랜치 삭제를 직접 선택했을 때만 확인한 브랜치와 HEAD를 함께 전달한다', async ({ page }) => {
  const row = await openIssue(page)
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'worktree 삭제' }).click()
  const dialog = page.getByRole('dialog', { name: 'worktree 삭제' })
  await dialog.getByRole('checkbox', { name: /로컬 브랜치도 삭제/ }).check()
  await dialog.getByRole('button', { name: '삭제', exact: true }).click()
  await expect(row).not.toHaveAttribute('data-worktree', 'true')
  const args = await page.evaluate(() => window.__MINMO_MOCK__?.gitCalls.find((a) => a.includes('update-ref')))
  expect(args?.slice(-2)).toEqual(['refs/heads/feat/42', expect.stringMatching(/^[0-9a-f]{40}$/)])
})

test('설치 스크립트가 실행 중이어도 터미널과 파일 탭을 쓸 수 있다', async ({ page }) => {
  const long = Array.from({ length: 240 }, (_, i) => `echo ${i}`).join('\n')
  await openIssue(page, { postCreateScript: long, postCreateScriptPosix: long })
  const log = page.getByTestId('setup-log')
  const cancel = log.getByRole('button', { name: '취소' })
  await expect(cancel).toBeVisible()
  await expect(page.getByRole('button', { name: '터미널 열기' })).toBeEnabled()
  await page.getByRole('tab', { name: '파일', exact: true }).click()
  await expect(page.getByText('README.md', { exact: true }).first()).toBeVisible()
  await cancel.click()
  await expect(log.getByRole('status')).toContainText('취소됨')
  await expect(log.getByRole('button', { name: '다시 실행' })).toBeVisible()
})

test('편집기 로드에 실패해도 일반 텍스트로 편집하고 단축키로 저장한다', async ({ page }) => {
  await page.route('**/features/files/CodeEditor.tsx*', (route) => route.abort('failed'))
  await openIssue(page)
  await page.getByRole('tab', { name: '파일', exact: true }).click()
  await page.getByText('README.md', { exact: true }).first().click()
  await expect(page.getByRole('alert')).toContainText('일반 텍스트')
  const editor = page.getByRole('textbox', { name: 'README.md 편집' })
  await editor.fill('일반 텍스트 저장')
  await editor.press('Control+s')
  await expect(page.getByText('저장했습니다', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '다시 불러오기', exact: true }).click()
  await expect(editor).toHaveValue('일반 텍스트 저장')
})

test('이슈를 보기 전에는 마크다운을 내려받지 않고, 연결이 끊기면 받은 원문을 안전하게 보여 준다', async ({ page }) => {
  let requests = 0
  await page.route('**/features/issue/IssueMarkdown.tsx*', (route) => {
    requests++
    return requests === 1 ? route.abort('failed') : route.continue()
  })
  await openIssue(page)
  expect(requests).toBe(0)
  await page.getByRole('tab', { name: '이슈', exact: true }).click()
  const body = page.getByRole('region', { name: '이슈 본문' })
  await expect(body.getByRole('alert')).toContainText('본문 서식')
  await body.getByText('원문 보기').click()
  await expect(body.locator('pre')).toHaveText('로그인 화면을 만든다')
  await body.getByRole('button', { name: '다시 시도' }).click()
  await expect(body.locator('.markdown')).toHaveText('로그인 화면을 만든다')
})

test('긴 브랜치와 REST 상태가 좁은 화면에서도 다른 정보와 겹치지 않는다', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  const suffix = 'organization-settings-and-automatic-repository-refresh-after-login'.repeat(2)
  await openIssue(page, { branchTemplate: `feat/{number}-${suffix}` })
  const badge = page.getByText('gh 미사용(REST)', { exact: true })
  await expect(badge).toBeVisible()
  const overlap = await badge.evaluate((node) => {
    const title = node.previousElementSibling!.getBoundingClientRect()
    const rect = node.getBoundingClientRect()
    return Math.min(title.bottom, rect.bottom) > Math.max(title.top, rect.top) && title.right > rect.left
  })
  expect(overlap).toBe(false)
  await page.getByRole('button', { name: '터미널 열기' }).click()
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('minmo mock terminal')
  for (const width of [1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 768 })
    const branch = page.getByTestId('issue-branch')
    await expect(branch).toHaveAttribute('title', `feat/42-${suffix}`)
    await expect(branch).toBeVisible()
    // 터미널 낭독기용 행의 크기가 뒤늦게 바뀌어도 페이지 폭은 즉시 맞아야 한다.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    const box = await branch.boundingBox()
    expect(box!.x + box!.width).toBeLessThanOrEqual(width)
  }
})

test('작은 화면에서도 파일을 편집하고 변경 목록, diff, 커밋 입력란을 함께 볼 수 있다', async ({ page }) => {
  await openIssue(page)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.getByRole('tab', { name: '파일', exact: true }).click()
  await page.getByText('README.md', { exact: true }).first().click()
  const content = page.locator('.cm-content')
  await content.click()
  await page.keyboard.insertText('작은 화면에서 편집')
  await expect(content).toContainText('작은 화면에서 편집')
  await expect(page.getByText(/저장 안 됨/)).toBeInViewport({ ratio: 1 })
  await expect.poll(() => page.locator('.cm-editor').evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(60)
  await page.getByRole('tab', { name: '변경', exact: true }).click()
  const tab = page.getByTestId('changes-tab')
  const parts = [tab.getByText('전체 선택'), tab.locator('pre[aria-label="diff"]'), tab.getByLabel('커밋 메시지')]
  let bottom = 0
  for (const el of parts) {
    await expect(el).toBeInViewport({ ratio: 1 })
    const box = (await el.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(bottom)
    bottom = box.y + box.height
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  // 데스크톱 최소 창에서 사이드바를 최대로 늘리면 실제 작업 영역은 420px이다.
  await page.setViewportSize({ width: 900, height: 600 })
  const splitter = page.getByRole('separator', { name: '사이드바 폭' })
  await splitter.press('End')
  await expect(splitter).toHaveAttribute('aria-valuenow', '480')
  await expect.poll(() => parts[1].evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.getByRole('tab', { name: '파일', exact: true }).click()
  await expect(page.getByRole('button', { name: '변경 버리고 다시 불러오기' })).toBeInViewport({ ratio: 1 })
  await expect.poll(() => page.getByRole('main').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await expect(content).toContainText('작은 화면에서 편집')
})
