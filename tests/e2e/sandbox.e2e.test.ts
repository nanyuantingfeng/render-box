import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { build as viteBuild } from 'vite'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAC_CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const hasLocalMacChrome = fs.existsSync(MAC_CHROME_PATH)

let renderBoxBundleCode = ''
let browser: Browser
let context: BrowserContext
let page: Page

beforeAll(async () => {
  const result = await viteBuild({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      target: 'es2020',
      lib: {
        entry: path.resolve(__dirname, '../../src/index.ts'),
        name: 'RenderBox',
        formats: ['iife'],
        fileName: () => 'render-box.js',
      },
    },
  })
  const outputs = Array.isArray(result) ? result : [result]
  const firstOutput = outputs[0]
  if ('output' in firstOutput) {
    const chunk = firstOutput.output.find((item) => item.type === 'chunk')
    if (chunk && chunk.type === 'chunk') {
      renderBoxBundleCode = chunk.code
    }
  }
  if (!renderBoxBundleCode) {
    throw new Error('Failed to bundle render-box for E2E')
  }

  browser = await chromium.launch({
    ...(hasLocalMacChrome ? { executablePath: MAC_CHROME_PATH } : {}),
    headless: true,
    args: ['--js-flags=--expose-gc', '--disable-dev-shm-usage'],
  })
})

afterAll(async () => {
  await browser?.close()
})

beforeEach(async () => {
  context = await browser.newContext()
  page = await context.newPage()
})

afterEach(async () => {
  await context?.close()
})

