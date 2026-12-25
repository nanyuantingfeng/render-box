import { getInlineCode, isFunction } from './utils'

const ALL_SCRIPT_REGEX = /(<script\b[^>]*>)[\s\S]*?<\/script>/gi
const SCRIPT_SRC_REGEX = /\ssrc\s*=\s*(['"])?([^>'"\s]+)/i
const SCRIPT_TYPE_REGEX = /\stype\s*=\s*(['"])?([^>'"\s]+)/i
const SCRIPT_ENTRY_REGEX = /\sentry(?=[\s/>=]|$)/i
const SCRIPT_ASYNC_REGEX = /\sasync(?=[\s/>=]|$)/i
const DEFER_ASYNC_REGEX = /\sdefer(?=[\s/>=]|$)/i
const SCRIPT_NO_MODULE_REGEX = /\snomodule(?=[\s/>=]|$)/i
const SCRIPT_MODULE_REGEX = /\stype\s*=\s*(['"])?module\1(?=[\s/>]|$)/i
const LINK_TAG_REGEX = /<(link)\s+[^>]*>/gis
const LINK_PRELOAD_OR_PREFETCH_REGEX = /\srel\s*=\s*(['"])?(preload|prefetch|modulepreload)\1(?=[\s/>]|$)/i
const LINK_HREF_REGEX = /\shref\s*=\s*(['"])?([^>'"\s]+)/i
const LINK_AS_FONT = /\sas\s*=\s*(['"])?font\1(?=[\s/>]|$)/i
const STYLE_TAG_REGEX = /<style\b[^>]*>[\s\S]*?<\/style>/gi
const STYLE_TYPE_REGEX = /\srel\s*=\s*(['"])?stylesheet\1(?=[\s/>]|$)/i
const STYLE_HREF_REGEX = /\shref\s*=\s*(['"])?([^>'"\s]+)/i
const PRESERVE_CODE_OR_STRIP_COMMENT_REGEX =
  /<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi
const LINK_IGNORE_REGEX = /\signore(?=[\s/>=]|$)/i
const STYLE_IGNORE_REGEX = /^<style\b[^>]*\signore(?=[\s/>=]|$)[^>]*>/i
const SCRIPT_IGNORE_REGEX = /\signore(?=[\s/>=]|$)/i
const CROSS_ORIGIN_REGEX = /\scrossorigin(?:=\s*(['"])?(use-credentials|anonymous)?\1)?(?=[\s/>]|$)/i

export type ScriptAttributes = Record<string, string | boolean>

export interface ScriptBaseObject {
  src?: string // Script URL (empty for inline scripts)
  async?: boolean // Whether script has async attribute
  defer?: boolean // Whether script has defer attribute
  module?: boolean // Whether script is an ES module
  crossorigin?: boolean
  crossoriginType?: 'anonymous' | 'use-credentials' | ''
  attrs?: ScriptAttributes
}

export type ScriptObject = ScriptBaseObject & {
  content?: string
  ignore?: boolean // Skip sandbox fetch and let the browser load natively
  onload?: Function // Callback invoked after script execution completes
  onerror?: Function
}

export interface StyleObject {
  src?: string // Stylesheet URL (empty for inline <style>)
  content?: string
  ignore?: boolean // Skip sandbox fetch and let the browser load natively
  styleId?: number // Stable placeholder ID for inline styles so excluded links do not shift indices
}

export interface TemplateResult {
  template: string
  scripts: ScriptObject[]
  styles: StyleObject[]
  entry: string | ScriptObject
}

function hasProtocol(url: string) {
  return url.startsWith('//') || /^https?:\/\//i.test(url)
}

function getEntirePath(path: string, baseURI: string) {
  try {
    return baseURI ? new URL(path, baseURI).toString() : path
  } catch {
    return path
  }
}

function isValidJavaScriptType(type?: string) {
  const handleTypes = [
    'text/javascript',
    'module',
    'application/javascript',
    'text/ecmascript',
    'application/ecmascript',
  ]
  return !type || handleTypes.indexOf(type.toLowerCase()) !== -1
}

/**
 * Parse attributes from an HTML opening tag string.
 * @returns Key-value attribute map extracted from the tag.
 * @param TagOuterHTML
 */
export function parseTagAttributes(TagOuterHTML: string) {
  const pattern = /<[-\w]+\s+([^>]*)>/i
  const matches = pattern.exec(TagOuterHTML)

  if (!matches) {
    return {}
  }

  const attributesString = matches[1]
  const attributesPattern = /([^\s=/]+)\s*=\s*(?:(['"])(.*?)\2|([^\s>"']+))/g
  const attributesObject: Record<string, any> = {}

  let attributeMatches: RegExpExecArray | null
  while ((attributeMatches = attributesPattern.exec(attributesString)) !== null) {
    const attributeName = attributeMatches[1]
    const attributeValue = attributeMatches[3] !== undefined ? attributeMatches[3] : attributeMatches[4]
    attributesObject[attributeName] = attributeValue
  }

  return attributesObject
}

function isModuleScriptSupported() {
  if (typeof window === 'undefined' || !window.document) return true
  const s = window.document.createElement('script')
  return 'noModule' in s
}

export const genLinkReplaceSymbol = (linkHref: string, preloadOrPrefetch = false) =>
  `<!-- ${preloadOrPrefetch ? 'prefetch/preload/modulepreload' : ''} link ${linkHref} replaced by [RB] -->`
export const getInlineStyleReplaceSymbol = (index: number) => `<!-- inline-style-${index} replaced by [RB] -->`
export const genScriptReplaceSymbol = (scriptSrc: string, type = '') =>
  `<!-- ${type} script ${scriptSrc} replaced by [RB] -->`
export const inlineScriptReplaceSymbol = '<!-- inline scripts replaced by [RB] -->'
export const genIgnoreAssetReplaceSymbol = (url: string) => `<!-- ignore asset ${url || 'file'} replaced by [RB] -->`
export const genModuleScriptReplaceSymbol = (scriptSrc: string, moduleSupport: boolean) =>
  `<!-- ${moduleSupport ? 'nomodule' : 'module'} script ${scriptSrc} ignored by [RB] -->`

/**
 * parse the script & stylesheet links from the template
 */
export function processTemplate(tpl: string, baseURI: string, postProcessTemplate?: Function): TemplateResult {
  const scripts: ScriptObject[] = []
  const styles: StyleObject[] = []
  let entry: string | ScriptObject | null = null
  const moduleSupport = isModuleScriptSupported()

  const template = (tpl || '')
    // Strip HTML comments only outside <script>/<style> blocks so <!-- --> inside JS/CSS strings stays intact
    .replace(PRESERVE_CODE_OR_STRIP_COMMENT_REGEX, (match) => (match.startsWith('<!--') ? '' : match))
    .replace(LINK_TAG_REGEX, (match) => {
      const styleType = STYLE_TYPE_REGEX.test(match)
      if (styleType) {
        const styleHref = match.match(STYLE_HREF_REGEX)
        const styleIgnore = LINK_IGNORE_REGEX.test(match)

        if (styleHref) {
          const href = styleHref[2]
          let newHref = href

          if (href && !hasProtocol(href)) {
            newHref = getEntirePath(href, baseURI)
          }
          if (styleIgnore) {
            return genIgnoreAssetReplaceSymbol(newHref)
          }

          styles.push({ src: newHref })
          return genLinkReplaceSymbol(newHref)
        }
      }

      const preloadOrPrefetchType =
        LINK_PRELOAD_OR_PREFETCH_REGEX.test(match) && LINK_HREF_REGEX.test(match) && !LINK_AS_FONT.test(match)
      if (preloadOrPrefetchType) {
        const linkHrefMatch = match.match(LINK_HREF_REGEX)
        const linkHref = linkHrefMatch ? linkHrefMatch[2] : ''
        return genLinkReplaceSymbol(linkHref, true)
      }

      return match
    })
    .replace(STYLE_TAG_REGEX, (match) => {
      if (STYLE_IGNORE_REGEX.test(match)) {
        return genIgnoreAssetReplaceSymbol('style file')
      } else {
        const code = getInlineCode(match)
        const styleId = styles.length
        const styleObj: StyleObject = { src: '', content: code }
        Object.defineProperty(styleObj, 'styleId', { value: styleId, enumerable: false, configurable: true })
        styles.push(styleObj)
        return getInlineStyleReplaceSymbol(styleId)
      }
    })
    .replace(ALL_SCRIPT_REGEX, (match, scriptTag: string) => {
      const scriptIgnore = SCRIPT_IGNORE_REGEX.test(scriptTag)
      const isModuleScript = SCRIPT_MODULE_REGEX.test(scriptTag)
      const isCrossOriginScript = scriptTag.match(CROSS_ORIGIN_REGEX)
      const crossoriginType = (isCrossOriginScript?.[2]?.toLowerCase() as 'anonymous' | 'use-credentials' | '') || ''
      const moduleScriptIgnore =
        (moduleSupport && SCRIPT_NO_MODULE_REGEX.test(scriptTag)) || (!moduleSupport && isModuleScript)

      const matchedScriptTypeMatch = scriptTag.match(SCRIPT_TYPE_REGEX)
      const matchedScriptType = matchedScriptTypeMatch ? matchedScriptTypeMatch[2] : undefined
      if (!isValidJavaScriptType(matchedScriptType)) {
        return match
      }

      const matchedScriptSrcMatch = scriptTag.match(SCRIPT_SRC_REGEX)
      if (matchedScriptSrcMatch) {
        const matchedScriptEntry = SCRIPT_ENTRY_REGEX.test(scriptTag)
        let matchedScriptSrc = matchedScriptSrcMatch[2]

        if (entry && matchedScriptEntry) {
          throw new SyntaxError('You should not set multiply entry script!')
        } else {
          if (matchedScriptSrc && !hasProtocol(matchedScriptSrc)) {
            matchedScriptSrc = getEntirePath(matchedScriptSrc, baseURI)
          }
          entry = entry || (matchedScriptEntry ? matchedScriptSrc : null)
        }

        if (scriptIgnore) {
          return genIgnoreAssetReplaceSymbol(matchedScriptSrc || 'js file')
        }

        if (moduleScriptIgnore) {
          return genModuleScriptReplaceSymbol(matchedScriptSrc || 'js file', moduleSupport)
        }

        if (matchedScriptSrc) {
          const isAsyncScript = SCRIPT_ASYNC_REGEX.test(scriptTag)
          const isDeferScript = DEFER_ASYNC_REGEX.test(scriptTag)
          scripts.push(
            isAsyncScript || isDeferScript
              ? {
                  async: isAsyncScript,
                  defer: isDeferScript,
                  src: matchedScriptSrc,
                  module: isModuleScript,
                  crossorigin: Boolean(isCrossOriginScript),
                  crossoriginType,
                  attrs: parseTagAttributes(match),
                }
              : {
                  src: matchedScriptSrc,
                  module: isModuleScript,
                  crossorigin: Boolean(isCrossOriginScript),
                  crossoriginType,
                  attrs: parseTagAttributes(match),
                }
          )
          return genScriptReplaceSymbol(
            matchedScriptSrc,
            (isAsyncScript && 'async') || (isDeferScript && 'defer') || ''
          )
        }

        return match
      } else {
        if (scriptIgnore) {
          return genIgnoreAssetReplaceSymbol('js file')
        }

        if (moduleScriptIgnore) {
          return genModuleScriptReplaceSymbol('js file', moduleSupport)
        }

        const code = getInlineCode(match)
        const isPureCommentBlock = code.split(/[\r\n]+/).every((line) => !line.trim() || line.trim().startsWith('//'))

        if (!isPureCommentBlock && code) {
          scripts.push({
            src: '',
            content: code,
            module: isModuleScript,
            crossorigin: Boolean(isCrossOriginScript),
            crossoriginType,
            attrs: parseTagAttributes(match),
          })
        }

        return inlineScriptReplaceSymbol
      }
    })

  let tplResult: TemplateResult = {
    template,
    scripts,
    styles,
    entry: entry || scripts[scripts.length - 1],
  }

  if (isFunction(postProcessTemplate)) {
    tplResult = postProcessTemplate(tplResult)
  }

  return tplResult
}
