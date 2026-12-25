const {
  mockGetSandboxById,
  mockGetExternalStyleSheets,
  mockGetExternalScripts,
  mockInsertScriptToIframe,
  mockPatchElementEffect,
  mockGetPatchStyleElements,
  mockGetStyleLoader,
  mockGetEffectLoaders,
  mockIsMatchUrl,
  mockExecHooks,
  mockWarn,
} = vi.hoisted(() => ({
  mockGetSandboxById: vi.fn(),
  mockGetExternalStyleSheets: vi.fn(),
  mockGetExternalScripts: vi.fn(),
  mockInsertScriptToIframe: vi.fn(),
  mockPatchElementEffect: vi.fn(),
  mockGetPatchStyleElements: vi.fn(() => [null, null]),
  mockGetStyleLoader: vi.fn(({ replace }) => (code: string) => (replace ? replace(code) : code)),
  mockGetEffectLoaders: vi.fn(() => []),
  mockIsMatchUrl: vi.fn(() => false),
  mockExecHooks: vi.fn(),
  mockWarn: vi.fn(),
}))

vi.mock('../src/common', () => ({
  getSandboxById: mockGetSandboxById,
  rawAppendChild: Node.prototype.appendChild,
  rawElementAppendChild: Element.prototype.appendChild,
  rawElementContains: HTMLElement.prototype.contains,
  rawElementRemoveChild: HTMLElement.prototype.removeChild,
  rawHeadInsertBefore: HTMLHeadElement.prototype.insertBefore,
  rawBodyInsertBefore: HTMLBodyElement.prototype.insertBefore,
  rawDocumentQuerySelector: Document.prototype.querySelector,
  rawAddEventListener: Node.prototype.addEventListener,
  rawRemoveEventListener: Node.prototype.removeEventListener,
}))

vi.mock('../src/entry', () => ({
  getExternalStyleSheets: mockGetExternalStyleSheets,
  getExternalScripts: mockGetExternalScripts,
}))

vi.mock('../src/iframe', () => ({
  insertScriptToIframe: mockInsertScriptToIframe,
  patchElementEffect: mockPatchElementEffect,
}))

vi.mock('../src/shadow', () => ({
  getPatchStyleElements: mockGetPatchStyleElements,
}))

vi.mock('../src/plugin', () => ({
  getStyleLoader: mockGetStyleLoader,
  getScriptLoader: mockGetStyleLoader,
  getEffectLoaders: mockGetEffectLoaders,
  isMatchUrl: mockIsMatchUrl,
}))

vi.mock('../src/utils', async () => ({
  ...(await vi.importActual<typeof import('../src/utils')>('../src/utils')),
  execHooks: mockExecHooks,
  warn: mockWarn,
}))

import { patchRenderEffect } from '../src/effect'
import { RB_SCRIPT_ID } from '../src/constant'

const { insertScriptToIframe } = await vi.importActual<typeof import('../src/iframe')>('../src/iframe')

function createSandboxFixture() {
  const iframeDocument = document.implementation.createHTMLDocument('iframe')
  const iframeWindow: any = {
    document: iframeDocument,
    HTMLScriptElement: window.HTMLScriptElement,
    __SANDBOX_RAW_DOCUMENT_HEAD__: iframeDocument.head,
    __SANDBOX: null,
  }
  const sandbox: any = {
    id: 'demo',
    replace: (code: string) => `${code}/*replaced*/`,
    fetch: vi.fn(),
    plugins: [],
    iframe: {
      contentWindow: iframeWindow,
      contentDocument: iframeDocument,
    },
    lifecycles: { loadError: vi.fn() },
    locationProxy: {
      protocol: 'https:',
      host: 'app.example.com',
      pathname: '/index.html',
    },
    styleSheetElements: [],
    execQueue: [],
    dynScriptExecutorStack: Promise.resolve(),
    fiber: false,
    rIC: vi.fn((fn: Function) => fn()),
  }
  iframeWindow.__SANDBOX = sandbox
  return sandbox
}

