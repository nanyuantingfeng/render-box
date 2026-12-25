describe('entry helpers', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  test('getExternalStyleSheets loads inline, embedded, fetched, and ignored styles', async () => {
    const { getExternalStyleSheets } = await import('../src/entry')
    const fetchMock = vi.fn(async (url: string) => ({ status: 200, text: async () => `/* ${url} */` }))

    const results = getExternalStyleSheets(
      [
        { content: '.a { color: red; }' },
        { src: '<style>.b{color:blue;}</style>' },
        { src: 'https://cdn/style.css' },
        { src: 'https://cdn/ignored.css', ignore: true },
      ],
      fetchMock as any,
      vi.fn()
    )

    await expect(Promise.all(results.map(async (item) => ({ src: item.src, content: await item.content$ })))).resolves.toEqual([
      { src: '', content: '.a { color: red; }' },
      { src: '', content: '.b{color:blue;}' },
      { src: 'https://cdn/style.css', content: '/* https://cdn/style.css */' },
      { src: 'https://cdn/ignored.css', content: '' },
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('getExternalScripts maps async/defer/module/inline behavior', async () => {
    const { getExternalScripts } = await import('../src/entry')
    const fetchMock = vi.fn(async (url: string) => ({ status: 200, text: async () => `console.log('${url}')` }))

    const results = getExternalScripts(
      [
        { src: 'https://cdn/sync.js' },
        { src: 'https://cdn/async.js', async: true },
        { src: 'https://cdn/defer.js', defer: true },
        { src: 'https://cdn/module.js', module: true },
        { content: 'window.inline=true' },
        { src: 'https://cdn/ignored.js', ignore: true },
      ] as any,
      fetchMock as any,
      vi.fn(),
      false
    )

    const contents = await Promise.all(results.map((item) => item.content$))

    expect(contents).toEqual([
      "console.log('https://cdn/sync.js')",
      "console.log('https://cdn/async.js')",
      "console.log('https://cdn/defer.js')",
      '',
      'window.inline=true',
      '',
    ])
    expect(results[3].defer).toBe(true)
  })

  test('importHTML fetches html, separates assets, and applies plugin html/style loaders', async () => {
    const { importHTML } = await import('../src/entry')
    const fetchMock = vi.fn(async (url: string) => {
      const responses: Record<string, string> = {
        'https://cdn/app/index.html': '<html><head><link rel="stylesheet" href="./app.css"></head><body><div id="root"></div><script src="./app.js"></script></body></html>',
        'https://cdn/app/app.css': '.root { color: red; }',
        'https://cdn/app/extra.css': '.extra { color: blue; }',
        'https://cdn/app/app.js': 'window.loaded = true',
      }
      return {
        status: 200,
        text: async () => responses[url] || '',
      }
    })

    const result = await importHTML({
      url: 'https://cdn/app/index.html',
      fetch: fetchMock as any,
      plugins: [
        {
          htmlLoader: (html: string) => html.replace('<div id="root"></div>', '<div id="root">patched</div>'),
          styleLoader: (code: string) => `${code}/*styled*/`,
        },
      ] as any,
      assets: ['https://cdn/app/extra.css'],
    })

    expect(result.assetPublicPath).toBe('https://cdn/app/')
    expect(result.template).toContain('patched')

    const styles = await Promise.all(
      result.resolveExternalStyleSheets().map(async (item) => ({ src: item.src, content: await item.content$ }))
    )

    expect(styles).toEqual([
      { src: 'https://cdn/app/app.css', content: '.root { color: red; }' },
      { src: 'https://cdn/app/extra.css', content: '.extra { color: blue; }' },
    ])

    const scripts = result.resolveExternalScripts()
    expect(scripts).toHaveLength(1)
    expect(await scripts[0].content$).toBe('window.loaded = true')
    expect(scripts[0]).toEqual(expect.objectContaining({ src: 'https://cdn/app/app.js' }))
  })

  test('processStyleLoader inlines fetched styles into template and applies replace hook', async () => {
    const { processStyleLoader } = await import('../src/entry')
    const sandbox = {
      locationProxy: {
        protocol: 'https:',
        host: 'cdn.example.com',
        pathname: '/app/index.html',
      },
      plugins: [
        { styleLoader: (code: string) => `${code}/*plugin*/` },
      ],
      replace: (html: string) => html.replace('PLUGIN_MARK', 'REPLACED_MARK'),
    } as any

    const result = await processStyleLoader(
      sandbox,
      '<html><head><!--  link https://cdn.example.com/app.css replaced by [RB] --></head><body>PLUGIN_MARK</body></html>',
      () => [
        {
          src: 'https://cdn.example.com/app.css',
          ignore: false,
          content$: Promise.resolve('.root { color: red; }'),
        },
      ] as any
    )

    expect(result).toContain('<style href="https://cdn.example.com/app.css">.root { color: red; }/*plugin*/</style>')
    expect(result).toContain('REPLACED_MARK')
  })

  test('fetch failures call loadError and clear cached asset promise for retry', async () => {
    const { getExternalStyleSheets } = await import('../src/entry')
    const loadError = vi.fn()
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ status: 200, text: async () => 'ok' })

    const first = getExternalStyleSheets([{ src: 'https://cdn/retry.css' }], fetchMock as any, loadError)
    await expect(first[0].content$).resolves.toBe('')
    expect(loadError).toHaveBeenCalledTimes(1)

    const second = getExternalStyleSheets([{ src: 'https://cdn/retry.css' }], fetchMock as any, loadError)
    await expect(second[0].content$).resolves.toBe('ok')
  })

  test('excludes on preceding link does not drop inline styles, and $ replacement patterns in CSS stay intact', async () => {
    const { importHTML, processStyleLoader } = await import('../src/entry')
    const html = `
      <html>
        <head>
          <link rel="stylesheet" href="https://cdn/excluded.css">
          <style>.inline::after { content: "$& $$ $'"; }</style>
        </head>
        <body></body>
      </html>
    `
    const parsed = await importHTML({
      url: 'https://cdn/index.html',
      html,
      plugins: [{ excludes: ['https://cdn/excluded.css'] }],
    })
    const sandbox = {
      locationProxy: { protocol: 'https:', host: 'cdn', pathname: '/index.html' },
      plugins: [],
      replace: undefined,
    } as any

    const embedded = await processStyleLoader(sandbox, parsed.template, parsed.resolveExternalStyleSheets)
    expect(embedded).toContain(`.inline::after { content: "$& $$ $'"; }`)
  })

  test('handles assets with query strings, ignore flag, empty css asset object, and asset cache management APIs', async () => {
    ;(window as any).__RENDER_BOX_ASSETS_CACHE_MAP__ = {
      'https://cdn/prewarmed.js?v=1.0': Promise.resolve('window.prewarmed = 1;'),
    }
    const { importHTML, preloadAsset, clearAssetCache, setAssetCacheLimit, getAssetCacheLimit } = await import('../src/entry')
    const fetchMock = vi.fn(async (url: string) => ({ status: 200, text: async () => `/*${url}*/` }))

    const parsed = await importHTML({
      url: 'https://cdn/index.html',
      html: true,
      fetch: fetchMock as any,
      assets: [
        'https://cdn/prewarmed.js?v=1.0',
        'https://cdn/theme.css?hash=abc#v1',
        { src: '.css' },
        { src: 'https://cdn/sdk.js?key=1', ignore: true },
      ],
    })

    const scripts = parsed.resolveExternalScripts()
    expect(scripts).toHaveLength(2)
    expect(await scripts[0].content$).toBe('window.prewarmed = 1;')
    expect(scripts[1].ignore).toBe(true)
    expect(await scripts[1].content$).toBe('')

    const styles = parsed.resolveExternalStyleSheets()
    expect(styles).toHaveLength(1)
    expect(await styles[0].content$).toBe('/*https://cdn/theme.css?hash=abc#v1*/')

    // Cache limit & eviction & clearAssetCache
    setAssetCacheLimit(2)
    expect(getAssetCacheLimit()).toBe(2)
    await preloadAsset('https://cdn/one.js', { content: '1' })
    await preloadAsset('https://cdn/two.js', { content: '2' })
    await preloadAsset('https://cdn/three.js', { content: '3' })
    expect(Object.keys((window as any).__RENDER_BOX_ASSETS_CACHE__).length).toBeLessThanOrEqual(2)

    clearAssetCache(/two/)
    expect((window as any).__RENDER_BOX_ASSETS_CACHE__['https://cdn/two.js']).toBeUndefined()
    clearAssetCache()
    expect(Object.keys((window as any).__RENDER_BOX_ASSETS_CACHE__)).toHaveLength(0)
    setAssetCacheLimit(200)
  })
})
