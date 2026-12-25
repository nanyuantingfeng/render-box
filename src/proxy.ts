import { patchElementEffect, renderIframeReplaceApp } from './iframe'
import { renderElementToContainer } from './shadow'
import { pushUrlToWindow } from './sync'
import {
  documentProxyProperties,
  rawDocumentQuerySelector,
  OWNER_AND_SHADOW_PROPERTIES_SET,
  SHADOW_METHODS_SET,
  DOCUMENT_PROPERTIES_SET,
  DOCUMENT_METHODS_SET,
} from './common'
import { RB_TIPS_RELOAD_DISABLED, RB_TIPS_GET_ELEMENT_BY_ID } from './constant'
import {
  getTargetValue,
  parseUrlPure,
  getDegradeIframe,
  isCallable,
  isFunction,
  checkProxyFunction,
  escapeCssAttrValue,
  escapeCssSelector,
  warn,
} from './utils'

// Intercept location.href setter assignments
function locationHrefSet(iframe: HTMLIFrameElement, value: string, appHostPath: string): boolean {
  const sandbox = iframe.contentWindow?.__SANDBOX
  if (!sandbox) return true
  const { shadowRoot, id, degrade, document, attrs } = sandbox
  let url = String(value ?? '')
  if (!/^https?:/i.test(url)) {
    const parsedHref = parseUrlPure(url)
    url = appHostPath + parsedHref.pathname + parsedHref.search + parsedHref.hash
  }
  sandbox.hrefFlag = true
  if (degrade) {
    const iframeBody = rawDocumentQuerySelector.call(iframe.contentDocument, 'body')
    if (document?.documentElement && iframeBody) {
      renderElementToContainer(document.documentElement, iframeBody)
    }
    let decodedUrl = url
    try {
      decodedUrl = window.decodeURIComponent(url)
    } catch {
      decodedUrl = url
    }
    renderIframeReplaceApp(decodedUrl, getDegradeIframe(id)?.parentElement ?? null, attrs)
  } else {
    renderIframeReplaceApp(url, shadowRoot?.host?.parentElement ?? null, attrs)
  }
  pushUrlToWindow(id, url)
  return true
}

interface IProxiesMap {
  windowProxy: Window | null
  documentProxy: Document
  locationProxy: Location
}

interface IExtraOptions {
  urlElement: HTMLAnchorElement
  mainHostPath: string
  appHostPath: string
}

