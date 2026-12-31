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
async function clickLink(page: Page, data: string, position = { x: 24, y: 7 }) {
  const screen = page.locator('[data-testid="terminal-pane"] .xterm-screen')
  await screen.hover({ position: { x: 40, y: 50 } })
  await page.evaluate((s) => window.__MINMO_MOCK__!.emitPty(1, '\x1b[2J\x1b[H' + s + '\r\n'), data)
  await expect(page.getByTestId('terminal-pane')).toContainText(
    data.includes(']8;') ? 'image-link' : data.split('\r\n').at(-1)!.trimStart(),
  )
  await screen.hover({ position, modifiers: ['Control'] })
  await expect(screen).toHaveClass(/xterm-cursor-pointer/)
  await screen.click({ position, modifiers: ['Control'] })
}

test('긴 Markdown 링크의 제목과 다음 줄의 경로를 Ctrl+클릭하면 같은 HTML이 열린다', async ({ page }) => {
  const rel = '받은 파일/' + '한글 폴더/'.repeat(16) + '안내.html'
  const root = await page.evaluate((file) => {
    const dir = JSON.parse(localStorage.getItem('minmo-ui')!).state.worktreePathMap['my-org/widgets#42'].path
    window.__MINMO_MOCK__!.seedFolder(dir, { [file]: '<h1>한 장씩 읽기</h1>' })
    return dir
  }, rel)
  await openTerminal(page)
  await expect(page.getByTestId('terminal-pane')).toContainText('minmo mock terminal')
  const link = `[SPEC 한 장씩 읽기 — 추천](<${root}/${rel}>)`
  const preview = side(page)
  const heading = preview.frameLocator('iframe').getByRole('heading', { name: '한 장씩 읽기' })
  await clickLink(page, link)
  await expect(heading).toBeVisible()
  expect(await page.evaluate(() => window.__MINMO_MOCK__!.openedHtmlFiles)).toEqual([])
  await preview.getByRole('button', { name: /안내.html 미리보기 닫기/ }).click()
  await expect(preview).toBeHidden()
  await clickLink(page, link, { x: 24, y: 26 })
  await expect(heading).toBeVisible()
  await preview.getByRole('button', { name: '브라우저에서 열기' }).click()
  await expect.poll(() => page.evaluate(() => window.__MINMO_MOCK__!.openedHtmlFiles)).toEqual([{ root, rel }])
})

test('CLI가 직접 나눈 Markdown 링크의 제목과 파일명 조각에서 같은 문서를 연다', async ({ page }) => {
  const rel = 'sample-app-spec.md'
  const root = await page.evaluate((file) => {
    const dir = JSON.parse(localStorage.getItem('minmo-ui')!).state.worktreePathMap['my-org/widgets#42'].path
    window.__MINMO_MOCK__!.seedFolder(dir, { [file]: '# 파일 관리 기능 명세' })
    return dir
  }, rel)
  await openTerminal(page)
  const pane = page.getByTestId('terminal-pane')
  await expect(pane).toContainText('minmo mock terminal')
  const screen = pane.locator('.xterm-screen')
  const lineH = (await screen.boundingBox())!.height / (await pane.locator('.xterm-accessibility-tree > div').count())
  const output = `[SPEC 한 장씩 읽기 — 추천](<\r\n  ${root}/sample-app-\r\n  spec.md>)`
  const rendered = `SPEC.md\r\n  (${root}/${rel})`
  for (const [text, row] of [
    [output, 0],
    [output, 2],
    [rendered, 0],
    [`SPEC 한 장씩 읽기 — 추천 (${rel})`, 0],
    [`SPEC.md\r\n  (${rel})`, 0],
  ] as const) {
    await clickLink(page, text, { x: 32, y: lineH * (row + 0.5) })
    await expect(side(page).getByRole('heading', { name: '파일 관리 기능 명세' })).toBeVisible()
    await side(page)
      .getByRole('button', { name: rel + ' 미리보기 닫기' })
      .click()
    await expect(side(page)).toBeHidden()
  }
})

test('로컬 외부 파일은 확인 후에만 읽고 브라우저는 별도로 연다', async ({ page }) => {
  const root = 'C:/Users/test/Documents/메신저로 받은 파일/sample_app'
  const rel = 'sample-app-spec.html'
  const path = root + '/' + rel
  await page.evaluate(({ root, rel }) => window.__MINMO_MOCK__!.seedFolder(root, { [rel]: '<h1>한 장씩 읽기</h1>' }), { root, rel })
  await openTerminal(page)
  await expect(page.getByTestId('terminal-pane')).toContainText('minmo mock terminal')
  await clickLink(page, `SPEC 한 장씩 읽기 — 추천 (${path})`)
  const dialog = page.getByRole('dialog', { name: '작업 폴더 밖의 파일을 열까요?' })
  await expect(dialog.getByText(path)).toBeVisible()
  await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(side(page)).toBeHidden()
  expect(await page.evaluate(() => window.__MINMO_MOCK__!.previewedLocalFiles)).toEqual([])
  await clickLink(page, `[SPEC 한 장씩 읽기 — 추천](<${path}>)`)
  await expect(dialog.getByText(path)).toBeVisible()
  expect(await page.evaluate(() => window.__MINMO_MOCK__!.previewedLocalFiles)).toEqual([])
  await dialog.getByRole('button', { name: '미리보기' }).click()
  await expect(side(page).frameLocator('iframe').getByRole('heading', { name: '한 장씩 읽기' })).toBeVisible()
  expect(await page.evaluate(() => window.__MINMO_MOCK__!.previewedLocalFiles)).toEqual([path])
  expect(await page.evaluate(() => window.__MINMO_MOCK__!.openedHtmlFiles)).toEqual([])
  await side(page).getByRole('button', { name: '브라우저에서 열기' }).click()
  await expect.poll(() => page.evaluate(() => window.__MINMO_MOCK__!.openedHtmlFiles)).toEqual([{ root, rel }])
})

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

