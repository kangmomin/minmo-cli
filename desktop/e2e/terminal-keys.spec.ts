// 터미널 단축키 — Ctrl+V 붙여넣기, 선택 후 Ctrl+C 복사(Windows Terminal 방식), Ctrl + / - / 0 글자 크기. 실제 xterm + mock PTY(에코)
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { expandWidgets, login, openTerminal, routeGitHub, routeServer } from './fixtures'

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

test.beforeEach(async ({ page }) => {
  await routeServer(page)
  await routeGitHub(page)
  await login(page)
  await expandWidgets(page)
  await page.getByTestId('issue-row-42').click()
  await openTerminal(page)
  await expect(page.getByTestId('terminal-pane')).toContainText('minmo mock terminal')
})

/** 터미널(PTY)로 간 입력 전체 */
const sent = (page: Page) => page.evaluate(() => window.__MINMO_MOCK__!.ptyWrites)
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText())

test('이슈를 고르기만 해서는 터미널이 뜨지 않는다 · Ctrl+T 로 열고, ★기타에서 다시 누르면 새 터미널 탭(^T 는 보내지 않는다)', async ({ page }) => {
  // 다른 이슈(기타)를 고른다 — 작업 폴더는 준비되지만 터미널은 만들지 않는다
  await page.getByTestId('issue-row-etc').click()
  await expect(page.getByTestId('issue-branch')).toBeVisible()
  await expect(page.getByRole('button', { name: '터미널 열기' })).toBeVisible()
  await expect(page.locator('[data-testid="terminal-pane"]:visible')).toHaveCount(0)
  // 만든 터미널은 #42 의 하나뿐이다
  await expect(page.getByTestId('terminal-pane')).toHaveCount(1)

  // 포커스가 터미널 밖에 있어도 Ctrl+T 로 연다
  await page.keyboard.press('Control+t')
  await expect(page.locator('[data-testid="terminal-pane"]:visible')).toHaveCount(1)
  await expect(page.locator('[data-testid="terminal-pane"]:visible')).toContainText('minmo mock terminal')
  // 터미널 안에서 다시 누르면 ★기타는 새 터미널 탭이다(D-12) — 탭 2개, 보이는 패널은 새 탭의 1개
  await page.locator('[data-testid="terminal-pane"]:visible').getByLabel('터미널 입력').focus()
  await page.keyboard.press('Control+t')
  await expect(page.getByRole('tablist', { name: '터미널 탭', exact: true }).getByRole('tab')).toHaveCount(2)
  await expect(page.getByRole('tab', { name: '터미널 2', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('[data-testid="terminal-pane"]:visible')).toHaveCount(1)
  expect(await sent(page)).toEqual([])

  // 먼저 연 이슈(#42)의 터미널은 그대로다
  await page.getByTestId('issue-row-42').click()
  await expect(page.locator('[data-testid="terminal-pane"]:visible')).toHaveCount(1)
})

test('#78 터미널 탭에서 터미널이 떠 있는 이슈를 트리에서 누르면(마우스·Enter) 바로 입력한다 · 터미널이 없거나 다른 탭이면 포커스는 그대로', async ({ page }) => {
  // 터미널은 #42 의 하나뿐이다
  const input42 = page.getByTestId('terminal-pane').getByLabel('터미널 입력')
  const row42 = page.getByTestId('issue-row-42')
  const rowEtc = page.getByTestId('issue-row-etc')

  // 기타: 터미널이 없다 → 만들지 않고, 포커스는 누른 행에 남는다
  await rowEtc.click()
  await expect(page.getByRole('button', { name: '터미널 열기' })).toBeVisible()
  await expect(rowEtc).toBeFocused()

  // 마우스: 그 터미널로 포커스 → 바로 친 글자가 셸로 간다
  await row42.click()
  await expect(input42).toBeFocused()
  await page.keyboard.type('ls')
  await expect.poll(async () => (await sent(page)).join('')).toBe('ls')

  // 키보드: 행에서 Enter 로 열어도 같다
  await rowEtc.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: '터미널 열기' })).toBeVisible()
  await expect(rowEtc).toBeFocused()
  await row42.focus()
  await page.keyboard.press('Enter')
  await expect(input42).toBeFocused()

  // 다른 탭(메모)을 보는 중이면 탭을 바꾸지 않고 포커스도 옮기지 않는다
  await page.getByRole('tab', { name: '메모' }).click()
  await row42.click()
  await expect(page.getByRole('tab', { name: '메모' })).toHaveAttribute('aria-selected', 'true')
  await expect(row42).toBeFocused()
  // 어느 경우에도 터미널을 새로 만들지 않았다
  await expect(page.getByTestId('terminal-pane')).toHaveCount(1)
})

test('Ctrl+V · Ctrl+Shift+V 로 클립보드 내용을 한 번만 붙여 넣는다(^V 는 보내지 않는다)', async ({ page }) => {
  await page.evaluate(() => navigator.clipboard.writeText('echo pasted-by-ctrl-v'))
  await page.getByLabel('터미널 입력').focus()
  await page.keyboard.press('Control+V')
  await expect(page.getByTestId('terminal-pane')).toContainText('echo pasted-by-ctrl-v')
  expect(await sent(page)).toEqual(['echo pasted-by-ctrl-v'])

  await page.evaluate(() => navigator.clipboard.writeText('second-paste'))
  await page.keyboard.press('Control+Shift+V')
  await expect(page.getByTestId('terminal-pane')).toContainText('second-paste')
  expect(await sent(page)).toEqual(['echo pasted-by-ctrl-v', 'second-paste'])
})