describe('patchRenderEffect', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('patches style insertion and records stylesheet elements', async () => {
    const sandbox = createSandboxFixture()
    mockGetSandboxById.mockReturnValue(sandbox)
    const renderDocument = document.implementation.createHTMLDocument('render')
    patchRenderEffect(renderDocument as any, 'demo', false)

    const style = renderDocument.createElement('style')
    style.innerHTML = '.demo { color: red; }'
    renderDocument.head.appendChild(style)

    expect(sandbox.styleSheetElements).toContain(style)
    expect(mockExecHooks).toHaveBeenCalledWith([], 'appendOrInsertElementHook', style, sandbox.iframe.contentWindow)
  })

  test('patches stylesheet links into inline styles and dispatches load on original link', async () => {
    const sandbox = createSandboxFixture()
    mockGetSandboxById.mockReturnValue(sandbox)
    mockGetExternalStyleSheets.mockReturnValue([
      { src: 'https://cdn/app.css', ignore: false, content$: Promise.resolve('.demo { color: red; }') },
    ])
    const renderDocument = document.implementation.createHTMLDocument('render')
    patchRenderEffect(renderDocument as any, 'demo', false)

    const link = renderDocument.createElement('link')
    link.rel = 'stylesheet'
    link.href = 'https://cdn/app.css'
    const onload = vi.fn()
    link.onload = onload

    const comment = renderDocument.head.appendChild(link)
    await Promise.resolve()
    await Promise.resolve()

    expect(comment.nodeType).toBe(Node.COMMENT_NODE)
    expect(renderDocument.head.querySelector('style')?.innerHTML).toContain('/*replaced*/')
    expect(sandbox.styleSheetElements).toHaveLength(1)
    expect(onload).toHaveBeenCalledTimes(1)
  })

  test('queues dynamic scripts and inserts fallback inline scripts through iframe executor', async () => {
    const sandbox = createSandboxFixture()
    mockGetSandboxById.mockReturnValue(sandbox)
    mockGetExternalScripts.mockReturnValue([
      {
        src: 'https://cdn/app.js',
        attrs: { src: 'https://cdn/app.js' },
        content$: Promise.resolve('window.loaded=true'),
      },
    ])
    const renderDocument = document.implementation.createHTMLDocument('render')
    patchRenderEffect(renderDocument as any, 'demo', false)

    const script = renderDocument.createElement('script')
    script.src = 'https://cdn/app.js'
    const onload = vi.fn()
    script.onload = onload

    renderDocument.body.appendChild(script)
    await Promise.resolve()
    await Promise.resolve()

    expect(mockInsertScriptToIframe).toHaveBeenCalledWith(
      expect.objectContaining({ src: 'https://cdn/app.js', content: 'window.loaded=true' }),
      sandbox.iframe.contentWindow,
      script
    )

    const inlineScript = renderDocument.createElement('script')
    inlineScript.text = 'window.inline=true'
    renderDocument.body.appendChild(inlineScript)

    expect(mockInsertScriptToIframe).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'window.inline=true' }),
      sandbox.iframe.contentWindow,
      inlineScript
    )
  })

  test('supports style.appendChild with non-text node, sheet.insertRule without double insertion, and style/script removal from head & body', () => {
    const sandbox = createSandboxFixture()
    mockGetSandboxById.mockReturnValue(sandbox)
    const renderDocument = document.implementation.createHTMLDocument('render')
    patchRenderEffect(renderDocument as any, 'demo', false)

    const style = renderDocument.createElement('style')
    renderDocument.head.appendChild(style)

    // Non-text node appendChild should NOT throw Illegal invocation
    const fragment = renderDocument.createDocumentFragment()
    fragment.appendChild(renderDocument.createTextNode('.frag { color: green; }'))
    expect(() => style.appendChild(fragment)).not.toThrow()

    // sheet.insertRule should insert once and record rule
    if (style.sheet) {
      const idx = style.sheet.insertRule('.rule-one { color: blue; }', 0)
      expect(idx).toBe(0)
      expect((style as any)._recordedRules).toHaveLength(1)
    }

    // Removing style cleans sandbox.styleSheetElements
    renderDocument.head.removeChild(style)
    expect(sandbox.styleSheetElements).not.toContain(style)

    // Excluded dynamic script only inserts placeholder comment without executing empty script
    mockInsertScriptToIframe.mockClear()
    mockIsMatchUrl.mockImplementationOnce(() => true)
    const excludedScript = renderDocument.createElement('script')
    excludedScript.src = 'https://cdn/excluded.js'
    const comment = renderDocument.body.appendChild(excludedScript)
    expect(comment.nodeType).toBe(Node.COMMENT_NODE)
    expect(mockInsertScriptToIframe).not.toHaveBeenCalled()

    // Removing script from body works via patched render.body.removeChild and removes placeholder comment
    expect(renderDocument.body.childNodes).toContain(comment)
    expect(() => renderDocument.body.removeChild(excludedScript)).not.toThrow()
    expect(renderDocument.body.childNodes).not.toContain(comment)
  })
})

