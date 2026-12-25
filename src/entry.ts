import {
  ScriptObject,
  StyleObject,
  processTemplate,
  genLinkReplaceSymbol,
  getInlineStyleReplaceSymbol,
} from './template'
import {
  getDefaultPublicPath,
  getInlineCode,
  error,
  compose,
  getCurUrl,
  useFiber,
  getCleanPathname,
  getAbsolutePath,
} from './utils'
import {
  RB_TIPS_NO_FETCH,
  RB_TIPS_SCRIPT_ERROR_REQUESTED,
  RB_TIPS_CSS_ERROR_REQUESTED,
  RB_TIPS_HTML_ERROR_REQUESTED,
} from './constant'
import { getEffectLoaders, isMatchUrl } from './plugin'
import { Sandbox } from './sandbox'
import { IPlugin, ILoadErrorHandler, IFetchFn, IAssetObject, IPreloadAssetOptions } from './types'

export type ScriptResultList = Array<
  ScriptObject & {
    content$: Promise<string>
  }
>

export type StyleResultList = Array<{
  src: string
  content$: Promise<string>
  ignore?: boolean
  styleId?: number
}>

interface ILruCacheEntry {
  promise: Promise<string>
  bytes: number
}

const hasWindow = typeof window !== 'undefined'

let MAX_ASSET_CACHE_ENTRIES = 200
let MAX_ASSET_CACHE_BYTES = 64 * 1024 * 1024 // Default 64MB byte-budget cap

const internalLruMap = new Map<string, ILruCacheEntry>()
let totalCachedBytes = 0

// Cross-sandbox cache of read-only Constructable CSSStyleSheet instances
export const SHARED_CONSTRUCTED_SHEETS = new Map<string, CSSStyleSheet>()

function isConstructableStyleSheetSupported(): boolean {
  return (
    hasWindow &&
    typeof window.CSSStyleSheet === 'function' &&
    typeof window.CSSStyleSheet.prototype?.replaceSync === 'function'
  )
}

function enforceLruLimits(): void {
  while (
    internalLruMap.size > MAX_ASSET_CACHE_ENTRIES ||
    (totalCachedBytes > MAX_ASSET_CACHE_BYTES && internalLruMap.size > 1)
  ) {
    const oldestKey = internalLruMap.keys().next().value
    if (oldestKey === undefined) break
    const entry = internalLruMap.get(oldestKey)
    if (entry) totalCachedBytes = Math.max(0, totalCachedBytes - entry.bytes)
    internalLruMap.delete(oldestKey)
  }
  if (MAX_ASSET_CACHE_ENTRIES === 0 || MAX_ASSET_CACHE_BYTES === 0) {
    internalLruMap.clear()
    totalCachedBytes = 0
  }
}

function deleteLruEntry(key: string): boolean {
  const existing = internalLruMap.get(key)
  if (!existing) return false
  totalCachedBytes = Math.max(0, totalCachedBytes - existing.bytes)
  return internalLruMap.delete(key)
}

function setLruEntry(key: string, promise: Promise<string>, knownBytes = 0): Promise<string> {
  if (MAX_ASSET_CACHE_ENTRIES === 0 || MAX_ASSET_CACHE_BYTES === 0) {
    return promise
  }
  deleteLruEntry(key)
  const entry: ILruCacheEntry = { promise, bytes: knownBytes }
  internalLruMap.set(key, entry)

  // Account for exact UTF-16 byte size once settled and enforce byte-budget LRU eviction
  if (knownBytes === 0) {
    void promise.then(
      (text) => {
        const current = internalLruMap.get(key)
        if (current === entry && typeof text === 'string') {
          const byteLen = text.length * 2
          entry.bytes = byteLen
          totalCachedBytes += byteLen
          enforceLruLimits()
        }
      },
      () => {
        if (internalLruMap.get(key) === entry) {
          deleteLruEntry(key)
        }
      }
    )
  } else {
    totalCachedBytes += knownBytes
  }

  enforceLruLimits()
  return promise
}

function getLruEntry(key: string): Promise<string> | undefined {
  const entry = internalLruMap.get(key)
  if (!entry) return undefined
  // O(1) native Map recency refresh without triggering V8 dictionary-mode object deoptimizations
  internalLruMap.delete(key)
  internalLruMap.set(key, entry)
  return entry.promise
}

