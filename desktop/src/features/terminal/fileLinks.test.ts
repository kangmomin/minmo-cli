// @vitest-environment node
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal } from '@xterm/xterm'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { fileLinks } from './fileLinks'

const root = 'C:/Users/test/Documents/메신저로 받은 파일/sample_app'
const spec = 'sample-app-spec.html'
const label = 'SPEC 한 장씩 읽기 — 추천'
const terminals: Terminal[] = []

afterEach(() => {
  for (const t of terminals.splice(0)) t.dispose()
})

async function render(text: string, cols = 120, cwd = root, localRoots?: string[]) {
  const t = new Terminal({ cols, rows: 12, allowProposedApi: true })
  terminals.push(t)
  t.loadAddon(new Unicode11Addon())
  t.unicode.activeVersion = '11'
  await new Promise<void>((done) => t.write(text, done))
  const open = vi.fn()
  const links = (row: number) => fileLinks(t, row, cwd.replaceAll('/', '\\'), open, undefined, localRoots)
  function click(row: number, column: number, mods = { ctrlKey: true, metaKey: false }) {
    const hits = links(row).filter(({ range: { start, end } }) => (start.y < row || start.x <= column) && (end.y > row || end.x >= column))
    expect(hits).toHaveLength(1)
    const [hit] = hits
    hit.activate(mods as MouseEvent, hit.text)
  }
  return { click, links, open }
}

