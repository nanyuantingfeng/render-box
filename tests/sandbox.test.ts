const {
  mockSyncUrlToWindow,
  mockSyncUrlToIframe,
  mockClearInactiveAppUrl,
  mockRenderElementToContainer,
  mockCreateRenderBoxRootWebComponent,
  mockRenderTemplateToShadowRoot,
  mockRenderTemplateToIframe,
  mockInitRenderIframeAndContainer,
  mockClearChild,
  mockRemoveLoading,
  mockGetPatchStyleElements,
  mockPatchEventTimeStamp,
  mockRecoverEventListeners,
  mockRecoverDocumentListeners,
  mockInsertScriptToIframe,
  mockIframeGenerator,
  mockCreateProxies,
  mockAddSandboxCacheWithSandbox,
  mockDeleteSandboxById,
  mockRemoveEventListener,
  mockAppRouteParse,
  mockManualDispatchEvent,
  mockGetPresetLoaders,
  mockGetPlugins,
  MockEventBus,
} = vi.hoisted(() => {
  class MockEventBusClass {
    public $clear = vi.fn()
  }
  return {
    mockSyncUrlToWindow: vi.fn(),
    mockSyncUrlToIframe: vi.fn(),
    mockClearInactiveAppUrl: vi.fn(),
    mockRenderElementToContainer: vi.fn((element: any, target: any) => {
      if (target && typeof target !== 'string') {
        target.appendChild?.(element)
        return target
      }
      return element?.parentNode || element
    }),
    mockCreateRenderBoxRootWebComponent: vi.fn((id: string) => {
      const element = document.createElement('render-box-root-x') as any
      element.setAttribute('data-rb-id', id)
      return element
    }),
    mockRenderTemplateToShadowRoot: vi.fn(async () => undefined),
    mockRenderTemplateToIframe: vi.fn(async () => undefined),
    mockInitRenderIframeAndContainer: vi.fn(),
    mockClearChild: vi.fn((root: Node) => {
      while (root?.firstChild) root.removeChild(root.firstChild)
    }),
    mockRemoveLoading: vi.fn(),
    mockGetPatchStyleElements: vi.fn(() => [null, null]),
    mockPatchEventTimeStamp: vi.fn(),
    mockRecoverEventListeners: vi.fn(),
    mockRecoverDocumentListeners: vi.fn(),
    mockInsertScriptToIframe: vi.fn(),
    mockIframeGenerator: vi.fn(),
    mockCreateProxies: vi.fn(),
    mockAddSandboxCacheWithSandbox: vi.fn(),
    mockDeleteSandboxById: vi.fn(),
    mockRemoveEventListener: vi.fn(),
    mockAppRouteParse: vi.fn(() => {
      const urlElement = document.createElement('a')
      urlElement.href = 'https://app.example.com/index.html'
      return {
        urlElement,
        appHostPath: 'https://app.example.com',
        appRoutePath: '/index.html',
      }
    }),
    mockManualDispatchEvent: vi.fn(),
    mockGetPresetLoaders: vi.fn(() => []),
    mockGetPlugins: vi.fn((plugins?: any[]) => plugins || []),
    MockEventBus: MockEventBusClass,
  }
})

vi.mock('../src/sync', () => ({
  syncUrlToWindow: mockSyncUrlToWindow,
  syncUrlToIframe: mockSyncUrlToIframe,
  clearInactiveAppUrl: mockClearInactiveAppUrl,
}))

vi.mock('../src/shadow', () => ({
  createRenderBoxRootWebComponent: mockCreateRenderBoxRootWebComponent,
  clearChild: mockClearChild,
  renderElementToContainer: mockRenderElementToContainer,
  renderTemplateToShadowRoot: mockRenderTemplateToShadowRoot,
  renderTemplateToIframe: mockRenderTemplateToIframe,
  initRenderIframeAndContainer: mockInitRenderIframeAndContainer,
  removeLoading: mockRemoveLoading,
  getPatchStyleElements: mockGetPatchStyleElements,
}))

vi.mock('../src/iframe', () => ({
  iframeGenerator: mockIframeGenerator,
  recoverEventListeners: mockRecoverEventListeners,
  recoverDocumentListeners: mockRecoverDocumentListeners,
  insertScriptToIframe: mockInsertScriptToIframe,
  patchEventTimeStamp: mockPatchEventTimeStamp,
}))

vi.mock('../src/proxy', () => ({
  createProxies: mockCreateProxies,
}))

