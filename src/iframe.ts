import { Sandbox } from './sandbox'
import { ScriptObject } from './template'
import { renderElementToContainer } from './shadow'
import { syncUrlToWindow } from './sync'
import {
  fixElementCtrSrcOrHref,
  isConstructable,
  parseUrlPure,
  isMatchSyncQueryById,
  warn,
  error,
  execHooks,
  getCurUrl,
  getAbsolutePath,
  setAttrsToElement,
  setTagToScript,
  getTagFromScript,
  isFunction,
  normalizeCaptureOption,
} from './utils'
import {
  documentProxyProperties,
  rawAddEventListener,
  rawRemoveEventListener,
  rawDocumentQuerySelector,
  mainDocumentAddEventListenerEvents,
  mainAndAppAddEventListenerEvents,
  appDocumentAddEventListenerEvents,
  appDocumentOnEvents,
  appWindowAddEventListenerEvents,
  appWindowOnEvent,
  windowProxyProperties,
  windowRegWhiteList,
  rawWindowAddEventListener,
  rawWindowRemoveEventListener,
  APP_DOCUMENT_ADD_EVENT_SET,
  APP_DOCUMENT_ON_EVENT_SET,
  MAIN_DOCUMENT_ADD_EVENT_SET,
  MAIN_AND_APP_ADD_EVENT_SET,
  APP_WINDOW_ADD_EVENT_SET,
  APP_WINDOW_ON_EVENT_SET,
  WINDOW_PROXY_PROPERTIES_SET,
  COMBINED_WINDOW_WHITE_LIST_REG,
} from './common'
import type { IAppAddEventListenerOptions } from './common'
import { getScriptLoader } from './plugin'
import { RB_TIPS_SCRIPT_ERROR_REQUESTED, RB_DATA_FLAG, RB_SCRIPT_ID } from './constant'
import { ScriptObjectLoader } from './types'

function resolveWindowEventTarget(
  iframeWindow: Window,
  type: string,
  options?: boolean | IAppAddEventListenerOptions | null
): Window {
  const hasCustomTarget = Boolean(options && typeof options === 'object' && options.targetWindow)
  const isAppWinEvent = APP_WINDOW_ADD_EVENT_SET
    ? APP_WINDOW_ADD_EVENT_SET.has(type)
    : appWindowAddEventListenerEvents.includes(type)
  if (isAppWinEvent || hasCustomTarget) {
    return hasCustomTarget ? (options as IAppAddEventListenerOptions).targetWindow! : iframeWindow
  }
  return window.__SANDBOX_RAW_WINDOW__ || window
}

/**
 * When an event originates inside this sandbox's ShadowDOM and reaches a host-level window
 * listener (e.g. AntD v5 @rc-component/trigger's window.addEventListener('mousedown', fn, true)),
 * browsers retarget event.target to <render-box-root-x>, causing popup.contains(e.target) to
 * misclassify clicks inside the popup as outside clicks.
 * Wrap the event in a thin Proxy that restores composedPath()[0] for this sandbox only without
 * mutating the native Event seen by the host or sibling sandboxes.
 */
