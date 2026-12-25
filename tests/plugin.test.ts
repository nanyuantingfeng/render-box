import { getEffectLoaders, getPlugins, getPresetLoaders, getScriptLoader, getStyleLoader, isMatchUrl } from '../src/plugin'

describe('plugin helpers', () => {
  test('getPlugins prepends default plugin and preserves custom plugins', () => {
    const plugin = { styleLoader: (code: string) => `${code}/*custom*/` }

    const plugins = getPlugins([plugin])

    expect(plugins).toHaveLength(2)
    expect(plugins[1]).toBe(plugin)
    expect(plugins[0].beforeStyleLoaders).toEqual([{ content: 'html {view-transition-name: none;}' }])
  })

  test('style loader applies replace first and then composed loaders', () => {
    const loader = getStyleLoader({
      replace: (code: string) => code.replace('red', 'blue'),
      plugins: getPlugins([
        { styleLoader: (code: string) => `${code}/*one*/` },
        { styleLoader: (code: string) => `${code}/*two*/` },
      ] as any),
    })

    const result = loader('.demo { color: red; background: url(./a.png); }', 'https://cdn/app.css', 'https://cdn/base/')

    expect(result).toContain('color: blue')
    expect(result).toContain('https://cdn/a.png')
    expect(result).toContain('/*one*/')
    expect(result).toContain('/*two*/')
  })

  test('script loader applies replace and plugin pipeline', () => {
    const loader = getScriptLoader({
      replace: (code: string) => `${code};window.replaced=true;`,
      plugins: getPlugins([
        { scriptLoader: (code: string) => `${code};window.pluginOne=true;` },
        { scriptLoader: (code: string) => `${code};window.pluginTwo=true;` },
      ] as any),
    })

    expect(loader('window.seed=true', 'https://cdn/app.js', 'https://cdn/base/')).toBe(
      'window.seed=true;window.replaced=true;;window.pluginOne=true;;window.pluginTwo=true;'
    )
  })

  test('getPresetLoaders reverses beforeStyleLoaders but preserves order for others', () => {
    const plugins = [
      {
        beforeStyleLoaders: [{ src: 'one.css' }],
        afterStyleLoaders: [{ src: 'tail.css' }],
        beforeScriptLoaders: [{ src: 'head-a.js' }],
      },
      {
        beforeStyleLoaders: [{ src: 'two.css' }],
        afterStyleLoaders: [{ src: 'tail-2.css' }],
        beforeScriptLoaders: [{ src: 'head-b.js' }],
      },
    ] as any

    expect(getPresetLoaders('beforeStyleLoaders', plugins)).toEqual([{ src: 'two.css' }, { src: 'one.css' }])
    expect(getPresetLoaders('afterStyleLoaders', plugins)).toEqual([{ src: 'tail.css' }, { src: 'tail-2.css' }])
    expect(getPresetLoaders('beforeScriptLoaders', plugins)).toEqual([{ src: 'head-a.js' }, { src: 'head-b.js' }])
  })

  test('getEffectLoaders flattens excludes and ignores and isMatchUrl handles strings and regex', () => {
    const plugins = [
      { excludes: ['https://cdn/a.js'], ignores: [/\.skip\.js$/] },
      { excludes: [/\.css$/], ignores: ['https://cdn/ignore.js'] },
    ] as any

    const excludes = getEffectLoaders('excludes', plugins)
    const ignores = getEffectLoaders('ignores', plugins)

    expect(excludes).toHaveLength(2)
    expect(ignores).toHaveLength(2)
    expect(isMatchUrl('https://cdn/a.js', excludes)).toBe(true)
    expect(isMatchUrl('https://cdn/demo.css', excludes)).toBe(true)
    expect(isMatchUrl('https://cdn/file.skip.js', ignores)).toBe(true)
    expect(isMatchUrl('https://cdn/ignore.js', ignores)).toBe(true)
    expect(isMatchUrl('https://cdn/other.js', ignores)).toBe(false)
  })

  test('default styleLoader preserves SVG fragment url(#id), data:, and blob: URLs untouched', () => {
    const loader = getStyleLoader({
      replace: undefined as any,
      plugins: getPlugins([]),
    })

    const css = `
      .svg-box { filter: url(#blur-filter); clip-path: url('#my-clip'); }
      .data-bg { background: url(DATA:image/gif;base64,R0lGODlhAQABAAAAACw=); }
      .blob-bg { background: url(blob:https://example.com/123); }
      .rel-bg { background: url(./img/bg.png); }
    `
    const out = loader(css, 'https://cdn/styles/main.css', 'https://cdn/')

    expect(out).toContain('url(#blur-filter)')
    expect(out).toContain("url('#my-clip')")
    expect(out).toContain('url(DATA:image/gif;base64,R0lGODlhAQABAAAAACw=)')
    expect(out).toContain('url(blob:https://example.com/123)')
    expect(out).toContain('url(https://cdn/styles/img/bg.png)')
  })
})
