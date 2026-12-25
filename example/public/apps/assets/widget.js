window.__MOUNT_COUNT__ = 0;
window.__UNMOUNT_COUNT__ = 0;
window.__JS_COUNTER__ = 0;
let uptimeTimer = null;
let uptimeSec = 0;

function emitAssetsState() {
  window.$provide?.bus?.$emit('demo:assets-update', {
    mountCount: window.__MOUNT_COUNT__,
    unmountCount: window.__UNMOUNT_COUNT__,
    jsCounter: window.__JS_COUNTER__,
  });
}

window.__SANDBOX_MOUNT = () => {
  window.__MOUNT_COUNT__++;
  uptimeSec = 0;
  const root = document.getElementById('root');
  root.innerHTML =
    '<div class="widget-shell">' +
      '<div class="widget-head">' +
        '<div>' +
          '<div class="widget-title">低代码 Assets 资产组件（纯 JS/CSS 装配 · 无 HTML 入口）</div>' +
          '<div class="widget-sub">左侧验证 JS 内存计数留存，右侧验证 DOM 表单草稿在 alive=true 与 alive=false 下的差异</div>' +
        '</div>' +
        '<span class="widget-badge">Mount #' + window.__MOUNT_COUNT__ + ' · Unmount #' + window.__UNMOUNT_COUNT__ + ' · Uptime <b id="uptime-val">0s</b> · $provide.location: ' + (window.$provide.location ? '✓' : '✗') + '</span>' +
      '</div>' +
      '<div class="widget-grid">' +
        '<div class="widget-card">' +
          '<div class="card-label">JS 内存状态（iframe 存活期持久）</div>' +
          '<button id="inc-btn" class="widget-btn">JS 内存计数 +1（当前: <span id="cnt">' + window.__JS_COUNTER__ + '</span>）</button>' +
          '<div class="bars" id="mini-bars">' +
            '<div class="bar" style="height:28%"></div>' +
            '<div class="bar" style="height:46%"></div>' +
            '<div class="bar" style="height:36%"></div>' +
            '<div class="bar" style="height:62%"></div>' +
            '<div class="bar" id="live-bar" style="height:' + Math.min(100, 24 + window.__JS_COUNTER__ * 15) + '%"></div>' +
          '</div>' +
        '</div>' +
        '<div class="widget-card">' +
          '<div class="card-label">DOM 表单草稿（对比保活 vs 重挂载）</div>' +
          '<div class="field-row">' +
            '<input id="dom-draft" class="widget-input" placeholder="输入草稿标题（alive 开启时 Remount 不清空，关闭时重建清空）..." />' +
            '<textarea class="widget-textarea" placeholder="补充备注信息..."></textarea>' +
          '</div>' +
          '<div class="check-row">' +
            '<label><input type="checkbox" checked /> 启用预热缓存</label>' +
            '<label><input type="checkbox" /> 自动发布草稿</label>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';

  root.querySelector('#inc-btn').addEventListener('click', () => {
    window.__JS_COUNTER__++;
    root.querySelector('#cnt').textContent = String(window.__JS_COUNTER__);
    root.querySelector('#live-bar').style.height = Math.min(100, 24 + window.__JS_COUNTER__ * 15) + '%';
    emitAssetsState();
  });

  if (uptimeTimer) clearInterval(uptimeTimer);
  uptimeTimer = setInterval(() => {
    uptimeSec++;
    const el = root.querySelector('#uptime-val');
    if (el) el.textContent = uptimeSec + 's';
  }, 1000);

  emitAssetsState();
};

window.__SANDBOX_UNMOUNT = () => {
  window.__UNMOUNT_COUNT__++;
  if (uptimeTimer) {
    clearInterval(uptimeTimer);
    uptimeTimer = null;
  }
  const root = document.getElementById('root');
  if (root) root.innerHTML = '';
  emitAssetsState();
};