function unwrapShadowEventTarget<E extends Event>(ev: E, sandbox: Sandbox | undefined): E {
  const host = sandbox?.shadowRoot?.host
  if (!host || ev?.target !== host || typeof ev.composedPath !== 'function') {
    return ev
  }
  const path = ev.composedPath()
  const realTarget = path && path.length > 0 ? path[0] : ev.target
  if (!realTarget || realTarget === host) {
    return ev
  }
  return new Proxy(ev, {
    get(target, prop) {
      if (prop === 'target' || prop === 'srcElement') {
        return realTarget
      }
      const value = (target as any)[prop]
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

// Intercept window event listeners; keep routing and lifecycle events on the iframe window itself
function patchIframeEvents(iframeWindow: Window) {
  iframeWindow.__SANDBOX_EVENTLISTENER__ = iframeWindow.__SANDBOX_EVENTLISTENER__ || new Set()
  iframeWindow.addEventListener = function addEventListener<K extends keyof WindowEventMap>(
    type: K,
    listener: (this: Window, ev: WindowEventMap[K]) => any,
    options?: boolean | IAppAddEventListenerOptions
  ) {
    if (!listener) return
    execHooks(iframeWindow.__SANDBOX?.plugins, 'windowAddEventListenerHook', iframeWindow, type, listener, options)

    const targetWindow = resolveWindowEventTarget(iframeWindow, type, options)
    const capture = normalizeCaptureOption(options)

    let exists = false
    iframeWindow.__SANDBOX_EVENTLISTENER__.forEach((item) => {
      const itemTarget = item.targetWindow || resolveWindowEventTarget(iframeWindow, item.type, item.options)
      if (
        item.type === type &&
        item.listener === listener &&
        normalizeCaptureOption(item.options) === capture &&
        itemTarget === targetWindow
      ) {
        exists = true
      }
    })
    if (exists) return

    const needShadowUnwrap = targetWindow !== iframeWindow
    const boundListener: EventListenerOrEventListenerObject = needShadowUnwrap
      ? function (this: any, ev: Event) {
          const unwrapped = unwrapShadowEventTarget(ev, iframeWindow.__SANDBOX)
          if (isFunction(listener)) {
            return listener.call(iframeWindow, unwrapped as WindowEventMap[K])
          }
          return (listener as EventListenerObject).handleEvent?.(unwrapped)
        }
      : listener

    const record: any = { type, listener, options, targetWindow, boundListener }
    iframeWindow.__SANDBOX_EVENTLISTENER__.add(record)

    return rawWindowAddEventListener.call(targetWindow, type, boundListener, options)
  }

  iframeWindow.removeEventListener = function removeEventListener<K extends keyof WindowEventMap>(
    type: K,
    listener: (this: Window, ev: WindowEventMap[K]) => any,
    options?: boolean | IAppAddEventListenerOptions
  ) {
    if (!listener) return
    execHooks(iframeWindow.__SANDBOX?.plugins, 'windowRemoveEventListenerHook', iframeWindow, type, listener, options)

    const targetWindow = resolveWindowEventTarget(iframeWindow, type, options)
    const capture = normalizeCaptureOption(options)

    let actualListener: EventListenerOrEventListenerObject = listener
    iframeWindow.__SANDBOX_EVENTLISTENER__?.forEach((o: any) => {
      const itemTarget = o.targetWindow || resolveWindowEventTarget(iframeWindow, o.type, o.options)
      if (
        o.listener === listener &&
        o.type === type &&
        normalizeCaptureOption(o.options) === capture &&
        itemTarget === targetWindow
      ) {
        actualListener = o.boundListener || o.listener
        iframeWindow.__SANDBOX_EVENTLISTENER__.delete(o)
      }
    })

    return rawWindowRemoveEventListener.call(targetWindow, type, actualListener, options)
  }
}

function patchIframeVariables(iframeWindow: Window, sandbox: Sandbox, appHostPath: string): void {
  iframeWindow.__SANDBOX = sandbox
  iframeWindow.__SANDBOX_PUBLIC_PATH__ = appHostPath + '/'
  iframeWindow.$provide = sandbox.provide
  iframeWindow.__SANDBOX_RAW_WINDOW__ = iframeWindow
}

export function getEffectiveIframeLocation(iframeWindow: Window, mainHostPath: string): URL {
  const virtualHref = (iframeWindow as any).__SANDBOX_VIRTUAL_URL__
  const rawHref = virtualHref || iframeWindow.location?.href || ''
  try {
    if (rawHref && !rawHref.startsWith('about:')) {
      return new URL(rawHref, mainHostPath || 'http://localhost')
    }
  } catch {
    // fallback below
  }
  return new URL(mainHostPath || 'http://localhost')
}

/**
 * Patch iframe history.pushState and history.replaceState:
 * rewrite proxied app origins back to the host origin to avoid SecurityError,
 * and sync route updates to the host URL.
 */
function patchIframeHistory(iframeWindow: Window, appHostPath: string, mainHostPath: string): void {
  const history = iframeWindow.history
  const rawHistoryPushState = history.pushState
  const rawHistoryReplaceState = history.replaceState

  const rewriteHistoryUrl = (url?: string | URL | null) => {
    const ignoreFlag = url === undefined || url === null
    if (ignoreFlag) return { ignoreFlag: true, mainUrl: undefined }
    const rawUrl = String(url)
    const loc = getEffectiveIframeLocation(iframeWindow, mainHostPath)
    const baseUrl = mainHostPath + loc.pathname + loc.search + loc.hash
    const mainUrl = getAbsolutePath(rawUrl.replace(appHostPath, ''), baseUrl)
    return { ignoreFlag: false, mainUrl }
  }

  history.pushState = function (data: any, title: string, url?: string | URL | null): void {
    const { ignoreFlag, mainUrl } = rewriteHistoryUrl(url)
    try {
      rawHistoryPushState.call(history, data, title, ignoreFlag ? undefined : mainUrl)
      if (!ignoreFlag) delete (iframeWindow as any).__SANDBOX_VIRTUAL_URL__
    } catch {
      if (!ignoreFlag && mainUrl) (iframeWindow as any).__SANDBOX_VIRTUAL_URL__ = mainUrl
    }
    if (ignoreFlag) return
    updateBaseElement(iframeWindow, appHostPath, mainHostPath)
    syncUrlToWindow(iframeWindow)
  }
  history.replaceState = function (data: any, title: string, url?: string | URL | null): void {
    const { ignoreFlag, mainUrl } = rewriteHistoryUrl(url)
    try {
      rawHistoryReplaceState.call(history, data, title, ignoreFlag ? undefined : mainUrl)
      if (!ignoreFlag) delete (iframeWindow as any).__SANDBOX_VIRTUAL_URL__
    } catch {
      if (!ignoreFlag && mainUrl) (iframeWindow as any).__SANDBOX_VIRTUAL_URL__ = mainUrl
    }
    if (ignoreFlag) return
    updateBaseElement(iframeWindow, appHostPath, mainHostPath)
    syncUrlToWindow(iframeWindow)
  }
}

// Dynamically update the iframe <base> element href to match current sub-app route
function updateBaseElement(iframeWindow: Window, appHostPath: string, mainHostPath: string) {
  const loc = getEffectiveIframeLocation(iframeWindow, mainHostPath)
  const baseUrl = new URL(loc.pathname + loc.search + loc.hash, appHostPath)
  const baseElement = rawDocumentQuerySelector.call(iframeWindow.document, 'base')
  if (baseElement) baseElement.setAttribute('href', appHostPath + baseUrl.pathname)
}

/**
 * Wrap host Observer constructors (ResizeObserver / MutationObserver / IntersectionObserver)
 * using WeakRef (with Set fallback) to track live instances and auto-disconnect on destroy(),
 * preventing host observers from retaining sub-app callbacks (Detached Window leaks).
 */
function wrapHostObserver<T extends { disconnect: () => void }>(
  HostObserverCtor: new (...args: any[]) => T,
  disposers: Set<Function>
): new (...args: any[]) => T {
  const hasWeakRef = typeof WeakRef === 'function'
  const weakRefs = hasWeakRef ? new Set<WeakRef<T>>() : null
  const strongRefs = hasWeakRef ? null : new Set<T>()

  const cleanupAll = () => {
    if (weakRefs) {
      weakRefs.forEach((ref) => {
        try {
          ref.deref()?.disconnect()
        } catch {
          // ignore
        }
      })
      weakRefs.clear()
    }
    if (strongRefs) {
      strongRefs.forEach((obs) => {
        try {
          obs.disconnect()
        } catch {
          // ignore
        }
      })
      strongRefs.clear()
    }
  }
  disposers.add(cleanupAll)

  const WrappedObserver = function (this: any, ...args: any[]) {
    const instance = new HostObserverCtor(...args)
    if (weakRefs) {
      const ref = new WeakRef(instance)
      weakRefs.add(ref)
      const rawDisconnect = instance.disconnect
      instance.disconnect = function () {
        weakRefs.delete(ref)
        return rawDisconnect.call(instance)
      }
    } else if (strongRefs) {
      strongRefs.add(instance)
      const rawDisconnect = instance.disconnect
      instance.disconnect = function () {
        strongRefs.delete(instance)
        return rawDisconnect.call(instance)
      }
    }
    return instance
  } as unknown as new (...args: any[]) => T

  WrappedObserver.prototype = HostObserverCtor.prototype
  return WrappedObserver
}

/**
 * Wrap host window.matchMedia so disposers are registered lazily only when listeners
 * (addEventListener / addListener / onchange) are attached, removed immediately on detach,
 * and fully cleaned up on destroy() to prevent Detached Window leaks.
 */
function wrapHostMatchMedia(
  hostWindow: Window,
  disposers: Set<Function>
): (query: string) => MediaQueryList {
  return function wrappedMatchMedia(query: string): MediaQueryList {
    const rawMql = hostWindow.matchMedia(query)
    if (!rawMql || typeof Proxy === 'undefined') return rawMql

    const listeners: Array<{
      type: string
      listener: EventListenerOrEventListenerObject
      capture: boolean
      dispose: () => void
    }> = []
    const legacyListeners = new Map<Function, () => void>()
    let onChangeDispose: (() => void) | null = null

    const addEventListenerProxy = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions
    ): void {
      if (!listener) return
      rawMql.addEventListener(type, listener, options)
      const capture = normalizeCaptureOption(options)
      const exists = listeners.some(
        (item) => item.type === type && item.listener === listener && item.capture === capture
      )
      if (!exists) {
        const dispose = () => {
          try {
            rawMql.removeEventListener(type, listener, capture)
          } catch {
            // ignore
          }
          const idx = listeners.findIndex((item) => item.dispose === dispose)
          if (idx !== -1) listeners.splice(idx, 1)
        }
        listeners.push({ type, listener, capture, dispose })
        disposers.add(dispose)
      }
    }

    const removeEventListenerProxy = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions
    ): void {
      if (!listener) return
      rawMql.removeEventListener(type, listener, options)
      const capture = normalizeCaptureOption(options)
      const idx = listeners.findIndex(
        (item) => item.type === type && item.listener === listener && item.capture === capture
      )
      if (idx !== -1) {
        const [removed] = listeners.splice(idx, 1)
        disposers.delete(removed.dispose)
      }
    }

    const addListenerProxy = function (listener: ((this: MediaQueryList, ev: MediaQueryListEvent) => any) | null): void {
      if (!isFunction(listener)) return
      if (isFunction((rawMql as any).addListener)) {
        ;(rawMql as any).addListener(listener)
        if (!legacyListeners.has(listener)) {
          const dispose = () => {
            try {
              ;(rawMql as any).removeListener?.(listener)
            } catch {
              // ignore
            }
            legacyListeners.delete(listener)
          }
          legacyListeners.set(listener, dispose)
          disposers.add(dispose)
        }
      } else {
        addEventListenerProxy('change', listener as EventListener)
      }
    }

    const removeListenerProxy = function (
      listener: ((this: MediaQueryList, ev: MediaQueryListEvent) => any) | null
    ): void {
      if (!isFunction(listener)) return
      if (isFunction((rawMql as any).removeListener)) {
        ;(rawMql as any).removeListener(listener)
        const dispose = legacyListeners.get(listener)
        if (dispose) {
          legacyListeners.delete(listener)
          disposers.delete(dispose)
        }
      } else {
        removeEventListenerProxy('change', listener as EventListener)
      }
    }

    return new Proxy(rawMql, {
      get(target, prop) {
        if (prop === 'addEventListener') return addEventListenerProxy
        if (prop === 'removeEventListener') return removeEventListenerProxy
        if (prop === 'addListener') return addListenerProxy
        if (prop === 'removeListener') return removeListenerProxy
        const val = Reflect.get(target, prop, target)
        return isFunction(val) ? val.bind(target) : val
      },
      set(target, prop, value) {
        if (prop === 'onchange') {
          if (onChangeDispose) {
            disposers.delete(onChangeDispose)
            onChangeDispose = null
          }
          ;(target as any).onchange = value
          if (isFunction(value)) {
            onChangeDispose = () => {
              try {
                ;(target as any).onchange = null
              } catch {
                // ignore
              }
              onChangeDispose = null
            }
            disposers.add(onChangeDispose)
          }
          return true
        }
        return Reflect.set(target, prop, value, target)
      },
    })
  }
}

/**
 * Wrap the host window.visualViewport singleton:
 * 1. Track addEventListener / removeEventListener and auto-detach on destroy().
 * 2. Isolate onresize / onscroll / onscrollend in per-sandbox slots backed by addEventListener so
 *    sandboxes never clobber host/sibling handlers or leak Detached Windows.
 */
function createVisualViewportGetter(
  hostWindow: Window,
  iframeWindow: Window,
  disposers: Set<Function>
): () => VisualViewport | null | undefined {
  let cachedRawViewport: VisualViewport | null | undefined = null
  let cachedProxy: VisualViewport | null = null

  return function getManagedVisualViewport(): VisualViewport | null | undefined {
    const rawViewport = (hostWindow as any).visualViewport as VisualViewport | null | undefined
    if (!rawViewport || typeof Proxy === 'undefined') return rawViewport
    if (cachedRawViewport === rawViewport && cachedProxy) return cachedProxy

    const listeners: Array<{
      type: string
      listener: EventListenerOrEventListenerObject
      capture: boolean
      dispose: () => void
    }> = []
    const onSlotMap = new Map<string, { raw: any; dispose: () => void }>()

    const addEventListenerProxy = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions
    ): void {
      if (!listener) return
      rawViewport.addEventListener(type, listener, options)
      const capture = normalizeCaptureOption(options)
      const exists = listeners.some(
        (item) => item.type === type && item.listener === listener && item.capture === capture
      )
      if (!exists) {
        const dispose = () => {
          try {
            rawViewport.removeEventListener(type, listener, capture)
          } catch {
            // ignore
          }
          const idx = listeners.findIndex((item) => item.dispose === dispose)
          if (idx !== -1) listeners.splice(idx, 1)
        }
        listeners.push({ type, listener, capture, dispose })
        disposers.add(dispose)
      }
    }

    const removeEventListenerProxy = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions
    ): void {
      if (!listener) return
      rawViewport.removeEventListener(type, listener, options)
      const capture = normalizeCaptureOption(options)
      const idx = listeners.findIndex(
        (item) => item.type === type && item.listener === listener && item.capture === capture
      )
      if (idx !== -1) {
        const [removed] = listeners.splice(idx, 1)
        disposers.delete(removed.dispose)
      }
    }

    const cleanupCache = () => {
      onSlotMap.forEach((slot) => slot.dispose())
      onSlotMap.clear()
      cachedRawViewport = null
      cachedProxy = null
    }
    disposers.add(cleanupCache)

    cachedRawViewport = rawViewport
    cachedProxy = new Proxy(rawViewport, {
      get(target, prop) {
        if (prop === 'addEventListener') return addEventListenerProxy
        if (prop === 'removeEventListener') return removeEventListenerProxy
        if (typeof prop === 'string' && prop.startsWith('on')) {
          return onSlotMap.get(prop)?.raw ?? null
        }
        const val = Reflect.get(target, prop, target)
        return isFunction(val) ? val.bind(target) : val
      },
      set(target, prop, value) {
        if (typeof prop === 'string' && prop.startsWith('on')) {
          const prev = onSlotMap.get(prop)
          if (prev) {
            prev.dispose()
            disposers.delete(prev.dispose)
            onSlotMap.delete(prop)
          }
          if (isFunction(value)) {
            const eventType = prop.slice(2)
            const wrapped: EventListener = (ev: Event) => value.call(cachedProxy || target, ev)
            rawViewport.addEventListener(eventType, wrapped)
            const dispose = () => {
              try {
                rawViewport.removeEventListener(eventType, wrapped)
              } catch {
                // ignore
              }
            }
            disposers.add(dispose)
            onSlotMap.set(prop, { raw: value, dispose })
          }
          return true
        }
        return Reflect.set(target, prop, value, target)
      },
    })

    // Do not retain cache if iframeWindow is already destroyed
    if (!iframeWindow.__SANDBOX || iframeWindow.__SANDBOX.destroyed) {
      cleanupCache()
      return rawViewport
    }
    return cachedProxy
  }
}

