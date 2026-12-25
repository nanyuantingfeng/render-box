import type { Sandbox } from './sandbox'
import type { StyleObject, ScriptAttributes } from './template'
import type { EventCellar } from './event'

declare global {
  interface Window {
    __POWERED_BY_RB__?: boolean

    __SANDBOX_PUBLIC_PATH__: string
    __SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR__: typeof Document.prototype.querySelector
    __SANDBOX_RAW_DOCUMENT_CREATE_ELEMENT__: typeof Document.prototype.createElement
    __SANDBOX_RAW_DOCUMENT_CREATE_TEXT_NODE__: typeof Document.prototype.createTextNode
    __SANDBOX_RAW_DOCUMENT_HEAD__: typeof Document.prototype.head
    __SANDBOX_RAW_DOCUMENT_QUERY_SELECTOR_ALL__: typeof Document.prototype.querySelectorAll
    __SANDBOX_RAW_WINDOW__: Window
    __SANDBOX_DISPOSER__: Set<Function>
    __SANDBOX_UNMOUNT_DISPOSER__?: Set<Function>
    __SANDBOX_EVENTLISTENER__: Set<{
      listener: EventListenerOrEventListenerObject
      type: string
      options: any
      targetWindow?: Window
    }>

    // Sub-app runtime internals
    __SANDBOX: Sandbox
    __SANDBOX_MOUNT: () => void
    __SANDBOX_UNMOUNT: () => void

    // Global host caches (supports both __RENDER_BOX_ASSETS_CACHE__ and legacy __RENDER_BOX_ASSETS_CACHE_MAP__)
    __RENDER_BOX_SANDBOX_CACHE__: Map<string, ISandboxCache>
    __RENDER_BOX_APP_EVENTS_CACHE__: Map<string, EventCellar>
    __RENDER_BOX_ASSETS_CACHE__: Record<string, Promise<string>>
    __RENDER_BOX_ASSETS_CACHE_MAP__?: Record<string, Promise<string>>

    Document: typeof Document
    Node: typeof Node

    Element: typeof Element
    HTMLImageElement: typeof HTMLImageElement
    HTMLElement: typeof HTMLElement
    HTMLAnchorElement: typeof HTMLAnchorElement
    HTMLSourceElement: typeof HTMLSourceElement
    HTMLLinkElement: typeof HTMLLinkElement
    HTMLScriptElement: typeof HTMLScriptElement
    HTMLMediaElement: typeof HTMLMediaElement

    EventTarget: typeof EventTarget
    Event: typeof Event
    ShadowRoot: typeof ShadowRoot
    MutationObserver: typeof MutationObserver
    ResizeObserver: typeof ResizeObserver
    IntersectionObserver: typeof IntersectionObserver
    $provide: Record<string, any>
  }

  interface HTMLHeadElement {
    _cacheListeners: Map<
      string,
      Array<{
        listener: EventListenerOrEventListenerObject
        options?: boolean | AddEventListenerOptions
      }>
    >
  }

  interface HTMLBodyElement {
    _cacheListeners: Map<
      string,
      Array<{
        listener: EventListenerOrEventListenerObject
        options?: boolean | AddEventListenerOptions
      }>
    >
  }

  interface HTMLStyleElement {
    _patcher?: any
    _hasPatchStyle?: boolean
    _hostPatchStyleElement?: HTMLStyleElement | null
    _fontPatchStyleElement?: HTMLStyleElement | null
    _recordedRules?: string[]
  }

  interface HTMLScriptElement {
    _rbPlaceholderComment?: Comment | null
  }

  interface HTMLLinkElement {
    _rbPlaceholderComment?: Comment | null
    _rbConvertedStyle?: HTMLStyleElement | null
  }

  interface Document {
    createTreeWalker(
      root: Node,
      whatToShow?: number,
      filter?: NodeFilter | null,
      entityReferenceExpansion?: boolean
    ): TreeWalker
  }

  interface ShadowRoot {
    head: HTMLHeadElement
    body: HTMLBodyElement
    _hasPatch?: boolean
  }

  interface Node {
    _hasPatch?: boolean
  }

  interface HTMLElement {
    _hasPatch?: boolean
  }
}

type IEventListenerHook = (
  appWindow: Window,
  type: string,
  handler: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions
) => void

export interface ISandboxCache {
  sandbox?: Sandbox
  options?: ICacheOptions
}

export interface IPlugin {
  htmlLoader?: (code: string) => string // Custom HTML transform loader
  excludes?: Array<string | RegExp>
  ignores?: Array<string | RegExp>