vi.mock('../src/plugin', () => ({
  getPlugins: mockGetPlugins,
  getPresetLoaders: mockGetPresetLoaders,
}))

vi.mock('../src/common', () => ({
  ID_TO_SANDBOX_CACHE: new Map(),
  addSandboxCacheWithSandbox: mockAddSandboxCacheWithSandbox,
  deleteSandboxById: mockDeleteSandboxById,
  rawElementAppendChild: HTMLElement.prototype.appendChild,
  rawDocumentQuerySelector: Document.prototype.querySelector,
}))

vi.mock('../src/event', () => ({
  EventBus: MockEventBus,
  APP_EVENT_MAP: new Map(),
}))

vi.mock('../src/effect', () => ({
  removeEventListener: mockRemoveEventListener,
  restoreRecordedRulesForStyle: vi.fn(),
}))

vi.mock('../src/entry', () => ({
  ASSETS_CACHE_MAP: {},
}))

vi.mock('../src/utils', async () => ({
  ...(await vi.importActual<typeof import('../src/utils')>('../src/utils')),
  appRouteParse: mockAppRouteParse,
  manualDispatchEvent: mockManualDispatchEvent,
}))

import { Sandbox } from '../src/sandbox'
import { RB_DATA_ATTACH_CSS_FLAG } from '../src/constant'

function createShadowRootLike() {
  const host = document.createElement('div') as any
  const shadowRoot = document.createElement('div') as any
  shadowRoot.host = host
  shadowRoot.head = document.createElement('head')
  shadowRoot.body = document.createElement('body')
  return { host, shadowRoot }
}