let cachedHostWindowOnEvents: string[] | null = null
let cachedHostWindowRef: Window | null = null

function getCachedHostWindowOnEvents(hostWindow: Window): string[] {
  if (cachedHostWindowOnEvents && cachedHostWindowRef === hostWindow) {
    return cachedHostWindowOnEvents
  }
  const isAppOnEvt = (e: string) =>
    APP_WINDOW_ON_EVENT_SET ? APP_WINDOW_ON_EVENT_SET.has(e) : appWindowOnEvent.includes(e)
  cachedHostWindowRef = hostWindow
  cachedHostWindowOnEvents = Object.getOwnPropertyNames(hostWindow).filter((p) => p.startsWith('on') && !isAppOnEvt(p))
  return cachedHostWindowOnEvents
}

function patchWindowEffect(iframeWindow: Window): void {
  iframeWindow.__SANDBOX_DISPOSER__ = iframeWindow.__SANDBOX_DISPOSER__ || new Set()
  const hostWindow = window.__SANDBOX_RAW_WINDOW__ || window
  const disposers = iframeWindow.__SANDBOX_DISPOSER__

  // 1. Manage requestAnimationFrame / cancelAnimationFrame and cancel pending frames on destroy
  if (isFunction(hostWindow.requestAnimationFrame)) {
    const activeRafIds = new Set<number>()
    disposers.add(() => {
      activeRafIds.forEach((id) => {
        try {
          hostWindow.cancelAnimationFrame(id)
        } catch {
          // ignore
        }
      })
      activeRafIds.clear()
    })

    iframeWindow.requestAnimationFrame = function (callback: FrameRequestCallback): number {
      const id = hostWindow.requestAnimationFrame((time) => {
        activeRafIds.delete(id)
        if (!iframeWindow.__SANDBOX || iframeWindow.__SANDBOX.destroyed) return
        callback(time)
      })
      activeRafIds.add(id)
      return id
    }

    iframeWindow.cancelAnimationFrame = function (id: number): void {
      activeRafIds.delete(id)
      return hostWindow.cancelAnimationFrame(id)
    }
  }

  // 2. Manage ResizeObserver / MutationObserver / IntersectionObserver and auto-disconnect on destroy
  ;(['ResizeObserver', 'MutationObserver', 'IntersectionObserver'] as const).forEach((obsKey) => {
    if (isFunction(hostWindow[obsKey])) {
      try {
        ;(iframeWindow as any)[obsKey] = wrapHostObserver(hostWindow[obsKey] as any, disposers)
      } catch (e: any) {
        warn(e?.message)
      }
    }
  })

  // 2.1 Manage matchMedia and auto-detach addEventListener / addListener / onchange on destroy
  if (isFunction(hostWindow.matchMedia)) {
    try {
      ;(iframeWindow as any).matchMedia = wrapHostMatchMedia(hostWindow, disposers)
    } catch (e: any) {
      warn(e?.message)
    }
  }

  // 2.2 Manage visualViewport listeners and isolate onresize / onscroll per sandbox
  try {
    Object.defineProperty(iframeWindow, 'visualViewport', {
      enumerable: true,
      configurable: true,
      get: createVisualViewportGetter(hostWindow, iframeWindow, disposers),
    })
  } catch (e: any) {
    warn(e?.message)
  }

  // 2.5 Bridge cross-realm DOM/Event instanceof checks so host-dispatched events pass instanceof inside sub-apps
  const rawHasInstance = Function.prototype[Symbol.hasInstance]
  const crossRealmCtors = [
    'Event',
    'UIEvent',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
    'FocusEvent',
    'WheelEvent',
    'TouchEvent',
    'CustomEvent',
    'Node',
    'Element',
    'HTMLElement',
    'SVGElement',
  ]
  crossRealmCtors.forEach((ctorName) => {
    const iframeCtor = (iframeWindow as any)[ctorName]
    const hostCtor = (hostWindow as any)[ctorName]
    if (isFunction(iframeCtor) && isFunction(hostCtor) && iframeCtor !== hostCtor) {
      try {
        Object.defineProperty(iframeCtor, Symbol.hasInstance, {
          configurable: true,
          value: (instance: any) =>
            Boolean(rawHasInstance.call(iframeCtor, instance) || rawHasInstance.call(hostCtor, instance)),
        })
      } catch {
        // ignore non-configurable environments
      }
    }
  })

  // Forward whitelisted host window properties
  function processWindowProperty(key: string): boolean {
    if (
      key === 'requestAnimationFrame' ||
      key === 'cancelAnimationFrame' ||
      key === 'ResizeObserver' ||
      key === 'MutationObserver' ||
      key === 'IntersectionObserver' ||
      key === 'matchMedia' ||
      key === 'visualViewport'
    ) {
      return true
    }
    const ownDesc = Object.getOwnPropertyDescriptor(iframeWindow, key)
    if (ownDesc && ownDesc.configurable === false && !ownDesc.writable && !ownDesc.set) {
      return false
    }
    const hostVal = (hostWindow as any)[key]
    try {
      if (isFunction(hostVal) && !isConstructable(hostVal)) {
        ;(iframeWindow as any)[key] = hostVal.bind(hostWindow)
      } else if (isFunction(hostVal)) {
        ;(iframeWindow as any)[key] = hostVal
      } else {
        // Expose dynamic viewport/scroll getters (innerWidth, innerHeight, scrollX, scrollY, screen, etc.) so resize/scroll updates stay live
        Object.defineProperty(iframeWindow, key, {
          enumerable: true,
          configurable: true,
          get: () => (hostWindow as any)[key],
        })
      }
      return true
    } catch (e: any) {
      warn(e?.message)
      return false
    }
  }

  const isWinProxyProp = (k: string) =>
    WINDOW_PROXY_PROPERTIES_SET ? WINDOW_PROXY_PROPERTIES_SET.has(k) : windowProxyProperties.includes(k)

  Object.getOwnPropertyNames(iframeWindow).forEach((key) => {
    if (key === 'getSelection') {
      Object.defineProperty(iframeWindow, key, {
        configurable: true,
        get: () => (iframeWindow.document as any)[key],
      })
      return
    }
    if (isWinProxyProp(key)) {
      processWindowProperty(key)
      return
    }
    if (COMBINED_WINDOW_WHITE_LIST_REG) {
      if (COMBINED_WINDOW_WHITE_LIST_REG.test(key) && key in hostWindow) {
        processWindowProperty(key)
      }
    } else {
      windowRegWhiteList.some((reg) => {
        if (reg.test(key) && key in hostWindow) {
          return processWindowProperty(key)
        }
        return false
      })
    }
  })

  // 3. Isolate window.onXXX in per-sandbox slots backed by addEventListener to avoid host clobbering and Detached Window leaks
  const windowOnEvents = getCachedHostWindowOnEvents(hostWindow)

  const onEventSlotMap = new Map<string, { raw: any; wrapped: EventListener; dispose: () => void }>()
  disposers.add(() => {
    onEventSlotMap.forEach((slot) => slot.dispose())
    onEventSlotMap.clear()
  })

  windowOnEvents.forEach((propName) => {
    const descriptor = Object.getOwnPropertyDescriptor(iframeWindow, propName) || {
      enumerable: true,
      writable: true,
    }
    if (descriptor.configurable === false) return
    const eventType = propName.slice(2)
    try {
      Object.defineProperty(iframeWindow, propName, {
        enumerable: descriptor.enumerable,
        configurable: true,
        get: () => onEventSlotMap.get(propName)?.raw ?? null,
        set:
          descriptor.writable || descriptor.set
            ? (handler) => {
                const prev = onEventSlotMap.get(propName)
                if (prev) {
                  prev.dispose()
                  disposers.delete(prev.dispose)
                  onEventSlotMap.delete(propName)
                }
                if (isFunction(handler)) {
                  const wrapped: EventListener = (ev: Event) => handler.call(iframeWindow, ev)
                  rawWindowAddEventListener.call(hostWindow, eventType, wrapped)
                  const dispose = () => {
                    rawWindowRemoveEventListener.call(hostWindow, eventType, wrapped)
                  }
                  disposers.add(dispose)
                  onEventSlotMap.set(propName, { raw: handler, wrapped, dispose })
                }
              }
            : undefined,
      })
    } catch (e: any) {
      warn(e?.message)
    }
  })

  execHooks(iframeWindow.__SANDBOX.plugins, 'windowPropertyOverride', iframeWindow)
}

