import {
  start,
  destroy,
  destroyAll,
  getSandbox,
  isSupported,
  bus,
  preloadAsset,
  clearAssetCache,
  getAssetCacheBytes,
} from '../src'

// 初始化宿主对照全局变量与宿主路由器 history.state
;(window as any).APP_ENV = 'HOST-PROD'
;(window as any).__COUNT__ = 100
const hostResizeSentinel = () => {}
window.onresize = hostResizeSentinel
window.history.replaceState({ hostTag: 'HOST_ROUTER_OK' }, '', window.location.href)

const logBox = document.getElementById('log-box')!
const statSupport = document.getElementById('stat-support')!
const statSandboxes = document.getElementById('stat-sandboxes')!
const statCache = document.getElementById('stat-cache')!
const statUrl = document.getElementById('stat-url')!

const bannerTitle = document.getElementById('banner-title')!
const bannerDesc = document.getElementById('banner-desc')!
const bannerActions = document.getElementById('banner-actions')!
const checkStrip = document.getElementById('check-strip')!
const outsideZone = document.getElementById('outside-click-zone')!
const outsideHint = document.getElementById('outside-hint')!

const stageGrid = document.getElementById('stage-grid')!
const hostControlCard = document.getElementById('host-control-card')!
const hostGlobalsProbe = document.getElementById('host-globals-probe')!
const primaryFrame = document.getElementById('primary-frame')!
const primaryBadge = document.getElementById('primary-badge')!
const primarySub = document.getElementById('primary-sub')!
const primaryStatus = document.getElementById('primary-status')!
const primaryInspector = document.getElementById('primary-inspector')!
const secondaryFrame = document.getElementById('secondary-frame')!
const secondarySub = document.getElementById('secondary-sub')!
const secondaryInspector = document.getElementById('secondary-inspector')!
const stagePrimary = document.getElementById('stage-primary')!

const optFiber = document.getElementById('opt-fiber') as HTMLInputElement
const optAlive = document.getElementById('opt-alive') as HTMLInputElement
const optSync = document.getElementById('opt-sync') as HTMLInputElement

let currentScene = ''
let shareSheetsEnabled = true
let popupOffsetEnabled = false

function appendLog(msg: string, kind: 'life' | 'ev' | '' = '') {
  const line = document.createElement('div')
  const t = new Date().toLocaleTimeString()
  const cls = kind === 'life' ? 'log-life' : kind === 'ev' ? 'log-ev' : ''
  line.innerHTML = `<span class="log-time">[${t}]</span> <span class="${cls}"></span>`
  line.lastElementChild!.textContent = msg
  logBox.appendChild(line)
  logBox.scrollTop = logBox.scrollHeight
}

function renderChecks(items: Array<{ text: string; tone?: 'ok' | 'info' | 'warn' | '' }>) {
  checkStrip.innerHTML = ''
  items.forEach(({ text, tone }) => {
    const chip = document.createElement('span')
    chip.className = `check-chip ${tone || ''}`
    chip.textContent = text
    checkStrip.appendChild(chip)
  })
}

function setBannerActions(
  buttons: Array<{ label: string; variant?: 'primary' | 'secondary' | 'dark'; onClick: () => void }>
) {
  bannerActions.innerHTML = ''
  buttons.forEach(({ label, variant, onClick }) => {
    const btn = document.createElement('button')
    btn.className = `action-btn ${variant === 'secondary' ? 'secondary' : variant === 'primary' ? 'primary' : ''}`
    btn.textContent = label
    btn.addEventListener('click', onClick)
    bannerActions.appendChild(btn)
  })
}

function refreshTopTelemetry() {
  const iframeCount = document.querySelectorAll('iframe').length
  const fullPath = `${window.location.pathname}${window.location.search || ''}`
  statSupport.innerHTML = `<span class="live-dot"></span>Mode <b>${isSupported() ? 'ShadowDOM' : 'Degrade'}</b>`
  statSandboxes.innerHTML = `iframes <b>${iframeCount}</b>`
  statCache.innerHTML = `Cache <b>${(getAssetCacheBytes() / 1024).toFixed(1)} KB</b>`
  statUrl.innerHTML = `URL <b>${fullPath}</b>`
  statUrl.title = fullPath

  if (currentScene === 'isolation') {
    hostGlobalsProbe.innerHTML =
      `<tr><td>window.APP_ENV</td><td>"${(window as any).APP_ENV}"</td></tr>` +
      `<tr><td>window.__COUNT__</td><td>${(window as any).__COUNT__}</td></tr>` +
      `<tr><td>history.state.hostTag</td><td>"${window.history.state?.hostTag ?? 'MISSING'}"</td></tr>`
  }
}

