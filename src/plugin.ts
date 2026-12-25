import { IPlugin, ScriptObjectLoader, FilterKeysWithPrefix } from './types'
import { StyleObject } from './template'
import { compose, getAbsolutePath } from './utils'

type ILoaderOption = {
  plugins: Array<IPlugin>
  replace?: (code: string) => string
}

export function getStyleLoader({ plugins, replace }: ILoaderOption) {
  return (code: string, src: string = '', base: string): string =>
    compose((plugins || []).map((plugin) => plugin.styleLoader))(replace ? replace(code) : code, src, base)
}

export function getScriptLoader({ plugins, replace }: ILoaderOption) {
  return (code: string, src: string = '', base: string): string =>
    compose((plugins || []).map((plugin) => plugin.scriptLoader))(replace ? replace(code) : code, src, base)
}

type PresetLoadersType = FilterKeysWithPrefix<IPlugin, 'before' | 'after'>

export function getPresetLoaders(loaderType: PresetLoadersType, plugins: Array<IPlugin>): IPlugin[PresetLoadersType] {
  const loaders: (StyleObject | ScriptObjectLoader)[][] = (plugins || [])
    .map((plugin) => plugin[loaderType])
    .filter((item): item is (StyleObject | ScriptObjectLoader)[] => Boolean(item?.length))
  const res = loaders.reduce((preLoaders, curLoaders) => preLoaders.concat(curLoaders), [])
  return (loaderType === 'beforeStyleLoaders' ? res.reverse() : res) as IPlugin[PresetLoadersType]
}

type EffectLoadersType = 'excludes' | 'ignores'

export function getEffectLoaders(loaderType: EffectLoadersType, plugins?: Array<IPlugin>): Array<string | RegExp> {
  return (plugins || [])
    .map((plugin) => plugin[loaderType])
    .filter((loaders): loaders is Array<string | RegExp> => Boolean(loaders?.length))
    .reduce((preLoaders, curLoaders) => preLoaders.concat(curLoaders), [])
}

// Check whether a URL matches any rule in an excludes/ignores list
export function isMatchUrl(url: string, effectLoaders: Array<string | RegExp> = []): boolean {
  return effectLoaders.some((loader) => (typeof loader === 'string' ? url === loader : loader.test(url)))
}

// Resolve relative CSS url(...) paths to absolute URLs while preserving data:, blob:, about:, and #fragment references
function cssRelativePathResolve(code: string, src: string, base: string) {
  if (!code) return ''
  const baseUrl = src ? getAbsolutePath(src, base) : base
  const urlReg = /(url\(\s*['"]?)([^'")]+)(['"]?\s*\))/gi
  return code.replace(urlReg, (fullMatch, pre, rawUrl, post) => {
    const trimmed = rawUrl.trim()
    if (!trimmed || /^(?:data:|blob:|about:|#|https?:|\/\/)/i.test(trimmed)) {
      return fullMatch
    }
    const absoluteUrl = getAbsolutePath(trimmed, baseUrl)
    return pre + absoluteUrl + post
  })
}

const DEFAULT_PLUGIN: IPlugin = {
  styleLoader: cssRelativePathResolve,
  // Chrome 111+ clips position:fixed elements inside ShadowDOM unless view-transition-name is disabled on html
  beforeStyleLoaders: [{ content: 'html {view-transition-name: none;}' }],
}

export function getPlugins(plugins?: Array<IPlugin>): Array<IPlugin> {
  return Array.isArray(plugins) ? [DEFAULT_PLUGIN, ...plugins] : [DEFAULT_PLUGIN]
}

export default DEFAULT_PLUGIN
