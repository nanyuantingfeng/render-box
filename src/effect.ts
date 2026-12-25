import { getExternalStyleSheets, getExternalScripts } from './entry'
import {
  getSandboxById,
  rawAppendChild,
  rawElementAppendChild,
  rawElementContains,
  rawElementRemoveChild,
  rawHeadInsertBefore,
  rawBodyInsertBefore,
  rawDocumentQuerySelector,
  rawAddEventListener,
  rawRemoveEventListener,
} from './common'
import {
  isFunction,
  isHijackingTag,
  warn,
  nextTick,
  getCurUrl,
  execHooks,
  isScriptElement,
  isStyleElement,
  setTagToScript,
  getTagFromScript,
  setAttrsToElement,
  useFiber,
  escapeCssAttrValue,
  getCleanPathname,
  normalizeCaptureOption,
} from './utils'
import { insertScriptToIframe, patchElementEffect } from './iframe'
import { Sandbox } from './sandbox'
import { getPatchStyleElements } from './shadow'
import { getStyleLoader, getEffectLoaders, isMatchUrl } from './plugin'
import { RB_SCRIPT_ID, RB_DATA_FLAG, RB_TIPS_REPEAT_RENDER, RB_TIPS_NO_SCRIPT } from './constant'
import { ScriptObject, parseTagAttributes } from './template'

function patchCustomEvent(
  e: CustomEvent,
  elementGetter: () => HTMLScriptElement | HTMLLinkElement | null
): CustomEvent {
  Object.defineProperties(e, {
    srcElement: {
      configurable: true,
      get: elementGetter,
    },
    target: {
      configurable: true,
      get: elementGetter,
    },
  })

  return e
}

// Manually dispatch synthetic load/error events on proxied script/link elements
function manualInvokeElementEvent(element: HTMLLinkElement | HTMLScriptElement, event: string): void {
  const customEvent = new CustomEvent(event)
  const patchedEvent = patchCustomEvent(customEvent, () => element)
  if (isFunction((element as any)[`on${event}`])) {
    ;(element as any)[`on${event}`](patchedEvent)
  } else {
    element.dispatchEvent(patchedEvent)
  }
}

function syncStylesheetDisabled(stylesheetElement: HTMLStyleElement, disabled: boolean) {
  const next = Boolean(disabled)
  ;(stylesheetElement as any).disabled = next
  if (stylesheetElement.sheet) {
    stylesheetElement.sheet.disabled = next
  }
  if (stylesheetElement._hostPatchStyleElement) {
    ;(stylesheetElement._hostPatchStyleElement as any).disabled = next
    if (stylesheetElement._hostPatchStyleElement.sheet) {
      stylesheetElement._hostPatchStyleElement.sheet.disabled = next
    }
  }
}

/**
 * Per-element throttled :root / @font-face style patcher:
 * 1. Reuses a single _hostPatchStyleElement / _fontPatchStyleElement to prevent DOM node leaks on repeated updates.
 * 2. Mounts patch <style> nodes via rawElementAppendChild to bypass interception and avoid duplicate styleSheetElements entries.
 * 3. Registers its timer with the sandbox disposer so destroy() cancels it cleanly without post-destroy null dereferences.
 */