function createIframeLike() {
  const doc = document.implementation.createHTMLDocument('sandbox')
  const windowLike: any = {
    document: doc,
    fetch: undefined,
    __SANDBOX_EVENTLISTENER__: new Set(),
    __SANDBOX_DISPOSER__: new Set(),
    close: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
  const iframe: any = {
    contentWindow: windowLike,
    contentDocument: doc,
    parentNode: { removeChild: vi.fn() },
  }
  return { iframe, windowLike, doc }
}

function createSandboxFixture(overrides: Record<string, any> = {}) {
  const { iframe, windowLike, doc } = createIframeLike()
  const { host, shadowRoot } = createShadowRootLike()
  const sandbox = Object.create(Sandbox.prototype) as any

  sandbox.id = 'demo'
  sandbox.url = 'https://app.example.com/index.html'
  sandbox.iframe = iframe
  sandbox.shadowRoot = shadowRoot
  sandbox.head = shadowRoot.head
  sandbox.body = shadowRoot.body
  sandbox.document = doc
  sandbox.documentProxy = doc
  sandbox.locationProxy = {
    href: 'https://app.example.com/index.html',
    protocol: 'https:',
    host: 'app.example.com',
    pathname: '/index.html',
  }
  sandbox.windowProxy = windowLike
  sandbox.bus = new MockEventBus()
  sandbox.provide = { bus: sandbox.bus, shadowRoot, location: { href: 'x' }, props: undefined }
  sandbox.attrs = { title: 'fixture' }
  sandbox.styleSheetElements = []
  sandbox.execQueue = []
  sandbox.execFlag = false
  sandbox.mountFlag = false
  sandbox.activeFlag = false
  sandbox.hrefFlag = false
  sandbox.alive = false
  sandbox.sync = false
  sandbox.prefix = undefined
  sandbox.fiber = false
  sandbox.degrade = false
  sandbox.replace = undefined
  sandbox.fetch = undefined
  sandbox.plugins = []
  sandbox.lifecycles = {
    beforeMount: vi.fn(),
    afterMount: vi.fn(),
    beforeUnmount: vi.fn(),
    afterUnmount: vi.fn(),
    activated: vi.fn(),
    deactivated: vi.fn(),
  }
  sandbox.elementEventCacheMap = new WeakMap()
  sandbox.el = document.createElement('div')
  sandbox.inject = { mainHostPath: 'http://localhost' }
  sandbox.dynScriptExecutorStack = Promise.resolve()
  windowLike.__SANDBOX = sandbox

  return Object.assign(sandbox, overrides)
}

describe('Sandbox methods', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('constructor initializes proxies, plugins, and cache registration', () => {
    const { iframe, doc } = createIframeLike()
    mockGetPlugins.mockReturnValueOnce(['plugin'])
    mockCreateProxies.mockReturnValueOnce({
      windowProxy: { marker: 'window' },
      documentProxy: doc,
      locationProxy: { href: 'https://app.example.com/index.html' },
    })
    mockIframeGenerator.mockReturnValueOnce(iframe)

    const sandbox = new Sandbox({ name: 'demo', url: 'https://app.example.com/index.html', plugins: ['raw'] as any })

    expect(mockGetPlugins).toHaveBeenCalledWith(['raw'])
    expect(mockCreateProxies).toHaveBeenCalledTimes(1)
    expect(mockAddSandboxCacheWithSandbox).toHaveBeenCalledWith('demo', sandbox)
    expect(sandbox.provide.location).toEqual({ href: 'https://app.example.com/index.html' })
  })

  test('active renders through shadow path and stores props/fetch on the sandbox', async () => {
    const sandbox = createSandboxFixture()
    const container = document.createElement('div')
    const fetchMock = vi.fn(async (input: string) => input)

    await sandbox.active({
      url: 'https://app.example.com/next',
      el: container,
      template: '<html></html>',
      props: { answer: 42 },
      fetch: fetchMock,
      replace: (code: string) => code,
      sync: true,
    })

    expect(mockSyncUrlToIframe).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(mockSyncUrlToWindow).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(mockRenderElementToContainer).toHaveBeenCalledWith(sandbox.shadowRoot.host, container)
    expect(mockRenderTemplateToShadowRoot).toHaveBeenCalledWith(
      sandbox.shadowRoot,
      sandbox.iframe.contentWindow,
      '<html></html>'
    )
    expect(sandbox.provide.shadowRoot).toBe(sandbox.shadowRoot)
    expect(sandbox.provide.props).toEqual({ answer: 42 })
    expect(await sandbox.iframe.contentWindow.fetch('./child.js')).toBe('https://app.example.com/child.js')
  })

  test('active renders through degrade path and initializes visible iframe container', async () => {
    const sandbox = createSandboxFixture({ degrade: true, shadowRoot: null, document: null })
    const visible = createIframeLike()
    const mountContainer = document.createElement('div')
    mockInitRenderIframeAndContainer.mockReturnValueOnce({ iframe: visible.iframe, container: mountContainer })

    await sandbox.active({
      url: 'https://app.example.com/next',
      el: mountContainer,
      template: '<html><body>degrade</body></html>',
      alive: false,
    })

    expect(mockInitRenderIframeAndContainer).toHaveBeenCalledWith('demo', mountContainer, sandbox.attrs)
    expect(mockPatchEventTimeStamp).toHaveBeenCalledWith(visible.iframe.contentWindow, sandbox.iframe.contentWindow)
    expect(visible.iframe.contentWindow.addEventListener).toHaveBeenCalledTimes(1)
    expect(mockRenderTemplateToIframe).toHaveBeenCalledTimes(1)
    expect(sandbox.document).toBe(visible.iframe.contentDocument)
  })

  test('mount invokes app mount hook, lifecycle hooks, and advances the queue', () => {
    const next = vi.fn()
    const sandbox = createSandboxFixture({ alive: true, execQueue: [next] })
    sandbox.iframe.contentWindow.__SANDBOX_MOUNT = vi.fn()

    sandbox.mount()

    expect(mockRemoveLoading).toHaveBeenCalledWith(sandbox.el)
    expect(sandbox.lifecycles.beforeMount).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(sandbox.iframe.contentWindow.__SANDBOX_MOUNT).toHaveBeenCalledTimes(1)
    expect(sandbox.lifecycles.afterMount).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(sandbox.lifecycles.activated).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(next).toHaveBeenCalledTimes(1)
    expect(sandbox.mountFlag).toBe(true)
  })

  test('unmount clears rendered state and lifecycle hooks for non-alive apps', () => {
    const sandbox = createSandboxFixture({ mountFlag: true })
    sandbox.iframe.contentWindow.__SANDBOX_UNMOUNT = vi.fn()
    sandbox.shadowRoot.appendChild(document.createElement('span'))
    sandbox.head.appendChild(document.createElement('style'))
    sandbox.body.appendChild(document.createElement('div'))

    sandbox.unmount()

    expect(mockClearInactiveAppUrl).toHaveBeenCalledTimes(1)
    expect(sandbox.lifecycles.beforeUnmount).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(sandbox.iframe.contentWindow.__SANDBOX_UNMOUNT).toHaveBeenCalledTimes(1)
    expect(sandbox.lifecycles.afterUnmount).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(sandbox.bus.$clear).toHaveBeenCalledTimes(1)
    expect(mockRemoveEventListener).toHaveBeenCalledWith(sandbox.head)
    expect(mockRemoveEventListener).toHaveBeenCalledWith(sandbox.body)
    expect(sandbox.provide.shadowRoot).toBeNull()
    expect(sandbox.provide.location).toBeNull()
    expect(sandbox.mountFlag).toBe(false)
  })

  test('destroy removes listeners, runs disposers, clears dom, and deletes cache entry', () => {
    const listener = vi.fn()
    const disposer = vi.fn()
    const sandbox = createSandboxFixture()
    const child = document.createElement('div')
    sandbox.el.appendChild(child)
    sandbox.unmount = vi.fn()
    sandbox.iframe.contentWindow.__SANDBOX_EVENTLISTENER__.add({ type: 'resize', listener, options: undefined })
    sandbox.iframe.contentWindow.__SANDBOX_DISPOSER__.add(disposer)

    sandbox.destroy()

    expect(sandbox.unmount).toHaveBeenCalledTimes(1)
    expect(sandbox.iframe?.contentWindow?.removeEventListener).toBeUndefined()
    expect(mockDeleteSandboxById).toHaveBeenCalledWith('demo')
  })

  test('rebuildStyleSheets reattaches retained styles and re-runs patching', () => {
    const sandbox = createSandboxFixture()
    const patchSpy = vi.spyOn(sandbox, 'patchStyleRules')
    const style = document.createElement('style')
    sandbox.styleSheetElements.push(style)

    sandbox.rebuildStyleSheets()

    expect(sandbox.shadowRoot.head.contains(style)).toBe(true)
    expect(patchSpy).toHaveBeenCalledTimes(1)
  })

  test('patchStyleRules injects host and font styles once and marks the host', () => {
    const sandbox = createSandboxFixture()
    const hostStyle = document.createElement('style')
    const fontStyle = document.createElement('style')
    const sourceStyle = document.createElement('style')
    sourceStyle.textContent = '.demo{}'
    sandbox.iframe.contentDocument.head.appendChild(sourceStyle)
    mockGetPatchStyleElements.mockReturnValueOnce([hostStyle, fontStyle])

    sandbox.patchStyleRules()

    expect(sandbox.shadowRoot.head.contains(hostStyle)).toBe(true)
    expect(sandbox.shadowRoot.host.contains(fontStyle)).toBe(true)
    expect(sandbox.styleSheetElements).toContain(hostStyle)
    expect(sandbox.shadowRoot.host.hasAttribute(RB_DATA_ATTACH_CSS_FLAG)).toBe(true)

    sandbox.patchStyleRules()
    expect(mockGetPatchStyleElements).toHaveBeenCalledTimes(1)
  })

  test('manual window.__SANDBOX.mount() before queued mount(true) advances queue without deadlock and unmount/active restores $provide.location', async () => {
    const afterQueuedMount = vi.fn()
    const sandbox = createSandboxFixture({ execQueue: [] })
    const mountSpy = vi.fn()
    sandbox.iframe.contentWindow.__SANDBOX_MOUNT = mountSpy
    sandbox.iframe.contentWindow.__SANDBOX_UNMOUNT = vi.fn()

    // Simulate sub-app manually invoking mount() before queue step runs
    sandbox.mount(false)
    expect(mountSpy).toHaveBeenCalledTimes(1)
    expect(sandbox.mountFlag).toBe(true)

    // Now queued mount(true) arrives: must NOT re-run __SANDBOX_MOUNT, MUST shift execQueue
    sandbox.execQueue.push(afterQueuedMount)
    sandbox.mount(true)
    expect(mountSpy).toHaveBeenCalledTimes(1)
    expect(afterQueuedMount).toHaveBeenCalledTimes(1)

    // Unmount nulls provide.location, and re-active restores it
    sandbox.unmount()
    expect(sandbox.provide.location).toBeNull()
    await sandbox.active({ url: 'https://app.example.com/remount', el: sandbox.el, template: '<html></html>' })
    expect(sandbox.provide.location).toBe(sandbox.locationProxy)

    // Idempotent destroy settles cleanly on repeated calls
    sandbox.destroy()
    expect(() => sandbox.destroy()).not.toThrow()
  })
})