function createLruBackedRecordProxy(): Record<string, Promise<string>> {
  const target: Record<string, Promise<string>> = {}
  return new Proxy(target, {
    get(_t, prop: string | symbol) {
      if (typeof prop !== 'string') return undefined
      return getLruEntry(prop)
    },
    set(_t, prop: string | symbol, value: any) {
      if (typeof prop !== 'string') return true
      if (!value) {
        deleteLruEntry(prop)
      } else {
        setLruEntry(prop, Promise.resolve(value))
      }
      return true
    },
    has(_t, prop: string | symbol) {
      return typeof prop === 'string' && internalLruMap.has(prop)
    },
    deleteProperty(_t, prop: string | symbol) {
      if (typeof prop === 'string') {
        deleteLruEntry(prop)
      }
      return true
    },
    ownKeys() {
      return Array.from(internalLruMap.keys())
    },
    getOwnPropertyDescriptor(_t, prop: string | symbol) {
      if (typeof prop === 'string' && internalLruMap.has(prop)) {
        return {
          enumerable: true,
          configurable: true,
          writable: true,
          value: internalLruMap.get(prop)!.promise,
        }
      }
      return undefined
    },
  })
}

function absorbPlainObjectToLru(rawObj?: Record<string, Promise<string>> | null, proxyRef?: object): void {
  if (!rawObj || rawObj === proxyRef) return
  Object.keys(rawObj).forEach((key) => {
    if (rawObj[key] && !internalLruMap.has(key)) {
      setLruEntry(key, Promise.resolve(rawObj[key]))
    }
  })
}

function initSharedAssetsCache(): Record<string, Promise<string>> {
  if (!hasWindow) return createLruBackedRecordProxy()
  if (window.__POWERED_BY_RB__ && window.__SANDBOX?.inject?.assetsCacheMap) {
    return window.__SANDBOX.inject.assetsCacheMap
  }
  const proxyCache = createLruBackedRecordProxy()
  absorbPlainObjectToLru(window.__RENDER_BOX_ASSETS_CACHE_MAP__, proxyCache)
  absorbPlainObjectToLru(window.__RENDER_BOX_ASSETS_CACHE__, proxyCache)
  window.__RENDER_BOX_ASSETS_CACHE__ = proxyCache
  window.__RENDER_BOX_ASSETS_CACHE_MAP__ = proxyCache
  return proxyCache
}

export const ASSETS_CACHE_MAP: Record<string, Promise<string>> = initSharedAssetsCache()

function syncExternalCacheEntries(targetCache: Record<string, Promise<string>>): Record<string, Promise<string>> {
  if (!hasWindow) return targetCache
  if (window.__RENDER_BOX_ASSETS_CACHE_MAP__ && window.__RENDER_BOX_ASSETS_CACHE_MAP__ !== targetCache) {
    absorbPlainObjectToLru(window.__RENDER_BOX_ASSETS_CACHE_MAP__, targetCache)
    window.__RENDER_BOX_ASSETS_CACHE_MAP__ = targetCache
  }
  if (window.__RENDER_BOX_ASSETS_CACHE__ && window.__RENDER_BOX_ASSETS_CACHE__ !== targetCache) {
    absorbPlainObjectToLru(window.__RENDER_BOX_ASSETS_CACHE__, targetCache)
  }
  window.__RENDER_BOX_ASSETS_CACHE__ = targetCache
  return targetCache
}

export function setAssetCacheLimit(maxEntries: number): void {
  if (typeof maxEntries === 'number' && maxEntries >= 0) {
    MAX_ASSET_CACHE_ENTRIES = maxEntries
    enforceLruLimits()
  }
}

export function getAssetCacheLimit(): number {
  return MAX_ASSET_CACHE_ENTRIES
}

export function setAssetCacheMaxBytes(maxBytes: number): void {
  if (typeof maxBytes === 'number' && maxBytes >= 0) {
    MAX_ASSET_CACHE_BYTES = maxBytes
    enforceLruLimits()
  }
}