function handleStylesheetElementPatch(stylesheetElement: HTMLStyleElement, sandbox: Sandbox) {
  if (!sandbox || sandbox.destroyed || sandbox.degrade) return
  const hasCssContent = Boolean(stylesheetElement.innerHTML || stylesheetElement._recordedRules?.length)
  if (!hasCssContent) return

  const disposers = sandbox.iframe?.contentWindow?.__SANDBOX_DISPOSER__

  if (stylesheetElement._patcher) {
    clearTimeout(stylesheetElement._patcher.timer)
    disposers?.delete(stylesheetElement._patcher.dispose)
    stylesheetElement._patcher = undefined
  }

  const runPatch = () => {
    if (stylesheetElement._patcher) {
      disposers?.delete(stylesheetElement._patcher.dispose)
      stylesheetElement._patcher = undefined
    }
    if (!sandbox || sandbox.destroyed || !sandbox.shadowRoot) return
    const [hostStyleSheetElement, fontStyleSheetElement] = getPatchStyleElements([stylesheetElement.sheet])

    if (hostStyleSheetElement) {
      if (stylesheetElement._hostPatchStyleElement?.isConnected) {
        stylesheetElement._hostPatchStyleElement.innerHTML = hostStyleSheetElement.innerHTML
      } else {
        stylesheetElement._hostPatchStyleElement = hostStyleSheetElement
        rawElementAppendChild.call(sandbox.shadowRoot.head, hostStyleSheetElement)
      }
      if (stylesheetElement.disabled || stylesheetElement.sheet?.disabled) {
        syncStylesheetDisabled(stylesheetElement, true)
      }
    } else if (stylesheetElement._hostPatchStyleElement) {
      stylesheetElement._hostPatchStyleElement.parentNode?.removeChild(stylesheetElement._hostPatchStyleElement)
      stylesheetElement._hostPatchStyleElement = null
    }

    if (fontStyleSheetElement) {
      if (stylesheetElement._fontPatchStyleElement?.isConnected) {
        stylesheetElement._fontPatchStyleElement.innerHTML = fontStyleSheetElement.innerHTML
      } else {
        stylesheetElement._fontPatchStyleElement = fontStyleSheetElement
        rawElementAppendChild.call(sandbox.shadowRoot.host, fontStyleSheetElement)
      }
    } else if (stylesheetElement._fontPatchStyleElement) {
      stylesheetElement._fontPatchStyleElement.parentNode?.removeChild(stylesheetElement._fontPatchStyleElement)
      stylesheetElement._fontPatchStyleElement = null
    }
  }

  const timer = setTimeout(runPatch, 32)
  const dispose = () => {
    clearTimeout(timer)
    stylesheetElement._patcher = undefined
  }
  disposers?.add(dispose)
  stylesheetElement._patcher = { timer, dispose }
}

function cleanupRemovedStylesheet(stylesheetElement: HTMLStyleElement, sandbox: Sandbox | null) {
  if (stylesheetElement._patcher) {
    clearTimeout(stylesheetElement._patcher.timer)
    sandbox?.iframe?.contentWindow?.__SANDBOX_DISPOSER__?.delete(stylesheetElement._patcher.dispose)
    stylesheetElement._patcher = undefined
  }
  if (stylesheetElement._hostPatchStyleElement) {
    stylesheetElement._hostPatchStyleElement.parentNode?.removeChild(stylesheetElement._hostPatchStyleElement)
    stylesheetElement._hostPatchStyleElement = null
  }
  if (stylesheetElement._fontPatchStyleElement) {
    stylesheetElement._fontPatchStyleElement.parentNode?.removeChild(stylesheetElement._fontPatchStyleElement)
    stylesheetElement._fontPatchStyleElement = null
  }
  if (sandbox?.styleSheetElements) {
    const idx = sandbox.styleSheetElements.indexOf(stylesheetElement)
    if (idx !== -1) sandbox.styleSheetElements.splice(idx, 1)
  }
}

