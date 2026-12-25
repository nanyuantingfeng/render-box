import {
  iframeGenerator,
  recoverEventListeners,
  recoverDocumentListeners,
  insertScriptToIframe,
  patchEventTimeStamp,
} from './iframe'
import { syncUrlToWindow, syncUrlToIframe, clearInactiveAppUrl } from './sync'
import {
  createRenderBoxRootWebComponent,
  clearChild,
  getPatchStyleElements,
  renderElementToContainer,
  renderTemplateToShadowRoot,
  renderTemplateToIframe,
  initRenderIframeAndContainer,
  removeLoading,
} from './shadow'
import { createProxies } from './proxy'
import { ASSETS_CACHE_MAP, ScriptResultList } from './entry'
import { getPlugins, getPresetLoaders } from './plugin'
import * as effectModule from './effect'
import {
  ID_TO_SANDBOX_CACHE,
  addSandboxCacheWithSandbox,
  deleteSandboxById,
  rawElementAppendChild,
  rawDocumentQuerySelector,
} from './common'
import { EventBus, APP_EVENT_MAP, EventCellar } from './event'
import {
  isFunction,
  IS_PROXY_AND_CUSTOMELEMENT_SUPPORT,
  appRouteParse,
  getAbsolutePath,
  manualDispatchEvent,
  error,
} from './utils'
import { RB_DATA_ATTACH_CSS_FLAG } from './constant'
import { IPlugin, ScriptObjectLoader, IFetchFn, ISandboxCache, ILifecycles } from './types'
import { ric, cic } from './ric'

export interface ISandboxOptions {
  name: string
  url: string
  attrs?: Record<string, any>
  fiber?: boolean
  degrade?: boolean
  shareStyleSheets?: boolean
  plugins?: Array<IPlugin>
  lifecycles?: Partial<ILifecycles>
}

/**
 * Cursor-based O(1) FIFO queue compatible with Array's push/shift/length interface,
 * eliminating O(Q) element shifting overhead from Array.prototype.shift().
 */
export class FastQueue<T = Function> {
  private items: Array<T | undefined> = []
  private head = 0

  public get length(): number {
    return this.items.length - this.head
  }

  public push(...values: T[]): number {
    for (let i = 0; i < values.length; i++) {
      this.items.push(values[i])
    }
    return this.length
  }

  public shift(): T | undefined {
    if (this.head >= this.items.length) return undefined
    const item = this.items[this.head]
    this.items[this.head] = undefined
    this.head++
    if (this.head >= 64 && this.head * 2 >= this.items.length) {
      this.items = this.items.slice(this.head)
      this.head = 0
    }
    return item
  }
}

export class Sandbox {
  public id: string
  public url: string
  public alive: boolean // Keep-alive mode flag
  public destroyed: boolean = false // Whether this sandbox has been destroyed

  public windowProxy: WindowProxy // Proxied sub-app window
  public documentProxy: Document // Proxied sub-app document
  public locationProxy: Location // Proxied sub-app location

  public bus: EventBus // Event bus instance
  public el: HTMLElement // Host mount container

  public iframe: HTMLIFrameElement // Hidden JS sandbox iframe
  public shadowRoot: ShadowRoot // CSS/DOM isolation ShadowRoot

  public template: string // Processed HTML template to render
  public replace: (code: string) => string // Custom source code replacer hook

  public fetch: IFetchFn
  private rawCustomFetch?: IFetchFn

  public lifecycles: Partial<ILifecycles>
  public plugins: IPlugin[]

  public preload: Promise<void> // Pending preload promise
  public attrs: Record<string, any> // Extra attributes applied to degrade render iframe

  public execQueue: Function[] // Sub-app script execution queue
  public execFlag: boolean // Whether entry scripts have executed
  public activeFlag: boolean // Whether sandbox is currently active

  public mountFlag: boolean // Whether __SANDBOX_MOUNT has run
  public sync: boolean // Route sync toggle