  scriptLoader?: (code: string, url: string, base: string) => string // Custom JS transform loader
  beforeScriptLoaders?: Array<ScriptObjectLoader> // Scripts executed before entry scripts
  afterScriptLoaders?: Array<ScriptObjectLoader> // Scripts executed after entry scripts

  styleLoader?: (code: string, url: string, base: string) => string
  beforeStyleLoaders?: Array<StyleObject>
  afterStyleLoaders?: Array<StyleObject>

  windowAddEventListenerHook?: IEventListenerHook // Hook for sub-app window.addEventListener
  windowRemoveEventListenerHook?: IEventListenerHook // Hook for sub-app window.removeEventListener
  documentAddEventListenerHook?: IEventListenerHook // Hook for sub-app document.addEventListener
  documentRemoveEventListenerHook?: IEventListenerHook // Hook for sub-app document.removeEventListener
  appendOrInsertElementHook?: <T extends Node>(element: T, appWindow: Window, rawElement?: Node) => void // Hook invoked after appending/inserting into head/body
  patchElementHook?: <T extends Node>(element: T, appWindow: Window) => void // Hook invoked when patching sub-app DOM elements
  windowPropertyOverride?: (appWindow: Window) => void // Custom override hook for sub-app window properties
  documentPropertyOverride?: (appWindow: Window) => void // Custom override hook for sub-app document properties
}

export interface ScriptObjectLoader {
  src?: string // Script URL (empty for inline scripts)
  module?: boolean // Whether script is an ES module
  async?: boolean // Whether script executes asynchronously
  crossorigin?: boolean // Whether script enables crossorigin
  crossoriginType?: 'anonymous' | 'use-credentials' | '' // crossorigin attribute value
  attrs?: ScriptAttributes // Original script tag attributes
  content?: string // Inline script source code
  callback?: (appWindow: Window) => any // Post-execution callback hook
  onload?: Function // Script load callback
  onerror?: Function // Script error callback
}

export interface IAssetObject {
  src?: string // Asset URL (or '.css' / '.js' for inline assets)
  content?: string
  ignore?: boolean // Skip sandbox fetch and load natively via browser tag
}

export type ILoadErrorHandler = (url: string, e: Error | Response | unknown) => any

type LifecycleFn = (appWindow: Window) => any

export interface ILifecycles {
  beforeLoad: LifecycleFn
  beforeMount: LifecycleFn
  afterMount: LifecycleFn
  beforeUnmount: LifecycleFn
  afterUnmount: LifecycleFn
  activated: LifecycleFn
  deactivated: LifecycleFn
  loadError: ILoadErrorHandler
}

export interface IStartOptions extends Partial<ILifecycles> {
  name: string // Unique sandbox identifier
  url?: string
  html?: string | boolean

  replace?: (code: string) => string // Custom code replacement hook
  fetch?: IFetchFn

  props?: Record<string, any> // Data injected into window.$provide.props
  attrs?: Record<string, any> // Extra attributes for degrade iframe rendering
  fiber?: boolean // Execute scripts in idle-frame chunks
  alive?: boolean // Keep-alive mode preserving DOM and JS state
  degrade?: boolean // Force visible iframe degrade mode
  shareStyleSheets?: boolean // Share read-only Constructable CSSStyleSheets across sandboxes

  plugins?: Array<IPlugin>

  el: HTMLElement | string

  /**
   * Route synchronization flag:
   * when true, encodes sub-app route changes into host URL query parameters.
   * https://html.spec.whatwg.org/multipage/history.html#the-history-interface
   */
  sync?: boolean

  prefix?: Record<string, string> // Short path prefix aliases used during route sync

  loading?: HTMLElement

  assets?: Array<string | IAssetObject> // Asset-entry mode list

  exec?: boolean // Only effective in preload()
}

export type ICacheOptions = Omit<IStartOptions, 'url' | 'el'> & Partial<Pick<IStartOptions, 'url' | 'el'>>

export type IPreloadOptions = ICacheOptions

export interface IDestroyOptions {
  /** Whether to also clear cached options registered via setup() (default: false) */
  clearOptions?: boolean
}

export interface IPreloadAssetOptions {
  fetch?: IFetchFn
  content?: string | Promise<string>
  overwrite?: boolean
}

export type IFetchFn = typeof fetch

export type FilterKeysWithPrefix<T, P extends string> = {
  [K in keyof T]: K extends `${P}${string}` ? K : never
}[keyof T]

export type IDisposeFn = () => void
