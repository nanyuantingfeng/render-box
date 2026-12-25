# render-box

English | [简体中文](./README.zh.md)

[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](#installation)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178c6)](#development--testing)
[![Module Formats](https://img.shields.io/badge/format-ESM%20%7C%20CJS-blue)](#installation)

A lightweight, zero-dependency micro-frontend and low-code rendering sandbox for the web.

`render-box` combines a **hidden same-origin `<iframe>`** (native JS realm isolation), **Web Components & Shadow DOM** (native CSS & DOM encapsulation), and an **automatic visible `<iframe>` fallback** (`degrade` mode). It delivers strict runtime isolation, accurate popup/portal positioning for component libraries like Ant Design, and deterministic memory and DOM reclamation with zero Detached Window leaks.

---

## Table of Contents

- [Features](#features)
- [Architecture](#architecture)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [API Reference](#api-reference)
- [Configuration (`IStartOptions`)](#configuration-istartoptions)
- [Plugin System (`IPlugin`)](#plugin-system-iplugin)
- [UI Component Library Compatibility](#ui-component-library-compatibility)
- [Memory & DOM Leak Prevention](#memory--dom-leak-prevention)
- [Development & Testing](#development--testing)

---

## Features

- **Dual-Engine Hard Isolation**: JavaScript runs inside a dedicated same-origin `<iframe>` realm (isolating globals, prototypes, and history), while DOM and styles render inside a Shadow DOM (`<render-box-root-x>`). Automatically maps `:root` variables to `:host`, hoists `@font-face`, preserves SVG `url(#id)` fragments, and rewrites relative asset URLs.
- **Flexible Entry Modes**:
  - **URL Mode**: Load any sub-application entry HTML URL with automatic style inlining and ordered execution of sync / `defer` / `async` / `module` scripts.
  - **HTML Template Mode**: Render directly from an HTML string.
  - **Asset-Only Mode**: Designed for low-code / widget runtimes—pass a list of `.js` / `.css` assets with no standalone HTML file required.
- **Lifecycle & Scheduling**: Supports keep-alive (`alive: true`), mount/unmount reactivation (`__SANDBOX_MOUNT` / `__SANDBOX_UNMOUNT`), and full rebuild lifecycles, with per-`name` concurrency serialization for rapid `start()` calls and idle-frame budget batching (`fiber: true`).
- **Route Sync & Cross-App EventBus**: Optionally encodes sub-app route changes into host URL query parameters while preserving the host router's `history.state`. Includes a bidirectional host/sub-app `EventBus`.
- **Cross-Sandbox Stylesheet Sharing**: Optional `shareStyleSheets: true` shares read-only Constructable `CSSStyleSheet` instances via `adoptedStyleSheets`, reducing style parsing and memory overhead across $K$ sandboxes from $O(K \cdot S)$ to $O(S)$.
- **Deterministic Leak-Free Cleanup**: Uses per-target `WeakMap` binding caches, prototype-level DOM patching, and unified disposers for `window.onXXX`, `document.onXXX`, cross-boundary `addEventListener`, `requestAnimationFrame`, `ResizeObserver` / `MutationObserver` / `IntersectionObserver`, `matchMedia`, `visualViewport`, style patch timers, and CSS-in-JS `insertRule` rules.
- **Zero Runtime Dependencies & SSR-Safe**: Ships pure `tsc`-compiled ESM + CJS + `.d.ts` bundles with environment guards so importing in Node.js / SSR never throws.

---

## Architecture

```mermaid
flowchart LR
  Host["Host Application (Host Window)"]
  API["render-box API<br/>setup / preload / start / destroy / bus"]
  Proxy["Proxy Layer<br/>windowProxy / documentProxy / locationProxy"]
  JSIframe["Hidden Same-Origin iframe<br/>Isolated JS Realm & History"]
  Shadow["WebComponent + Shadow DOM<br/>&lt;render-box-root-x&gt;"]
  Degrade["Visible Fallback iframe<br/>(degrade: true)"]
  Disposer["Unified Resource Disposer<br/>Events / rAF / Observers / matchMedia / visualViewport"]

  Host --> API
  API --> Proxy
  Proxy --> JSIframe
  Proxy --> Shadow
  API -. "No Proxy/CustomElements or degrade: true" .-> Degrade
  JSIframe --> Disposer
  Shadow --> Disposer
```

---

## Installation

```bash
npm install render-box
```

Exports dual **ESM** (`esm/index.js`), **CommonJS** (`cjs/index.js`), and TypeScript declarations (`esm/index.d.ts`) with **0 runtime dependencies**.

---

## Quick Start

### 1. URL Entry Mode

```ts
import { start, bus } from 'render-box'

// Subscribe to messages emitted by sub-applications
bus.$on('order:submitted', (payload) => {
  console.log('Received from sub-app:', payload)
})

const dispose = await start({
  name: 'order-app',
  url: 'https://sub.example.com/orders/index.html',
  el: '#sub-container',
  props: { token: 'xxx', theme: 'light' },
  sync: true,
  prefix: { ord: '/orders' },
})

// Unmount and release all sandbox resources
dispose()
```

### 2. Asset-Only Mode (Low-Code / Widget Runtime)

When `assets` is provided without an explicit `url`, `render-box` automatically creates a standard blank document shell containing `<div id="root"></div>`:

```ts
import { start, preloadAsset } from 'render-box'

// Optional: pre-warm shared runtime scripts into the in-memory LRU cache
await preloadAsset('https://cdn.example.com/ui-engine.js?v=1.0.0')

const dispose = await start({
  name: 'lowcode-widget',
  el: '#widget-root',
  fiber: true,
  assets: [
    'https://cdn.example.com/ui-engine.js?v=1.0.0',
    'https://cdn.example.com/widget.css?v=1.0.0',
    { src: '.css', content: 'body { padding: 16px; }' },
    // Bypass fetch for non-CORS third-party SDKs (e.g. map loaders)
    { src: 'https://maps.example.com/sdk.js?v=2.0', ignore: true },
  ],
  beforeLoad(appWindow) {
    appWindow.__SANDBOX_MOUNT = () => {
      const root = appWindow.document.getElementById('root')!
      root.innerHTML = '<h2>Widget Ready</h2>'
    }
    appWindow.__SANDBOX_UNMOUNT = () => {
      // Release app-level state
    }
  },
})
```

### 3. Accessing Host Context Inside a Sub-App (`window.$provide`)

Sub-applications can detect the sandbox via `window.__POWERED_BY_RB__` and access host-injected utilities through `window.$provide`:

```ts
if (window.__POWERED_BY_RB__) {
  const { props, bus, shadowRoot, location } = window.$provide

  bus.$on('host:refresh', () => {
    bus.$emit('order:submitted', { ok: true, href: location.href })
  })
}
```

> If a sub-app registers `window.__SANDBOX_MOUNT` asynchronously after script execution completes, invoke `window.__SANDBOX.mount()` to trigger initial mounting.

---

## API Reference

### Lifecycle & Instance Management

| API | Signature | Description |
| --- | --- | --- |
| `setup` | `(options: ICacheOptions) => void` | Pre-register default options for a sandbox `name`. Subsequent `preload()` / `start()` calls merge with these defaults; `destroy(name)` preserves them unless `{ clearOptions: true }` is passed. |
| `preload` | `(options: IPreloadOptions) => Promise<void>` | Pre-fetch HTML/CSS/JS during browser idle time (`requestIdleCallback`). Set `exec: true` to pre-execute scripts ahead of mounting. |
| `start` | `(options: IStartOptions) => Promise<IDisposeFn>` | Boot or reactivate a sandbox into container `el`, returning an idempotent `dispose` cleanup function. Concurrent `start()` calls for the same `name` are automatically serialized. |
| `destroy` | `(name: string, options?: IDestroyOptions) => void` | Destroy a sandbox and release its iframe, DOM, listeners, observers, and timers. Pass `{ clearOptions: true }` to also evict `setup()` options. |
| `destroyAll` | `(options?: IDestroyOptions) => void` | Destroy all active sandbox instances. |
| `hasSandbox` | `(name: string) => boolean` | Return `true` if a live (non-destroyed) sandbox exists for `name`. |
| `getSandbox` | `(name: string) => Sandbox \| null` | Retrieve the underlying `Sandbox` instance for debugging or advanced integration. |
| `isSupported` | `() => boolean` | Check whether the environment supports `Proxy` and `CustomElementRegistry` (otherwise sandboxes automatically fall back to `degrade: true`). |

### EventBus

| Export | Description |
| --- | --- |
| `bus` | Host-side global `EventBus` singleton supporting `$on(event, fn)`, `$on(wildcardFn)`, `$once(event, fn)`, `$off(event, fn)`, `$emit(event, ...args)`, and `$clear()`. |
| `createBus(id)` | Create a namespaced `EventBus` instance. Call `customBus.$destroy()` when no longer needed to delete its registry entry. |

### Asset Cache Management

| API | Signature | Description |
| --- | --- | --- |
| `preloadAsset` | `(url: string, options?: IPreloadAssetOptions) => Promise<string>` | Pre-fetch or directly inject (`options.content`) source text into the shared LRU asset cache. |
| `clearAssetCache` | `(matcher?: string \| RegExp) => void` | Clear cached assets by exact URL, RegExp pattern, or all entries when omitted. |
| `setAssetCacheLimit` | `(maxEntries: number) => void` | Configure the maximum LRU entry count (default: `200`). |
| `getAssetCacheLimit` | `() => number` | Return the current entry count limit. |
| `setAssetCacheMaxBytes` | `(maxBytes: number) => void` | Configure the LRU byte-budget limit (default: `64 MB`) to cap memory held by large bundles. |
| `getAssetCacheMaxBytes` | `() => number` | Return the current byte-budget cap. |
| `getAssetCacheBytes` | `() => number` | Return the total UTF-16 byte size currently stored in the asset cache. |

> To pre-warm assets in the host HTML `<head>` before `render-box` loads, assign `window.__RENDER_BOX_ASSETS_CACHE_MAP__` (`Record<string, Promise<string> | string>`); it syncs automatically with the internal asset cache.

---

## Configuration (`IStartOptions`)

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | `string` | **Required** | Unique identifier for the sub-application. |
| `el` | `HTMLElement \| string` | **Required** | Target mount element or CSS selector. |
| `url` | `string` | Host origin + pathname | Sub-app entry URL (defines sub-app `location` and relative path resolution base). |
| `html` | `string \| boolean` | `undefined` | Custom HTML string, or `true` for the built-in `<div id="root"></div>` shell (automatic in asset-only mode without `url`). |
| `assets` | `Array<string \| IAssetObject>` | `[]` | Additional or standalone `.js` / `.css` assets supporting query strings and `{ src, content, ignore }`. |
| `props` | `Record<string, any>` | `undefined` | Data passed to the sub-app via `window.$provide.props`. |
| `alive` | `boolean` | `false` | Keep-alive mode: preserves DOM and JS state across switches and triggers `activated` / `deactivated`. |
| `fiber` | `boolean` | `true` | Execute scripts in idle slices using `IdleDeadline.timeRemaining()` budget batching for smooth 60fps startup. |
| `degrade` | `boolean` | `false` | Force visible `<iframe>` rendering fallback. |
| `shareStyleSheets` | `boolean` | `false` | Share read-only external Constructable `CSSStyleSheet` instances across sandboxes (`adoptedStyleSheets`). |
| `sync` | `boolean` | `false` | Synchronize sub-app route updates to host URL query parameters. |
| `prefix` | `Record<string, string>` | `undefined` | Short prefix aliases for route sync (e.g. `{ ord: '/orders' }` encodes as `{ord}/list`). |
| `attrs` | `Record<string, any>` | `{}` | Extra HTML attributes applied to the visible `<iframe>` in degrade or `location.href` jump mode. |
| `loading` | `HTMLElement` | Built-in SVG spinner | Custom loading placeholder element shown while booting. |
| `fetch` | `typeof fetch` | `window.fetch` | Custom fetch implementation for resource loading and sub-app `window.fetch`. |
| `replace` | `(code: string) => string` | `undefined` | Custom string replacer applied to HTML, CSS, and JS sources. |
| `plugins` | `IPlugin[]` | `[]` | Array of plugins extending loading, DOM, or event behavior. |
| `exec` | `boolean` | `false` | Used by `preload()` only: whether to execute scripts during preloading. |
| Lifecycle hooks | `(appWindow: Window) => any` | `undefined` | `beforeLoad`, `beforeMount`, `afterMount`, `beforeUnmount`, `afterUnmount`, `activated`, `deactivated`, `loadError`. |

---

## Plugin System (`IPlugin`)

```ts
import type { IPlugin } from 'render-box'

const customPlugin: IPlugin = {
  // Skip fetching and executing matching resources completely
  excludes: [/analytics\.example\.com/],
  // Bypass sandbox fetch and load natively via browser <script>/<link> (for non-CORS SDKs)
  ignores: [/maps\.example\.com/, 'https://cdn.example.com/legacy-jsonp.js'],

  htmlLoader: (html) => html,
  styleLoader: (css, url, base) => css,
  scriptLoader: (js, url, base) => js,

  beforeStyleLoaders: [{ content: ':host { display: block; }' }],
  afterStyleLoaders: [],
  beforeScriptLoaders: [{ content: 'window.__ENV__ = "sandbox";' }],
  afterScriptLoaders: [],

  windowAddEventListenerHook: (appWindow, type, handler, options) => {},
  windowRemoveEventListenerHook: (appWindow, type, handler, options) => {},
  documentAddEventListenerHook: (appWindow, type, handler, options) => {},
  documentRemoveEventListenerHook: (appWindow, type, handler, options) => {},
  appendOrInsertElementHook: (element, appWindow, rawElement) => {},
  patchElementHook: (element, appWindow) => {},
  windowPropertyOverride: (appWindow) => {},
  documentPropertyOverride: (appWindow) => {},
}
```

---

## UI Component Library Compatibility

`render-box` is verified against **Ant Design v4 / v5**, **Popper.js / Floating UI**, and CSS-in-JS engines (`@ant-design/cssinjs`, Emotion, Styled Components):

- **Portal Styles Preserved**: Popups mounted to `document.body` land inside `shadowRoot.body`, inheriting all sandbox stylesheets automatically.
- **Full Stylesheet Pipeline**:
  - Static `<link>` / `<style>` and dynamic `head.appendChild` / `insertBefore` / `prepend` / `append` (AntD v5 `@ant-design/cssinjs` compatible).
  - Rewrites `:root` custom properties to `:host` and `:root .ant-*` / `:root[data-theme="dark"]` descendant selectors to `html ...`.
  - Bridges `document.adoptedStyleSheets` and dynamic `<link>.sheet` / `<link>.disabled` (including `:host` patch styles) for runtime theme toggling.
- **Pixel-Accurate Positioning**: Sets `<render-box-root-x>` to `display: block` and establishes `html { position: relative }` inside the Shadow DOM so `dom-align` and `offsetParent` align accurately even with host sidebar/header offsets, while keeping `position: fixed` modals/drawers full-viewport (with Chrome 111+ `view-transition-name: none` safeguard).
- **Reliable Click-Outside Handling**:
  - Unwraps Shadow DOM `composedPath()[0]` on host-level `window` capture listeners (AntD v5 `@rc-component/trigger`) so clicking popup options does not prematurely dismiss the popup.
  - Bridges and deduplicates `document.addEventListener('mousedown' | 'click' | ...)` (AntD v4 `rc-trigger`) so clicking outside the sandbox cleanly closes dropdowns and popovers.

> **Host CSS Guidelines**:
> 1. Avoid `overflow: hidden` on compact host containers if sub-apps render `position: absolute` dropdowns extending past container edges.
> 2. Avoid setting `transform`, `filter`, `backdrop-filter`, or `contain: paint` on ancestors of `el`, as CSS containing-block rules would trap `position: fixed` modals inside that ancestor.

---

## Memory & DOM Leak Prevention

`render-box` specifically addresses the two classic browser sandbox leak categories—[Detached Window Memory Leaks](https://web.dev/articles/detached-window-memory-leaks) and [Detached DOM / InternalNode Leaks](https://developer.chrome.com/docs/devtools/memory-problems/heap-snapshots#internal-node)—backed by automated V8 Full GC verification.

### Root-Cause Mitigations

| Category | Leak Source | Mitigation in `render-box` | Post-Destroy State |
| --- | --- | --- | --- |
| **Detached Window** | Global bound-function cache retaining destroyed `Window` / `ShadowRoot` | Per-target 2-level `WeakMap` cache (`src/utils.ts`) | Automatically GC'd |
| **Detached Window** | Host `window.onXXX`, `document.onXXX`, and `addEventListener` closures | Per-sandbox isolated handler slots + unified disposers (`src/iframe.ts`) | Zero leftover host listeners |
| **Detached Window** | Active `requestAnimationFrame`, `ResizeObserver`, `MutationObserver`, `IntersectionObserver` | Tracked rAF IDs and `WeakRef` observer registry auto-cancelled/disconnected on `destroy()` | Zero active frames/observers |
| **Detached Window** | `window.matchMedia` / `window.visualViewport` listeners or singleton clobbering | Lazy `matchMedia` proxy (`addEventListener` / `addListener` / `onchange`) and isolated `visualViewport` proxy slots | Host singleton intact, zero leaks |
| **Detached Window** | Cross-realm pointers, `EventBus` entries, and iframe documents | Ordered teardown: `unmount()`, `EventBus.$destroy()`, cache eviction, cross-realm nulling, `iframeWindow.close()`, node removal | `iframeWindow` collected by V8 |
| **DOM / `InternalNode`** | Per-node `Object.defineProperties` closures (`ownerDocument` / `baseURI`) | One-time `Node.prototype` / `Element.prototype` patching (`O(1)` space, zero own descriptors on sub-app nodes) | Zero per-node closure bloat |
| **DOM / `InternalNode`** | Repeated dynamic `<style>` / `:root` patch appends and orphaned timers | Reuse single `_hostPatchStyleElement` / `_fontPatchStyleElement` with disposer-managed timers | ShadowRoot & styles cleared |
| **Memory Bounds** | Repeated `<a>` DOM parsing, large `<script>` text retention, unbounded caches | Pure `new URL()` parsing, post-exec release of `>4KB` script `textContent`, dual-limit LRU cache (entries + bytes) | Predictable bounded memory |

### Three-Tier Verification Gate

- **Unit & Integration Tests** (`tests/integration-leak.test.ts`): Verifies zero residual entries in `APP_EVENT_MAP`, `ID_TO_SANDBOX_CACHE`, and DOM, plus automatic cleanup of `rAF`, Observers, `window.onresize`, `matchMedia`, and `visualViewport`.
- **Real Chromium Full GC E2E Gate** (`tests/e2e/sandbox.e2e.test.ts` Test #6): Runs 8 consecutive mount → heavy side-effects (`rAF`, `ResizeObserver`, `MutationObserver`, `matchMedia`, `visualViewport`, `window.onresize`, `document.onvisibilitychange`, `keydown`/`wheel`, CSS-in-JS `insertRule`) → `destroy(name, { clearOptions: true })` cycles, triggers CDP `HeapProfiler.collectGarbage`, and asserts:
  - `WeakRef(iframe.contentWindow)` survivors: **`0 / 8`**
  - `WeakRef(shadowRoot)` survivors: **`0 / 8`**
  - CDP `Frames === 1`, with `JSEventListeners` and `Nodes` deltas returning to baseline.
- **Interactive Browser Stress Bench** (`npm run start:example` → Scene 06): Runs 10 / 30 consecutive stress cycles live in Chromium with real-time DOM/iframe/EventBus verification.

### Best Practices for Host Applications

1. **Always Dispose**: Call the `dispose()` function returned by `start()` (or `destroy(name)`) when unmounting a sub-app. If `setup()` cached DOM references or `props`, pass `destroy(name, { clearOptions: true })`.
2. **Avoid Sharing Host UI Singletons (`window.ReactDOM`)**: Host React 16/17 caches recently interacted DOM nodes inside module closures; retaining any node whose `ownerDocument` belongs to the sub-app keeps its `iframe` window alive. Load independent framework bundles inside `assets` instead (shared via `preloadAsset` with zero extra network requests).
3. **Avoid External Retainers During Heap Profiling**: Do not keep sub-app DOM nodes or `windowProxy` in host closures, and avoid `console.log(domNode / iframeWindow)` while taking DevTools Heap Snapshots (the Console buffer retains logged objects until cleared).

---

## Development & Testing

```bash
# Start interactive Vite demo workbench (default: http://127.0.0.1:3456)
npm run start:example

# TypeScript 7 type-checking (source + tests)
npm run typecheck

# Run full Vitest suite (unit jsdom tests + real Chromium E2E tests)
npm test

# Run unit & integration tests only
npm run test:unit

# Run real Chromium E2E tests only (including V8 WeakRef + CDP GC leak gate)
npm run test:e2e

# Watch mode for unit tests
npm run test:watch

# Full validation gate (typecheck + unit + e2e)
npm run test:all

# Build ESM + CJS + .d.ts bundles with pure TypeScript 7 (tsc)
npm run build
```