// Record element event listeners for degrade mode recovery
function recordEventListeners(iframeWindow: Window) {
  const sandbox = iframeWindow.__SANDBOX
  iframeWindow.Node.prototype.addEventListener = function (
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ): void {
    if (!handler || !sandbox?.elementEventCacheMap) {
      return rawAddEventListener.call(this, type, handler, options)
    }
    const capture = normalizeCaptureOption(options)
    const elementListenerList = sandbox.elementEventCacheMap.get(this)
    if (elementListenerList) {
      if (
        !elementListenerList.find(
          (listener) =>
            listener.type === type &&
            listener.handler === handler &&
            normalizeCaptureOption(listener.options) === capture
        )
      ) {
        elementListenerList.push({ type, handler, options })
      }
    } else {
      sandbox.elementEventCacheMap.set(this, [{ type, handler, options }])
    }
    return rawAddEventListener.call(this, type, handler, options)
  }

  iframeWindow.Node.prototype.removeEventListener = function (
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions
  ): void {
    if (handler && sandbox?.elementEventCacheMap) {
      const capture = normalizeCaptureOption(options)
      const elementListenerList = sandbox.elementEventCacheMap.get(this)
      if (elementListenerList) {
        const index = elementListenerList.findIndex(
          (ele) =>
            ele.type === type && ele.handler === handler && normalizeCaptureOption(ele.options) === capture
        )
        if (index !== -1) {
          elementListenerList.splice(index, 1)
        }
        if (!elementListenerList.length) {
          sandbox.elementEventCacheMap.delete(this)
        }
      }
    }
    return rawRemoveEventListener.call(this, type, handler, options)
  }
}

