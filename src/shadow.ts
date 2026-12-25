import {
  RB_APP_ID,
  RB_IFRAME_CLASS,
  RB_SHADE_STYLE,
  CONTAINER_POSITION_DATA_FLAG,
  CONTAINER_OVERFLOW_DATA_FLAG,
  LOADING_DATA_FLAG,
  RB_LOADING_STYLE,
  RB_LOADING_SVG,
} from './constant'
import {
  getSandboxById,
  rawAppendChild,
  rawElementAppendChild,
  rawElementRemoveChild,
  relativeElementTagAttrMap,
} from './common'
import { getExternalStyleSheets } from './entry'
import { Sandbox } from './sandbox'
import { patchElementEffect, hasPatchElementPluginHook } from './iframe'
import { patchRenderEffect } from './effect'
import { getStyleLoader, getPresetLoaders } from './plugin'
import { getAbsolutePath, getContainer, getCurUrl, setAttrsToElement } from './utils'

const CSS_SELECTOR_MAP: Record<string, string> = {
  ':root': ':host',
}

const RENDER_BOX_ROOT = 'render-box-root-x'

// Custom element wrapper providing ShadowDOM isolation and connected/disconnected lifecycle hooks
export function defineRenderBoxRootWebComponent() {
  if (typeof window === 'undefined') return
  if (!window.customElements || !window.customElements.define || window.customElements.get(RENDER_BOX_ROOT)) return

  class RenderBoxRoot extends HTMLElement {
    connectedCallback(): void {
      if (this.shadowRoot) return
      const sandbox = getSandboxById(this.getAttribute(RB_APP_ID) || '')
      if (!sandbox || sandbox.destroyed || !sandbox.iframe?.contentWindow) return
      const shadowRoot = this.attachShadow({ mode: 'open' })
      patchElementEffect(shadowRoot, sandbox.iframe.contentWindow)
      sandbox.shadowRoot = shadowRoot
    }

    disconnectedCallback(): void {
      const sandbox = getSandboxById(this.getAttribute(RB_APP_ID) || '')
      if (!sandbox || sandbox.destroyed) return
      sandbox.unmount()
    }
  }

  window.customElements.define(RENDER_BOX_ROOT, RenderBoxRoot)
}

export function createRenderBoxRootWebComponent(id: string): HTMLElement {
  defineRenderBoxRootWebComponent()
  const contentElement = window.document.createElement(RENDER_BOX_ROOT)
  contentElement.setAttribute(RB_APP_ID, id)
  contentElement.classList.add(RB_IFRAME_CLASS)
  return contentElement
}

function findDirectLoadingChild(container: HTMLElement): HTMLElement | null {
  for (let i = 0; i < container.children.length; i++) {
    const child = container.children[i] as HTMLElement
    if (child.tagName === 'DIV' && child.hasAttribute(LOADING_DATA_FLAG)) {
      return child
    }
  }
  return null
}

// Mount prepared element into the target container
export function renderElementToContainer(
  element: Element | ChildNode,
  selectorOrElement?: string | HTMLElement | null
): HTMLElement {
  const container = getContainer(selectorOrElement)
  if (container && !container.contains(element)) {
    // Inspect only direct children for loading placeholder to avoid matching nested sandboxes' loaders
    if (!findDirectLoadingChild(container)) {
      clearChild(container)
    }
    if (element) {
      rawElementAppendChild.call(container, element)
    }
  }
  return container!
}

function createIframeContainer(id: string, attrs: Record<string, any> = {}): HTMLIFrameElement {
  const iframe = document.createElement('iframe')
  const style = ['height:100%;width:100%', attrs.style].filter(Boolean).join(';')
  setAttrsToElement(iframe, { seamless: '', scrolling: 'no', frameborder: '0', ...attrs, style, [RB_APP_ID]: id })
  return iframe
}

// Mount and initialize a visible render iframe for degrade mode
export function initRenderIframeAndContainer(
  id: string,
  parent: string | HTMLElement,
  attrs: Record<string, any> = {}
): {
  iframe: HTMLIFrameElement
  container: HTMLElement
} {
  const iframe = createIframeContainer(id, attrs)
  const container = renderElementToContainer(iframe, parent)
  iframe.contentDocument!.open()
  iframe.contentDocument!.write('<!DOCTYPE html><html><head></head><body></body></html>')
  iframe.contentDocument!.close()
  return { iframe, container }
}