// Create window, document, and location proxies for modern ShadowDOM mode
function modernProxiesGenerator(iframe: HTMLIFrameElement, extra: IExtraOptions): IProxiesMap {
  const { urlElement, mainHostPath, appHostPath } = extra

  // Cache non-configurable + non-writable property checks to avoid repeated V8-Blink C++ PropertyDescriptor allocations on every global lookup
  const readonlyNonConfigurableCache = new Map<PropertyKey, boolean>()
  const selfWindowPropCache = new Map<PropertyKey, boolean>()

  const windowProxy = new Proxy(iframe.contentWindow!, {
    get: (target: Window, p: PropertyKey): any => {
      if (p === 'location') {
        return target.__SANDBOX?.locationProxy
      }
      if (p === 'self' || p === 'window' || p === 'globalThis' || p === 'frames') {
        let isFixedDataProp = selfWindowPropCache.get(p)
        if (isFixedDataProp === undefined) {
          const selfDesc = Object.getOwnPropertyDescriptor(target, p)
          isFixedDataProp = Boolean(selfDesc && selfDesc.configurable === false && selfDesc.writable === false && !selfDesc.get)
          selfWindowPropCache.set(p, isFixedDataProp)
        }
        if (isFixedDataProp) {
          return (target as any)[p]
        }
        return target.__SANDBOX?.windowProxy ?? target
      }
      if (p === '__SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR__' || p === '__SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR_ALL__') {
        return (target as any)[p]
      }
      let isReadonlyNonConfigurable = readonlyNonConfigurableCache.get(p)
      if (isReadonlyNonConfigurable === undefined) {
        const descriptor = Object.getOwnPropertyDescriptor(target, p)
        isReadonlyNonConfigurable = Boolean(descriptor?.configurable === false && descriptor?.writable === false)
        readonlyNonConfigurableCache.set(p, isReadonlyNonConfigurable)
      }
      if (isReadonlyNonConfigurable) {
        return (target as any)[p]
      }
      return getTargetValue(target, p)
    },

    set: (target: Window, p: PropertyKey, value: any) => {
      if (p === 'location') {
        return locationHrefSet(iframe, String(value), appHostPath)
      }
      checkProxyFunction(value, target)
      ;(target as any)[p] = value
      return true
    },

    defineProperty: (target: Window, p: PropertyKey, attributes: PropertyDescriptor) => {
      readonlyNonConfigurableCache.delete(p)
      selfWindowPropCache.delete(p)
      return Reflect.defineProperty(target, p, attributes)
    },

    deleteProperty: (target: Window, p: PropertyKey) => {
      readonlyNonConfigurableCache.delete(p)
      selfWindowPropCache.delete(p)
      return Reflect.deleteProperty(target, p)
    },

    has: (target: Window, p: PropertyKey) => p in target,
  })

  // Cache wrapped documentProxy methods so document.createElement === document.createElement and avoid per-call Proxy allocations
  const docMethodCache = new Map<string, Function>()

  const getCachedDocMethod = (key: string, factory: () => Function): Function => {
    let fn = docMethodCache.get(key)
    if (!fn) {
      fn = factory()
      docMethodCache.set(key, fn)
    }
    return fn
  }

  // windowProxy document
  const documentProxy = new Proxy({} as Document, {
    get: function (_fakeDocument, propKey: string | symbol) {
      if (typeof propKey === 'symbol') {
        return (iframe.contentDocument as any)?.[propKey]
      }
      const hostDocument = window.document
      const sandbox = iframe.contentWindow?.__SANDBOX
      if (!sandbox) return undefined
      const { shadowRoot, locationProxy } = sandbox

      if (propKey === 'createElement' || propKey === 'createTextNode') {
        return getCachedDocMethod(propKey, () =>
          new Proxy((hostDocument as any)[propKey], {
            apply(_target, _ctx, args) {
              const rawCreateMethod =
                propKey === 'createElement'
                  ? iframe.contentWindow!.__SANDBOX_RAW_DOCUMENT_CREATE_ELEMENT__
                  : iframe.contentWindow!.__SANDBOX_RAW_DOCUMENT_CREATE_TEXT_NODE__
              const element = rawCreateMethod.apply(iframe.contentDocument, args as any)
              patchElementEffect(element, iframe.contentWindow!)
              return element
            },
          })
        )
      }

      if (propKey === 'documentURI' || propKey === 'URL') {
        return (locationProxy as Location)?.href
      }

      if (propKey === 'currentScript') {
        return iframe.contentDocument?.currentScript ?? null
      }

      if (propKey === 'adoptedStyleSheets') {
        return (shadowRoot as any)?.adoptedStyleSheets ?? []
      }

      if (['getElementsByTagName', 'getElementsByClassName', 'getElementsByName'].includes(propKey)) {
        return getCachedDocMethod(propKey, () =>
          new Proxy(hostDocument.querySelectorAll, {
            apply(_target, ctx, args) {
              const rawArg = String(args[0] ?? '')
              if (ctx && ctx !== iframe.contentDocument && ctx !== documentProxy && isFunction(ctx[propKey])) {
                return ctx[propKey].apply(ctx, args)
              }

              const currentShadow = iframe.contentWindow?.__SANDBOX?.shadowRoot
              if (propKey === 'getElementsByTagName' && rawArg.toLowerCase() === 'script') {
                return iframe.contentDocument!.scripts
              }
              if (!currentShadow) return []

              let selector = rawArg
              if (propKey === 'getElementsByClassName') {
                const classes = rawArg.trim().split(/\s+/).filter(Boolean)
                if (!classes.length) return []
                selector = classes.map((cls) => `.${escapeCssSelector(cls)}`).join('')
              } else if (propKey === 'getElementsByName') {
                selector = `[name="${escapeCssAttrValue(rawArg)}"]`
              }

              try {
                return currentShadow.querySelectorAll(selector)
              } catch {
                return []
              }
            },
          })
        )
      }

      if (propKey === 'getElementById') {
        return getCachedDocMethod(propKey, () =>
          new Proxy(hostDocument.querySelector, {
            apply(_target, ctx, args) {
              if (ctx && ctx !== iframe.contentDocument && ctx !== documentProxy && isFunction(ctx[propKey])) {
                return ctx[propKey].apply(ctx, args)
              }
              const id = String(args[0] ?? '')
              if (!id) return null
              const currentShadow = iframe.contentWindow?.__SANDBOX?.shadowRoot
              try {
                const hitInShadow = currentShadow?.querySelector(`[id="${escapeCssAttrValue(id)}"]`)
                if (hitInShadow) return hitInShadow
                return (
                  iframe.contentWindow?.__SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR__?.call(
                    iframe.contentWindow.document,
                    `#${escapeCssSelector(id)}`
                  ) ?? null
                )
              } catch {
                warn(RB_TIPS_GET_ELEMENT_BY_ID)
                return null
              }
            },
          })
        )
      }

      if (propKey === 'querySelector' || propKey === 'querySelectorAll') {
        const rawPropMap = {
          querySelector: '__SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR__',
          querySelectorAll: '__SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR_ALL__',
        } as const
        return getCachedDocMethod(propKey, () =>
          new Proxy(hostDocument[propKey], {
            apply(_target, ctx, args) {
              if (ctx && ctx !== iframe.contentDocument && ctx !== documentProxy && isFunction(ctx[propKey])) {
                return ctx[propKey].apply(ctx, args)
              }
              const currentShadow = iframe.contentWindow?.__SANDBOX?.shadowRoot
              const selector = args[0]
              if (propKey === 'querySelector') {
                const shadowMatch = currentShadow?.querySelector(selector)
                if (shadowMatch) return shadowMatch
                return selector === 'base'
                  ? null
                  : iframe.contentWindow?.[rawPropMap.querySelector]?.call(iframe.contentWindow.document, selector) ??
                      null
              } else {
                const shadowMatches = currentShadow?.querySelectorAll(selector)
                if (shadowMatches && (shadowMatches.length > 0 || selector === 'base')) {
                  return shadowMatches
                }
                return (
                  iframe.contentWindow?.[rawPropMap.querySelectorAll]?.call(iframe.contentWindow.document, selector) ??
                  shadowMatches ??
                  []
                )
              }
            },
          })
        )
      }

      if (propKey === 'documentElement' || propKey === 'scrollingElement') return shadowRoot?.firstElementChild ?? null
      if (propKey === 'forms') return shadowRoot ? shadowRoot.querySelectorAll('form') : []
      if (propKey === 'images') return shadowRoot ? shadowRoot.querySelectorAll('img') : []
      if (propKey === 'links') return shadowRoot ? shadowRoot.querySelectorAll('a') : []

      if (DOCUMENT_PROPERTIES_SET ? DOCUMENT_PROPERTIES_SET.has(propKey) : documentProxyProperties.documentProperties.includes(propKey)) {
        return (hostDocument as any)[propKey]
      }
      if (DOCUMENT_METHODS_SET ? DOCUMENT_METHODS_SET.has(propKey) : documentProxyProperties.documentMethods.includes(propKey)) {
        return getTargetValue(hostDocument, propKey)
      }
      if (!shadowRoot && !sandbox.destroyed) {
        console.error(`[RB]: shadowRoot is not ready yet`)
      }
      if (
        OWNER_AND_SHADOW_PROPERTIES_SET
          ? OWNER_AND_SHADOW_PROPERTIES_SET.has(propKey)
          : documentProxyProperties.ownerProperties.concat(documentProxyProperties.shadowProperties).includes(propKey)
      ) {
        if (propKey === 'activeElement' && shadowRoot?.activeElement === null) return shadowRoot.body
        return shadowRoot ? (shadowRoot as any)[propKey] : undefined
      }
      if (SHADOW_METHODS_SET ? SHADOW_METHODS_SET.has(propKey) : documentProxyProperties.shadowMethods.includes(propKey)) {
        return (shadowRoot ? getTargetValue(shadowRoot, propKey) : undefined) ?? getTargetValue(hostDocument, propKey)
      }
    },
    set: function (_fakeDocument, propKey: string | symbol, value: any) {
      const sandbox = iframe.contentWindow?.__SANDBOX
      if (propKey === 'adoptedStyleSheets' && sandbox?.shadowRoot) {
        const baseShared = sandbox.sharedAdoptedSheets || []
        const incoming = Array.isArray(value) ? value : []
        ;(sandbox.shadowRoot as any).adoptedStyleSheets = baseShared.length
          ? baseShared.concat(incoming.filter((s: CSSStyleSheet) => !baseShared.includes(s)))
          : incoming
        return true
      }
      if (iframe.contentDocument) {
        ;(iframe.contentDocument as any)[propKey] = value
      }
      return true
    },
  })

  // windowProxy location
  const locationProxy: Location = new Proxy({} as Location, {
    get: function (_fakeLocation, propKey: string | symbol) {
      if (typeof propKey === 'symbol') {
        return (iframe.contentWindow?.location as any)?.[propKey]
      }
      const location = iframe.contentWindow?.location
      if (!location) return undefined
      const virtualUrl = (iframe.contentWindow as any)?.__SANDBOX_VIRTUAL_URL__
      if (['host', 'hostname', 'protocol', 'port', 'origin'].includes(propKey)) {
        return (urlElement as any)[propKey]
      }
      if (propKey === 'href') {
        const rawHref = virtualUrl || location.href
        return rawHref.replace(mainHostPath, appHostPath)
      }
      if (virtualUrl && ['pathname', 'search', 'hash'].includes(propKey)) {
        try {
          return (new URL(virtualUrl) as any)[propKey]
        } catch {
          // fallback
        }
      }
      if (propKey === 'toString') {
        return () => locationProxy.href
      }
      if (propKey === 'reload') {
        warn(RB_TIPS_RELOAD_DISABLED)
        return () => null
      }
      if (propKey === 'replace') {
        return new Proxy(location.replace, {
          apply(replace, _ctx, args) {
            return replace.call(location, args[0]?.replace(appHostPath, mainHostPath))
          },
        })
      }
      if (propKey === 'assign') {
        return (url: string) => {
          locationHrefSet(iframe, url, appHostPath)
        }
      }
      return getTargetValue(location, propKey)
    },
    set: function (_fakeLocation, propKey, value) {
      if (propKey === 'href') {
        return locationHrefSet(iframe, value, appHostPath)
      }
      if (iframe.contentWindow?.location) {
        ;(iframe.contentWindow.location as any)[propKey] = value
      }
      return true
    },
    ownKeys: function () {
      return iframe.contentWindow?.location
        ? Object.keys(iframe.contentWindow.location).filter((key) => key !== 'reload')
        : []
    },
    getOwnPropertyDescriptor: function (_target, key) {
      return { enumerable: true, configurable: true, value: (locationProxy as any)[key] }
    },
  })

  return { windowProxy, documentProxy, locationProxy }
}

