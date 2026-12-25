import { RB_SCRIPT_ID, RB_TIPS_NO_URL, RB_APP_ID } from './constant'
import { ric } from './ric'
import { IPlugin, ICacheOptions } from './types'

const hasOwn = Object.prototype.hasOwnProperty

export function isFunction(value: any): value is Function {
  return typeof value === 'function'
}

export function isHijackingTag(tagName?: string) {
  const upper = tagName?.toUpperCase()
  return upper === 'LINK' || upper === 'STYLE' || upper === 'SCRIPT' || upper === 'IFRAME'
}

export const IS_PROXY_AND_CUSTOMELEMENT_SUPPORT =
  typeof window !== 'undefined' && !!(window.Proxy && window.CustomElementRegistry)

/**
 * in safari
 * typeof document.all === 'undefined' // true
 * typeof document.all === 'function' // true
 * We need to discriminate safari for better performance
 */
const naughtySafari =
  typeof document !== 'undefined' && typeof document.all === 'function' && typeof document.all === 'undefined'
const callableFnCacheMap = new WeakMap<CallableFunction, boolean>()
export const isCallable = (fn: any): fn is CallableFunction => {
  if (!fn) return false
  if (typeof fn === 'object' || typeof fn === 'function') {
    if (callableFnCacheMap.has(fn)) {
      return true
    }
  }

  const callable = naughtySafari ? typeof fn === 'function' && typeof fn !== 'undefined' : typeof fn === 'function'
  if (callable) callableFnCacheMap.set(fn, callable)
  return callable
}

const boundedMap = new WeakMap<CallableFunction, boolean>()

export function isBoundedFunction(fn: CallableFunction): boolean {
  if (boundedMap.has(fn)) {
    return boundedMap.get(fn)!
  }
  const bounded = typeof fn.name === 'string' && fn.name.indexOf('bound ') === 0 && !hasOwn.call(fn, 'prototype')
  boundedMap.set(fn, bounded)
  return bounded
}

const fnRegexCheckCacheMap = new WeakMap<any, boolean>()

export function isConstructable(fn: () => any | FunctionConstructor): boolean {
  const hasPrototypeMethods =
    fn.prototype && fn.prototype.constructor === fn && Object.getOwnPropertyNames(fn.prototype).length > 1

  if (hasPrototypeMethods) return true

  if (fnRegexCheckCacheMap.has(fn)) {
    return fnRegexCheckCacheMap.get(fn)!
  }

  let constructable = Boolean(hasPrototypeMethods)
  if (!constructable) {
    try {
      const fnString = Function.prototype.toString.call(fn)
      const constructableFunctionRegex = /^function\b\s[A-Z].*/
      const classRegex = /^class\b/
      constructable = constructableFunctionRegex.test(fnString) || classRegex.test(fnString)
    } catch {
      constructable = false
    }
  }

  fnRegexCheckCacheMap.set(fn, constructable)
  return constructable
}

/**
 * Per-target bound-function cache (2-level WeakMap) preventing a single global
 * WeakMap<fn, boundFn> from permanently binding host prototype methods (such as
 * Node.prototype.contains) to the first ShadowRoot/iframeWindow, which would cause
 * Detached Window memory leaks and cross-sandbox `this` corruption.
 */
const targetBoundFnCacheMap = new WeakMap<object, WeakMap<CallableFunction, CallableFunction>>()
const targetRawFnSetMap = new WeakMap<object, WeakSet<CallableFunction>>()
const globalRawFnSet = new WeakSet<CallableFunction>()

export function checkProxyFunction(value: any, target?: object): void {
  if (isCallable(value) && !isBoundedFunction(value) && !isConstructable(value as any)) {
    if (target && (typeof target === 'object' || typeof target === 'function')) {
      let rawSet = targetRawFnSetMap.get(target)
      if (!rawSet) {
        rawSet = new WeakSet<CallableFunction>()
        targetRawFnSetMap.set(target, rawSet)
      }
      rawSet.add(value)
    } else {
      globalRawFnSet.add(value)
    }
  }
}

