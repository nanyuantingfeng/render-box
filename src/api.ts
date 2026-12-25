import { importHTML, processStyleLoader } from './entry'
import * as shadowModule from './shadow'
import { processAppForHrefJump } from './sync'
import { getPlugins } from './plugin'
import {
  IS_PROXY_AND_CUSTOMELEMENT_SUPPORT,
  mergeOptions,
  isFunction,
  isMatchSyncQueryById,
  getContainer,
  warn,
  error,
} from './utils'
import * as commonModule from './common'
import { RB_TIPS_NOT_SUPPORTED } from './constant'
import { IStartOptions, ICacheOptions, IPreloadOptions, IDestroyOptions, IDisposeFn } from './types'
import { Sandbox } from './sandbox'
import { ric } from './ric'

const { defineRenderBoxRootWebComponent, addLoading } = shadowModule
const { getSandboxById, getOptionsById, addSandboxCacheWithOptions } = commonModule

if (typeof window !== 'undefined') {
  processAppForHrefJump()
  defineRenderBoxRootWebComponent()
  if (!IS_PROXY_AND_CUSTOMELEMENT_SUPPORT) warn(RB_TIPS_NOT_SUPPORTED)
}

// Per-name concurrency lock for start() to serialize rapid duplicate invocations and prevent mid-flight destroy races
const inFlightStartLocks = new Map<string, Promise<any>>()

export function isSupported(): boolean {
  return IS_PROXY_AND_CUSTOMELEMENT_SUPPORT
}

export function getSandbox(name: string): Sandbox | null {
  return getSandboxById(name)
}

export function hasSandbox(name: string): boolean {
  const sb = getSandboxById(name)
  return Boolean(sb && !sb.destroyed)
}

export function setup(options: ICacheOptions): void {
  if (options?.name) addSandboxCacheWithOptions(options.name, options)
}

export function preload(options: IPreloadOptions): Promise<void> {
  return new Promise((resolve) => {
    ric(() => {
      if (!options?.name || getSandboxById(options.name) || isMatchSyncQueryById(options.name)) {
        resolve()
        return
      }

      const {
        name,
        url,
        html,
        props,
        alive,
        replace,
        fetch,
        exec,
        attrs,
        fiber,
        degrade,
        shareStyleSheets,
        prefix,
        plugins,
        lifecycles,
        assets,
      } = mergeOptions(options, getOptionsById(options.name))

      const sandbox = new Sandbox({ name, url, attrs, fiber, degrade, shareStyleSheets, plugins, lifecycles })
      if (sandbox.preload) {
        sandbox.preload.then(
          () => resolve(),
          () => resolve()
        )
        return sandbox.preload
      }

      sandbox.preload = (async () => {
        try {
          if (sandbox.destroyed || !sandbox.iframe) return
          sandbox.lifecycles?.beforeLoad?.(sandbox.iframe.contentWindow!)
          const { template, resolveExternalScripts, resolveExternalStyleSheets } = await importHTML({
            url,
            html,
            assets,
            fetch,
            plugins: sandbox.plugins,
            loadError: sandbox.lifecycles?.loadError,
            fiber,
          })
          if (sandbox.destroyed || !sandbox.iframe) return
          const processedHtml = await processStyleLoader(sandbox, template, resolveExternalStyleSheets)
          if (sandbox.destroyed || !sandbox.iframe) return
          await sandbox.active({ url, props, prefix, alive, template: processedHtml, fetch, replace })
          if (sandbox.destroyed || !sandbox.iframe) return
          if (exec) {
            await sandbox.start(resolveExternalScripts)
          } else {
            void resolveExternalScripts()
          }
        } catch (err) {
          error(err)
        } finally {
          resolve()
        }
      })()
    })
  })
}

export function destroy(name: string, options?: IDestroyOptions): void {
  const clearOptions = Boolean(options?.clearOptions)
  const sandbox = getSandboxById(name)
  if (sandbox) {
    clearOptions ? sandbox.destroy(true) : sandbox.destroy()
  } else if (clearOptions) {
    commonModule.deleteSandboxById?.(name, true)
  }
}

export function destroyAll(options?: IDestroyOptions): void {
  const ids = commonModule.getAllSandboxIds?.() || []
  ids.forEach((id) => destroy(id, options))
  if (options?.clearOptions && commonModule.ID_TO_SANDBOX_CACHE) {
    commonModule.ID_TO_SANDBOX_CACHE.clear()
  }
}