  public prefix: Record<string, string> // Short path prefix aliases for route sync
  public hrefFlag: boolean // Whether sub-app triggered location.href navigation
  public fiber: boolean // Idle-frame chunked execution mode
  public degrade: boolean // Visible iframe degrade mode
  public shareStyleSheets: boolean // Cross-sandbox read-only Constructable CSSStyleSheet sharing
  public sharedAdoptedSheets: CSSStyleSheet[] = [] // Adopted shared external stylesheets

  public document: Document // Visible iframe document in degrade mode
  public styleSheetElements: Array<HTMLLinkElement | HTMLStyleElement> // Tracked stylesheet elements
  public head: HTMLHeadElement // Retained sub-app <head> element
  public body: HTMLBodyElement // Retained sub-app <body> element
  public elementEventCacheMap: WeakMap<
    Node,
    Array<{
      type: string
      handler: EventListenerOrEventListenerObject
      options: any
    }>
  > = new WeakMap() // Cached element listeners for degrade mode remount recovery
  public dynScriptExecutorStack: Promise<void>

  private pendingIdleIds: Set<number> = new Set()
  private pendingStartResolvers: Set<() => void> = new Set()
  private isExecutingQueueScript: boolean = false
  private activeIdleDeadline: IdleDeadline | null = null
  private fiberBatchDepth: number = 0

  // Context object exposed to sub-apps via window.$provide
  public provide: {
    bus: EventBus
    shadowRoot?: ShadowRoot | null
    props?: Record<string, any>
    location?: Object | null
  }

  // Shared registries passed from parent to nested sandboxes
  public inject: {
    idToSandboxMap: Map<string, ISandboxCache>
    appEventObjMap: Map<string, EventCellar>
    assetsCacheMap: Record<string, Promise<string>>
    mainHostPath: string
  }

  /**
   * Activate the sandbox:
   * 1. Sync sub-app route
   * 2. Bind fetch and replace hooks
   * 3. Prepare ShadowDOM or degrade iframe container
   * 4. Populate window.$provide context
   */
  public async active(options: {
    url: string
    sync?: boolean
    prefix?: Record<string, string>
    template?: string
    el?: string | HTMLElement
    props?: Record<string, any>
    alive?: boolean
    fetch?: IFetchFn
    replace?: (code: string) => string
  }): Promise<void> {
    if (this.destroyed || !this.iframe) return
    const { sync, url, el, template, props, alive, prefix, fetch, replace } = options
    this.url = url
    this.sync = sync!
    this.alive = alive!
    this.hrefFlag = false
    this.prefix = prefix ?? this.prefix
    this.replace = replace ?? this.replace
    this.provide.props = props ?? this.provide.props
    // Restore $provide.location on reactivation (cleared during prior unmount)
    this.provide.location = this.locationProxy
    this.activeFlag = true

    const iframeWindow = this.iframe.contentWindow!
    const baseFetch = fetch || this.rawCustomFetch
    if (fetch) {
      this.rawCustomFetch = fetch
    }
    const iframeFetch: IFetchFn | undefined = baseFetch
      ? (input: any, init?: RequestInit) => {
          const baseHref = this.locationProxy?.href || this.url
          const normalizedInput =
            typeof input === 'string'
              ? getAbsolutePath(input, baseHref)
              : typeof URL !== 'undefined' && input instanceof URL
                ? input.href
                : input
          return baseFetch(normalizedInput, init)
        }
      : this.fetch

    if (iframeFetch) {
      iframeWindow.fetch = iframeFetch
      this.fetch = iframeFetch
    }

    // Sync sub-app route into host URL query params
    if (this.execFlag && this.alive) {
      syncUrlToWindow(iframeWindow)
    } else {
      syncUrlToIframe(iframeWindow)
      syncUrlToWindow(iframeWindow)
    }

    // inject template
    this.template = template ?? this.template

    if (this.degrade) {
      const iframeBody = rawDocumentQuerySelector.call(iframeWindow.document, 'body') as HTMLElement
      const { iframe, container } = initRenderIframeAndContainer(this.id, el ?? iframeBody, this.attrs)
      this.el = container
      if (el) clearChild(iframeBody)
      patchEventTimeStamp(iframe.contentWindow!, iframeWindow)
      iframe.contentWindow!.addEventListener('beforeunload', () => {
        if (!this.destroyed) this.unmount()
      })
      if (this.document) {
        if (this.alive) {
          iframe.contentDocument!.replaceChild(this.document.documentElement, iframe.contentDocument!.documentElement)
          recoverEventListeners(iframe.contentDocument!.documentElement, iframeWindow)
        } else {
          await renderTemplateToIframe(iframe.contentDocument!, this.iframe.contentWindow!, this.template)
          if (this.destroyed || !this.iframe) return
          recoverDocumentListeners(this.document.documentElement, iframe.contentDocument!.documentElement, iframeWindow)
        }
      } else {
        await renderTemplateToIframe(iframe.contentDocument!, this.iframe.contentWindow!, this.template)
        if (this.destroyed || !this.iframe) return
      }
      this.document = iframe.contentDocument!
      return
    }

    if (this.shadowRoot) {
      this.el = renderElementToContainer(this.shadowRoot.host, el)
      if (this.alive) {
        this.provide.shadowRoot = this.shadowRoot
        return
      }
    } else {
      const iframeBody = rawDocumentQuerySelector.call(iframeWindow.document, 'body') as HTMLElement
      this.el = renderElementToContainer(createRenderBoxRootWebComponent(this.id), el ?? iframeBody)
    }

    await renderTemplateToShadowRoot(this.shadowRoot, iframeWindow, this.template)
    if (this.destroyed || !this.iframe) return
    this.patchStyleRules()

    this.provide.shadowRoot = this.shadowRoot
  }

