import { fireEvent, screen, waitFor } from '@testing-library/react'
import { useContext } from 'react'
import { describe, expect, it } from 'vitest'

import type { TauriApi } from '../../lib/tauri'
import { createFakeTauri } from '../../test/fakes'
import { makeDeps, renderWithDeps } from '../../test/render'
import { OpenPreviewContext } from './filePreview'
import { PreviewLayout } from './PreviewLayout'

const location = { scope: 'example#1', root: '/work' }
function OpenFile({ rel, externalPath }: { rel: string; externalPath?: string }) {
  const open = useContext(OpenPreviewContext)!
  return <button onClick={() => open(location, { rel, externalPath })}>{externalPath ?? '파일 열기'}</button>
}

function show(rel: string, text: string, overrides: Partial<TauriApi> = {}) {
  const files: Record<string, string> = { [rel]: text }
  const { tauri } = createFakeTauri({
    readTextFile: async (_root, path) => ({ content: files[path], version: 'v1' }),
    ...overrides,
  })
  const { container } = renderWithDeps(
    <PreviewLayout location={location}>
      <OpenFile rel={rel} />
    </PreviewLayout>,
    makeDeps({ tauri }),
  )
  fireEvent.click(screen.getByText('파일 열기'))
  return { files, tauri, container }
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('사이드 미리보기 서식', () => {
  it('외부 HTML은 확인 전까지 읽지 않고 같은 이름의 내부 파일이나 연결된 자료를 읽지 않는다', async () => {
    const path = '/outside/spec.html'
    const { tauri } = createFakeTauri({
      previewLocalFile: async () => '<link rel="stylesheet" href="side.css"><img src="other.png"><p>외부 문서</p>',
      readTextFile: async () => ({ content: '내부 문서', version: 'v1' }),
    })
    renderWithDeps(
      <PreviewLayout location={location}>
        <OpenFile rel="spec.html" externalPath={path} />
        <OpenFile rel="spec.html" />
      </PreviewLayout>,
      makeDeps({ tauri }),
    )
    click(path)
    click('취소')
    expect(tauri.previewLocalFile).not.toHaveBeenCalled()
    click(path)
    click('미리보기')
    expect(await screen.findByTitle('HTML 미리보기')).toHaveAttribute('srcdoc', expect.stringContaining('외부 문서'))
    expect(tauri.previewLocalFile).toHaveBeenCalledWith(path, 'text')
    expect(tauri.readImageFile).not.toHaveBeenCalled()
    expect(tauri.readTextFile).not.toHaveBeenCalled()
    click('파일 열기')
    await waitFor(() => expect(screen.getByTitle('HTML 미리보기')).toHaveAttribute('srcdoc', expect.stringContaining('내부 문서')))
    expect(screen.getAllByRole('tab')).toHaveLength(2)
    click('spec.html 미리보기 닫기')
    expect(await screen.findByTitle('HTML 미리보기')).toHaveAttribute('srcdoc', expect.stringContaining('외부 문서'))
    click('원문 보기')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(tauri.readTextFile).toHaveBeenCalledOnce()
  })

  it('외부 Markdown의 다른 문서도 별도로 확인하고 취소하면 읽지 않는다', async () => {
    const path = '/outside/docs/spec.md'
    const { tauri } = createFakeTauri({ previewLocalFile: async () => '[다음](../next.md#L2)' })
    renderWithDeps(
      <PreviewLayout location={location}>
        <OpenFile rel="spec.md" externalPath={path} />
      </PreviewLayout>,
      makeDeps({ tauri }),
    )
    click(path)
    click('미리보기')
    fireEvent.click(await screen.findByRole('button', { name: '다음' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('/outside/next.md')
    click('취소')
    expect(tauri.previewLocalFile).toHaveBeenCalledOnce()
    expect(tauri.readTextFile).not.toHaveBeenCalled()
  })

  it('Markdown을 읽기 전용으로 표시하고 문서 기준 링크와 줄 강조를 유지한다', async () => {
    const text = [
      '# 사용법',
      '',
      '- [x] 완료',
      '',
      '|이름|값|',
      '|---|---|',
      '|예시|1|',
      '',
      '[다음](./next.md#L2) ![그림](../img.png) [바깥](../../private.md) [실행](javascript:alert(1))',
      '![원격](https://example.com/remote.png)',
      '',
      '<script>위험()</script>',
    ].join('\n')
    const { files, tauri, container } = show('docs/guide.MD', text)
    files['docs/next.md'] = '# 안내\n**주의**'
    expect(await screen.findByRole('heading', { name: '사용법' })).toBeVisible()
    expect(screen.getByRole('checkbox', { name: '완료' })).toBeDisabled()
    expect(screen.getByRole('table')).toHaveTextContent('예시')
    expect(screen.getByRole('button', { name: '이미지: 그림' })).toHaveAttribute('title', 'img.png · 사이드 탭에서 열기')
    expect(screen.queryByRole('button', { name: /바깥|원격|실행/ })).toBeNull()
    expect(container.querySelector('img,script,a')).toBeNull()
    expect(tauri.readImageFile).not.toHaveBeenCalled()
    click('다음')
    expect(await screen.findByText('**주의**', { selector: 'mark' })).toBeVisible()
    expect(tauri.readTextFile).toHaveBeenLastCalledWith('/work', 'docs/next.md')
    click('서식 보기')
    expect(await screen.findByRole('heading', { name: '안내' })).toBeVisible()
    click('원문 보기')
    expect(container.querySelector('mark')).toHaveTextContent('**주의**')
    expect(tauri.readTextFile).toHaveBeenCalledTimes(2)
  })

  it('JSON 들여쓰기는 숫자·중복 키·문자열을 그대로 두고 전환과 새로고침을 지원한다', async () => {
    const text = '\ufeff{"id":9007199254740993,"id":1e400,"text":"a, b: [\\" ]", "arr":[{ },[ ]]}'
    const { files, container } = show('data.JSON', text)
    await waitFor(() =>
      expect(container.querySelector('code')?.textContent).toBe(
        '{\n  "id": 9007199254740993,\n  "id": 1e400,\n  "text": "a, b: [\\" ]",\n  "arr": [\n    {},\n    []\n  ]\n}',
      ),
    )
    click('원문 보기')
    expect(container.querySelector('code')?.textContent).toBe(text)
    files['data.JSON'] = '{"ok":true}'
    click('미리보기 새로고침')
    await screen.findByText('{"ok":true}')
    click('서식 보기')
    expect(container.querySelector('code')?.textContent).toBe('{\n  "ok": true\n}')
  })

  it.each([
    ['csv', ','],
    ['tsv', '\t'],
  ])('%s 따옴표 안의 구분자, 줄바꿈, 빈 칸을 보존한다', async (ext, sep) => {
    const text = '\ufeff이름' + sep + '메모\r\n"가' + sep + '나"' + sep + '"첫 줄\r\n""둘째 줄"""\r\n001' + sep + '\r\n'
    const { container } = show('data.' + ext, text)
    await screen.findByRole('table')
    expect(screen.getAllByRole('columnheader').map((el) => el.textContent)).toEqual(['이름', '메모'])
    expect(screen.getAllByRole('cell').map((el) => el.textContent)).toEqual(['가' + sep + '나', '첫 줄\r\n"둘째 줄"', '001', ''])
    click('원문 보기')
    expect(container.querySelector('code')?.textContent).toBe(text)
  })

  it.each(['csv', 'tsv'])('한 열짜리 %s의 빈 칸과 빈 행을 보존한다', async (ext) => {
    show('one.' + ext, '이름\r\n""\r\n\r\n끝\r\n')
    await screen.findByRole('table')
    expect(screen.getAllByRole('cell').map((el) => el.textContent)).toEqual(['', '', '끝'])
  })

  it('긴 문서는 원문부터 표시하고 요청하면 서식을 적용한다', async () => {
    show('long.md', '# 긴 문서' + '\n'.repeat(4000))
    await screen.findByText(/큰 문서라 원문/)
    expect(screen.queryByRole('heading')).toBeNull()
    click('서식 보기')
    expect(await screen.findByRole('heading', { name: '긴 문서' })).toBeVisible()
  })

  it('큰 표는 나눠서 표시하고 마지막 행까지 읽을 수 있다', async () => {
    show('many.csv', '번호,값\n' + Array.from({ length: 201 }, (_, i) => i + 1 + ',x').join('\n'))
    await screen.findByRole('table')
    expect(screen.queryByText('201')).toBeNull()
    click('다음')
    expect(screen.getByText('201')).toBeVisible()
    expect(screen.getByRole('button', { name: '다음' })).toBeDisabled()
    click('이전')
    expect(screen.getByText('1')).toBeVisible()
  })

  it.each([
    ['bad.json', '{"invalid":}'],
    ['bad.csv', 'a,b\nc,"d'],
    ['quote.csv', '"'],
    ['bad.tsv', 'a\tb\nc'],
  ])('잘못된 %s는 원문을 보여 준다', async (rel, text) => {
    const { container } = show(rel, text)
    await screen.findByText(/원문을 표시합니다/)
    expect(container.querySelector('pre')?.textContent).toBe(text)
  })

  it('일반 텍스트는 서식 버튼 없이 그대로 표시한다', async () => {
    show('notes.txt', '# 원문')
    expect(await screen.findByText('# 원문')).toBeVisible()
    expect(screen.queryByRole('button', { name: '원문 보기' })).toBeNull()
  })
})

describe('문서와 설정 파일 미리보기', () => {
  it.each([
    ['config.yml', 'server:\n  port: 1234\n  features: [first, second]', 'YAML', ['server', 'port', '1234', '"first"', '"second"']],
    ['config.yaml', 'id: 9007199254740993\n---\nenabled: false', 'YAML', ['id', '9007199254740993', 'false']],
    ['Cargo.toml', '[package]\nname = "minmo"\nversion = 9007199254740993', 'TOML', ['package', 'name', '"minmo"', '9007199254740993']],
    ['data.XML', '<root id="3"><item>하나</item><item>둘</item></root>', 'XML', ['root', '@id', '"3"', '"하나"', '"둘"']],
  ] as const)('%s의 중첩된 구조와 값을 표시한다', async (rel, text, format, contents) => {
    const { container } = show(rel, text)
    const list = await screen.findByRole('list', { name: format + ' 구조' }, { timeout: 3000 })
    for (const value of contents) expect(list).toHaveTextContent(value)
    expect(list.querySelector('details')).toHaveAttribute('open')
    click('원문 보기')
    expect(container.querySelector('code')?.textContent).toBe(text)
  })

  it.each([
    ['config.yml', 'invalid: ['],
    ['loop.yml', 'loop: &loop [*loop]'],
    ['keys.yaml', '? {x: y}\n: 1\n? {a: b}\n: 2'],
    ['Cargo.toml', '[settings'],
    ['data.xml', '<root>'],
  ])('%s 구조를 표시하지 못하면 원문을 보존한다', async (rel, text) => {
    const { container } = show(rel, text)
    await screen.findByText(/구조를 표시할 수 없어/)
    expect(container.querySelector('pre')?.textContent).toBe(text)
  })

  it('로컬 HTML은 버튼으로만 외부에서 열고 오류가 나면 다시 시도할 수 있다', async () => {
    const { tauri } = show('받은 파일/안내.html', '<h1>문서</h1>')
    await screen.findByRole('button', { name: '브라우저에서 열기' })
    expect(tauri.openHtmlFile).not.toHaveBeenCalled()
    tauri.openHtmlFile.mockRejectedValueOnce('연결된 앱 없음')
    click('브라우저에서 열기')
    expect(await screen.findByRole('alert')).toHaveTextContent('연결된 앱 없음')
    expect(tauri.openHtmlFile).toHaveBeenCalledWith('/work', '받은 파일/안내.html')
    click('브라우저에서 열기')
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(tauri.openHtmlFile).toHaveBeenCalledTimes(2)
  })

  it('원격 화면의 HTML은 외부에서 여는 버튼을 표시하지 않는다', async () => {
    show('guide.htm', '<p>안내</p>', { runtime: 'remote' })
    await screen.findByRole('button', { name: '원문 보기' })
    expect(screen.queryByRole('button', { name: '브라우저에서 열기' })).toBeNull()
  })

  it('HTML에서 잘못된 경로를 읽지 않고 참조한 이미지와 스타일만 가져온다', async () => {
    const { files, tauri } = show(
      'docs/sub/page.HTM',
      [
        '<link href="../styles/main.css" rel="stylesheet">',
        '<img src="../../images/logo.png"><img src="../../../outside.png">',
        '<img src="/.git/bad.png"><img src="file:///outside.png">',
        '<img src="https://test.invalid/remote.png" onerror="alert(1)">',
        '<iframe src="https://test.invalid/frame"></iframe><script>foo()</script>',
        '<div style="background:url(&quot;../../images/logo.png&quot;)">이미지</div>',
        '<style>/* url(no.png) */ .partial { background: url(' + ' '.repeat(10000) + '</style>',
      ].join(''),
    )
    files['docs/styles/main.css'] = 'h1 { color:red; } </style><script>injected()</script>'
    tauri.readImageFile.mockResolvedValue('AQID')
    const frame = await screen.findByTitle('HTML 미리보기', {}, { timeout: 3000 })
    expect(frame).toHaveAttribute('sandbox', '')
    expect(frame.getAttribute('srcdoc')).toContain('data:image/png;base64,AQID')
    expect(frame.getAttribute('srcdoc')).toContain('background:url(&quot;data:image/png;base64,AQID&quot;)')
    expect(frame.getAttribute('srcdoc')).toContain('h1 { color:red; }')
    const rendered = new DOMParser().parseFromString(frame.getAttribute('srcdoc')!, 'text/html')
    expect(rendered.querySelector('script, iframe, [onerror]')).toBeNull()
    expect(tauri.readTextFile).toHaveBeenCalledTimes(2)
    expect(tauri.readTextFile).toHaveBeenLastCalledWith('/work', 'docs/styles/main.css')
    expect(tauri.readImageFile).toHaveBeenCalledTimes(1)
    expect(tauri.readImageFile).toHaveBeenCalledWith('/work', 'images/logo.png')
  })

  it('PDF는 텍스트로 읽지 않고 용량 제한을 안내한다', async () => {
    const { tauri } = show('large.PDF', '', {
      readImageFile: async () => {
        throw new Error('file_too_large: 5MB 보다 큰 이미지는 열 수 없습니다')
      },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('5MiB')
    expect(screen.getByRole('alert')).not.toHaveTextContent('이미지')
    expect(tauri.readTextFile).not.toHaveBeenCalled()
  })
})
