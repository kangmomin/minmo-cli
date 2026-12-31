import { describe, expect, it } from 'vitest'
import { findFiles, imageType, localLinkFile, previewFile, previewFormat } from './filePreview'

describe('파일 미리보기', () => {
  it.each(['C:/work $ cat README.md', 'C:/work ❯ cat README.md', 'git -C C:/work diff -- README.md'])(
    '프롬프트나 명령 뒤의 파일은 앞 경로에 합치지 않는다 (%s)',
    (text) => {
      expect(findFiles(text, 'C:/work', []).map((m) => m.file)).toEqual([{ rel: 'README.md' }])
    },
  )

  it('공백이 있는 절대 경로의 끝을 상대 파일명으로 잘라 열지 않는다', () => {
    for (const path of ['D:/기타 폴더/a.md', 'D:/기타 폴더/서류 1.md', 'C:/Users/test/메신저로 받은 파일/sample_app/spec.html']) {
      for (const roots of [[], ['D:/기타 폴더']]) {
        const hits = findFiles('열기 ' + path + ' b.md', 'C:/work', roots)
        expect(hits.map((m) => m.text)).toEqual([path, 'b.md'])
        expect(hits[0].file.externalPath).toBe(path)
      }
    }
    expect(findFiles('D:/기타 폴더/.git/a.md', 'C:/work', [])).toEqual([])
    expect(findFiles('D:/기타 서류.md:2', 'C:/work', [])[0].file).toEqual({ rel: '기타 서류.md', line: 2, externalPath: 'D:/기타 서류.md' })
  })

  it('로컬 절대 경로만 확인 대상으로 분리하며 작업 폴더의 기존 규칙을 유지한다', () => {
    const root = 'C:/work'
    expect(localLinkFile(root, 'C:/work/sample.md')).toEqual({ rel: 'sample.md' })
    expect(localLinkFile(root, 'D:\\받은 파일\\spec.html:12')).toEqual({
      rel: 'spec.html',
      externalPath: 'D:/받은 파일/spec.html',
      line: 12,
    })
    expect(localLinkFile('/work', '/other/readme.md')).toEqual({ rel: 'readme.md', externalPath: '/other/readme.md' })
    expect(localLinkFile(root, 'next.md', true, 'D:/other/spec.md')).toEqual({ rel: 'next.md', externalPath: 'D:/other/next.md' })
    expect(previewFile(root, 'C:/other/sample.md')).toBeNull()
    for (const raw of [
      '../outside.md',
      'file://server/a.md',
      '//server/share/a.md',
      '\\\\server\\share\\a.md',
      'C:/x/%2e%2e/a.md',
      'D:/.Git/config',
      'D:/a.md:stream',
      'D:/a\u202eb.md',
      'D:/a%0a.md',
      'javascript:alert(1)',
    ]) {
      expect(localLinkFile(root, raw, true), raw).toBeNull()
    }
  })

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

  it('한글과 공백이 포함된 Windows 경로의 제목부터 닫는 괄호까지 클릭할 수 있다', () => {
    const root = 'C:\\내 문서\\받은 파일\\project'
    const link = '[한 장씩 읽기 — 추천](<c:/내 문서/받은 파일/project/가이드 (최종).html>)'
    const prefix = '### 📖 '
    expect(findFiles(prefix + link, root)).toEqual([{ start: prefix.length, text: link, file: { rel: '가이드 (최종).html' } }])
    const spec = '[SPEC.md](<C:/내 문서/받은 파일/project/spec.md#L2>)'
    const plan = '[계획](<계획)서.md>)'
    expect(findFiles('| ' + spec + ' | ' + plan + ' |', root)).toEqual([
      { start: 2, text: spec, file: { rel: 'spec.md', line: 2 } },
      { start: spec.length + 5, text: plan, file: { rel: '계획)서.md' } },
    ])
    expect(findFiles('<C:\\내 문서\\받은 파일\\project\\안내.htm>', root)[0].file).toEqual({ rel: '안내.htm' })
    expect(previewFile(root, '<file:///C:/내%20문서/받은%20파일/project/spec.md>', true)).toEqual({ rel: 'spec.md' })
    expect(previewFile(root, '/C:/내 문서/받은 파일/project/spec.md', true)).toEqual({ rel: 'spec.md' })
    const titled = '[명세](<문서 파일.md> "두 번째 (안)")'
    expect(findFiles(titled, root)).toEqual([{ start: 0, text: titled, file: { rel: '문서 파일.md' } }])
    const plain = 'c:/내 문서/받은 파일/project/spec.html'
    for (const text of ['file:///' + plain, 'file://localhost/' + plain]) {
      expect(findFiles(text, root)).toEqual([{ start: 0, text, file: { rel: 'spec.html' } }])
    }
    expect(findFiles('열기 ' + plain + '.', root)).toEqual([{ start: 3, text: plain, file: { rel: 'spec.html' } }])
    expect(findFiles(root + '\\docs\\spec.md:3', root)[0].file).toEqual({ rel: 'docs/spec.md', line: 3 })
  })

  it('링크 제목이나 공백 뒤의 일부 경로를 잘못된 목적지 대신 열지 않는다', () => {
    for (const value of ['C:/다른 폴더/a.md', '../기록 파일.md', 'https://example.org/a.md', 'file://remote/share/a.md', '.git/config']) {
      expect(findFiles('[SPEC.md](<' + value + '>)', 'C:/repo')).toEqual([])
    }
  })

  it('일반 문서에서 미완성 링크 다음 줄의 독립된 파일을 유지한다', () => {
    const prefix = '[미완성](<docs/\r\n'
    expect(findFiles(prefix + 'README.md', '/work')).toEqual([{ start: prefix.length, text: 'README.md', file: { rel: 'README.md' } }])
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
