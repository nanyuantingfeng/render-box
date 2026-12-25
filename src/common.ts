import { Sandbox } from './sandbox'
import { ICacheOptions, ISandboxCache } from './types'

export type IAppAddEventListenerOptions = AddEventListenerOptions & {
  targetWindow?: Window
}

const hasWindow = typeof window !== 'undefined'

// Registry storing all sandbox instances and setup options by app id
export const ID_TO_SANDBOX_CACHE: Map<string, ISandboxCache> = !hasWindow
  ? new Map<string, ISandboxCache>()
  : window.__POWERED_BY_RB__
    ? window.__SANDBOX.inject.idToSandboxMap
    : window.__RENDER_BOX_SANDBOX_CACHE__
      ? window.__RENDER_BOX_SANDBOX_CACHE__
      : (window.__RENDER_BOX_SANDBOX_CACHE__ = new Map<string, ISandboxCache>())

export function getSandboxById(id: string): Sandbox | null {
  return ID_TO_SANDBOX_CACHE.get(id)?.sandbox || null
}

export function getOptionsById(id: string): ICacheOptions | null {
  return ID_TO_SANDBOX_CACHE.get(id)?.options || null
}

export function getAllSandboxIds(): string[] {
  const ids: string[] = []
  ID_TO_SANDBOX_CACHE.forEach((value, key) => {
    if (value?.sandbox) ids.push(key)
  })
  return ids
}

export function deleteSandboxById(id: string, clearOptions = false): void {
  const cache = ID_TO_SANDBOX_CACHE.get(id)
  if (!clearOptions && cache?.options) {
    ID_TO_SANDBOX_CACHE.set(id, { options: cache.options })
  } else {
    ID_TO_SANDBOX_CACHE.delete(id)
  }
}

export function addSandboxCacheWithSandbox(id: string, sandbox: Sandbox): void {
  const cache = ID_TO_SANDBOX_CACHE.get(id)
  if (cache) ID_TO_SANDBOX_CACHE.set(id, { ...cache, sandbox })
  else ID_TO_SANDBOX_CACHE.set(id, { sandbox })
}

export function addSandboxCacheWithOptions(id: string, options: ICacheOptions): void {
  const cache = ID_TO_SANDBOX_CACHE.get(id)
  if (cache) ID_TO_SANDBOX_CACHE.set(id, { ...cache, options })
  else ID_TO_SANDBOX_CACHE.set(id, { options })
}

// Categorized document properties handled by different proxy strategies
export const documentProxyProperties = {
  // Properties requiring local overrides in degrade iframe mode
  modifyLocalProperties: [
    'createElement',
    'createTextNode',
    'documentURI',
    'URL',
    'getElementsByTagName',
    'getElementById',
  ],

  // Properties and methods patched specifically for sub-app document semantics
  modifyProperties: [
    'createElement',
    'createTextNode',
    'documentURI',
    'URL',
    'getElementsByTagName',
    'getElementsByClassName',
    'getElementsByName',
    'getElementById',
    'querySelector',
    'querySelectorAll',
    'documentElement',
    'scrollingElement',
    'forms',
    'images',
    'links',
  ],

  // Properties delegated to the sandbox ShadowRoot
  shadowProperties: [
    'activeElement',
    'childElementCount',
    'children',
    'firstElementChild',
    'firstChild',
    'fullscreenElement',
    'lastElementChild',
    'pictureInPictureElement',
    'pointerLockElement',
    'styleSheets',
  ],

  // Methods delegated to the sandbox ShadowRoot
  shadowMethods: [
    'append',
    'contains',
    'getSelection',
    'elementFromPoint',
    'elementsFromPoint',
    'getAnimations',
    'replaceChildren',
  ],

  // Properties delegated to the host document
  documentProperties: [
    'characterSet',
    'compatMode',
    'contentType',
    'designMode',
    'dir',
    'doctype',
    'embeds',
    'fullscreenEnabled',
    'hidden',
    'implementation',
    'lastModified',
    'pictureInPictureEnabled',
    'plugins',
    'readyState',
    'referrer',
    'visibilityState',
    'fonts',
  ],

  // Methods delegated to the host document
  documentMethods: [
    'execCommand',
    'caretPositionFromPoint',
    'caretRangeFromPoint',
    'createRange',
    'exitFullscreen',
    'exitPictureInPicture',
    'getElementsByTagNameNS',
    'hasFocus',
    'prepend',
  ],

  // Event handler properties delegated to the host document (via per-sandbox slots)
  documentEvents: [
    'onpointerlockchange',
    'onpointerlockerror',
    'onbeforecopy',
    'onbeforecut',
    'onbeforepaste',
    'onfreeze',
    'onresume',
    'onsearch',
    'onfullscreenchange',
    'onfullscreenerror',
    'onsecuritypolicyviolation',
    'onvisibilitychange',
  ],

  // Properties bound directly without prototype redefinition
  ownerProperties: ['head', 'body'],
}