async function processStyleLoaderForTemplate(sandbox: Sandbox, html: HTMLHtmlElement): Promise<HTMLHtmlElement> {
  const document = sandbox.iframe.contentDocument!
  const { plugins, replace, locationProxy } = sandbox
  const styleLoader = getStyleLoader({ plugins, replace })
  const beforeStyleLoaders = getPresetLoaders('beforeStyleLoaders', plugins) || []
  const afterStyleLoaders = getPresetLoaders('afterStyleLoaders', plugins) || []
  const curUrl = getCurUrl(locationProxy)

  return await Promise.all([
    Promise.all(
      getExternalStyleSheets(beforeStyleLoaders as any, sandbox.fetch, sandbox.lifecycles?.loadError).map(
        ({ src, content$ }) => content$.then((content) => ({ src, content }))
      )
    ).then((contentList) => {
      contentList.forEach(({ src, content }) => {
        if (!content) return
        const styleElement = document.createElement('style')
        styleElement.setAttribute('type', 'text/css')
        styleElement.appendChild(document.createTextNode(styleLoader(content, src, curUrl)))
        const head = html.querySelector('head')
        const body = html.querySelector('body')
        html.insertBefore(styleElement, head || body || html.firstChild)
      })
    }),
    Promise.all(
      getExternalStyleSheets(afterStyleLoaders as any, sandbox.fetch, sandbox.lifecycles?.loadError).map(
        ({ src, content$ }) => content$.then((content) => ({ src, content }))
      )
    ).then((contentList) => {
      contentList.forEach(({ src, content }) => {
        if (!content) return
        const styleElement = document.createElement('style')
        styleElement.setAttribute('type', 'text/css')
        styleElement.appendChild(document.createTextNode(styleLoader(content, src, curUrl)))
        html.appendChild(styleElement)
      })
    }),
  ]).then(
    () => html,
    () => html
  )
}

// Replace html head/body by moving children directly (avoiding cloneNode + removeChild DOM churn)
function replaceHeadAndBody(html: HTMLHtmlElement, head: HTMLHeadElement, body: HTMLBodyElement): HTMLHtmlElement {
  const headElement = html.querySelector('head')
  const bodyElement = html.querySelector('body')
  if (headElement && head) {
    while (headElement.firstChild) {
      rawAppendChild.call(head, headElement.firstChild)
    }
    headElement.parentNode?.replaceChild(head, headElement)
  }
  if (bodyElement && body) {
    while (bodyElement.firstChild) {
      rawAppendChild.call(body, bodyElement.firstChild)
    }
    bodyElement.parentNode?.replaceChild(body, bodyElement)
  }
  return html
}

// Parse template string into a patched HTMLHtmlElement
function renderTemplateToHtml(iframeWindow: Window, template: string): HTMLHtmlElement {
  const sandbox = iframeWindow.__SANDBOX
  const { head, body, alive, execFlag } = sandbox
  const document = iframeWindow.document
  let html = document.createElement('html')
  html.innerHTML = template || ''

  // Ensure <head> and <body> always exist (supporting HTML fragment templates) so sandbox.head/body are never null
  if (!html.querySelector('head')) {
    const newHead = document.createElement('head')
    html.insertBefore(newHead, html.firstChild)
  }
  if (!html.querySelector('body')) {
    const newBody = document.createElement('body')
    html.appendChild(newBody)
  }

  // Reuse the same head and body nodes across re-renders to preserve cached element references
  if (!alive && execFlag && head && body) {
    html = replaceHeadAndBody(html, head, body)
  } else {
    sandbox.head = html.querySelector('head')!
    sandbox.body = html.querySelector('body')!
  }

  // Fast path: without custom patchElementHook plugins, nodes inherit ownerDocument/baseURI via Node.prototype;
  // use native selector queries only on img/a/source tags instead of walking the entire DOM tree in JS.
  if (!hasPatchElementPluginHook(sandbox.plugins)) {
    const baseURI = html.baseURI || ''
    const relativeNodes = html.querySelectorAll('img[src], a[href], source[src]')
    for (let i = 0; i < relativeNodes.length; i++) {
      const el = relativeNodes[i] as HTMLElement
      const relativeAttr = relativeElementTagAttrMap[el.tagName]
      if (relativeAttr) {
        const rawAttrUrl = el.getAttribute(relativeAttr)
        if (rawAttrUrl) {
          el.setAttribute(relativeAttr, getAbsolutePath(rawAttrUrl, el.baseURI || baseURI, true))
        }
      }
    }
    return html
  }

  const ElementIterator = document.createTreeWalker(html, NodeFilter.SHOW_ELEMENT, null, false)
  let nextElement = ElementIterator.currentNode as HTMLElement | null
  while (nextElement) {
    patchElementEffect(nextElement, iframeWindow)
    const relativeAttr = relativeElementTagAttrMap[nextElement.tagName]
    if (relativeAttr) {
      const rawAttrUrl = nextElement.getAttribute(relativeAttr)
      if (rawAttrUrl) {
        nextElement.setAttribute(relativeAttr, getAbsolutePath(rawAttrUrl, nextElement.baseURI || '', true))
      }
    }
    nextElement = ElementIterator.nextNode() as HTMLElement | null
  }

  return html
}