// Restore recorded element event listeners after remount
export function recoverEventListeners(rootElement: Element, iframeWindow: Window) {
  const sandbox = iframeWindow.__SANDBOX
  const elementEventCacheMap: WeakMap<
    Node,
    Array<{
      type: string
      handler: EventListenerOrEventListenerObject
      options: any
    }>
  > = new WeakMap()
  const ElementIterator = document.createTreeWalker(rootElement, NodeFilter.SHOW_ELEMENT, null, false)
  let nextElement: Node | null = ElementIterator.currentNode
  while (nextElement) {
    const elementListenerList = sandbox.elementEventCacheMap.get(nextElement)
    if (elementListenerList?.length) {
      elementEventCacheMap.set(nextElement, elementListenerList)
      elementListenerList.forEach((listener) => {
        nextElement!.addEventListener(listener.type, listener.handler, listener.options)
      })
    }
    nextElement = ElementIterator.nextNode()
  }
  sandbox.elementEventCacheMap = elementEventCacheMap
}

// Restore recorded root document event listeners after remount
export function recoverDocumentListeners(oldRootElement: Element, newRootElement: Element, iframeWindow: Window) {
  const sandbox = iframeWindow.__SANDBOX
  const elementEventCacheMap: WeakMap<
    Node,
    Array<{
      type: string
      handler: EventListenerOrEventListenerObject
      options: any
    }>
  > = new WeakMap()
  const elementListenerList = sandbox.elementEventCacheMap.get(oldRootElement)
  if (elementListenerList?.length) {
    elementEventCacheMap.set(newRootElement, elementListenerList)
    elementListenerList.forEach((listener) => {
      newRootElement.addEventListener(listener.type, listener.handler, listener.options)
    })
  }
  sandbox.elementEventCacheMap = elementEventCacheMap
}

// Fix Vue event handling when e.timeStamp < attachedTimestamp without allocating new Events or retaining iframeWindow
export function patchEventTimeStamp(targetWindow: Window, iframeWindow: Window) {
  const rawDesc = Object.getOwnPropertyDescriptor(targetWindow.Event.prototype, 'timeStamp')
  const targetOrigin = targetWindow.performance?.timeOrigin
  const iframeOrigin = iframeWindow.performance?.timeOrigin
  const offset =
    typeof targetOrigin === 'number' && typeof iframeOrigin === 'number' ? targetOrigin - iframeOrigin : 0

  Object.defineProperty(targetWindow.Event.prototype, 'timeStamp', {
    configurable: true,
    get: function () {
      if (rawDesc?.get) {
        return rawDesc.get.call(this) + offset
      }
      return targetWindow.performance?.now?.() ?? Date.now()
    },
  })
}

interface IDocListenerRecord {
  callback: EventListenerOrEventListenerObject
  hostCallback?: EventListener
  shadowCallback?: EventListener
  options?: boolean | AddEventListenerOptions
  dispose?: () => void
}