  /**
   * Schedule work during idle frames when not destroyed, batching consecutive tasks while
   * IdleDeadline.timeRemaining() > 4ms before yielding to the browser main thread.
   * Keeps 0 Long Tasks while reducing multi-script fiber cold-start latency by 5~10x.
   */
  public rIC(fn: Function) {
    if (this.destroyed || !this.iframe) return
    if (
      this.activeIdleDeadline &&
      this.fiberBatchDepth < 24 &&
      typeof this.activeIdleDeadline.timeRemaining === 'function' &&
      this.activeIdleDeadline.timeRemaining() > 4
    ) {
      this.fiberBatchDepth++
      fn.apply(this)
      return
    }
    if (!this.pendingIdleIds) this.pendingIdleIds = new Set()
    let id: number | undefined
    let finishedSync = false
    id = ric((deadline) => {
      finishedSync = true
      if (id !== undefined) this.pendingIdleIds?.delete(id)
      if (this.destroyed || !this.iframe) return
      const prevDeadline = this.activeIdleDeadline
      this.activeIdleDeadline = deadline
      this.fiberBatchDepth = 0
      try {
        fn.apply(this)
      } finally {
        this.activeIdleDeadline = prevDeadline
      }
    })
    if (!finishedSync && id !== undefined) {
      this.pendingIdleIds.add(id)
    }
    return id
  }

  public useFiber(fn: Function) {
    if (this.destroyed || !this.iframe) return
    return this.fiber ? this.rIC(fn) : fn()
  }

  private settlePendingStarts() {
    if (!this.pendingStartResolvers?.size) return
    this.pendingStartResolvers.forEach((resolve) => {
      try {
        resolve()
      } catch {
        // ignore
      }
    })
    this.pendingStartResolvers.clear()
  }