export function getTargetValue(target: any, p: any): any {
  if (target == null) return undefined
  const value = target[p]
  if (!isCallable(value)) {
    return value
  }
  if (globalRawFnSet.has(value) || targetRawFnSetMap.get(target)?.has(value)) {
    return value
  }
  let boundMap = targetBoundFnCacheMap.get(target)
  if (boundMap?.has(value)) {
    return boundMap.get(value)
  }
  if (!isBoundedFunction(value) && !isConstructable(value as any)) {
    const boundValue = Function.prototype.bind.call(value, target)
    if (!boundMap) {
      boundMap = new WeakMap<CallableFunction, CallableFunction>()
      targetBoundFnCacheMap.set(target, boundMap)
    }
    boundMap.set(value, boundValue)

    Object.getOwnPropertyNames(value).forEach((key) => {
      if (key === 'length' || key === 'name' || key === 'arguments' || key === 'caller' || key === 'prototype') {
        return
      }
      try {
        const desc = Object.getOwnPropertyDescriptor(value, key)
        if (desc) Object.defineProperty(boundValue, key, desc)
      } catch {
        // ignore non-configurable static properties
      }
    })
    if (hasOwn.call(value, 'prototype') && !hasOwn.call(boundValue, 'prototype')) {
      // https://github.com/kuitos/kuitos.github.io/issues/47
      Object.defineProperty(boundValue, 'prototype', {
        value: (value as any).prototype,
        enumerable: false,
        writable: true,
        configurable: true,
      })
    }
    return boundValue
  }
  return value
}

export function escapeCssSelector(value: string): string {
  const str = String(value ?? '')
  if (typeof window !== 'undefined' && window.CSS && typeof window.CSS.escape === 'function') {
    return window.CSS.escape(str)
  }
  return str.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, '\\$1').replace(/^(\d)/, '\\3$1 ')
}

export function escapeCssAttrValue(value: string): string {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

export function getDegradeIframe(id: string): HTMLIFrameElement | null {
  return window.document.querySelector(`iframe[${RB_APP_ID}="${escapeCssAttrValue(id)}"]`)
}

export function setAttrsToElement(element: HTMLElement, attrs: Record<string, any>) {
  Object.keys(attrs).forEach((name) => {
    if (attrs[name] !== undefined) {
      element.setAttribute(name, String(attrs[name]))
    }
  })
}

/**
 * Pure in-memory URL parser backed by native URL(), avoiding repeated document.createElement('a') allocations during route sync.
 */
export function parseUrlPure(url: string, base?: string): URL {
  const fallbackBase =
    base || (typeof window !== 'undefined' && window.location?.href ? window.location.href : 'http://localhost/')
  try {
    return new URL(url, fallbackBase)
  } catch {
    return new URL(fallbackBase)
  }
}

export function appRouteParse(url: string): {
  urlElement: HTMLAnchorElement
  appHostPath: string
  appRoutePath: string
} {
  if (!url) {
    error(RB_TIPS_NO_URL)
    throw new Error(RB_TIPS_NO_URL)
  }
  const parsed = parseUrlPure(url)
  const appHostPath = parsed.protocol + '//' + parsed.host
  let appRoutePath = parsed.pathname + parsed.search + parsed.hash
  if (!appRoutePath.startsWith('/')) appRoutePath = '/' + appRoutePath
  // URL exposes the same host/hostname/protocol/port/origin/pathname/search/hash/href fields as HTMLAnchorElement with zero DOM allocation
  return { urlElement: parsed as unknown as HTMLAnchorElement, appHostPath, appRoutePath }
}

export function anchorElementGenerator(url: string): HTMLAnchorElement {
  const element = window.document.createElement('a')
  element.href = url
  element.href = element.href // hack ie
  return element
}

const FORBIDDEN_QUERY_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function parseQueryString(qS: string): Record<string, string> {
  const queryMap: Record<string, string> = {}
  if (!qS) return queryMap
  const normalized = qS.startsWith('?') ? qS.slice(1) : qS
  if (!normalized) return queryMap
  normalized.split('&').forEach((segment) => {
    if (!segment) return
    const eqIndex = segment.indexOf('=')
    const key = eqIndex === -1 ? segment : segment.slice(0, eqIndex)
    const value = eqIndex === -1 ? '' : segment.slice(eqIndex + 1)
    if (key && !FORBIDDEN_QUERY_KEYS.has(key)) {
      queryMap[key] = value
    }
  })
  return queryMap
}

export function stringifyQueryString(map: Record<string, string>): string {
  return Object.keys(map)
    .filter((key) => key && !FORBIDDEN_QUERY_KEYS.has(key) && map[key] !== undefined)
    .map((key) => (map[key] === '' ? `${key}=` : `${key}=${map[key]}`))
    .join('&')
}

export function getAnchorElementQueryMap(anchorElement: HTMLAnchorElement): Record<string, string> {
  return parseQueryString(anchorElement.search.replace(/^\?/, ''))
}

// Check whether current host query params contain a synced route for the given app id (pure URL parsing)
export function isMatchSyncQueryById(id: string): boolean {
  const parsed = parseUrlPure(window.location.href)
  const queryMap = parseQueryString(parsed.search)
  return hasOwn.call(queryMap, id)
}

// Patch element prototype src/href setters and setAttribute to rewrite relative URLs to absolute URLs
export function fixElementCtrSrcOrHref(
  iframeWindow: Window,
  elementCtr:
    | typeof HTMLImageElement
    | typeof HTMLAnchorElement
    | typeof HTMLSourceElement
    | typeof HTMLLinkElement
    | typeof HTMLScriptElement
    | typeof HTMLMediaElement,
  attr: PropertyKey
): void {
  if (!elementCtr?.prototype) return
  const attrName = String(attr).toLowerCase()
  // patch setAttribute
  const rawElementSetAttribute = iframeWindow.Element.prototype.setAttribute
  elementCtr.prototype.setAttribute = function (name: string, value: string): void {
    let targetValue = value
    if (String(name).toLowerCase() === attrName) {
      targetValue = getAbsolutePath(value, this.baseURI || '', true)
    }
    rawElementSetAttribute.call(this, name, targetValue)
  }
  // patch href/src get and set
  const rawDescriptor = Object.getOwnPropertyDescriptor(elementCtr.prototype, attr)
  if (!rawDescriptor || (!rawDescriptor.get && !rawDescriptor.set)) return
  const { enumerable, configurable, get, set } = rawDescriptor
  Object.defineProperty(elementCtr.prototype, attr, {
    enumerable,
    configurable,
    get: get
      ? function () {
          return get.call(this)
        }
      : undefined,
    set: set
      ? function (href) {
          set.call(this, getAbsolutePath(href, this.baseURI || '', true))
        }
      : undefined,
  })
}

export function getCurUrl(locationProxy: Object): string {
  const location = locationProxy as Location
  return location.protocol + '//' + location.host + location.pathname
}

export function getAbsolutePath(url: string, base: string, hash?: boolean): string {
  try {
    if (url) {
      if (hash && url.startsWith('#')) return url
      if (/^(?:data:|blob:|javascript:|mailto:|tel:|about:)/i.test(url)) return url
      return new URL(url, base).href
    }
    return url
  } catch {
    return url
  }
}

// Read and expand the synced route URL for an app id from host query params (pure URL parsing)
export function getSyncUrl(id: string, prefix: Record<string, string>): string {
  const parsed = parseUrlPure(window.location.href)
  const queryMap = parseQueryString(parsed.search)
  let syncUrl = ''
  try {
    syncUrl = window.decodeURIComponent(queryMap[id] || '')
  } catch {
    syncUrl = queryMap[id] || ''
  }
  const validShortPath = syncUrl.match(/^\{([^}]*)\}/)?.[1]
  if (prefix && validShortPath && prefix[validShortPath] !== undefined) {
    return syncUrl.replace(`{${validShortPath}}`, prefix[validShortPath])
  }
  return syncUrl
}