function patchDocumentEffect(iframeWindow: Window): void {
  iframeWindow.__SANDBOX_DISPOSER__ = iframeWindow.__SANDBOX_DISPOSER__ || new Set()
  iframeWindow.__SANDBOX_UNMOUNT_DISPOSER__ = iframeWindow.__SANDBOX_UNMOUNT_DISPOSER__ || new Set()
  const disposers = iframeWindow.__SANDBOX_DISPOSER__
  const unmountDisposers = iframeWindow.__SANDBOX_UNMOUNT_DISPOSER__
  const sandbox = iframeWindow.__SANDBOX

  /**
   * Intercept document.addEventListener and removeEventListener:
   * 1. Index records by (handler, type, capture) so removeEventListener deletes disposers immediately.
   * 2. Deduplicate mainAndAppAddEventListenerEvents (e.g. keydown/keyup) via WeakSet<Event> to prevent double-firing.
   * 3. Track unmount disposers in __SANDBOX_UNMOUNT_DISPOSER__ for non-alive cleanup.
   */
  const handlerRecordMap = new WeakMap<EventListenerOrEventListenerObject, Map<string, IDocListenerRecord>>()

  const getListenerKey = (type: string, options?: boolean | EventListenerOptions | null) =>
    `${type}:${normalizeCaptureOption(options) ? '1' : '0'}`

  iframeWindow.Document.prototype.addEventListener = function (
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ): void {
    if (!handler || !iframeWindow.__SANDBOX || iframeWindow.__SANDBOX.destroyed) return
    let typeMap = handlerRecordMap.get(handler)
    if (!typeMap) {
      typeMap = new Map<string, IDocListenerRecord>()
      handlerRecordMap.set(handler, typeMap)
    }
    const key = getListenerKey(type, options)
    if (typeMap.has(key)) return

    const callback: EventListenerOrEventListenerObject = isFunction(handler) ? handler.bind(this) : handler
    execHooks(iframeWindow.__SANDBOX.plugins, 'documentAddEventListenerHook', iframeWindow, type, callback, options)

    const isAppDocEvt = APP_DOCUMENT_ADD_EVENT_SET
      ? APP_DOCUMENT_ADD_EVENT_SET.has(type)
      : appDocumentAddEventListenerEvents.includes(type)
    if (isAppDocEvt) {
      typeMap.set(key, { callback, options })
      return rawAddEventListener.call(this, type, callback, options)
    }

    if (sandbox.degrade) {
      typeMap.set(key, { callback, options })
      sandbox.document?.addEventListener(type, callback, options)
      return
    }

    const isMainDocEvt = MAIN_DOCUMENT_ADD_EVENT_SET
      ? MAIN_DOCUMENT_ADD_EVENT_SET.has(type)
      : mainDocumentAddEventListenerEvents.includes(type)
    if (isMainDocEvt) {
      const hostCallback: EventListener = (ev: Event) => {
        if (!sandbox.activeFlag) return
        if (isFunction(callback)) callback(ev)
        else callback.handleEvent?.(ev)
      }
      const dispose = () => {
        window.document.removeEventListener(type, hostCallback, options)
        typeMap?.delete(key)
        disposers.delete(dispose)
        unmountDisposers.delete(dispose)
      }
      disposers.add(dispose)
      unmountDisposers.add(dispose)
      typeMap.set(key, { callback, hostCallback, options, dispose })
      window.document.addEventListener(type, hostCallback, options)
      return
    }

    const isMainAndAppEvt = MAIN_AND_APP_ADD_EVENT_SET
      ? MAIN_AND_APP_ADD_EVENT_SET.has(type)
      : mainAndAppAddEventListenerEvents.includes(type)
    if (isMainAndAppEvt) {
      const seenEvents = new WeakSet<Event>()
      const invokeOnce = (ev: Event) => {
        if (seenEvents.has(ev)) return
        seenEvents.add(ev)
        if (isFunction(callback)) callback(ev)
        else callback.handleEvent?.(ev)
      }
      const shadowCallback: EventListener = (ev: Event) => invokeOnce(ev)
      const currentShadowRoot = sandbox.shadowRoot
      const hostCallback: EventListener = (ev: Event) => {
        if (!sandbox.activeFlag) return
        // Let shadowCallback handle events originating inside this sandbox's ShadowDOM to preserve capture/bubble order, target, and stopPropagation semantics
        if (currentShadowRoot && typeof ev.composedPath === 'function' && ev.composedPath().includes(currentShadowRoot)) {
          return
        }
        invokeOnce(ev)
      }
      const dispose = () => {
        window.document.removeEventListener(type, hostCallback, options)
        currentShadowRoot?.removeEventListener(type, shadowCallback, options)
        typeMap?.delete(key)
        disposers.delete(dispose)
        unmountDisposers.delete(dispose)
      }
      disposers.add(dispose)
      unmountDisposers.add(dispose)
      typeMap.set(key, { callback, hostCallback, shadowCallback, options, dispose })
      currentShadowRoot?.addEventListener(type, shadowCallback, options)
      window.document.addEventListener(type, hostCallback, options)
      return
    }

    const currentShadowRoot = sandbox.shadowRoot
    const dispose = () => {
      currentShadowRoot?.removeEventListener(type, callback, options)
      typeMap?.delete(key)
      disposers.delete(dispose)
      unmountDisposers.delete(dispose)
    }
    disposers.add(dispose)
    unmountDisposers.add(dispose)
    typeMap.set(key, { callback, options, dispose })
    currentShadowRoot?.addEventListener(type, callback, options)
  }

  iframeWindow.Document.prototype.removeEventListener = function (
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ): void {
    if (!handler) return
    const typeMap = handlerRecordMap.get(handler)
    const key = getListenerKey(type, options)
    const record = typeMap?.get(key)
    if (!record) return

    typeMap!.delete(key)
    execHooks(
      iframeWindow.__SANDBOX?.plugins,
      'documentRemoveEventListenerHook',
      iframeWindow,
      type,
      record.callback,
      options
    )

    if (record.dispose) {
      record.dispose()
      return
    }

    const isAppDocEvt = APP_DOCUMENT_ADD_EVENT_SET
      ? APP_DOCUMENT_ADD_EVENT_SET.has(type)
      : appDocumentAddEventListenerEvents.includes(type)
    if (isAppDocEvt) {
      return rawRemoveEventListener.call(this, type, record.callback, options)
    }
    if (sandbox.degrade) {
      sandbox.document?.removeEventListener(type, record.callback, options)
    }
  }

  // Forward shared Document/HTMLElement onXXX handlers (e.g. onclick) with null-safe guards
  const elementOnEventsSet = new Set(
    Object.keys(iframeWindow.HTMLElement.prototype).filter((ele) => ele.startsWith('on'))
  )
  const isAppDocOnEvt = (e: string) =>
    APP_DOCUMENT_ON_EVENT_SET ? APP_DOCUMENT_ON_EVENT_SET.has(e) : appDocumentOnEvents.includes(e)
  const sharedDocOnEvents = Object.keys(iframeWindow.Document.prototype).filter(
    (ele) => ele.startsWith('on') && !isAppDocOnEvt(ele) && elementOnEventsSet.has(ele)
  )

  sharedDocOnEvents.forEach((e) => {
      const descriptor = Object.getOwnPropertyDescriptor(iframeWindow.Document.prototype, e) || {
        enumerable: true,
        writable: true,
      }
      if (descriptor.configurable === false) return
      try {
        Object.defineProperty(iframeWindow.Document.prototype, e, {
          enumerable: descriptor.enumerable,
          configurable: true,
          get: () =>
            sandbox.degrade ? (sandbox.document as any)?.[e] ?? null : (sandbox.shadowRoot?.firstElementChild as any)?.[e] ?? null,
          set:
            descriptor.writable || descriptor.set
              ? (handler) => {
                  const val = isFunction(handler) ? handler.bind(iframeWindow.document) : handler
                  if (sandbox.degrade) {
                    if (sandbox.document) (sandbox.document as any)[e] = val
                  } else if (sandbox.shadowRoot?.firstElementChild) {
                    ;(sandbox.shadowRoot.firstElementChild as any)[e] = val
                  }
                }
              : undefined,
        })
      } catch (err: any) {
        warn(err?.message)
      }
    })

  // Forward document property getters to documentProxy
  const {
    ownerProperties,
    modifyProperties,
    shadowProperties,
    shadowMethods,
    documentProperties,
    documentMethods,
    documentEvents,
  } = documentProxyProperties

  modifyProperties.concat(shadowProperties, shadowMethods, documentProperties, documentMethods).forEach((propKey) => {
    const rawDescriptor = Object.getOwnPropertyDescriptor(iframeWindow.Document.prototype, propKey)
    const descriptor = rawDescriptor || {
      enumerable: true,
      writable: true,
    }
    if (descriptor.configurable === false) return
    try {
      Object.defineProperty(iframeWindow.Document.prototype, propKey, {
        enumerable: descriptor.enumerable,
        configurable: true,
        get: function () {
          if (sandbox.documentProxy) {
            return (sandbox.documentProxy as any)[propKey]
          }
          if (rawDescriptor?.get) {
            return rawDescriptor.get.call(this)
          }
          return rawDescriptor?.value
        },
        set: undefined,
      })
    } catch (err: any) {
      warn(err?.message)
    }
  })

  // Isolate host document-only handlers (e.g. onvisibilitychange) in per-sandbox slots + disposers to prevent Detached Window leaks
  const docEventSlotMap = new Map<string, { raw: any; dispose: () => void }>()
  disposers.add(() => {
    docEventSlotMap.forEach((slot) => slot.dispose())
    docEventSlotMap.clear()
  })

  documentEvents.forEach((propKey) => {
    const descriptor = Object.getOwnPropertyDescriptor(iframeWindow.Document.prototype, propKey) || {
      enumerable: true,
      writable: true,
    }
    if (descriptor.configurable === false) return
    const eventType = propKey.slice(2)
    try {
      Object.defineProperty(iframeWindow.Document.prototype, propKey, {
        enumerable: descriptor.enumerable,
        configurable: true,
        get: () => docEventSlotMap.get(propKey)?.raw ?? null,
        set:
          descriptor.writable || descriptor.set
            ? (handler) => {
                const prev = docEventSlotMap.get(propKey)
                if (prev) {
                  prev.dispose()
                  disposers.delete(prev.dispose)
                  docEventSlotMap.delete(propKey)
                }
                if (isFunction(handler)) {
                  const targetDoc = sandbox.degrade ? sandbox.document : window.document
                  if (!targetDoc) return
                  const wrapped: EventListener = (ev: Event) => handler.call(iframeWindow.document, ev)
                  targetDoc.addEventListener(eventType, wrapped)
                  const dispose = () => {
                    targetDoc.removeEventListener(eventType, wrapped)
                  }
                  disposers.add(dispose)
                  docEventSlotMap.set(propKey, { raw: handler, dispose })
                }
              }
            : undefined,
      })
    } catch (err: any) {
      warn(err?.message)
    }
  })

  // process owner property
  ownerProperties.forEach((propKey) => {
    Object.defineProperty(iframeWindow.document, propKey, {
      enumerable: true,
      configurable: true,
      get: () => (sandbox.documentProxy as any)?.[propKey],
      set: undefined,
    })
  })

  // Bridge Constructable Stylesheets (document.adoptedStyleSheets <-> shadowRoot.adoptedStyleSheets, preserving shared sheets)
  try {
    Object.defineProperty(iframeWindow.Document.prototype, 'adoptedStyleSheets', {
      enumerable: true,
      configurable: true,
      get: () =>
        sandbox.degrade
          ? (sandbox.document as any)?.adoptedStyleSheets ?? []
          : (sandbox.shadowRoot as any)?.adoptedStyleSheets ?? [],
      set: (sheets: CSSStyleSheet[]) => {
        if (sandbox.degrade) {
          if (sandbox.document) (sandbox.document as any).adoptedStyleSheets = sheets
        } else if (sandbox.shadowRoot) {
          const baseShared = sandbox.sharedAdoptedSheets || []
          const incoming = Array.isArray(sheets) ? sheets : []
          const merged = baseShared.length
            ? baseShared.concat(incoming.filter((s) => !baseShared.includes(s)))
            : incoming
          ;(sandbox.shadowRoot as any).adoptedStyleSheets = merged
        }
      },
    })
  } catch (err: any) {
    warn(err?.message)
  }

  execHooks(iframeWindow.__SANDBOX.plugins, 'documentPropertyOverride', iframeWindow)
}

