const {
  mockPatchElementEffect,
  mockRenderIframeReplaceApp,
  mockRenderElementToContainer,
  mockPushUrlToWindow,
  mockWarn,
  mockGetDegradeIframe,
} = vi.hoisted(() => ({
  mockPatchElementEffect: vi.fn(),
  mockRenderIframeReplaceApp: vi.fn(),
  mockRenderElementToContainer: vi.fn((element: any) => element),
  mockPushUrlToWindow: vi.fn(),
  mockWarn: vi.fn(),
  mockGetDegradeIframe: vi.fn(),
}))

vi.mock('../src/iframe', () => ({
  patchElementEffect: mockPatchElementEffect,
  renderIframeReplaceApp: mockRenderIframeReplaceApp,
}))

vi.mock('../src/shadow', () => ({
  renderElementToContainer: mockRenderElementToContainer,
}))

vi.mock('../src/sync', () => ({
  pushUrlToWindow: mockPushUrlToWindow,
}))

vi.mock('../src/utils', async () => ({
  ...(await vi.importActual<typeof import('../src/utils')>('../src/utils')),
  warn: mockWarn,
  getDegradeIframe: mockGetDegradeIframe,
}))

import { createProxies } from '../src/proxy'

function createFixture({ degrade = false } = {}) {
  const iframeDocument = document.implementation.createHTMLDocument('iframe')
  const hostParent = document.createElement('div')
  const host = document.createElement('div')
  hostParent.appendChild(host)
  const shadowRoot = document.createElement('div') as any
  shadowRoot.host = host
  shadowRoot.body = document.createElement('body')
  shadowRoot.head = document.createElement('head')
  shadowRoot.appendChild(shadowRoot.head)
  shadowRoot.appendChild(shadowRoot.body)
  const bodyNode = document.createElement('section')
  bodyNode.id = 'body-node'
  shadowRoot.body.appendChild(bodyNode)
  const form = document.createElement('form')
  shadowRoot.body.appendChild(form)
  const image = document.createElement('img')
  shadowRoot.body.appendChild(image)
  const link = document.createElement('a')
  shadowRoot.body.appendChild(link)
  const named = document.createElement('div')
  named.setAttribute('name', 'demo')
  shadowRoot.body.appendChild(named)
  const byId = document.createElement('div')
  byId.id = 'demo-id'
  shadowRoot.body.appendChild(byId)

  const rawCreateElement = iframeDocument.createElement.bind(iframeDocument)
  const rawCreateTextNode = iframeDocument.createTextNode.bind(iframeDocument)
  const sandbox: any = {
    id: 'demo',
    shadowRoot,
    locationProxy: null,
    document: iframeDocument,
    attrs: { title: 'x' },
    hrefFlag: false,
    degrade,
    documentProxy: null,
  }
  const iframeWindow: any = {
    document: iframeDocument,
    location: {
      href: 'http://localhost/app/index.html',
      host: 'localhost',
      hostname: 'localhost',
      protocol: 'http:',
      port: '',
      origin: 'http://localhost',
      pathname: '/app/index.html',
      search: '',
      hash: '',
      reload: vi.fn(),
      replace: vi.fn(),
      assign: vi.fn(),
    },
    __SANDBOX: sandbox,
    __SANDBOX_RAW_DOCUMENT_CREATE_ELEMENT__: rawCreateElement,
    __SANDBOX_RAW_DOCUMENT_CREATE_TEXT_NODE__: rawCreateTextNode,
    __SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR__: iframeDocument.querySelector.bind(iframeDocument),
    __SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR_ALL__: iframeDocument.querySelectorAll.bind(iframeDocument),
    HTMLScriptElement: window.HTMLScriptElement,
  }
  const iframe: any = {
    contentWindow: iframeWindow,
    contentDocument: iframeDocument,
  }
  sandbox.iframe = iframe
  const urlElement = document.createElement('a')
  urlElement.href = 'https://app.example.com/index.html'
  const extra = {
    urlElement,
    mainHostPath: 'http://localhost',
    appHostPath: 'https://app.example.com',
  }
  return { iframe, iframeWindow, iframeDocument, sandbox, shadowRoot, hostParent, extra }
}