// Intercept style element mutations (supporting CSS-in-JS sheet.insertRule / deleteRule without double insertion or O(N^2) reparsing)
function patchStylesheetElement(
  stylesheetElement: HTMLStyleElement,
  styleLoader: (code: string, url: string, base: string) => string,
  sandbox: Sandbox,
  curUrl: string
) {
  if (stylesheetElement._hasPatchStyle) return
  const innerHTMLDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')
  const innerTextDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'innerText')
  const textContentDescriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')

  function patchSheetRules() {
    const sheet = stylesheetElement.sheet as (CSSStyleSheet & { _rbPatched?: boolean }) | null
    if (!sheet || sheet._rbPatched) return
    const rawInsertRule = sheet.insertRule
    const rawDeleteRule = sheet.deleteRule
    if (isFunction(rawInsertRule)) {
      sheet.insertRule = (rule: string, index?: number): number => {
        const processedRule = styleLoader(rule, '', curUrl)
        const insertedIdx = rawInsertRule.call(sheet, processedRule, index)
        stylesheetElement._recordedRules = stylesheetElement._recordedRules || []
        const targetIdx =
          typeof insertedIdx === 'number' && insertedIdx >= 0
            ? insertedIdx
            : stylesheetElement._recordedRules.length
        stylesheetElement._recordedRules.splice(targetIdx, 0, processedRule)
        nextTick(() => handleStylesheetElementPatch(stylesheetElement, sandbox))
        return insertedIdx
      }
    }
    if (isFunction(rawDeleteRule)) {
      sheet.deleteRule = (index: number): void => {
        rawDeleteRule.call(sheet, index)
        if (stylesheetElement._recordedRules && index >= 0 && index < stylesheetElement._recordedRules.length) {
          stylesheetElement._recordedRules.splice(index, 1)
        }
        nextTick(() => handleStylesheetElementPatch(stylesheetElement, sandbox))
      }
    }
    sheet._rbPatched = true
  }

  patchSheetRules()

  if (innerHTMLDescriptor) {
    Object.defineProperties(stylesheetElement, {
      innerHTML: {
        configurable: true,
        get: function () {
          return innerHTMLDescriptor.get!.call(stylesheetElement)
        },
        set: function (code: string) {
          stylesheetElement._recordedRules = undefined
          innerHTMLDescriptor.set!.call(stylesheetElement, styleLoader(code, '', curUrl))
          patchSheetRules()
          nextTick(() => handleStylesheetElementPatch(stylesheetElement, sandbox))
        },
      },
    })
  }

  Object.defineProperties(stylesheetElement, {
    innerText: {
      configurable: true,
      get: function () {
        return innerTextDescriptor?.get ? innerTextDescriptor.get.call(stylesheetElement) : stylesheetElement.textContent
      },
      set: function (code: string) {
        stylesheetElement._recordedRules = undefined
        if (innerTextDescriptor?.set) {
          innerTextDescriptor.set.call(stylesheetElement, styleLoader(code, '', curUrl))
        } else if (textContentDescriptor?.set) {
          textContentDescriptor.set.call(stylesheetElement, styleLoader(code, '', curUrl))
        }
        patchSheetRules()
        nextTick(() => handleStylesheetElementPatch(stylesheetElement, sandbox))
      },
    },
    textContent: {
      configurable: true,
      get: function () {
        return textContentDescriptor.get!.call(stylesheetElement)
      },
      set: function (code: string) {
        stylesheetElement._recordedRules = undefined
        textContentDescriptor.set!.call(stylesheetElement, styleLoader(code, '', curUrl))
        patchSheetRules()
        nextTick(() => handleStylesheetElementPatch(stylesheetElement, sandbox))
      },
    },
    appendChild: {
      configurable: true,
      value: function (node: Node): Node {
        nextTick(() => handleStylesheetElementPatch(stylesheetElement, sandbox))
        if (node.nodeType === Node.TEXT_NODE) {
          const res = rawAppendChild.call(
            stylesheetElement,
            stylesheetElement.ownerDocument.createTextNode(styleLoader(node.textContent || '', '', curUrl))
          )
          patchSheetRules()
          return res
        }
        // Preserve element receiver via .call() to prevent TypeError: Illegal invocation
        const res = rawAppendChild.call(stylesheetElement, node)
        patchSheetRules()
        return res
      },
    },
    _hasPatchStyle: { configurable: true, get: () => true },
  })
}

export function restoreRecordedRulesForStyle(stylesheetElement: HTMLStyleElement): void {
  if (stylesheetElement._recordedRules?.length && !stylesheetElement.textContent) {
    const textContentDescriptor = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')
    const joined = stylesheetElement._recordedRules.join('\n')
    if (textContentDescriptor?.set) {
      textContentDescriptor.set.call(stylesheetElement, joined)
    }
  }
}