export function getAssetCacheMaxBytes(): number {
  return MAX_ASSET_CACHE_BYTES
}

export function getAssetCacheBytes(): number {
  return totalCachedBytes
}

export function clearAssetCache(matcher?: string | RegExp): void {
  syncExternalCacheEntries(ASSETS_CACHE_MAP)
  if (!matcher) {
    internalLruMap.clear()
    totalCachedBytes = 0
    SHARED_CONSTRUCTED_SHEETS.clear()
    return
  }
  Array.from(internalLruMap.keys()).forEach((key) => {
    if (typeof matcher === 'string' ? key === matcher : matcher.test(key)) {
      deleteLruEntry(key)
    }
  })
  Array.from(SHARED_CONSTRUCTED_SHEETS.keys()).forEach((sheetKey) => {
    const rawUrl = sheetKey.split('@@')[0]
    if (typeof matcher === 'string' ? rawUrl === matcher : matcher.test(rawUrl)) {
      SHARED_CONSTRUCTED_SHEETS.delete(sheetKey)
    }
  })
}

if (hasWindow && !window.fetch) {
  error(RB_TIPS_NO_FETCH)
  throw new Error(RB_TIPS_NO_FETCH)
}

const DEFAULT_FETCH_FN: IFetchFn =
  hasWindow && typeof window.fetch === 'function'
    ? window.fetch.bind(window)
    : (((() => Promise.reject(new Error(RB_TIPS_NO_FETCH))) as unknown) as IFetchFn)

export function preloadAsset(url: string, options: IPreloadAssetOptions = {}): Promise<string> {
  if (!url) return Promise.resolve('')
  const cache = syncExternalCacheEntries(ASSETS_CACHE_MAP)
  const { fetch = DEFAULT_FETCH_FN, content, overwrite = false } = options
  if (!overwrite) {
    const existing = cache === ASSETS_CACHE_MAP ? getLruEntry(url) : cache[url]
    if (existing) return existing
  }
  if (content !== undefined) {
    if (MAX_ASSET_CACHE_ENTRIES === 0 || MAX_ASSET_CACHE_BYTES === 0) return Promise.resolve(content)
    const knownBytes = typeof content === 'string' ? content.length * 2 : 0
    const p = Promise.resolve(content).catch((err) => {
      delete cache[url]
      throw err
    })
    return cache === ASSETS_CACHE_MAP ? setLruEntry(url, p, knownBytes) : (cache[url] = p)
  }
  return fetchAssets(url, cache, fetch, undefined, true)
}

function DEFAULT_GET_TEMPLATE<T>(tpl: T): T {
  return tpl
}

export async function processStyleLoader(
  sandbox: Sandbox,
  template: string,
  resolveExternalStyleSheets: () => StyleResultList
): Promise<string> {
  const curUrl = getCurUrl(sandbox.locationProxy)
  const composeStyleLoader = compose(sandbox.plugins.map((plugin) => plugin.styleLoader))
  const canShareSheets = Boolean(
    sandbox.shareStyleSheets && !sandbox.degrade && !sandbox.replace && isConstructableStyleSheetSupported()
  )
  const adoptedSheets: CSSStyleSheet[] = []

  const processedStyleList: StyleResultList = resolveExternalStyleSheets().map(({ src, ignore, styleId, content$ }) => ({
    src,
    ignore,
    styleId,
    content$: content$.then((content) => {
      const transformed = composeStyleLoader(content, src, curUrl)
      if (canShareSheets && src && !ignore && transformed) {
        // Key shared sheets by resolved absolute CSS URL so different app routes share one CSSStyleSheet instance
        const sheetCacheKey = getAbsolutePath(src, curUrl)
        let sharedSheet = SHARED_CONSTRUCTED_SHEETS.get(sheetCacheKey)
        if (!sharedSheet) {
          sharedSheet = new window.CSSStyleSheet()
          sharedSheet.replaceSync(transformed)
          if (SHARED_CONSTRUCTED_SHEETS.size >= MAX_ASSET_CACHE_ENTRIES) {
            const firstKey = SHARED_CONSTRUCTED_SHEETS.keys().next().value
            if (firstKey !== undefined) SHARED_CONSTRUCTED_SHEETS.delete(firstKey)
          }
          SHARED_CONSTRUCTED_SHEETS.set(sheetCacheKey, sharedSheet)
        } else {
          SHARED_CONSTRUCTED_SHEETS.delete(sheetCacheKey)
          SHARED_CONSTRUCTED_SHEETS.set(sheetCacheKey, sharedSheet)
        }
        adoptedSheets.push(sharedSheet)
        return ''
      }
      return transformed
    }),
  }))

  if (canShareSheets) {
    sandbox.sharedAdoptedSheets = adoptedSheets
  }

  const embedHTML = await getEmbedHTML(template, processedStyleList, canShareSheets)
  return sandbox.replace ? sandbox.replace(embedHTML) : embedHTML
}

