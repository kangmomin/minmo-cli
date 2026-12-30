import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { GITHUB, expandWidgets, json, login, routeGitHub, routeServer } from './fixtures'

test.beforeEach(async ({ page }) => {
  await routeServer(page)
  await routeGitHub(page)
  await login(page)
})

async function session(page: Page, kind: '원본' | '이슈 없는', title?: string) {
  await page.getByRole('button', { name: `${kind} 세션 열기`, exact: true }).click()
  const dialog = page.getByRole('dialog')
  if (title) await dialog.getByLabel('세션 이름').fill(title)
  await dialog.getByRole('button', { name: '세션 열기', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  if (title) await expect(page.getByTestId('issue-header')).toContainText(title)
}

test('일반 폴더와 이름을 지정한 세션은 Git 없이 열리고 닫힌다', async ({ page }) => {
  await page.evaluate(() => window.__MINMO_MOCK__!.seedFolder('/work', { '메모.txt': '일반 폴더입니다' }))
  await page.getByRole('button', { name: '저장소 추가' }).click()
  await page.getByRole('menuitem', { name: '폴더 열기…' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('저장소 폴더').fill('/work')
  await dialog.getByRole('button', { name: '열기' }).click()
  await expect(page.getByTestId('issue-row-etc')).toHaveCount(0)
  await session(page, '원본', '한글 작업')
  await expect(page.getByTestId('issue-header')).toContainText('/work')
  await expect(page.getByTestId('terminal-pane')).toContainText('minmo mock terminal')
  await expect(page.getByRole('tab', { name: '변경' })).toHaveCount(0)
  await page.getByRole('tab', { name: '파일' }).click()
  await expect(page.getByText('메모.txt', { exact: true }).first()).toBeVisible()
  await session(page, '이슈 없는', '새 작업')
  await expect(page.getByTestId('issue-header')).toContainText('/work')
  const first = page.locator('[data-testid^="issue-row-folder-original-"]')
  await first.click({ button: 'right' })
  await page.getByRole('menuitem', { name: /세션 닫기/ }).click()
  await dialog.getByRole('button', { name: '세션 닫기' }).click()
  await expect(first).toHaveCount(0)
  await expect(page.getByTestId('issue-header')).toContainText('새 작업')
  expect((await page.evaluate(() => window.__MINMO_MOCK__!.gitCalls)).every((args) => args.includes('rev-parse'))).toBe(true)
  await page.reload()
  await expect(page.locator('[data-testid^="issue-row-folder-"]')).toContainText('새 작업')
})

test('bare 원본을 재사용하고 이름이 없는 세션은 각각 별도 브랜치에서 시작한다', async ({ page }) => {
  await expandWidgets(page)
  await session(page, '원본', '원본 편집')
  await expect(page.getByTestId('issue-header')).toContainText('_original')
  await session(page, '원본', '원본 확인')
  await expect(page.getByTestId('issue-branch')).toHaveText('main')
  const calls = await page.evaluate(() => window.__MINMO_MOCK__!.gitCalls)
  expect(calls.filter((a) => a.includes('worktree') && a.includes('add'))).toHaveLength(1)
  await session(page, '이슈 없는')
  const rows = page.locator('[data-testid^="issue-row-session-"]')
  await expect(rows.first()).toContainText(/[가-힣]+ [가-힣]+ [0-9a-f]{4}/)
  await expect(page.getByTestId('issue-branch')).toHaveText(/^minmo\/session-/)
  const branch = await page.getByTestId('issue-branch').innerText()
  await session(page, '이슈 없는', '리서치')
  await expect(rows).toHaveCount(2)
  await expect(page.getByTestId('issue-branch')).toHaveText(/^minmo\/session-/)
  await expect(page.getByTestId('issue-branch')).not.toHaveText(branch)
  await rows.first().click()
  await expect(page.getByTestId('issue-branch')).toHaveText(branch)
  await page.getByTestId('issue-row-etc').click()
  await expect(page.getByTestId('issue-branch')).toHaveText('etc')
})

test('저장소를 드래그하거나 키보드로 정렬하고 빈 그룹으로 이동한다', async ({ page }) => {
  await page.route(`${GITHUB}/orgs/my-org/repos**`, (r) =>
    json(
      r,
      200,
      ['api', 'ui', 'widgets'].map((name) => ({ name, owner: { login: 'my-org' }, default_branch: 'main' })),
    ),
  )
  await page.getByTestId('org-node-my-org').click()
  const entries = page.locator('[data-testid^="repo-node-my-org/"]')
  const repo = (name: string) => page.getByTestId(`repo-node-my-org/${name}`)
  await expect(entries).toHaveCount(3)
  async function drag(source: Locator, dest: Locator) {
    const target = await dest.boundingBox()
    if (!target) throw new Error('드롭 대상이 보이지 않습니다')
    await source.hover()
    await page.mouse.down()
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 })
    await expect(page.locator('[data-repo-over], [data-group-over]')).toHaveCount(1)
    await page.mouse.up()
  }
  await drag(repo('api'), repo('widgets'))
  await expect(entries).toHaveText(['ui', 'widgets', 'api'])
  await repo('api').press('Alt+ArrowUp')
  await expect(entries).toHaveText(['ui', 'api', 'widgets'])
  await page.reload()
  await expect(entries).toHaveText(['ui', 'api', 'widgets'])
  for (const name of ['백엔드', '운영']) {
    await page.getByRole('button', { name: '그룹 만들기' }).click()
    await page.getByLabel('그룹 이름').fill(name)
    await page.getByLabel('그룹 이름').press('Enter')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  const group = (name: string) => page.locator('[data-testid^="group-node-"]').filter({ hasText: name })
  await drag(repo('api'), group('백엔드'))
  await expect(repo('api')).toHaveCount(2)
  await drag(repo('api').first(), group('운영'))
  await expect
    .poll(() =>
      page.evaluate(() => {
        const { groups } = JSON.parse(localStorage.getItem('minmo-repos')!).state
        return Object.fromEntries(
          Object.values(groups as Record<string, { name: string; repos: string[] }>).map(({ name, repos }) => [name, repos]),
        )
      }),
    )
    .toEqual({ 백엔드: [], 운영: ['my-org/api'] })
  await expect(repo('api')).toHaveCount(2)
  await repo('api').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '그룹에서 빼기' }).click()
  await expect(repo('api')).toHaveCount(1)
  await expect(entries).toHaveText(['ui', 'api', 'widgets'])
})