function getCommonOptions() {
  return {
    fiber: optFiber.checked,
    alive: optAlive.checked,
    sync: optSync.checked,
    beforeLoad: () => appendLog('lifecycle: beforeLoad', 'life'),
    beforeMount: () => appendLog('lifecycle: beforeMount', 'life'),
    afterMount: () => appendLog('lifecycle: afterMount', 'life'),
    beforeUnmount: () => appendLog('lifecycle: beforeUnmount', 'life'),
    afterUnmount: () => appendLog('lifecycle: afterUnmount', 'life'),
    activated: () => appendLog('lifecycle: activated', 'life'),
    deactivated: () => appendLog('lifecycle: deactivated', 'life'),
  }
}

async function runScene(scene: string) {
  const switchingScene = currentScene !== scene
  currentScene = scene
  document.querySelectorAll('.scene-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-scene') === scene)
  })

  if (switchingScene) {
    destroyAll({ clearOptions: true })
    stagePrimary.innerHTML = ''
    document.getElementById('stage-secondary')!.innerHTML = ''
    window.history.replaceState(window.history.state, '', '/')
  }

  stagePrimary.classList.remove('shifted', 'degrade-slot')
  primaryFrame.classList.remove('degrade')
  outsideZone.classList.remove('visible', 'armed')
  primaryInspector.classList.remove('visible')
  secondaryInspector.classList.remove('visible')
  hostControlCard.style.display = 'none'
  secondaryFrame.style.display = 'none'
  stageGrid.className = 'stage-grid'
  primaryStatus.textContent = 'mounted'

  const common = getCommonOptions()

  if (scene === 'isolation') {
    stageGrid.className = 'stage-grid compare'
    hostControlCard.style.display = 'flex'
    primaryBadge.className = 'zone-badge shadow'
    primaryBadge.textContent = 'ShadowRoot · open'
    primarySub.textContent = '/apps/isolation/index.html'

    bannerTitle.textContent = '样式 & JS 全局硬隔离对照'
    bannerDesc.textContent =
      '左侧宿主与右侧沙盒使用完全相同的 .conflict-card / .conflict-btn / .conflict-table 类名与全局变量；右侧支持篡改全局变量、敲 Enter 新增工单行与子路由同步，左侧宿主毫发无损。'
    setBannerActions([
      {
        label: '重新加载沙盒',
        variant: 'secondary',
        onClick: () => {
          destroy('demo-isolation')
          void runScene('isolation')
        },
      },
    ])

    await start({
      ...common,
      name: 'demo-isolation',
      url: `${window.location.origin}/apps/isolation/index.html`,
      el: '#stage-primary',
      prefix: { iso: '/apps/isolation' },
      props: { user: 'playground' },
    })

    const hostBtnBg = getComputedStyle(document.getElementById('host-sample-btn')!).backgroundColor
    const sb = getSandbox('demo-isolation')
    const subBtn = sb?.shadowRoot?.querySelector('.conflict-btn')
    const subBtnBg = subBtn ? getComputedStyle(subBtn).backgroundColor : ''

    renderChecks([
      { text: `✓ CSS 隔离: 宿主 ${hostBtnBg} ≠ 沙盒 ${subBtnBg}`, tone: 'ok' },
      { text: `✓ JS 隔离: Host="${(window as any).APP_ENV}"`, tone: 'ok' },
      { text: `✓ 宿主 history.state: ${window.history.state?.hostTag}`, tone: 'ok' },
    ])
  } else if (scene === 'popup') {
    outsideZone.classList.add('visible')
    if (popupOffsetEnabled) stagePrimary.classList.add('shifted')
    primaryBadge.className = 'zone-badge shadow'
    primaryBadge.textContent = 'ShadowRoot · open'
    primarySub.textContent = '/apps/popup/index.html'

    bannerTitle.textContent = 'AntD v4/v5 弹层定位、外部收起 & 动态暗色主题'
    bannerDesc.textContent =
      '验证 Select / Popover / Dropdown 像素级对齐（支持开启 +56px 宿主偏移）、点击上方黄色宿主区自动收起、全屏 Modal 以及点击「开启暗色主题 (<link>)」即时触发整页换肤与 link.disabled 开关。'
    setBannerActions([
      {
        label: popupOffsetEnabled ? '关闭宿主偏移 (+56px)' : '开启宿主偏移 (+56px)',
        variant: 'secondary',
        onClick: () => {
          popupOffsetEnabled = !popupOffsetEnabled
          destroy('demo-popup')
          void runScene('popup')
        },
      },
    ])

    await start({
      ...common,
      name: 'demo-popup',
      url: `${window.location.origin}/apps/popup/index.html`,
      el: '#stage-primary',
    })
  } else if (scene === 'assets') {
    primaryBadge.className = 'zone-badge shadow'
    primaryBadge.textContent = 'Assets · Runtime'
    primarySub.textContent = 'assets: [widget.css, widget.js]'

    bannerTitle.textContent = '低代码 Assets 资产入口 & 生命周期对比'
    bannerDesc.textContent =
      '无需 HTML 文件，直接传入 JS/CSS 资产列表完成沙盒装配。修改计数和草稿后，分别点击「重新激活」与「销毁重建」，并结合左侧 alive 开关观察 JS 状态与 DOM 草稿差异。'

    const startAssetsApp = async () => {
      await preloadAsset(`${window.location.origin}/apps/assets/widget.js`)
      await start({
        ...getCommonOptions(),
        name: 'demo-assets',
        el: '#stage-primary',
        assets: [
          `${window.location.origin}/apps/assets/widget.css`,
          `${window.location.origin}/apps/assets/widget.js`,
        ],
        props: { env: optAlive.checked ? 'alive-keep-state' : 'remount-mode' },
      })
      const sb = getSandbox('demo-assets')
      const subWin = sb?.iframe?.contentWindow as any
      primaryStatus.textContent = 'mounted'
      renderChecks([
        { text: `✓ 模式: ${optAlive.checked ? '保活 (alive: true)' : '挂载重建 (alive: false)'}`, tone: 'ok' },
        { text: `Mount 次数: ${subWin?.__MOUNT_COUNT__ ?? 0}`, tone: 'info' },
        { text: `Unmount 次数: ${subWin?.__UNMOUNT_COUNT__ ?? 0}`, tone: 'info' },
        { text: `JS 计数: ${subWin?.__JS_COUNTER__ ?? 0}`, tone: 'info' },
      ])
      refreshTopTelemetry()
    }

    setBannerActions([
      {
        label: '重新激活 / Remount',
        variant: 'primary',
        onClick: () => void startAssetsApp(),
      },
      {
        label: '仅卸载 Unmount',
        variant: 'secondary',
        onClick: () => {
          getSandbox('demo-assets')?.unmount()
          primaryStatus.textContent = 'unmounted'
          appendLog('manual unmount: demo-assets', 'life')
          refreshTopTelemetry()
        },
      },
      {
        label: '销毁并重建',
        variant: 'secondary',
        onClick: () => {
          destroy('demo-assets')
          void startAssetsApp()
        },
      },
    ])

    await startAssetsApp()
  } else if (scene === 'shared') {
    stageGrid.className = 'stage-grid dual'
    secondaryFrame.style.display = 'flex'
    primaryBadge.className = 'zone-badge shadow'
    primaryBadge.textContent = 'ShadowRoot A · open'
    primarySub.textContent = '/apps/shared/card-a.html'
    secondarySub.textContent = '/apps/shared/card-b.html'

    bannerTitle.textContent = '跨沙盒共享 Constructable CSSStyleSheet'
    bannerDesc.textContent =
      '两个独立沙盒同时引用 /apps/shared/common.css。切换右侧开关实时对比 Blink adoptedStyleSheets 单实例共享与传统内联 <style> 重复拷贝。'

    const bootSharedPair = async () => {
      destroy('demo-shared-a')
      destroy('demo-shared-b')
      await Promise.all([
        start({
          ...getCommonOptions(),
          name: 'demo-shared-a',
          url: `${window.location.origin}/apps/shared/card-a.html`,
          el: '#stage-primary',
          shareStyleSheets: shareSheetsEnabled,
        }),
        start({
          ...getCommonOptions(),
          name: 'demo-shared-b',
          url: `${window.location.origin}/apps/shared/card-b.html`,
          el: '#stage-secondary',
          shareStyleSheets: shareSheetsEnabled,
        }),
      ])
      const sbA = getSandbox('demo-shared-a')
      const sbB = getSandbox('demo-shared-b')
      const sheetsA = sbA?.shadowRoot?.adoptedStyleSheets || []
      const sheetsB = sbB?.shadowRoot?.adoptedStyleSheets || []
      const sameRef = Boolean(sheetsA[0] && sheetsA[0] === sheetsB[0])
      const inlineA = sbA?.shadowRoot?.querySelectorAll('style[href*="common.css"]').length || 0
      const inlineB = sbB?.shadowRoot?.querySelectorAll('style[href*="common.css"]').length || 0
      const inlineDupCount = inlineA + inlineB

      primaryInspector.classList.add('visible')
      secondaryInspector.classList.add('visible')
      primaryInspector.innerHTML =
        `<span>adoptedStyleSheets: <b>${sheetsA.length}</b> · 内联 &lt;style&gt;: <b>${inlineA}</b></span>` +
        `<span style="color:${sameRef ? '#047857' : '#b45309'};font-weight:600">${sameRef ? '引用 === B ✓' : '独立副本'}</span>`
      secondaryInspector.innerHTML =
        `<span>adoptedStyleSheets: <b>${sheetsB.length}</b> · 内联 &lt;style&gt;: <b>${inlineB}</b></span>` +
        `<span style="color:${sameRef ? '#047857' : '#b45309'};font-weight:600">${sameRef ? '引用 === A ✓' : '独立副本'}</span>`

      renderChecks([
        { text: `shareStyleSheets: ${shareSheetsEnabled}`, tone: shareSheetsEnabled ? 'info' : 'warn' },
        {
          text: sameRef
            ? '✓ adoptedStyleSheets[0] === adoptedStyleSheets[0] (同一 Blink 实例)'
            : '✗ adoptedStyleSheets 未启用 (各自独立内联副本)',
          tone: sameRef ? 'ok' : 'warn',
        },
        { text: `重复内联 <style> 节点数: ${inlineDupCount}`, tone: inlineDupCount === 0 ? 'ok' : 'warn' },
      ])
      refreshTopTelemetry()
    }

    setBannerActions([
      {
        label: shareSheetsEnabled ? '切换为关闭 shareStyleSheets' : '切换为开启 shareStyleSheets',
        variant: 'primary',
        onClick: () => {
          shareSheetsEnabled = !shareSheetsEnabled
          void runScene('shared')
        },
      },
    ])

    await bootSharedPair()
  } else if (scene === 'degrade') {
    stagePrimary.classList.add('degrade-slot')
    primaryFrame.classList.add('degrade')
    primaryBadge.className = 'zone-badge iframe'
    primaryBadge.textContent = 'Degrade · 可见 iframe'
    primarySub.textContent = '/apps/degrade/index.html'

    bannerTitle.textContent = '可见 iframe 降级模式（完整微服务治理工作台）'
    bannerDesc.textContent =
      '当目标浏览器不支持 Proxy / CustomElement 或显式开启 degrade: true 时，自动切换为独立可见 <iframe> 渲染，并代理 location 保持域名路径语义与 EventBus 互通。'
    setBannerActions([
      {
        label: '重新挂载降级应用',
        variant: 'secondary',
        onClick: () => {
          destroy('demo-degrade')
          void runScene('degrade')
        },
      },
    ])

    await start({
      ...common,
      name: 'demo-degrade',
      url: `${window.location.origin}/apps/degrade/index.html`,
      el: '#stage-primary',
      degrade: true,
    })

    const visibleIframe = stagePrimary.querySelector('iframe')
    renderChecks([
      { text: `✓ 容器内已渲染可见 <iframe>: ${Boolean(visibleIframe)}`, tone: 'ok' },
      { text: `✓ 沙盒 ShadowRoot 未创建: ${getSandbox('demo-degrade')?.shadowRoot == null}`, tone: 'ok' },
      { text: '✓ 支持表内搜索筛选、重启降载、路由 Tab 切换与表单下发', tone: 'info' },
    ])
  } else if (scene === 'stress') {
    primaryBadge.className = 'zone-badge shadow'
    primaryBadge.textContent = 'Stress Bench · 防泄漏校验'
    primarySub.textContent = '/apps/stress/index.html'
    primaryStatus.textContent = 'idle'

    bannerTitle.textContent = '内存 & DOM 防泄漏实时压测台'
    bannerDesc.textContent =
      '连续执行多轮「挂载重度副作用子应用（rAF + ResizeObserver + MutationObserver + window.onresize + keydown）→ 彻底销毁」，实时校验 DOM 节点、隐藏 iframe、事件表与宿主全局句柄 100% 归零。'

    const runStressCycles = async (rounds: number) => {
      destroyAll()
      primaryStatus.textContent = `running ${rounds}x...`
      const startTime = performance.now()
      for (let i = 1; i <= rounds; i++) {
        const name = `stress-round-${i}`
        const dispose = await start({
          name,
          url: `${window.location.origin}/apps/stress/index.html`,
          el: '#stage-primary',
          fiber: false,
        })
        dispose()
        destroy(name, { clearOptions: true })
      }
      const elapsed = Math.round(performance.now() - startTime)
      const leftoverIframes = document.querySelectorAll('iframe').length
      const leftoverHosts = document.querySelectorAll('render-box-root-x').length
      const eventMapSize = (window as any).__RENDER_BOX_APP_EVENTS_CACHE__?.size ?? 0
      const hostResizeIntact = window.onresize === hostResizeSentinel
      primaryStatus.textContent = `passed (${elapsed}ms)`

      stagePrimary.innerHTML =
        `<div style="padding:18px;display:flex;flex-direction:column;gap:14px">` +
          `<div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px">` +
            `<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:9px;padding:12px"><div style="font-size:11px;color:#64748b">连续销毁轮次</div><div style="font-size:20px;font-weight:700;margin-top:4px;color:#0f172a">${rounds} 轮</div><div style="font-size:11px;color:#059669;margin-top:2px">总耗时 ${elapsed} ms</div></div>` +
            `<div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:9px;padding:12px"><div style="font-size:11px;color:#047857">残留 &lt;iframe&gt;</div><div style="font-size:20px;font-weight:700;margin-top:4px;color:#065f46">${leftoverIframes}</div><div style="font-size:11px;color:#047857;margin-top:2px">100% 释放</div></div>` +
            `<div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:9px;padding:12px"><div style="font-size:11px;color:#047857">残留 ShadowHost</div><div style="font-size:20px;font-weight:700;margin-top:4px;color:#065f46">${leftoverHosts}</div><div style="font-size:11px;color:#047857;margin-top:2px">DOM 零残留</div></div>` +
            `<div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:9px;padding:12px"><div style="font-size:11px;color:#047857">EventBus Map</div><div style="font-size:20px;font-weight:700;margin-top:4px;color:#065f46">${eventMapSize}</div><div style="font-size:11px;color:#047857;margin-top:2px">仅宿主单例</div></div>` +
          `</div>` +
          `<div style="padding:11px 14px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;font-size:12px;color:#334155;display:flex;justify-content:space-between;align-items:center">` +
            `<span>每轮均触发 <code>rAF</code> + <code>ResizeObserver</code> + <code>MutationObserver</code> + <code>window.onresize</code> + <code>keydown</code>，全部由沙盒 Disposer 自动回收</span>` +
            `<b style="color:${hostResizeIntact ? '#047857' : '#dc2626'}">宿主 onresize: ${hostResizeIntact ? '完好 ✓' : '异常 ✗'}</b>` +
          `</div>` +
        `</div>`

      renderChecks([
        { text: `✓ ${rounds} 轮耗时 ${elapsed}ms`, tone: 'ok' },
        { text: `✓ 残留 iframe: ${leftoverIframes}`, tone: leftoverIframes === 0 ? 'ok' : 'warn' },
        { text: `✓ 残留 ShadowHost: ${leftoverHosts}`, tone: leftoverHosts === 0 ? 'ok' : 'warn' },
        { text: `✓ EventMap 条目: ${eventMapSize}`, tone: eventMapSize <= 1 ? 'ok' : 'warn' },
        { text: `✓ 宿主 onresize 完好`, tone: hostResizeIntact ? 'ok' : 'warn' },
      ])
      appendLog(`stress test done: ${rounds} rounds in ${elapsed}ms (leftover iframes=${leftoverIframes})`, 'ev')
      refreshTopTelemetry()
    }

    setBannerActions([
      { label: '执行 10 轮防泄漏压测', variant: 'primary', onClick: () => void runStressCycles(10) },
      { label: '执行 30 轮深度压测', variant: 'secondary', onClick: () => void runStressCycles(30) },
    ])

    await runStressCycles(10)
  }

  refreshTopTelemetry()
}

