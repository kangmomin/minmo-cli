import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { GITHUB, expandWidgets, json, login, openSettings, openTerminal, routeGitHub, routeServer } from './fixtures'

test.beforeEach(async ({ page }) => {
  await routeServer(page)
  await routeGitHub(page)
  await page.route(`${GITHUB}/repos/my-org/widgets/issues/42**`, (r) =>
    json(r, 200, {
      number: 42,
      title: 'Add login',
      state: 'open',
      html_url: 'https://github.com/my-org/widgets/issues/42',
      body: '[문서](src/note.md#L2) [안내](README.md:2) ![화면](images/example.png) [외부](../secret.txt)',
    }),
  )
  await login(page)
  await expandWidgets(page)
  await page.getByTestId('issue-row-42').click()
  await expect(page.getByTestId('issue-branch')).toHaveText('feat/42')
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><circle cx="2" cy="2" r="1"/></svg>').toString(
    'base64',
  )
  await page.evaluate((vector) => {
    const root = JSON.parse(localStorage.getItem('minmo-ui')!).state.worktreePathMap['my-org/widgets#42'].path
    window.__MINMO_MOCK__!.seedFolder(root, {
      'README.md': '시작\n읽을 줄',
      'src/note.md': '첫 번째 줄\n찾는 문장\n마지막 줄',
      'images/example.png': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      '도면.svg': vector,
      '복원.png': 'YWJj',
    })
  }, svg)
})

const side = (page: Page) => page.getByRole('complementary', { name: '파일 미리보기' })
async function clickLink(page: Page, data: string) {
  const screen = page.locator('[data-testid="terminal-pane"] .xterm-screen')
  await screen.hover({ position: { x: 40, y: 50 } })
  await page.evaluate((s) => window.__MINMO_MOCK__!.emitPty(1, '\x1b[2J\x1b[H' + s + '\r\n'), data)
  await expect(page.getByTestId('terminal-pane')).toContainText(data.includes(']8;') ? 'image-link' : data)
  const position = { x: 24, y: 7 }
  await screen.hover({ position, modifiers: ['Control'] })
  await expect(screen).toHaveClass(/xterm-cursor-pointer/)
  await screen.click({ position, modifiers: ['Control'] })
}

test('터미널과 OSC 8 링크는 오른쪽에서 열고, 전환해도 셸을 유지한다', async ({ page }) => {
  await openTerminal(page)
  await expect(page.getByTestId('terminal-pane')).toContainText('minmo mock terminal')
  await clickLink(page, 'src/note.md:2:3')
  const preview = side(page)
  await expect(preview.locator('mark')).toHaveText('찾는 문장')
  const root = await page.evaluate(() => JSON.parse(localStorage.getItem('minmo-ui')!).state.worktreePathMap['my-org/widgets#42'].path)
  await clickLink(page, `\x1b]8;;file://${root}/images/example.png\x07image-link\x1b]8;;\x07`)
  await expect(preview.getByRole('tab')).toHaveCount(2)
  await expect.poll(() => preview.getByRole('img').evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1)
  await preview.getByRole('tab', { name: 'note.md' }).click()
  await expect(preview.locator('mark')).toHaveText('찾는 문장')
  const handle = page.getByRole('separator', { name: '파일 미리보기 크기 조절' })
  await handle.press('ArrowLeft')
  await expect(handle).toHaveAttribute('aria-valuenow', '55')
  await page.getByTestId('issue-row-etc').click()
  await expect(preview).toBeHidden()
  await page.getByTestId('issue-row-42').click()
  await expect(preview.locator('mark')).toHaveText('찾는 문장')
  await preview.getByRole('button', { name: /note.md 미리보기 닫기/ }).click()
  await preview.getByRole('button', { name: /example.png 미리보기 닫기/ }).click()
  await expect(preview).toBeHidden()
  expect(await page.evaluate(() => window.__MINMO_MOCK__!.ptySpawns)).toBe(1)
})

test('이슈 본문에서 문서와 이미지를 열고 파일 트리에서 이미지를 추가한다', async ({ page }) => {
  await page.getByRole('tab', { name: '이슈', exact: true }).click()
  await page.getByRole('button', { name: '문서', exact: true }).click()
  await expect(side(page).locator('mark')).toHaveText('찾는 문장')
  await page.getByRole('button', { name: '안내', exact: true }).click()
  await expect(side(page).locator('mark')).toHaveText('읽을 줄')
  await page.getByRole('button', { name: '이미지: 화면' }).click()
  await expect(side(page).getByRole('img')).toBeVisible()
  await expect(page.getByRole('button', { name: '외부', exact: true })).toHaveCount(0)
  await page.getByRole('tab', { name: '파일', exact: true }).click()
  await page.getByText('도면.svg', { exact: true }).first().click()
  await expect(page.getByTestId('files-tab').locator('.cm-editor')).toBeVisible()
  await page.getByRole('button', { name: '사이드 탭에서 미리보기' }).click()
  await expect(side(page).getByRole('img', { name: '도면.svg' })).toBeVisible()
  await expect(side(page).getByRole('tab')).toHaveCount(4)
})