  // Boot sub-app: execute entry scripts and patch styles
  public async start(resolveExternalScripts: () => Promise<ScriptResultList> | ScriptResultList): Promise<void> {
    if (this.destroyed || !this.iframe) return
    this.execFlag = true
    const scriptResultList = await resolveExternalScripts()
    if (this.destroyed || !this.iframe) return

    const iframeWindow = this.iframe.contentWindow!
    iframeWindow.__POWERED_BY_RB__ = true

    const beforeScriptResultList: ScriptObjectLoader[] =
      (getPresetLoaders('beforeScriptLoaders', this.plugins) as ScriptObjectLoader[]) || []
    const afterScriptResultList: ScriptObjectLoader[] =
      (getPresetLoaders('afterScriptLoaders', this.plugins) as ScriptObjectLoader[]) || []

    const syncScriptResultList: ScriptResultList = []
    const asyncScriptResultList: ScriptResultList = []
    const deferScriptResultList: ScriptResultList = []

    scriptResultList.forEach((scriptResult) => {
      if (scriptResult.defer) deferScriptResultList.push(scriptResult)
      else if (scriptResult.async) asyncScriptResultList.push(scriptResult)
      else syncScriptResultList.push(scriptResult)
    })

    const runQueuedScript = (loader: ScriptObjectLoader | ScriptResultList[number] & { content?: string }) => {
      if (this.destroyed || !this.iframe) return
      this.isExecutingQueueScript = true
      try {
        insertScriptToIframe(loader as any, iframeWindow)
      } finally {
        this.isExecutingQueueScript = false
      }
    }

    // Preset beforeScriptLoaders
    beforeScriptResultList.forEach((beforeScriptResult) => {
      this.execQueue.push(() => this.useFiber(() => runQueuedScript(beforeScriptResult)))
    })

    // Synchronous + deferred scripts
    syncScriptResultList.concat(deferScriptResultList).forEach((scriptResult) => {
      this.execQueue.push(() =>
        scriptResult.content$.then((content) => {
          if (this.destroyed || !this.iframe) return
          this.useFiber(() => runQueuedScript({ ...scriptResult, content }))
        })
      )
    })

    // Async scripts
    asyncScriptResultList.forEach((scriptResult) => {
      scriptResult.content$.then((content) => {
        if (this.destroyed || !this.iframe) return
        this.useFiber(() => insertScriptToIframe({ ...scriptResult, content }, iframeWindow))
      })
    })

    this.execQueue.push(() => this.useFiber(() => this.mount(true)))
    this.execQueue.push(() =>
      this.useFiber(() => {
        manualDispatchEvent(iframeWindow.document, 'DOMContentLoaded')
        manualDispatchEvent(iframeWindow, 'DOMContentLoaded')
        this.execQueue?.shift()?.()
      })
    )

    // Preset afterScriptLoaders
    afterScriptResultList.forEach((afterScriptResult) => {
      this.execQueue.push(() => this.useFiber(() => runQueuedScript(afterScriptResult)))
    })

    // Dispatch synthetic load event
    this.execQueue.push(() =>
      this.useFiber(() => {
        removeLoading(this.el)
        manualDispatchEvent(iframeWindow.document, 'readystatechange')
        manualDispatchEvent(iframeWindow, 'load')
        this.execQueue?.shift()?.()
      })
    )

    if (this.alive || !isFunction(this.iframe.contentWindow!.__SANDBOX_UNMOUNT)) {
      removeLoading(this.el)
    }

    if (!this.pendingStartResolvers) this.pendingStartResolvers = new Set()

    // Enqueue completion resolver before triggering the first shift(), preventing a hung Promise when a page has zero scripts and fiber is false
    return new Promise((resolve) => {
      if (this.destroyed || !this.execQueue) {
        resolve()
        return
      }
      const done = () => {
        this.pendingStartResolvers?.delete(done)
        resolve()
      }
      this.pendingStartResolvers.add(done)
      this.execQueue.push(() => {
        done()
        this.execQueue?.shift()?.()
      })
      this.execQueue.shift()?.()
    })
  }

