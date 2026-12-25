import { Sandbox, FastQueue } from '../src/sandbox'
import { bus, createBus, setAssetCacheMaxBytes, getAssetCacheBytes, preloadAsset, clearAssetCache } from '../src/index'
import { getPatchStyleElements } from '../src/shadow'

describe('real integration & memory/DOM leak regressions', () => {
  test('window.onXXX and document.onXXX isolate from host and clean up completely on destroy', () => {
    const hostResize = vi.fn()
    const hostVis = vi.fn()
    window.onresize = hostResize
    document.onvisibilitychange = hostVis

    const sbA = new Sandbox({ name: 'iso-a', url: 'https://a.example.com/index.html', fiber: false })
    const sbB = new Sandbox({ name: 'iso-b', url: 'https://b.example.com/index.html', fiber: false })

    const winA = sbA.iframe.contentWindow!
    const winB = sbB.iframe.contentWindow!

    const subResizeA = vi.fn(function (this: any) {
      return this
    })
    const subResizeB = vi.fn()
    const subVisA = vi.fn()

    winA.onresize = subResizeA
    winB.onresize = subResizeB
    winA.document.onvisibilitychange = subVisA

    // Host handlers must NOT be overwritten
    expect(window.onresize).toBe(hostResize)
    expect(document.onvisibilitychange).toBe(hostVis)
    expect(winA.onresize).toBe(subResizeA)
    expect(winB.onresize).toBe(subResizeB)

    window.dispatchEvent(new Event('resize'))
    document.dispatchEvent(new Event('visibilitychange'))

    expect(subResizeA).toHaveBeenCalledTimes(1)
    expect(subResizeA.mock.instances[0]).toBe(winA)
    expect(subResizeB).toHaveBeenCalledTimes(1)
    expect(subVisA).toHaveBeenCalledTimes(1)

    // Destroy sbA: sbA listeners stop firing while sbB continues working
    sbA.destroy(true)
    window.dispatchEvent(new Event('resize'))
    document.dispatchEvent(new Event('visibilitychange'))

    expect(subResizeA).toHaveBeenCalledTimes(1)
    expect(subVisA).toHaveBeenCalledTimes(1)
    expect(subResizeB).toHaveBeenCalledTimes(2)

    sbB.destroy(true)
    window.onresize = null
    document.onvisibilitychange = null
  })

  test('window.addEventListener handles null options, deduplicates, and removes options object listeners cleanly', () => {
    const sb = new Sandbox({ name: 'win-evt', url: 'https://a.example.com/', fiber: false })
    const win = sb.iframe.contentWindow!
    const handler = vi.fn()

    const baseSize = win.__SANDBOX_EVENTLISTENER__.size
    expect(() => win.addEventListener('resize', handler, null as any)).not.toThrow()
    win.addEventListener('resize', handler, { passive: true })
    expect(win.__SANDBOX_EVENTLISTENER__.size).toBe(baseSize + 1)

    win.removeEventListener('resize', handler, { passive: true } as any)
    expect(win.__SANDBOX_EVENTLISTENER__.size).toBe(baseSize)

    sb.destroy(true)
  })

  test('document.addEventListener deduplicates composed keydown events and removes disposers immediately on removeEventListener', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)

    const sb = new Sandbox({ name: 'kbd-app', url: 'https://a.example.com/', fiber: false })
    await sb.active({
      url: 'https://a.example.com/',
      el: container,
      template: '<head></head><body><input id="inp" /></body>',
      alive: false,
    })

    const win = sb.iframe.contentWindow!
    const keyHandler = vi.fn()
    const baseDisposerCount = win.__SANDBOX_DISPOSER__.size

    win.document.addEventListener('keydown', keyHandler)
    expect(win.__SANDBOX_DISPOSER__.size).toBe(baseDisposerCount + 1)

    // Dispatch composed keydown from inside shadowRoot: bubbles from input -> shadowRoot -> document
    const input = sb.shadowRoot.querySelector('#inp') as HTMLInputElement
    const keyEvt = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true })
    input.dispatchEvent(keyEvt)

    // Must fire AT MOST ONCE, never twice!
    expect(keyHandler).toHaveBeenCalledTimes(1)

    // Removing listener must immediately shrink __SANDBOX_DISPOSER__
    win.document.removeEventListener('keydown', keyHandler)
    expect(win.__SANDBOX_DISPOSER__.size).toBe(baseDisposerCount)

    sb.destroy(true)
  })

  test('requestAnimationFrame and MutationObserver are automatically cancelled/disconnected on sandbox destroy', () => {
    const sb = new Sandbox({ name: 'raf-obs', url: 'https://a.example.com/', fiber: false })
    const win = sb.iframe.contentWindow!

    const disconnectSpy = vi.spyOn(MutationObserver.prototype, 'disconnect')
    const observer = new win.MutationObserver(() => {})
    observer.observe(document.body, { childList: true })

    const rafCallback = vi.fn()
    win.requestAnimationFrame(rafCallback)

    sb.destroy(true)

    expect(disconnectSpy).toHaveBeenCalled()
    disconnectSpy.mockRestore()
  })

  test('degrade mode recordEventListeners does not delete unrelated listener when removing non-existent listener', () => {
    const sb = new Sandbox({ name: 'deg-evt', url: 'https://a.example.com/', fiber: false, degrade: true })
    const win = sb.iframe.contentWindow!
    const div = win.document.createElement('div')
    const validHandler = vi.fn()
    const neverAdded = vi.fn()

    div.addEventListener('click', validHandler)
    div.removeEventListener('click', neverAdded)

    const cached = sb.elementEventCacheMap.get(div)
    expect(cached).toHaveLength(1)
    expect(cached?.[0].handler).toBe(validHandler)

    sb.destroy(true)
  })

  test('host bus and sub-app $provide.bus communicate bidirectionally', () => {
    const sb = new Sandbox({ name: 'bus-app', url: 'https://a.example.com/', fiber: false })
    const subBus = sb.iframe.contentWindow!.$provide.bus
    const customBus = createBus('custom-peer')

    const onSubMsg = vi.fn()
    const onHostMsg = vi.fn()

    bus.$on('from-sub', onSubMsg)
    subBus.$on('from-host', onHostMsg)

    subBus.$emit('from-sub', { hello: 'host' })
    bus.$emit('from-host', { hello: 'sub' })

    expect(onSubMsg).toHaveBeenCalledWith({ hello: 'host' })
    expect(onHostMsg).toHaveBeenCalledWith({ hello: 'sub' })

    customBus.$destroy()
    bus.$clear()
    sb.destroy(true)
  })

  test('prototype-level Node patching allocates zero per-instance descriptors on DOM/Text nodes and preserves document.ownerDocument === null', () => {
    const sb = new Sandbox({ name: 'proto-opt', url: 'https://opt.example.com/page', fiber: false })
    const subWin = sb.iframe.contentWindow!
    const subDoc = subWin.document

    expect(subDoc.ownerDocument).toBeNull()

    const div = subDoc.createElement('div')
    const txt = subDoc.createTextNode('hello')

    expect(div.ownerDocument).toBe(subDoc)
    expect(txt.ownerDocument).toBe(subDoc)
    expect(div.baseURI).toBe('https://opt.example.com/page')
    // Zero per-instance own property descriptors added to created elements or text nodes!
    expect(Object.getOwnPropertyDescriptor(div, 'ownerDocument')).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(div, 'baseURI')).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(txt, 'ownerDocument')).toBeUndefined()

    sb.destroy(true)
  })

  test('FastQueue O(1) cursor queue compacts cleanly and fiber rIC batches tasks within remaining frame budget', async () => {
    const q = new FastQueue<number>()
    for (let i = 0; i < 150; i++) q.push(i)
    const out: number[] = []
    while (q.length > 0) {
      out.push(q.shift()!)
    }
    expect(out).toHaveLength(150)
    expect(out[0]).toBe(0)
    expect(out[149]).toBe(149)

    // Verify fiber batching: tasks execute in 1 idle callback while timeRemaining() > 4, then yield when budget drops
    let remaining = 12
    let idleCallCount = 0
    const origRic = window.requestIdleCallback
    window.requestIdleCallback = ((cb: IdleRequestCallback) => {
      idleCallCount++
      cb({ didTimeout: false, timeRemaining: () => remaining } as IdleDeadline)
      return idleCallCount
    }) as any

    vi.resetModules()
    const { Sandbox: IsolatedSandbox } = await import('../src/sandbox')
    const sb = new IsolatedSandbox({ name: 'batch-sb', url: 'https://opt.example.com/', fiber: true })
    const executed: number[] = []
    sb.rIC(() => {
      executed.push(1)
      // Still 12ms > 4ms -> runs synchronously in same idle slice!
      sb.rIC(() => {
        executed.push(2)
        // Simulate budget exhausted (2ms <= 4ms) -> schedules next idle slice!
        remaining = 2
        sb.rIC(() => {
          executed.push(3)
        })
      })
    })
    expect(executed).toEqual([1, 2, 3])
    expect(idleCallCount).toBe(2) // 3 nested tasks took only 2 idle callbacks instead of 3!
    sb.destroy(true)

    window.requestIdleCallback = origRic
  })

  test('getPatchStyleElements short-circuits stylesheets without :root/@font-face and byte-budget LRU evicts oversized entries', async () => {
    const plainStyle = document.createElement('style')
    plainStyle.textContent = '.btn { color: red; } .card { padding: 8px; }'
    document.head.appendChild(plainStyle)

    const cssRulesGetter = vi.fn(() => [])
    const fakeSheet = { ownerNode: plainStyle } as unknown as CSSStyleSheet
    Object.defineProperty(fakeSheet, 'cssRules', { get: cssRulesGetter })

    const [hostPatch, fontPatch] = getPatchStyleElements([fakeSheet])
    expect(hostPatch).toBeNull()
    expect(fontPatch).toBeNull()
    // Skipped sheet.cssRules completely via O(1) textContent pre-filter!
    expect(cssRulesGetter).not.toHaveBeenCalled()

    // Byte-budget LRU cache eviction
    clearAssetCache()
    setAssetCacheMaxBytes(100) // 100 bytes cap
    await preloadAsset('https://cdn/a.js', { content: 'x'.repeat(30) }) // 60 bytes
    await preloadAsset('https://cdn/b.js', { content: 'y'.repeat(30) }) // +60 = 120 bytes -> evicts a.js!
    expect(getAssetCacheBytes()).toBeLessThanOrEqual(100)
    expect((window as any).__RENDER_BOX_ASSETS_CACHE__['https://cdn/a.js']).toBeUndefined()
    expect((window as any).__RENDER_BOX_ASSETS_CACHE__['https://cdn/b.js']).toBeDefined()
    clearAssetCache()
    setAssetCacheMaxBytes(64 * 1024 * 1024)
  })

  test('auto-cleans leaked matchMedia and visualViewport listeners on destroy without clobbering host singleton', () => {
    const origMatchMedia = window.matchMedia
    const origVisualViewportDesc = Object.getOwnPropertyDescriptor(window, 'visualViewport')

    const mqlAddCalls: any[] = []
    const mqlRemoveCalls: any[] = []
    const mqlLegacyAdd: any[] = []
    const mqlLegacyRemove: any[] = []
    const createdMqls: any[] = []

    ;(window as any).matchMedia = vi.fn((query: string) => {
      const mql: any = {
        media: query,
        matches: true,
        onchange: null,
        addEventListener: vi.fn((t: string, l: any, o?: any) => mqlAddCalls.push([t, l, o])),
        removeEventListener: vi.fn((t: string, l: any, o?: any) => mqlRemoveCalls.push([t, l, o])),
        addListener: vi.fn((l: any) => mqlLegacyAdd.push(l)),
        removeListener: vi.fn((l: any) => mqlLegacyRemove.push(l)),
      }
      createdMqls.push(mql)
      return mql
    })

    const vvListeners = new Map<string, Set<EventListenerOrEventListenerObject>>()
    const hostVvOnResize = vi.fn()
    const fakeVisualViewport: any = {
      width: 1280,
      height: 720,
      scale: 1,
      onresize: hostVvOnResize,
      addEventListener: vi.fn((type: string, fn: any) => {
        if (!vvListeners.has(type)) vvListeners.set(type, new Set())
        vvListeners.get(type)!.add(fn)
      }),
      removeEventListener: vi.fn((type: string, fn: any) => {
        vvListeners.get(type)?.delete(fn)
      }),
    }
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      get: () => fakeVisualViewport,
    })

    try {
      const sb = new Sandbox({ name: 'media-vv-leak', url: 'https://sub.test/index.html', fiber: false })
      const subWin = sb.iframe.contentWindow as any

      // 1. matchMedia: modern addEventListener + legacy addListener + onchange
      const mql = subWin.matchMedia('(prefers-color-scheme: dark)')
      expect(mql.matches).toBe(true)
      const onChangeModern = vi.fn()
      const onChangeRemovedEarly = vi.fn()
      const onChangeLegacy = vi.fn()
      const onChangeProp = vi.fn()

      mql.addEventListener('change', onChangeModern)
      mql.addEventListener('change', onChangeRemovedEarly, { capture: true })
      mql.removeEventListener('change', onChangeRemovedEarly, true)
      mql.addListener(onChangeLegacy)
      mql.onchange = onChangeProp
      expect(createdMqls[0].onchange).toBe(onChangeProp)

      // 2. visualViewport: addEventListener + onresize (must NOT clobber host onresize)
      expect(subWin.visualViewport).toBe(subWin.visualViewport)
      expect(subWin.visualViewport.width).toBe(1280)
      const vvListener = vi.fn()
      const subVvOnResize = vi.fn()
      subWin.visualViewport.addEventListener('resize', vvListener)
      subWin.visualViewport.onresize = subVvOnResize

      expect(fakeVisualViewport.onresize).toBe(hostVvOnResize)
      expect(subWin.visualViewport.onresize).toBe(subVvOnResize)
      expect(vvListeners.get('resize')?.size).toBe(2)

      // 3. Destroy sandbox -> ALL leaked listeners and onchange must be automatically removed!
      sb.destroy(true)

      expect(mqlRemoveCalls.some(([t, l]) => t === 'change' && l === onChangeModern)).toBe(true)
      expect(mqlLegacyRemove).toContain(onChangeLegacy)
      expect(createdMqls[0].onchange).toBeNull()
      expect(vvListeners.get('resize')?.size).toBe(0)
      expect(fakeVisualViewport.onresize).toBe(hostVvOnResize)
    } finally {
      ;(window as any).matchMedia = origMatchMedia
      if (origVisualViewportDesc) {
        Object.defineProperty(window, 'visualViewport', origVisualViewportDesc)
      } else {
        delete (window as any).visualViewport
      }
    }
  })
})