describe('insertScriptToIframe', () => {
  test('wraps inline non-module code, appends script, invokes callback, and advances queue', () => {
    const iframeDocument = document.implementation.createHTMLDocument('iframe')
    const execNext = vi.fn()
    const iframeWindow: any = {
      document: iframeDocument,
      HTMLScriptElement: window.HTMLScriptElement,
      __SANDBOX: {
        degrade: false,
        windowProxy: { name: 'proxy' },
        locationProxy: {
          protocol: 'https:',
          host: 'app.example.com',
          pathname: '/index.html',
        },
        replace: (code: string) => code,
        plugins: [],
        execQueue: [execNext],
      },
    }
    const callback = vi.fn()
    const rawElement = iframeDocument.createElement('script')
    rawElement.setAttribute(RB_SCRIPT_ID, 'raw-tag')

    insertScriptToIframe(
      {
        src: '',
        content: 'window.inline=true',
        attrs: { nonce: '123' },
        callback,
      } as any,
      iframeWindow,
      rawElement
    )

    const appended = iframeDocument.head.querySelector('script') as HTMLScriptElement
    expect(appended.textContent).toContain('window.inline=true')
    expect(appended.getAttribute('nonce')).toBe('123')
    expect(appended.getAttribute(RB_SCRIPT_ID)).toBe('raw-tag')
    expect(callback).toHaveBeenCalledWith(iframeWindow)
    expect(execNext).toHaveBeenCalledTimes(1)
  })

  test('configures outline script load handlers and reports html payload errors', () => {
    const iframeDocument = document.implementation.createHTMLDocument('iframe')
    const execNext = vi.fn()
    const iframeWindow: any = {
      document: iframeDocument,
      HTMLScriptElement: window.HTMLScriptElement,
      __SANDBOX: {
        degrade: false,
        windowProxy: { name: 'proxy' },
        locationProxy: {
          protocol: 'https:',
          host: 'app.example.com',
          pathname: '/index.html',
        },
        replace: (code: string) => code,
        plugins: [],
        execQueue: [execNext],
      },
    }

    insertScriptToIframe({ src: 'https://cdn/app.js', attrs: { async: 'true' } } as any, iframeWindow)
    const outline = iframeDocument.head.querySelector('script') as HTMLScriptElement
    expect(outline.getAttribute('src')).toBe('https://cdn/app.js')
    expect(typeof outline.onload).toBe('function')

    outline.onload?.(new Event('load'))
    expect(execNext).toHaveBeenCalledTimes(1)

    execNext.mockClear()
    iframeWindow.__SANDBOX.execQueue = [execNext]
    insertScriptToIframe({ src: '', content: '<!DOCTYPE html><html></html>', module: true } as any, iframeWindow)
    expect(execNext).toHaveBeenCalledTimes(1)
  })

  test('syncs dynamic <link>.disabled to both converted <style> and :host patch stylesheet', async () => {
    vi.useFakeTimers()
    try {
      const sandbox = createSandboxFixture()
      const host = document.createElement('div')
      const shadowHead = document.createElement('head')
      const shadowBody = document.createElement('body')
      sandbox.shadowRoot = { head: shadowHead, body: shadowBody, host }
      mockGetSandboxById.mockReturnValue(sandbox)

      const hostPatchStyle = document.createElement('style')
      hostPatchStyle.innerHTML = ':host { --theme-bg: #0f172a; }'
      const mockPatchSheet = { disabled: false }
      Object.defineProperty(hostPatchStyle, 'sheet', { configurable: true, get: () => mockPatchSheet })
      mockGetPatchStyleElements.mockReturnValueOnce([hostPatchStyle, null])
      mockGetExternalStyleSheets.mockReturnValueOnce([
        {
          src: 'https://app.example.com/dark.css',
          ignore: false,
          content$: Promise.resolve(':root { --theme-bg: #0f172a; } body { background: var(--theme-bg); }'),
        },
      ])

      patchRenderEffect(sandbox.shadowRoot, 'demo', false)

      const linkEl = sandbox.iframe.contentDocument.createElement('link')
      linkEl.rel = 'stylesheet'
      linkEl.href = 'https://app.example.com/dark.css'
      shadowHead.appendChild(linkEl)

      await Promise.resolve()
      await Promise.resolve()
      vi.advanceTimersByTime(40)

      const convertedStyle = linkEl._rbConvertedStyle as HTMLStyleElement
      const mockConvertedSheet = { disabled: false }
      Object.defineProperty(convertedStyle, 'sheet', { configurable: true, get: () => mockConvertedSheet })

      expect(convertedStyle).toBeTruthy()
      expect(convertedStyle._hostPatchStyleElement).toBe(hostPatchStyle)
      expect(linkEl.disabled).toBe(false)
      expect(mockPatchSheet.disabled).toBe(false)

      linkEl.disabled = true
      expect(linkEl.disabled).toBe(true)
      expect(mockConvertedSheet.disabled).toBe(true)
      expect(mockPatchSheet.disabled).toBe(true)

      linkEl.disabled = false
      expect(linkEl.disabled).toBe(false)
      expect(mockConvertedSheet.disabled).toBe(false)
      expect(mockPatchSheet.disabled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
