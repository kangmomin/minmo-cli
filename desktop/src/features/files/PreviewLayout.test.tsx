import { fireEvent, screen, waitFor } from '@testing-library/react'
import { useContext } from 'react'
import { describe, expect, it } from 'vitest'

import { createFakeTauri } from '../../test/fakes'
import { makeDeps, renderWithDeps } from '../../test/render'
import { OpenPreviewContext } from './filePreview'
import { PreviewLayout } from './PreviewLayout'

const location = { scope: 'example#1', root: '/work' }
function OpenFile({ rel }: { rel: string }) {
  const open = useContext(OpenPreviewContext)!
  return <button onClick={() => open(location, { rel })}>파일 열기</button>
}

function show(rel: string, text: string) {
  const files: Record<string, string> = { [rel]: text }
  const { tauri } = createFakeTauri({
    readTextFile: async (_root, path) => ({ content: files[path], version: 'v1' }),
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