  /**
   * Invoke __SANDBOX_MOUNT (automatically by framework or manually via window.__SANDBOX.mount()).
   * Advances the execution queue safely even if mount() was already triggered early, and isolates user mount errors.
   */
  public mount(fromQueue = false): void {
    if (this.destroyed || !this.iframe) return
    const shouldAdvanceQueue = fromQueue || !this.isExecutingQueueScript

    if (this.mountFlag) {
      if (shouldAdvanceQueue) {
        this.execQueue?.shift()?.()
      }
      return
    }

    try {
      if (isFunction(this.iframe.contentWindow!.__SANDBOX_MOUNT)) {
        removeLoading(this.el)
        this.lifecycles?.beforeMount?.(this.iframe.contentWindow!)
        this.iframe.contentWindow!.__SANDBOX_MOUNT()
        this.lifecycles?.afterMount?.(this.iframe.contentWindow!)
        this.mountFlag = true
      }
      if (this.alive) {
        this.lifecycles?.activated?.(this.iframe.contentWindow!)
      }
    } catch (e) {
      error(e)
    } finally {
      if (shouldAdvanceQueue) {
        this.execQueue?.shift()?.()
      }
    }
  }

  // Preserve ShadowDOM in alive mode or after locationProxy.href jumps
  public unmount(): void {
    if (this.destroyed) return
    this.activeFlag = false
    clearInactiveAppUrl()
    if (this.alive && this.iframe?.contentWindow) {
      this.lifecycles?.deactivated?.(this.iframe.contentWindow)
    }
    if (!this.mountFlag) return
    const iframeWindow = this.iframe?.contentWindow
    if (iframeWindow && isFunction(iframeWindow.__SANDBOX_UNMOUNT) && !this.alive && !this.hrefFlag) {
      this.provide.shadowRoot = null
      this.provide.location = null
      this.lifecycles?.beforeUnmount?.(iframeWindow)
      try {
        iframeWindow.__SANDBOX_UNMOUNT()
      } catch (e) {
        error(e)
      }
      this.lifecycles?.afterUnmount?.(iframeWindow)
      this.mountFlag = false
      this.bus?.$clear()
      // Detach host document / ShadowRoot listeners registered via document.addEventListener
      if (iframeWindow.__SANDBOX_UNMOUNT_DISPOSER__?.size) {
        Array.from(iframeWindow.__SANDBOX_UNMOUNT_DISPOSER__).forEach((fn) => fn())
        iframeWindow.__SANDBOX_UNMOUNT_DISPOSER__.clear()
      }
      if (!this.degrade && this.shadowRoot) {
        if ('adoptedStyleSheets' in this.shadowRoot) {
          try {
            ;(this.shadowRoot as any).adoptedStyleSheets = []
          } catch {
            // ignore
          }
        }
        clearChild(this.shadowRoot)
        clearChild(this.shadowRoot.host)
        this.shadowRoot.host?.removeAttribute(RB_DATA_ATTACH_CSS_FLAG)
        effectModule.removeEventListener(this.head)
        effectModule.removeEventListener(this.body)
      }
      clearChild(this.head)
      clearChild(this.body)
    }
  }