export function getContainer(container?: string | HTMLElement | null): HTMLElement | null {
  if (!container) return null
  return typeof container === 'string' ? (document.querySelector(container) as HTMLElement | null) : container
}

export function warn(msg: any, ...args: any[]): void {
  console?.warn(`[RB warn]: ${msg}`, ...args)
}

export function error(msg: any, ...args: any[]): void {
  console?.error(`[RB error]: ${msg}`, ...args)
}

export function getInlineCode(match: string) {
  const start = match.indexOf('>') + 1
  const end = match.lastIndexOf('<')
  return match.substring(start, end)
}

export function getDefaultPublicPath(entry?: object | string) {
  if (typeof entry === 'object') return '/'
  if (!entry) return ''
  try {
    const { origin, pathname } = new URL(entry, typeof location !== 'undefined' ? location.href : 'http://localhost/')
    const paths = pathname.split('/')
    paths.pop()
    return `${origin}${paths.join('/')}/`
  } catch (e) {
    console.warn(e)
    return ''
  }
}

// [f1, f2, f3, f4] => f4(f3(f2(f1)))
export function compose(fns: Array<Function | undefined>): (code: string, ...args: Array<any>) => string {
  return (code: string, ...args: Array<any>) => {
    return fns.reduce<string>((newCode, fn) => (isFunction(fn) ? fn(newCode, ...args) : newCode), code || '')
  }
}

export function nextTick<T>(fn: () => T): Promise<T> {
  return Promise.resolve().then(fn)
}

export function execHooks(plugins: Array<IPlugin> | null | undefined, hookName: keyof IPlugin, ...args: Array<any>): void {
  if (!plugins || plugins.length === 0) return
  for (let i = 0; i < plugins.length; i++) {
    const hook = plugins[i]?.[hookName]
    if (isFunction(hook)) {
      try {
        ;(hook as Function)(...args)
      } catch (e) {
        error(e)
      }
    }
  }
}

