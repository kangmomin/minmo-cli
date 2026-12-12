// 실연결 스모크 (Phase 8.2, Shared Plan 통합 순서) — 실제 minmo 서버 + githubmock + vite dev(VITE_TAURI_MOCK=1)
// 로그인(E1 실호출 → 기기 코드 표시 → githubmock 이 바로 승인 → 앱이 E2 로 확인) → 트리 → 프로젝트 설정 저장(실 PUT)
// → 메모 저장 → 다른 기기(같은 세션 Node 요청) 수정 → 409 모달.
// 기본 `npm run e2e` 에는 포함되지 않는다(playwright.config.ts testIgnore). 서버 기동은 호출자 몫.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { routeGitHub } from './fixtures'

const LIVE_SERVER = (process.env.MINMO_LIVE_SERVER ?? 'http://127.0.0.1:8787').replace(/\/+$/, '')
const NOTES_PATH = '/projects/my-org/widgets/issues/42/notes'

/** E1 → 코드 표시 → (githubmock 이 바로 승인) → 앱이 E2 로 확인해 로그인. 세션 토큰은 앱이 키체인(mock)에 저장한 값을 읽는다 */
async function liveLogin(page: Page): Promise<string> {
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
  await page.getByRole('button', { name: 'GitHub로 로그인' }).click()
  await expect(page.getByTestId('device-user-code')).toHaveText('MOCK-CODE')
  // 승인 페이지 주소는 githubmock 의 것(loopback) — 앱은 이 주소를 브라우저로 연다
  await expect.poll(() => page.evaluate(() => window.__MINMO_MOCK__?.openedUrls[0] ?? '')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/login\/device$/)
  await expect(page.getByRole('button', { name: '설정', exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL(/\/$/)
  const session = await page.evaluate(() => window.__MINMO_MOCK__?.keychain['minmo.session'] ?? '')
  expect(session, '키체인에 세션 없음').toBeTruthy()
  return session
}

test.beforeAll(async ({ request }) => {
  const res = await request.get(`${LIVE_SERVER}/healthz`).catch((e: unknown) => {
    throw new Error(`minmo 서버(${LIVE_SERVER})에 연결할 수 없습니다 — githubmock·서버를 먼저 기동하세요: ${String(e)}`)
  })
  expect(res.status(), 'healthz').toBe(200)
})

test('실서버: 로그인 → 트리 → 프로젝트 설정 저장 → 메모 저장 → 다른 기기 수정 → 409 모달', async ({ page, request }) => {
  // GitHub REST 만 fixture — minmo 서버 호출은 가로채지 않는다
  await routeGitHub(page)

  // 1) 로그인
  const session = await liveLogin(page)
  const auth = { Authorization: `Bearer ${session}` }

  // 2) 트리
  await page.getByTestId('org-node-my-org').click()
  await page.getByTestId('repo-node-my-org/widgets').click()
  await expect(page.getByTestId('issue-row-42')).toBeVisible()

  // 3) 프로젝트 설정 저장(실서버 PUT) — 키보드 접근 가능한 ⚙ 버튼 경로
  const template = `feat/{number}-live${Date.now() % 100000}`
  await page.getByRole('button', { name: 'widgets 프로젝트 설정' }).click()
  const dialog = page.getByRole('dialog', { name: '설정', exact: true })
  await dialog.getByLabel('브랜치 템플릿').fill(template)
  await dialog.getByRole('button', { name: '저장' }).click()
  await expect(dialog.getByText('저장했습니다', { exact: true })).toBeVisible()
  const saved = await request.get(`${LIVE_SERVER}/projects/my-org/widgets/settings`, { headers: auth })
  expect(saved.status()).toBe(200)
  expect((await saved.json()) as Record<string, unknown>).toMatchObject({ branchTemplate: template })

  // 설정은 저장 뒤에도 열려 있다 — Esc 로 닫는다
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()

  // 4) 메모 입력 → 저장
  await page.getByTestId('issue-row-42').click()
  await page.getByRole('tab', { name: '메모' }).click()
  const editor = page.getByRole('textbox', { name: '메모' })
  await expect(editor).toBeEnabled()
  await editor.fill('device A')
  await expect(page.getByTestId('notes-status')).toHaveAttribute('data-state', 'saved', { timeout: 10_000 })
  const afterA = await request.get(`${LIVE_SERVER}${NOTES_PATH}`, { headers: auth })
  expect(((await afterA.json()) as { body: string }).body).toBe('device A')

  // 5) 다른 기기: 같은 세션으로 baseUpdatedAt 없이 덮어쓰기
  const other = await request.put(`${LIVE_SERVER}${NOTES_PATH}`, { headers: auth, data: { body: 'device B' } })
  expect(other.status()).toBe(200)

  // 6) 이 기기에서 이어서 입력 → 직전 updatedAt 을 base 로 PUT → 409 → 모달
  await editor.fill('device A edit 2')
  await expect(page.getByText('다른 기기에서 수정됨')).toBeVisible({ timeout: 10_000 })
  await page.getByRole('button', { name: '서버 내용 불러오기' }).click()
  await expect(editor).toHaveValue('device B')

  // 7) 탭을 떠난 뒤 도착하는 충돌도 보존한다. 결정을 미루고 편집한 내용은 명시적으로 선택한 뒤에만 저장한다.
  const next = await request.put(`${LIVE_SERVER}${NOTES_PATH}`, { headers: auth, data: { body: 'device B edit 2' } })
  expect(next.status()).toBe(200)
  const conflict = page.waitForResponse((r) => r.url().endsWith(NOTES_PATH) && r.request().method() === 'PUT' && r.status() === 409)
  await editor.fill('device A draft')
  await page.getByRole('tab', { name: '변경', exact: true }).click()
  await conflict
  await page.getByRole('tab', { name: '메모', exact: true }).click()
  const compare = page.getByRole('dialog', { name: '다른 기기에서 수정됨' })
  await expect(compare).toContainText('device A draft')
  await expect(compare).toContainText('device B edit 2')
  await compare.getByRole('button', { name: '나중에 결정' }).click()
  await editor.fill('A와 B를 합친 본문')
  const pending = await request.get(`${LIVE_SERVER}${NOTES_PATH}`, { headers: auth })
  expect((await pending.json()).body).toBe('device B edit 2')
  await page.getByRole('button', { name: '충돌 확인' }).click()
  await compare.getByRole('button', { name: '내 내용으로 덮어쓰기' }).click()
  await expect(page.getByTestId('notes-status')).toHaveAttribute('data-state', 'saved')
  const final = await request.get(`${LIVE_SERVER}${NOTES_PATH}`, { headers: auth })
  expect((await final.json()).body).toBe('A와 B를 합친 본문')
})