function sanitizeInlineStyleContent(css: string): string {
  return (css || '').replace(/<\/style>/gi, '<\\/style>')
}

const EMBED_STYLE_PLACEHOLDER_REGEX = /<!--\s*(?:link\s+[\s\S]*?|inline-style-\d+)\s+replaced by \[RB\]\s*-->/g

/**
 * Single-pass O(L + C) replacement for external and inline stylesheet placeholders,
 * eliminating the O(M * (L + C)) quadratic string copies caused by repeated embedHTML.replace() calls.
 */
async function getEmbedHTML(
  template: string,
  styleResultList: StyleResultList,
  stripEmptySharedStyles = false
): Promise<string> {
  if (!styleResultList.length) return template

  const resolvedContents = await Promise.all(styleResultList.map((item) => item.content$))
  const replacementMap = new Map<string, string>()

  for (let index = 0; index < styleResultList.length; index++) {
    const styleResult = styleResultList[index]
    const content = resolvedContents[index]
    if (styleResult.src) {
      const symbol = genLinkReplaceSymbol(styleResult.src)
      if (styleResult.ignore) {
        replacementMap.set(symbol, `<link href="${styleResult.src}" rel="stylesheet" type="text/css">`)
      } else if (!content && stripEmptySharedStyles) {
        replacementMap.set(symbol, '')
      } else {
        replacementMap.set(symbol, `<style href="${styleResult.src}">${sanitizeInlineStyleContent(content)}</style>`)
      }
    } else if (content) {
      const styleId = styleResult.styleId ?? index
      replacementMap.set(
        getInlineStyleReplaceSymbol(styleId),
        `<style href="inline-style-${styleId}">${sanitizeInlineStyleContent(content)}</style>`
      )
    }
  }

  if (replacementMap.size === 0) return template

  return template.replace(EMBED_STYLE_PLACEHOLDER_REGEX, (matched) => {
    return replacementMap.has(matched) ? replacementMap.get(matched)! : matched
  })
}

const isInlineCode = (code?: string) => Boolean(code && code.startsWith('<'))

function fetchAssets(
  src: string,
  cache: Record<string, Promise<string>>,
  fetch: IFetchFn,
  loadError?: ILoadErrorHandler,
  rejectOnError = false
): Promise<string> {
  syncExternalCacheEntries(cache)
  const hit = cache === ASSETS_CACHE_MAP ? getLruEntry(src) : cache[src]
  if (hit) {
    return hit
  }

  const reportError = (e: any) => {
    if (cache === ASSETS_CACHE_MAP) deleteLruEntry(src)
    else delete cache[src]
    const cleanPath = getCleanPathname(src)
    const MSG = cleanPath.endsWith('.css')
      ? RB_TIPS_CSS_ERROR_REQUESTED
      : cleanPath.endsWith('.js')
        ? RB_TIPS_SCRIPT_ERROR_REQUESTED
        : RB_TIPS_HTML_ERROR_REQUESTED

    error(MSG, src, e)
    loadError?.(src, e)
  }

  const rawRequest$ = fetch(src).then((response) => {
    if (response.status >= 400) {
      throw response
    }
    return response.text()
  })

  const canCache = MAX_ASSET_CACHE_ENTRIES > 0 && MAX_ASSET_CACHE_BYTES > 0
  let source$ = rawRequest$

  if (canCache) {
    const cached$ = rawRequest$.catch((err) => {
      if (cache === ASSETS_CACHE_MAP) deleteLruEntry(src)
      else delete cache[src]
      throw err
    })
    source$ = cache === ASSETS_CACHE_MAP ? setLruEntry(src, cached$) : (cache[src] = cached$)
  }

  return source$.catch((err) => {
    reportError(err)
    if (rejectOnError) {
      throw err
    }
    return ''
  })
}