  // Idempotently destroy the sandbox and sever all cross-realm references, listeners, and timers
  public destroy(clearOptions = false) {
    if (this.destroyed) {
      if (clearOptions) deleteSandboxById(this.id, true)
      return
    }
    this.unmount()
    this.destroyed = true

    if (this.pendingIdleIds?.size) {
      this.pendingIdleIds.forEach((id) => cic(id))
      this.pendingIdleIds.clear()
    }
    this.settlePendingStarts()

    // Clean up iframe listeners and disposers before nulling plugins so windowRemoveEventListenerHook still runs
    if (this.iframe) {
      const iframeWindow = this.iframe.contentWindow
      if (iframeWindow?.__SANDBOX_EVENTLISTENER__?.size) {
        Array.from(iframeWindow.__SANDBOX_EVENTLISTENER__).forEach((o) => {
          iframeWindow.removeEventListener(o.type, o.listener, o.options)
        })
        iframeWindow.__SANDBOX_EVENTLISTENER__.clear()
      }

      if (iframeWindow?.__SANDBOX_UNMOUNT_DISPOSER__?.size) {
        Array.from(iframeWindow.__SANDBOX_UNMOUNT_DISPOSER__).forEach((fn) => fn())
        iframeWindow.__SANDBOX_UNMOUNT_DISPOSER__.clear()
      }

      if (iframeWindow?.__SANDBOX_DISPOSER__?.size) {
        Array.from(iframeWindow.__SANDBOX_DISPOSER__).forEach((fn) => fn())
        iframeWindow.__SANDBOX_DISPOSER__.clear()
      }
    }

    if (this.styleSheetElements?.length) {
      this.styleSheetElements.forEach((el) => {
        const styleEl = el as HTMLStyleElement
        if (styleEl._patcher) {
          clearTimeout(styleEl._patcher.timer)
          styleEl._patcher = undefined
        }
        styleEl._hostPatchStyleElement = null
        styleEl._fontPatchStyleElement = null
      })
    }

    if (isFunction((this.bus as any)?.$destroy)) {
      ;(this.bus as any).$destroy()
    } else {
      this.bus?.$clear()
    }

    if (!this.degrade && this.shadowRoot) {
      if ('adoptedStyleSheets' in this.shadowRoot) {
        try {
          ;(this.shadowRoot as any).adoptedStyleSheets = []
        } catch {
          // ignore
        }
      }
      effectModule.removeEventListener(this.head)
      effectModule.removeEventListener(this.body)
      clearChild(this.shadowRoot)
      clearChild(this.shadowRoot.host)
    }

    if (this.el) {
      removeLoading(this.el)
      clearChild(this.el)
      this.el = null as any
    }

    if (this.iframe) {
      const iframeWindow = this.iframe.contentWindow
      try {
        if (this.iframe.contentDocument?.documentElement) {
          this.iframe.contentDocument.documentElement.innerHTML = ''
        }
      } catch {
        // ignore
      }
      if (iframeWindow) {
        try {
          delete (iframeWindow.document as any).head
          delete (iframeWindow.document as any).body
          ;(iframeWindow as any).__SANDBOX = null
          ;(iframeWindow as any).$provide = null
          ;(iframeWindow as any).fetch = null
          ;(iframeWindow as any).__SANDBOX_RAW_WINDOW__ = null
          ;(iframeWindow as any).__SANDBOX_RAW_DOCUMENT_HEAD__ = null
          iframeWindow.close?.()
        } catch {
          // ignore
        }
      }
      this.iframe.parentNode?.removeChild(this.iframe)
      this.iframe = null as any
    }

    this.shadowRoot = null as any
    this.windowProxy = null as any
    this.documentProxy = null as any
    this.locationProxy = null as any
    this.execQueue = null as any
    this.provide = null as any
    this.attrs = null as any
    this.styleSheetElements = null as any
    this.bus = null as any
    this.replace = null as any
    this.fetch = null as any
    this.rawCustomFetch = undefined
    this.execFlag = null as any
    this.mountFlag = null as any
    this.hrefFlag = null as any
    this.document = null as any
    this.head = null as any
    this.body = null as any
    this.elementEventCacheMap = null as any
    this.lifecycles = null as any
    this.plugins = null as any
    this.inject = null as any
    this.prefix = null as any
    this.dynScriptExecutorStack = null as any
    this.preload = null as any
    this.sharedAdoptedSheets = null as any
    this.activeIdleDeadline = null

    if (clearOptions) {
      deleteSandboxById(this.id, true)
    } else {
      deleteSandboxById(this.id)
    }
  }

  // Reattach retained stylesheets when reactivating a sandbox in mount-function mode
  public rebuildStyleSheets(): void {
    const targetHead = this.degrade ? this.document?.head : this.shadowRoot?.head
    if (targetHead && this.styleSheetElements && this.styleSheetElements.length) {
      this.styleSheetElements.forEach((styleSheetElement) => {
        effectModule.restoreRecordedRulesForStyle?.(styleSheetElement as HTMLStyleElement)
        rawElementAppendChild.call(targetHead, styleSheetElement)
      })
    }
    this.patchStyleRules()
  }

