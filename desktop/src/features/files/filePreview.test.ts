import { describe, expect, it } from 'vitest'
import { findFiles, imageType, previewFile, previewFormat } from './filePreview'

describe('파일 미리보기', () => {
  it('마지막 확장자만 대소문자 구분 없이 인식한다', () => {
    for (const ext of ['md', 'MARKDOWN', 'Mdx']) expect(previewFormat('docs/note.' + ext)).toBe('markdown')
    for (const ext of ['json', 'csv', 'tsv']) expect(previewFormat('data.' + ext.toUpperCase())).toBe(ext)
    for (const file of ['md', 'a.md.txt', 'a.csv/b', 'a.html.bak']) expect(previewFormat(file)).toBeNull()
    for (const ext of ['html', 'htm']) expect(previewFormat('page.' + ext.toUpperCase())).toBe('html')
    for (const ext of ['yaml', 'yml']) expect(previewFormat('settings.' + ext)).toBe('yaml')
    for (const ext of ['pdf', 'xml', 'toml']) expect(previewFormat('doc.' + ext.toUpperCase())).toBe(ext)
    for (const ext of ['js', 'jsx', 'cjs', 'mjs', 'ts', 'tsx', 'cts', 'mts', 'css', 'scss', 'vue', 'svelte', 'go', 'rs', 'py']) {
      expect(previewFormat('file.' + ext)).toBe('code')
    }
  })

  it('문서 기준 상대 링크는 작업 폴더 안에서만 상위 폴더로 이동한다', () => {
    const link = (raw: string) => previewFile('C:/repo', raw, true, 'docs/intro.md')
    expect(link('../src/a%20b.ts#L3')).toEqual({ rel: 'src/a b.ts', line: 3 })
    expect(link('./images/photo.png')).toEqual({ rel: 'docs/images/photo.png' })
    expect(link('file:///C:/repo/guide.md')).toEqual({ rel: 'guide.md' })
    for (const href of ['../../x.md', '../%2e%2e/secret', '../.git/config', 'C:/repo/../x', 'file:///C:/other/x', '//host/a']) {
      expect(link(href), href).toBeNull()
    }
    expect(previewFile('C:/repo', 'docs/../x.md', true)).toBeNull()
  })

  it('작업 영역 안의 절대 경로·상대 경로·파일 URL과 줄 위치를 해석한다', () => {
    expect(previewFile('C:\\Src', 'c:\\src\\a\\b.ts:20:4')).toEqual({ rel: 'a/b.ts', line: 20 })
    expect(previewFile('C:/work', 'file:///C:/work/image%201.png')).toEqual({ rel: 'image 1.png' })
    expect(previewFile('C:\\work', 'file://LOCALHOST/c:/work/한글.png')).toEqual({ rel: '한글.png' })
    expect(previewFile('/work', 'file://localhost/work/한글.txt#L10-L18')).toEqual({ rel: '한글.txt', line: 10 })
    expect(previewFile('/work', './a/b.md#L3')).toEqual({ rel: 'a/b.md', line: 3 })
    expect(previewFile('/work', 'README.md')).toEqual({ rel: 'README.md' })
    expect(imageType('p/TEST.JPEG')).toBe('image/jpeg')
    expect(imageType('doc.txt')).toBeNull()
  })

  it('루트 밖, 원격 URL, Git 내부 정보, 제어 문자 경로는 읽지 않는다', () => {
    for (const path of [
      '/work-evil/a.png',
      '/WORK/a.png',
      '../secret.png',
      './x/../../link.png',
      '%2e%2e%2fsecret.png',
      'file:///etc/passwd',
      'https://example.com/a.png',
      'file://remote/work/a.png',
      'file://localhost.example/work/a.png',
      'file://localhost:8080/work/a.png',
      'a/b/../.git/info',
      '.git/config',
      '//host/f',
      '#a',
      'javascript:alert(1)',
      'hello%00.png',
    ]) {
      expect(previewFile('/work', path, true), path).toBeNull()
    }
    for (const path of [
      'C:\\src\\..\\x.png',
      'D:\\src\\x.png',
      '\\\\server\\share\\x.png',
      'C:\\src\\.GIT.\\config',
      'C:\\src\\a:stream',
    ]) {
      expect(previewFile('C:\\src', path, true), path).toBeNull()
    }
  })

  it('괄호와 공백이 있는 마크다운 경로의 끝을 찾는다', () => {
    const line = '[코드](src/app/(tabs)/page.tsx:3) ![그림](images/화면 (1).png) [문서](README.md:12)'
    const hits = findFiles(line, '/work')
    expect(hits.map((h) => h.file)).toEqual([
      { rel: 'src/app/(tabs)/page.tsx', line: 3 },
      { rel: 'images/화면 (1).png' },
      { rel: 'README.md', line: 12 },
    ])
    for (const { start, text } of hits) expect(line.slice(start, start + text.length)).toBe(text)
  })

  it('문장과 마크다운 내 파일 링크만 식별한다', () => {
    const line = '완료 src/index.ts:5, [그림](./images/a%20b.png) "한글 경로.txt" https://host/secret.png /outside/oops.md'
    const hits = findFiles(line, '/home/me')
    expect(hits.map((h) => h.file)).toEqual([{ rel: 'src/index.ts', line: 5 }, { rel: 'images/a b.png' }, { rel: '한글 경로.txt' }])
    for (const { start, text } of hits) expect(line.slice(start, start + text.length)).toBe(text)
  })
})