export function getExternalStyleSheets(
  styles: StyleObject[],
  fetch: IFetchFn = DEFAULT_FETCH_FN,
  loadError?: ILoadErrorHandler,
  rejectOnError = false
): StyleResultList {
  return styles.map(({ src, content, ignore, styleId }) => {
    if (content) {
      return { src: '', styleId, content$: Promise.resolve(content) }
    } else if (isInlineCode(src)) {
      return { src: '', styleId, content$: Promise.resolve(getInlineCode(src!)) }
    } else {
      return {
        src: src || '',
        ignore,
        styleId,
        content$: ignore || !src ? Promise.resolve('') : fetchAssets(src, ASSETS_CACHE_MAP, fetch, loadError, rejectOnError),
      }
    }
  })
}

export function getExternalScripts(
  scripts: ScriptObject[],
  fetch: IFetchFn = DEFAULT_FETCH_FN,
  loadError?: ILoadErrorHandler,
  fiber: boolean = true,
  rejectOnError = false
): ScriptResultList {
  return scripts.map((script) => {
    const { src, async, defer, module, ignore } = script
    let content$: Promise<string>
    if ((async || defer) && src && !module && !ignore) {
      content$ = new Promise((resolve, reject) => {
        useFiber(fiber, () => fetchAssets(src, ASSETS_CACHE_MAP, fetch, loadError, rejectOnError).then(resolve, reject))
      })
    } else if ((module && src) || ignore) {
      content$ = Promise.resolve('')
    } else if (!src) {
      content$ = Promise.resolve(script.content || '')
    } else {
      content$ = fetchAssets(src, ASSETS_CACHE_MAP, fetch, loadError, rejectOnError)
    }
    const nextScript = { ...script }
    if (module && !async) nextScript.defer = true
    return { ...nextScript, content$ }
  })
}

interface ImportHTMLOptions {
  url?: string
  html?: string | boolean
  fetch?: IFetchFn
  fiber?: boolean
  plugins?: Array<IPlugin>
  loadError?: ILoadErrorHandler
  assets?: Array<string | IAssetObject>
}

export interface IHTMLParseResult {
  template: string
  assetPublicPath: string
  resolveExternalScripts: () => ScriptResultList
  resolveExternalStyleSheets: () => StyleResultList
}

const DEFAULT_HTML = `<!DOCTYPE html><html><head></head><body><div id="root"></div></body></html>`

type IGetHTMLParseResultOptions = ImportHTMLOptions & {
  htmlLoader: (...args: any[]) => string
  excludes: ReturnType<typeof getEffectLoaders>
  ignores: ReturnType<typeof getEffectLoaders>
  scripts: ScriptObject[]
  styles: StyleObject[]
}