function addStylesheetUnique(list: Array<HTMLLinkElement | HTMLStyleElement>, el: HTMLLinkElement | HTMLStyleElement) {
  if (!list.includes(el)) {
    list.push(el)
  }
}

function rewriteAppendOrInsertChild(options: {
  rawDOMAppendOrInsertBefore: <T extends Node>(newChild: T, refChild?: Node | null) => T
  sandboxId: string
}) {
  return function appendChildOrInsertBefore<T extends Node>(
    this: HTMLHeadElement | HTMLBodyElement,
    newChild: T,
    refChild?: Node | null
  ) {
    let element = newChild as any
    const { rawDOMAppendOrInsertBefore, sandboxId } = options
    const sandbox = getSandboxById(sandboxId)

    if (!sandbox || sandbox.destroyed || !sandbox.iframe) {
      return rawDOMAppendOrInsertBefore.call(this, element, refChild) as T
    }

    const { styleSheetElements, replace, fetch, plugins, iframe, lifecycles, locationProxy, fiber } = sandbox

    if (!isHijackingTag(element?.tagName) || !sandboxId) {
      const res = rawDOMAppendOrInsertBefore.call(this, element, refChild) as T
      patchElementEffect(element, iframe.contentWindow!)
      execHooks(plugins, 'appendOrInsertElementHook', element, iframe.contentWindow!)
      return res
    }

    const iframeDocument = iframe.contentDocument!
    const curUrl = getCurUrl(locationProxy)

    if (element.tagName) {
      switch (element.tagName?.toUpperCase()) {
        case 'LINK': {
          const linkEl = element as HTMLLinkElement
          const { href, rel, type } = linkEl
          const styleFlag =
            rel === 'stylesheet' || type === 'text/css' || (Boolean(href) && getCleanPathname(href).endsWith('.css'))
          if (!styleFlag) {
            const res = rawDOMAppendOrInsertBefore.call(this, element, refChild)
            execHooks(plugins, 'appendOrInsertElementHook', element, iframe.contentWindow!)
            return res
          }
          const excludes = getEffectLoaders('excludes', plugins)
          const ignores = getEffectLoaders('ignores', plugins)
          const comment = iframeDocument.createComment(`dynamic link ${href} replaced by [RB]`)
          linkEl._rbPlaceholderComment = comment
          let desiredDisabled = Boolean(linkEl.disabled)

          if (href && !isMatchUrl(href, excludes)) {
            const ignoreFlag = linkEl.hasAttribute?.('ignore') || linkEl.dataset?.ignore === 'true' || isMatchUrl(href, ignores)
            if (!ignoreFlag) {
              // Bridge disabled immediately so toggles before/after fetch preserve state and sync _hostPatchStyleElement
              try {
                Object.defineProperty(linkEl, 'disabled', {
                  configurable: true,
                  get: () => (linkEl._rbConvertedStyle ? Boolean(linkEl._rbConvertedStyle.disabled) : desiredDisabled),
                  set: (val: boolean) => {
                    desiredDisabled = Boolean(val)
                    if (linkEl._rbConvertedStyle) {
                      syncStylesheetDisabled(linkEl._rbConvertedStyle, desiredDisabled)
                    }
                  },
                })
              } catch {
                // ignore
              }
            }
            getExternalStyleSheets([{ src: href, ignore: ignoreFlag }], fetch, lifecycles?.loadError, true).forEach(
              ({ src, ignore, content$ }) =>
                content$.then(
                  (content) => {
                    if (!sandbox || sandbox.destroyed || !sandbox.iframe) {
                      element = null
                      return
                    }
                    const validRefChild = refChild && refChild.parentNode === this ? refChild : null
                    const rawAttrs = parseTagAttributes(linkEl.outerHTML)
                    if (ignore && src) {
                      rawDOMAppendOrInsertBefore.call(this, linkEl, validRefChild)
                      manualInvokeElementEvent(linkEl, 'load')
                    } else {
                      const stylesheetElement = iframeDocument.createElement('style')
                      const styleLoader = getStyleLoader({ plugins, replace })
                      stylesheetElement.innerHTML = styleLoader(content, src, curUrl)
                      addStylesheetUnique(styleSheetElements, stylesheetElement)
                      setAttrsToElement(stylesheetElement, rawAttrs)
                      linkEl._rbConvertedStyle = stylesheetElement
                      // Bridge dynamic <link>.sheet and .disabled to the mounted <style> (including :root patch styles) for theme toggles and CSSRules access
                      try {
                        Object.defineProperties(linkEl, {
                          sheet: {
                            configurable: true,
                            get: () => stylesheetElement.sheet,
                          },
                          disabled: {
                            configurable: true,
                            get: () =>
                              Boolean(
                                stylesheetElement.sheet
                                  ? stylesheetElement.sheet.disabled
                                  : (stylesheetElement as any).disabled
                              ),
                            set: (val: boolean) => {
                              desiredDisabled = Boolean(val)
                              syncStylesheetDisabled(stylesheetElement, desiredDisabled)
                            },
                          },
                        })
                      } catch {
                        // ignore
                      }
                      const hostContainer = this
                      linkEl.remove = function () {
                        hostContainer.removeChild(linkEl)
                      }
                      rawDOMAppendOrInsertBefore.call(this, stylesheetElement, validRefChild)
                      if (desiredDisabled) {
                        syncStylesheetDisabled(stylesheetElement, true)
                      }
                      patchStylesheetElement(stylesheetElement, styleLoader, sandbox, curUrl)
                      handleStylesheetElementPatch(stylesheetElement, sandbox)
                      manualInvokeElementEvent(linkEl, 'load')
                    }
                    element = null
                  },
                  () => {
                    if (!sandbox?.destroyed && element) {
                      manualInvokeElementEvent(element, 'error')
                    }
                    element = null
                  }
                )
            )
          }

          return rawDOMAppendOrInsertBefore.call(this, comment, refChild)
        }
        case 'STYLE': {
          const stylesheetElement: HTMLStyleElement = newChild as any
          addStylesheetUnique(styleSheetElements, stylesheetElement)
          const content = stylesheetElement.innerHTML
          const styleLoader = getStyleLoader({ plugins, replace })
          content && (stylesheetElement.innerHTML = styleLoader(content, '', curUrl))
          const res = rawDOMAppendOrInsertBefore.call(this, element, refChild)
          const hostContainer = this
          stylesheetElement.remove = function () {
            if (stylesheetElement.parentNode) {
              stylesheetElement.parentNode.removeChild(stylesheetElement)
            } else {
              cleanupRemovedStylesheet(stylesheetElement, sandbox)
            }
          }
          patchStylesheetElement(stylesheetElement, styleLoader, sandbox, curUrl)
          handleStylesheetElementPatch(stylesheetElement, sandbox)
          execHooks(plugins, 'appendOrInsertElementHook', element, iframe.contentWindow!)
          return res
        }
        case 'SCRIPT': {
          const scriptEl = element as HTMLScriptElement
          const hostContainer = this
          scriptEl.remove = function () {
            hostContainer.removeChild(scriptEl)
          }
          const { src, text, type, crossOrigin } = scriptEl
          setTagToScript(scriptEl, src)
          const excludes = getEffectLoaders('excludes', plugins)
          const ignores = getEffectLoaders('ignores', plugins)
          const comment = iframeDocument.createComment(`dynamic script ${src} replaced by [RB]`)
          scriptEl._rbPlaceholderComment = comment

          // Replace excluded dynamic scripts with a comment placeholder instead of falling through to an empty inline <script>
          if (src && isMatchUrl(src, excludes)) {
            return rawDOMAppendOrInsertBefore.call(this, comment, refChild)
          }

          const ignoreFlagAtRawElement = scriptEl?.dataset?.ignore === 'true' || scriptEl?.hasAttribute?.('ignore')

          if (!ignoreFlagAtRawElement && src) {
            const execScript = (scriptResult: ScriptObject) => {
              if (!sandbox.iframe || sandbox.destroyed) return warn(RB_TIPS_REPEAT_RENDER)
              insertScriptToIframe(
                {
                  ...scriptResult,
                  onload: () => {
                    if (element) manualInvokeElementEvent(element, 'load')
                    element = null
                  },
                  onerror: () => {
                    if (element) manualInvokeElementEvent(element, 'error')
                    element = null
                  },
                },
                sandbox.iframe.contentWindow!,
                element
              )
            }
            const scriptOptions = {
              src,
              module: type === 'module',
              crossorigin: crossOrigin !== null,
              crossoriginType: (crossOrigin as any) || '',
              ignore: isMatchUrl(src, ignores),
              attrs: parseTagAttributes(scriptEl.outerHTML),
            } as ScriptObject

            getExternalScripts([scriptOptions], fetch, lifecycles?.loadError, fiber, true).forEach((scriptResult) => {
              sandbox.dynScriptExecutorStack = sandbox.dynScriptExecutorStack.then(() =>
                scriptResult.content$.then(
                  (content) => {
                    if (!sandbox.execQueue || sandbox.destroyed || !sandbox.iframe) return warn(RB_TIPS_REPEAT_RENDER)
                    const execQueueLength = sandbox.execQueue.length
                    sandbox.execQueue.push(() => {
                      useFiber(
                        fiber,
                        () => execScript({ ...scriptResult, content }),
                        sandbox.rIC.bind(sandbox)
                      )
                    })
                    if (!execQueueLength) sandbox.execQueue.shift()?.()
                  },
                  () => {
                    if (!sandbox?.destroyed && element) {
                      manualInvokeElementEvent(element, 'error')
                    }
                    element = null
                  }
                )
              )
            })
          } else {
            if (!sandbox.execQueue || sandbox.destroyed || !sandbox.iframe) {
              return rawDOMAppendOrInsertBefore.call(this, comment, refChild)
            }
            const execQueueLength = sandbox.execQueue.length
            sandbox.execQueue.push(() => {
              useFiber(
                fiber,
                () => {
                  if (!sandbox.iframe || sandbox.destroyed) return
                  insertScriptToIframe(
                    {
                      src: ignoreFlagAtRawElement ? src : undefined,
                      content: ignoreFlagAtRawElement ? undefined : text,
                      attrs: parseTagAttributes(scriptEl.outerHTML),
                      onload: ignoreFlagAtRawElement
                        ? () => {
                            if (element) manualInvokeElementEvent(element, 'load')
                            element = null
                          }
                        : () => {
                            element = null
                          },
                      onerror: ignoreFlagAtRawElement
                        ? () => {
                            if (element) manualInvokeElementEvent(element, 'error')
                            element = null
                          }
                        : undefined,
                    },
                    sandbox.iframe.contentWindow!,
                    element
                  )
                },
                sandbox.rIC.bind(sandbox)
              )
            })
            if (!execQueueLength) sandbox.execQueue.shift()?.()
          }
          return rawDOMAppendOrInsertBefore.call(this, comment, refChild)
        }
        // Point nested sub-app iframes' window.parent back to the sandbox proxy
        case 'IFRAME': {
          if (element.getAttribute(RB_DATA_FLAG) === '') {
            return rawAppendChild.call(rawDocumentQuerySelector.call(this.ownerDocument, 'html'), element)
          }
          const res = rawDOMAppendOrInsertBefore.call(this, element, refChild)
          execHooks(plugins, 'appendOrInsertElementHook', element, iframe.contentWindow!)
          return res
        }
        default:
          break
      }
    }
  }
}

