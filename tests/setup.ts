class TestCustomEvent<T = any> extends Event {
  public detail: T

  constructor(type: string, params?: CustomEventInit<T>) {
    super(type, params)
    this.detail = params?.detail as T
  }
}

if (!(window as any).CustomEvent) {
  ;(window as any).CustomEvent = TestCustomEvent
}

if (!(window as any).requestIdleCallback) {
  ;(window as any).requestIdleCallback = (cb: IdleRequestCallback) => {
    return window.setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 } as IdleDeadline), 0)
  }
}

if (!(window as any).cancelIdleCallback) {
  ;(window as any).cancelIdleCallback = (id: number) => window.clearTimeout(id)
}

if (!(window as any).customElements) {
  const registry = new Map<string, CustomElementConstructor>()
  ;(window as any).customElements = {
    define(name: string, ctor: CustomElementConstructor) {
      registry.set(name, ctor)
    },
    get(name: string) {
      return registry.get(name)
    },
  }
}

if (!(window as any).fetch) {
  const defaultFetch = (() => Promise.reject(new Error('fetch not mocked'))) as typeof fetch
  ;(window as any).fetch = defaultFetch
  ;(globalThis as any).fetch = defaultFetch
}

if (!Object.getOwnPropertyDescriptor(window, 'Proxy')) {
  ;(window as any).Proxy = Proxy
}

beforeEach(() => {
  document.head.innerHTML = ''
  document.body.innerHTML = ''
  window.history.replaceState(null, '', 'http://localhost/')
  delete (window as any).__POWERED_BY_RB__
  delete (window as any).__SANDBOX
  delete (window as any).__RENDER_BOX_SANDBOX_CACHE__
  delete (window as any).__RENDER_BOX_APP_EVENTS_CACHE__
  delete (window as any).__RENDER_BOX_ASSETS_CACHE__
  delete (window as any).__RENDER_BOX_ASSETS_CACHE_MAP__
})