// Precompiled lookup Sets reducing hot-path Proxy & event dispatch scans from O(N) to O(1)
export const OWNER_AND_SHADOW_PROPERTIES_SET = new Set<string>([
  ...documentProxyProperties.ownerProperties,
  ...documentProxyProperties.shadowProperties,
])
export const SHADOW_METHODS_SET = new Set<string>(documentProxyProperties.shadowMethods)
export const DOCUMENT_PROPERTIES_SET = new Set<string>(documentProxyProperties.documentProperties)
export const DOCUMENT_METHODS_SET = new Set<string>(documentProxyProperties.documentMethods)

// Events attached directly to the sub-app iframe document
export const appDocumentAddEventListenerEvents = ['DOMContentLoaded', 'readystatechange']
export const appDocumentOnEvents = ['onreadystatechange']

// Events attached to the host document
export const mainDocumentAddEventListenerEvents = [
  'fullscreenchange',
  'fullscreenerror',
  'selectionchange',
  'visibilitychange',
  'wheel',
]

// Events attached to both host document and ShadowRoot (mutually deduplicated for click-outside & global shortcuts)
export const mainAndAppAddEventListenerEvents = [
  'gotpointercapture',
  'lostpointercapture',
  'keydown',
  'keypress',
  'keyup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'contextmenu',
  'pointerdown',
  'pointerup',
  'touchstart',
  'touchend',
]

// Window events attached to the sub-app iframe window itself
export const appWindowAddEventListenerEvents = [
  'hashchange',
  'popstate',
  'DOMContentLoaded',
  'load',
  'beforeunload',
  'unload',
  'message',
  'error',
  'unhandledrejection',
]

// Window onXXX handlers kept on the sub-app iframe window (aligned with appWindowAddEventListenerEvents)
export const appWindowOnEvent = [
  'onload',
  'onbeforeunload',
  'onunload',
  'onerror',
  'onunhandledrejection',
  'onmessage',
  'onhashchange',
  'onpopstate',
]

// Element tag-to-attribute map for resolving relative asset URLs
export const relativeElementTagAttrMap: Record<string, string> = {
  IMG: 'src',
  A: 'href',
  SOURCE: 'src',
}

// Window properties forwarded with dedicated handling
export const windowProxyProperties = ['getComputedStyle', 'visualViewport', 'matchMedia', 'DOMParser']

// Window property whitelist forwarded from host window
export const windowRegWhiteList = [
  /animationFrame$/i,
  /resizeObserver$|mutationObserver$|intersectionObserver$/i,
  /height$|width$|left$/i,
  /^screen/i,
  /CSSStyleSheet$/i,
  /X$|Y$/,
  /^page[XY]Offset$/,
]

export const APP_DOCUMENT_ADD_EVENT_SET = new Set<string>(appDocumentAddEventListenerEvents)
export const APP_DOCUMENT_ON_EVENT_SET = new Set<string>(appDocumentOnEvents)
export const MAIN_DOCUMENT_ADD_EVENT_SET = new Set<string>(mainDocumentAddEventListenerEvents)
export const MAIN_AND_APP_ADD_EVENT_SET = new Set<string>(mainAndAppAddEventListenerEvents)
export const APP_WINDOW_ADD_EVENT_SET = new Set<string>(appWindowAddEventListenerEvents)
export const APP_WINDOW_ON_EVENT_SET = new Set<string>(appWindowOnEvent)
export const WINDOW_PROXY_PROPERTIES_SET = new Set<string>(windowProxyProperties)
// Combined precompiled RegExp (note X$/Y$ are case-sensitive so lowercase-y globals like Infinity / history are never matched)
export const COMBINED_WINDOW_WHITE_LIST_REG = new RegExp(
  [
    '[aA]nimation[fF]rame$',
    '(?:[rR]esize|[mM]utation|[iI]ntersection)[oO]bserver$',
    '(?:[hH]eight|[wW]idth|[lL]eft)$',
    '^[sS]creen',
    'CSSStyleSheet$',
    '[XY]$',
    '^page[XY]Offset$',
  ].join('|')
)

// Cached host prototype methods before sub-app Document.prototype patching
export const rawElementAppendChild = hasWindow ? HTMLElement.prototype.appendChild : (null as any)
export const rawElementRemoveChild = hasWindow ? HTMLElement.prototype.removeChild : (null as any)
export const rawElementContains = hasWindow ? HTMLElement.prototype.contains : (null as any)
export const rawHeadInsertBefore = hasWindow ? HTMLHeadElement.prototype.insertBefore : (null as any)
export const rawBodyInsertBefore = hasWindow ? HTMLBodyElement.prototype.insertBefore : (null as any)
export const rawAddEventListener = hasWindow ? Node.prototype.addEventListener : (null as any)
export const rawRemoveEventListener = hasWindow ? Node.prototype.removeEventListener : (null as any)
export const rawWindowAddEventListener = hasWindow ? window.addEventListener : (null as any)
export const rawWindowRemoveEventListener = hasWindow ? window.removeEventListener : (null as any)
export const rawAppendChild = hasWindow ? Node.prototype.appendChild : (null as any)
export const rawRemoveChild = hasWindow ? Node.prototype.removeChild : (null as any)
export const rawDocumentQuerySelector = !hasWindow
  ? (null as any)
  : window.__POWERED_BY_RB__
    ? window.__SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR__
    : Document.prototype.querySelector