function findScriptElementFromIframe(rawElement: HTMLScriptElement, sandboxId: string) {
  const rbTag = getTagFromScript(rawElement)
  const sandbox = getSandboxById(sandboxId)
  const iframe = sandbox?.iframe ?? null
  const rawHead = iframe?.contentWindow?.__SANDBOX_RAW_DOCUMENT_HEAD__
  const targetScript =
    rbTag && rawHead ? rawHead.querySelector(`script[${RB_SCRIPT_ID}="${escapeCssAttrValue(rbTag)}"]`) : null
  if (targetScript === null) {
    warn(RB_TIPS_NO_SCRIPT, `<script ${RB_SCRIPT_ID}='${rbTag}'/>`)
  }
  return { targetScript, iframe }
}

function rewriteContains(options: {
  rawElementContains: (other: Node | null) => boolean
  sandboxId: string
}) {
  return function contains(other: Node | null) {
    const element = other as HTMLElement
    const { rawElementContains, sandboxId } = options
    if (element && isScriptElement(element)) {
      const { targetScript } = findScriptElementFromIframe(element, sandboxId)
      return targetScript !== null
    }
    return rawElementContains(element)
  }
}

function rewriteRemoveChild(options: {
  rawElementRemoveChild: <T extends Node>(child: T) => T
  sandboxId: string
}) {
  return function removeChild(this: Node, child: Node) {
    const element = child as HTMLElement
    const { rawElementRemoveChild, sandboxId } = options
    const sandbox = getSandboxById(sandboxId)

    if (element && isScriptElement(element)) {
      if (element._rbPlaceholderComment?.parentNode === this) {
        rawElementRemoveChild(element._rbPlaceholderComment)
        element._rbPlaceholderComment = null
      }
      const { targetScript, iframe } = findScriptElementFromIframe(element, sandboxId)
      if (targetScript !== null && iframe?.contentWindow?.__SANDBOX_RAW_DOCUMENT_HEAD__) {
        return iframe.contentWindow.__SANDBOX_RAW_DOCUMENT_HEAD__.removeChild(targetScript)
      }
      return element
    }

    if (element && isStyleElement(element)) {
      cleanupRemovedStylesheet(element, sandbox)
      return rawElementRemoveChild(element)
    }

    if (element && element.tagName?.toUpperCase() === 'LINK') {
      const linkEl = element as HTMLLinkElement
      if (linkEl._rbConvertedStyle) {
        cleanupRemovedStylesheet(linkEl._rbConvertedStyle, sandbox)
        if (linkEl._rbConvertedStyle.parentNode === this) {
          rawElementRemoveChild(linkEl._rbConvertedStyle)
        }
        linkEl._rbConvertedStyle = null
      }
      if (linkEl._rbPlaceholderComment?.parentNode === this) {
        rawElementRemoveChild(linkEl._rbPlaceholderComment)
        linkEl._rbPlaceholderComment = null
        return element
      }
    }

    return rawElementRemoveChild(element)
  }
}

