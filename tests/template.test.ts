import {
  genIgnoreAssetReplaceSymbol,
  genLinkReplaceSymbol,
  genModuleScriptReplaceSymbol,
  genScriptReplaceSymbol,
  getInlineStyleReplaceSymbol,
  inlineScriptReplaceSymbol,
  parseTagAttributes,
  processTemplate,
} from '../src/template'

describe('template processing', () => {
  test('parseTagAttributes extracts quoted attributes', () => {
    expect(parseTagAttributes('<script src="/app.js" async crossorigin="anonymous"></script>')).toEqual({
      src: '/app.js',
      crossorigin: 'anonymous',
    })
  })

  test('processTemplate rewrites links, styles, and scripts into placeholders with collected assets', () => {
    const tpl = `
      <!DOCTYPE html>
      <html>
        <head>
          <!-- comment should be removed -->
          <link rel="stylesheet" href="./style.css">
          <link rel="preload" href="./future.js">
          <style>.demo { color: red; }</style>
        </head>
        <body>
          <script src="./sync.js" entry></script>
          <script src="./async.js" async></script>
          <script>window.inline=true</script>
        </body>
      </html>
    `

    const result = processTemplate(tpl, 'https://example.com/app/index.html')

    expect(result.template).toContain(genLinkReplaceSymbol('https://example.com/app/style.css'))
    expect(result.template).toContain(genLinkReplaceSymbol('./future.js', true))
    expect(result.template).toContain(getInlineStyleReplaceSymbol(1))
    expect(result.template).toContain(genScriptReplaceSymbol('https://example.com/app/sync.js'))
    expect(result.template).toContain(genScriptReplaceSymbol('https://example.com/app/async.js', 'async'))
    expect(result.template).toContain(inlineScriptReplaceSymbol)

    expect(result.styles).toEqual([
      { src: 'https://example.com/app/style.css' },
      { src: '', content: '.demo { color: red; }' },
    ])
    expect(result.scripts).toEqual([
      expect.objectContaining({ src: 'https://example.com/app/sync.js' }),
      expect.objectContaining({ src: 'https://example.com/app/async.js', async: true }),
      expect.objectContaining({ src: '', content: 'window.inline=true' }),
    ])
    expect(result.entry).toBe('https://example.com/app/sync.js')
  })

  test('processTemplate supports ignore markers and pure comment inline scripts', () => {
    const tpl = `
      <html>
        <head>
          <link rel="stylesheet" href="./ignore.css" ignore>
          <style ignore>.x { color: blue; }</style>
        </head>
        <body>
          <script src="./ignore.js" ignore></script>
          <script>
            // just comments
            // keep removed
          </script>
        </body>
      </html>
    `

    const result = processTemplate(tpl, 'https://example.com/base/index.html')

    expect(result.template).toContain(genIgnoreAssetReplaceSymbol('https://example.com/base/ignore.css'))
    expect(result.template).toContain(genIgnoreAssetReplaceSymbol('style file'))
    expect(result.template).toContain(genIgnoreAssetReplaceSymbol('https://example.com/base/ignore.js'))
    expect(result.scripts).toEqual([])
    expect(result.styles).toEqual([])
  })

  test('processTemplate ignores module or nomodule scripts based on browser support branch', () => {
    const createElementSpy = vi.spyOn(document, 'createElement')
    createElementSpy.mockImplementation(((tagName: string) => {
      const element = document.createElementNS('http://www.w3.org/1999/xhtml', tagName) as any
      if (tagName === 'script') {
        Object.defineProperty(element, 'noModule', {
          configurable: true,
          enumerable: true,
          value: true,
        })
      }
      return element
    }) as typeof document.createElement)

    const tpl = `<html><body><script src="./legacy.js" nomodule></script><script src="./module.js" type="module"></script></body></html>`
    const result = processTemplate(tpl, 'https://example.com/app/index.html')

    expect(result.template).toContain(genModuleScriptReplaceSymbol('https://example.com/app/legacy.js', true))
    expect(result.scripts).toEqual([
      expect.objectContaining({ src: 'https://example.com/app/module.js', module: true })
    ])

    createElementSpy.mockRestore()
  })

  test('processTemplate throws when multiple entry scripts are marked', () => {
    const tpl = '<script src="./a.js" entry></script><script src="./b.js" entry></script>'

    expect(() => processTemplate(tpl, 'https://example.com/app/')).toThrow('You should not set multiply entry script!')
  })

  test('processTemplate preserves HTML-comment-like strings inside inline scripts and avoids false async attribute match', () => {
    const tpl = `
      <html>
        <body>
          <!-- real html comment -->
          <script data-note=" async ">const tpl = "<!-- keep me -->"; window.val = tpl;</script>
        </body>
      </html>
    `
    const result = processTemplate(tpl, 'https://example.com/app/')

    expect(result.template).not.toContain('real html comment')
    expect(result.scripts).toHaveLength(1)
    expect(result.scripts[0].content).toContain('<!-- keep me -->')
    expect(result.scripts[0].async).toBeUndefined()
  })
})