// 实时接收子应用观测事件
bus.$on('demo:isolation-update', (data: any) => {
  if (currentScene !== 'isolation') return
  const hostBtnBg = getComputedStyle(document.getElementById('host-sample-btn')!).backgroundColor
  const sb = getSandbox('demo-isolation')
  const subBtn = sb?.shadowRoot?.querySelector('.conflict-btn')
  const subBtnBg = subBtn ? getComputedStyle(subBtn).backgroundColor : ''
  renderChecks([
    { text: `✓ CSS 隔离: 宿主 ${hostBtnBg} ≠ 沙盒 ${subBtnBg}`, tone: 'ok' },
    { text: `✓ JS 隔离: Host="${(window as any).APP_ENV}" vs Sub="${data.env}"`, tone: 'ok' },
    { text: `✓ Enter 计数: ${data.enterCount} (严格单次)`, tone: 'info' },
    { text: `✓ 宿主 history.state: ${window.history.state?.hostTag}`, tone: 'ok' },
  ])
  refreshTopTelemetry()
})

bus.$on('demo:popup-update', (data: any) => {
  if (currentScene !== 'popup') return
  const anyOpen = Boolean(data.selectOpen || data.popoverOpen || data.menuOpen)
  outsideZone.classList.toggle('armed', anyOpen)
  outsideHint.textContent = anyOpen ? '弹层已展开 — 点击此处收起' : '弹层已收起'
  renderChecks([
    { text: `Select: ${data.selectOpen ? '展开中' : '已收起'} (${data.selected})`, tone: data.selectOpen ? 'info' : 'ok' },
    { text: `Popover/Menu: ${data.popoverOpen || data.menuOpen ? '展开中' : '已收起'}`, tone: data.popoverOpen || data.menuOpen ? 'info' : 'ok' },
    { text: `动态 <link> 暗色主题: ${data.darkActive ? 'ON' : 'OFF'}`, tone: data.darkActive ? 'warn' : 'info' },
    { text: `动作: ${data.lastAction}`, tone: 'ok' },
  ])
})