async function setupVirtualHost(
  page: Page,
  routes: Record<string, { status?: number; contentType?: string; body: string; delayMs?: number }> = {}
) {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => {
    pageErrors.push(err.message)
  })

  await page.route('http://**/*.test/**', async (route) => {
    const reqUrl = route.request().url()

    if (reqUrl === 'http://host.test/' || reqUrl.startsWith('http://host.test/?')) {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>RenderBox Host</title>
    <style>
      body { margin: 0; background: rgb(255, 255, 255); color: rgb(17, 17, 17); }
      .host-only { color: rgb(0, 128, 0); }
    </style>
    <script src="http://host.test/render-box.js"></script>
  </head>
  <body>
    <div id="host-marker" class="host-only">HOST</div>
    <div id="app-a"></div>
    <div id="app-b"></div>
  </body>
</html>`,
      })
      return
    }

    if (reqUrl === 'http://host.test/render-box.js') {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        body: renderBoxBundleCode,
      })
      return
    }

    const matched = routes[reqUrl]
    if (matched) {
      if (matched.delayMs) {
        await new Promise((r) => setTimeout(r, matched.delayMs))
      }
      await route.fulfill({
        status: matched.status ?? 200,
        headers: { 'access-control-allow-origin': '*' },
        contentType: matched.contentType ?? 'text/html; charset=utf-8',
        body: matched.body,
      })
      return
    }

    await route.fulfill({
      status: 404,
      headers: { 'access-control-allow-origin': '*' },
      contentType: 'text/plain',
      body: 'Not Found',
    })
  })

  await page.goto('http://host.test/')
  return { pageErrors }
}

describe('render-box E2E in real Chromium', () => {
  test('1. ShadowDOM + fiber(requestIdleCallback) isolation, :root CSS variables, SVG url(#id), and JS sandbox', async () => {
    const { pageErrors } = await setupVirtualHost(page, {
      'http://sub.test/app/index.html': {
        contentType: 'text/html',
        body: `<!DOCTYPE html>
<html>
  <head>
    <link rel="stylesheet" href="./theme.css" />
    <style>
      .inline-card::after { content: "$&"; }
      .svg-target { filter: url(#my-filter); }
    </style>
  </head>
  <body>
    <div id="sub-card" class="card inline-card svg-target">Hello RenderBox</div>
    <a id="hash-link" href="#section-1">Jump</a>
    <a id="plain-anchor">NoHref</a>
    <script src="./app.js"></script>
  </body>
</html>`,
      },
      'http://sub.test/app/theme.css': {
        contentType: 'text/css',
        body: `:root { --brand-rgb: rgb(220, 38, 38); } .card { color: var(--brand-rgb); background-image: url(./logo.png); }`,
      },
      'http://sub.test/app/app.js': {
        contentType: 'application/javascript',
        body: `
          window.__SUB_ONLY_GLOBAL__ = 'isolated-ok';
          const el = document.getElementById('sub-card');
          el.setAttribute('data-href', location.href);
          el.setAttribute('data-global-self', String(globalThis === window && self === window));
        `,
      },
    })

    const result = await page.evaluate(async () => {
      const RB = (window as any).RenderBox
      const dispose = await RB.start({
        name: 'sub-modern',
        url: 'http://sub.test/app/index.html',
        el: '#app-a',
        fiber: true, // Exercises strict-mode window.requestIdleCallback!
        alive: false,
      })

      const hostEl = document.querySelector('#app-a render-box-root-x') as HTMLElement
      const shadow = hostEl.shadowRoot!
      const card = shadow.querySelector('#sub-card') as HTMLElement
      const hashLink = shadow.querySelector('#hash-link') as HTMLAnchorElement
      const plainAnchor = shadow.querySelector('#plain-anchor') as HTMLAnchorElement

      const computedColor = window.getComputedStyle(card).color
      const computedBg = window.getComputedStyle(card).backgroundImage
      const computedFilter = window.getComputedStyle(card).filter
      const hostBodyColor = window.getComputedStyle(document.body).color

      const snapshot = {
        text: card.textContent,
        dataHref: card.getAttribute('data-href'),
        globalSelf: card.getAttribute('data-global-self'),
        hashAttr: hashLink.getAttribute('href'),
        plainHasHref: plainAnchor.hasAttribute('href'),
        computedColor,
        computedBg,
        computedFilter,
        hostBodyColor,
        leakedGlobal: (window as any).__SUB_ONLY_GLOBAL__,
        hasSandboxBefore: RB.hasSandbox('sub-modern'),
      }

      dispose()

      return {
        ...snapshot,
        hasSandboxAfter: RB.hasSandbox('sub-modern'),
        iframeCountAfter: document.querySelectorAll('iframe').length,
      }
    })

    expect(pageErrors).toEqual([])
    expect(result.text).toBe('Hello RenderBox')
    expect(result.dataHref).toBe('http://sub.test/app/index.html')
    expect(result.globalSelf).toBe('true')
    expect(result.hashAttr).toBe('#section-1')
    expect(result.plainHasHref).toBe(false)
    expect(result.computedColor).toBe('rgb(220, 38, 38)')
    expect(result.computedBg).toContain('http://sub.test/app/logo.png')
    expect(result.computedFilter).toContain('#my-filter')
    expect(result.hostBodyColor).toBe('rgb(17, 17, 17)')
    expect(result.leakedGlobal).toBeUndefined()
    expect(result.hasSandboxBefore).toBe(true)
    expect(result.hasSandboxAfter).toBe(false)
    expect(result.iframeCountAfter).toBe(0)
  })

  test('2. Asset-only mode with query strings, preloadAsset cache sharing, CSS-in-JS insertRule, and unmount/remount lifecycle', async () => {
    let scriptFetchCount = 0
    const { pageErrors } = await setupVirtualHost(page)

    await page.route('http://cdn.test/bundle.js?v=2.0.0', async (route) => {
      scriptFetchCount++
      await route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*' },
        contentType: 'application/javascript',
        body: `
          window.mountCount = 0;
          window.unmountCount = 0;
          window.__SANDBOX_MOUNT = () => {
            window.mountCount++;
            const root = document.getElementById('root');
            root.innerHTML = '<div id=":r0:" class="cssinjs-box">Mounted #' + window.mountCount + ' | loc=' + Boolean(window.$provide.location) + '</div>';
            if (window.mountCount === 1) {
              const style = document.createElement('style');
              document.head.appendChild(style);
              style.sheet.insertRule('.cssinjs-box { color: rgb(37, 99, 235); }', 0);
            }
          };
          window.__SANDBOX_UNMOUNT = () => {
            window.unmountCount++;
          };
        `,
      })
    })

    const lifecycleRes = await page.evaluate(async () => {
      const RB = (window as any).RenderBox
      // Preload via public API first
      await RB.preloadAsset('http://cdn.test/bundle.js?v=2.0.0')

      // Start without url and html: false (regression for demo0.tsx asset-only mode)
      await RB.start({
        name: 'asset-app',
        el: '#app-a',
        html: false,
        fiber: false,
        assets: ['http://cdn.test/bundle.js?v=2.0.0'],
      })

      const getBoxInfo = () => {
        const shadow = (document.querySelector('#app-a render-box-root-x') as HTMLElement).shadowRoot!
        const sb = RB.getSandbox('asset-app')
        // Verify React 18 colon id lookup via sub-app document.getElementById(':r0:')
        const box = sb.iframe.contentWindow.document.getElementById(':r0:') as HTMLElement
        const ruleCount = Array.from(shadow.querySelectorAll('style')).reduce(
          (acc, s) => acc + (s.sheet?.cssRules?.length || 0),
          0
        )
        return {
          text: box?.textContent,
          color: box ? window.getComputedStyle(box).color : '',
          ruleCount,
        }
      }

      const firstMount = getBoxInfo()

      // Trigger remount on existing sandbox (non-alive with __SANDBOX_MOUNT)
      const dispose = await RB.start({
        name: 'asset-app',
        el: '#app-a',
        html: false,
        fiber: false,
        assets: ['http://cdn.test/bundle.js?v=2.0.0'],
      })

      const secondMount = getBoxInfo()
      dispose()

      return { firstMount, secondMount }
    })

    expect(pageErrors).toEqual([])
    expect(scriptFetchCount).toBe(1) // Fetched once during preloadAsset, reused from cache!
    expect(lifecycleRes.firstMount.text).toBe('Mounted #1 | loc=true')
    expect(lifecycleRes.firstMount.color).toBe('rgb(37, 99, 235)')
    // CSS-in-JS insertRule was NOT double-inserted and survived unmount + remount, and $provide.location was restored!
    expect(lifecycleRes.secondMount.text).toBe('Mounted #2 | loc=true')
    expect(lifecycleRes.secondMount.color).toBe('rgb(37, 99, 235)')
    expect(lifecycleRes.secondMount.ruleCount).toBe(lifecycleRes.firstMount.ruleCount)
  })

  test('3. Dynamic JSONP body.appendChild/removeChild and dynamic 404 script onerror (Map loader regression)', async () => {
    const { pageErrors } = await setupVirtualHost(page, {
      'http://map.test/index.html': {
        contentType: 'text/html',
        body: `<!DOCTYPE html><html><head></head><body><div id="status">init</div></body></html>`,
      },
      'http://map.test/sdk.js?key=abc': {
        contentType: 'application/javascript',
        body: `window.__MAP_SDK_LOADED__ = true;`,
      },
      'http://map.test/fail-404.js': {
        status: 404,
        contentType: 'text/plain',
        body: 'Not Found',
      },
    })

    const res = await page.evaluate(async () => {
      const RB = (window as any).RenderBox
      const dispose = await RB.start({
        name: 'map-app',
        url: 'http://map.test/index.html',
        el: '#app-a',
        fiber: false,
      })
      const subWin = RB.getSandbox('map-app').iframe.contentWindow as Window

      // 1. Dynamic script on document.body + document.body.removeChild(script)
      const jsonpResult = await new Promise<string>((resolve, reject) => {
        const s = subWin.document.createElement('script')
        s.src = 'http://map.test/sdk.js?key=abc'
        s.onload = () => {
          try {
            const containedBefore = subWin.document.body.contains(s)
            subWin.document.body.removeChild(s)
            const containedAfter = subWin.document.body.contains(s)
            resolve(`loaded:${(subWin as any).__MAP_SDK_LOADED__}:${containedBefore}:${containedAfter}`)
          } catch (e: any) {
            reject(e)
          }
        }
        s.onerror = () => reject(new Error('unexpected error'))
        subWin.document.body.appendChild(s)
      })

      // 2. Dynamic 404 script must fire onerror, NOT onload!
      const errorResult = await new Promise<string>((resolve) => {
        const s = subWin.document.createElement('script')
        s.src = 'http://map.test/fail-404.js'
        s.onload = () => resolve('wrongly-fired-onload')
        s.onerror = () => resolve('correctly-fired-onerror')
        subWin.document.head.appendChild(s)
      })

      dispose()
      return { jsonpResult, errorResult }
    })

    expect(pageErrors).toEqual([])
    expect(res.jsonpResult).toBe('loaded:true:true:false')
    expect(res.errorResult).toBe('correctly-fired-onerror')
  })

  test('4. Multi-sandbox isolation (document.contains, window.onresize), composed keydown single-fire, EventBus, and URL sync preserving history.state', async () => {
    const { pageErrors } = await setupVirtualHost(page, {
      'http://sub-a.test/index.html': {
        contentType: 'text/html',
        body: `<html><body><input id="inp-a" /><script>
          window.keyCount = 0;
          document.addEventListener('keydown', (e) => { if (e.key === 'Enter') window.keyCount++; });
          window.$provide.bus.$on('ping', (v) => window.$provide.bus.$emit('pong', 'A:' + v));
        </script></body></html>`,
      },
      'http://sub-b.test/index.html': {
        contentType: 'text/html',
        body: `<html><body><div id="node-b">B</div></body></html>`,
      },
    })

    await page.evaluate(async () => {
      window.history.replaceState({ hostRouterIdx: 7 }, '', 'http://host.test/')
      const RB = (window as any).RenderBox
      ;(window as any).__pongs = []
      RB.bus.$on('pong', (msg: string) => (window as any).__pongs.push(msg))

      await RB.start({
        name: 'appA',
        url: 'http://sub-a.test/index.html',
        el: '#app-a',
        fiber: false,
        sync: true,
        prefix: { mod: '/orders' },
      })
      await RB.start({
        name: 'appB',
        url: 'http://sub-b.test/index.html',
        el: '#app-b',
        fiber: false,
      })
    })

    // Focus real input inside appA's ShadowDOM and press Enter key via Playwright
    const inputA = page.locator('#app-a render-box-root-x').locator('#inp-a')
    await inputA.focus()
    await inputA.press('Enter')

    const check = await page.evaluate(() => {
      const RB = (window as any).RenderBox
      const winA = RB.getSandbox('appA').iframe.contentWindow
      const winB = RB.getSandbox('appB').iframe.contentWindow

      // Test document.contains in A, then destroy A, then test document.contains in B (regression for setFnCacheMap bug!)
      const inpA = winA.document.getElementById('inp-a')
      const containsInA = winA.document.contains(inpA)

      // Route push in A with sync: true & prefix
      winA.history.pushState(null, '', '/orders/list?tab=1')
      const syncedSearch = window.location.search
      const preservedState = window.history.state

      // EventBus communication
      RB.bus.$emit('ping', 'hello')

      RB.destroy('appA')
      const searchAfterDestroyA = window.location.search
      const stateAfterDestroyA = window.history.state

      const nodeB = winB.document.getElementById('node-b')
      const containsOwnInB = winB.document.contains(nodeB)
      const containsHostInB = winB.document.contains(document.getElementById('host-marker'))

      const keyCountA = winA.keyCount
      const pongs = (window as any).__pongs

      RB.destroyAll({ clearOptions: true })

      return {
        containsInA,
        containsOwnInB,
        containsHostInB,
        keyCountA,
        pongs,
        syncedSearch,
        preservedState,
        searchAfterDestroyA,
        stateAfterDestroyA,
      }
    })

    expect(pageErrors).toEqual([])
    expect(check.keyCountA).toBe(1) // Fired ONCE, not twice!
    expect(check.containsInA).toBe(true)
    expect(check.containsOwnInB).toBe(true) // Not bound to destroyed shadowRootA!
    expect(check.containsHostInB).toBe(false)
    expect(check.pongs).toEqual(['A:hello'])
    expect(check.syncedSearch).toContain('appA=%7Bmod%7D%2Flist%3Ftab%3D1')
    expect(check.preservedState).toEqual({ hostRouterIdx: 7 })
    expect(check.searchAfterDestroyA).toBe('')
    expect(check.stateAfterDestroyA).toEqual({ hostRouterIdx: 7 })
  })

  test('5. Degrade iframe mode and concurrent start() + mid-flight destroy() resilience', async () => {
    const { pageErrors } = await setupVirtualHost(page, {
      'http://deg.test/app/index.html': {
        delayMs: 30,
        contentType: 'text/html',
        body: `<html><body><div id="deg-box">Degrade</div><script>
          document.getElementById('deg-box').textContent = location.origin + '|' + location.pathname;
        </script></body></html>`,
      },
    })

    const res = await page.evaluate(async () => {
      const RB = (window as any).RenderBox

      // 1. Concurrent start() calls on same sandbox name
      const [d1, d2] = await Promise.all([
        RB.start({ name: 'deg-app', url: 'http://deg.test/app/index.html', el: '#app-a', degrade: true, fiber: false }),
        RB.start({ name: 'deg-app', url: 'http://deg.test/app/index.html', el: '#app-a', degrade: true, fiber: false }),
      ])

      const renderIframe = document.querySelector('#app-a iframe') as HTMLIFrameElement
      const text = renderIframe?.contentDocument?.getElementById('deg-box')?.textContent

      d1()
      d2()

      // 2. Mid-flight destroy while start() is awaiting network fetch
      const p3 = RB.start({
        name: 'cancel-mid-flight',
        url: 'http://deg.test/app/index.html',
        el: '#app-b',
        fiber: true,
      })
      RB.destroy('cancel-mid-flight')
      const d3 = await p3
      d3()

      const loadingLeftover = document.querySelectorAll('[data-loading-flag]').length
      return { text, loadingLeftover }
    })

    expect(pageErrors).toEqual([])
    expect(res.text).toBe('http://deg.test|/app/index.html')
    expect(res.loadingLeftover).toBe(0)
  })

  test('6. Memory & DOM (Nodes) Leak Gate: Detached Window and Detached ShadowRoot are garbage-collected after destroy()', async () => {
    const { pageErrors } = await setupVirtualHost(page, {
      'http://leak.test/index.html': {
        contentType: 'text/html',
        body: `<!DOCTYPE html><html><head>
          <style>:root { --leak-var: 12px; } .item { padding: var(--leak-var); }</style>
        </head><body>
          <div id="item" class="item">LeakCheck</div>
          <script>
            // Exercise every previously-leaking browser API inside the sub-app:
            document.contains(document.getElementById('item'));
            window.onresize = function () { return document.body; };
            document.onvisibilitychange = function () { return window.innerWidth; };
            const kbd = (e) => e.type;
            document.addEventListener('keydown', kbd);
            document.addEventListener('wheel', kbd);
            const ro = new ResizeObserver(() => {});
            ro.observe(document.getElementById('item'));
            const mo = new MutationObserver(() => {});
            mo.observe(document.body, { childList: true });
            const mql = window.matchMedia('(prefers-color-scheme: dark)');
            mql.addEventListener('change', () => document.body);
            if (mql.addListener) mql.addListener(() => window.innerWidth);
            mql.onchange = () => document.body;
            if (window.visualViewport) {
              window.visualViewport.addEventListener('resize', () => document.body);
              window.visualViewport.onresize = () => window.innerHeight;
            }
            function tick() { requestAnimationFrame(tick); }
            requestAnimationFrame(tick);
            const dynStyle = document.createElement('style');
            document.head.appendChild(dynStyle);
            dynStyle.sheet.insertRule(':root { --dyn: 1; }', 0);
          </script>
        </body></html>`,
      },
    })

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')

    const forceFullGC = async () => {
      for (let i = 0; i < 4; i++) {
        await cdp.send('HeapProfiler.collectGarbage')
        await page.evaluate(async () => {
          ;(window as any).gc?.()
          await new Promise((r) => setTimeout(r, 30))
        })
      }
    }

    const getMetricsMap = async () => {
      const { metrics } = await cdp.send('Performance.getMetrics')
      return Object.fromEntries(metrics.map((m) => [m.name, m.value]))
    }

    // Warmup 1 cycle & collect baseline metrics
    await page.evaluate(async () => {
      const RB = (window as any).RenderBox
      const dispose = await RB.start({
        name: 'warmup',
        url: 'http://leak.test/index.html',
        el: '#app-a',
        fiber: false,
      })
      dispose()
      RB.destroy('warmup', { clearOptions: true })
    })
    await forceFullGC()
    const baselineMetrics = await getMetricsMap()

    // Run 8 full mount + heavy side-effects + destroy cycles and track WeakRefs to iframeWindow & shadowRoot
    await page.evaluate(async () => {
      const RB = (window as any).RenderBox
      const windowRefs: WeakRef<any>[] = []
      const shadowRefs: WeakRef<any>[] = []

      for (let i = 0; i < 8; i++) {
        const name = `cycle-${i}`
        // Scope strong variables inside an inner IIFE so the test harness itself retains zero strong refs
        await (async () => {
          const dispose = await RB.start({
            name,
            url: 'http://leak.test/index.html',
            el: '#app-a',
            fiber: true,
          })
          const sb = RB.getSandbox(name)
          windowRefs.push(new WeakRef(sb.iframe.contentWindow))
          shadowRefs.push(new WeakRef(sb.shadowRoot))
          dispose()
          RB.destroy(name, { clearOptions: true })
        })()
      }

      ;(window as any).__LEAK_TEST_REFS__ = { windowRefs, shadowRefs }
    })

    await forceFullGC()
    const afterMetrics = await getMetricsMap()

    const leakStatus = await page.evaluate(() => {
      const { windowRefs, shadowRefs } = (window as any).__LEAK_TEST_REFS__
      const aliveWindows = windowRefs.filter((r: WeakRef<any>) => r.deref() !== undefined).length
      const aliveShadows = shadowRefs.filter((r: WeakRef<any>) => r.deref() !== undefined).length
      const eventMapSize = (window as any).__RENDER_BOX_APP_EVENTS_CACHE__?.size ?? 0
      const sandboxMapSize = (window as any).__RENDER_BOX_SANDBOX_CACHE__?.size ?? 0
      const leftoverIframes = document.querySelectorAll('iframe').length
      const leftoverRoots = document.querySelectorAll('render-box-root-x').length
      return { aliveWindows, aliveShadows, eventMapSize, sandboxMapSize, leftoverIframes, leftoverRoots }
    })

    expect(pageErrors).toEqual([])
    // Deterministic proof: ALL 8 destroyed iframe Windows and ALL 8 destroyed ShadowRoots were collected by V8/Blink GC!
    expect(leakStatus.aliveWindows).toBe(0)
    expect(leakStatus.aliveShadows).toBe(0)
    expect(leakStatus.sandboxMapSize).toBe(0)
    // Only the singleton host EventBus ('__RENDER_BOX_HOST__') may remain in APP_EVENT_MAP
    expect(leakStatus.eventMapSize).toBeLessThanOrEqual(1)
    expect(leakStatus.leftoverIframes).toBe(0)
    expect(leakStatus.leftoverRoots).toBe(0)

    // CDP Frame & Listener leak checks: Frames back to 1 (host frame only), no linear listener/node leak
    expect(afterMetrics.Frames).toBe(1)
    expect(afterMetrics.JSEventListeners - baselineMetrics.JSEventListeners).toBeLessThanOrEqual(2)
    expect(afterMetrics.Nodes - baselineMetrics.Nodes).toBeLessThanOrEqual(15)
  })

  test('7. AntD v4/v5 Popover & Select Dropdown & Modal: stylesheets (:root descendant, head.prepend, adoptedStyleSheets, link.disabled), positioning (dom-align & offsetParent), option selection, and host click-outside close', async () => {
    const { pageErrors } = await setupVirtualHost(page, {
      'http://antd-sub.test/index.html': {
        contentType: 'text/html',
        body: `<!DOCTYPE html><html>
          <head>
            <style>
              :root {
                --ant-primary: rgb(22, 119, 255);
                --ant-popover-bg: rgb(255, 255, 255);
              }
              :root .ant-select-dropdown {
                color: var(--ant-primary);
                background-color: var(--ant-popover-bg);
                z-index: 1050;
              }
              .ant-modal-wrap {
                position: fixed;
                left: 0;
                top: 0;
                width: 200px;
                height: 120px;
              }
            </style>
          </head>
          <body style="margin: 0;">
            <button id="select-trigger" style="margin-top: 40px; margin-left: 30px; width: 120px; height: 32px;">Select</button>
            <div id="modal-fixed" class="ant-modal-wrap">Modal</div>
            <script>
              // 1. AntD v5 @ant-design/cssinjs style injection via document.head.prepend(style)
              const cssInJsStyle = document.createElement('style');
              cssInJsStyle.textContent = ':root { --prepend-token: rgb(19, 194, 194); } .ant-popover-inner { border-color: var(--prepend-token); background-image: url(./arrow.svg); }';
              document.head.prepend(cssInJsStyle);

              // 2. Constructable Stylesheets (document.adoptedStyleSheets)
              const constructed = new window.CSSStyleSheet();
              constructed.replaceSync('.ant-select-item-selected { font-weight: 700; }');
              document.adoptedStyleSheets = [constructed];

              // 3. Portal popup mounted into document.body (like AntD Popover / Select Dropdown)
              const dropdown = document.createElement('div');
              dropdown.id = 'antd-dropdown';
              dropdown.className = 'ant-select-dropdown ant-popover-inner';
              dropdown.style.position = 'absolute';
              dropdown.style.display = 'none';
              dropdown.innerHTML = '<div id="opt-a" class="ant-select-item">Option A</div>';
              document.body.appendChild(dropdown);

              const trigger = document.getElementById('select-trigger');
              window.__ANTD_STATE__ = {
                openV4: false,
                openV5: false,
                selected: null,
                lastEventIsMouseEvent: false,
                floatingAlignedRect: null,
                domAlignRect: null,
              };

              function alignPopupFloatingUI() {
                // Floating-UI / Popper.js positioning algorithm using offsetParent:
                const trigRect = trigger.getBoundingClientRect();
                const op = dropdown.offsetParent;
                const opRect = op ? op.getBoundingClientRect() : { left: 0, top: 0 };
                dropdown.style.left = (trigRect.left - opRect.left) + 'px';
                dropdown.style.top = (trigRect.bottom - opRect.top + 4) + 'px';
              }

              function alignPopupDomAlign() {
                // AntD dom-align positioning algorithm using current getBoundingClientRect delta:
                const trigRect = trigger.getBoundingClientRect();
                dropdown.style.left = '0px';
                dropdown.style.top = '0px';
                const curRect = dropdown.getBoundingClientRect();
                dropdown.style.left = (trigRect.left - curRect.left) + 'px';
                dropdown.style.top = (trigRect.bottom - curRect.top + 4) + 'px';
              }

              trigger.addEventListener('click', () => {
                dropdown.style.display = 'block';
                window.__ANTD_STATE__.openV4 = true;
                window.__ANTD_STATE__.openV5 = true;
                alignPopupFloatingUI();
                const r1 = dropdown.getBoundingClientRect();
                window.__ANTD_STATE__.floatingAlignedRect = { left: r1.left, top: r1.top };
                alignPopupDomAlign();
                const r2 = dropdown.getBoundingClientRect();
                window.__ANTD_STATE__.domAlignRect = { left: r2.left, top: r2.top };
              });

              dropdown.querySelector('#opt-a').addEventListener('click', (e) => {
                e.target.classList.add('ant-select-item-selected');
                window.__ANTD_STATE__.selected = 'Option A';
              });

              // AntD v4 rc-trigger click-outside: document.addEventListener('mousedown')
              document.addEventListener('mousedown', (e) => {
                if (!window.__ANTD_STATE__.openV4) return;
                if (!dropdown.contains(e.target) && !trigger.contains(e.target)) {
                  window.__ANTD_STATE__.openV4 = false;
                }
              });

              // AntD v5 @rc-component/trigger useWinClick: window.addEventListener('mousedown', fn, true)
              window.addEventListener('mousedown', (e) => {
                window.__ANTD_STATE__.lastEventIsMouseEvent = e instanceof window.MouseEvent;
                if (!window.__ANTD_STATE__.openV5) return;
                if (!dropdown.contains(e.target) && !trigger.contains(e.target)) {
                  window.__ANTD_STATE__.openV5 = false;
                  dropdown.style.display = 'none';
                }
              }, true);
            </script>
          </body>
        </html>`,
      },
      'http://antd-sub.test/dark.css': {
        contentType: 'text/css',
        body: `.ant-select-dropdown { background: rgb(20, 20, 20) !important; }`,
      },
    })

    // Simulate realistic Admin host layout: 64px top navbar + 240px left sidebar + position:relative sub-app container
    await page.evaluate(async () => {
      document.body.innerHTML = `
        <div id="host-navbar" style="height: 64px; background: #f5f5f5;">Host Navbar</div>
        <div style="display: flex;">
          <div id="host-sidebar" style="width: 240px; height: 600px;">Sidebar</div>
          <div id="host-sub-wrap" style="position: relative; flex: 1; height: 600px;"></div>
        </div>
      `
      const RB = (window as any).RenderBox
      await RB.start({
        name: 'antd-app',
        url: 'http://antd-sub.test/index.html',
        el: '#host-sub-wrap',
        fiber: false,
      })
      // Wait 50ms for throttled 32ms :root style patcher on prepended style
      await new Promise((r) => setTimeout(r, 50))
    })

    const subRoot = page.locator('#host-sub-wrap render-box-root-x')

    // Step 1: Click Select trigger to open dropdown
    await subRoot.locator('#select-trigger').click()

    // Step 2: Click Option A INSIDE the dropdown (must NOT prematurely close on window capture mousedown!)
    await subRoot.locator('#opt-a').click()

    const openAndSelectState = await page.evaluate(async () => {
      const RB = (window as any).RenderBox
      const subWin = RB.getSandbox('antd-app').iframe.contentWindow
      const subDoc = subWin.document
      const triggerRect = subDoc.getElementById('select-trigger').getBoundingClientRect()
      const dropdown = subDoc.getElementById('antd-dropdown')
      const optA = subDoc.getElementById('opt-a')
      const modal = subDoc.getElementById('modal-fixed')
      const modalRect = modal.getBoundingClientRect()

      const styles = {
        dropdownColor: getComputedStyle(dropdown).color,
        dropdownBorderColor: getComputedStyle(dropdown).borderColor,
        dropdownBgImg: getComputedStyle(dropdown).backgroundImage,
        optionFontWeight: getComputedStyle(optA).fontWeight,
      }

      // Dynamic theme <link> sheet & disabled toggle test
      const themeToggle = await new Promise<{ darkBg: string; restoredBg: string; hasSheet: boolean }>((resolve) => {
        const link = subDoc.createElement('link')
        link.rel = 'stylesheet'
        link.href = 'http://antd-sub.test/dark.css'
        link.onload = () => {
          const hasSheet = Boolean(link.sheet)
          const darkBg = getComputedStyle(dropdown).backgroundColor
          link.disabled = true
          const restoredBg = getComputedStyle(dropdown).backgroundColor
          link.remove()
          resolve({ darkBg, restoredBg, hasSheet })
        }
        subDoc.head.appendChild(link)
      })

      return {
        state: { ...subWin.__ANTD_STATE__ },
        expectedPos: { left: triggerRect.left, top: triggerRect.bottom + 4 },
        modalOrigin: { left: modalRect.left, top: modalRect.top },
        styles,
        themeToggle,
      }
    })

    // Verify styles (:root .ant-select-dropdown, head.prepend :root var & relative url, adoptedStyleSheets, dynamic link.disabled)
    expect(openAndSelectState.styles.dropdownColor).toBe('rgb(22, 119, 255)')
    expect(openAndSelectState.styles.dropdownBorderColor).toBe('rgb(19, 194, 194)')
    expect(openAndSelectState.styles.dropdownBgImg).toContain('http://antd-sub.test/arrow.svg')
    expect(openAndSelectState.styles.optionFontWeight).toBe('700')
    expect(openAndSelectState.themeToggle).toEqual({
      hasSheet: true,
      darkBg: 'rgb(20, 20, 20)',
      restoredBg: 'rgb(255, 255, 255)',
    })

    // Verify BOTH Floating-UI (offsetParent) AND AntD dom-align placed the popup at the exact trigger coordinates (270, 140), NOT shifted by (240, 64)!
    expect(openAndSelectState.state.floatingAlignedRect).toEqual(openAndSelectState.expectedPos)
    expect(openAndSelectState.state.domAlignRect).toEqual(openAndSelectState.expectedPos)

    // Verify position:fixed Modal is anchored to viewport (0, 0), NOT trapped by ShadowDOM!
    expect(openAndSelectState.modalOrigin).toEqual({ left: 0, top: 0 })

    // Verify clicking Option A inside dropdown succeeded without closing V4 or V5 popup prematurely, and e instanceof MouseEvent === true
    expect(openAndSelectState.state.openV4).toBe(true)
    expect(openAndSelectState.state.openV5).toBe(true)
    expect(openAndSelectState.state.selected).toBe('Option A')
    expect(openAndSelectState.state.lastEventIsMouseEvent).toBe(true)

    // Step 3: Click Host Navbar OUTSIDE the sandbox -> BOTH AntD v4 and AntD v5 popups must close immediately!
    await page.click('#host-navbar')

    const afterOutsideClick = await page.evaluate(() => {
      const RB = (window as any).RenderBox
      const state = { ...RB.getSandbox('antd-app').iframe.contentWindow.__ANTD_STATE__ }
      RB.destroy('antd-app', { clearOptions: true })
      return state
    })

    expect(pageErrors).toEqual([])
    expect(afterOutsideClick.openV4).toBe(false)
    expect(afterOutsideClick.openV5).toBe(false)
  })

  test('8. Time & Space Complexity Optimizations: cross-sandbox shareStyleSheets (single CSSStyleSheet instance), zero per-node descriptors, and >4KB bundle script text release', async () => {
    const largeBundleCode = `window.__LARGE_BUNDLE_OK__ = true;\n` + `/* padding */ `.repeat(400) // > 5KB

    const { pageErrors } = await setupVirtualHost(page, {
      'http://perf.test/shared.css': {
        contentType: 'text/css',
        body: `:root { --shared-accent: rgb(16, 185, 129); } .shared-badge { color: var(--shared-accent); font-size: 18px; }`,
      },
      'http://perf.test/large-bundle.js': {
        contentType: 'application/javascript',
        body: largeBundleCode,
      },
      'http://perf.test/app-a.html': {
        contentType: 'text/html',
        body: `<!DOCTYPE html><html><head><link rel="stylesheet" href="http://perf.test/shared.css" /></head><body><div id="badge-a" class="shared-badge">A</div><script src="http://perf.test/large-bundle.js"></script></body></html>`,
      },
      'http://perf.test/app-b.html': {
        contentType: 'text/html',
        body: `<!DOCTYPE html><html><head><link rel="stylesheet" href="http://perf.test/shared.css" /></head><body><div id="badge-b" class="shared-badge">B</div></body></html>`,
      },
    })

    const perfReport = await page.evaluate(async () => {
      const RB = (window as any).RenderBox
      await RB.start({
        name: 'perf-a',
        url: 'http://perf.test/app-a.html',
        el: '#app-a',
        shareStyleSheets: true,
        fiber: true,
      })
      await RB.start({
        name: 'perf-b',
        url: 'http://perf.test/app-b.html',
        el: '#app-b',
        shareStyleSheets: true,
        fiber: true,
      })

      const sbA = RB.getSandbox('perf-a')
      const sbB = RB.getSandbox('perf-b')
      const shadowA = sbA.shadowRoot
      const shadowB = sbB.shadowRoot

      // 1. Both sandboxes share the EXACT SAME Constructable CSSStyleSheet instance in Blink memory!
      const sharedSheetSameInstance =
        shadowA.adoptedStyleSheets.length === 1 &&
        shadowB.adoptedStyleSheets.length === 1 &&
        shadowA.adoptedStyleSheets[0] === shadowB.adoptedStyleSheets[0]

      // Zero duplicate <style href="http://perf.test/shared.css"> DOM tags inside either ShadowRoot
      const duplicateInlineStyleCount =
        shadowA.querySelectorAll('style[href="http://perf.test/shared.css"]').length +
        shadowB.querySelectorAll('style[href="http://perf.test/shared.css"]').length

      const colorA = getComputedStyle(shadowA.querySelector('#badge-a')).color
      const colorB = getComputedStyle(shadowB.querySelector('#badge-b')).color

      // 2. Bulk create 1,000 DOM + Text nodes -> verify 0 per-node own properties & intact prototype ownerDocument/baseURI
      const subDocA = sbA.iframe.contentWindow.document
      let ownDescriptorCount = 0
      let validOwnerCount = 0
      for (let i = 0; i < 500; i++) {
        const el = subDocA.createElement('span')
        const txt = subDocA.createTextNode('item-' + i)
        if (
          Object.getOwnPropertyDescriptor(el, 'ownerDocument') ||
          Object.getOwnPropertyDescriptor(el, 'baseURI') ||
          Object.getOwnPropertyDescriptor(txt, 'ownerDocument')
        ) {
          ownDescriptorCount++
        }
        if (el.ownerDocument === subDocA && txt.ownerDocument === subDocA && el.baseURI === 'http://perf.test/app-a.html') {
          validOwnerCount++
        }
      }

      // 3. Large (>4KB) executed script released its multi-KB DOM textContent while code executed normally
      const bundleRan = Boolean(sbA.iframe.contentWindow.__LARGE_BUNDLE_OK__)
      const scriptNodes = Array.from(sbA.iframe.contentDocument.head.querySelectorAll('script')) as HTMLScriptElement[]
      const retainedLargeScriptTextBytes = scriptNodes.reduce((sum, s) => sum + (s.textContent?.length || 0), 0)

      RB.destroyAll({ clearOptions: true })

      return {
        sharedSheetSameInstance,
        duplicateInlineStyleCount,
        colorA,
        colorB,
        ownDescriptorCount,
        validOwnerCount,
        bundleRan,
        retainedLargeScriptTextBytes,
      }
    })

    expect(pageErrors).toEqual([])
    expect(perfReport.sharedSheetSameInstance).toBe(true)
    expect(perfReport.duplicateInlineStyleCount).toBe(0)
    expect(perfReport.colorA).toBe('rgb(16, 185, 129)')
    expect(perfReport.colorB).toBe('rgb(16, 185, 129)')
    expect(perfReport.ownDescriptorCount).toBe(0)
    expect(perfReport.validOwnerCount).toBe(500)
    expect(perfReport.bundleRan).toBe(true)
    expect(perfReport.retainedLargeScriptTextBytes).toBe(0)
  })
})