// Render processed HTML template into the sandbox ShadowRoot
export async function renderTemplateToShadowRoot(
  shadowRoot: ShadowRoot,
  iframeWindow: Window,
  template: string
): Promise<void> {
  const html = renderTemplateToHtml(iframeWindow, template)
  // Apply beforeStyleLoaders and afterStyleLoaders
  const processedHtml = await processStyleLoaderForTemplate(iframeWindow.__SANDBOX, html)
  if (!iframeWindow.__SANDBOX || iframeWindow.__SANDBOX.destroyed) return
  // Ensure custom element host is block-level and inner <html> establishes a positioning context so
  // Popper / Floating UI / AntD absolute popups match offsetParent accurately without affecting position:fixed modals
  if (shadowRoot.host && (shadowRoot.host as HTMLElement).style && !(shadowRoot.host as HTMLElement).style.display) {
    ;(shadowRoot.host as HTMLElement).style.display = 'block'
  }
  if (!processedHtml.style.position) {
    processedHtml.style.position = 'relative'
  }
  // change ownerDocument
  rawAppendChild.call(shadowRoot, processedHtml)
  const shade = document.createElement('div')
  shade.setAttribute('style', RB_SHADE_STYLE)
  processedHtml.insertBefore(shade, processedHtml.firstChild)
  shadowRoot.head = shadowRoot.querySelector('head')!
  shadowRoot.body = shadowRoot.querySelector('body')!

  // Patch html.parentNode to return iframeWindow.document
  if (shadowRoot.firstChild) {
    Object.defineProperty(shadowRoot.firstChild, 'parentNode', {
      enumerable: true,
      configurable: true,
      get: () => iframeWindow?.document ?? null,
    })
  }

  patchRenderEffect(shadowRoot, iframeWindow.__SANDBOX.id, false)
}

// Render processed HTML template into the visible degrade iframe
export async function renderTemplateToIframe(
  renderDocument: Document,
  iframeWindow: Window,
  template: string
): Promise<void> {
  const html = renderTemplateToHtml(iframeWindow, template)
  const processedHtml = await processStyleLoaderForTemplate(iframeWindow.__SANDBOX, html)
  if (!iframeWindow.__SANDBOX || iframeWindow.__SANDBOX.destroyed) return
  renderDocument.replaceChild(processedHtml, renderDocument.documentElement)

  // Patch html.parentNode to return iframeWindow.document
  Object.defineProperty(renderDocument.documentElement, 'parentNode', {
    enumerable: true,
    configurable: true,
    get: () => iframeWindow?.document ?? null,
  })

  patchRenderEffect(renderDocument, iframeWindow.__SANDBOX.id, true)
}

// Remove all child nodes from a container or ShadowRoot
export function clearChild(root?: ShadowRoot | Node | null): void {
  while (root?.firstChild) {
    rawElementRemoveChild.call(root, root.firstChild)
  }
}

// Attach loading placeholder to the mount container
export function addLoading(el: string | HTMLElement | undefined, loading?: HTMLElement): void {
  const container = getContainer(el)
  if (!container) return
  clearChild(container)
  // Stabilize container layout during loading while recording only original inline styles for exact restoration
  let containerStyles: CSSStyleDeclaration | null = null
  try {
    containerStyles = window.getComputedStyle(container)
  } catch {
    return
  }
  if (!containerStyles.position || containerStyles.position === 'static') {
    container.setAttribute(CONTAINER_POSITION_DATA_FLAG, container.style.getPropertyValue('position') || 'static')
    container.setAttribute(CONTAINER_OVERFLOW_DATA_FLAG, container.style.getPropertyValue('overflow'))
    container.style.setProperty('position', 'relative')
    container.style.setProperty('overflow', 'hidden')
  } else if (['relative', 'sticky'].includes(containerStyles.position)) {
    container.setAttribute(CONTAINER_OVERFLOW_DATA_FLAG, container.style.getPropertyValue('overflow'))
    container.style.setProperty('overflow', 'hidden')
  }
  const loadingContainer = document.createElement('div')
  loadingContainer.setAttribute(LOADING_DATA_FLAG, '')
  loadingContainer.setAttribute('style', RB_LOADING_STYLE)
  if (loading) loadingContainer.appendChild(loading)
  else loadingContainer.innerHTML = RB_LOADING_SVG
  container.appendChild(loadingContainer)
}

