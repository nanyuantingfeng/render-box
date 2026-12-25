import { addLoading, clearChild, createRenderBoxRootWebComponent, defineRenderBoxRootWebComponent, getPatchStyleElements, initRenderIframeAndContainer, removeLoading, renderElementToContainer } from '../src/shadow'
import { CONTAINER_OVERFLOW_DATA_FLAG, CONTAINER_POSITION_DATA_FLAG, LOADING_DATA_FLAG, RB_APP_ID } from '../src/constant'
import { clearInactiveAppUrl, pushUrlToWindow, syncUrlToIframe, syncUrlToWindow } from '../src/sync'
import { ID_TO_SANDBOX_CACHE } from '../src/common'

describe('shadow helpers', () => {
  test('defineRenderBoxRootWebComponent is idempotent and element factory sets expected attrs', () => {
    defineRenderBoxRootWebComponent()
    defineRenderBoxRootWebComponent()

    const element = createRenderBoxRootWebComponent('demo')

    expect(window.customElements.get('render-box-root-x')).toBeDefined()
    expect(element.getAttribute(RB_APP_ID)).toBe('demo')
    expect(element.classList.contains('rb_iframe')).toBe(true)
  })

  test('renderElementToContainer appends new element and clears previous content when no loading placeholder exists', () => {
    const container = document.createElement('div')
    const previous = document.createElement('span')
    const next = document.createElement('section')

    container.appendChild(previous)
    renderElementToContainer(next, container)

    expect(container.firstChild).toBe(next)
    expect(container.childNodes).toHaveLength(1)
  })

  test('clearChild removes all descendants', () => {
    const root = document.createElement('div')
    root.appendChild(document.createElement('span'))
    root.appendChild(document.createElement('em'))

    clearChild(root)

    expect(root.childNodes).toHaveLength(0)
  })

  test('addLoading and removeLoading manage placeholder and container styles', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)

    addLoading(container, undefined as any)

    expect(container.querySelector(`div[${LOADING_DATA_FLAG}]`)).not.toBeNull()

    removeLoading(container)

    expect(container.querySelector(`div[${LOADING_DATA_FLAG}]`)).toBeNull()
    expect(container.hasAttribute(CONTAINER_POSITION_DATA_FLAG)).toBe(false)
  })

  test('initRenderIframeAndContainer writes base html shell into iframe document', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)

    const { iframe, container } = initRenderIframeAndContainer('demo', host, { title: 'demo-frame' })

    expect(container).toBe(host)
    expect(iframe.getAttribute('title')).toBe('demo-frame')
    expect(iframe.contentDocument?.documentElement.outerHTML).toContain('<head></head><body></body>')
  })

  test('getPatchStyleElements rewrites :root selectors and extracts font-face rules', () => {
    const style = document.createElement('style')
    style.textContent = ':root { --color: red; } .demo { color: var(--color); } @font-face { font-family: Demo; src: url(demo.woff2); }'
    document.head.appendChild(style)

    const [hostStyle, fontStyle] = getPatchStyleElements([style.sheet as CSSStyleSheet])

    expect(hostStyle?.innerHTML).toMatch(/:host\s*\{\s*--color:\s*red;\s*\}/)
    expect(fontStyle?.innerHTML).toContain('@font-face')
  })

  test('removeLoading safely handles null container and does not leak stylesheet overflow into inline style', () => {
    expect(() => removeLoading(null)).not.toThrow()

    const container = document.createElement('div')
    document.body.appendChild(container)
    addLoading(container)
    expect(container.style.overflow).toBe('hidden')

    removeLoading(container)
    expect(container.style.overflow).toBe('')
  })
})

describe('sync helpers', () => {
  function createIframeWindow(id: string, overrides: Record<string, any> = {}) {
    return {
      location: {
        pathname: '/child',
        search: '?x=1',
        hash: '#section',
      },
      history: {
        replaceState: vi.fn(),
      },
      __SANDBOX: {
        id,
        sync: true,
        prefix: undefined,
        execFlag: false,
        url: 'https://child.example.com/entry',
        inject: { mainHostPath: 'http://localhost' },
        hrefFlag: false,
        activeFlag: true,
        ...overrides,
      },
    } as any
  }

  test('syncUrlToWindow writes current child route into parent query when sync is enabled', () => {
    window.history.replaceState(null, '', 'http://localhost/')
    const iframeWindow = createIframeWindow('demo')

    syncUrlToWindow(iframeWindow)

    expect(window.location.search).toBe('?demo=%2Fchild%3Fx%3D1%23section')
  })

  test('syncUrlToWindow applies longest matching prefix shorthand', () => {
    window.history.replaceState(null, '', 'http://localhost/')
    const iframeWindow = createIframeWindow('demo', {
      prefix: {
        a: '/child',
        long: '/child?x=1',
      },
    })

    syncUrlToWindow(iframeWindow)

    expect(window.location.search).toContain('demo=%7Blong%7D%23section')
  })

  test('syncUrlToIframe restores query-selected route into iframe history', () => {
    window.history.replaceState(null, '', 'http://localhost/?demo=%2Frestored%3Fa%3D1%23hash')
    const iframeWindow = createIframeWindow('demo', {
      url: 'https://child.example.com/default',
      prefix: { short: '/expanded' },
    })

    syncUrlToIframe(iframeWindow)

    expect(iframeWindow.history.replaceState).toHaveBeenCalledWith(null, '', 'http://localhost/restored?a=1#hash')
  })

  test('pushUrlToWindow adds the encoded app route to parent query', () => {
    window.history.replaceState(null, '', 'http://localhost/?keep=1')

    pushUrlToWindow('demo', 'https://child.example.com/page?a=1#hash')

    expect(window.location.search).toContain('keep=1')
    expect(window.location.search).toContain('demo=https%3A%2F%2Fchild.example.com%2Fpage%3Fa%3D1%23hash')
  })

  test('clearInactiveAppUrl removes inactive synced app query parameters', () => {
    window.history.replaceState(null, '', 'http://localhost/?active=%2Fa&inactive=%2Fb')
    ID_TO_SANDBOX_CACHE.clear()
    ID_TO_SANDBOX_CACHE.set('active', { sandbox: { execFlag: true, sync: true, hrefFlag: false, activeFlag: true } as any })
    ID_TO_SANDBOX_CACHE.set('inactive', { sandbox: { execFlag: true, sync: true, hrefFlag: false, activeFlag: false } as any })

    clearInactiveAppUrl()

    expect(window.location.search).toContain('active=%2Fa')
    expect(window.location.search).not.toContain('inactive=')
  })

  test('syncUrlToWindow and clearInactiveAppUrl preserve host history.state and omit trailing ? when empty', () => {
    window.history.replaceState({ hostRouterKey: 'keep-me' }, '', 'http://localhost/?inactive=%2Fb')
    ID_TO_SANDBOX_CACHE.clear()
    ID_TO_SANDBOX_CACHE.set('inactive', {
      sandbox: { execFlag: true, sync: true, hrefFlag: false, activeFlag: false } as any,
    })

    clearInactiveAppUrl()

    expect(window.location.href).toBe('http://localhost/')
    expect(window.history.state).toEqual({ hostRouterKey: 'keep-me' })
  })
})