// Record head/body listeners (with options) so re-renders cleanly detach capture/bubble handlers and clear caches
function patchEventListener(element: HTMLHeadElement | HTMLBodyElement) {
  if (!element) return
  element._cacheListeners = new Map()

  element.addEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) {
    if (!listener) return
    const listeners = this._cacheListeners.get(type) || []
    const capture = normalizeCaptureOption(options)
    if (!listeners.some((item) => item.listener === listener && normalizeCaptureOption(item.options) === capture)) {
      listeners.push({ listener, options })
      this._cacheListeners.set(type, listeners)
    }
    return rawAddEventListener.call(element, type, listener, options)
  }

  element.removeEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) {
    const typeListeners = this._cacheListeners.get(type)
    const capture = normalizeCaptureOption(options)
    if (typeListeners?.length) {
      const index = typeListeners.findIndex(
        (item) => item.listener === listener && normalizeCaptureOption(item.options) === capture
      )
      if (index !== -1) {
        typeListeners.splice(index, 1)
      }
      if (!typeListeners.length) {
        this._cacheListeners.delete(type)
      }
    }
    return rawRemoveEventListener.call(element, type, listener, options)
  }
}

// Detach all recorded listeners from head/body and release cache entries
export function removeEventListener(element?: HTMLHeadElement | HTMLBodyElement | null) {
  if (!element?._cacheListeners) return

  element._cacheListeners.forEach((listeners, type) => {
    listeners.forEach(({ listener, options }) => {
      rawRemoveEventListener.call(element, type, listener, options)
    })
  })
  element._cacheListeners.clear()
}