// Remove loading placeholder and restore original container inline styles
export function removeLoading(el?: HTMLElement | null): void {
  if (!el) return
  const positionFlag = el.getAttribute(CONTAINER_POSITION_DATA_FLAG)
  const overflowFlag = el.getAttribute(CONTAINER_OVERFLOW_DATA_FLAG)
  if (positionFlag !== null) {
    positionFlag === 'static' || !positionFlag
      ? el.style.removeProperty('position')
      : el.style.setProperty('position', positionFlag)
  }
  if (overflowFlag !== null) {
    overflowFlag ? el.style.setProperty('overflow', overflowFlag) : el.style.removeProperty('overflow')
  }
  el.removeAttribute(CONTAINER_POSITION_DATA_FLAG)
  el.removeAttribute(CONTAINER_OVERFLOW_DATA_FLAG)
  const loadingContainer = findDirectLoadingChild(el)
  if (loadingContainer) {
    el.removeChild(loadingContainer)
  }
}

function collectCssPatchRules(
  cssRules: CSSRuleList | CSSRule[],
  rootStyleRules: string[],
  fontStyleRules: string[]
): void {
  const rootStyleReg = /:root(?![\w-])/
  const STYLE_RULE = typeof CSSRule !== 'undefined' ? CSSRule.STYLE_RULE : 1
  const FONT_FACE_RULE = typeof CSSRule !== 'undefined' ? CSSRule.FONT_FACE_RULE : 5

  for (let j = 0; j < cssRules.length; j++) {
    const rule = cssRules[j] as CSSRule & { selectorText?: string; cssRules?: CSSRuleList }

    // Fast short-circuit: inspect lightweight selectorText first and skip C++ rule.cssText serialization when :root is absent
    if (rule.type === STYLE_RULE) {
      const selector = rule.selectorText
      if (!selector || !selector.includes(':root')) continue
      const cssRuleText = rule.cssText || ''
      if (rootStyleReg.test(cssRuleText)) {
        rootStyleRules.push(
          cssRuleText.replace(/:root(?![\w-])(\s*[,{])?/g, (_match, delimiter) =>
            delimiter ? `${CSS_SELECTOR_MAP[':root']}${delimiter}` : 'html'
          )
        )
      }
      continue
    }

    if (rule.type === FONT_FACE_RULE) {
      fontStyleRules.push(rule.cssText)
      continue
    }

    const cssRuleText = rule.cssText || ''
    if (rootStyleReg.test(cssRuleText)) {
      rootStyleRules.push(
        cssRuleText.replace(/:root(?![\w-])(\s*[,{])?/g, (_match, delimiter) =>
          delimiter ? `${CSS_SELECTOR_MAP[':root']}${delimiter}` : 'html'
        )
      )
    }
    if (rule.cssRules && rule.cssRules.length > 0) {
      for (let k = 0; k < rule.cssRules.length; k++) {
        if (rule.cssRules[k].type === FONT_FACE_RULE) {
          fontStyleRules.push(rule.cssRules[k].cssText)
        }
      }
    }
  }
}

// Extract :root -> :host and @font-face patch <style> elements from collected stylesheets
export function getPatchStyleElements(
  rootStyleSheets: Array<CSSStyleSheet | null | undefined>
): Array<HTMLStyleElement | null> {
  const rootStyleRules: string[] = []
  const fontStyleRules: string[] = []

  for (let i = 0; i < rootStyleSheets.length; i++) {
    const sheet = rootStyleSheets[i]
    if (!sheet) continue

    // O(1) source text pre-filter: skip entire stylesheet without touching sheet.cssRules if neither :root nor @font-face appears
    const ownerStyle = (sheet as CSSStyleSheet).ownerNode as HTMLStyleElement | null
    if (ownerStyle && ownerStyle.tagName === 'STYLE' && !ownerStyle._recordedRules?.length) {
      const rawCss = ownerStyle.textContent || ''
      if (rawCss && !rawCss.includes(':root') && !rawCss.includes('@font-face')) {
        continue
      }
    }

    let cssRules: CSSRuleList | null = null
    try {
      cssRules = sheet.cssRules
    } catch {
      // Ignore SecurityError when reading cssRules of cross-origin stylesheets without CORS
      continue
    }
    if (cssRules) {
      collectCssPatchRules(cssRules, rootStyleRules, fontStyleRules)
    }
  }

  let rootStyleSheetElement: HTMLStyleElement | null = null
  let fontStyleSheetElement: HTMLStyleElement | null = null

  if (rootStyleRules.length) {
    rootStyleSheetElement = window.document.createElement('style')
    rootStyleSheetElement.innerHTML = rootStyleRules.join('')
  }

  if (fontStyleRules.length) {
    fontStyleSheetElement = window.document.createElement('style')
    fontStyleSheetElement.innerHTML = fontStyleRules.join('')
  }

  return [rootStyleSheetElement, fontStyleSheetElement]
}