async function seedAndSelect(page: Page, file: string, contents: Record<string, string>) {
  await page.evaluate((data) => {
    const root = JSON.parse(localStorage.getItem('minmo-ui')!).state.worktreePathMap['my-org/widgets#42'].path
    window.__MINMO_MOCK__!.seedFolder(root, data)
  }, contents)
  await page.getByRole('tab', { name: '파일', exact: true }).click()
  await page.getByTestId('file-row-' + file).click()
}

test('HTML은 로컬 스타일과 이미지를 적용하고 스크립트와 외부 요청은 차단한다', async ({ page }) => {
  const attempts: string[] = []
  await page.route('https://external.invalid/**', (route) => {
    attempts.push(route.request().url())
    return route.abort()
  })
  await seedAndSelect(page, 'page.html', {
    'page.html': [
      '<!doctype html><html lang="ko"><head><meta http-equiv="refresh" content="0;url=https://external.invalid/go">',
      '<link rel="stylesheet" href="./styles/main.css?v=3"><style>@import "https://external.invalid/bad.css"; h1 {font-size:22px}</style>',
      '</head><body onload="document.body.remove()"><h1>로컬 문서</h1>',
      '<script>document.querySelector("h1").remove()</script><img alt="아이콘" src="./images/example.png">',
      '<a href="https://external.invalid/">링크</a><img src="https://external.invalid/image.png"><iframe src="https://external.invalid/frame"></iframe></body></html>',
    ].join(''),
    'styles/main.css': 'h1{color:rgb(14,80,134);background-image:url(../images/example.png)}',
  })
  await page.getByRole('button', { name: '사이드 탭에서 미리보기' }).click()
  const preview = side(page)
  const frame = preview.frameLocator('iframe')
  const title = frame.getByRole('heading', { name: '로컬 문서' })
  await expect(title).toHaveCSS('color', 'rgb(14, 80, 134)')
  await expect(title).toHaveCSS('font-size', '22px')
  await expect(title).toHaveCSS('background-image', /data:image\/png;base64/)
  await expect.poll(() => frame.getByAltText('아이콘').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(1)
  await expect(preview.locator('iframe')).toHaveAttribute('sandbox', '')
  await expect(frame.locator('script,iframe,[onload],a[href]')).toHaveCount(0)
  expect(attempts).toEqual([])
  await preview.getByRole('button', { name: '원문 보기' }).click()
  await expect(preview.locator('code')).toContainText('<h1>로컬 문서</h1>')
  await preview.getByRole('button', { name: '서식 보기' }).click()
  await expect(title).toBeVisible()
})

test('코드 미리보기에서 구문을 강조하고 편집은 차단한다', async ({ page }) => {
  await seedAndSelect(page, 'sample.ts', { 'sample.ts': 'const label: string = "테스트"' })
  await page.getByRole('button', { name: '사이드 탭에서 미리보기' }).click()
  const preview = side(page)
  const code = preview.locator('.cm-content')
  await expect(code).toHaveAttribute('contenteditable', 'false')
  await expect(code.locator('span').first()).toHaveText('const')
  await expect(page.getByTestId('files-tab').locator('.cm-content')).toHaveAttribute('contenteditable', 'true')
  await preview.getByRole('button', { name: '원문 보기' }).click()
  await expect(preview.locator('code')).toHaveText('const label: string = "테스트"')
})

test('PDF 두 페이지를 그려 넘기고 확대한다', async ({ page }) => {
  const print = await page.context().newPage()
  await print.setContent(
    '<style>@page{size:200px 240px;margin:0} body{margin:0} div{height:240px}</style><div style="background:red">one</div><div style="background:blue">two</div>',
  )
  const pdf = await print.pdf({ preferCSSPageSize: true, printBackground: true })
  await print.close()
  await seedAndSelect(page, 'sample.pdf', { 'sample.pdf': pdf.toString('base64') })
  const preview = side(page)
  const pixel = () =>
    preview
      .locator('canvas')
      .evaluate((el: HTMLCanvasElement) => Array.from(el.getContext('2d')!.getImageData(el.width / 2, el.height / 2, 1, 1).data))
  await expect(preview.locator('canvas')).toBeVisible({ timeout: 10000 })
  await expect.poll(pixel).toEqual([255, 0, 0, 255])
  await preview.getByRole('button', { name: '다음' }).click()
  await expect.poll(pixel).toEqual([0, 0, 255, 255])
  await expect(preview.getByRole('button', { name: '다음' })).toBeDisabled()
  await preview.getByRole('button', { name: 'PDF 확대' }).click()
  await expect(preview.getByRole('button', { name: 'PDF 너비 맞춤' })).toHaveText('125%')
  await preview.getByRole('button', { name: '이전' }).click()
  await expect.poll(pixel).toEqual([255, 0, 0, 255])
  await expect(preview.getByRole('button', { name: '원문 보기' })).toHaveCount(0)
})