test('글자를 선택하고 Ctrl+C 를 누르면 복사된다 · 선택이 없으면 셸로 중단 신호를 보낸다', async ({ page }) => {
  await page.evaluate(() => navigator.clipboard.writeText('before'))
  await page.getByLabel('터미널 입력').focus()
  // 선택 없음: 중단 신호(^C)가 셸로 가고 클립보드는 그대로
  await page.keyboard.press('Control+C')
  await expect.poll(() => sent(page)).toEqual(['\x03'])
  expect(await clipboard(page)).toBe('before')

  // 첫 줄의 첫 낱말("minmo")을 두 번 눌러 선택한다 → 복사만 하고 셸로는 보내지 않는다
  await page.locator('[data-testid="terminal-pane"] .xterm-screen').dblclick({ position: { x: 16, y: 8 } })
  await page.keyboard.press('Control+C')
  await expect.poll(() => clipboard(page)).toBe('minmo')
  expect(await sent(page)).toEqual(['\x03'])
  // 복사한 뒤에는 선택이 풀려, 다음 Ctrl+C 는 다시 셸로 간다
  await page.keyboard.press('Control+C')
  await expect.poll(() => sent(page)).toEqual(['\x03', '\x03'])
  expect(await clipboard(page)).toBe('minmo')
})

test('Ctrl + / Ctrl - / Ctrl 0 으로 터미널과 파일 편집기의 글자 크기를 바꾼다 — 다시 열어도 유지', async ({ page }) => {
  // 글자는 WebGL canvas 에 그려지므로, xterm 이 글자 크기를 그대로 적어 두는 접근성 층(screenReaderMode)에서 읽는다
  const termSize = () => page.locator('[data-testid="terminal-pane"] .xterm-accessibility').evaluate((el) => getComputedStyle(el).fontSize)
  expect(await termSize()).toBe('13px')
  await page.getByLabel('터미널 입력').focus()
  await page.keyboard.press('Control+=')
  await page.keyboard.press('Control+=')
  await expect.poll(termSize).toBe('15px')
  // 셸로는 아무것도 보내지 않는다
  expect(await sent(page)).toEqual([])

  // 파일 편집기에도 같은 크기
  await page.getByRole('tab', { name: '파일' }).click()
  await page.getByText('README.md').click()
  const editorSize = () => page.locator('[data-testid="code-editor"] .cm-editor').evaluate((el) => getComputedStyle(el).fontSize)
  await expect.poll(editorSize).toBe('15px')
  // 편집기에 포커스가 있을 때도 동작하고, 편집 내용은 그대로다
  await page.locator('[data-testid="code-editor"] .cm-content').click()
  await page.keyboard.type('X')
  await page.keyboard.press('Control+-')
  await expect.poll(editorSize).toBe('14px')
  await expect(page.locator('[data-testid="code-editor"] .cm-content')).toContainText('X')

  await page.reload()
  await page.getByTestId('issue-row-42').click()
  await page.getByRole('tab', { name: '터미널' }).click()
  await openTerminal(page)
  await expect(page.getByTestId('terminal-pane')).toContainText('minmo mock terminal')
  await expect.poll(termSize).toBe('14px')
  await page.getByLabel('터미널 입력').focus()
  await page.keyboard.press('Control+0')
  await expect.poll(termSize).toBe('13px')
})

test('Ctrl+Backspace 는 단어 지우기(^W), Shift+Enter 는 줄바꿈(ESC+\\r)을 보낸다 — 그냥 Backspace·Enter 는 그대로', async ({ page }) => {
  await page.getByLabel('터미널 입력').focus()
  await page.keyboard.press('Control+Backspace')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Enter')
  // xterm 의 원래 글자(^H, \r)가 덧붙지 않고 한 번씩만 간다
  await expect.poll(() => sent(page)).toEqual(['\x17', '\x1b\r', '\x7f', '\r'])
})

test('한글 입력 중 화살표로 커서를 옮긴 후에도 마지막 글자가 반복되지 않는다', async ({ page }) => {
  const input = page.getByTestId('terminal-pane').getByLabel('터미널 입력')
  await input.focus()
  const client = await page.context().newCDPSession(page)
  async function compose(stages: string[]) {
    for (const text of stages) await client.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    await client.send('Input.insertText', { text: stages.at(-1)! })
  }
  await compose(['ㅇ', '아', '안'])
  await compose(['ㄴ', '녀', '녕'])
  await expect.poll(async () => (await sent(page)).join('')).toBe('안녕')
  await page.keyboard.press('ArrowLeft')
  await compose(['ㅎ', '하'])
  await compose(['ㅅ', '세'])
  await compose(['ㅇ', '요'])
  await expect.poll(async () => (await sent(page)).join('')).toBe('안녕\x1b[D하세요')
  await client.detach()
})

test('한글 조합이 끝나자마자 Shift+Enter 를 눌러도 마지막 글자가 줄바꿈보다 먼저 간다', async ({ page }) => {
  await page.getByLabel('터미널 입력').focus()
  // 조합 종료 직후(xterm 이 그 글자를 보내기 전)에 키가 들어오는 상황을 만든다
  await page.evaluate(() => {
    const ta = document.activeElement as HTMLTextAreaElement
    ta.dispatchEvent(new CompositionEvent('compositionstart'))
    ta.value += '글'
    ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: '글' }))
    ta.dispatchEvent(new CompositionEvent('compositionend', { data: '글' }))
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: true, bubbles: true, cancelable: true }))
  })
  await expect.poll(() => sent(page)).toEqual(['글', '\x1b\r'])
})