/**
 * patch Node effect：
 * 1. Define ownerDocument and baseURI once on iframeWindow.Node.prototype (O(1) space, eliminating per-node closures and V8 dictionary-mode deopts).
 * 2. Patch getRootNode, appendChild, insertBefore, replaceChild, and cloneNode.
 */
function patchNodeEffect(iframeWindow: Window): void {
  const rawGetRootNode = iframeWindow.Node.prototype.getRootNode
  const rawNodeAppendChild = iframeWindow.Node.prototype.appendChild
  const rawNodeInsertBefore = iframeWindow.Node.prototype.insertBefore
  const rawNodeReplaceChild = iframeWindow.Node.prototype.replaceChild
  const rawNodeCloneNode = iframeWindow.Node.prototype.cloneNode

  const getBaseURI = () => {
    const locationProxy = iframeWindow?.__SANDBOX?.locationProxy as Location | undefined
    if (!locationProxy) return ''
    return locationProxy.protocol + '//' + locationProxy.host + locationProxy.pathname
  }

  const getOwnerDocument = function (this: Node) {
    return this === iframeWindow?.document ? null : (iframeWindow?.document ?? null)
  }

  try {
    Object.defineProperties(iframeWindow.Node.prototype, {
      baseURI: {
        configurable: true,
        get: getBaseURI,
      },
      ownerDocument: {
        configurable: true,
        get: getOwnerDocument,
      },
      _rbProtoPatched: {
        configurable: true,
        value: iframeWindow,
      },
    })
  } catch {
    // ignore if non-configurable in exotic environments
  }

  // Pre-allocate shared descriptors for cross-realm nodes (such as host-created ShadowRoot) to avoid per-call closures
  ;(iframeWindow as any).__SANDBOX_SHARED_NODE_DESCRIPTORS__ = {
    baseURI: {
      configurable: true,
      get: getBaseURI,
      set: undefined,
    },
    ownerDocument: {
      configurable: true,
      get: () => iframeWindow?.document ?? null,
    },
    _hasPatch: {
      configurable: true,
      value: true,
    },
  } as PropertyDescriptorMap

  iframeWindow.Node.prototype.getRootNode = function (options?: GetRootNodeOptions): Node {
    const rootNode = rawGetRootNode.call(this, options)
    if (rootNode === iframeWindow.__SANDBOX?.shadowRoot) return iframeWindow.document
    return rootNode
  }
  iframeWindow.Node.prototype.appendChild = function <T extends Node>(node: T): T {
    const res = rawNodeAppendChild.call(this, node)
    patchElementEffect(node, iframeWindow)
    return res
  }
  iframeWindow.Node.prototype.insertBefore = function <T extends Node>(node: T, child: Node | null): T {
    const res = rawNodeInsertBefore.call(this, node, child)
    patchElementEffect(node, iframeWindow)
    return res
  }
  iframeWindow.Node.prototype.replaceChild = function <T extends Node>(node: Node, child: T): T {
    const res = rawNodeReplaceChild.call(this, node, child)
    patchElementEffect(node, iframeWindow)
    return res
  }
  iframeWindow.Node.prototype.cloneNode = function (deep?: boolean): Node {
    const cloned = rawNodeCloneNode.call(this, deep)
    patchElementAndDescendants(cloned, iframeWindow)
    return cloned
  }
}

export function patchElementAndDescendants(root: Node, iframeWindow: Window): void {
  if (!root) return
  patchElementEffect(root, iframeWindow)
  if (root.childNodes && root.childNodes.length > 0) {
    for (let i = 0; i < root.childNodes.length; i++) {
      patchElementAndDescendants(root.childNodes[i], iframeWindow)
    }
  }
}

// Patch media/link/script/image prototypes to resolve relative URLs
function patchRelativeUrlEffect(iframeWindow: Window): void {
  fixElementCtrSrcOrHref(iframeWindow, iframeWindow.HTMLImageElement, 'src')
  fixElementCtrSrcOrHref(iframeWindow, iframeWindow.HTMLAnchorElement, 'href')
  fixElementCtrSrcOrHref(iframeWindow, iframeWindow.HTMLSourceElement, 'src')
  fixElementCtrSrcOrHref(iframeWindow, iframeWindow.HTMLLinkElement, 'href')
  fixElementCtrSrcOrHref(iframeWindow, iframeWindow.HTMLScriptElement, 'src')
  fixElementCtrSrcOrHref(iframeWindow, iframeWindow.HTMLMediaElement, 'src')
}

// Initialize iframe <base> element using pure URL parsing (zero temporary <a> allocation)
function initBaseElement(iframeWindow: Window, url: string): void {
  const iframeDocument = iframeWindow.document
  const baseElement = iframeDocument.createElement('base')
  const iframeUrl = parseUrlPure(iframeWindow.location.href)
  const appUrl = parseUrlPure(url)
  baseElement.setAttribute('href', appUrl.protocol + '//' + appUrl.host + iframeUrl.pathname)
  iframeDocument.head.appendChild(baseElement)
}

// Initialize blank iframe DOM shell and document.head/body bindings
function initIframeDOM(
  iframeWindow: Window,
  sandbox: Sandbox,
  extra: {
    mainHostPath: string
    appHostPath: string
  }
): void {
  const iframeDocument = iframeWindow.document
  const newDoc = window.document.implementation.createHTMLDocument('')
  const newDocumentElement = iframeDocument.importNode(newDoc.documentElement, true)

  iframeDocument.documentElement
    ? iframeDocument.replaceChild(newDocumentElement, iframeDocument.documentElement)
    : iframeDocument.appendChild(newDocumentElement)

  iframeWindow.__SANDBOX_RAW_DOCUMENT_HEAD__ = iframeDocument.head
  iframeWindow.__SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR__ = iframeWindow.Document.prototype.querySelector
  iframeWindow.__SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR_ALL__ = iframeWindow.Document.prototype.querySelectorAll
  iframeWindow.__SANDBOX_RAW_DOCUMENT_CREATE_ELEMENT__ = iframeWindow.Document.prototype.createElement
  iframeWindow.__SANDBOX_RAW_DOCUMENT_CREATE_TEXT_NODE__ = iframeWindow.Document.prototype.createTextNode

  initBaseElement(iframeWindow, sandbox.url)
  patchIframeHistory(iframeWindow, extra.appHostPath, extra.mainHostPath)
  patchIframeEvents(iframeWindow)
  if (sandbox.degrade) recordEventListeners(iframeWindow)
  syncIframeUrlToWindow(iframeWindow)

  patchWindowEffect(iframeWindow)
  patchDocumentEffect(iframeWindow)
  patchNodeEffect(iframeWindow)
  patchRelativeUrlEffect(iframeWindow)
}

export function hasPatchElementPluginHook(plugins?: Array<{ patchElementHook?: Function }> | null): boolean {
  if (!plugins || plugins.length === 0) return false
  for (let i = 0; i < plugins.length; i++) {
    if (isFunction(plugins[i]?.patchElementHook)) return true
  }
  return false
}