describe('터미널 파일 링크', () => {
  it('다른 로컬 폴더의 줄바꿈·공백을 복원하고 미등록 폴더도 확인할 절대 경로를 넘긴다', async () => {
    const path = root.replace('메신저로 받은', '메신저로\r\n  받은')
    const { click, open } = await render(
      `${label} (${path}/${spec})\r\n[문서](<D:/기타 폴더/a.md#L3>)\r\n${root}/${spec}`,
      120,
      'C:/workspace/sample-app/etc',
      [root],
    )
    click(1, 3)
    click(2, 4)
    click(3, 2)
    click(4, 10)
    const file = { rel: spec, externalPath: root + '/' + spec }
    expect(open.mock.calls).toEqual([[file], [file], [{ rel: 'a.md', line: 3, externalPath: 'D:/기타 폴더/a.md' }], [file]])
  })

  it.each([spec, 'sample-app-spec.md', 'sample-app-plan.md', 'sample-app-review.md'])(
    '폴더 이름의 공백에서 줄을 나눠도 제목과 경로 모두 %s 파일을 연다',
    async (name) => {
      const path = root.replace('메신저로 받은', '메신저로\r\n  받은')
      const { click, open } = await render(`### 📖 [${label}](<${path}/${name}>)`)
      click(1, 10, { ctrlKey: false, metaKey: false })
      expect(open).not.toHaveBeenCalled()
      click(1, 10)
      click(2, 4, { ctrlKey: false, metaKey: true })
      click(2, 24)
      expect(open.mock.calls).toEqual(Array(3).fill([{ rel: name }]))
    },
  )

  it('표의 여러 링크와 파일명 중간 개행을 구분하고 줄 번호를 유지한다', async () => {
    const { click, open } = await render(`| [SPEC.md](<${root}/sample-app-\r\n  spec.md#L12>) | [계획](plan.md) |\r\n다음.txt`)
    click(1, 6)
    click(2, 5)
    click(2, 20)
    click(3, 2)
    expect(open.mock.calls).toEqual([
      [{ rel: 'sample-app-spec.md', line: 12 }],
      [{ rel: 'sample-app-spec.md', line: 12 }],
      [{ rel: 'plan.md' }],
      [{ rel: '다음.txt' }],
    ])
  })

  it('제목과 목적지 사이 개행, 자동 줄바꿈, 경로 개행이 섞여도 같은 파일을 연다', async () => {
    const { click, open } = await render(`[${label}](\r\n  <${root}/sample-app-\r\n  spec.html>)`, 40)
    for (const row of [1, 2, 3, 4]) click(row, 5)
    expect(open.mock.calls).toEqual(Array(4).fill([{ rel: spec }]))
  })

  it.each([root, root.replace('받은 파일', '받은\r\n  파일'), root.replace('C:', 'C:\r\n  '), 'fi\r\n  le:///' + encodeURI(root)])(
    '렌더링된 제목 (절대 경로)에서도 제목을 연다',
    async (path) => {
      const { click, open } = await render(`📖 ${label} (${path}/${spec})`)
      click(1, 6)
      click(path.includes('\n') ? 2 : 1, path.includes('\n') ? 7 : 40)
      expect(open.mock.calls).toEqual(Array(2).fill([{ rel: spec }]))
    },
  )

  it.each(['SPEC.md', label, '[SPEC.md]'])('괄호가 다음 행으로 밀려도 %s는 목적지에 연결한다', async (title) => {
    const { click, links, open } = await render(`${title}\r\n  (${root}/${spec})`)
    click(1, 3)
    click(2, 7)
    expect(links(2)[0].range.start.x).toBe(3)
    expect(open.mock.calls).toEqual(Array(2).fill([{ rel: spec }]))
  })

  it.each([root, 'D:/outside'])('제목 앞의 독립 파일 링크를 보존한다 (%s)', async (folder) => {
    const { click, open } = await render(`README.md, ${label} (${folder}/${spec})\r\na.txt 문서 (${folder}/${spec})`)
    click(1, 3)
    click(2, 2)
    expect(open.mock.calls).toEqual([[{ rel: 'README.md' }], [{ rel: 'a.txt' }]])
  })

  it('같은 행의 서로 다른 링크를 섞지 않는다', async () => {
    const { click, open } = await render(`[a](a.md) | SPEC.md (${root}/${spec}) | b.md`)
    click(1, 3)
    click(1, 15)
    expect(open.mock.calls).toEqual([[{ rel: 'a.md' }], [{ rel: spec }]])
  })

  it.each([
    [label, spec],
    ['SPEC.md', 'sample-app-spec.md'],
    ['PLAN.md', 'sample-app-plan.md'],
    ['REVIEW.md', 'sample-app-review.md'],
    ['안내', '한글 폴더/문서.html'],
  ])('상대 경로 앞의 제목 %s도 괄호 안 파일을 연다', async (title, path) => {
    for (const separator of [' ', '\r\n  ']) {
      const { links, click, open } = await render(`${title}${separator}(${path})  │ 설명`)
      click(1, 2)
      const row = separator === ' ' ? 1 : 2
      click(row, links(row)[0].range.end.x - 1)
      expect(open.mock.calls).toEqual([[{ rel: path }], [{ rel: path }]])
    }
  })

  it('상대 경로 중간 개행과 일반 괄호를 구분한다', async () => {
    const { click, open } = await render('SPEC.md (./sample-\r\n  app-spec.md#L7) │ 원문\r\nREADME.md (참고)\r\n설명 (a.md, b.md)')
    click(1, 2)
    click(2, 5)
    click(3, 3)
    click(4, 8)
    click(4, 14)
    expect(open.mock.calls).toEqual([
      [{ rel: 'sample-app-spec.md', line: 7 }],
      [{ rel: 'sample-app-spec.md', line: 7 }],
      [{ rel: 'README.md' }],
      [{ rel: 'a.md' }],
      [{ rel: 'b.md' }],
    ])
  })

  it.each(['3/4', 'Windows/Linux', 'v1.0'])('괄호 설명 %s가 앞 파일의 목적지를 바꾸지 않는다', async (note) => {
    const { click, open } = await render(`README.md (${note})\r\n설명 ([문서](docs/a.md))`)
    click(1, 3)
    click(2, 8)
    expect(open.mock.calls).toEqual([[{ rel: 'README.md' }], [{ rel: 'docs/a.md' }]])
  })

  it.each(['../outside.md', '.git/config.md', '%2e%2e/outside.md', 'D:/other/doc.md'])(
    '제목도 잘못된 목적지로 열지 않는다 (%s)',
    async (path) => {
      const { links } = await render(`SPEC.md (${path})`)
      expect(links(1)).toEqual([])
    },
  )

  it.each(['D:/other/', 'https://host/', '../', root + '/.git/', root + '/%2e%2e/'])(
    '거부된 목적지의 다음 줄이나 제목을 별도 상대 경로로 열지 않는다 (%s)',
    async (path) => {
      const { links } = await render(`[SPEC.md](<${path}\r\n  spec.html>)`)
      expect(links(1)).toEqual([])
      expect(links(2)).toEqual([])
    },
  )

  it('독립된 행의 경로와 빈 줄 뒤의 경로를 연결하지 않는다', async () => {
    const { click, open, links } = await render('a.md\r\nb.md\r\n[미완성](<docs/\r\n\r\nc.md')
    click(1, 1)
    click(2, 1)
    expect(links(3)).toEqual([])
    click(5, 1)
    expect(open.mock.calls).toEqual([[{ rel: 'a.md' }], [{ rel: 'b.md' }], [{ rel: 'c.md' }]])
  })
})