export function isScriptElement(element?: Node | HTMLElement | null): element is HTMLScriptElement {
  return (element as HTMLElement)?.tagName?.toUpperCase() === 'SCRIPT'
}

export function isStyleElement(element?: Node | HTMLElement | null): element is HTMLStyleElement {
  return (element as HTMLElement)?.tagName?.toUpperCase() === 'STYLE'
}

let AUTO_INCREMENT_COUNT = 1

export function setTagToScript(element: HTMLScriptElement, tag?: string): void {
  if (isScriptElement(element)) {
    const scriptTag = tag || String(AUTO_INCREMENT_COUNT++)
    element.setAttribute(RB_SCRIPT_ID, scriptTag)
  }
}

export function getTagFromScript(element: HTMLScriptElement): string | null {
  if (isScriptElement(element)) {
    return element.getAttribute(RB_SCRIPT_ID)
  }
  return null
}

export function getCleanPathname(url: string): string {
  try {
    return new URL(url, 'http://localhost/').pathname
  } catch {
    return url.split(/[?#]/)[0]
  }
}

export function normalizeCaptureOption(options?: boolean | AddEventListenerOptions | EventListenerOptions | null): boolean {
  if (typeof options === 'boolean') return options
  if (options && typeof options === 'object') return Boolean(options.capture)
  return false
}

export function mergeOptions(options: ICacheOptions, cacheOptions?: ICacheOptions | null) {
  const explicitUrl = options.url || cacheOptions?.url
  const assets = options.assets || cacheOptions?.assets
  const explicitHtml = options.html !== undefined ? options.html : cacheOptions?.html
  // In asset-only mode without an explicit url or html template, default to the built-in blank HTML shell instead of fetching host window.location.href
  const resolvedHtml =
    !explicitUrl && assets && assets.length > 0 && !explicitHtml ? true : explicitHtml

  let fallbackUrl = 'http://localhost/'
  if (typeof window !== 'undefined' && window.location?.href) {
    try {
      const parsed = new URL(window.location.href)
      fallbackUrl =
        parsed.origin !== 'null' ? `${parsed.origin}${parsed.pathname}` : window.location.href.split(/[?#]/)[0]
    } catch {
      fallbackUrl = window.location.href.split(/[?#]/)[0]
    }
  }

  return {
    name: options.name,
    el: options.el || cacheOptions?.el,
    assets,
    url: explicitUrl || fallbackUrl,
    html: resolvedHtml,
    exec: options.exec !== undefined ? options.exec : cacheOptions?.exec,
    replace: options.replace || cacheOptions?.replace,
    fetch: options.fetch || cacheOptions?.fetch,
    props: options.props || cacheOptions?.props,
    sync: options.sync !== undefined ? options.sync : cacheOptions?.sync,
    prefix: options.prefix || cacheOptions?.prefix,
    loading: options.loading || cacheOptions?.loading,
    attrs: options.attrs !== undefined ? options.attrs : cacheOptions?.attrs || {},
    fiber: options.fiber !== undefined ? options.fiber : cacheOptions?.fiber !== undefined ? cacheOptions?.fiber : true,
    alive: options.alive !== undefined ? options.alive : cacheOptions?.alive,
    degrade: options.degrade !== undefined ? options.degrade : cacheOptions?.degrade,
    shareStyleSheets:
      options.shareStyleSheets !== undefined ? options.shareStyleSheets : cacheOptions?.shareStyleSheets,
    plugins: options.plugins || cacheOptions?.plugins,
    lifecycles: {
      beforeLoad: options.beforeLoad || cacheOptions?.beforeLoad,
      beforeMount: options.beforeMount || cacheOptions?.beforeMount,
      afterMount: options.afterMount || cacheOptions?.afterMount,
      beforeUnmount: options.beforeUnmount || cacheOptions?.beforeUnmount,
      afterUnmount: options.afterUnmount || cacheOptions?.afterUnmount,
      activated: options.activated || cacheOptions?.activated,
      deactivated: options.deactivated || cacheOptions?.deactivated,
      loadError: options.loadError || cacheOptions?.loadError,
    },
  }
}

export function manualDispatchEvent(el: HTMLElement | Window | Document, eventName: string, detail?: any) {
  let event: CustomEvent
  if (typeof window !== 'undefined' && isFunction(window.CustomEvent)) {
    event = new CustomEvent(eventName, { detail })
  } else {
    event = document.createEvent('CustomEvent')
    event.initCustomEvent(eventName, true, false, detail)
  }
  el.dispatchEvent(event)
}

export function useFiber(fiber: boolean, fn: () => any, rIC: Function = ric) {
  fiber ? rIC(fn) : fn()
}