export function patchElementEffect(element: HTMLElement | Node | ShadowRoot, iframeWindow: Window): void {
  if (!element || element._hasPatch) return
  const plugins = iframeWindow?.__SANDBOX?.plugins

  // Fast path: nodes already covered by iframeWindow.Node.prototype need zero per-instance defineProperties
  if ((element as any)._rbProtoPatched === iframeWindow) {
    if (hasPatchElementPluginHook(plugins)) {
      execHooks(plugins, 'patchElementHook', element, iframeWindow)
    }
    return
  }

  try {
    const sharedDescriptors: PropertyDescriptorMap = (iframeWindow as any)?.__SANDBOX_SHARED_NODE_DESCRIPTORS__ || {
      baseURI: {
        configurable: true,
        get: () => {
          const locationProxy = iframeWindow?.__SANDBOX?.locationProxy as Location | undefined
          if (!locationProxy) return ''
          return locationProxy.protocol + '//' + locationProxy.host + locationProxy.pathname
        },
        set: undefined,
      },
      ownerDocument: {
        configurable: true,
        get: () => iframeWindow?.document ?? null,
      },
      _hasPatch: { configurable: true, value: true },
    }
    Object.defineProperties(element, sharedDescriptors)
  } catch (err) {
    console.warn(err)
  }
  if (hasPatchElementPluginHook(plugins)) {
    execHooks(plugins, 'patchElementHook', element, iframeWindow)
  }
}

// Sync sub-app history back/forward navigation back to the host URL
export function syncIframeUrlToWindow(iframeWindow: Window): void {
  iframeWindow.addEventListener('hashchange', () => syncUrlToWindow(iframeWindow))
  iframeWindow.addEventListener('popstate', () => syncUrlToWindow(iframeWindow))
}

/**
 * Insert and execute a script inside the sandbox iframe.
 * @param scriptResult Resolved script descriptor and source content
 * @param iframeWindow Sandbox iframe window
 * @param rawElement Optional original script element from dynamic insertion
 */
export function insertScriptToIframe(
  scriptResult: ScriptObject | ScriptObjectLoader,
  iframeWindow: Window,
  rawElement?: HTMLScriptElement
) {
  if (!iframeWindow?.__SANDBOX || iframeWindow.__SANDBOX.destroyed) return
  const { src, module, content, crossorigin, crossoriginType, async, attrs, callback, onload, onerror } =
    scriptResult as ScriptObjectLoader
  let scriptElement: HTMLScriptElement | null = iframeWindow.document.createElement('script')
  const rawGetAttribute = iframeWindow.HTMLScriptElement.prototype.getAttribute

  scriptElement.getAttribute = function (qualifiedName: string): string | null {
    const attributeValue = rawGetAttribute.call(this, qualifiedName)
    return qualifiedName?.toLowerCase() === 'src' ? attributeValue || src || null : attributeValue
  }

  const { replace, plugins, locationProxy } = iframeWindow.__SANDBOX
  const scriptLoader = getScriptLoader({ plugins, replace })
  let code = scriptLoader(content || '', src, getCurUrl(locationProxy))

  // Copy original script attributes
  attrs &&
    Object.keys(attrs)
      .filter((key) => !Object.keys(scriptResult).includes(key))
      .forEach((key) => scriptElement!.setAttribute(key, String(attrs[key])))

  const isInlineContent = content !== undefined && content !== null && (Boolean(content) || !src)

  // Inline script or fetched external script text
  if (content) {
    if (!module) {
      const sourceUrlComment = src ? `\n//# sourceURL=${src}` : ''
      if (!iframeWindow.__SANDBOX.degrade) {
        code = `;(function(window, self, global, globalThis, location) {\n${code}${sourceUrlComment}\n}).call(window.__SANDBOX.windowProxy, window.__SANDBOX.windowProxy, window.__SANDBOX.windowProxy, window.__SANDBOX.windowProxy, window.__SANDBOX.windowProxy, window.__SANDBOX.locationProxy);`
      } else {
        code = `;(function(location) {\n${code}${sourceUrlComment}\n}).call(window, window.__SANDBOX.locationProxy);`
      }
    }
    const descriptor = Object.getOwnPropertyDescriptor(scriptElement, 'src')
    if (descriptor?.configurable || !descriptor) {
      try {
        Object.defineProperty(scriptElement, 'src', { configurable: true, get: () => src || '' })
      } catch (err) {
        console.warn(err)
      }
    }
  } else if (!isInlineContent) {
    src && scriptElement.setAttribute('src', src)
    crossorigin && scriptElement.setAttribute('crossorigin', crossoriginType || '')
  }

  module && scriptElement.setAttribute('type', 'module')
  scriptElement.textContent = code || ''

  const container = rawDocumentQuerySelector.call(iframeWindow.document, 'head')
  const execNextScript = () => {
    if (!async) iframeWindow.__SANDBOX?.execQueue?.shift()?.()
  }
  const releaseScriptHandlers = () => {
    if (scriptElement) {
      scriptElement.onload = null
      scriptElement.onerror = null
      scriptElement = null
    }
  }
  const afterExecScript = () => {
    onload?.()
    releaseScriptHandlers()
    execNextScript()
  }
  const afterErrorScript = () => {
    onerror ? onerror() : onload?.()
    releaseScriptHandlers()
    execNextScript()
  }

  // Guard against HTML error pages (e.g. 404 SPA fallback) returned for a script request
  if (/^<!DOCTYPE html/i.test(code.trim())) {
    error(RB_TIPS_SCRIPT_ERROR_REQUESTED, scriptResult)
    onerror?.()
    releaseScriptHandlers()
    return execNextScript()
  }

  // Tag script element with an internal ID
  if (rawElement) {
    setTagToScript(scriptElement, getTagFromScript(rawElement) || undefined)
  }

  // External script loaded natively by the browser (ignore / external module)
  const isOutlineScript = !isInlineContent && Boolean(src)
  if (isOutlineScript) {
    scriptElement.setAttribute(RB_SCRIPT_ID, src!)
    scriptElement.onload = afterExecScript
    scriptElement.onerror = afterErrorScript
  }

  container?.appendChild(scriptElement)

  // Invoke execution callback
  callback?.(iframeWindow)
  // Run plugin hooks
  execHooks(plugins, 'appendOrInsertElementHook', scriptElement, iframeWindow, rawElement)
  // Release large (>4KB) inline bundle source text after synchronous execution to avoid K * BundleSize DOM text retention across sandboxes
  if (!isOutlineScript) {
    if (!module && code && code.length > 4096 && scriptElement) {
      scriptElement.textContent = ''
    }
    afterExecScript()
  }
}

// Replace sub-app mount container with a visible iframe after location.href navigation
export function renderIframeReplaceApp(src: string, element: HTMLElement | null, attrs: Record<string, any> = {}): void {
  if (!element) return
  const iframe = window.document.createElement('iframe')
  const defaultStyle = 'height:100%;width:100%'
  setAttrsToElement(iframe, { ...attrs, src, style: [defaultStyle, attrs.style].filter(Boolean).join(';') })
  renderElementToContainer(iframe, element)
}

// Create hidden same-origin JS sandbox iframe carrying initial sub-app route info
export function iframeGenerator(
  sandbox: Sandbox,
  extra: {
    mainHostPath: string
    appHostPath: string
    appRoutePath: string
  }
): HTMLIFrameElement {
  const iframe = window.document.createElement('iframe')
  setAttrsToElement(iframe, { style: 'display: none', name: sandbox.id, [RB_DATA_FLAG]: '' })
  window.document.body.appendChild(iframe)

  try {
    iframe.contentDocument!.open()
    iframe.contentDocument!.write(`<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>`)
    iframe.contentDocument!.close()

    const iframeWindow = iframe.contentWindow!

    patchIframeVariables(iframeWindow, sandbox, extra.appHostPath)
    initIframeDOM(iframeWindow, sandbox, extra)

    if (!isMatchSyncQueryById(iframeWindow.__SANDBOX.id)) {
      iframeWindow.history.replaceState(null, '', extra.mainHostPath + extra.appRoutePath)
    }
    return iframe
  } catch (err) {
    // Remove mounted hidden iframe on construction error to prevent orphan DOM nodes
    iframe.parentNode?.removeChild(iframe)
    throw err
  }
}
