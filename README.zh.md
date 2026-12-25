# render-box

[English](./README.md) | 简体中文

[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](#安装)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178c6)](#开发与测试)
[![Module Formats](https://img.shields.io/badge/format-ESM%20%7C%20CJS-blue)](#安装)

轻量级、零运行时依赖的前端微应用与低代码渲染沙盒。

`render-box` 采用 **隐藏同源 `<iframe>`（JS 运行时隔离） + `WebComponent & Shadow DOM`（DOM / CSS 样式隔离） + 可见 `<iframe>` 自动降级** 架构，兼顾原生级强隔离、Ant Design 等组件库弹层定位体验，以及经过真实 Chromium Full GC 门禁验证的确定性内存与 DOM 回收能力。

---

## 目录

- [核心特性](#核心特性)
- [架构概览](#架构概览)
- [安装](#安装)
- [快速上手](#快速上手)
- [API 参考](#api-参考)
- [配置项 (`IStartOptions`)](#配置项-istartoptions)
- [插件机制 (`IPlugin`)](#插件机制-iplugin)
- [UI 组件库兼容说明](#ui-组件库兼容说明)
- [内存与 DOM 防泄漏治理与验证](#内存与-dom-防泄漏治理与验证)
- [开发与测试](#开发与测试)

---

## 核心特性

- **双引擎硬隔离**：JS 在独立的同源 `<iframe>` Realm 中运行，天然隔离全局变量、原型链与路由历史；DOM 与样式渲染在 `Shadow DOM`（`<render-box-root-x>`）内，自动将 `:root` 变量映射至 `:host`、提升 `@font-face`、保留 SVG `url(#id)` 滤镜引用并重写相对资源路径。
- **多种入口模式**：
  - **URL 入口模式**：直接传入子应用 HTML 地址，自动内联样式并按序执行同步 / `defer` / `async` / `module` 脚本。
  - **HTML 模板模式**：直接传入自定义 HTML 字符串渲染。
  - **Assets 资产入口模式**：面向低代码与微组件运行时，无需独立 HTML 页面，传入 `.js` / `.css` 资产列表即可装配运行。
- **灵活生命周期与调度**：支持保活模式（`alive: true`）、渲染函数重挂载模式（`__SANDBOX_MOUNT` / `__SANDBOX_UNMOUNT`）与完全重建模式；内置同 `name` 并发 `start()` 串行保护与基于空闲帧剩余时间的批处理调度（`fiber: true`）。
- **零侵入路由同步与跨应用通信**：可选将子应用路由编码同步至宿主 URL 查询参数（完整保留宿主路由的 `history.state`），内置宿主与子应用双向 `EventBus`。
- **跨沙盒样式表共享**：开启 `shareStyleSheets: true` 后，多个沙盒可通过 `adoptedStyleSheets` 共享同一只读 Constructable `CSSStyleSheet` 实例，将 $K$ 个沙盒的公共样式内存与解析开销从 $O(K \cdot S)$ 降至 $O(S)$。
- **确定性防泄漏回收体系**：采用按 `target` 隔离的双层 `WeakMap` 绑定缓存、原型级 DOM 补丁与统一 Disposer，自动托管 `window.onXXX`、`document.onXXX`、跨层 `addEventListener`、`requestAnimationFrame`、`ResizeObserver` / `MutationObserver` / `IntersectionObserver`、`matchMedia`、`visualViewport`、动态样式补丁定时器与 CSS-in-JS `insertRule` 规则。
- **零运行时依赖 & SSR 友好**：纯 `tsc` 编译输出 ESM + CJS + `.d.ts` 双产物，所有浏览器副作用均带环境守卫，可在 Node.js / SSR 环境中安全导入。

---

## 架构概览

```mermaid
flowchart LR
  Host["宿主应用 (Host Window)"]
  API["render-box API<br/>setup / preload / start / destroy / bus"]
  Proxy["三层代理层<br/>windowProxy / documentProxy / locationProxy"]
  JSIframe["隐藏同源 iframe<br/>独立 JS Realm & History"]
  Shadow["WebComponent + Shadow DOM<br/>&lt;render-box-root-x&gt;"]
  Degrade["可见降级 iframe<br/>(degrade: true)"]
  Disposer["统一资源回收器 (Disposer)<br/>Events / rAF / Observers / matchMedia / visualViewport"]

  Host --> API
  API --> Proxy
  Proxy --> JSIframe
  Proxy --> Shadow
  API -. "不支持 Proxy/CustomElements 或开启 degrade" .-> Degrade
  JSIframe --> Disposer
  Shadow --> Disposer
```

---

## 安装

```bash
npm install render-box
```

提供标准 **ESM**（`esm/index.js`）、**CommonJS**（`cjs/index.js`）与 TypeScript 类型声明（`esm/index.d.ts`），**0 运行时依赖**。

---

## 快速上手

### 1. URL 入口模式

```ts
import { start, bus } from 'render-box'

// 监听来自子应用的事件
bus.$on('order:submitted', (payload) => {
  console.log('收到子应用消息:', payload)
})

const dispose = await start({
  name: 'order-app',
  url: 'https://sub.example.com/orders/index.html',
  el: '#sub-container',
  props: { token: 'xxx', theme: 'light' },
  sync: true,
  prefix: { ord: '/orders' },
})

// 卸载并彻底释放沙盒资源
dispose()
```

### 2. Assets 资产入口模式（低代码 / 微组件场景）

使用 `assets` 且未显式提供 `url` 时，沙盒会自动生成带 `<div id="root"></div>` 的标准容器文档，无需单独托管 HTML 文件：

```ts
import { start, preloadAsset } from 'render-box'

// 可选：提前将公共引擎脚本预热至内存 LRU 缓存
await preloadAsset('https://cdn.example.com/ui-engine.js?v=1.0.0')

const dispose = await start({
  name: 'lowcode-widget',
  el: '#widget-root',
  fiber: true,
  assets: [
    'https://cdn.example.com/ui-engine.js?v=1.0.0',
    'https://cdn.example.com/widget.css?v=1.0.0',
    { src: '.css', content: 'body { padding: 16px; }' },
    // 对不支持 CORS fetch 的第三方脚本（如地图 SDK），设置 ignore: true 由浏览器原生 <script> 加载
    { src: 'https://maps.example.com/sdk.js?v=2.0', ignore: true },
  ],
  beforeLoad(appWindow) {
    appWindow.__SANDBOX_MOUNT = () => {
      const root = appWindow.document.getElementById('root')!
      root.innerHTML = '<h2>Widget Ready</h2>'
    }
    appWindow.__SANDBOX_UNMOUNT = () => {
      // 清理应用自身状态
    }
  },
})
```

### 3. 子应用内部访问沙盒上下文（`window.$provide`）

在子应用代码中可通过 `window.__POWERED_BY_RB__` 判断运行环境，并通过 `window.$provide` 读取宿主注入能力：

```ts
if (window.__POWERED_BY_RB__) {
  const { props, bus, shadowRoot, location } = window.$provide

  bus.$on('host:refresh', () => {
    bus.$emit('order:submitted', { ok: true, href: location.href })
  })
}
```

> 若子应用在异步初始化完成后才注册 `window.__SANDBOX_MOUNT`，可在注册完成后主动调用 `window.__SANDBOX.mount()` 触发首次挂载。

---

## API 参考

### 生命周期与实例管理

| 方法 | 类型签名 | 说明 |
| --- | --- | --- |
| `setup` | `(options: ICacheOptions) => void` | 预注册指定 `name` 的默认沙盒配置，后续 `preload` / `start` 会自动合并该配置；默认 `destroy(name)` 不会清除 `setup` 配置。 |
| `preload` | `(options: IPreloadOptions) => Promise<void>` | 利用浏览器空闲时段（`requestIdleCallback`）预拉取 HTML/CSS/JS 并初始化沙盒；设置 `exec: true` 时还会提前预执行脚本。 |
| `start` | `(options: IStartOptions) => Promise<IDisposeFn>` | 启动或重新激活沙盒并挂载至容器 `el`，返回幂等的 `dispose` 销毁函数。相同 `name` 的并发 `start` 调用会自动串行化。 |
| `destroy` | `(name: string, options?: IDestroyOptions) => void` | 销毁指定沙盒并释放 `iframe`、DOM、监听器、Observer 与定时器。传入 `{ clearOptions: true }` 可一并移除 `setup()` 缓存配置。 |
| `destroyAll` | `(options?: IDestroyOptions) => void` | 一次性销毁当前所有活跃的沙盒实例。 |
| `hasSandbox` | `(name: string) => boolean` | 判断指定 `name` 的沙盒当前是否处于活跃（未销毁）状态。 |
| `getSandbox` | `(name: string) => Sandbox \| null` | 获取底层 `Sandbox` 实例（用于调试或高级集成）。 |
| `isSupported` | `() => boolean` | 检测当前运行环境是否原生支持 `Proxy` 与 `CustomElementRegistry`（不支持时沙盒会自动降级至 `degrade: true`）。 |

### 跨应用事件总线（`EventBus`）

| 导出项 | 说明 |
| --- | --- |
| `bus` | 宿主侧默认全局 `EventBus` 单例，支持 `$on(event, fn)`、`$on(allFn)`（全事件监听）、`$once(event, fn)`、`$off(event, fn)`、`$emit(event, ...args)` 与 `$clear()`。 |
| `createBus(id)` | 创建带独立命名空间 `id` 的 `EventBus` 实例，不再使用时可调用 `customBus.$destroy()` 从全局注册表移除。 |

### 资源缓存管理

| 方法 | 类型签名 | 说明 |
| --- | --- | --- |
| `preloadAsset` | `(url: string, options?: IPreloadAssetOptions) => Promise<string>` | 预拉取或直接注入源码文本（`options.content`）至静态资源 LRU 缓存池。 |
| `clearAssetCache` | `(matcher?: string \| RegExp) => void` | 按精确 URL、正则或全量清空静态资源缓存。 |
| `setAssetCacheLimit` | `(maxEntries: number) => void` | 设置资源缓存池的 LRU 条目上限（默认 `200`）。 |
| `getAssetCacheLimit` | `() => number` | 读取当前缓存条目上限。 |
| `setAssetCacheMaxBytes` | `(maxBytes: number) => void` | 设置资源缓存池的 LRU 字节预算上限（默认 `64 MB`），防止大体积 Bundle 撑爆内存。 |
| `getAssetCacheMaxBytes` | `() => number` | 读取当前缓存字节预算上限。 |
| `getAssetCacheBytes` | `() => number` | 读取当前已缓存资产占用的 UTF-16 字节总数。 |

> 在沙盒 SDK 加载前，也可直接在宿主 HTML `<head>` 中通过全局变量 `window.__RENDER_BOX_ASSETS_CACHE_MAP__` 写入 `Record<string, Promise<string> | string>` 提前发起预请求，与内置资产缓存自动双向同步。

---

## 配置项 (`IStartOptions`)

| 属性 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `name` | `string` | **必填** | 子应用唯一标识。 |
| `el` | `HTMLElement \| string` | **必填** | 挂载容器节点或 CSS 选择器。 |
| `url` | `string` | 宿主 `origin + pathname` | 子应用入口 URL（决定子应用的 `location` 与相对路径基准）。 |
| `html` | `string \| boolean` | `undefined` | 自定义 HTML 模板字符串；设为 `true`（或在无 `url` 的 `assets` 模式下）使用内置 `<div id="root"></div>` 模板。 |
| `assets` | `Array<string \| IAssetObject>` | `[]` | 额外注入或独立入口的 `.js` / `.css` 资源列表，支持带查询参数 URL 及 `{ src, content, ignore }`。 |
| `props` | `Record<string, any>` | `undefined` | 注入到子应用 `window.$provide.props` 的数据。 |
| `alive` | `boolean` | `false` | 保活模式：切换时不销毁 DOM 与 JS 状态，重新激活触发 `activated` / `deactivated`。 |
| `fiber` | `boolean` | `true` | 通过 `requestIdleCallback` 与 `IdleDeadline.timeRemaining()` 帧预算批处理分片执行脚本，兼顾 60fps 流畅度与低冷启动延迟。 |
| `degrade` | `boolean` | `false` | 是否强制采用可见 `<iframe>` 降级渲染方案。 |
| `shareStyleSheets` | `boolean` | `false` | 多沙盒同屏渲染时是否跨沙盒共享只读外联 Constructable `CSSStyleSheet`（`adoptedStyleSheets`）。 |
| `sync` | `boolean` | `false` | 是否将子应用路径同步至宿主 URL 查询参数。 |
| `prefix` | `Record<string, string>` | `undefined` | 路由同步时的短路径映射表，如 `{ ord: '/orders' }` 会编码为 `{ord}/list`。 |
| `attrs` | `Record<string, any>` | `{}` | 降级渲染或 `location.href` 跳转时附加到可见 `<iframe>` 上的属性。 |
| `loading` | `HTMLElement` | 内置 SVG 动画 | 加载期间展示的自定义 Loading DOM 元素。 |
| `fetch` | `typeof fetch` | `window.fetch` | 自定义资源拉取与子应用内部 `window.fetch` 实现。 |
| `replace` | `(code: string) => string` | `undefined` | HTML / CSS / JS 代码自定义字符串替换钩子。 |
| `plugins` | `IPlugin[]` | `[]` | 插件列表，详见下方插件机制。 |
| `exec` | `boolean` | `false` | 仅 `preload()` 有效：是否在预加载阶段提前执行子应用脚本。 |
| 生命周期钩子 | `(appWindow: Window) => any` | `undefined` | `beforeLoad` / `beforeMount` / `afterMount` / `beforeUnmount` / `afterUnmount` / `activated` / `deactivated` / `loadError`。 |

---

## 插件机制 (`IPlugin`)

```ts
import type { IPlugin } from 'render-box'

const customPlugin: IPlugin = {
  // 完全跳过加载的资源（不拉取也不执行）
  excludes: [/analytics\.example\.com/],
  // 忽略沙盒 fetch 劫持，交由浏览器原生 <script>/<link> 请求（解决无 CORS 头的第三方 SDK）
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

## UI 组件库兼容说明

沙盒已针对 **Ant Design v4 / v5**、**Popper.js / Floating UI** 及主流 CSS-in-JS 引擎（`@ant-design/cssinjs`、Emotion、Styled Components）完成专项适配：

- **Portal 挂载不丢样式**：默认挂载到 `document.body` 的弹层会自动落入 `shadowRoot.body`，完整命中沙盒内全部样式表。
- **多种样式注入全链路支持**：
  - 支持静态 `<link>` / `<style>` 与动态 `head.appendChild` / `insertBefore` / `prepend` / `append`（兼容 AntD v5 `@ant-design/cssinjs`）；
  - 自动将 `:root` CSS 变量映射至 `:host`，并将 `:root .ant-select-dropdown` / `:root[data-theme="dark"]` 等后代组合选择器映射为 `html ...`；
  - 原生支持 `document.adoptedStyleSheets` 构造式样式表，以及动态 `<link>.sheet` 与 `<link>.disabled`（同步控制 `:host` 补丁样式）实现实时暗色主题切换。
- **弹层定位（`dom-align` & `offsetParent`）像素级对齐**：自定义元素宿主默认块级盒模型（`display: block`），内部 `html` 建立 `position: relative` 定位上下文，在宿主带侧边栏与顶栏偏移时依然像素级对齐触发器，且不阻塞全屏 `position: fixed` Modal / Drawer（内置 Chrome 111+ `view-transition-name: none` 兜底）。
- **弹层内点选与外部点击关闭（Click-Outside）**：
  - 在宿主 `window` 捕获监听（AntD v5 `@rc-component/trigger`）中自动还原 Shadow DOM 内部真实 `composedPath()[0]`，避免点选下拉项时提前关闭；
  - 对 `document.addEventListener('mousedown' | 'click' | ...)`（AntD v4 `rc-trigger`）桥接外部点击并互斥去重，点击宿主空白处即可正常收起弹层。

> **宿主 CSS 布局注意事项**：
> 1. 若宿主挂载容器 `el` 高度较小且设置了 `overflow: hidden / auto`，沙盒内 `position: absolute` 下拉框超出容器边缘时仍会被裁剪。
> 2. 请勿在挂载容器祖先节点上随意添加 `transform`、`filter`、`backdrop-filter` 或 `contain: paint`，否则浏览器会将 `position: fixed` 弹窗限制在该容器内而非浏览器视口。

---

## 内存与 DOM 防泄漏治理与验证

针对微前端与 `iframe` 沙盒中最常见的两类内存问题——[分离窗口内存泄漏（Detached Window）](https://web.dev/articles/detached-window-memory-leaks?hl=zh-cn) 与 [堆快照 DOM / InternalNode 泄露](https://developer.chrome.com/docs/devtools/memory-problems/heap-snapshots?utm_source=devtools&hl=zh-cn#internal-node)，`render-box` 建立了覆盖运行时托管、原型级补丁与自动化 Full GC 门禁的完整防泄漏体系。

### 1. 框架级泄漏根因治理一览

| 问题类别 | 典型泄漏源 | 框架级治理机制 | 销毁后状态 |
| --- | --- | --- | --- |
| **Detached Window** | 跨沙盒函数绑定缓存强持有已销毁 `Window` / `ShadowRoot` | 按 `target` 隔离的双层 `WeakMap` 绑定缓存（`src/utils.ts`） | 目标释放即自动 GC |
| **Detached Window** | 宿主 `window.onXXX` / `document.onXXX` / `addEventListener` 回调闭包滞留 | 沙盒独立槽位 + Disposer 统一托管，不覆写宿主句柄，`unmount()` / `destroy()` 自动解绑 | 宿主监听器归零 |
| **Detached Window** | `requestAnimationFrame`、`ResizeObserver` / `MutationObserver` / `IntersectionObserver` 未释放 | 追踪活跃帧 ID 并用 `WeakRef` 管理 Observer，`destroy()` 自动 `cancelAnimationFrame` 与 `disconnect()` | 零活跃动画帧与 Observer |
| **Detached Window** | `window.matchMedia` / `window.visualViewport` 监听器滞留或覆盖宿主单例 | Proxy 按需追踪 `addEventListener` / `addListener` / `onchange` 与 `visualViewport` 独立槽位，移除即释放、销毁全清 | 宿主单例完好且零残留 |
| **Detached Window** | 跨 Realm 指针、全局缓存表条目与 `iframe` 文档滞留 | `destroy()` 按序清理 `EventBus`、沙盒缓存、清空 `iframe.contentDocument` 与跨 Realm 属性、调用 `close()` 并移除节点 | `iframeWindow` 可被 V8 回收 |
| **DOM / `InternalNode`** | 逐 DOM 节点挂载 `ownerDocument` / `baseURI` / `parentNode` 闭包访问器 | 升级为 `Node.prototype` / `Element.prototype` 原型级一次性补丁，普通节点零自有描述符 | 无节点级闭包膨胀 |
| **DOM / `InternalNode`** | 动态 `<style>` / `:root` 补丁重复追加与定时器未清理 | 复用单个 `_hostPatchStyleElement` / `_fontPatchStyleElement`，卸载或销毁时同步移除节点与 `clearTimeout` | `ShadowRoot` 与样式节点归零 |
| **内存增长控制** | 路由解析反复创建 `<a>`、大脚本源码驻留、静态缓存无上限 | 纯内存 `new URL()` 路由解析、执行后释放 `>4KB` 脚本 `textContent`、双阈值 LRU 缓存（条目 + 字节预算） | 内存占用可预测有界 |

### 2. 三层自动化验证门禁

- **集成单测**（`tests/integration-leak.test.ts`）：验证多轮创建/销毁后 `APP_EVENT_MAP`、`ID_TO_SANDBOX_CACHE`、DOM 节点零残留，以及 `rAF`、Observer、`window.onresize`、`matchMedia` 与 `visualViewport` 自动回收且不破坏宿主单例。
- **真实 Chromium 强制 GC 门禁**（`tests/e2e/sandbox.e2e.test.ts` Test #6）：在真实 Chromium 中连续 8 轮挂载包含 `rAF + ResizeObserver + MutationObserver + matchMedia + visualViewport + window.onresize + document.onvisibilitychange + keydown/wheel + CSS-in-JS insertRule` 的重度子应用并销毁，经 CDP `HeapProfiler.collectGarbage` 强制 Full GC 后实测断言：
  - `WeakRef(iframe.contentWindow)` 存活数 **`0 / 8`**（无 Detached Window）；
  - `WeakRef(shadowRoot)` 存活数 **`0 / 8`**（无 Detached ShadowRoot / DOM 树滞留）；
  - CDP `Frames === 1`，`JSEventListeners` 与 `Nodes` 增量在基线误差内归零。
- **浏览器实时压测台**（`npm run start:example` → 场景 06「防泄漏压测台」）：支持在浏览器内一键运行 10 轮 / 30 轮重度副作用销毁压测并实时核查节点与事件表归零状态。

### 3. 业务接入与 DevTools 堆快照排查最佳实践

1. **成对调用销毁函数与 `clearOptions`**：不再需要子应用时务必调用 `start()` 返回的 `dispose()` 或 `destroy(name)`；若此前通过 `setup()` 缓存了 DOM 引用（如 `el: domNode` 或含 DOM 引用的 `props`），彻底释放时请传入 `destroy(name, { clearOptions: true })` 或 `destroyAll({ clearOptions: true })`。
2. **避免将宿主的单例 UI 框架（如 `window.ReactDOM`）直接共享注入子应用**：宿主侧 `ReactDOM`（尤其是 React 16/17 合成事件与焦点缓存）会在宿主模块闭包中缓存最近交互的 DOM 节点，由于沙盒节点 `ownerDocument` 指向子应用 `iframe.contentDocument`，宿主侧持有任意子节点都会连带阻止 `iframe` Window 回收。推荐在 `assets` 中为子应用加载独立运行时（结合 `preloadAsset` 共享源码缓存，零重复网络请求）。
3. **避免宿主闭包与 Console 缓冲区产生外部强引用**：不要在宿主全局数组、闭包或未清理监听器中长期保存子应用 DOM 节点或 `windowProxy`；使用 Chrome DevTools 拍摄 Heap Snapshot 核查时，请避免 `console.log(domNode / iframeWindow)`（DevTools Console 缓冲区会强引用已打印对象直至清空控制台）。
4. **跨域无 CORS 头脚本使用 `ignores`**：像地图 Loader 这类不支持 `fetch` CORS 的第三方脚本，请配置在 `plugin.ignores`、`IAssetObject.ignore: true` 或 `<script ignore>` / `data-ignore="true"` 中，避免无谓的 `fetch` 报错。

---

## 开发与测试

```bash
# 启动本地 Vite 交互式 Demo Playground（默认 http://127.0.0.1:3456）
npm run start:example

# TypeScript 7 类型检查（源码 + 测试）
npm run typecheck

# 运行全部 Vitest 测试（unit 单测 + e2e 真实 Chromium 浏览器测试）
npm test

# 仅运行 Vitest 单元测试与集成测试（jsdom）
npm run test:unit

# 仅运行 Vitest 真实 Chromium E2E 测试（含 V8 WeakRef + CDP 内存/DOM 泄漏门禁）
npm run test:e2e

# 单测监听模式
npm run test:watch

# 一键运行全量校验门禁（TypeScript 7 类型检查 + unit + e2e）
npm run test:all

# 纯 tsc 构建 ESM + CJS 产物及 .d.ts 声明
npm run build
```