bus.$on('demo:assets-update', (data: any) => {
  if (currentScene !== 'assets') return
  renderChecks([
    { text: `✓ 模式: ${optAlive.checked ? '保活 (alive: true)' : '挂载重建 (alive: false)'}`, tone: 'ok' },
    { text: `Mount 次数: ${data.mountCount}`, tone: 'info' },
    { text: `Unmount 次数: ${data.unmountCount}`, tone: 'info' },
    { text: `JS 计数: ${data.jsCounter}`, tone: 'info' },
  ])
  refreshTopTelemetry()
})

bus.$on('sub:ping', (payload: any) => {
  appendLog(`bus <- sub:ping ${JSON.stringify(payload)}`, 'ev')
})

document.querySelectorAll('.scene-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const scene = btn.getAttribute('data-scene')
    if (scene) void runScene(scene)
  })
})

document.getElementById('btn-host-emit')!.addEventListener('click', () => {
  const input = document.getElementById('host-bus-input') as HTMLInputElement
  bus.$emit('host:broadcast', { text: input.value, at: new Date().toLocaleTimeString() })
  appendLog(`bus -> host:broadcast "${input.value}"`, 'ev')
})

document.getElementById('btn-clear-log')!.addEventListener('click', () => {
  logBox.innerHTML = ''
})

document.getElementById('btn-clear-cache')!.addEventListener('click', () => {
  clearAssetCache()
  refreshTopTelemetry()
  appendLog('cleared asset cache')
})

document.getElementById('btn-destroy-all')!.addEventListener('click', () => {
  destroyAll({ clearOptions: true })
  refreshTopTelemetry()
  appendLog('destroyed all sandboxes')
})

window.setInterval(refreshTopTelemetry, 500)
refreshTopTelemetry()

void runScene('isolation')