function rewriteAppend(container: Node & ParentNode) {
  return function append(this: Node & ParentNode, ...nodes: (Node | string)[]) {
    const doc = this.ownerDocument || window.document
    nodes.forEach((node) => {
      const targetNode = typeof node === 'string' ? doc.createTextNode(node) : node
      this.appendChild(targetNode)
    })
  }
}

function rewritePrepend(container: Node & ParentNode) {
  return function prepend(this: Node & ParentNode, ...nodes: (Node | string)[]) {
    const doc = this.ownerDocument || window.document
    const anchor = this.firstChild
    nodes.forEach((node) => {
      const targetNode = typeof node === 'string' ? doc.createTextNode(node) : node
      this.insertBefore(targetNode, anchor)
    })
  }
}

// patch head, body (and shadowRoot container) in render, intercept appendChild, insertBefore, append, prepend, removeChild and contains
export function patchRenderEffect(render: ShadowRoot | Document, id: string, degrade: boolean): void {
  if (!degrade) {
    patchEventListener(render.head)
    patchEventListener(render.body as HTMLBodyElement)

    // Support AntD v5 <StyleProvider container={shadowRoot}> and Emotion injecting <style> directly into shadowRoot
    render.appendChild = rewriteAppendOrInsertChild({
      rawDOMAppendOrInsertBefore: rawAppendChild,
      sandboxId: id,
    }) as typeof rawAppendChild

    render.insertBefore = rewriteAppendOrInsertChild({
      rawDOMAppendOrInsertBefore: Node.prototype.insertBefore as any,
      sandboxId: id,
    }) as typeof render.insertBefore

    render.removeChild = rewriteRemoveChild({
      rawElementRemoveChild: rawElementRemoveChild.bind(render),
      sandboxId: id,
    }) as typeof rawElementRemoveChild

    render.append = rewriteAppend(render)
    render.prepend = rewritePrepend(render)
  }

  render.head.appendChild = rewriteAppendOrInsertChild({
    rawDOMAppendOrInsertBefore: rawAppendChild,
    sandboxId: id,
  }) as typeof rawAppendChild

  render.head.insertBefore = rewriteAppendOrInsertChild({
    rawDOMAppendOrInsertBefore: rawHeadInsertBefore as any,
    sandboxId: id,
  }) as typeof rawHeadInsertBefore

  render.head.append = rewriteAppend(render.head)
  render.head.prepend = rewritePrepend(render.head)

  render.head.removeChild = rewriteRemoveChild({
    rawElementRemoveChild: rawElementRemoveChild.bind(render.head),
    sandboxId: id,
  }) as typeof rawElementRemoveChild

  render.head.contains = rewriteContains({
    rawElementContains: rawElementContains.bind(render.head),
    sandboxId: id,
  }) as typeof rawElementContains

  render.contains = rewriteContains({
    rawElementContains: rawElementContains.bind(render),
    sandboxId: id,
  }) as typeof rawElementContains

  render.body.appendChild = rewriteAppendOrInsertChild({
    rawDOMAppendOrInsertBefore: rawAppendChild,
    sandboxId: id,
  }) as typeof rawAppendChild

  render.body.insertBefore = rewriteAppendOrInsertChild({
    rawDOMAppendOrInsertBefore: rawBodyInsertBefore as any,
    sandboxId: id,
  }) as typeof rawBodyInsertBefore

  render.body.append = rewriteAppend(render.body)
  render.body.prepend = rewritePrepend(render.body)

  render.body.removeChild = rewriteRemoveChild({
    rawElementRemoveChild: rawElementRemoveChild.bind(render.body),
    sandboxId: id,
  }) as typeof rawElementRemoveChild

  render.body.contains = rewriteContains({
    rawElementContains: rawElementContains.bind(render.body),
    sandboxId: id,
  }) as typeof rawElementContains
}
