window.APP_ENV = 'SANDBOX-ISOLATED';
window.__COUNT__ = 1;
let enterCount = 0;
let seq = 2044;

const envBadge = document.getElementById('env-badge');
const counterEl = document.getElementById('sub-counter');
const routeEl = document.getElementById('route-display');
const kbdCountEl = document.getElementById('kbd-count');
const kbdInput = document.getElementById('kbd-input');
const tbody = document.getElementById('order-tbody');
const msgEl = document.getElementById('host-msg');

function syncUi() {
  envBadge.textContent = 'window.APP_ENV = "' + window.APP_ENV + '"';
  counterEl.textContent = String(window.__COUNT__);
  routeEl.textContent = location.pathname + location.search + location.hash;
  window.$provide.bus.$emit('demo:isolation-update', {
    env: window.APP_ENV,
    count: window.__COUNT__,
    enterCount,
    route: location.pathname + location.search + location.hash,
  });
}
syncUi();

document.getElementById('btn-mutate-global').addEventListener('click', () => {
  window.__COUNT__++;
  window.APP_ENV = 'SUB-MUTATED-#' + window.__COUNT__;
  syncUi();
});

document.getElementById('btn-push-route').addEventListener('click', () => {
  history.pushState({ from: 'sub' }, '', '/apps/isolation/detail?id=42#top');
  syncUi();
});

document.getElementById('btn-reset-route').addEventListener('click', () => {
  history.pushState(null, '', '/apps/isolation/index.html');
  syncUi();
});

document.getElementById('btn-emit-host').addEventListener('click', () => {
  window.$provide.bus.$emit('sub:ping', {
    from: 'isolation-sandbox',
    subEnv: window.APP_ENV,
    count: window.__COUNT__,
    time: new Date().toLocaleTimeString(),
  });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    enterCount++;
    kbdCountEl.textContent = 'Enter: ' + enterCount + ' 次';
    const title = (kbdInput.value || '').trim() || ('键盘新建工单 #' + enterCount);
    const tr = document.createElement('tr');
    tr.innerHTML = '<td>#ORD-' + (seq++) + '</td><td></td><td><span class="row-pill">新建</span></td><td>Keydown</td>';
    tr.children[1].textContent = title;
    tbody.prepend(tr);
    kbdInput.value = '';
    syncUi();
  }
});

window.$provide.bus.$on('host:broadcast', (payload) => {
  msgEl.textContent = '收到: ' + payload.text;
});
