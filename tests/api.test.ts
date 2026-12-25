describe('api', () => {
  async function loadApi(overrides: {
    sandboxFactory?: () => any
    existingSandbox?: any
    cachedOptions?: any
    matchSyncQuery?: boolean
    mergeResult?: any
  } = {}) {
    vi.resetModules()

    const addSandboxCacheWithOptions = vi.fn()
    const getSandboxById = vi.fn(() => overrides.existingSandbox ?? null)
    const getOptionsById = vi.fn(() => overrides.cachedOptions ?? null)
    const importHTML = vi.fn(async () => ({
      template: '<html><head></head><body><div id="root"></div></body></html>',
      resolveExternalScripts: vi.fn(async () => []),
      resolveExternalStyleSheets: vi.fn(() => []),
    }))
    const processStyleLoader = vi.fn(async (_sandbox: any, template: string) => `${template}<!--processed-->`)
    const addLoading = vi.fn()
    const defineRenderBoxRootWebComponent = vi.fn()
    const processAppForHrefJump = vi.fn()
    const getPlugins = vi.fn((plugins?: any[]) => plugins || [])
    const isMatchSyncQueryById = vi.fn(() => overrides.matchSyncQuery ?? false)
    const mergeOptions = vi.fn((options: any, cached: any) => ({
      name: options.name,
      url: options.url || cached?.url || 'https://example.com/app',
      html: options.html,
      replace: options.replace,
      fetch: options.fetch,
      props: options.props,
      attrs: options.attrs || {},
      fiber: options.fiber ?? true,
      alive: options.alive,
      degrade: options.degrade,
      sync: options.sync,
      prefix: options.prefix,
      el: options.el,
      loading: options.loading,
      plugins: options.plugins || [],
      assets: options.assets || [],
      exec: options.exec,
      lifecycles: {
        beforeLoad: options.beforeLoad || cached?.beforeLoad,
        beforeMount: options.beforeMount || cached?.beforeMount,
        afterMount: options.afterMount || cached?.afterMount,
        beforeUnmount: options.beforeUnmount || cached?.beforeUnmount,
        afterUnmount: options.afterUnmount || cached?.afterUnmount,
        activated: options.activated || cached?.activated,
        deactivated: options.deactivated || cached?.deactivated,
        loadError: options.loadError || cached?.loadError,
      },
      ...(overrides.mergeResult || {}),
    }))
    const ric = vi.fn((fn: Function) => fn())

    const sandboxCtor = vi.fn(function () {
      return overrides.sandboxFactory
        ? overrides.sandboxFactory()
        : {
            iframe: { contentWindow: {} },
            plugins: [],
            lifecycles: {},
            active: vi.fn(async () => undefined),
            start: vi.fn(async () => undefined),
            destroy: vi.fn(),
            unmount: vi.fn(),
            rebuildStyleSheets: vi.fn(),
            execFlag: false,
            mountFlag: false,
          }
    })

    vi.doMock('../src/common', () => ({
      addSandboxCacheWithOptions,
      getSandboxById,
      getOptionsById,
    }))
    vi.doMock('../src/entry', () => ({ importHTML, processStyleLoader }))
    vi.doMock('../src/shadow', () => ({ defineRenderBoxRootWebComponent, addLoading }))
    vi.doMock('../src/sync', () => ({ processAppForHrefJump }))
    vi.doMock('../src/plugin', () => ({ getPlugins }))
    vi.doMock('../src/utils', async () => ({
      ...(await vi.importActual<typeof import('../src/utils')>('../src/utils')),
      isMatchSyncQueryById,
      mergeOptions,
      warn: vi.fn(),
      IS_PROXY_AND_CUSTOMELEMENT_SUPPORT: true,
    }))
    vi.doMock('../src/sandbox', () => ({ Sandbox: sandboxCtor }))
    vi.doMock('../src/ric', () => ({ ric }))

    const api = await import('../src/api')

    return {
      api,
      mocks: {
        addSandboxCacheWithOptions,
        getSandboxById,
        getOptionsById,
        importHTML,
        processStyleLoader,
        addLoading,
        defineRenderBoxRootWebComponent,
        processAppForHrefJump,
        getPlugins,
        isMatchSyncQueryById,
        mergeOptions,
        ric,
        sandboxCtor,
      },
    }
  }

  test('module bootstrap runs sync and custom element setup once at import time', async () => {
    const { mocks } = await loadApi()

    expect(mocks.processAppForHrefJump).toHaveBeenCalledTimes(1)
    expect(mocks.defineRenderBoxRootWebComponent).toHaveBeenCalledTimes(1)
  })

  test('setup caches options when name is present', async () => {
    const { api, mocks } = await loadApi()

    api.setup({ name: 'demo', url: 'https://example.com/app' } as any)
    api.setup({ name: '' as any } as any)

    expect(mocks.addSandboxCacheWithOptions).toHaveBeenCalledTimes(1)
    expect(mocks.addSandboxCacheWithOptions).toHaveBeenCalledWith('demo', expect.objectContaining({ name: 'demo' }))
  })

  test('preload bails out when sandbox already exists or sync query says app should open directly', async () => {
    const { api, mocks } = await loadApi({ existingSandbox: { preload: Promise.resolve() } })
    api.preload({ name: 'demo' } as any)

    expect(mocks.sandboxCtor).not.toHaveBeenCalled()

    const second = await loadApi({ matchSyncQuery: true })
    second.api.preload({ name: 'demo' } as any)

    expect(second.mocks.sandboxCtor).not.toHaveBeenCalled()
  })

  test('preload creates sandbox, loads assets, activates, and starts when exec is true', async () => {
    const beforeLoad = vi.fn()
    const sandbox = {
      iframe: { contentWindow: { marker: true } },
      plugins: ['existing-plugin'],
      lifecycles: { beforeLoad },
      active: vi.fn(async () => undefined),
      start: vi.fn(async () => undefined),
      preload: undefined,
    }
    const { api, mocks } = await loadApi({
      sandboxFactory: () => sandbox,
      mergeResult: { exec: true },
    })

    api.preload({ name: 'demo', url: 'https://example.com/app', exec: true } as any)
    await Promise.resolve()
    await sandbox.preload

    expect(mocks.sandboxCtor).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'demo', url: 'https://example.com/app' })
    )
    expect(beforeLoad).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(mocks.importHTML).toHaveBeenCalledTimes(1)
    expect(mocks.processStyleLoader).toHaveBeenCalledTimes(1)
    expect(sandbox.active).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.com/app', template: expect.stringContaining('processed') })
    )
    expect(sandbox.start).toHaveBeenCalledTimes(1)
  })

  test('start reactivates an alive sandbox and executes preloaded scripts when needed', async () => {
    const beforeLoad = vi.fn()
    const activated = vi.fn()
    const resolveExternalScripts = vi.fn(async () => [])
    const sandbox = {
      iframe: { contentWindow: {} },
      plugins: [],
      lifecycles: {},
      preload: Promise.resolve(),
      active: vi.fn(async () => undefined),
      start: vi.fn(async () => undefined),
      destroy: vi.fn(),
      execFlag: false,
    }
    const { api, mocks } = await loadApi({
      existingSandbox: sandbox,
      mergeResult: { alive: true, exec: true },
    })
    mocks.importHTML.mockResolvedValue({
      template: '<html></html>',
      resolveExternalScripts,
      resolveExternalStyleSheets: vi.fn(() => []),
    })

    const dispose = await api.start({
      name: 'demo',
      alive: true,
      url: 'https://example.com/app',
      beforeLoad,
      activated,
    } as any)

    expect(sandbox.active).toHaveBeenCalledWith(expect.objectContaining({ alive: true }))
    expect(beforeLoad).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(mocks.importHTML).toHaveBeenCalledTimes(1)
    expect(sandbox.start).toHaveBeenCalledWith(resolveExternalScripts)
    expect(activated).toHaveBeenCalledWith(sandbox.iframe.contentWindow)

    dispose()
    expect(sandbox.destroy).toHaveBeenCalledTimes(1)
  })

  test('start remounts existing sandbox when mount hook is available and app is not alive', async () => {
    const beforeMount = vi.fn()
    const afterMount = vi.fn()
    const mount = vi.fn()
    const sandbox = {
      iframe: { contentWindow: { __SANDBOX_MOUNT: mount } },
      plugins: [],
      lifecycles: {},
      preload: Promise.resolve(),
      active: vi.fn(async () => undefined),
      start: vi.fn(async () => undefined),
      destroy: vi.fn(),
      unmount: vi.fn(),
      rebuildStyleSheets: vi.fn(),
      execFlag: true,
      mountFlag: false,
    }
    const { api } = await loadApi({
      existingSandbox: sandbox,
      mergeResult: { alive: false },
    })

    await api.start({
      name: 'demo',
      url: 'https://example.com/app',
      beforeMount,
      afterMount,
    } as any)

    expect(sandbox.unmount).toHaveBeenCalledTimes(1)
    expect(sandbox.active).toHaveBeenCalledTimes(1)
    expect(sandbox.rebuildStyleSheets).toHaveBeenCalledTimes(1)
    expect(beforeMount).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(mount).toHaveBeenCalledTimes(1)
    expect(afterMount).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(sandbox.mountFlag).toBe(true)
  })

  test('start cold boots a new sandbox and returns its destroy disposer', async () => {
    const beforeLoad = vi.fn()
    const sandbox = {
      iframe: { contentWindow: {} },
      plugins: [],
      lifecycles: { beforeLoad },
      active: vi.fn(async () => undefined),
      start: vi.fn(async () => undefined),
      destroy: vi.fn(),
    }
    const { api, mocks } = await loadApi({ sandboxFactory: () => sandbox })

    const dispose = await api.start({ name: 'demo', el: '#root', loading: document.createElement('div') } as any)

    expect(mocks.addLoading).toHaveBeenCalledWith('#root', expect.any(HTMLDivElement))
    expect(beforeLoad).toHaveBeenCalledWith(sandbox.iframe.contentWindow)
    expect(mocks.processStyleLoader).toHaveBeenCalledTimes(1)
    expect(sandbox.active).toHaveBeenCalledTimes(1)
    expect(sandbox.start).toHaveBeenCalledTimes(1)

    dispose()
    expect(sandbox.destroy).toHaveBeenCalledTimes(1)
  })

  test('destroy forwards to sandbox destroy by name', async () => {
    const sandbox = { destroy: vi.fn() }
    const { api } = await loadApi({ existingSandbox: sandbox })

    api.destroy('demo')

    expect(sandbox.destroy).toHaveBeenCalledTimes(1)
  })

  test('serializes concurrent start() calls for the same sandbox name and supports inspection/destroyAll helpers', async () => {
    const callOrder: string[] = []
    let createdCount = 0
    const sandboxes: any[] = []

    const { api, mocks } = await loadApi({
      sandboxFactory: () => {
        const id = ++createdCount
        const sb: any = {
          id: `demo-${id}`,
          destroyed: false,
          iframe: { contentWindow: {} },
          plugins: [],
          lifecycles: {},
          active: vi.fn(async () => {
            callOrder.push(`active-${id}`)
          }),
          start: vi.fn(async () => {
            callOrder.push(`start-${id}`)
          }),
          destroy: vi.fn(() => {
            sb.destroyed = true
            callOrder.push(`destroy-${id}`)
          }),
        }
        sandboxes.push(sb)
        mocks.getSandboxById.mockImplementation(() => sb)
        return sb
      },
    })

    const p1 = api.start({ name: 'demo', el: '#root' } as any)
    const p2 = api.start({ name: 'demo', el: '#root' } as any)

    await Promise.all([p1, p2])

    // First start must finish completely before second start inspects/destroys & rebuilds
    expect(callOrder).toEqual(['active-1', 'start-1', 'destroy-1', 'active-2', 'start-2'])
    expect(api.hasSandbox('demo')).toBe(true)
    expect(api.getSandbox('demo')).toBe(sandboxes[1])
    expect(api.isSupported()).toBe(true)
  })
})
