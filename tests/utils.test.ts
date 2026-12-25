import {
  anchorElementGenerator,
  appRouteParse,
  checkProxyFunction,
  compose,
  escapeCssSelector,
  getAbsolutePath,
  getAnchorElementQueryMap,
  getContainer,
  getCurUrl,
  getDefaultPublicPath,
  getInlineCode,
  getSyncUrl,
  getTargetValue,
  isCallable,
  isConstructable,
  manualDispatchEvent,
  mergeOptions,
  parseQueryString,
  setAttrsToElement,
  stringifyQueryString,
  useFiber,
} from '../src/utils'
import { ric, cic } from '../src/ric'

describe('utils', () => {
  test('parseQueryString and stringifyQueryString round-trip simple pairs', () => {
    const parsed = parseQueryString('foo=bar&baz=qux')

    expect(parsed).toEqual({ foo: 'bar', baz: 'qux' })
    expect(stringifyQueryString(parsed)).toBe('foo=bar&baz=qux')
  })

  test('getAnchorElementQueryMap reads current anchor search params', () => {
    const anchor = anchorElementGenerator('http://example.com/path?a=1&b=2')

    expect(getAnchorElementQueryMap(anchor)).toEqual({ a: '1', b: '2' })
  })

  test('getAbsolutePath resolves relative paths and preserves hash when requested', () => {
    expect(getAbsolutePath('assets/app.js', 'https://example.com/base/index.html')).toBe(
      'https://example.com/base/assets/app.js'
    )
    expect(getAbsolutePath('#hash-only', 'https://example.com/base/index.html', true)).toBe('#hash-only')
    expect(getAbsolutePath('::::', 'https://example.com/base/index.html')).toBe('https://example.com/base/::::')
  })

  test('appRouteParse normalizes route and throws for empty url', () => {
    const parsed = appRouteParse('https://example.com/foo?a=1#hash')

    expect(parsed.appHostPath).toBe('https://example.com')
    expect(parsed.appRoutePath).toBe('/foo?a=1#hash')
    expect(() => appRouteParse('' as any)).toThrow()
  })

  test('getSyncUrl expands short prefix from current location query', () => {
    window.history.replaceState(null, '', 'http://localhost/?demo=%2Fplain&pref=%7Bshort%7D%2Fchild')

    expect(getSyncUrl('demo', { short: '/ignored' })).toBe('/plain')
    expect(getSyncUrl('pref', { short: '/expanded' })).toBe('/expanded/child')
  })

  test('getContainer returns element for selector or direct element', () => {
    const element = document.createElement('div')
    element.id = 'mount-point'
    document.body.appendChild(element)

    expect(getContainer('#mount-point')).toBe(element)
    expect(getContainer(element)).toBe(element)
  })

  test('setAttrsToElement writes attributes as strings', () => {
    const element = document.createElement('iframe')

    setAttrsToElement(element, {
      title: 'demo',
      frameborder: 0,
      'data-flag': true,
    })

    expect(element.getAttribute('title')).toBe('demo')
    expect(element.getAttribute('frameborder')).toBe('0')
    expect(element.getAttribute('data-flag')).toBe('true')
  })

  test('getCurUrl returns protocol host and pathname', () => {
    expect(
      getCurUrl({
        protocol: 'https:',
        host: 'example.com',
        pathname: '/render-box/index.html',
      })
    ).toBe('https://example.com/render-box/index.html')
  })

  test('getDefaultPublicPath derives directory path from entry url', () => {
    expect(getDefaultPublicPath('https://example.com/assets/app/index.js')).toBe(
      'https://example.com/assets/app/'
    )
    expect(getDefaultPublicPath({})).toBe('/')
  })

  test('getInlineCode extracts inline body from html tag string', () => {
    expect(getInlineCode('<style>.a { color: red; }</style>')).toBe('.a { color: red; }')
  })

  test('compose runs functions from left to right', () => {
    const combined = compose([
      (code: string) => `${code}-a`,
      (code: string) => `${code}-b`,
      (code: string) => `${code}-c`,
    ])

    expect(combined('seed')).toBe('seed-a-b-c')
  })

  test('mergeOptions prefers explicit options and merges lifecycle callbacks field by field', () => {
    const options = {
      name: 'demo',
      url: 'https://current/start',
      exec: false,
      attrs: { sandbox: 'allow-scripts' },
      beforeLoad: vi.fn(),
      afterMount: vi.fn(),
      sync: false,
      fiber: false,
      degrade: true,
    }
    const cached = {
      name: 'demo',
      el: '#root',
      url: 'https://cached/app',
      exec: true,
      props: { answer: 42 },
      prefix: { short: '/long' },
      beforeMount: vi.fn(),
      afterUnmount: vi.fn(),
      sync: true,
      fiber: true,
      attrs: { title: 'cached' },
    }

    const merged = mergeOptions(options as any, cached as any)

    expect(merged).toMatchObject({
      name: 'demo',
      el: '#root',
      url: 'https://current/start',
      exec: false,
      props: { answer: 42 },
      prefix: { short: '/long' },
      sync: false,
      fiber: false,
      degrade: true,
      attrs: { sandbox: 'allow-scripts' },
    })
    expect(merged.lifecycles.beforeLoad).toBe(options.beforeLoad)
    expect(merged.lifecycles.beforeMount).toBe(cached.beforeMount)
    expect(merged.lifecycles.afterMount).toBe(options.afterMount)
    expect(merged.lifecycles.afterUnmount).toBe(cached.afterUnmount)
  })

  test('manualDispatchEvent dispatches CustomEvent detail', () => {
    const element = document.createElement('div')
    const listener = vi.fn()
    element.addEventListener('custom-demo', listener as EventListener)

    manualDispatchEvent(element, 'custom-demo', { ok: true })

    expect(listener).toHaveBeenCalledTimes(1)
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ ok: true })
  })

  test('useFiber delegates to provided idle scheduler when enabled', () => {
    const fn = vi.fn(() => 'done')
    const idle = vi.fn((callback: () => any) => callback())

    const result = useFiber(true, fn, idle)

    expect(idle).toHaveBeenCalledTimes(1)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(result).toBeUndefined()
  })

  test('useFiber executes immediately when disabled', () => {
    const fn = vi.fn(() => 'done')
    const idle = vi.fn()

    const result = useFiber(false, fn, idle)

    expect(idle).not.toHaveBeenCalled()
    expect(fn).toHaveBeenCalledTimes(1)
    expect(result).toBeUndefined()
  })

  test('isCallable and isConstructable distinguish function shapes', () => {
    function PlainFunction() {
      return 'x'
    }
    function helperFactory() {
      return 'y'
    }
    class ConstructableClass {}
    const arrow = () => 'y'

    expect(isCallable(PlainFunction)).toBe(true)
    expect(isCallable(arrow)).toBe(true)
    expect(isConstructable(helperFactory as any)).toBe(false)
    expect(isConstructable(ConstructableClass as any)).toBe(true)
  })

  test('getTargetValue isolates bound prototype methods per target (no cross-sandbox pollution)', () => {
    class FakeShadowRoot {
      public name: string
      constructor(name: string) {
        this.name = name
      }
      contains(label: string) {
        return `${this.name}:${label}`
      }
    }

    const rootA = new FakeShadowRoot('sandboxA')
    const rootB = new FakeShadowRoot('sandboxB')

    const fnA = getTargetValue(rootA, 'contains')
    const fnB = getTargetValue(rootB, 'contains')

    expect(fnA).toBe(getTargetValue(rootA, 'contains'))
    expect(fnB).toBe(getTargetValue(rootB, 'contains'))
    expect(fnA).not.toBe(fnB)
    expect(fnA('node')).toBe('sandboxA:node')
    expect(fnB('node')).toBe('sandboxB:node')

    // User-assigned functions registered via checkProxyFunction stay unbound per target
    const rawUserFn = function (this: any) {
      return this?.tag
    }
    const winA: any = { tag: 'A', rawUserFn }
    const winB: any = { tag: 'B', rawUserFn }
    checkProxyFunction(rawUserFn, winA)
    expect(getTargetValue(winA, 'rawUserFn')).toBe(rawUserFn)
    expect(getTargetValue(winB, 'rawUserFn')()).toBe('B')
  })

  test('parseQueryString preserves = in values, empty values, and blocks prototype pollution', () => {
    const parsed = parseQueryString('?token=abc==&empty=&flag&__proto__=polluted&constructor=bad')
    expect(parsed).toEqual({
      token: 'abc==',
      empty: '',
      flag: '',
    })
    expect(({} as any).polluted).toBeUndefined()
    expect(stringifyQueryString(parsed)).toBe('token=abc==&empty=&flag=')
  })

  test('mergeOptions defaults html to true and strips host sync query params in asset-only mode without explicit url', () => {
    window.history.replaceState(null, '', 'http://localhost/workbench?other-app=%2Fsub#hash')
    const merged = mergeOptions({ name: 'asset-only', html: false, assets: ['https://cdn/app.js'] } as any, null)
    expect(merged.html).toBe(true)
    expect(merged.url).toBe('http://localhost/workbench')

    const withUrl = mergeOptions(
      { name: 'with-url', url: 'https://cdn/index.html', assets: ['https://cdn/app.js'] } as any,
      null
    )
    expect(withUrl.html).toBeUndefined()
    expect(withUrl.url).toBe('https://cdn/index.html')
  })

  test('ric binds window receiver so strict-mode invocation never throws Illegal invocation', async () => {
    let receiver: any = null
    const origRic = window.requestIdleCallback
    window.requestIdleCallback = function (this: any, cb: IdleRequestCallback) {
      receiver = this
      cb({ didTimeout: false, timeRemaining: () => 50 })
      return 99
    } as any

    vi.resetModules()
    const { ric: boundRic } = await import('../src/ric')
    boundRic(() => {})

    expect(receiver).toBe(window)
    window.requestIdleCallback = origRic

    const id = ric(() => {})
    expect(() => cic(id)).not.toThrow()
    expect(escapeCssSelector(':r0:')).toContain('r0')
  })
})