async function executeStart(options: IStartOptions): Promise<IDisposeFn> {
  const sandbox = getSandboxById(options.name)

  const {
    name,
    url,
    html,
    replace,
    fetch,
    props,
    attrs,
    fiber,
    alive,
    degrade,
    shareStyleSheets,
    sync,
    prefix,
    el,
    loading,
    plugins,
    lifecycles,
    assets,
  } = mergeOptions(options, getOptionsById(options.name))

  if (sandbox && !sandbox.destroyed) {
    sandbox.plugins = getPlugins(plugins)
    sandbox.lifecycles = lifecycles
    const iframeWindow = sandbox.iframe.contentWindow!
    if (sandbox.preload) await sandbox.preload

    // Sandbox might have been destroyed externally while waiting for preload
    if (!sandbox.destroyed && sandbox.iframe) {
      if (alive) {
        await sandbox.active({ url, sync, prefix, el, props, alive, fetch, replace })
        if (sandbox.destroyed || !sandbox.iframe) return () => {}
        if (!sandbox.execFlag) {
          sandbox.lifecycles?.beforeLoad?.(sandbox.iframe.contentWindow!)
          const { resolveExternalScripts } = await importHTML({
            url,
            html,
            fetch,
            assets,
            plugins: sandbox.plugins,
            loadError: sandbox.lifecycles?.loadError,
            fiber,
          })
          if (sandbox.destroyed || !sandbox.iframe) return () => {}
          await sandbox.start(resolveExternalScripts)
        }

        if (!sandbox.destroyed && sandbox.iframe) {
          sandbox.lifecycles?.activated?.(sandbox.iframe.contentWindow!)
        }
        return () => sandbox.destroy()
      }

      if (isFunction(iframeWindow.__SANDBOX_MOUNT)) {
        sandbox.unmount()
        await sandbox.active({ url, sync, prefix, el, props, alive, fetch, replace })
        if (sandbox.destroyed || !sandbox.iframe) return () => {}
        sandbox.rebuildStyleSheets()
        sandbox.lifecycles?.beforeMount?.(sandbox.iframe.contentWindow!)
        iframeWindow.__SANDBOX_MOUNT?.()
        sandbox.lifecycles?.afterMount?.(sandbox.iframe.contentWindow!)
        sandbox.mountFlag = true
        return () => sandbox.destroy()
      }

      // Neither a mount hook nor alive mode is present; destroy and rebuild from scratch
      sandbox.destroy()
    }
  }

  addLoading(el, loading)
  const newSandbox = new Sandbox({ name, url, attrs, fiber, degrade, shareStyleSheets, plugins, lifecycles })

  try {
    newSandbox.lifecycles?.beforeLoad?.(newSandbox.iframe.contentWindow!)
    const { template, resolveExternalScripts, resolveExternalStyleSheets } = await importHTML({
      url,
      html,
      fetch,
      assets,
      plugins: newSandbox.plugins,
      loadError: newSandbox.lifecycles?.loadError,
      fiber,
    })
    if (newSandbox.destroyed || !newSandbox.iframe) {
      shadowModule.removeLoading?.(getContainer(el))
      return () => {}
    }
    const processedHtml = await processStyleLoader(newSandbox, template, resolveExternalStyleSheets)
    if (newSandbox.destroyed || !newSandbox.iframe) {
      shadowModule.removeLoading?.(getContainer(el))
      return () => {}
    }
    await newSandbox.active({ url, sync, prefix, template: processedHtml, el, props, alive, fetch, replace })
    if (newSandbox.destroyed || !newSandbox.iframe) {
      shadowModule.removeLoading?.(getContainer(el))
      return () => {}
    }
    await newSandbox.start(resolveExternalScripts)
    return () => newSandbox.destroy()
  } catch (err) {
    shadowModule.removeLoading?.(getContainer(el))
    newSandbox.destroy?.()
    throw err
  }
}

export async function start(options: IStartOptions): Promise<IDisposeFn> {
  const name = options.name
  const prevLock = inFlightStartLocks.get(name)
  if (prevLock) {
    await prevLock.catch(() => undefined)
  }

  const task = executeStart(options)
  inFlightStartLocks.set(name, task)
  try {
    return await task
  } finally {
    if (inFlightStartLocks.get(name) === task) {
      inFlightStartLocks.delete(name)
    }
  }
}
