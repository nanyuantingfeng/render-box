import {
  parseUrlPure,
  parseQueryString,
  getSyncUrl,
  appRouteParse,
  getDegradeIframe,
  stringifyQueryString,
} from './utils'
import { renderIframeReplaceApp, patchEventTimeStamp } from './iframe'
import { renderElementToContainer, initRenderIframeAndContainer } from './shadow'
import { getSandboxById, rawDocumentQuerySelector } from './common'

function buildHrefWithQueryMap(baseUrl: URL, queryMap: Record<string, string>): string {
  const serialized = stringifyQueryString(queryMap)
  baseUrl.search = serialized ? '?' + serialized : ''
  return baseUrl.href
}

// Sync sub-app route into host URL query params (pure URL parsing, zero DOM allocation, preserving host window.history.state)
export function syncUrlToWindow(iframeWindow: Window): void {
  const sandbox = iframeWindow?.__SANDBOX
  if (!sandbox) return
  const { sync, id, prefix } = sandbox
  const winUrl = parseUrlPure(window.location.href)
  const queryMap = parseQueryString(winUrl.search)
  if (!sync && !(id in queryMap)) {
    return
  }
  const virtualUrl = (iframeWindow as any).__SANDBOX_VIRTUAL_URL__
  let curUrl = iframeWindow.location.pathname + iframeWindow.location.search + iframeWindow.location.hash
  if (virtualUrl) {
    try {
      const parsed = new URL(virtualUrl)
      curUrl = parsed.pathname + parsed.search + parsed.hash
    } catch {
      // ignore
    }
  }
  let validShortPath = ''
  if (prefix) {
    Object.keys(prefix).forEach((shortPath) => {
      const longPath = prefix[shortPath]
      if (curUrl.startsWith(longPath) && (!validShortPath || longPath.length > prefix[validShortPath].length)) {
        validShortPath = shortPath
      }
    })
  }
  if (sync) {
    queryMap[id] = window.encodeURIComponent(
      validShortPath ? curUrl.replace(prefix[validShortPath], `{${validShortPath}}`) : curUrl
    )
  } else {
    delete queryMap[id]
  }
  const nextHref = buildHrefWithQueryMap(winUrl, queryMap)
  if (nextHref !== window.location.href) {
    window.history.replaceState(window.history.state, '', nextHref)
  }
}

// Sync route from host URL query params back into the sub-app iframe history
export function syncUrlToIframe(iframeWindow: Window): void {
  const sandbox = iframeWindow?.__SANDBOX
  if (!sandbox) return
  const virtualUrl = (iframeWindow as any).__SANDBOX_VIRTUAL_URL__
  let { pathname, search, hash } = iframeWindow.location
  if (virtualUrl) {
    try {
      const parsed = new URL(virtualUrl)
      pathname = parsed.pathname
      search = parsed.search
      hash = parsed.hash
    } catch {
      // ignore
    }
  }
  const { id, url, sync, execFlag, prefix, inject } = sandbox

  const idUrl = sync && !execFlag ? getSyncUrl(id, prefix) : url
  const syncUrl = (/^https?:\/\//i.test(idUrl) ? null : idUrl) || url
  const { appRoutePath } = appRouteParse(syncUrl)

  const preAppRoutePath = pathname + search + hash
  if (preAppRoutePath !== appRoutePath) {
    iframeWindow.history.replaceState(null, '', inject.mainHostPath + appRoutePath)
  }
}

// Remove synced query parameters for inactive sandboxes
export function clearInactiveAppUrl(): void {
  const winUrl = parseUrlPure(window.location.href)
  const queryMap = parseQueryString(winUrl.search)
  Object.keys(queryMap).forEach((id) => {
    const sandbox = getSandboxById(id)
    if (!sandbox) return
    if (sandbox.execFlag && sandbox.sync && !sandbox.hrefFlag && !sandbox.activeFlag) {
      delete queryMap[id]
    }
  })

  const nextHref = buildHrefWithQueryMap(winUrl, queryMap)
  if (nextHref !== window.location.href) {
    window.history.replaceState(window.history.state, '', nextHref)
  }
}

// Push a specific sub-app URL into host window history query params
export function pushUrlToWindow(id: string, url: string): void {
  const winUrl = parseUrlPure(window.location.href)
  const queryMap = parseQueryString(winUrl.search)
  queryMap[id] = encodeURIComponent(url)
  const nextHref = buildHrefWithQueryMap(winUrl, queryMap)
  window.history.pushState(window.history.state, '', nextHref)
}

let hasRegisteredHrefJumpListener = false

// Handle host popstate navigation for sub-app location.href jumps
export function processAppForHrefJump(): void {
  if (typeof window === 'undefined' || hasRegisteredHrefJumpListener) return
  hasRegisteredHrefJumpListener = true
  window.addEventListener('popstate', () => {
    const winUrl = parseUrlPure(window.location.href)
    const queryMap = parseQueryString(winUrl.search)
    Object.keys(queryMap)
      .map((id) => getSandboxById(id))
      .filter((sandbox): sandbox is NonNullable<typeof sandbox> => Boolean(sandbox && !sandbox.destroyed && sandbox.iframe))
      .forEach((sandbox) => {
        const rawUrl = queryMap[sandbox.id] || ''
        let decodedUrl = rawUrl
        try {
          decodedUrl = window.decodeURIComponent(rawUrl)
        } catch {
          decodedUrl = rawUrl
        }
        const iframeBody = rawDocumentQuerySelector.call(sandbox.iframe.contentDocument, 'body')
        if (/^https?:\/\//i.test(decodedUrl)) {
          if (sandbox.degrade) {
            if (sandbox.document?.documentElement && iframeBody) {
              renderElementToContainer(sandbox.document.documentElement, iframeBody)
            }
            renderIframeReplaceApp(decodedUrl, getDegradeIframe(sandbox.id)?.parentElement ?? null, sandbox.attrs)
          } else {
            renderIframeReplaceApp(decodedUrl, sandbox.shadowRoot?.host?.parentElement ?? null, sandbox.attrs)
          }
          sandbox.hrefFlag = true
        } else if (sandbox.hrefFlag) {
          if (sandbox.degrade) {
            const { iframe } = initRenderIframeAndContainer(sandbox.id, sandbox.el, sandbox.attrs)
            patchEventTimeStamp(iframe.contentWindow!, sandbox.iframe.contentWindow!)
            iframe.contentWindow!.addEventListener('beforeunload', () => sandbox.unmount())
            if (iframeBody?.firstElementChild && iframe.contentDocument?.documentElement) {
              iframe.contentDocument.replaceChild(iframeBody.firstElementChild, iframe.contentDocument.documentElement)
            }
            sandbox.document = iframe.contentDocument!
          } else if (sandbox.shadowRoot?.host) {
            renderElementToContainer(sandbox.shadowRoot.host, sandbox.el)
          }
          sandbox.hrefFlag = false
        }
      })
  })
}