  /**
   * Patch sub-app stylesheets:
   * 1. Map :root rules onto :host (and descendant selectors onto html).
   * 2. Hoist @font-face rules outside the ShadowRoot.
   * Uses rawElementAppendChild to bypass interception and avoid duplicate styleSheetElements entries.
   */
  public patchStyleRules(): void {
    if (this.degrade || !this.shadowRoot) return
    // Attach cross-sandbox shared Constructable CSSStyleSheet instances
    if (this.sharedAdoptedSheets?.length && 'adoptedStyleSheets' in this.shadowRoot) {
      try {
        const existing = Array.from((this.shadowRoot as any).adoptedStyleSheets || []) as CSSStyleSheet[]
        const merged = this.sharedAdoptedSheets.concat(
          existing.filter((s) => !this.sharedAdoptedSheets.includes(s))
        )
        ;(this.shadowRoot as any).adoptedStyleSheets = merged
      } catch {
        // ignore
      }
    }
    if (this.shadowRoot.host.hasAttribute(RB_DATA_ATTACH_CSS_FLAG)) return
    const domSheets = Array.from(this.iframe.contentDocument!.querySelectorAll('style')).map(
      (styleSheetElement) => styleSheetElement.sheet
    )
    const allSheets = this.sharedAdoptedSheets?.length ? domSheets.concat(this.sharedAdoptedSheets) : domSheets
    const [hostStyleSheetElement, fontStyleSheetElement] = getPatchStyleElements(allSheets)
    if (hostStyleSheetElement) {
      rawElementAppendChild.call(this.shadowRoot.head, hostStyleSheetElement)
      if (!this.styleSheetElements.includes(hostStyleSheetElement)) {
        this.styleSheetElements.push(hostStyleSheetElement)
      }
    }
    if (fontStyleSheetElement) {
      rawElementAppendChild.call(this.shadowRoot.host, fontStyleSheetElement)
    }
    if (hostStyleSheetElement || fontStyleSheetElement) {
      this.shadowRoot.host.setAttribute(RB_DATA_ATTACH_CSS_FLAG, '')
    }
  }

  constructor(options: ISandboxOptions) {
    this.inject =
      typeof window !== 'undefined' && window.__POWERED_BY_RB__
        ? window.__SANDBOX.inject
        : {
            idToSandboxMap: ID_TO_SANDBOX_CACHE,
            appEventObjMap: APP_EVENT_MAP,
            assetsCacheMap: ASSETS_CACHE_MAP,
            mainHostPath:
              typeof window !== 'undefined' ? window.location.protocol + '//' + window.location.host : 'http://localhost',
          }

    const { name, url, attrs, fiber, degrade, shareStyleSheets, lifecycles, plugins } = options
    this.url = url
    this.id = name
    this.fiber = fiber!
    this.degrade = degrade ?? !IS_PROXY_AND_CUSTOMELEMENT_SUPPORT
    this.shareStyleSheets = Boolean(shareStyleSheets)
    this.dynScriptExecutorStack = Promise.resolve()

    this.bus = new EventBus(this.id)
    this.attrs = attrs || {}
    this.provide = { bus: this.bus }
    this.styleSheetElements = []
    this.execQueue = new FastQueue() as unknown as Function[]
    this.lifecycles = lifecycles || {}
    this.plugins = getPlugins(plugins)

    const { urlElement, appHostPath, appRoutePath } = appRouteParse(url)
    const { mainHostPath } = this.inject

    this.iframe = iframeGenerator(this, { mainHostPath, appHostPath, appRoutePath })

    try {
      const proxies = createProxies(this.degrade, this.iframe, { urlElement, mainHostPath, appHostPath })
      this.windowProxy = proxies.windowProxy!
      this.documentProxy = proxies.documentProxy
      this.locationProxy = proxies.locationProxy
      this.provide.location = this.locationProxy
      addSandboxCacheWithSandbox(this.id, this)
    } catch (err) {
      this.iframe?.parentNode?.removeChild(this.iframe)
      this.iframe = null as any
      throw err
    }
  }
}