describe('createProxies', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('modern document proxy prefers shadow DOM lookups and patches created nodes', () => {
    const { iframe, sandbox, shadowRoot, extra } = createFixture()
    const proxies = createProxies(false, iframe, extra)
    sandbox.locationProxy = proxies.locationProxy
    sandbox.documentProxy = proxies.documentProxy

    const created = proxies.documentProxy.createElement('div')
    expect(created.ownerDocument).toBe(iframe.contentDocument)
    expect(mockPatchElementEffect).toHaveBeenCalledWith(created, iframe.contentWindow)

    expect(proxies.documentProxy.getElementById.call(iframe.contentDocument, 'demo-id')).toBe(
      shadowRoot.querySelector('[id="demo-id"]')
    )
    expect(proxies.documentProxy.getElementsByClassName.call(iframe.contentDocument, 'missing')).toHaveLength(0)
    expect(proxies.documentProxy.forms.length).toBe(1)
    expect(proxies.documentProxy.images.length).toBe(1)
    expect(proxies.documentProxy.links.length).toBe(1)
  })

  test('modern location proxy rewrites href, disables reload, and handles href assignment', () => {
    const { iframe, sandbox, extra, hostParent } = createFixture()
    const proxies = createProxies(false, iframe, extra)
    sandbox.locationProxy = proxies.locationProxy

    expect(proxies.locationProxy.host).toBe('app.example.com')
    expect(proxies.locationProxy.href).toBe('https://app.example.com/app/index.html')
    expect(proxies.locationProxy.reload()).toBeNull()
    expect(mockWarn).toHaveBeenCalled()

    ;(proxies.locationProxy as any).href = '/next?page=1#hash'

    expect(sandbox.hrefFlag).toBe(true)
    expect(mockRenderIframeReplaceApp).toHaveBeenCalledWith('https://app.example.com/next?page=1#hash', hostParent, sandbox.attrs)
    expect(mockPushUrlToWindow).toHaveBeenCalledWith('demo', 'https://app.example.com/next?page=1#hash')
  })

  test('legacy proxies read from degrade document and route href changes through replacement iframe flow', () => {
    const { iframe, sandbox, extra } = createFixture({ degrade: true })
    const degradeParent = document.createElement('div')
    const degradeIframe = document.createElement('iframe') as any
    degradeParent.appendChild(degradeIframe)
    mockGetDegradeIframe.mockReturnValueOnce(degradeIframe)

    const proxies = createProxies(true, iframe, extra)
    sandbox.locationProxy = proxies.locationProxy
    sandbox.documentProxy = proxies.documentProxy
    sandbox.document = iframe.contentDocument

    const textNode = proxies.documentProxy.createTextNode('hello')
    expect(textNode.ownerDocument).toBe(iframe.contentDocument)
    expect(mockPatchElementEffect).toHaveBeenCalledWith(textNode, iframe.contentWindow)
    expect(proxies.documentProxy.getElementsByTagName('script')).toBe(iframe.contentDocument.scripts)
    expect(proxies.locationProxy.href).toBe('https://app.example.com/app/index.html')

    ;(proxies.locationProxy as any).href = '/legacy#hash'

    expect(mockRenderElementToContainer).toHaveBeenCalled()
    expect(mockRenderIframeReplaceApp).toHaveBeenCalledWith('https://app.example.com/legacy#hash', degradeParent, sandbox.attrs)
  })

  test('caches documentProxy methods, handles multi-class, React 18 colons, and querySelectorAll script fallback', () => {
    const { iframe, sandbox, shadowRoot, extra } = createFixture()
    const multiClassEl = document.createElement('div')
    multiClassEl.className = 'alpha beta'
    shadowRoot.body.appendChild(multiClassEl)

    const react18El = document.createElement('span')
    react18El.id = ':r0:'
    shadowRoot.body.appendChild(react18El)

    const scriptInIframe = iframe.contentDocument.createElement('script')
    iframe.contentDocument.head.appendChild(scriptInIframe)

    const proxies = createProxies(false, iframe, extra)
    sandbox.locationProxy = proxies.locationProxy
    sandbox.documentProxy = proxies.documentProxy

    // Method identity is stable across accesses
    expect(proxies.documentProxy.createElement).toBe(proxies.documentProxy.createElement)
    expect(proxies.documentProxy.querySelector).toBe(proxies.documentProxy.querySelector)
    expect(proxies.documentProxy.getElementById).toBe(proxies.documentProxy.getElementById)

    // Multi-class getElementsByClassName & empty class string
    const hits = proxies.documentProxy.getElementsByClassName.call(iframe.contentDocument, 'alpha   beta')
    expect(hits).toHaveLength(1)
    expect(hits[0]).toBe(multiClassEl)
    expect(proxies.documentProxy.getElementsByClassName.call(iframe.contentDocument, '   ')).toHaveLength(0)

    // React 18 colon ID lookup (both hit and miss without SyntaxError warning)
    expect(proxies.documentProxy.getElementById.call(iframe.contentDocument, ':r0:')).toBe(react18El)
    expect(proxies.documentProxy.getElementById.call(iframe.contentDocument, ':missing-colon:')).toBeNull()
    expect(mockWarn).not.toHaveBeenCalled()

    // Uppercase SCRIPT tag lookup and querySelectorAll fallback to iframe.contentDocument
    expect(proxies.documentProxy.getElementsByTagName.call(iframe.contentDocument, 'SCRIPT')).toBe(
      iframe.contentDocument.scripts
    )
    expect(proxies.documentProxy.querySelectorAll.call(iframe.contentDocument, 'script')).toHaveLength(1)
  })

  test('windowProxy intercepts globalThis/frames/location setter and locationProxy supports spread, toString, assign, and legacy origin', () => {
    const { iframe, sandbox, extra, hostParent } = createFixture()
    const proxies = createProxies(false, iframe, extra)
    sandbox.windowProxy = proxies.windowProxy
    sandbox.locationProxy = proxies.locationProxy

    expect((proxies.windowProxy as any).globalThis).toBe(proxies.windowProxy)
    expect((proxies.windowProxy as any).self).toBe(proxies.windowProxy)
    expect(proxies.locationProxy.toString()).toBe('https://app.example.com/app/index.html')

    const spread = { ...proxies.locationProxy }
    expect(spread.href).toBe('https://app.example.com/app/index.html')
    expect(spread.host).toBe('app.example.com')

    ;(proxies.windowProxy as any).location = '/via-window-location'
    expect(mockRenderIframeReplaceApp).toHaveBeenCalledWith(
      'https://app.example.com/via-window-location',
      hostParent,
      sandbox.attrs
    )

    proxies.locationProxy.assign('/via-assign')
    expect(mockRenderIframeReplaceApp).toHaveBeenCalledWith(
      'https://app.example.com/via-assign',
      hostParent,
      sandbox.attrs
    )

    const legacyFixture = createFixture({ degrade: true })
    const legacyProxies = createProxies(true, legacyFixture.iframe, legacyFixture.extra)
    expect(legacyProxies.locationProxy.origin).toBe('https://app.example.com')
    expect(legacyProxies.locationProxy.toString()).toBe('https://app.example.com/app/index.html')
  })
})