// Create document and location proxies for degrade iframe mode
function legacyProxiesGenerator(iframe: HTMLIFrameElement, extra: IExtraOptions): IProxiesMap {
  const documentProxy = {} as Document
  const sandbox = iframe.contentWindow!.__SANDBOX

  const createElementFn = function (...args: any[]) {
    const element = iframe.contentWindow!.__SANDBOX_RAW_DOCUMENT_CREATE_ELEMENT__.apply(
      iframe.contentDocument,
      args as any
    )
    patchElementEffect(element, iframe.contentWindow!)
    return element
  }

  const createTextNodeFn = function (...args: any[]) {
    const element = iframe.contentWindow!.__SANDBOX_RAW_DOCUMENT_CREATE_TEXT_NODE__.apply(
      iframe.contentDocument,
      args as any
    )
    patchElementEffect(element, iframe.contentWindow!)
    return element
  }

  const getElementsByTagNameFn = function (...args: any[]) {
    const tagName = String(args[0] ?? '')
    if (tagName.toLowerCase() === 'script') {
      return iframe.contentDocument!.scripts
    }
    return sandbox.document?.getElementsByTagName(tagName) ?? []
  }

  const getElementByIdFn = function (...args: any[]) {
    return sandbox.document?.getElementById(args[0]) ?? null
  }

  Object.defineProperties(documentProxy, {
    createElement: { get: () => createElementFn },
    createTextNode: { get: () => createTextNodeFn },
    documentURI: { get: () => (sandbox.locationProxy as Location)?.href },
    URL: { get: () => (sandbox.locationProxy as Location)?.href },
    currentScript: { get: () => iframe.contentDocument?.currentScript ?? null },
    getElementsByTagName: { get: () => getElementsByTagNameFn },
    getElementById: { get: () => getElementByIdFn },
  })

  const {
    modifyLocalProperties,
    modifyProperties,
    ownerProperties,
    shadowProperties,
    shadowMethods,
    documentProperties,
    documentMethods,
  } = documentProxyProperties

  modifyProperties
    .filter((key) => !modifyLocalProperties.includes(key))
    .concat(ownerProperties, shadowProperties, shadowMethods, documentProperties, documentMethods)
    .forEach((key) => {
      Object.defineProperty(documentProxy, key, {
        get: () => {
          const doc = sandbox.document
          if (!doc) return undefined
          return getTargetValue(doc, key)
        },
      })
    })

  const { urlElement, mainHostPath, appHostPath } = extra

  // Proxy location
  const locationProxy = {} as Location
  const location = iframe.contentWindow!.location
  const locationKeys = Object.keys(location)
  const constantKey = ['host', 'hostname', 'port', 'protocol', 'origin']
  constantKey.forEach((key) => {
    ;(locationProxy as any)[key] = (urlElement as any)[key]
  })
  Object.defineProperties(locationProxy, {
    href: {
      enumerable: true,
      configurable: true,
      get: () => location.href.replace(mainHostPath, appHostPath),
      set: (value) => {
        locationHrefSet(iframe, value, appHostPath)
      },
    },
    toString: {
      configurable: true,
      get: () => () => locationProxy.href,
    },
    reload: {
      configurable: true,
      get() {
        warn(RB_TIPS_RELOAD_DISABLED)
        return () => null
      },
    },
    replace: {
      enumerable: true,
      configurable: true,
      get: () => (url: string) => location.replace(url?.replace(appHostPath, mainHostPath)),
    },
    assign: {
      enumerable: true,
      configurable: true,
      get: () => (url: string) => locationHrefSet(iframe, url, appHostPath),
    },
  })
  locationKeys
    .filter((key) => !constantKey.concat(['href', 'reload', 'replace', 'assign', 'toString']).includes(key))
    .forEach((key) => {
      Object.defineProperty(locationProxy, key, {
        enumerable: true,
        configurable: true,
        get: () => getTargetValue(location, key),
      })
    })
  return { documentProxy, locationProxy, windowProxy: null }
}

export function createProxies(degrade: boolean, iframe: HTMLIFrameElement, extra: IExtraOptions): IProxiesMap {
  return degrade ? legacyProxiesGenerator(iframe, extra) : modernProxiesGenerator(iframe, extra)
}