test('파일 탭에서 문서와 표를 읽고 원문을 전환해도 편집기는 유지된다', async ({ page }) => {
  await page.evaluate(() => {
    const root = JSON.parse(localStorage.getItem('minmo-ui')!).state.worktreePathMap['my-org/widgets#42'].path
    window.__MINMO_MOCK__!.seedFolder(root, {
      'guide.md': '# 안내서\n\n[표 열기](table.csv) [데이터](data.json)',
      'table.csv': '항목,값\n테스트,"1,000"',
      'data.json': '{"count":1000}',
    })
  })
  await page.getByRole('tab', { name: '파일', exact: true }).click()
  await page.getByTestId('file-row-guide.md').click()
  const editor = page.getByTestId('files-tab').locator('.cm-editor')
  await expect(editor).toContainText('# 안내서')
  await page.getByRole('button', { name: '사이드 탭에서 미리보기' }).click()
  const preview = side(page)
  await expect(preview.getByRole('heading', { name: '안내서' })).toBeVisible()
  await preview.getByRole('button', { name: '표 열기' }).click()
  await expect(preview.getByRole('cell', { name: '1,000' })).toBeVisible()
  await preview.getByRole('button', { name: '원문 보기' }).click()
  await expect(preview.locator('code')).toContainText('테스트,"1,000"')
  await preview.getByRole('tab', { name: 'guide.md' }).click()
  await preview.getByRole('button', { name: '데이터' }).click()
  await expect(preview.locator('code')).toHaveText('{\n  "count": 1000\n}', { useInnerText: true })
  await preview.getByRole('tab', { name: 'table.csv' }).click()
  await expect(preview.locator('code')).toContainText('테스트,"1,000"')
  await preview.getByRole('button', { name: '서식 보기' }).click()
  await expect(preview.getByRole('table')).toBeVisible()
  await expect(editor).toContainText('# 안내서')
})

test('깨진 이미지는 새로고침으로 복구하고 파일 이름 변경과 삭제를 미리보기에 반영한다', async ({ page }) => {
  await page.getByRole('tab', { name: '파일', exact: true }).click()
  await page.getByTestId('file-row-복원.png').click()
  const preview = side(page)
  await expect(preview.getByRole('alert')).toContainText('이미지 형식')
  await page.evaluate(() => {
    const root = JSON.parse(localStorage.getItem('minmo-ui')!).state.worktreePathMap['my-org/widgets#42'].path
    window.__MINMO_MOCK__!.seedFolder(root, {
      '복원.png': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    })
  })
  await preview.getByRole('button', { name: '미리보기 새로고침' }).click()
  await expect.poll(() => preview.getByRole('img').evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1)
  const files = page.getByTestId('files-tab')
  await files.getByRole('button', { name: '이름 바꾸기' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('이름', { exact: true }).fill('이동.png')
  await dialog.getByRole('button', { name: '확인' }).click()
  await expect(preview.getByRole('img', { name: '이동.png' })).toBeVisible()
  await files.getByRole('button', { name: '삭제', exact: true }).click()
  await dialog.getByRole('button', { name: '삭제', exact: true }).click()
  await expect(preview).toBeHidden()
})

test('좁은 화면에서 같은 이슈를 다시 선택하면 미리보기가 터미널을 가리지 않는다', async ({ page }) => {
  await openTerminal(page)
  await page.setViewportSize({ width: 480, height: 790 })
  await page.getByRole('tab', { name: '이슈', exact: true }).click()
  await page.getByRole('button', { name: '문서', exact: true }).click()
  await expect(side(page).locator('mark')).toHaveText('찾는 문장')
  await page.getByRole('button', { name: '이슈 목록 보기', exact: true }).click()
  await page.getByTestId('issue-row-42').click()
  await expect(side(page)).toBeHidden()
  await page.getByRole('tab', { name: '터미널', exact: true }).click()
  await expect(page.getByTestId('terminal-pane').getByLabel('터미널 입력')).toBeVisible()
})

test('탭 간격과 분할 크기를 조절해도 터미널이 다시 시작되지 않는다', async ({ page }) => {
  const settings = await openSettings(page, '모양')
  const gap = settings.getByRole('slider', { name: '탭 간격' })
  await gap.press('ArrowRight')
  await expect(gap).toHaveValue('5')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tablist').first()).toHaveCSS('gap', '5px')
  await openTerminal(page)
  const input = page.getByTestId('terminal-pane').getByLabel('터미널 입력')
  await input.focus()
  await page.keyboard.press('Control+d')
  await expect(page.getByTestId('terminal-pane')).toHaveCount(2)
  const handle = page.getByRole('separator', { name: /터미널 좌우/ })
  await expect(handle).toHaveAttribute('aria-valuenow', '50')
  const box = (await handle.boundingBox())!
  await handle.hover()
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  expect(Number(await handle.getAttribute('aria-valuenow'))).toBeGreaterThan(55)
  await handle.dblclick()
  await expect(handle).toHaveAttribute('aria-valuenow', '50')
  await handle.press('ArrowRight')
  await expect(handle).toHaveAttribute('aria-valuenow', '55')
  await expect.poll(() => page.evaluate(() => window.__MINMO_MOCK__!.ptySpawns)).toBe(2)
  await page.getByTestId('issue-row-etc').click()
  await expect(handle).toBeHidden()
  await page.getByTestId('issue-row-42').click()
  await expect(handle).toHaveAttribute('aria-valuenow', '55')
  await page.reload()
  const restored = await openSettings(page, '모양')
  await expect(restored.getByRole('slider', { name: '탭 간격' })).toHaveValue('5')
})