function resolveAssetUrl(rawSrc: string, baseURI: string): string {
  if (!rawSrc) return ''
  if (rawSrc.startsWith('//') || /^https?:\/\//i.test(rawSrc)) return rawSrc
  try {
    return baseURI ? new URL(rawSrc, baseURI).toString() : rawSrc
  } catch {
    return rawSrc
  }
}

/**
 * Parse entry HTML and merge additional assets directly on strings (zero DOMParser round-trip or outerHTML serialization).
 */
async function getHTMLParseResult(options: IGetHTMLParseResultOptions): Promise<IHTMLParseResult> {
  const {
    url,
    htmlLoader,
    loadError,
    excludes,
    ignores,
    fiber = true,
    fetch = DEFAULT_FETCH_FN,
    scripts: externalScripts,
    styles: externalStyles,
  } = options
  let html = options.html as any

  if (html === true) html = DEFAULT_HTML
  if (!html) html = url ? fetchAssets(url, ASSETS_CACHE_MAP, fetch, loadError) : DEFAULT_HTML

  const rawHtml: string = await Promise.resolve(html)
  const assetPublicPath = getDefaultPublicPath(url)
  const loadedHtml = htmlLoader(rawHtml)

  const { template: baseTemplate, scripts: parsedScripts, styles: parsedStyles } = processTemplate(
    loadedHtml,
    assetPublicPath
  )

  const extraHeadPlaceholders: string[] = []

  for (let i = 0; i < externalStyles.length; i++) {
    const { src, content, ignore } = externalStyles[i]
    if (src) {
      const fullSrc = resolveAssetUrl(src, assetPublicPath)
      parsedStyles.push({ src: fullSrc, ...(ignore ? { ignore: true } : {}) })
      extraHeadPlaceholders.push(genLinkReplaceSymbol(fullSrc))
    } else if (content) {
      const styleId = parsedStyles.length
      const styleObj: StyleObject = { src: '', content }
      Object.defineProperty(styleObj, 'styleId', { value: styleId, enumerable: false, configurable: true })
      parsedStyles.push(styleObj)
      extraHeadPlaceholders.push(getInlineStyleReplaceSymbol(styleId))
    }
  }

  for (let i = 0; i < externalScripts.length; i++) {
    const { src, content, ignore } = externalScripts[i]
    if (!src && !content) continue
    const fullSrc = src ? resolveAssetUrl(src, assetPublicPath) : ''
    parsedScripts.push({
      src: fullSrc,
      ...(content ? { content } : {}),
      module: false,
      crossorigin: false,
      crossoriginType: '',
      attrs: fullSrc ? { src: fullSrc } : {},
      ...(ignore ? { ignore: true } : {}),
    })
  }

  let template = baseTemplate
  if (extraHeadPlaceholders.length > 0) {
    const injected = extraHeadPlaceholders.join('')
    if (/<\/head>/i.test(template)) {
      template = template.replace(/<\/head>/i, () => `${injected}</head>`)
    } else {
      template = injected + template
    }
  }

  const scripts = parsedScripts
    .filter((script) => !script.src || !isMatchUrl(script.src, excludes))
    .map((script) => ({
      ...script,
      ignore: Boolean(script.ignore || (script.src && isMatchUrl(script.src, ignores))),
    }))

  const styles = parsedStyles
    .map((style, index) => {
      const next: StyleObject = {
        ...style,
        ignore: Boolean(style.ignore || (style.src && isMatchUrl(style.src, ignores))),
      }
      Object.defineProperty(next, 'styleId', {
        value: style.styleId ?? index,
        enumerable: false,
        configurable: true,
      })
      return next
    })
    .filter((style) => !style.src || !isMatchUrl(style.src, excludes))

  return {
    template,
    assetPublicPath,
    resolveExternalScripts: () => getExternalScripts(scripts, fetch, loadError, fiber),
    resolveExternalStyleSheets: () => getExternalStyleSheets(styles, fetch, loadError),
  }
}

export function separateAssets(assets: Array<string | IAssetObject>) {
  const fn = (r: string | IAssetObject, type: '.css' | '.js') => {
    if (typeof r === 'string') {
      return getCleanPathname(r).endsWith(type) ? { src: r } : null
    }
    if (!r || typeof r !== 'object') return null
    const { src, ...others } = r as IAssetObject
    if (src === type) return others
    if (src && getCleanPathname(src).endsWith(type)) return r
    return null
  }
  const styles = assets.map((r) => fn(r, '.css')).filter(Boolean) as StyleObject[]
  const scripts = assets.map((r) => fn(r, '.js')).filter(Boolean) as ScriptObject[]
  return { styles, scripts }
}

export function importHTML(options_: ImportHTMLOptions): Promise<IHTMLParseResult> {
  const { url, html, fetch = DEFAULT_FETCH_FN, fiber = true, plugins, assets = [], loadError } = options_

  const htmlLoader = plugins ? compose(plugins.map((plugin) => plugin.htmlLoader)) : DEFAULT_GET_TEMPLATE
  const excludes = getEffectLoaders('excludes', plugins)
  const ignores = getEffectLoaders('ignores', plugins)
  const { styles, scripts } = separateAssets(assets)

  const options = { url, html, htmlLoader, fetch, fiber, loadError, excludes, ignores, styles, scripts }

  return getHTMLParseResult(options)
}
