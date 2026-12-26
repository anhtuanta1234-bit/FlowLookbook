/* Flow Lookbook — giao diện. JS thuần, không cần build. */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Dự án cũ có thể còn lưu nhật ký “bấm Ổn”: đổi ngay khi hiển thị, không đợi migrate ở server.
const logoText = (s) => String(s ?? '').replace(/Ổn/g, 'Chọn');
// Link manifest cập nhật do server cung cấp (đặt trong server.js, không cần người dùng điền).
let UPDATE_MANIFEST_URL = '';
let CURRENT_VERSION = '';
const compareVer = (a, b) => {
  const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
};
const S = { projects: [], selectedProjectIds: new Set(), projectDeleteApi: false, id: null, p: null, cfg: {}, koc: [], flow: {}, fireflyQuota: null, stage: 1, socialTab: false, open: new Set(), dismissed: new Set(), quotaHidden: new Set(), hidePause: null, updateDialogOpen: false, preview: new Map(), liveDot: new Set(), gmailOpened: new Set(), localStatus: null };
// Chế độ xóa logo đang bật: 'firefly' (Adobe Firefly) hoặc 'local' (AI chạy ngay trên máy).
const logoMode = () => (S.cfg?.logoEngine === 'local' ? 'local' : 'firefly');
const LOCAL_LOGO_STEPS = [
  'Chuẩn bị ảnh 9:16',
  'AI cục bộ xóa logo (tối đa 4 ảnh song song)',
  'Xem trước trong “Ảnh đã xóa logo”',
  'Bấm “Chọn” từng ảnh hoặc “Chọn tất cả”',
];
function localFlowIndex(lr) {
  const st = lr?.status || '';
  if (st === 'approved' || st === 'skipped') return LOCAL_LOGO_STEPS.length;
  if (st === 'waiting_ok') return 3;
  if (st === 'preparing' || st === 'downloading') return 1;
  return 0;
}
const projectNameOrder = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
// Xếp dự án theo ĐÚNG số trong tên: dự án 1, dự án 2, dự án 3… (DA1, DA2, DA3…).
// Dự án không có số thì xếp sau, giữ thứ tự tạo để không nhảy lung tung.
const projectNumber = (p) => {
  const m = String(p?.name || '').match(/(\d+)\s*$/);
  return m ? Number(m[1]) : Infinity;
};
const sortedProjects = () => [...S.projects].sort((a, b) => {
  const na = projectNumber(a), nb = projectNumber(b);
  if (na !== nb) return na - nb;
  return ((a.createdAt || 0) - (b.createdAt || 0)) || projectNameOrder.compare(a.name || '', b.name || '');
});
// Giống quy tắc safeName ở server: bỏ ký tự cấm trong tên thư mục rồi mới so trùng,
// để "a/b" và "a b" được coi là cùng một tên ngay trên giao diện.
const normName = (s) => String(s ?? '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const duplicateName = (name, excludeId) => S.projects.some((p) => p.id !== excludeId && normName(p.name) === normName(name));
// Hết lượt Firefly: bấm “Đổi Gmail” thì nhớ lại để nút chuyển thành “Tiếp tục”.
const gmailKey = (sid) => `flb:gmail:${S.p?.id}:${sid}`;
function gmailReady(sid) {
  if (S.gmailOpened.has(sid)) return true;
  try { return localStorage.getItem(gmailKey(sid)) === '1'; } catch (_) { return false; }
}
function markGmailChanged(sid) {
  S.gmailOpened.add(sid);
  try { localStorage.setItem(gmailKey(sid), '1'); } catch (_) {}
}
function clearGmailChanged(sid) {
  S.gmailOpened.delete(sid);
  try { localStorage.removeItem(gmailKey(sid)); } catch (_) {}
}
const WELCOME = document.querySelector('#main').innerHTML; // màn hình chính (hướng dẫn 3 bước)
function showWelcome() {
  S.id = null; S.p = null; document.title = 'Flow Lookbook — Tạo ảnh lookbook thời trang hàng loạt với Google Flow';
  try { localStorage.removeItem('lastProject'); } catch (_) {}
  document.querySelector('#main').innerHTML = WELCOME; renderSidebar();
}

// Mỗi lượt luôn ra đúng 4 ảnh, 9:16: lưới kết quả luôn là 4 cột để thấy đủ 4 ảnh trên một hàng, ở mọi bước.
document.documentElement.style.setProperty('--cols', '4');

// ---------- biểu tượng ----------
const ic = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
const I = {
  zoom: ic('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3M11 8v6M8 11h6"/>'),
  redo: ic('<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>'),
  reload: ic('<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>'),
  crop: ic('<path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14"/>'),
  trash: ic('<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/>'),
  check: ic('<path d="M20 6L9 17l-5-5"/>'),
  plus: ic('<path d="M12 5v14M5 12h14"/>'),
  sun: ic('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  moon: ic('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>'),
  menu: ic('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  swap: ic('<path d="M7 7h13l-3-3M17 17H4l3 3"/>'),
  x: ic('<path d="M18 6L6 18M6 6l12 12"/>'),
  left: ic('<path d="M15 18l-6-6 6-6"/>'),
  right: ic('<path d="M9 18l6-6-6-6"/>'),
  fit: ic('<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/>'),
  folder: ic('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'),
  pencil: ic('<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>'),
  gear: ic('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  circle: ic('<circle cx="12" cy="12" r="8.5"/>'),
  checkFill: ic('<circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none"/><path d="M7.8 12.4l3 3 5.5-6" stroke="#fff" stroke-width="2.4"/>'),
  chevL: ic('<path d="M11 17l-5-5 5-5M18 17l-5-5 5-5"/>'),
  chevR: ic('<path d="M13 17l5-5-5-5M6 17l5-5-5-5"/>'),
  more: ic('<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>'),
  image: ic('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>'),
  play: ic('<path d="M6 4l14 8-14 8z"/>'),
  stop: ic('<rect x="6.5" y="6.5" width="11" height="11" rx="2.6" fill="currentColor" stroke="none"/>'),
  lock: ic('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
};

async function api(method, url, body, raw) {
  const opt = { method, headers: {} };
  if (raw) opt.body = raw; else if (body !== undefined) { opt.headers['content-type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(url, opt);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Lỗi ${r.status}`);
  return data;
}
function toast(msg, kind = '', opts = {}) {
  const el = document.createElement('div'); el.className = 'toast ' + kind; el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  const tx = document.createElement('span'); tx.className = 'ttxt'; tx.textContent = msg; el.append(tx);
  const btns = document.createElement('div'); btns.className = 'tbtns';
  if (kind === 'err' && /flow/i.test(msg) && !opts.action) { const o = document.createElement('button'); o.className = 'btn sm'; o.textContent = 'Mở Flow'; o.title = 'Mở Flow để xem và xử lý trực tiếp'; o.onclick = () => { api('POST', '/api/flow/reveal', S.id ? { projectId: S.id, stage: S.stage } : {}).catch(fail); }; btns.append(o); }
  if (opts.action) { const o = document.createElement('button'); o.className = 'btn sm primary'; o.textContent = opts.action.label; o.title = opts.action.title || ''; o.onclick = () => { try { opts.action.onClick(); } catch (er) { fail(er); } }; btns.append(o); }
  const x = document.createElement('button'); x.className = 'tclose'; x.type = 'button'; x.setAttribute('aria-label', 'Tắt thông báo'); x.title = 'Tắt'; x.textContent = '×'; btns.append(x);
  el.append(btns);
  const duration = opts.duration || 8000;
  const dismiss = setTimeout(() => el.remove(), duration);
  x.onclick = () => { clearTimeout(dismiss); el.remove(); };
  const container = $('#toasts');
  container.append(el);
  while (container.children.length > 5) container.firstElementChild.remove();
  return el;
}
const fail = (e) => toast(e.message || String(e), 'err');
const imgUrl = (f) => `/files/p/${S.id}/${f}`;
const kocUrl = (id) => `/files/koc/${encodeURIComponent(id)}`;
const PK = { 1: 's1', 2: 's2', 3: 's3', 4: 's3' }; // Bước 4 dùng lại ảnh/cảnh của Bước 3

// ---------- giao diện sáng / tối ----------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('theme', t); } catch (_) {}
  $('#btnTheme').innerHTML = t === 'dark' ? I.sun : I.moon;
}
function curTheme() { return document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'); }
$('#btnTheme').onclick = () => applyTheme(curTheme() === 'dark' ? 'light' : 'dark');
applyTheme(curTheme());

// ---------- tải lại giao diện (giữ nguyên dữ liệu và việc đang chạy) ----------
// Chỉ nạp lại PHẦN GIAO DIỆN. Máy chủ, hàng đợi và mọi lượt đang chạy vẫn tiếp tục;
// giao diện mới tự nối lại và hiển thị đúng trạng thái hiện tại — không mất gì.
async function reloadUI() {
  try {
    // Lưu ngay chữ đang gõ trong ô prompt (nếu có) để nạp lại không mất chữ.
    const vi = $('#vi'), en = $('#en');
    if (S.p && vi && en) {
      const k = PK[S.stage];
      if (tr[k]) clearTimeout(tr[k].timer);
      await api('PATCH', `/api/projects/${S.p.id}`, { [k]: { promptVi: vi.value, promptEn: en.value, enFrom: (tr[k] && tr[k].enFrom) || vi.value } }).catch(() => {});
    }
    clearSaveTimer(false); // reloadUI vừa lưu xong ô prompt hiện tại → bỏ timer cũ, không để nó ghi nhầm ô/bước
  } catch (_) {}
  location.reload();
}
// Nút Tải lại trên header đã bỏ: chỉ dùng chuột phải → “Tải lại giao diện” (xem ngay dưới đây).

// ---------- menu chuột phải: nút "Tải lại giao diện" ----------
const ctxEl = $('#ctxmenu');
const hideCtx = () => ctxEl.classList.add('hidden');
function showCtx(x, y) {
  ctxEl.innerHTML = `<button class="ctxitem" type="button" role="menuitem">${I.reload}<span>Tải lại giao diện</span></button>`;
  ctxEl.querySelector('.ctxitem').onclick = () => { hideCtx(); reloadUI(); };
  ctxEl.classList.remove('hidden');
  const r = ctxEl.getBoundingClientRect();
  ctxEl.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 8)) + 'px';
  ctxEl.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 8)) + 'px';
}
document.addEventListener('contextmenu', (e) => {
  // Ô nhập liệu / ảnh giữ menu chuột phải của trình duyệt (Sao chép, Dán, Lưu ảnh…).
  if (e.target.closest?.('input, textarea, [contenteditable="true"], img')) return;
  e.preventDefault(); showCtx(e.clientX, e.clientY);
});
document.addEventListener('pointerdown', (e) => { if (!ctxEl.contains(e.target)) hideCtx(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideCtx(); });
window.addEventListener('blur', hideCtx);
document.addEventListener('scroll', hideCtx, true);

// Máy khác lần đầu mở app mà chưa từng chọn thư mục lưu ảnh → hiện thông báo, có nút chọn ngay.
function promptOutputFolder() {
  if (S.cfg.fixedOutputRoot || S.cfg.outputRootChosen) return;
  const action = window.flowBridge?.pickFolder
    ? {
        label: 'Chọn thư mục…', title: 'Chọn nơi lưu ảnh 2K',
        onClick: async () => {
          try {
            const dir = await window.flowBridge.pickFolder(S.cfg.outputRoot || '');
            if (!dir) return;
            await api('POST', '/api/config', { outputRoot: dir });
            S.cfg.outputRoot = dir; S.cfg.outputRootChosen = true;
            toast('Đã lưu thư mục lưu ảnh: ' + dir, 'ok', { duration: 10000 });
          } catch (er) { fail(er); }
        },
      }
    : { label: 'Mở Cài đặt', title: 'Gõ hoặc dán đường dẫn thư mục trong Cài đặt', onClick: () => $('#btnSettings').click() };
  toast('Chưa chọn thư mục lưu ảnh 2K. Bấm “Chọn thư mục…” để tool lưu ảnh đúng chỗ (hoặc vào Cài đặt).', 'warn', { duration: 60000, action });
}

// Gộp nhiều sự kiện SSE trong ~80ms thành một lần vẽ: chạy nhiều dự án cùng lúc
// (nhiều lượt Flow/Firefly cập nhật liên tục) giao diện vẫn mượt, không nhấp nháy.
let uiFlushTimer = 0;
let uiFlushSelected = false;
// Lỗi khi vẽ lại giao diện trước đây bị nuốt im lặng → khung hình đứng ở dữ liệu cũ mà không ai biết.
let uiErrorAt = 0;
function reportUiError(e) {
  console.error('UI render error', e);
  if (Date.now() - uiErrorAt < 60000) return; // báo tối đa 1 lần/phút, tránh spam khi SSE dồn dập
  uiErrorAt = Date.now();
  toast('Giao diện gặp lỗi khi cập nhật. Nếu thông tin hiển thị sai, bấm chuột phải → “Tải lại giao diện”.', 'err', { duration: 15000 });
}
function scheduleProjectUi(selected) {
  if (selected) uiFlushSelected = true;
  if (uiFlushTimer) return;
  uiFlushTimer = setTimeout(() => {
    uiFlushTimer = 0;
    const doSelected = uiFlushSelected;
    uiFlushSelected = false;
    try { renderSidebar(); } catch (e) { reportUiError(e); }
    if (!doSelected || !S.p) return;
    try { refresh(); } catch (e) { reportUiError(e); }
    if (S.stage === 4) refreshFlow();
  }, 80);
}
// Server tự xóa dự án ngay sau khi gửi Telegram xong → bỏ khỏi giao diện ngay.
function applyProjectDelete(id) {
  const gone = S.projects.find((p) => p.id === id);
  S.projects = S.projects.filter((p) => p.id !== id);
  S.selectedProjectIds.delete(id);
  let switching = null;
  if (S.id === id) {
    S.id = null; S.p = null;
    if (S.projects.length) switching = selectProject(sortedProjects()[0].id);
    else showWelcome();
  }
  renderSidebar();
  if (gone) toast(`Dự án "${gone.name}" đã được tự xóa vì đã gửi Telegram xong.`, '', { duration: 12000 });
  return switching;
}

// ---------- khởi động ----------
async function init() {
  // Một lời gọi lỗi lúc khởi động không được làm app trắng/giao diện kẹt: dùng mặc định rồi báo Thử lại.
  try { S.cfg = await api('GET', '/api/config'); } catch (e) { S.cfg = {}; fail(e); }
  syncLogoToggle();
  startFireflyPreview();
  startLocalStatusPoll();
  try {
    const v = await api('GET', '/api/version');
    CURRENT_VERSION = v.version || '';
    UPDATE_MANIFEST_URL = v.updateUrl || '';
    const el = $('#appVer'); if (el && CURRENT_VERSION) el.textContent = 'v' + CURRENT_VERSION;
  } catch (_) {}
  // Bản mới vừa cài xong và mở lại: chỉ báo thành công nếu đúng phiên bản đang chạy.
  let updateSuccessShown = false;
  try {
    const done = await window.flowBridge?.consumeUpdateSuccess?.();
    if (done && (!CURRENT_VERSION || compareVer(done, CURRENT_VERSION) === 0)) {
      toast('Cập nhật phiên bản v' + done + ' thành công!', 'ok', { duration: 15000 });
      updateSuccessShown = true;
    }
  } catch (_) {}
  // Cài đặt thất bại ở lần trước: chỉ báo lỗi khi KHÔNG có thông báo thành công ở trên
  // (vỏ Electron cũ chưa có hàm này thì optional chaining giúp bỏ qua quietly).
  if (!updateSuccessShown) {
    try {
      const errMsg = await window.flowBridge?.consumeUpdateError?.();
      if (errMsg) toast(String(errMsg), 'err', { duration: 15000 });
    } catch (_) {}
  }
  try { S.koc = await api('GET', '/api/koc'); } catch (_) { S.koc = []; }
  try { S.projects = await api('GET', '/api/projects'); }
  catch (e) {
    S.projects = [];
    toast('Không tải được danh sách dự án. Kiểm tra kết nối rồi thử lại.', 'err', {
      duration: 30000,
      action: { label: 'Thử lại', title: 'Tải lại giao diện', onClick: () => location.reload() },
    });
  }
  try { S.projectDeleteApi = (await api('GET', '/api/projects/delete-capabilities')).safeDelete === true; } catch (_) { S.projectDeleteApi = false; }
  // Tự kiểm tra cập nhật khi mở app (chạy ngầm, không chặn giao diện).
  setTimeout(() => { checkUpdate(false).catch(() => {}); }, 1200);
  renderSidebar(); refreshFlow(); setInterval(refreshFlow, 6000);
  let last = null;
  try { last = localStorage.getItem('lastProject'); } catch (_) {}
  if (last && S.projects.find((p) => p.id === last)) await selectProject(last).catch(() => {});
  const es = new EventSource('/api/events');
  es.onopen = async () => {
    const id = S.id;
    if (!id) return;
    try {
      const data = await api('GET', `/api/projects/${id}`);
      if (S.id !== id) return;
      const previousStage = S.stage;
      S.p = data;
      // Tắt Bước 4 thì dù server đã mở Bước 4, giao diện vẫn chỉ dừng ở Bước 3.
      const nextStage = !S.cfg?.removeLogoEnabled && data.stage >= 4 ? 3 : data.stage;
      if (nextStage > previousStage) {
        S.stage = nextStage;
        S.socialTab = false;
        renderMain();
        const g = data.autoGo;
        if (g && g.to === nextStage && g.at !== S.lastGo) {
          S.lastGo = g.at;
          toast(`${data.name}: đã tự động chuyển sang Bước ${nextStage}.`, 'ok');
        }
      } else refresh();
    } catch (_) {}
  };
  es.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch (_) { return; }
    if (msg.type === 'project-delete') {
      Promise.resolve(applyProjectDelete(msg.data?.id)).catch(() => {});
      return;
    }
    if (msg.type !== 'project') return;
    const data = msg.data;
    const i = S.projects.findIndex((p) => p.id === data.id);
    if (i >= 0) {
      announceProjectCompletions(S.projects[i], data);
      S.projects[i] = data;
    } else S.projects.unshift(data);
    if (data.id === S.id) {
      S.p = data;
      const g = data.autoGo;
      if (g && g.at !== S.lastGo && Date.now() - g.at < 30000) {
        S.lastGo = g.at;
        const to = !S.cfg?.removeLogoEnabled && g.to >= 4 ? 3 : g.to;
        if (data.stage >= g.to && S.stage === to - 1) {
          S.stage = to;
          S.socialTab = false;
          renderMain();
          toast(`${data.name}: đã tự động chuyển sang Bước ${to}.`, 'ok');
          scheduleProjectUi(false);
          return;
        }
      }
      scheduleProjectUi(true);
    } else scheduleProjectUi(false);
  };
  promptOutputFolder();
}
function projectWorkItems(project) {
  return [
    { key: '1', stage: 1, state: project.s1 },
    { key: '2', stage: 2, state: project.s2 },
    ...(project.s3?.scenes || []).map((scene) => ({ key: `3:${scene.id}`, stage: 3, scene, state: scene })),
  ];
}
function announceProjectCompletions(previous, current) {
  const oldItems = new Map(projectWorkItems(previous).map((item) => [item.key, item]));
  const label = current.name || 'Dự án';
  for (const item of projectWorkItems(current)) {
    const old = oldItems.get(item.key);
    const oldRuns = new Map((old?.state?.runs || []).map((run) => [run.id, run]));
    for (const run of item.state?.runs || []) {
      const oldRun = oldRuns.get(run.id);
      const oldStatus = oldRun?.status;
      const step = `Bước ${item.stage}${item.scene ? ` · ${item.scene.label}` : ''}`;
      // Chỉ báo "đã tạo xong" KHI tất cả ảnh đã lên 2K (preview2kDoneAt đã set)
      if (run.status === 'done' && run.preview2kDoneAt && !oldRun?.preview2kDoneAt) {
        const count = run.images?.length || S.cfg.imagesPerRun || 4;
        toast(`${label}: đã tạo xong ${count} ảnh 2K ở ${step}.`, 'ok');
      } else if (run.status === 'error' && oldStatus !== 'error') {
        if (run.errorCode === 'FLOW_BLOCKED_GIVE_UP') {
          toast(run.error, 'err', {
            duration: 20000,
            action: {
              label: 'Mở Flow',
              title: 'Mở Flow ở dự án của cảnh này để kiểm tra',
              onClick: () => api('POST', '/api/flow/reveal', { projectId: current.id, stage: 3, sceneId: item.scene?.id }).catch(fail),
            },
          });
        } else {
          toast(`${label}: lượt chạy ${step} bị lỗi. ${run.error || 'Hãy mở dự án để kiểm tra.'}`, 'err');
        }
      }
      // 2K lỗi dứt điểm (Flow báo không tăng được độ phân giải…) nhưng lượt vẫn tạo ảnh xong:
      // báo rõ ngay khi trạng thái đổi, kèm nút thử lại chỉ các ảnh còn thiếu 2K.
      if (run.status === 'done' && run.upgradeError && !run.upgrading && run.upgradeError !== oldRun?.upgradeError && !/tạm hoãn/.test(run.upgradeError)) {
        toast(`${label}: ${step} — ${run.upgradeError}`, 'err', {
          duration: 25000,
          action: {
            label: 'Thử lại 2K',
            title: 'Chỉ tải lại những ảnh còn thiếu bản 2K của lượt này',
            onClick: () => api('POST', `/api/projects/${current.id}/upgrade-run`, { stage: item.stage, runId: run.id, sceneId: item.scene?.id }).then(() => toast('Đang thử lại 2K…', 'ok')).catch(fail),
          },
        });
      }
    }
    if (item.stage < 3 && item.state?.hq?.status === 'done' && old?.state?.hq?.status !== 'done') {
      toast(`${label}: đã hoàn tất Bước ${item.stage}, ảnh 2K đã sẵn sàng.`, 'ok');
    }
    if (item.stage === 3 && item.state?.chosen?.status === 'saved' && old?.state?.chosen?.status !== 'saved') {
      toast(`${label}: đã lưu xong ảnh 2K cho ${item.scene.label}.`, 'ok');
    }
  }
  // Bước 4: báo từng mốc ngay trong Bước 4; Bước 3 không hiện gì về xóa logo.
  if (S.stage === 4) {
    const oldScenes = new Map((previous.s3?.scenes || []).map((s) => [s.id, s]));
    for (const sc of current.s3?.scenes || []) {
      const before = oldScenes.get(sc.id)?.logoRemoval?.status;
      const now = sc.logoRemoval?.status;
      if (!now || now === before) continue;
      if (now === 'waiting_ok') toast(`${label}: ${sc.label} đã xóa logo. Bấm “Chọn” để lưu ảnh sạch.`, 'ok');
      else if (now === 'approved') toast(`${label}: ${sc.label} đã lưu ảnh sạch vào anhdaxoalogo.`, 'ok');
      else if (now === 'quota_blocked') toast(`${label}: Firefly hết lượt ở ${sc.label}. Đổi Gmail rồi bấm “Tiếp tục”.`, 'err');
    }
  }
}
// Chip Firefly được tạo lại mỗi lần vẽ Bước 4, nên phải tự cập nhật ngay sau khi vẽ
// và ngay sau khi bấm “Kết nối Firefly” (không đợi vòng poll 6 giây).
// Trạng thái lấy từ /api/flow/status → firefly.status() đọc Chrome riêng cổng 9334.
// Chip “Free n/3” phải nhảy ngay sau mỗi ảnh Firefly tạo xong, không đợi đổi bước
// hay vòng poll 6 giây: sự kiện project chỉ gọi refresh(), không gọi renderMain().
function syncFireflyDaily() {
  const el = $('#fireflyDailyChip'); if (!el) return;
  const d = S.flow.fireflyDaily || {};
  const limit = Math.max(1, Number(d.limit) || 3);
  const used = Math.max(0, Number(d.count) || 0);
  const text = `Free ${used}/${limit}`;
  if (el.textContent !== text) el.textContent = text;
}
function syncFireflyChip() {
  syncFireflyDaily();
  const ff = $('#fireflyStatus');
  if (!ff) return;
  const fs = S.flow.fireflyStatus || {};
  const connected = !!(fs.browser && fs.loggedIn);
  // Hết lượt free là chuyện của FIREFLY: báo ngay tại chip Firefly, không dán vào chip Flow ở header.
  // Ba nguồn: bộ đếm tool, lượt tool vừa báo lỗi, VÀ kết quả đọc ngay trang Firefly khi bấm Kết nối
  // (Gmail có thể đã dùng hết lượt ở chỗ khác nên bộ đếm tool vẫn hiện 0/3).
  const d = S.flow.fireflyDaily || {};
  const limit = Math.max(1, Number(d.limit) || 3);
  const used = Math.max(0, Number(d.count) || 0);
  const quota = !!S.flow.fireflyQuotaPaused || used >= limit || !!S.fireflyQuota?.quota;
  ff.className = connected && !quota ? 'chip ok' : 'chip warn'; // .chip.ok::before = chấm xanh nhấp nháy
  ff.textContent = quota
    ? `Firefly: hết ${limit} lượt free/ngày — đổi mail`
    : connected ? 'Firefly: đã kết nối' : 'Firefly: chưa kết nối';
  ff.dataset.tip = quota
    ? 'Firefly đang dùng lượt free hàng ngày và đã hết. Vui lòng đổi mail khác rồi tiếp tục. Bấm “Kết nối Firefly” ngay cạnh đây để đăng nhập Gmail mới.'
    : connected
      ? 'Đã đăng nhập Adobe Firefly — có thể xóa logo. Chấm xanh nhấp nháy là đang kết nối.'
      : 'Chưa đăng nhập Adobe Firefly. Bấm nút “Kết nối Firefly” ngay cạnh đây.';
}
// Bấm “Kết nối Firefly” là kiểm tra LUÔN Gmail hiện tại đã dùng lượt free hôm nay chưa,
// không cần đợi tool chạy ảnh mới phát hiện hết lượt.
function fireflyDailyNotice() {
  const d = S.flow.fireflyDaily || {};
  const limit = Math.max(1, Number(d.limit) || 3);
  const used = Math.max(0, Number(d.count) || 0);
  const live = S.fireflyQuota;
  // Trang Firefly báo hết lượt là chuẩn nhất, kể cả bộ đếm của tool vẫn hiện 0/3.
  if (!!live?.quota || !!S.flow.fireflyQuotaPaused || used >= limit) {
    toast(`Gmail này hôm nay đã hết ${limit} lượt free. Đổi Gmail khác rồi bấm “Tiếp tục”.`, 'warn', { duration: 15000 });
    return true;
  }
  if (!S.flow?.fireflyStatus?.loggedIn && !live?.checked) return false; // chưa đăng nhập thì chưa nói về Gmail
  if (used > 0) toast(`Gmail này hôm nay đã làm ${used}/${limit} lượt free, còn ${limit - used} lượt.`, '', { duration: 8000 });
  return false;
}
// Bấm “Kết nối Firefly”: mở cửa sổ Firefly, hỏi lại trạng thái, rồi đọc LUÔN trang
// để biết Gmail này còn lượt hay đã hết — không tốn lượt tạo ảnh, không đợi poll 6 giây.
let fireflyBusy = false; // bấm "Kết nối Firefly" 2 lần không chạy 2 vòng chờ song song
async function connectFirefly(kind = 'reveal', checkDaily = true) {
  if (fireflyBusy) return;
  fireflyBusy = true;
  try {
    if (!checkDaily) S.fireflyQuota = null; // đang đổi Gmail: quên kết quả của mail cũ
    if (kind === 'open') await api('POST', '/api/firefly/open');
    else await api('POST', '/api/firefly/reveal');
    for (let i = 0; i < 12; i++) {
      await refreshFlow();
      if (S.flow?.fireflyStatus?.browser && S.flow.fireflyStatus.loggedIn) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (checkDaily) {
      for (let i = 0; i < 3; i++) {
        try { S.fireflyQuota = await api('POST', '/api/firefly/check-quota'); } catch (_) { S.fireflyQuota = null; }
        if (S.fireflyQuota?.checked || !S.flow?.fireflyStatus?.loggedIn) break;
        await new Promise((r) => setTimeout(r, 1500)); // Firefly vẫn đang tải thì thử lại vài lần
      }
      fireflyDailyNotice();
      if (S.p && S.stage === 4) refresh(); // có banner hết lượt ngay trên Bước 4, không đợi poll
    }
    syncFireflyChip();
  } finally { fireflyBusy = false; }
}
// Tên trình duyệt đang mở Flow theo lựa chọn trong Cài đặt (không mặc định là Chrome).
function flowBrowserLabel() {
  const id = (S.cfg && S.cfg.flowBrowser) || (S.flow && S.flow.browserType) || (S.flow && S.flow.browserLabel) || 'chrome';
  return ({ chrome: 'Google Chrome', brave: 'Brave', coccoc: 'Cốc Cốc' })[id] || (S.flow && S.flow.browserLabel) || 'Google Chrome';
}

// Nhãn trạng thái ngắn cho từng trình duyệt Flow (dùng chung thanh trạng thái + menu chọn cửa sổ).
function flowSlotText(s) {
  if (s.state === 'preparing') return 'Đang chuẩn bị hồ sơ…';
  if (s.state === 'login') return 'Chưa đăng nhập';
  if (s.state === 'running') return `Đang chạy ${s.projectName || 'dự án'}`;
  return 'Đang rảnh · Đã đăng nhập Gmail';
}
// Hiển thị 3 trình duyệt Flow: mỗi trình duyệt 1 Gmail riêng, tối đa 4 tab song song.
// 4 trạng thái đơn giản: chưa đăng nhập / đang rảnh đã đăng nhập / đang chạy dự án / đang chuẩn bị hồ sơ.
function renderFlowSlots() {
  const host = $('#flowSlots');
  if (!host) return;
  const slots = Array.isArray(S.flow && S.flow.slots) ? S.flow.slots : [];
  if (!slots.length) { host.innerHTML = ''; renderFlowOpenMenu(); return; }
  const text = flowSlotText;
  host.innerHTML = slots.map((s) => {
    const label = `Flow ${s.id + 1} · ${text(s)}`;
    const loginBtn = s.state === 'login'
      ? `<button class="btn sm flow-slot-login" type="button" data-flow-slot-login="${s.id}">Đăng nhập Gmail</button>` : '';
    const tip = s.state === 'login'
      ? 'Bấm Đăng nhập Gmail để mở trình duyệt này và đăng nhập trước khi chạy'
      : label;
    return `<span class="flow-slot ${esc(s.state)}" data-slot="${s.id}" data-tip="${esc(tip)}"><span class="flow-slot-dot"></span><span class="flow-slot-text">${esc(label)}</span>${loginBtn}</span>`;
  }).join('');
  host.querySelectorAll('[data-flow-slot-login]').forEach((btn) => {
    btn.onclick = () => openFlowSlot(Number(btn.dataset.flowSlotLogin));
  });
  renderFlowOpenMenu();
}
// Menu xổ xuống khi rê chuột vào nút "Xem cửa sổ Flow": chọn Flow 1 → Flow 3 để mở đúng cửa sổ trình duyệt đó.
function renderFlowOpenMenu() {
  const wrap = $('#flowOpenWrap');
  const menu = $('#flowOpenMenu');
  if (!wrap || !menu) return;
  const slots = Array.isArray(S.flow && S.flow.slots) ? S.flow.slots : [];
  if (!slots.length) { setFlowMenuOpen(false); menu.innerHTML = ''; menu.dataset.sig = ''; return; }
  const sig = slots.map((s) => `${s.id}:${s.state}:${s.projectName || ''}`).join('|');
  if (menu.dataset.sig === sig) return;
  menu.dataset.sig = sig;
  // Đang mở và có tiêu điểm trong menu thì giữ lại đúng mục đang chọn sau khi vẽ lại.
  const active = document.activeElement;
  const focusSlot = menu.contains(active) && active?.dataset?.flowSlotOpen !== undefined
    ? active.dataset.flowSlotOpen : null;
  menu.innerHTML = `<div class="flow-open-card">${slots.map((s) => {
    const label = `Flow ${s.id + 1} · ${flowSlotText(s)}`;
    return `<button class="flow-open-item ${esc(s.state)}" type="button" role="menuitem" data-flow-slot-open="${s.id}"><span class="flow-slot-dot"></span><span class="flow-open-item-text">${esc(label)}</span><span class="flow-open-item-go">Mở cửa sổ</span></button>`;
  }).join('')}</div>`;
  menu.querySelectorAll('[data-flow-slot-open]').forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      openFlowSlot(Number(btn.dataset.flowSlotOpen));
    };
  });
  if (focusSlot != null) menu.querySelector(`[data-flow-slot-open="${focusSlot}"]`)?.focus();
}
let flowMenuCloseTimer = null;
function setFlowMenuOpen(open, opts = {}) {
  const wrap = $('#flowOpenWrap');
  const btn = $('#btnOpenFlow');
  if (flowMenuCloseTimer) { clearTimeout(flowMenuCloseTimer); flowMenuCloseTimer = null; }
  if (open) {
    const slots = Array.isArray(S.flow && S.flow.slots) ? S.flow.slots : [];
    if (!slots.length) { wrap?.classList.remove('open'); btn?.setAttribute('aria-expanded', 'false'); return; }
    renderFlowOpenMenu();
    wrap?.classList.add('open');
    btn?.setAttribute('aria-expanded', 'true');
    if (opts.focusFirst) $('#flowOpenMenu [data-flow-slot-open]')?.focus();
  } else {
    wrap?.classList.remove('open');
    btn?.setAttribute('aria-expanded', 'false');
  }
}
function scheduleFlowMenuClose() {
  if (flowMenuCloseTimer) clearTimeout(flowMenuCloseTimer);
  flowMenuCloseTimer = setTimeout(() => {
    flowMenuCloseTimer = null;
    const anchor = $('#flowOpenAnchor');
    if (anchor?.matches(':hover') || anchor?.contains(document.activeElement)) return;
    setFlowMenuOpen(false);
  }, 200);
}
function bindFlowMenu() {
  const anchor = $('#flowOpenAnchor');
  const btn = $('#btnOpenFlow');
  const menu = $('#flowOpenMenu');
  if (!anchor || !btn || !menu) return;
  anchor.addEventListener('mouseenter', () => setFlowMenuOpen(true));
  anchor.addEventListener('mouseleave', scheduleFlowMenuClose);
  anchor.addEventListener('focusin', () => setFlowMenuOpen(true));
  anchor.addEventListener('focusout', scheduleFlowMenuClose);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    setFlowMenuOpen(true);
  });
  // Bàn phím: ↓ mở menu và vào mục đầu; ↑ vào mục cuối; Esc đóng và trả tiêu điểm về nút.
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setFlowMenuOpen(true, { focusFirst: true });
      const items = [...menu.querySelectorAll('[data-flow-slot-open]')];
      if (items.length) (e.key === 'ArrowUp' ? items[items.length - 1] : items[0]).focus();
    } else if (e.key === 'Escape') { setFlowMenuOpen(false); btn.focus(); }
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('[data-flow-slot-open]')];
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(idx + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(idx - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); setFlowMenuOpen(false); btn.focus(); }
  });
  document.addEventListener('click', (e) => { if (!anchor.contains(e.target)) setFlowMenuOpen(false); });
}
async function openFlowSlot(slot) {
  setFlowMenuOpen(false);
  try {
    const r = await api('POST', '/api/flow/open', { slot });
    const name = `Flow ${slot + 1}`;
    const msg = r?.loggedIn
      ? `Đã mở cửa sổ ${flowBrowserLabel()} của ${name}.`
      : `Đã mở cửa sổ ${flowBrowserLabel()} của ${name}. Đăng nhập Gmail xong tool tự ẩn đi và chạy tiếp.`;
    toast(msg, 'ok');
    refreshFlow();
  } catch (e) { fail(e); }
}

async function refreshFlow() {
  const was = !!S.flow.paused;
  const wasAuto = S.flow.auto;
  try { S.flow = await api('GET', '/api/flow/status'); } catch (_) { S.flow = {}; }
  if (was !== !!S.flow.paused && S.p) refresh();
  { const ba = $('#btnAuto'); if (ba) { const on = S.flow.auto !== false; ba.textContent = on ? 'Tự động: Bật' : 'Tự động: Tắt (làm tay)'; ba.setAttribute('aria-pressed', String(on)); ba.classList.toggle('primary', on); } }
  if (wasAuto !== undefined && wasAuto !== S.flow.auto && S.p) refresh();
  const bn = $('#pauseBanner');
  if (S.flow.paused && S.hidePause !== S.flow.paused.at) { bn.classList.remove('hidden'); bn.innerHTML = `<b>Đã tạm dừng.</b><span>${esc(S.flow.paused.message)} Hãy mở Flow bằng tay xem tài khoản có ổn không, nghỉ một lúc (vài giờ nếu có thể), rồi mới tiếp tục. “Tiếp tục chạy” chỉ gỡ tạm dừng; với lượt đã lỗi, bấm “Thử lại lượt” ngay trong thông báo lỗi.</span><span class="grow"></span><button class="btn sm" data-act="revealflow" data-tip="Mở Flow để xem tài khoản trực tiếp">Mở Flow</button><button class="btn sm" data-act="clearqueue">Hủy các lượt đang chờ</button><button class="btn sm primary" data-act="resume">Tiếp tục chạy</button><button class="tclose" data-act="dismisspause" aria-label="Tắt thông báo" data-tip="Tắt">×</button>`; } else bn.classList.add('hidden');
  const el = $('#flowStatus');
  if (!S.flow.browser) { el.className = 'chip warn'; el.textContent = `Flow · ${flowBrowserLabel()}: hãy kết nối`; }
  else if (S.flow.loggedIn) { el.className = 'chip ok'; el.textContent = `Flow · ${flowBrowserLabel()}: đã kết nối · chạy nền`; }
  else { el.className = 'chip warn'; el.textContent = `Flow · ${flowBrowserLabel()}: chưa đăng nhập`; }
  // Chip Flow chỉ nói chuyện Flow. Firefly hết lượt do syncFireflyChip() báo ở chip Firefly.
  syncFireflyChip();
  const ob = $('#btnOpenFlow');
  if (ob) {
    const logged = !!S.flow.loggedIn;
    ob.textContent = logged ? 'Xem cửa sổ Flow' : 'Đăng nhập Flow';
    ob.title = 'Rê chuột hoặc bấm để chọn cửa sổ Flow 1 → Flow 3';
    ob.dataset.tip = logged ? `Tool đang chạy ngầm trên ${flowBrowserLabel()}. Rê chuột để chọn cửa sổ Flow 1 → Flow 3 cần xem` : `Mở cửa sổ ${flowBrowserLabel()} để đăng nhập Google / Flow từng trình duyệt. Sau đó tool tự chạy ngầm`;
  }
  const db = $('#btnDisconnectFlow');
  if (db) db.disabled = !S.flow.browser;
  renderFlowSlots();
}
$('#btnAuto').onclick = async () => { try { const on = S.flow.auto === false; await api('POST', '/api/auto', { on }); toast(on ? 'Đã bật tự động. Tool kiểm tra các ảnh đã chọn và làm tiếp phần còn dở.' : 'Đã tắt tự động. Bạn thao tác bằng tay; bật lại thì tool tự làm tiếp.', 'ok'); refreshFlow(); } catch (e) { fail(e); } };
$('#btnLogoFirefly').onclick = () => toggleLogo('firefly');
$('#btnLogoLocal').onclick = () => toggleLogo('local');
// Nút xem cửa sổ Flow: rê chuột hoặc bấm để mở menu chọn Flow 1 → Flow 3.
bindFlowMenu();
$('#btnDisconnectFlow').onclick = async () => {
  try {
    await api('POST', '/api/flow/close');
    toast(`Đã đóng toàn bộ cửa sổ ${flowBrowserLabel()} của tool và xóa hàng đợi. Không tạo ảnh nữa.`, 'ok');
    refreshFlow();
  } catch (e) { fail(e); }
};
$('#newProjectForm').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('#newProjectName').value.trim(); if (!name) return;
  if (duplicateName(name)) { toast(`Tên sản phẩm "${name}" đã tồn tại. Vui lòng đặt tên khác.`, 'err'); return; }
  try { const p = await api('POST', '/api/projects', { name }); $('#newProjectName').value = ''; S.projects.unshift(p); await selectProject(p.id).catch(fail); } catch (er) { fail(er); }
};

// ---------- cột trái: danh sách sản phẩm ----------
function projectSummary(p) {
  const saved = p.s3.scenes.filter((s) => s.chosen?.status === 'saved').length;
  const busy = projectHasActiveWork(p);
  return busy ? `⏳ đang xử lý · ${saved}/${p.s3.scenes.length} cảnh` : `Bước ${p.stage} · ${saved}/${p.s3.scenes.length} cảnh đã lưu`;
}
function projectHasActiveWork(p) {
  // Khớp với server: chỉ tính là đang bận khi thực sự có tác vụ chạy/đang chờ tự thử lại.
  // Ảnh 2K lỗi (còn trong danh sách chờ nhưng không còn tác vụ) không được khoá xóa/dọn.
  return [p.s1, p.s2, ...p.s3.scenes].some((state) =>
    state.hq?.status === 'loading' ||
    state.chosen?.status === 'saving' ||
    state.runs?.some((r) => r.status === 'running' || r.status === 'queued' || r.upgrading === true)
  );
}
function renderProjectActions() {
  const selected = [...S.selectedProjectIds].filter((id) => S.projects.some((p) => p.id === id));
  const count = $('#projectSelectionCount');
  const deleteSelected = $('#btnDeleteSelected');
  const deleteAll = $('#btnDeleteAll');
  if (!count || !deleteSelected || !deleteAll) return;
  count.textContent = selected.length ? `Đã chọn ${selected.length} dự án` : 'Chưa chọn dự án';
  // Xóa luôn hoạt động, kể cả khi dự án đang chạy: server tự hủy việc và đóng tab.
  deleteSelected.disabled = !selected.length;
  deleteAll.disabled = !S.projects.length;
  deleteSelected.title = 'Xóa các dự án đã chọn (tự hủy việc đang chạy và đóng tab)';
  deleteAll.title = 'Xóa tất cả dự án (tự hủy việc đang chạy và đóng tab)';
}
// Tên ngắn cho ô thu gọn: “dự án 2” / “DA2” → “DA2”, các tên khác lấy chữ cái đầu (tối đa 4).
// Nhờ đó chữ luôn nằm gọn trong khung 62px, không tràn ra ngoài.
function shortProjectName(name = '') {
  const raw = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, '');
  const m = raw.match(/^(?:DUAN|DA)(\d+)$/);
  if (m) return `DA${m[1]}`;
  const initials = String(name || '').trim().split(/\s+/).filter(Boolean)
    .map((w) => w[0]).join('').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  return (initials || '?').slice(0, 4);
}
let sidebarRenderSig = null;
function renderSidebar() {
  const projectIds = new Set(S.projects.map((p) => p.id));
  for (const id of S.selectedProjectIds) if (!projectIds.has(id)) S.selectedProjectIds.delete(id);
  const sorted = sortedProjects();
  // Chữ trong danh sách chỉ đổi khi tên/bước/số cảnh đã lưu/đang chạy/đang chọn đổi.
  // SSE nhiều dự án cập nhật liên tục nhưng phần này giữ nguyên → không vẽ lại DOM.
  const sig = sorted.map((p) => {
    const saved = (p.s3?.scenes || []).filter((s) => s.chosen?.status === 'saved').length;
    return [p.id, p.name, p.stage, (p.s3?.scenes || []).length, saved,
      projectHasActiveWork(p) ? 1 : 0, S.selectedProjectIds.has(p.id) ? 1 : 0, p.id === S.id ? 1 : 0].join('\u0001');
  }).join('\u0002');
  if (sig === sidebarRenderSig) { renderProjectActions(); return; }
  sidebarRenderSig = sig;
  morph($('#projectList'), sortedProjects().map((p) => {
    const checked = S.selectedProjectIds.has(p.id);
    return `<div class="pitem ${p.id === S.id ? 'active' : ''}" data-pid="${p.id}" role="button" tabindex="0" aria-label="Mở dự án: ${esc(p.name)}" data-tip="${esc(p.name)}">
      <input class="project-select" type="checkbox" data-pid="${p.id}" ${checked ? 'checked' : ''} aria-label="Chọn dự án ${esc(p.name)} để xóa" title="Chọn để xóa nhiều dự án cùng lúc">
      <div class="pav" aria-hidden="true"><span class="pav-letter">${esc((p.name.trim()[0] || '?').toUpperCase())}</span><span class="pav-name">${esc(shortProjectName(p.name))}</span></div>
      <div class="ptxt"><div class="nm">${esc(p.name)}</div><div class="sub">${projectSummary(p)}</div></div>
      <button class="project-rename" type="button" data-pid="${p.id}" aria-label="Đổi tên dự án ${esc(p.name)}" title="Đổi tên dự án">${I.pencil}</button>
      <button class="project-delete" type="button" data-pid="${p.id}" aria-label="Xóa dự án ${esc(p.name)}" title="Xóa dự án ${esc(p.name)} (tự hủy việc đang chạy và đóng tab)">${I.trash}</button>
    </div>`;
  }).join('') || '<div class="hint" style="padding:12px">Chưa có sản phẩm nào.</div>');
  renderProjectActions();
}
async function deleteProjects(ids, all = false) {
  const candidates = all ? S.projects : S.projects.filter((p) => ids.includes(p.id));
  if (!candidates.length) return;
  const targets = candidates;

  const names = targets.map((p) => p.name);
  const label = names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} và ${names.length - 3} dự án khác`;
  const detail = 'Dữ liệu dự án VÀ thư mục ảnh trong output sẽ bị xóa vĩnh viễn (không vào thùng rác). Việc đang chạy sẽ dừng và tab của dự án sẽ đóng.';
  const question = all
    ? `Xóa tất cả ${targets.length} dự án khỏi tool? ${detail}`
    : `Xóa ${targets.length === 1 ? 'dự án' : `${targets.length} dự án`} ${targets.length === 1 ? `"${label}"` : `(${label})`} khỏi tool? ${detail}`;
  if (!confirm(question)) return;

  let deletedIds = [];
  let outputDirsRemoved = 0;
  if (S.projectDeleteApi) {
    try {
      const result = await api('POST', '/api/projects/bulk-delete', { ids: targets.map((p) => p.id) });
      deletedIds = result.deleted || targets.map((p) => p.id);
      outputDirsRemoved = (result.outputDirs || []).length;
    } catch (er) { fail(er); return; }
  } else {
    for (const p of targets) {
      try {
        await api('DELETE', `/api/projects/${p.id}`);
        deletedIds.push(p.id);
      } catch (_) { /* dự án đã biến mất hoặc lỗi tạm: bỏ qua, các dự án khác vẫn xóa */ }
    }
  }
  const removed = new Set(deletedIds);
  const currentDeleted = removed.has(S.id);
  S.projects = S.projects.filter((p) => !removed.has(p.id));
  for (const id of removed) S.selectedProjectIds.delete(id);
  if (removed.size) toast(`Đã xóa ${removed.size} dự án khỏi tool${outputDirsRemoved ? ` và ${outputDirsRemoved} thư mục ảnh trong output` : ''}.`, 'ok');
  else toast('Chưa xóa được dự án nào. Hãy thử lại.', 'err');
  if (currentDeleted) {
    if (S.projects.length) await selectProject(sortedProjects()[0].id).catch(fail);
    else showWelcome();
  } else renderSidebar();
}
// Thu gọn / mở rộng thanh bên trái (nút ở dưới cùng). Thu gọn: mỗi ô là khung chứa đúng tên dự án.
function applyRail(on) {
  $('#layout').classList.toggle('rail', on);
  const b = $('#btnCollapse'); if (!b) return;
  b.innerHTML = (on ? I.chevR : I.chevL) + '<span>Thu gọn</span>';
  b.dataset.tip = on ? 'Mở rộng danh sách sản phẩm' : 'Thu gọn danh sách sản phẩm cho rộng chỗ làm việc';
  b.setAttribute('aria-label', on ? 'Mở rộng danh sách sản phẩm' : 'Thu gọn danh sách sản phẩm');
  try { localStorage.setItem('rail', on ? '1' : '0'); } catch (_) {}
}
$('#btnCollapse').onclick = () => applyRail(!$('#layout').classList.contains('rail'));
// Thu gọn: ô “+” mở rộng lại thanh dự án và đưa con trỏ vào ô tạo dự án.
$('#railAdd').onclick = () => {
  applyRail(false);
  const input = $('#newProjectName');
  if (input) setTimeout(() => input.focus(), 0);
};
try { applyRail(localStorage.getItem('rail') === '1'); } catch (_) { applyRail(false); }
// Đổi tên dự án bằng hình cây bút ngay trong danh sách: hiện ô nhỏ nhập tên, bấm Lưu (hoặc Enter) là đổi.
function openRenameProject(pid) {
  const proj = S.projects.find((x) => x.id === pid);
  if (!proj) return;
  const m = modal(`<h3>Đổi tên dự án</h3>
    <label class="lbl" for="renameInput">Tên dự án</label>
    <input id="renameInput" style="width:100%" value="${esc(proj.name)}" maxlength="80" spellcheck="false">
    <div class="hint" style="margin-top:6px">Thư mục lưu ảnh 2K hiện tại: <code>${esc(proj.outputFolder || proj.name)}</code> — thư mục này cũng đổi theo tên mới khi bạn bấm Lưu.</div>
    <div class="foot"><button class="btn" id="renameCancel">Huỷ</button><button class="btn primary" id="renameSave">Lưu</button></div>`, true);
  const input = $('#renameInput');
  input.focus(); input.select();
  const save = async () => {
    const name = input.value.trim();
    if (!name) { toast('Tên dự án không được để trống.', 'err'); return; }
    if (name === proj.name) { m.close(); return; }
    if (duplicateName(name, pid)) { toast(`Tên sản phẩm "${name}" đã tồn tại. Vui lòng đặt tên khác.`, 'err'); return; }
    try {
      const r = await api('PATCH', `/api/projects/${pid}`, { name });
      const updated = (r && r.id) ? r : { ...proj, name };
      const i = S.projects.findIndex((x) => x.id === pid);
      if (i >= 0) S.projects[i] = updated;
      if (S.p?.id === pid) {
        S.p = updated;
        document.title = `${name} — Flow Lookbook`;
        const pe = $('#pname'); if (pe) pe.value = name;
      }
      sidebarRenderSig = null; renderSidebar();
      m.close();
      toast(`Đã đổi tên dự án thành “${name}”.`, 'ok');
    } catch (er) { fail(er); }
  };
  $('#renameCancel').onclick = m.close;
  $('#renameSave').onclick = save;
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
}
$('#projectList').onclick = (e) => {
  const ren = e.target.closest('.project-rename');
  if (ren) { e.preventDefault(); e.stopPropagation(); openRenameProject(ren.dataset.pid); return; }
  if (e.target.closest('.project-select')) return;
  const del = e.target.closest('.project-delete');
  if (del) { e.preventDefault(); e.stopPropagation(); deleteProjects([del.dataset.pid]).catch(fail); return; }
  const el = e.target.closest('.pitem'); if (el) selectProject(el.dataset.pid).catch(fail);
};
$('#projectList').onchange = (e) => {
  const checkbox = e.target.closest('.project-select');
  if (!checkbox) return;
  checkbox.checked ? S.selectedProjectIds.add(checkbox.dataset.pid) : S.selectedProjectIds.delete(checkbox.dataset.pid);
  renderProjectActions();
};
$('#btnDeleteSelected').onclick = () => deleteProjects([...S.selectedProjectIds]).catch(fail);
$('#btnDeleteAll').onclick = () => deleteProjects([], true).catch(fail);
// bàn phím: Enter / Space kích hoạt mục sản phẩm, bước, hoặc ô có role=button
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  if (['INPUT', 'TEXTAREA', 'BUTTON', 'SELECT'].includes(e.target.tagName)) return;
  const el = e.target.closest?.('.pitem, .step, [role=button]'); if (!el) return;
  e.preventDefault(); el.click();
});
let selectSeq = 0;
async function selectProject(id) {
  // Bấm nhanh 2 dự án: chỉ dự án được chọn SAU CÙNG mới được mở. Nếu không, phản hồi
  // của lần bấm trước về muộn sẽ ghi đè S.p → thao tác sau đó rơi vào sai dự án.
  const my = ++selectSeq;
  const got = await api('GET', `/api/projects/${id}`);
  if (my !== selectSeq) return;
  S.id = id; S.p = got;
  // Dữ liệu tạm của dự án trước không được rò sang dự án mới (ảnh xem trước, trạng thái mở rộng…).
  S.preview.clear(); S.liveDot.clear(); preparedRetry.clear(); S.dismissed.clear(); S.open.clear();
  const st = S.p.stage || 1;
  S.stage = (!S.cfg?.removeLogoEnabled && st >= 4) ? 3 : st; // tắt Bước 4 thì mở dự án vẫn dừng ở Bước 3
  S.socialTab = !step0Done(S.p); // chưa xong Bước 0 thì mở Bước 0 trước
  // Khôi phục link đã dán cho dự án này (ảnh + video)
  const soc = S.p.social || {};
  S.social = {
    platform: soc.platform || 'instagram', sessionId: '', items: [], url: soc.url || '',
    videoMode: !!soc.videoMode,
    videoPlatform: soc.videoPlatform || 'instagram',
    videoUrl: soc.videoUrl || '',
    videoSessionId: '', video: null, captures: [], videoBusy: false,
  };
  // Khôi phục kết quả lấy ảnh / video đã lấy xong (server giữ trên đĩa tới khi bấm lấy link mới).
  let savedSocial = null;
  try { savedSocial = await api('GET', `/api/projects/${id}/social/result`); } catch (_) {}
  if (my !== selectSeq) return;
  if (savedSocial?.image?.sessionId) {
    const im = savedSocial.image;
    if (im.platform === 'tiktok' || im.platform === 'instagram') S.social.platform = im.platform;
    if (!S.social.url && im.url) S.social.url = im.url;
    S.social.sessionId = im.sessionId;
    S.social.items = (im.items || []).map((x) => ({
      index: x.index, width: x.width, height: x.height, imported: false, busy: false,
      got: { s1: false, s2: false, s3: false },
    }));
  }
  if (savedSocial?.video?.sessionId) {
    const vd = savedSocial.video;
    if (vd.platform === 'tiktok' || vd.platform === 'instagram') S.social.videoPlatform = vd.platform;
    if (!S.social.videoUrl && vd.sourceUrl) S.social.videoUrl = vd.sourceUrl;
    S.social.videoSessionId = vd.sessionId;
    S.social.video = { url: vd.url, width: vd.width || 0, height: vd.height || 0 };
  }
  if (Array.isArray(savedSocial?.captures) && savedSocial.captures.length) {
    S.social.captures = savedSocial.captures.map((c) => ({
      name: c.name, url: c.url, width: c.width || 0, height: c.height || 0, time: c.time || 0,
      imported: false, busy: false, got: { s1: false, s2: false, s3: false },
    }));
  }
  S.lastGo = S.p.autoGo?.at;
  try { localStorage.setItem('lastProject', id); } catch (_) {} // trình duyệt chặn lưu thì vẫn phải vẽ giao diện
  renderSidebar(); renderMain();
}

// ---------- khung chính ----------
const STEPS = [
  { n: 0, t: 'Ảnh / video từ link', tip: 'Bước 0: dán link bài đăng ảnh hoặc video công khai TikTok / Instagram để lấy ảnh gốc' },
  { n: 1, t: 'Tách trang phục', tip: 'Bước 1: tách trang phục khỏi người, đặt trên nền trắng' },
  { n: 2, t: 'Ghép KOC', tip: 'Bước 2: cho KOC mặc trang phục đã tách' },
  { n: 3, t: 'Ghép cảnh thật', tip: 'Bước 3: ghép KOC vào nhiều cảnh người thật cùng lúc' },
  { n: 4, t: 'Xóa logo', tip: 'Làm sau khi ghép ảnh thật: Firefly Chấm sửa và xóa, tool tải ảnh sạch rồi bạn bấm Chọn' },
];
// Tắt “Xóa logo” thì Bước 4 biến mất hoàn toàn khỏi thanh các bước, chỉ còn 1-2-3.
const visibleSteps = () => (S.cfg?.removeLogoEnabled ? STEPS : STEPS.filter((s) => s.n !== 4));
function stageDone(n) {
  const p = S.p;
  if (n === 0) return step0Done(p);
  if (n === 1) return !!p.s1.approved;
  if (n === 2) return !!p.s2.approved;
  // "Chọn" lỗi (status 'error') không được tính là xong: tránh tích xanh dù chưa có ảnh 2K.
  if (n === 3) return p.s3.scenes.length > 0 && p.s3.scenes.every((s) => s.chosen && s.chosen.status !== 'error');
  // Bước 4 chỉ xong khi mọi cảnh đã có ảnh sạch (hoặc bạn đã bỏ qua).
  const scenes = p.s3.scenes || [];
  if (!p.cleaned || !scenes.length) return false;
  if (!S.cfg?.removeLogoEnabled) return true; // không bật tính năng thì không có việc phải làm
  return scenes.every((s) => ['approved', 'skipped'].includes(s.logoRemoval?.status));
}
// Bước 3 thật sự xong (đã tải hết ảnh về & dọn dẹp) thì “Xóa logo” mới mở khóa và tự chuyển sang Bước 4.
function step3ReadyForLogo() {
  const scenes = S.p?.s3?.scenes || [];
  return !!S.p?.cleaned && scenes.length > 0 && scenes.every((s) => s.chosen);
}

// ---------- model Flow ----------
function flowModelName() {
  return (S.cfg && S.cfg.flowModel) || 'Nano Banana 2.1';
}
// Các lựa chọn trong ô chọn model: model đã cấu hình + model mới tool đã thấy trên Flow.
function flowModelOptions() {
  const base = Array.isArray(S.cfg?.flowModels) && S.cfg.flowModels.length
    ? S.cfg.flowModels.slice()
    : ['Nano Banana 2.1'];
  const add = (m) => { if (m && !base.includes(m)) base.push(m); };
  add(flowModelName());
  for (const m of (Array.isArray(S.cfg?.flowDetectedModels) ? S.cfg.flowDetectedModels : [])) add(m);
  return base;
}
// Model Flow có mà tool chưa đưa vào ô chọn (để báo “Flow có model mới”).
function flowNewModels() {
  const known = new Set(Array.isArray(S.cfg?.flowModels) ? S.cfg.flowModels : []);
  return (Array.isArray(S.cfg?.flowDetectedModels) ? S.cfg.flowDetectedModels : []).filter((m) => !known.has(m));
}
function flowModelSelectHtml(id) {
  const cur = flowModelName();
  return `<select id="${id}">${flowModelOptions().map((m) => `<option value="${esc(m)}" ${m === cur ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>`;
}

function renderMain() {
  // Bỏ hẹn giờ tự dịch của bước cũ: doTranslate đọc ô #vi lúc chạy, nên sang bước/dự án khác
  // mà timer còn sống sẽ ghi prompt của bước mới vào prompt của bước cũ.
  for (const x of Object.values(tr)) {
    if (!x) continue;
    if (x.timer) { clearTimeout(x.timer); x.timer = null; }
    x.seq++;
  }
  clearSaveTimer(true); // đổi sản phẩm / đổi bước: chốt nội dung đang gõ cho đúng project + đúng key rồi mới vẽ lại
  const p = S.p;
  document.title = `${p.name} — Flow Lookbook`;
  $('#main').innerHTML = `
    <div class="phead">
      <input class="pname" id="pname" value="${esc(p.name)}" maxlength="80" aria-label="Tên sản phẩm" data-tip="Tên hiển thị của sản phẩm. Thư mục lưu ảnh 2K: ${esc(p.outputFolder || p.name)} — đổi tên dự án thì thư mục này cũng đổi theo tên mới.">
      <div class="steps" id="steps" role="tablist" aria-label="Các bước"></div>
      <div class="grow"></div>
      <button class="btn sm" data-act="openout" data-tip="Mở thư mục chứa ảnh 2K của sản phẩm này">${I.folder} Mở thư mục kết quả</button>
    </div>
    <div class="ws${S.socialTab ? ' social-mode' : ''}"><section class="pane" id="ctl"></section><section class="pane" id="resPane"></section></div>`;
  $('#pname').onchange = async (e) => {
    const name = e.target.value.trim();
    if (!name || name === p.name) { e.target.value = p.name; return; }
    if (duplicateName(name, p.id)) { toast(`Tên sản phẩm "${name}" đã tồn tại. Vui lòng đặt tên khác.`, 'err'); e.target.value = p.name; return; }
    try { await api('PATCH', `/api/projects/${p.id}`, { name }); p.name = name; if (S.p) S.p = p; document.title = `${name} — Flow Lookbook`; sidebarRenderSig = null; renderSidebar(); }
    catch (er) { e.target.value = p.name; fail(er); }
  };
  buildCtl(); refresh();
}

function step0Done(p = S.p) {
  if (!p) return false;
  if (p.social?.done) return true;
  if ((p.s1?.inputs || []).length > 0) return true;
  if ((p.maxStage || 1) > 1) return true;
  if (p.s1?.approved || p.s2?.approved) return true;
  if ((p.s3?.scenes || []).length > 0) return true;
  return false;
}

function refresh() {
  if (!S.p) return;
  hideTip();
  const p = S.p;
  const maxStage = p.maxStage || p.stage || 1;
  morph($('#steps'), visibleSteps().map((s) => {
    const isSocial = s.n === 0;
    const locked = isSocial ? false
      : s.n === 1 ? !step0Done(p)
      : s.n > maxStage;
    const done = stageDone(s.n);
    const active = isSocial ? !!S.socialTab : (!S.socialTab && S.stage === s.n);
    const tip = locked
      ? (s.n === 1 ? 'Chưa mở: hoàn tất Bước 0 rồi mới sang Bước 1.' : `Chưa mở: hoàn tất bước ${s.n - 1} rồi bấm “Sang bước ${s.n}” để mở bước này`)
      : s.tip;
    const cls = ['step', active ? 'active' : '', done ? 'done' : '', locked ? 'locked' : '',
      s.n === 4 ? 'logo-step' : '', s.n === 4 && S.cfg?.removeLogoEnabled ? 'logo-on' : ''].join(' ');
    const go = locked ? 'aria-disabled="true"' : `data-act="goto" data-stage="${s.n}"`;
    // “Xóa logo” không hiện số 4: vòng tích, và sang bước này là tích + chữ đều xanh như bước đã xong.
    const num = s.n === 4
      ? `<span class="n">${locked ? I.lock : '✓'}</span>`
      : `<span class="n">${locked ? I.lock : done ? '✓' : s.n}</span>`;
    return `<div class="${cls}" ${go} data-tip="${esc(tip)}" role="tab" tabindex="${locked ? -1 : 0}" aria-selected="${active}">${num}<span class="t">${s.t}</span></div>`;
  }).join(''));
  if (S.socialTab) { const rp = $('#resPane'); if (rp) rp.innerHTML = ''; return; }
  renderSlots(); renderResults(); patchLogoPhases();
  if (S.stage === 4) { patchLogoQueue(); syncFireflyDaily(); }
  syncStopButton();
}

// Nút "Dừng" của từng bước: đang chạy thì bấm được; dừng xong chính nút đó đổi thành "Tiếp tục chạy".
// Bước 1/2/3: lượt tạo ảnh, lấy 2K, lưu 2K. Bước 4: ảnh đang xóa logo hoặc đang chờ trong hàng đợi.
function stageBusyNow() {
  const p = S.p;
  if (!p) return false;
  if (S.stage === 4) {
    return (p.s3?.scenes || []).some((s) => ['queued', 'retrying', 'preparing', 'downloading'].includes(s.logoRemoval?.status || ''));
  }
  if (S.stage === 3) {
    return (p.s3?.scenes || []).some((s) => (s.runs || []).some((r) => r.status === 'running' || r.status === 'queued') || s.chosen?.status === 'saving');
  }
  const st = p[PK[S.stage]];
  return !!(st && ((st.runs || []).some((r) => r.status === 'running' || r.status === 'queued') || st.hq?.status === 'loading'));
}
// Bước này còn việc đã dừng chờ chạy tiếp? → nút đổi thành "Tiếp tục chạy".
function stageStoppedNow() {
  const p = S.p;
  if (!p) return false;
  if (S.stage === 4) return (p.s3?.scenes || []).some((s) => s.logoRemoval?.status === 'stopped');
  if (S.stage === 3) {
    return (p.s3?.scenes || []).some((s) => (s.runs || [])[0]?.status === 'stopped'
      || (s.chosen?.status === 'error'
        && (s.chosen.code === 'STOPPED' || /^Đã dừng lưu ảnh 2K/.test(s.chosen.error || ''))));
  }
  const st = p[PK[S.stage]];
  return !!(st && ((st.runs || [])[0]?.status === 'stopped'
    || (st.hq?.status === 'error' && st.hq.code === 'STOPPED')));
}
// Nút dùng chung cho mọi bước: cùng một khuôn, chỉ đổi giữa Dừng (đỏ) và Tiếp tục chạy (xanh).
function stopBtnHtml({ size = '', stage, sceneId = '', state = 'stop' }) {
  const sm = size ? ` ${size}` : '';
  const sid = sceneId ? ` data-sid="${sceneId}"` : '';
  if (state === 'resume') {
    return `<button class="btn resume${sm}" data-act="${sceneId ? 'resumescene' : 'resumestep'}" data-stage="${stage}"${sid} data-tip="${sceneId ? 'Chạy tiếp đúng cảnh này từ chỗ đã dừng' : 'Chạy tiếp các lượt đã dừng của bước này'}">${I.play}<span>${sceneId ? 'Tiếp tục' : 'Tiếp tục chạy'}</span></button>`;
  }
  return `<button class="btn stop${sm}" data-act="${sceneId ? 'stopscene' : 'stopstage'}" data-stage="${stage}"${sid} data-tip="${sceneId ? 'Dừng đúng cảnh này; các cảnh khác vẫn chạy' : (stage === 4 ? 'Dừng tất cả các ảnh đang xóa logo/đang chờ' : 'Dừng lượt đang chạy và các lượt đang chờ của bước này')}">${I.stop}<span>${stage > 2 && !sceneId ? 'Dừng tất cả' : 'Dừng'}</span></button>`;
}
function syncStopButton() {
  const b = $('#btnStopStep');
  if (!b) return;
  const stopped = stageStoppedNow();
  const busy = stageBusyNow();
  // Còn việc đã dừng VÀ không còn việc nào đang chạy → nút chuyển thành "Tiếp tục chạy".
  // Nếu vẫn còn cảnh/lượt khác đang chạy thì giữ "Dừng" để người dùng dừng nốt phần còn lại.
  const wantResume = stopped && !busy;
  b.classList.toggle('resume', wantResume);
  b.classList.toggle('stop', !wantResume);
  b.dataset.act = wantResume ? 'resumestep' : 'stopstage';
  b.innerHTML = `${wantResume ? I.play : I.stop}<span>${wantResume ? 'Tiếp tục chạy' : (S.stage > 2 ? 'Dừng tất cả' : 'Dừng')}</span>`;
  b.disabled = !wantResume && !busy;
  b.dataset.tip = wantResume
    ? (S.stage === 4 ? 'Chạy tiếp các ảnh đã dừng xóa logo' : `Chạy tiếp các lượt đã dừng của bước ${S.stage}`)
    : busy
      ? (S.stage === 4
        ? 'Dừng các ảnh đang xóa logo và đang chờ. Ảnh đã xong hoặc đã tạo nhưng chưa bấm Chọn vẫn giữ nguyên'
        : `Dừng lượt đang chạy và các lượt đang chờ của bước ${S.stage}. Ảnh đã tạo xong vẫn giữ nguyên`)
      : 'Không có việc nào đang chạy ở bước này';
}

// ---------- khung ảnh tham chiếu ----------
// badge: ['2K','ok'] — nhãn chất lượng nhỏ ở góc ảnh (ảnh lấy từ bước trước: 2K hay 1K)
function slot({ label, sub, src, acts = '', cls = '', badge = null }) {
  const qb = badge ? `<span class="qbadge ${badge[1]}" data-tip="${badge[1] === 'ok' ? 'Ảnh đầu vào là bản 2K nét' : badge[1] === 'warn' ? 'Đang lấy bản 2K…' : 'Chưa có bản 2K: bước này dùng ảnh 1K'}">${badge[0]}</span>` : '';
  return `<div class="slot ${cls}"><div class="lab">${label}<small>${esc(sub || '')}</small></div>${qb}<img src="${src}" data-zoom="${src}" alt="${esc(label)} — ${esc(sub || 'ảnh tham chiếu')} (bấm để phóng to)"><div class="acts">${acts}</div></div>`;
}
const hqBadgeOf = (st) => (st?.hq?.status === 'done' ? ['2K', 'ok'] : st?.hq?.status === 'loading' ? ['2K…', 'warn'] : st?.hq?.status === 'error' ? ['1K', 'err'] : null);
// off = true: tạm khóa (đang lấy bản 2K nét, đợi xong rồi cắt để cắt trên ảnh nét)
const btnCrop = (group, file, sid, off) => `<button class="btn sm xs" ${off ? 'disabled' : ''} data-tip="${off ? 'Đợi lấy xong bản 2K rồi hãy cắt, để cắt trên ảnh nét' : 'Cắt sát'}" aria-label="Cắt sát" data-act="recrop" data-group="${group}" data-file="${esc(file)}" ${sid ? `data-sid="${sid}"` : ''}>${I.crop}<span>Cắt</span></button>`;
const btnRm = (group, file) => `<button class="btn sm xs danger" data-tip="Bỏ ảnh này khỏi danh sách" aria-label="Bỏ ảnh này" data-act="rm" data-group="${group}" data-file="${esc(file)}">${I.trash}<span>Xóa</span></button>`;
const addSlot = (group, text) => `<div class="slot add" data-act="addimg" data-group="${group}" data-tip="Bấm để chọn ảnh, hoặc kéo thả / dán Ctrl+V" role="button" tabindex="0">${I.plus}<span>${text}</span></div>`;

function renderSlots() {
  const p = S.p; const el = $('#slots'); if (!el) return;
  let h = '';
  if (S.stage === 1) {
    p.s1.inputs.forEach((f, i) => (h += slot({ label: `Ảnh ${i + 1}`, sub: 'sản phẩm', src: imgUrl(f), acts: btnCrop('s1in', f) + btnRm('s1in', f) })));
    h += addSlot('s1in', 'Thêm ảnh sản phẩm<br>(hoặc dán Ctrl+V)');
  } else if (S.stage === 2) {
    h += p.s2.kocId ? slot({ label: 'Ảnh 1', sub: 'KOC', src: kocUrl(p.s2.kocId), cls: 'kocslot', acts: `<button class="btn sm" data-act="changekoc" data-tip="Chọn KOC khác cho ảnh 1">${I.swap} Đổi</button>` }) : `<div class="slot add" data-act="changekoc" data-tip="Chọn KOC từ thư viện làm ảnh 1" role="button" tabindex="0">${I.plus}<span>Chọn KOC<br>(Ảnh 1)</span></div>`;
    h += p.s1.approved ? slot({ label: 'Ảnh 2', sub: 'trang phục', src: imgUrl(p.s1.approved), cls: 'natural', badge: hqBadgeOf(p.s1), acts: btnCrop('s1ap', p.s1.approved, undefined, p.s1.hq?.status === 'loading') }) : `<div class="slot ph">Ảnh 2: chưa duyệt ảnh trang phục ở bước 1</div>`;
    p.s2.extras.forEach((f, i) => (h += slot({ label: `Ảnh ${i + 3}`, sub: 'phụ kiện', src: imgUrl(f), acts: btnCrop('s2ex', f) + btnRm('s2ex', f) })));
    h += addSlot('s2ex', `Thêm phụ kiện<br>(túi, giày… → Ảnh ${p.s2.extras.length + 3})`);
  } else if (S.stage === 3) {
    h += p.s2.approved ? slot({ label: 'Ảnh 1', sub: 'KOC mặc đồ', src: imgUrl(p.s2.approved), cls: 'r916', badge: hqBadgeOf(p.s2), acts: btnCrop('s2ap', p.s2.approved, undefined, p.s2.hq?.status === 'loading') }) : `<div class="slot ph">Ảnh 1: chưa duyệt KOC ở bước 2</div>`;
    h += `<div class="slot ph">Ảnh 2<br>= ảnh cảnh<br>(mỗi cảnh một ảnh)</div>`;
    (p.s3.extras || []).forEach((f, i) => (h += slot({ label: `Ảnh ${i + 3}`, sub: 'phụ kiện', src: imgUrl(f), acts: btnCrop('s3ex', f) + btnRm('s3ex', f) })));
    h += addSlot('s3ex', `Thêm phụ kiện<br>(→ Ảnh ${(p.s3.extras || []).length + 3})`);
  } else if (S.stage === 4) {
    // Bước 4: ảnh đầu vào là từng ảnh 2K đã chọn ở Bước 3, ảnh sạch hiện ngay khi có.
    (p.s3.scenes || []).forEach((s, i) => {
      const lr = s.logoRemoval || {};
      const saved = s.chosen?.status === 'saved';
      const clean = lr.status === 'approved' && lr.cleanFile;
      // Khung “Ảnh gốc” luôn là ảnh 2K Bước 3, kể cả sau khi bấm Chọn (không ghép ?clean=1).
      const src = saved ? `/files/saved/${p.id}/${s.id}` : imgUrl(s.file);
      h += slot({
        label: `Cảnh ${i + 1}${s.label ? ' · ' + esc(s.label) : ''}`,
        sub: clean ? 'ảnh đã xóa logo' : 'ảnh 2K gốc',
        src, cls: 'natural', badge: saved ? ['2K', 'ok'] : null,
        acts: clean ? `<button class="btn sm xs" data-act="openclean" data-sid="${s.id}" data-tip="Xem ảnh đã xóa logo trong anhdaxoalogo">Xem sạch</button>` : '',
      });
    });
  }
  morph(el, h);
}

// ---------- ô điều khiển bên trái ----------
const STAGE_TEXT = {
  1: { title: 'Ảnh sản phẩm cần tách', hint: 'Cắt sát đúng phần cần lấy (cả bộ, hoặc chỉ áo / quần). Dán ảnh bằng Ctrl+V ở bất cứ đâu, kể cả khi đang ở ô chữ.', prompt: 'Prompt tách trang phục', run: 'Chạy bước 1', tip: 'Gửi ảnh sản phẩm lên Flow, tạo 4 ảnh trang phục tách nền để bạn chọn' },
  2: { title: 'Ảnh đầu vào (số thứ tự = “ảnh 1, ảnh 2…” trong prompt)', hint: 'Muốn nhân vật đi giày / mang túi: thêm ảnh rồi sửa prompt, ví dụ “nhân vật ảnh 1 đi giày ảnh 4”.', prompt: 'Prompt ghép KOC mặc trang phục', run: 'Chạy bước 2', tip: 'Gửi KOC + trang phục lên Flow, tạo 4 ảnh KOC mặc trang phục để bạn chọn' },
  3: { title: 'Ảnh đầu vào dùng chung cho mọi cảnh', hint: 'Mỗi cảnh = 1 dự án Flow mới riêng, cùng một prompt. Có thể thêm phụ kiện (ảnh 3, 4…).', prompt: 'Prompt ghép vào cảnh thật (dùng chung)', run: 'Chạy tất cả cảnh', tip: 'Chạy mọi cảnh: mỗi cảnh một dự án Flow mới, dùng chung một prompt, mỗi cảnh ra 4 ảnh' },
};
const tr = { s1: {}, s2: {}, s3: {} }; // trạng thái tự dịch từng ô

// Bước 4 hiển thị đúng thứ tự thao tác tool đang làm trên Firefly.
const LOGO_FLOW_STEPS = [
  'Cắt ảnh về khung 9:16',
  'Bấm “Chấm sửa và xóa”',
  'Mở “Cài đặt cọ”, chọn cỡ 14',
  'Chấm đúng 1 lần vào vùng logo',
  'Bấm “Xóa” trên Firefly',
  'Tool bấm “Tải xuống”, bạn bấm “Chọn”',
];
function logoFlowIndex(lr) {
  const text = (lr?.phases || []).map((x) => logoText(x?.note)).join(' | ') + ' ' + logoText(lr?.note);
  if (/Bạn đã bấm “Chọn”|đã lưu ảnh sạch/i.test(text)) return LOGO_FLOW_STEPS.length;
  if (/bấm “Chọn”|Tải xuống/i.test(text)) return 6;
  if (/bấm Xóa|Xóa để Firefly/i.test(text)) return 5;
  if (/chấm vào đúng vùng logo/i.test(text)) return 4;
  if (/Cài đặt cọ|cỡ cọ/i.test(text)) return 3;
  if (/Chấm sửa và xóa/i.test(text)) return 2;
  if (/9:16/i.test(text)) return 1;
  return 0;
}
function logoFlowHtml(lr, local = false) {
  if (local) {
    const idx = localFlowIndex(lr);
    return `<div class="flowsteps" id="logoPhaseList">${LOCAL_LOGO_STEPS.map((t, i) => {
      const cls = i < idx ? 'done' : i === idx && lr?.status !== 'skipped' ? 'active' : '';
      return `<div class="flowstep ${cls}"><span class="dot">${i < idx ? I.check : i + 1}</span><span>${esc(t)}</span></div>`;
    }).join('')}</div>`;
  }
  const doneAll = lr?.status === 'approved';
  const idx = doneAll ? LOGO_FLOW_STEPS.length : logoFlowIndex(lr);
  return `<div class="flowsteps" id="logoPhaseList">${LOGO_FLOW_STEPS.map((t, i) => {
    const cls = i < idx ? 'done' : i === idx && lr?.status !== 'skipped' ? 'active' : '';
    return `<div class="flowstep ${cls}"><span class="dot">${i < idx ? I.check : i + 1}</span><span>${esc(t)}</span></div>`;
  }).join('')}</div>`;
}
// Hàng chờ của Bước 4: dùng chung cho bảng điều khiển và danh sách ảnh để biết chính xác
// ảnh nào đang làm, ảnh nào còn chờ, ảnh nào đã hết lượt free Firefly.
function logoQueueRows(p) {
  const scenes = p?.s3?.scenes || [];
  // Dùng đúng số ảnh (01, 02, 03, …) đã đặt tên ở Bước 3, không đánh số lại từ 1.
  // Giữ cả ảnh đã xong trong danh sách: người dùng vẫn thấy đủ 01, 02, 03… và trạng thái “đã xong”.
  return scenes.map((s, i) => ({ s, i, lr: s.logoRemoval || {}, no: +(s.order || i + 1) }))
    .sort((a, b) => a.no - b.no);
}
// MỘT nguồn trạng thái cho cả khung trái (hàng chờ Firefly) lẫn từng cảnh ở khung phải.
// Đúng trạng thái thực tế của từng cảnh, không gộp “đang chạy” vào “chờ / làm lại”.
const LOGO_STATUS = {
  retrying: { text: 'đang làm lại', cls: 'warn' },
  queued: { text: 'xếp hàng', cls: '' },
  preparing: { text: 'đang làm', cls: 'warn' },
  downloading: { text: 'đang làm', cls: 'warn' },
  waiting_ok: { text: 'xong · chờ Chọn', cls: 'warn' },
  approved: { text: 'đã xong', cls: 'ok' },
  skipped: { text: 'đã bỏ qua', cls: '' },
  quota_blocked: { text: 'hết lượt', cls: 'err' },
  stopped: { text: 'đã dừng', cls: '' },
  error: { text: 'lỗi', cls: 'err' },
};
function logoStatusInfo(lr) { return LOGO_STATUS[lr?.status || ''] || { text: 'chờ hàng đợi', cls: '' }; }
function logoQueueState(lr) { return logoStatusInfo(lr); }
// Khung trái chỉ được vẽ lại lúc renderMain(); SSE chỉ gọi refresh() → phải tự cập nhật hàng chờ,
// nếu không cảnh đã chạy vẫn đứng ở nhãn cũ “chờ / làm lại” như đã từng xảy ra ở ảnh 07, 08.
function patchLogoQueue() {
  const box = $('#logoQueue'); if (!box || !S.p || S.stage !== 4) return;
  const next = document.createElement('div'); next.innerHTML = logoQueueHtml(S.p);
  if (box.innerHTML !== next.innerHTML) box.innerHTML = next.innerHTML;
  syncLogoChooseAll();
  syncLocalChips();
}
// “Chọn tất cả” chỉ có ở Local và chỉ bấm được khi MỌI ảnh đã xử lý xong (chờ Chọn / đã Chọn / bỏ qua).
function localChooseAllState(p = S.p) {
  const scenes = p?.s3?.scenes || [];
  const allDone = scenes.length > 0 && scenes.every((s) => ['waiting_ok', 'approved', 'skipped'].includes(s.logoRemoval?.status));
  const waiting = scenes.some((s) => s.logoRemoval?.status === 'waiting_ok');
  return { can: allDone && waiting, allDone, waiting };
}
function syncLogoChooseAll() {
  const b = $('#btnLogoChooseAll');
  const st = localChooseAllState();
  const allDoneFinal = !!(st.allDone && !st.waiting);
  if (b) {
    b.disabled = !st.can;
    b.textContent = allDoneFinal ? 'Đã chọn tất cả' : 'Chọn tất cả';
    b.dataset.tip = st.can
      ? 'Lưu TẤT CẢ ảnh đã xóa vào thư mục anhdaxoalogo rồi gửi Telegram như bình thường'
      : (allDoneFinal ? 'Đã chọn tất cả ảnh. Không thể bấm lại.' : 'Chỉ bật khi TẤT CẢ ảnh đã xử lý xong');
  }
  // Khi đã chọn xong thì khóa luôn nút "Chạy tất cả" (chỉ sau khi đã chọn hết).
  const run = document.querySelector('[data-act="logoall"]');
  if (run) {
    run.disabled = allDoneFinal;
    if (allDoneFinal) run.dataset.tip = 'Tất cả ảnh đã chọn xong nên không thể chạy lại.';
  }
}
function syncLocalChips() {
  const mc = $('#localModelChip'); const qc = $('#localQueueChip');
  if (!mc && !qc) return;
  const ls = S.localStatus || S.flow?.localLogo || {};
  const m = ls.model || {};
  if (mc) {
    if (m.downloading) {
      const pct = Math.round((m.ratio || 0) * 100);
      mc.className = 'chip warn';
      mc.textContent = `Đang tải mô hình AI lần đầu ${pct}%`;
      mc.dataset.tip = 'Mô hình AI cục bộ (~198 MB) chỉ tải một lần, sau đó chạy offline không cần mạng.';
    } else if (m.error) {
      mc.className = 'chip err'; mc.textContent = 'Lỗi mô hình AI'; mc.dataset.tip = m.error;
    } else if (m.installed) {
      mc.className = 'chip ok'; mc.textContent = 'AI cục bộ đã sẵn sàng'; mc.dataset.tip = 'Mô hình LaMa đã sẵn sàng trên máy — không cần Gmail, không giới hạn lượt.';
    } else if (m.downloaded === false || (m.bytes || 0) > 0) {
      mc.className = 'chip'; mc.textContent = 'AI cục bộ (chưa đủ mô hình)'; mc.dataset.tip = 'Lần chạy đầu sẽ tải mô hình AI ~198 MB.';
    } else {
      mc.className = 'chip'; mc.textContent = 'AI cục bộ · tải mô hình lần đầu'; mc.dataset.tip = 'Lần chạy đầu sẽ tải mô hình AI ~198 MB (chỉ tải một lần).';
    }
  }
  if (qc) {
    const act = Array.isArray(ls.active) ? ls.active.length : Math.max(0, Number(ls.active) || 0), wait = Math.max(0, Number(ls.queued) || 0);
    qc.className = 'chip' + (act || wait ? ' warn' : '');
    qc.textContent = act || wait ? `Đang chạy ${act}/4 · chờ ${wait}` : 'Chạy song song tối đa 4 ảnh';
  }
}
function logoQueueHtml(p) {
  const rows = logoQueueRows(p);
  if (!rows.length) return '';
  const local = logoMode() === 'local';
  const tip = local
    ? 'AI cục bộ chạy song song tối đa 4 ảnh, ảnh còn lại xếp hàng; ảnh đã xong vẫn nằm trong danh sách.'
    : 'tool mở từng ảnh một, ảnh trước xong mới sang ảnh sau; ảnh đã xong vẫn nằm trong danh sách.';
  return `<div class="hint" style="margin-top:10px"><b>Danh sách ảnh Bước 4</b> — ${tip}</div>
    <div class="logoqueue">${rows.map((x) => {
      const q = logoQueueState(x.lr);
      return `<div class="logoqueue-row"><span class="qno">${x.no}</span><span class="grow">${esc(x.s.label || `Cảnh ${x.i + 1}`)}</span><span class="badge ${q.cls}">${q.text}</span></div>`;
    }).join('')}</div>`;
}
function currentLogoState() {
  const scenes = S.p?.s3?.scenes || [];
  return scenes.find((s) => ['preparing', 'downloading'].includes(s.logoRemoval?.status))?.logoRemoval
    || scenes.find((s) => s.logoRemoval?.status === 'waiting_ok')?.logoRemoval
    || scenes.find((s) => s.logoRemoval?.status === 'quota_blocked')?.logoRemoval
    || scenes[0]?.logoRemoval;
}
function patchLogoPhases() {
  const box = $('#logoPhaseList'); if (!box) return;
  const lr = currentLogoState();
  const local = logoMode() === 'local';
  const tmp = document.createElement('div'); tmp.innerHTML = logoFlowHtml(lr, local);
  const html = tmp.firstElementChild?.innerHTML || '';
  if (box.innerHTML !== html) box.innerHTML = html;
  const now = $('#logoNow'); if (now) {
    const text = (S.cfg?.removeLogoEnabled ? (logoText(lr?.note) || 'Chưa bắt đầu xóa logo.') : 'Bước 4 đang TẮT. Bấm “Xóa logo Firefly” hoặc “Xóa logo Local” trên thanh công cụ để bật.');
    if (now.textContent !== text) now.textContent = text;
  }
}
// Hai nút trên thanh công cụ: chọn 1 trong 2 chế độ (Firefly / Local) để bật Bước 4.
// Đang bật chế độ nào thì nút đó sáng + bấm lại để tắt, nút còn lại bị khóa (mờ).
function syncLogoToggle() {
  const on = !!S.cfg?.removeLogoEnabled;
  const eng = logoMode();
  const defs = [
    ['#btnLogoFirefly', 'firefly', 'Firefly'],
    ['#btnLogoLocal', 'local', 'Local'],
  ];
  for (const [sel, key, label] of defs) {
    const b = $(sel); if (!b) continue;
    const active = on && eng === key;
    const other = on && eng !== key;
    b.classList.toggle('primary', active);
    b.setAttribute('aria-pressed', String(active));
    b.disabled = other;
    b.dataset.tip = active
      ? `Bước 4 đang BẬT: xóa logo bằng ${key === 'local' ? 'AI cục bộ (Local)' : 'Adobe Firefly'}. Bấm để tắt Bước 4.`
      : other
        ? `Đang bật Xóa logo ${eng === 'local' ? 'Local' : 'Firefly'}. Tắt nó trước nếu muốn chuyển sang ${label}.`
        : key === 'local'
          ? 'Bật Bước 4 — xóa logo bằng AI chạy ngay trên máy (không cần Gmail, không giới hạn lượt, tối đa 4 ảnh song song).'
          : 'Bật Bước 4 — xóa logo bằng Adobe Firefly (cần Gmail, 3 ảnh/ngày).';
  }
}
async function toggleLogo(engine = 'firefly') {
  const eng = engine === 'local' ? 'local' : 'firefly';
  const curOn = !!S.cfg?.removeLogoEnabled;
  const curEng = logoMode();
  if (curOn && curEng !== eng) return; // nút còn lại đang bị khóa
  const on = !curOn;
  const label = eng === 'local' ? 'AI cục bộ (Local)' : 'Firefly';
  if (on) {
    const msg = eng === 'local'
      ? 'Bật Bước 4 — xóa logo bằng AI cục bộ (Local)?\n\nAI chạy ngay trên máy này: không cần đăng nhập Gmail, không giới hạn lượt, chạy song song tối đa 4 ảnh. Lần đầu sẽ tải mô hình AI (~198 MB).'
      : 'Bật Bước 4 — xóa logo bằng Firefly?\n\nCó thể bật ngay: nút “Xóa logo” đứng ngay sau “Ghép cảnh thật” và hiện hình khóa. Xong Bước 3, bấm “Tải hết ảnh về & Dọn dẹp” là tự mở khóa, tự sang Bước 4. Firefly free 3 ảnh/ngày; hết lượt tool nhắc đổi Gmail.';
    if (!confirm(msg)) return;
  }
  if (!on && (S.p?.s3?.scenes || []).some((s) => ['preparing', 'downloading', 'waiting_ok', 'queued', 'retrying', 'quota_blocked'].includes(s.logoRemoval?.status))) {
    toast('Đang có ảnh Bước 4 chưa xong. Hãy xử lý xong ảnh đó rồi mới tắt.', 'warn');
    return;
  }
  try {
    const patch = on ? { removeLogoEnabled: true, logoEngine: eng } : { removeLogoEnabled: false };
    await api('POST', '/api/config', patch);
    S.cfg = { ...(S.cfg || {}), ...patch };
    if (on) S.localStatus = null;
    syncLogoToggle();
    const ready = on && step3ReadyForLogo();
    toast(on
      ? (ready ? `Đã bật Bước 4 — Xóa logo ${label}.`
        : `Đã bật Bước 4 — Xóa logo ${label}. “Xóa logo” đứng ngay sau “Ghép cảnh thật” và đang khóa; dọn xong Bước 3 sẽ tự mở.`)
      : `Đã tắt Bước 4 (${label}). Các bước 1–3 không đổi.`, 'ok');
    if (S.p) {
      // Tắt thì lui về Bước 3; bật khi Bước 3 đã dọn xong thì chuyển thẳng sang Bước 4.
      // Bật sớm thì vẫn đứng ở bước hiện tại: thanh bước hiện khóa như các bước chưa mở.
      if (!on && S.stage === 4) S.stage = 3;
      if (ready) {
        S.stage = 4;
        S.socialTab = false;
        if ((S.p.stage || 1) < 4) await api('PATCH', `/api/projects/${S.p.id}`, { stage: 4 });
        S.p.stage = Math.max(S.p.stage || 1, 4);
      }
      renderMain();
    }
    refreshFlow();
  } catch (er) { fail(er); }
}

function buildLogoCtl(p) {
  const on = !!S.cfg?.removeLogoEnabled;
  const local = logoMode() === 'local';
  const lr = currentLogoState();
  const allState = localChooseAllState(p);
  const offText = 'Bước 4 đang TẮT. Bấm “Xóa logo Firefly” hoặc “Xóa logo Local” trên thanh công cụ để bật.';
  const toolbar = local
    ? `<div class="logo-toolbar">
        <span class="chip" id="localModelChip" data-tip="AI cục bộ chạy ngay trên máy này">AI cục bộ</span>
        <span class="chip" id="localQueueChip" data-tip="Số ảnh đang chạy song song / đang xếp hàng">Chạy song song tối đa 4 ảnh</span><span class="grow"></span>
        <button class="btn sm" data-act="localopen" data-tip="Mở cửa sổ Chrome riêng của Xóa logo Local để xem tiến trình">Mở cửa sổ Local</button>
      </div>`
    : `<div class="logo-toolbar">
        <span class="chip" id="fireflyDailyChip" data-tip="Số lượt xóa logo Firefly đã dùng hôm nay: tự cộng 1 sau mỗi ảnh tạo xong. Đổi Gmail rồi bấm “Tiếp tục” để reset về 0.">Free ${+(S.flow?.fireflyDaily?.count || 0)}/${+(S.flow?.fireflyDaily?.limit || 3)}</span><span class="grow"></span>
        <span id="fireflyStatus" class="chip" role="status" aria-live="polite" data-tip="Trạng thái kết nối Adobe Firefly — dùng để xóa logo">Firefly: đang kiểm tra…</span>
        <button class="btn sm" data-act="fireflyreveal" data-tip="Hiện Firefly để đăng nhập / đổi Gmail hoặc kiểm tra ảnh">Kết nối Firefly</button>
      </div>`;
  const runTip = local
    ? 'Xếp mọi ảnh chưa xong vào hàng chờ: AI cục bộ chạy song song tối đa 4 ảnh, ảnh còn lại xếp hàng. Không cần Gmail, không giới hạn lượt.'
    : `Xếp mọi ảnh chưa xong vào hàng chờ; tool mở từng tab Firefly một, xong ảnh 1 mới mở ảnh 2. Tối đa ${+(S.flow?.fireflyDaily?.limit || 3)} ảnh cho mỗi Gmail. Hết lượt thì đổi Gmail: làm lại đúng ảnh chưa bấm Chọn, ảnh đã Chọn giữ nguyên`;
  const allDoneFinal = !!(allState.allDone && !allState.waiting);
  const chooseAllBtn = local
    ? `<button class="btn primary" id="btnLogoChooseAll" data-act="logoallok" ${allState.can ? '' : 'disabled'} data-tip="${allState.can ? 'Lưu TẤT CẢ ảnh đã xóa vào thư mục anhdaxoalogo rồi gửi Telegram như bình thường' : (allDoneFinal ? 'Đã chọn tất cả ảnh. Không thể bấm lại.' : 'Chỉ bật khi TẤT CẢ ảnh đã xử lý xong')}">${allDoneFinal ? 'Đã chọn tất cả' : 'Chọn tất cả'}</button>`
    : '';
  const guide = local
    ? `Cùng vùng logo và cỡ cọ với Firefly: AI cắt khung quanh logo, xóa bằng mô hình <b>LaMa</b> chạy ngay trên máy (CPU), rồi ghép lại đúng kích thước ảnh gốc. Tối đa <b>4 ảnh song song</b>; ảnh xong hiện trong khung <b>Ảnh đã xóa logo</b> để bạn xem; bấm <b>Chọn</b> (từng ảnh) hoặc <b>Chọn tất cả</b> để lưu vào <code>output/&lt;project&gt;/anhdaxoalogo/</code>.`
    : `Cắt <b>9:16</b> → <b>Chấm sửa và xóa</b> → cọ <b>${+(S.cfg?.logoBrushSize || 16)}</b> → chấm 1 lần → <b>Xóa</b>. Firefly báo <b>Đã hoàn tất thao tác tạo sinh</b>, ảnh hiện ngay trong khung <b>Ảnh đã xóa logo</b> để bạn xem; bấm <b>Chọn</b> thì tool mới tải vào <code>output/&lt;project&gt;/anhdaxoalogo/</code>.`;
  $('#ctl').innerHTML = `
    <div class="sec">
      <div class="hint" id="logoNow">${esc(on ? (logoText(lr?.note) || 'Chưa bắt đầu xóa logo.') : offText)}</div>
      ${logoFlowHtml(lr, local)}
      <div id="logoQueue">${logoQueueHtml(p)}</div>
      ${toolbar}
      <div class="logo-runrow"><button class="btn stop" id="btnStopStep" data-act="stopstage" data-stage="4" data-tip="Dừng tất cả các ảnh đang xóa logo/đang chờ. Ảnh đã xong hoặc đã tạo nhưng chưa bấm Chọn vẫn giữ nguyên">${I.stop}<span>Dừng tất cả</span></button><button class="btn primary" data-act="logoall" ${allDoneFinal ? 'disabled' : ''} data-tip="${esc(allDoneFinal ? 'Tất cả ảnh đã chọn xong nên không thể chạy lại.' : runTip)}">Chạy tất cả</button>${chooseAllBtn}</div>
      <details class="lite-details"><summary>Tùy chỉnh cọ &amp; vùng logo (dùng chung Firefly / Local)</summary>
        <label class="lbl" for="fBrush" style="margin:0">Cỡ cọ (mặc định 16)</label>
        <input id="fBrush" type="number" min="5" max="128" step="1" value="${+(S.cfg?.logoBrushSize || 16)}">
        <div class="hint" style="margin-top:6px">Vùng logo (phần trăm khung ảnh)</div>
        <div class="mini-grid">
          <label class="lbl" for="fMaskX">X<input id="fMaskX" type="number" min="0" max="100" step="0.001" value="${+(S.cfg?.logoRemoveMask?.xPct ?? 89.940)}"></label>
          <label class="lbl" for="fMaskY">Y<input id="fMaskY" type="number" min="0" max="100" step="0.001" value="${+(S.cfg?.logoRemoveMask?.yPct ?? 94.352)}"></label>
          <label class="lbl" for="fMaskW">Rộng<input id="fMaskW" type="number" min="0.1" max="100" step="0.001" value="${+(S.cfg?.logoRemoveMask?.wPct ?? 6.12)}"></label>
          <label class="lbl" for="fMaskH">Cao<input id="fMaskH" type="number" min="0.1" max="100" step="0.001" value="${+(S.cfg?.logoRemoveMask?.hPct ?? 3.343)}"></label>
        </div>
        <div class="mini-actions"><button class="btn sm primary" data-act="savefireflycfg" data-tip="Lưu cỡ cọ và vùng logo, áp dụng cho ảnh chưa xóa">Lưu</button></div>
      </details>
      <details class="lite-details"><summary>Hướng dẫn</summary>
        <div class="hint">${guide}</div>
      </details>
    </div>`;
  syncFireflyChip(); // vẽ lại chip đúng trạng thái hiện tại, không để chữ “đang kiểm tra…” kẹt lại
  syncLocalChips();
  syncLogoChooseAll();
}

function buildCtl() {
  const p = S.p;
  if (S.socialTab) { buildSocialCtl(); return; }
  if (S.stage === 4) { buildLogoCtl(p); return; }
  const k = PK[S.stage]; const T = STAGE_TEXT[S.stage]; const st = p[k];
  const newModels = flowNewModels();
  const modelNotice = newModels.length
    ? `<div class="banner" style="margin:0 0 8px;border-radius:10px"><b>Flow có model mới:</b> ${newModels.map(esc).join(', ')} <button class="btn sm" data-act="addflowmodels" data-tip="Thêm model mới vào ô chọn model">Thêm vào ô chọn</button></div>`
    : '';
  // Ô chọn model đặt ngay ở Bước 1 (và các bước sau dùng chung): chọn một lần, mọi bước lên Flow đều dùng model này.
  const modelChip = `<label class="mchip model-pick" data-tip="Chọn model dùng trên Flow — tool sẽ chọn đúng model này trong tab Flow ở mọi bước, không chọn theo vị trí">🍌 ${flowModelSelectHtml('flowModelPick')}</label>`;
  $('#ctl').innerHTML = `
    <div class="sec"><h3>${T.title}</h3><div class="slots" id="slots"></div><div class="hint" style="margin-top:8px">${T.hint}</div></div>
    <div class="sec pbox">
      <h3>${T.prompt}</h3>
      <label for="vi">Tiếng Việt — bạn chỉnh ở đây</label>
      <textarea id="vi" spellcheck="false">${esc(st.promptVi)}</textarea>
      <label for="en">Tiếng Anh — gửi cho Flow<span class="grow"></span><span class="stat" id="stat"></span><button class="btn sm" data-act="retranslate" data-tip="Dịch lại ngay prompt tiếng Việt sang tiếng Anh (bỏ bản sửa tay)">Dịch lại</button></label>
      <textarea id="en" class="en" spellcheck="false">${esc(st.promptEn)}</textarea>
      <div class="hint" style="margin-top:5px">Tự cập nhật mỗi khi bạn sửa tiếng Việt. Bạn sửa tay ô tiếng Anh thì tool giữ nguyên bản sửa của bạn.</div>
    </div>
    ${modelNotice}
    <div class="runbar">${modelChip}<span class="mchip" data-tip="Cố định: mỗi lượt tạo ${S.cfg.imagesPerRun || 4} ảnh, tỉ lệ ${S.cfg.aspect || '9:16'}"><span class="sep"></span><svg viewBox="0 0 24 24"><rect x="7" y="3" width="10" height="18" rx="2"/></svg>${S.cfg.aspect || '9:16'}<span class="sep"></span>x${S.cfg.imagesPerRun || 4}</span><span class="grow"></span>${S.stage === 3 ? `<button class="btn ghost sm flow-gear" data-act="flowsettings" data-tip="Cài đặt Flow: model, số lượt chạy cùng lúc, tải 2K, chế độ nhanh…">${I.gear}<span>Cài đặt Flow</span></button>` : ''}<button class="btn stop big" id="btnStopStep" data-act="stopstage" data-stage="${S.stage}" data-tip="${S.stage === 3 ? 'Dừng mọi cảnh đang tạo/lưu 2K của Bước 3. Muốn dừng từng cảnh thì bấm nút Dừng trên cảnh đó' : 'Dừng lượt đang chạy và các lượt đang chờ của bước này. Ảnh đã tạo xong vẫn giữ nguyên'}">${I.stop}<span>${S.stage === 3 ? 'Dừng tất cả' : 'Dừng'}</span></button><button class="btn primary big" data-act="run" data-stage="${S.stage}" data-tip="${esc(T.tip)}">${T.run} ${I.right}</button></div>`;
  const modelPick = $('#flowModelPick');
  if (modelPick) modelPick.onchange = async () => {
    const v = modelPick.value;
    try {
      await api('POST', '/api/config', { flowModel: v });
      S.cfg = { ...(S.cfg || {}), flowModel: v };
      toast(`Đã chọn model “${v}” — tab Flow sẽ dùng đúng model này.`, 'ok');
    } catch (er) { fail(er); modelPick.value = flowModelName(); }
  };
  const vi = $('#vi'), en = $('#en'); const t = (tr[k] = { seq: 0, manual: false, timer: null, pending: null, enFrom: st.enFrom || '' });
  vi.oninput = () => { t.manual = false; setStat('Sẽ tự dịch…'); clearTimeout(t.timer); t.timer = setTimeout(() => doTranslate(k), 1200); saveLater(k); };
  en.oninput = () => { t.manual = true; clearTimeout(t.timer); t.seq++; setStat('Đã sửa tay', 'acc'); saveLater(k); };
  if (vi.value.trim() && (!en.value.trim())) doTranslate(k);
  else setStat(en.value.trim() ? 'Đã có bản dịch' : '');
}
// Bước 0 là một tab riêng trên thanh các bước: chỉ hiện panel lấy ảnh từ link.
function buildSocialCtl() {
  $('#ctl').innerHTML = `<div class="sec step0sec">
    <h3>Bước 0 — Lấy ảnh / video từ link</h3>
    <div class="step0row">
      <span class="hint" id="step0Intro">Dán link bài đăng ảnh công khai TikTok / Instagram. Bấm chọn từng ảnh rồi bấm Đưa sang Bước 1/2 để đưa vào khung đầu vào. Đưa sang Bước 3: đang chọn ảnh thì chỉ các ảnh đó vào mục ảnh phụ kiện Bước 3; không chọn ảnh nào thì đưa tất cả thành cảnh người thật.</span>
      <span class="grow"></span>
      <label class="switch" data-tip="Bật để lấy video từ link Instagram/TikTok, tua và chụp cảnh làm ảnh cho Bước 1">
        <input type="checkbox" id="socialVideoMode"><span class="track"><span class="knob"></span></span><span>Chế độ video</span>
      </label>
      <button class="btn sm" id="socialSkip" type="button" data-tip="Bỏ qua Bước 0 nếu bạn đã có ảnh sẵn, chuyển sang Bước 1">Tôi có ảnh sẵn → Bước 1</button>
    </div>
    <div id="socialImageWrap">
      <div class="social-form">
        <div class="seg" id="socialPlatform" role="group" aria-label="Chọn nền tảng">
          <button type="button" data-platform="instagram" class="on">Instagram</button>
          <button type="button" data-platform="tiktok">TikTok</button>
        </div>
        <input id="socialUrl" type="url" placeholder="https://www.instagram.com/p/…" autocomplete="off" spellcheck="false" aria-label="Link bài đăng ảnh">
        <button class="btn primary" id="socialFetch" type="button">Lấy ảnh</button>
      </div>
      <div class="hint" id="socialStatus" role="status" aria-live="polite">Dán link rồi bấm “Lấy ảnh”. Quá trình đọc trang có thể mất 10–30 giây.</div>
      <div class="social-toolbar hidden" id="socialToolbar">
        <span class="badge acc" id="socialCount"></span>
      </div>
      <div class="social-grid" id="socialGrid"></div>
      <div class="social-acts hidden" id="socialActs">
        <button class="btn outline" id="socialTo1" type="button" data-tip="Đưa các ảnh đã bấm chọn vào khung ảnh đầu vào Bước 1 rồi chuyển sang Bước 1">Đưa sang Bước 1</button>
        <button class="btn outline" id="socialTo2" type="button" data-tip="Đưa các ảnh đã bấm chọn vào khung ảnh đầu vào Bước 2 rồi chuyển sang Bước 2">Đưa sang Bước 2</button>
        <button class="btn outline" id="socialTo3" type="button" data-tip="Đang chọn ảnh: chỉ đưa các ảnh đó vào mục ảnh phụ kiện Bước 3. Không chọn ảnh nào: đưa tất cả ảnh sang Bước 3 thành cảnh người thật. Sau đó chuyển sang Bước 3">Đưa sang Bước 3</button>
        <button class="btn outline hidden" id="socialCanh" type="button" data-tip="Lưu các ảnh đang chọn làm ảnh cảnh của dự án (thư mục _tamcanh); ảnh cảnh sẽ được gửi kèm Telegram cùng ảnh xóa logo">Gửi ảnh cảnh</button>
      </div>
    </div>
    <div id="socialVideoWrap" class="hidden">
      <div class="step0row">
        <span class="hint">Dán link video / reel công khai TikTok hoặc Instagram. Video được tải về máy rồi phát ngay bên dưới để bạn tua và chụp cảnh.</span>
      </div>
      <div class="social-form">
        <div class="seg" id="videoPlatform" role="group" aria-label="Chọn nền tảng video">
          <button type="button" data-platform="instagram" class="on">Instagram</button>
          <button type="button" data-platform="tiktok">TikTok</button>
        </div>
        <input id="videoUrl" type="url" placeholder="https://www.instagram.com/reel/…" autocomplete="off" spellcheck="false" aria-label="Link video Instagram hoặc TikTok">
        <button class="btn primary" id="videoFetch" type="button">Lấy video</button>
      </div>
      <div class="hint" id="videoStatus" role="status" aria-live="polite">Dán link video rồi bấm “Lấy video”. Quá trình tải có thể mất 10–60 giây.</div>
      <div class="video-stage hidden" id="videoStage">
        <div class="video-split">
          <div class="video-pane">
            <div class="video-pane-title">Video nguồn</div>
            <div class="video-frame" id="videoFrame">
              <video id="socialVideo" playsinline controls preload="metadata"></video>
            </div>
            <div class="video-bar">
              <button class="btn sm" id="videoBack" type="button" data-tip="Lùi lại 0,1 giây">◀ 0,1 giây</button>
              <button class="btn primary" id="videoCapture" type="button" data-tip="Chụp đúng khung hình đang xem ở 2K, làm nét nhẹ và lưu PNG không mất chi tiết">Chụp cảnh này</button>
              <button class="btn sm" id="videoFwd" type="button" data-tip="Tiến tới 0,1 giây">0,1 giây ▶</button>
              <span class="hint" id="videoTime">0:00,0</span>
            </div>
            <div class="hint">Tua bằng thanh phát hoặc nút 0,1 giây. Ảnh chụp giữ nguyên màu gốc, xuất ở chuẩn 2K (PNG) và làm nét cạnh nhẹ để không mờ, không mất chi tiết sản phẩm.</div>
          </div>
          <div class="video-pane">
            <div class="video-pane-title">Ảnh đã chụp</div>
            <div class="hint" id="videoCapsHint">Chưa có ảnh chụp. Tua video rồi bấm <b>Chụp cảnh này</b>.</div>
            <div class="social-toolbar hidden" id="videoCapsToolbar">
              <span class="badge acc" id="videoCapCount"></span>
              <span class="grow"></span>
              <button class="btn ghost sm" id="videoClearCaps" type="button" data-tip="Xoá các ảnh chụp chưa chọn, giữ nguyên video đang xem">Xoá hết ảnh chụp</button>
            </div>
            <div class="social-grid" id="videoCapsGrid"></div>
            <div class="social-acts hidden" id="videoCapsActs">
              <button class="btn outline" id="videoTo1" type="button" data-tip="Đưa các cảnh đã bấm chọn vào khung ảnh đầu vào Bước 1 rồi chuyển sang Bước 1">Đưa sang Bước 1</button>
              <button class="btn outline" id="videoTo2" type="button" data-tip="Đưa các cảnh đã bấm chọn vào khung ảnh đầu vào Bước 2 rồi chuyển sang Bước 2">Đưa sang Bước 2</button>
              <button class="btn outline" id="videoTo3" type="button" data-tip="Đang chọn cảnh: chỉ đưa các cảnh đó vào mục ảnh phụ kiện Bước 3. Không chọn cảnh nào: đưa tất cả cảnh chụp sang Bước 3. Sau đó chuyển sang Bước 3">Đưa sang Bước 3</button>
              <button class="btn outline hidden" id="videoCanh" type="button" data-tip="Lưu các cảnh đang chọn làm ảnh cảnh của dự án (thư mục _tamcanh); ảnh cảnh sẽ được gửi kèm Telegram cùng ảnh xóa logo">Gửi ảnh cảnh</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>`;
  socialCtl();
}
function setStat(text, kind = '') { const el = $('#stat'); if (el) el.innerHTML = text ? `<span class="badge ${kind}">${text}</span>` : ''; }

// Lưu prompt có trễ 600ms. QUAN TRỌNG: chụp giá trị + key (s1/s2/s3) + projectId NGAY LÚC GÕ,
// không đọc DOM lúc timer chạy — nếu người dùng sang bước khác trong 600ms thì timer cũ
// sẽ ghi nhầm prompt của bước mới vào bước cũ.
let saveTimer = null;
let pendingSave = null; // { projectId, body }
function clearSaveTimer(flush = false) {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const job = pendingSave; pendingSave = null;
  if (!flush || !job) return;
  const k = Object.keys(job.body)[0];
  // Giữ bản sao local khớp nội dung vừa gửi để render lại không hiện chữ cũ.
  if (S.p && S.p.id === job.projectId && S.p[k]) Object.assign(S.p[k], job.body[k]);
  api('PATCH', `/api/projects/${job.projectId}`, job.body).catch(() => {});
}
function saveLater(k) {
  clearSaveTimer(false);
  const vi = $('#vi'), en = $('#en'); if (!vi || !en || !S.p) return;
  pendingSave = { projectId: S.p.id, body: { [k]: { promptVi: vi.value, promptEn: en.value, enFrom: vi.value } } };
  saveTimer = setTimeout(() => clearSaveTimer(true), 600);
}
async function doTranslate(k) {
  const vi = $('#vi'), en = $('#en'); if (!vi || !vi.value.trim()) return;
  const projectId = S.p?.id; // nhớ dự án lúc bắt đầu: dịch xong có thể người dùng đã mở dự án khác
  const t = tr[k]; const my = ++t.seq; const text = vi.value;
  setStat('Đang dịch…', 'warn');
  t.pending = (async () => {
    try {
      const r = await api('POST', '/api/translate', { text });
      if (my !== t.seq || t.manual || !$('#en') || S.p?.id !== projectId) return;
      en.value = r.en;
      t.enFrom = text; // bản tiếng Anh này đúng là bản dịch của ô tiếng Việt hiện tại
      setStat('Đã dịch · Google Dịch', 'ok');
      await api('PATCH', `/api/projects/${projectId}`, { [k]: { promptVi: text, promptEn: r.en, enFrom: text } });
    } catch (e) { if (my === t.seq) setStat('Lỗi dịch', 'err'); fail(e); }
  })();
  return t.pending;
}
async function ensureTranslated(k) {
  const vi = $('#vi'), en = $('#en'), t = tr[k];
  if (t.timer) { clearTimeout(t.timer); t.timer = null; if (!t.manual) await doTranslate(k); }
  else if (t.pending) await t.pending.catch(() => {});
  // Ô tiếng Anh (bản gửi Flow) PHẢI khớp bản dịch của ô tiếng Việt hiện tại — trừ khi bạn sửa tay ô tiếng Anh.
  // Bản dịch thiếu/cũ (ví dụ vừa sửa tiếng Việt mà dịch lỗi) thì dịch lại; vẫn không được thì DỪNG, không gửi prompt cũ.
  if (!t.manual && t.enFrom !== vi.value) {
    await doTranslate(k);
    if (t.enFrom !== vi.value) throw new Error('Chưa có bản dịch tiếng Anh khớp với prompt tiếng Việt hiện tại nên tool dừng để không gửi sai prompt. Kiểm tra mạng rồi thử lại, hoặc gõ trực tiếp vào ô Tiếng Anh.');
  }
  if (!en.value.trim()) throw new Error('Prompt tiếng Anh đang trống. Hãy nhập prompt (tool tự dịch) hoặc bấm “Dịch lại”.');
  clearSaveTimer(false); // sắp lưu ngay nội dung hiện tại → hủy timer cũ, tránh ghi nhầm bước
  await api('PATCH', `/api/projects/${S.p.id}`, { [k]: { promptVi: vi.value, promptEn: en.value, enFrom: vi.value } });
}

// ---------- kết quả bên phải ----------
function runsHtml(runs, ctx) {
  if (!runs?.length) return '<div class="hint">Chưa chạy lượt nào.</div>';
  const N = S.cfg.imagesPerRun || 4;
  const tile = (r, im, ix) => `
        <div class="rc ${r.chosen === im.id ? 'chosen' : ''}" data-stage="${ctx.stage}" ${ctx.sceneId ? `data-sid="${ctx.sceneId}"` : ''} data-run="${r.id}" data-img="${im.id}">
          <img src="${imgUrl(im.file)}" data-zoom="${imgUrl(im.file)}" loading="lazy" decoding="async" alt="Kết quả ${ix + 1} trong ${N} ảnh (bấm để phóng to)">
          ${r.chosen === im.id ? `<span class="tag">${I.check}Đã chọn</span>` : ''}
          <div class="rc-act">
            <button class="tb" data-tip="Làm lại: tạo thêm ảnh giống ảnh này (Flow lấy mẫu tương tự)" aria-label="Làm lại từ ảnh này" data-act="rerun">${I.redo}<span>Làm lại</span></button>
            ${r.chosen === im.id
    ? `<button class="tb ok on" aria-pressed="true" data-act="unapprove" data-tip="Đang chọn ảnh này. Bấm lần nữa để bỏ chọn" aria-label="Bỏ chọn ảnh này">${I.checkFill}<span>Đã chọn</span></button>`
    : `<button class="tb ok" aria-pressed="false" data-tip="Chọn ảnh này để dùng cho bước tiếp theo" aria-label="Chọn ảnh này" data-act="approve">${I.circle}<span>Chọn</span></button>`}
          </div>
        </div>`;
  // ô đang tạo: nền mờ chuyển động + phần trăm, giống Flow
  const ph = (r, i) => {
    const queued = r.status === 'queued'; const snip = (r.promptEn || '').trim().slice(0, 18);
    return `<div class="rc ph" data-run="${r.id}" data-i="${i}" aria-label="Đang tạo ảnh ${i + 1}">
        <div class="phimg">
          <div class="phbg"></div>
          <div class="phtop">${I.image}<span class="phpct">${queued ? '' : (r.tiles?.[i] ?? 0) + '%'}</span></div>
          ${queued ? `<div class="phq">${esc(S.flow.paused ? 'Tool đang TẠM DỪNG vì Flow cảnh báo. Lượt này chưa chạy. Bấm “Tiếp tục chạy” ở thanh phía trên khi bạn thấy tài khoản ổn.' : (r.note || 'Đang xếp hàng…'))}</div>` : ''}
          <div class="phbot"><span class="phtxt">${esc(snip)}${snip ? '…' : ''}</span>${I.redo}</div>
        </div>
        <div class="rc-act"></div>
      </div>`;
  };
  const one = (r, i) => {
    const active = r.status === 'running' || r.status === 'queued';
    let cells = '';
    if (active) for (let k = 0; k < N; k++) { const im = r.images.find((x) => x.slot === k); cells += im ? tile(r, im, k) : ph(r, k); }
    else cells = r.images.map((im, ix) => tile(r, im, ix)).join('');
    const sharpFailed = !active && !!r.upgradeError && !r.upgrading;
    const sharpStatus = !active && r.images.length
      ? (r.upgrading ? `<span class="badge warn">đang lấy bản 2K${r.upgradeProgress ? ` · ${r.upgradeProgress.done}/${r.upgradeProgress.total}` : '…'}</span>`
        : sharpFailed ? '<span class="badge err">chưa lấy đủ bản 2K</span>' : '')
      : '';
    const sharpRetry = sharpFailed ? `<div class="err-text"><span>${esc(r.upgradeError)}</span><span class="errbtns"><button class="btn sm primary" data-act="retry2k" data-stage="${ctx.stage}" ${ctx.sceneId ? `data-sid="${ctx.sceneId}"` : ''} data-run="${r.id}" ${S.flow.paused ? 'disabled title="Hãy kiểm tra Flow và bấm Tiếp tục chạy trước"' : 'data-tip="Chỉ tải lại những ảnh còn thiếu bản 2K của lượt này; ảnh đã nét được giữ nguyên"'}>Thử lại 2K</button><button class="btn sm" data-act="revealflow" data-stage="${ctx.stage}" ${ctx.sceneId ? `data-sid="${ctx.sceneId}"` : ''} data-tip="Mở Flow ở đúng dự án này để xem ảnh">Mở Flow</button></span></div>` : '';
    return `
    <div class="run" data-run="${r.id}">
      <div class="head"><b>${i === 0 ? 'Mới nhất' : 'Trước đó'}</b>${r.rerunOf ? '<span class="badge acc">chạy lại từ 1 ảnh</span>' : ''}${r.retryOf ? '<span class="badge acc">thử lại lượt lỗi</span>' : ''}${r.inputNote ? '<span class="badge warn" data-tip="Chưa lấy được bản 2K của ảnh đã chọn nên lượt này dùng bản 1K (kém nét hơn)">ảnh vào: 1K</span>' : ''}
        ${active ? `<span class="badge acc" data-prog>${esc(r.note || (r.status === 'queued' ? 'đang xếp hàng…' : 'đang tạo · ' + (r.progress || 0) + '%'))}</span>` : ''}
        ${r.status === 'done' ? `<span class="badge ok">xong · ${Math.round(((r.finishedAt || 0) - (r.startedAt || 0)) / 1000)} giây</span>` : ''}
        ${r.status === 'error' ? '<span class="badge err">lỗi</span>' : ''}${r.status === 'stopped' ? '<span class="badge">đã dừng</span>' : ''}${sharpStatus}</div>
      ${sharpRetry}
      ${r.status === 'stopped' ? `<div class="err-text stopped"><span>Đã dừng theo yêu cầu.</span><span class="errbtns"><button class="btn sm" data-act="retryrun" data-stage="${ctx.stage}" ${ctx.sceneId ? `data-sid="${ctx.sceneId}"` : ''} data-run="${r.id}" ${S.flow.paused ? 'disabled title="Hãy kiểm tra Flow và bấm Tiếp tục chạy trước"' : 'data-tip="Chạy lại đúng lượt đã dừng này"'}>Chạy lại lượt</button></span></div>` : ''}
      ${r.status === 'error' && !S.dismissed.has(r.id) ? `<div class="err-text${r.errorCode === 'FLOW_BLOCKED_GIVE_UP' ? ' flow-giveup' : ''}"><span>${esc(r.error)}</span><span class="errbtns"><button class="btn sm primary" data-act="retryrun" data-stage="${ctx.stage}" ${ctx.sceneId ? `data-sid="${ctx.sceneId}"` : ''} data-run="${r.id}" ${S.flow.paused ? 'disabled title="Hãy kiểm tra Flow và bấm Tiếp tục chạy trước"' : 'data-tip="Tạo lượt mới cho bước/cảnh này; lượt lỗi cũ vẫn được giữ lại"'}>Thử lại lượt</button><button class="btn sm" data-act="revealflow" data-stage="${ctx.stage}" ${ctx.sceneId ? `data-sid="${ctx.sceneId}"` : ''} data-tip="Mở Flow ở đúng dự án này để xem lỗi">Mở Flow</button><button class="tclose" data-act="dismisserr" data-run="${r.id}" aria-label="Tắt thông báo lỗi" data-tip="Tắt">×</button></span></div>` : ''}
      ${cells ? `<div class="grid4">${cells}</div>` : ''}
    </div>`;
  };
  const first = one(runs[0], 0);
  const rest = runs.slice(1, 6);
  const key = 'old:' + runs[0].id.slice(0, 2) + (ctx.sceneId || ctx.stage);
  return first + (rest.length ? `<details class="old" data-key="${key}" ${S.open.has(key) ? 'open' : ''}><summary>Lượt trước đó (${rest.length})</summary>${rest.map((r, i) => one(r, i + 1)).join('')}</details>` : '');
}

function sceneHtml(s, i) {
  const c = s.chosen;
  // Bước 3 chỉ quản lý ảnh và 2K. Mọi nút/badge xóa logo nằm riêng ở Bước 4.
  const savedBadge = c && c.status === 'saved'
    ? `<span class="badge ok">đã lưu ảnh 2K</span> <button class="btn sm" data-act="opensaved" data-sid="${s.id}" data-tip="Xem ảnh 2K đã lưu trong thư mục kết quả">Xem ảnh 2K</button>`
    : '';
  const saveStopped = c && c.status === 'error'
    && (c.code === 'STOPPED' || /^Đã dừng lưu ảnh 2K/.test(c.error || ''));
  const badge = c ? (c.status === 'saved' ? savedBadge : saveStopped ? '<span class="badge" data-tip="Bấm “Tiếp tục chạy” để lưu tiếp ảnh 2K này">đã dừng lưu 2K</span>' : c.status === 'error' ? `<span class="badge err" data-tip="${esc(c.error)}">lưu 2K lỗi</span> <button class="btn sm" data-act="retrysave" data-sid="${s.id}" data-tip="Thử lưu lại ảnh 2K của cảnh này">Lưu lại</button>` : c.status === 'manual' ? `<span class="badge warn" data-tip="Tự động đang tắt: bạn tự tải 2K, hoặc bật lại Tự động để tool tải">chờ tự động (đang tắt)</span> <button class="btn sm" data-act="retrysave" data-sid="${s.id}" data-tip="Tải và lưu bản 2K của cảnh này ngay">Lưu 2K ngay</button>` : '<span class="badge warn">đang lưu 2K…</span>') : '';
  const busy = s.runs[0] && (s.runs[0].status === 'running' || s.runs[0].status === 'queued');
  const sceneStopped = s.runs[0]?.status === 'stopped';
  return `
    <div class="scene" data-sid="${s.id}">
      <div class="src"><img src="${imgUrl(s.file)}" data-zoom="${imgUrl(s.file)}" alt="Ảnh gốc của ${esc(s.label)}"><div class="acts">${btnCrop('scene', s.file, s.id)}<button class="btn sm xs danger" data-tip="Bỏ cảnh này" aria-label="Bỏ cảnh này" data-act="rmscene" data-sid="${s.id}">${I.trash}<span>Xóa</span></button></div></div>
      <div style="min-width:0">
        <div class="meta"><b>${esc(s.label)}</b>${badge}<span class="grow"></span>
          ${busy || sceneStopped ? stopBtnHtml({ size: 'sm', stage: 3, sceneId: s.id, state: sceneStopped && !busy ? 'resume' : 'stop' }) : ''}
          <button class="btn sm" data-act="runscene" data-sid="${s.id}" data-tip="${s.runs.length ? 'Tạo lại 4 ảnh mới cho riêng cảnh này' : 'Tạo 4 ảnh cho riêng cảnh này'}" ${busy ? 'disabled' : ''}>${I.play} ${s.runs.length ? 'Làm lại cả cảnh' : 'Chạy cảnh này'}</button></div>
        ${c && c.status === 'error' && !saveStopped ? `<div class="err-text"><span>${esc(c.error || 'Lưu ảnh 2K lỗi.')}</span></div>` : ''}
        ${runsHtml(s.runs, { stage: 3, sceneId: s.id })}
      </div>
    </div>`;
}

// Mỗi cảnh chỉ có MỘT nút chính. Các thao tác hiếm dùng gấp vào menu “Thêm”
// để thẻ ảnh không bị dàn cả chục nút giống nhau.
function sceneMoreMenu(items) {
  if (!items.length) return '';
  return `<details class="scene-more"><summary class="btn sm xs" data-tip="Thêm thao tác" aria-label="Thêm thao tác">${I.more}</summary><div class="scene-menu">${items.join('')}</div></details>`;
}

// Bước 4: mỗi cảnh = 2 ô ảnh (gốc / Firefly chiếu trực tiếp) + 1 hàng nút ngang.
// Dùng CHUNG nhãn với hàng chờ bên trái để một cảnh không bao giờ có 2 trạng thái khác nhau.
const LOGO_LIVE_STATUS = Object.fromEntries(Object.entries(LOGO_STATUS).map(([k, v]) => [k, v.text]));
function logoSceneHtml(s, i) {
  const lr = s.logoRemoval || {};
  const st = lr.status || '';
  const local = lr.engine === 'local' || (!lr.engine && logoMode() === 'local');
  const engineName = local ? 'Local' : 'Firefly';
  const clean = st === 'approved' && lr.cleanFile;
  // Ô 1 LUÔN là ảnh 2K gốc có logo của Bước 3. Bấm Chọn chỉ đổi ô 3, không đổi ô 1.
  const src = s.chosen?.status === 'saved' ? `/files/saved/${S.p.id}/${s.id}` : imgUrl(s.file);
  // Ô thứ 3: engine vừa báo xong là ảnh đã nằm trong khung này để xem (bytes giữ trong RAM / đĩa tạm ở server).
  // Chưa ghi ra anhdaxoalogo: chỉ bấm “Chọn” mới lưu vào thư mục đích.
  const waiting = st === 'waiting_ok';
  const cleanReady = (waiting || st === 'approved') && (!!lr.cleanFile || (waiting && !!lr.prepared));
  const preparedUrl = local
    ? `/api/local-logo/prepared?projectId=${encodeURIComponent(S.p.id)}&sceneId=${encodeURIComponent(s.id)}&t=${lr.updatedAt || Date.now()}`
    : `/api/firefly/prepared?projectId=${encodeURIComponent(S.p.id)}&sceneId=${encodeURIComponent(s.id)}&t=${lr.updatedAt || Date.now()}`;
  const cleanSrc = lr.cleanFile
    ? `/files/saved/${S.p.id}/${s.id}?clean=1&t=${lr.updatedAt || Date.now()}`
    : (waiting && lr.prepared ? preparedUrl : '');
  const info = logoStatusInfo(lr);
  const badge = st === 'approved' ? '<span class="badge ok">đã lưu ảnh sạch</span>'
    : `<span class="badge ${info.cls}" data-tip="${esc(logoText(lr.error))}">${info.text}</span>`;
  const live = LOGO_LIVE_STATUS[st] || info.text;
  const previewSrc = S.preview.get(s.id) || '';
  const approved = st === 'approved';
  const canChoose = waiting && cleanReady;
  const busy = st === 'preparing' || st === 'downloading' || st === 'queued' || st === 'retrying';
  const quota = st === 'quota_blocked';
  // Dùng CHUNG .rc-act/.tb với ô kết quả Bước 1-3: đúng 2 nút “Làm lại” + “Chọn” trên cùng một hàng.
  const redoDisabled = busy || approved
    ? ` disabled title="${approved ? 'Cảnh này đã có ảnh sạch được chọn' : 'Đang xóa logo, đợi xong đã'}"`
    : ' data-tip="Làm lại: tạo lại ảnh sạch cho cảnh này"';
  const chooseDisabled = canChoose
    ? ' aria-pressed="false" data-tip="Chọn ảnh sạch này để hoàn tất cảnh" aria-label="Chọn ảnh sạch"'
    : ' disabled title="Ảnh sạch chưa sẵn sàng"';
  const redoBtn = quota
    ? (gmailReady(s.id)
      ? `<button class="tb" data-act="logoresume" data-sid="${s.id}" data-tip="Tạo lại đúng ảnh này bằng Gmail mới; ảnh đã bấm Chọn giữ nguyên">${I.redo}<span>Tiếp tục</span></button>`
      : `<button class="tb" data-act="gmailchange" data-sid="${s.id}" data-tip="Mở Firefly để đăng nhập Gmail khác rồi tiếp tục">${I.redo}<span>Đổi Gmail</span></button>`)
    : `<button class="tb" data-act="logoretry" data-sid="${s.id}"${redoDisabled}>${I.redo}<span>Làm lại</span></button>`;
  const chooseBtn = approved
    ? `<button class="tb ok on" aria-pressed="true" data-tip="Đã chọn ảnh sạch của cảnh này" aria-label="Đã chọn ảnh sạch">${I.checkFill}<span>Đã chọn</span></button>`
    : local
      ? `<button class="tb ok" data-act="logook" data-sid="${s.id}"${canChoose ? ' aria-pressed="false" data-tip="Chọn ảnh sạch này để lưu vào anhdaxoalogo" aria-label="Chọn ảnh sạch"' : ' disabled title="Ảnh sạch chưa sẵn sàng"'}>${I.circle}<span>Chọn</span></button>`
      : `<button class="tb ok" data-act="logook" data-sid="${s.id}"${chooseDisabled}>${I.circle}<span>Chọn</span></button>`;
  const actions = `<div class="rc-act clean-act">${redoBtn}${chooseBtn}</div>`;
  // Thao tác hiếm dùng nằm ở chân ô engine đang chiếu, giống kiểu “Mở Flow / Thử lại lượt” của Bước 3.
  const extra = st === 'waiting_ok'
    ? local
      ? `<button class="tb extra" data-act="localopen" data-tip="Mở cửa sổ Local để xem tiến trình">Xem Local</button><button class="tb extra" data-act="logoskip" data-sid="${s.id}" data-tip="Giữ lại ảnh có logo, không xóa nữa">Bỏ qua</button>`
      : `<button class="tb extra" data-act="fireflyreveal" data-tip="Mở cửa sổ Firefly để kiểm tra ảnh">Xem Firefly</button><button class="tb extra" data-act="logoskip" data-sid="${s.id}" data-tip="Giữ lại ảnh có logo, không xóa nữa">Bỏ qua</button>`
    : approved ? `<button class="tb extra" data-act="openclean" data-sid="${s.id}" data-tip="Mở ảnh sạch đã lưu">Xem sạch</button>` : '';
  // Tiến trình nằm trong ô Firefly: chỉ hiện 1 bước mới nhất, đổi theo thời gian thực.
  const lastPhase = (lr.phases || []).slice(-1)[0];
  const phase = lastPhase
    ? `<div class="phase"><span>${esc(logoText(lastPhase.note))}</span><time>${esc(new Date(lastPhase.at || 0).toLocaleTimeString('vi-VN', { hour12: false }))}</time></div>`
    : '<div class="hint">Chưa có thao tác nào được ghi lại.</div>';
  return `<div class="scene logoscene" data-sid="${s.id}">
    <div class="meta"><b>Ảnh ${String(+(s.order || i + 1)).padStart(2, '0')}${s.label ? ' · ' + esc(s.label) : ''}</b>${badge}<span class="grow"></span>${busy || st === 'stopped' ? stopBtnHtml({ size: 'sm', stage: 4, sceneId: s.id, state: st === 'stopped' && !busy ? 'resume' : 'stop' }) : ''}<button class="btn sm xs danger" data-act="rmscene" data-sid="${s.id}" data-tip="Bỏ cảnh này" aria-label="Bỏ cảnh này">${I.trash}<span>Xóa</span></button></div>
    <div class="logosplit">
      <div class="logocell">
        <div class="logocell-lab">Ảnh gốc <span>chưa xóa logo</span></div>
        <img src="${src}" data-zoom="${src}" alt="Ảnh gốc ${esc(s.label || i + 1)} ở Bước 4">
      </div>
      <div class="logocell firefly${local ? ' local' : ''}">
        <div class="logocell-lab">${engineName} <span class="chip livechip${S.liveDot?.has(s.id) ? ' on' : ''}" data-live-chip="${s.id}" title="${local ? 'Chấm xanh nhấp nháy: cửa sổ Local đang chiếu thật' : 'Chấm xanh nhấp nháy: Firefly đang chiếu thật'}">chiếu trực tiếp</span></div>
        <img class="firefly-shot" data-preview-sid="${s.id}"${previewSrc ? ` src="${previewSrc}" data-zoom="${previewSrc}"` : ''} alt="${engineName} của ảnh ${esc(s.label || i + 1)}">
        <div class="logocell-foot"><span class="badge warn" data-live-status="${s.id}">${live}</span><span class="grow"></span>${extra}</div>
        <div class="phaselist" data-phase-sid="${s.id}">${phase}</div>
      </div>
      <div class="logocell clean${approved ? ' chosen' : ''}">
        <div class="logocell-lab">Ảnh đã xóa logo</div>
        <div class="clean-wrap">
          <img data-clean-sid="${s.id}"${cleanSrc ? ` src="${cleanSrc}" data-zoom="${cleanSrc}"` : ''} alt="Ảnh đã xóa logo của ảnh ${esc(s.label || i + 1)}">
          ${approved ? `<span class="tag">${I.check}Đã chọn</span>` : waiting && cleanSrc ? '<span class="tag">xem trước · bấm Chọn để tải về</span>' : ''}
        </div>
        ${actions}
      </div>
    </div>
  </div>`;
}

// Chụp tab Firefly đang chạy (không bật cửa sổ, không đụng lượt Flow) rồi chiếu vào ô phải.
// Ảnh được cache trong S.preview nên morph() của SSE không làm mất khung hình.
let fireflyPreviewTimer = null;
// Chấm tròn NGAY TRONG chữ “chiếu trực tiếp”: xanh nhấp nháy đúng lúc đang chiếu, xám khi dừng/chờ.
// Không thêm chấm ở góc ô như bản trước.
function setLiveDot(id, on) {
  if (on) S.liveDot.add(id); else S.liveDot.delete(id);
  const el = document.querySelector(`[data-live-chip="${id}"]`);
  if (el) el.classList.toggle('on', on);
}
// Giải mã khung mới TRƯỚC khi thay src: ảnh cũ đứng yên tới khi có ảnh mới sẵn sàng → không nháy đen, không giật.
const previewPainting = new Set();
const preparedRetry = new Map(); // cảnh → { at, n }: thử lại ảnh xem trước bị hỏng, có giới hạn
async function paintPreview(sid, el, data) {
  if (previewPainting.has(sid) || el.getAttribute('src') === data) return;
  previewPainting.add(sid);
  try {
    const im = new Image();
    im.src = data;
    try { await im.decode(); } catch (_) {}
    if (el.isConnected && el.getAttribute('src') !== data) { el.setAttribute('src', data); el.dataset.zoom = data; }
  } finally { previewPainting.delete(sid); }
}
async function patchFireflyPreviews() {
  if (S.stage !== 4 || !S.p) return;
  // “queued” cũng nằm trong vòng chiếu: tab Firefly vừa tạo là đã có khung, không đợi đến lúc đang xử lý.
  const scenes = (S.p.s3?.scenes || []).filter((s) => ['queued', 'retrying', 'preparing', 'downloading', 'waiting_ok', 'quota_blocked'].includes(s.logoRemoval?.status || ''));
  const active = new Set();
  for (const s of scenes) {
    // Engine đã báo xong mà người dùng CHƯA bấm Chọn: đóng băng khung hình cuối,
    // không chụp lại nữa để ô chiếu không bật lên tắt xuống / nháy liên tục.
    if (s.logoRemoval?.status === 'waiting_ok' && S.preview.has(s.id)) { setLiveDot(s.id, false); continue; }
    const local = s.logoRemoval?.engine === 'local' || (!s.logoRemoval?.engine && logoMode() === 'local');
    // Local: mỗi dự án 1 cửa sổ Chrome riêng -> chỉ chiếu đúng cảnh đang chạy của dự án này (không chiếu cảnh xếp hàng).
    if (local) {
      const activeIds = (S.localStatus?.active || []).filter((x) => x.projectId === S.p.id).map((x) => x.sceneId);
      const firstActive = activeIds[0];
      const st = s.logoRemoval?.status || '';
      const isActive = firstActive ? (s.id === firstActive) : ((st === 'preparing' || st === 'downloading') && !activeIds.length);
      if (!isActive) { setLiveDot(s.id, false); continue; }
    }
    const apiUrl = local ? '/api/local-logo/preview' : '/api/firefly/preview';
    let out;
    try { out = await api('GET', `${apiUrl}?projectId=${encodeURIComponent(S.p.id)}&sceneId=${encodeURIComponent(s.id)}`); } catch (_) { setLiveDot(s.id, false); continue; }
    if (!out?.ok || !out.data) { setLiveDot(s.id, false); continue; }
    const el = document.querySelector(`[data-preview-sid="${s.id}"]`);
    if (!el) { setLiveDot(s.id, false); continue; }
    active.add(s.id);
    S.preview.set(s.id, out.data);
    await paintPreview(s.id, el, out.data);
    setLiveDot(s.id, true);
  }
  // Ảnh đã xong nhưng ô “Ảnh đã xóa logo” chưa kịp tải (file tạm/RAM bị dọn): thử lại
  // với cache-buster mới cho tới khi ảnh hiện, không cần bấm Chọn lại hay làm lại Firefly.
  for (const s of scenes) {
    const lr = s.logoRemoval || {};
    if (lr.status !== 'waiting_ok' || !lr.prepared || lr.cleanFile) continue;
    const el = document.querySelector(`[data-clean-sid="${s.id}"]`);
    if (!el) continue;
    if (el.naturalWidth > 0) { preparedRetry.delete(s.id); continue; }
    if (!el.complete || Date.now() - (preparedRetry.get(s.id)?.at || 0) < 1500) continue;
    const n = preparedRetry.get(s.id)?.n || 0;
    if (n >= 8) continue;
    preparedRetry.set(s.id, { at: Date.now(), n: n + 1 });
    const prepUrl = lr.engine === 'local' ? '/api/local-logo/prepared' : '/api/firefly/prepared';
    const src = `${prepUrl}?projectId=${encodeURIComponent(S.p.id)}&sceneId=${encodeURIComponent(s.id)}&t=${Date.now()}`;
    if (el.getAttribute('src') !== src) el.setAttribute('src', src);
  }
  for (const id of [...S.liveDot]) if (!active.has(id)) setLiveDot(id, false);
}
function startFireflyPreview() {
  if (fireflyPreviewTimer) return;
  // Server giờ trả khung mới nhất từ CDP screencast (không chụp lại), nên poll 200ms/lần
  // để ô chiếu mượt hơn hẳn; khung nào chưa đổi thì server trả ngay khung đang có.
  fireflyPreviewTimer = setInterval(() => { patchFireflyPreviews().catch(() => {}); }, 200);
}
// Cập nhật chip mô hình / hàng đợi của Local mỗi giây khi đang mở Bước 4 chế độ Local.
let localStatusTimer = null;
let localStatusBusy = false;
function startLocalStatusPoll() {
  if (localStatusTimer) return;
  localStatusTimer = setInterval(async () => {
    if (localStatusBusy || !S.p || S.stage !== 4 || logoMode() !== 'local' || S.socialTab) return;
    localStatusBusy = true;
    try {
      const st = await api('GET', `/api/local-logo/state?projectId=${encodeURIComponent(S.p.id)}`);
      S.localStatus = { model: st.model || {}, active: Array.isArray(st.active) ? st.active : [], queued: st.queued || 0 };
      syncLocalChips();
    } catch (_) {}
    finally { localStatusBusy = false; }
  }, 1000);
}
function logoResultsHtml(p) {
  const scenes = p.s3.scenes || [];
  const on = !!S.cfg?.removeLogoEnabled;
  let h = `<div class="rhead"><span class="grow"></span><button class="btn sm" data-act="openlogoout" data-tip="Mở thư mục ảnh đã xóa logo (anhdaxoalogo)">${I.folder} Thư mục ảnh đã xóa logo</button></div>`;
  // Kết quả gửi Telegram: trước đây không hiện ở đâu, người dùng tưởng đã gửi dù thất bại.
  if (p.telegramSentDay) {
    const at = p.telegramSentAt ? ` lúc ${new Date(p.telegramSentAt).toLocaleString('vi-VN')}` : '';
    h += `<div class="banner" style="margin:10px 0;border-radius:8px"><span>Đã gửi toàn bộ ảnh trong <code>anhdaxoalogo</code> lên Telegram ngày <b>${esc(p.telegramSentDay)}</b>${at}.</span></div>`;
  } else if (p.telegramError) {
    h += `<div class="banner quota" style="margin:10px 0;border-radius:8px"><span><b>Gửi Telegram thất bại:</b> ${esc(p.telegramError)} — ảnh vẫn còn trong thư mục <code>anhdaxoalogo</code>, bạn có thể gửi lại bằng tay.</span></div>`;
  }
  if (!p.cleaned) h += `<div class="banner" style="margin:10px 0;border-radius:8px">Bước 3 chưa dọn xong. Về Bước 3 bấm “Tải hết ảnh về &amp; Dọn dẹp” rồi tool mới bắt đầu Bước 4. <button class="btn sm" data-act="goto" data-stage="3">Về Bước 3</button></div>`;
  if (!on) h += `<div class="banner" style="margin:10px 0;border-radius:8px">Bước 4 đang TẮT. Bấm nút “Xóa logo Firefly” hoặc “Xóa logo Local” trên thanh công cụ để bật; không cần vào Cài đặt.</div>`;
  const quotaIndex = scenes.findIndex((s) => s.logoRemoval?.status === 'quota_blocked');
  const quotaScene = scenes[quotaIndex];
  const quotaNo = +(quotaScene?.order || quotaIndex + 1);
  const quotaKey = quotaScene
    ? `${quotaScene.id}:${quotaScene.logoRemoval.updatedAt || ''}`
    : (S.flow?.fireflyQuotaPaused?.at ? `flow:${S.flow.fireflyQuotaPaused.at}` : '');
  const closeQuota = `<button class="tclose" data-act="dismissquota" data-key="${esc(quotaKey)}" aria-label="Tắt thông báo" data-tip="Tắt">×</button>`;
  if (logoMode() !== 'local') {
    if (quotaScene && quotaKey && !S.quotaHidden.has(quotaKey)) h += `<div class="banner quota" style="margin:10px 0;border-radius:8px"><span>Firefly hết ${+(S.flow?.fireflyDaily?.limit || 3)} lượt/ngày tại <b>${esc(quotaScene.label || `Cảnh ${quotaIndex + 1}`)}</b> (ảnh ${String(quotaNo).padStart(2, '0')}). Đổi Gmail rồi bấm “Tiếp tục” — làm lại đúng ảnh này; ảnh đã bấm Chọn giữ nguyên.</span>${closeQuota}</div>`;
    else if (!quotaScene && S.flow?.fireflyQuotaPaused && quotaKey && !S.quotaHidden.has(quotaKey)) h += `<div class="banner quota" style="margin:10px 0;border-radius:8px"><span>Firefly hết ${+(S.flow?.fireflyDaily?.limit || 3)} lượt/ngày. Đổi Gmail rồi bấm “Tiếp tục” để làm lại ảnh chưa Chọn.</span>${closeQuota}</div>`;
    // Bấm “Kết nối” mà phát hiện Gmail đã hết lượt (dù tool chưa chạy ảnh) thì hiện ngay banner.
    const liveKey = S.fireflyQuota?.quota ? `live:${S.fireflyQuota.checkedAt || 0}` : '';
    if (liveKey && !S.quotaHidden.has(liveKey)) h += `<div class="banner quota" style="margin:10px 0;border-radius:8px"><span>Gmail này hôm nay đã hết ${+(S.flow?.fireflyDaily?.limit || 3)} lượt free. Đổi Gmail rồi bấm “Tiếp tục” — làm lại đúng ảnh chưa bấm Chọn; ảnh đã Chọn giữ nguyên.</span><button class="tclose" data-act="dismissquota" data-key="${esc(liveKey)}" aria-label="Tắt thông báo" data-tip="Tắt">×</button></div>`;
  }
  h += scenes.map(logoSceneHtml).join('') || `<div class="drop" data-act="goto" data-stage="3" role="button" tabindex="0">Chưa có cảnh nào. Về Bước 3 thêm ảnh cảnh người thật.</div>`;
  return h;
}

const runSig = (r) => [r.note, r.inputNote, r.id, r.status, r.images.map((i) => i.file).join(), r.chosen, r.error, r.errorCode, r.abuseReopens, !!S.flow.paused, S.dismissed.has(r.id), r.rerunOf, r.upgrading, JSON.stringify(r.upgradeProgress || null), r.upgradeError];
function resultsSig(p) {
  if (S.stage === 4) return JSON.stringify(['step4', !!S.cfg?.removeLogoEnabled, logoMode(), !!p.cleaned, p.telegramSentDay || '', p.telegramError || '', [...S.quotaHidden].join(','), S.fireflyQuota?.quota ? (S.fireflyQuota.checkedAt || 0) : '', p.s3.scenes.map((s) => [s.id, s.label, s.chosen?.status, s.logoRemoval])]);
  if (S.stage === 3) return JSON.stringify([!!p.cleaned, p.s3.scenes.map((s) => [s.id, s.file, s.label, s.chosen, s.runs.slice(0, 6).map(runSig)])]);
  const st = p[PK[S.stage]];
  return JSON.stringify([st.approved, st.hq, p.s1.approved, st.runs.slice(0, 6).map(runSig)]);
}
function patchProgress() {
  const p = S.p; const runs = S.stage === 3 ? p.s3.scenes.flatMap((s) => s.runs) : S.stage === 4 ? [] : p[PK[S.stage]].runs;
  for (const r of runs) {
    if (r.status !== 'running') continue;
    const root = document.querySelector('.run[data-run="' + r.id + '"]'); if (!root) continue;
    root.querySelectorAll('.rc.ph').forEach((el) => { const v = r.tiles?.[+el.dataset.i]; const t = el.querySelector('.phpct'); if (t) t.textContent = (v ?? 0) + '%'; });
    const b = root.querySelector('[data-prog]'); if (b) b.textContent = r.note || ('đang tạo · ' + (r.progress || 0) + '%');
  }
}
function renderResults() {
  const p = S.p; const pane = $('#resPane'); if (!pane) return;
  const key = p.id + ':' + S.stage + ':' + resultsSig(p);
  if (pane.dataset.key === key) { patchProgress(); return; }
  pane.dataset.key = key;
  const top = pane.scrollTop; let h = '';
  if (S.stage === 1 || S.stage === 2) {
    const k = PK[S.stage]; const st = p[k]; const ap = st.approved;
    h += `<div class="rhead"><h3>Kết quả bước ${S.stage}</h3><span class="hint">Mỗi ảnh có nút <b>Xem</b> (phóng to) · <b>Làm lại</b> (tạo thêm ảnh giống ảnh đó) · <b>Chọn</b></span></div>`;
    // Khung "Ảnh đang dùng" LUÔN có mặt và cao cố định (chưa chọn thì là khung trống cùng cỡ): chọn / bỏ chọn
    // không làm các ảnh bên dưới bị đẩy lên xuống.
    if (!ap) {
      h += `<div class="approved none"><div class="aimg" aria-hidden="true"></div><div class="atxt"><b>Chưa chọn ảnh nào</b><div class="hint">Bấm <b>Chọn</b> dưới ảnh bạn ưng nhất. Ảnh được chọn sẽ dùng cho bước ${S.stage + 1}.</div></div><button class="btn sm" disabled data-tip="Chọn một ảnh trước, rồi mới sang bước tiếp">Sang bước ${S.stage + 1} →</button></div>`;
    } else {
      const hq = st.hq, busy = hq?.status === 'loading', failed = hq?.status === 'error';
      const manual = hq?.status === 'manual';
      const hqBadge = manual ? '<span class="badge warn">Tự động đang tắt</span> <button class="btn sm" data-act="retryhq" data-tip="Tải bản 2K của ảnh đang chọn về thư mục ngay">Tải 2K ngay</button>' : busy ? '<span class="badge warn">Đang tải ảnh 2K về thư mục…</span>' : hq?.status === 'done' ? '<span class="badge ok">Đã có bản 2K nét</span>' : failed ? '<span class="badge err">Chưa có bản 2K</span>' + (hq.code === 'cropped' ? '' : ' <button class="btn sm" data-act="retryhq" data-tip="Thử lấy lại bản 2K nét">Thử lại</button>') : '';
      const note = manual ? 'Tự động đang tắt: bạn tự tải ảnh 2K bằng tay. Bật lại “Tự động” ở góc trên thì tool sẽ tải ảnh này về thư mục và làm tiếp.'
        : busy ? 'Đang vào Flow tải ảnh 2K về thư mục dự án (khoảng 15–20 giây). Xong sẽ tự chuyển sang bước ' + (S.stage + 1) + '.'
        : failed ? `<span style="color:var(--err)">${esc(hq.error)}</span>`
        : hq?.status === 'done' ? 'Ảnh 2K đã nằm trong thư mục dự án. Cắt sát lại nếu cần rồi sang bước ' + (S.stage + 1) + '.' : `Cắt sát lại nếu cần rồi sang bước ${S.stage + 1}.`;
      // chưa có 2K thì nút sang bước nói rõ "ảnh 1K", không để người dùng đi tiếp mà không biết
      const useMine = (manual || failed) && hq?.code !== 'cropped' ? `<button class="btn sm" data-act="usemine" data-tip="Chọn file ảnh 2K bạn đã tự tải từ Flow. Tool dùng ảnh đó cho bước sau">Dùng ảnh 2K tôi tải</button>` : '';
      const nextBtn = useMine + ((busy || failed)
        ? `<button class="btn sm" disabled data-tip="${busy ? 'Đang tải ảnh 2K, xong nút này mới sáng lên' : 'Chưa tải được ảnh 2K. Bấm “Thử lại” ở bên cạnh.'}">Sang bước ${S.stage + 1} →</button>`
        : `<button class="btn primary sm" data-act="goto" data-stage="${S.stage + 1}" data-tip="Chuyển sang bước kế tiếp với ảnh đã chọn">Sang bước ${S.stage + 1} →</button>`);
      h += `<div class="approved"><img src="${imgUrl(ap)}" data-zoom="${imgUrl(ap)}" alt="Ảnh đã chọn"><div class="atxt"><b>Ảnh đang dùng cho bước sau</b> ${hqBadge}<div class="hint" ${failed ? `data-tip="${esc(hq.error)}"` : ''}>${note}</div></div>${btnCrop(S.stage === 1 ? 's1ap' : 's2ap', ap, undefined, busy)}${nextBtn}</div>`;
    }
    h += runsHtml(st.runs, { stage: S.stage });
  } else if (S.stage === 4) {
    h += logoResultsHtml(p);
  } else {
    // Tính trạng thái các cảnh đã chọn. Bước 3 chỉ có ảnh/2K — không có nút hay banner xóa logo.
    const allSaved = p.s3.scenes.length > 0 && p.s3.scenes.every((s) => s.chosen?.status === 'saved');
    const finishArea = allSaved ? (p.cleaned
      ? '<span class="badge ok">Đã tải hết ảnh 2K, thư mục chỉ còn ảnh đã chọn</span>'
      : '<button class="btn sm primary" data-act="cleanall" data-tip="Xóa thư mục _tam của các dự án đã xong Bước 3, chỉ giữ ảnh 2K đã chọn">📥 Tải hết ảnh về & Dọn dẹp</button>') : '';
    h += `<div class="rhead"><h3>Các cảnh người thật (${p.s3.scenes.length})</h3><button class="btn sm" data-act="addimg" data-group="scene" data-tip="Thêm ảnh cảnh người thật (chọn được nhiều ảnh một lúc)">${I.plus} Thêm cảnh</button>${p.s3.scenes.length ? `<button class="btn sm danger" data-act="rmscenesall" data-tip="Xóa hết tất cả cảnh người thật của Bước 3">Xóa tất cảnh</button>` : ''}<span class="hint">Kéo thả nhiều ảnh vào đây hoặc dán Ctrl+V</span>${finishArea}</div>`;
    h += p.s3.scenes.map(sceneHtml).join('') || `<div class="drop" data-act="addimg" data-group="scene" data-tip="Bấm để chọn ảnh, hoặc kéo thả / dán Ctrl+V" role="button" tabindex="0">Chưa có cảnh nào. Bấm hoặc kéo ảnh cảnh người thật vào đây (chọn được nhiều ảnh một lúc).</div>`;
  }
  // Cùng sản phẩm + cùng bước: chỉ cập nhật phần thay đổi (ảnh không tải lại, không nhấp nháy, giữ nguyên vị trí cuộn).
  // Đổi sản phẩm / đổi bước: vẽ mới và cuộn lên đầu.
  const ctxKey = p.id + ':' + S.stage;
  if (pane.dataset.ctx !== ctxKey) { pane.innerHTML = h; pane.scrollTop = 0; pane.dataset.ctx = ctxKey; }
  else { morph(pane, h); pane.scrollTop = top; }
}

// Cập nhật DOM theo HTML mới mà KHÔNG tạo lại những phần không đổi: ảnh không tải lại, nút giữ nguyên focus,
// vị trí cuộn không đổi => không bị nhấp nháy hay nhảy khi bấm.
function morph(root, html) {
  const next = document.createElement(root.tagName);
  next.innerHTML = html;
  patchChildren(root, next);
}
function patchChildren(a, b) {
  const aKids = [...a.childNodes], bKids = [...b.childNodes];
  for (let i = 0; i < bKids.length; i++) {
    const x = aKids[i], y = bKids[i];
    if (!x) a.appendChild(y); else patchNode(a, x, y);
  }
  for (let i = aKids.length - 1; i >= bKids.length; i--) a.removeChild(aKids[i]);
}
function patchNode(parent, x, y) {
  if (x.nodeType !== y.nodeType || x.nodeName !== y.nodeName) { parent.replaceChild(y, x); return; }
  if (x.nodeType !== 1) { if (x.nodeValue !== y.nodeValue) x.nodeValue = y.nodeValue; return; }
  // Checkbox: trạng thái tick là PROPERTY, không nằm trong attribute → phải đồng bộ riêng,
  // nếu không ô chọn dự án có thể hiện tick sai sau khi xóa/chọn tất cả.
  const isCb = (n) => n.nodeName === 'INPUT' && n.type === 'checkbox';
  if (isCb(x) && isCb(y) && x.checked !== y.checked) x.checked = y.checked;
  if (x.isEqualNode(y)) return;
  for (const at of [...x.attributes]) if (!y.hasAttribute(at.name)) x.removeAttribute(at.name);
  for (const at of [...y.attributes]) if (x.getAttribute(at.name) !== at.value) x.setAttribute(at.name, at.value);
  patchChildren(x, y);
}
document.addEventListener('toggle', (e) => { const d = e.target; if (d.matches?.('details.old')) { d.open ? S.open.add(d.dataset.key) : S.open.delete(d.dataset.key); } }, true);

// ---------- hành động (ủy quyền sự kiện) ----------
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) { const z = e.target.closest('[data-zoom]'); if (z) openLightbox(z); return; }
  e.stopPropagation();
  // Ghi lại đúng những nút mà act() sẽ khoá (nút vừa bấm + cùng loại/cùng cảnh), để cuối cùng
  // chỉ mở lại chúng — không mở nhầm nút đang bị khoá có chủ đích (ví dụ "Làm lại" của cảnh đã xong).
  const lockedNow = [];
  const actName = b.dataset.act;
  if (REDO_ACTS.includes(actName)) {
    lockedNow.push(b);
    if (b.dataset.sid) document.querySelectorAll(`[data-act="${actName}"][data-sid="${b.dataset.sid}"]`).forEach((x) => lockedNow.push(x));
  }
  try { await act(b); } catch (er) { fail(er); }
  finally {
    // Lỗi mạng/dịch prompt hay chạy xong: mở lại nút để bấm tiếp được, không kẹt nút vĩnh viễn.
    // Server vẫn chặn lượt trùng (409) nên mở lại không tạo thêm lượt.
    for (const x of lockedNow) x.disabled = false;
  }
});

// Sau khi dọn xong Bước 3, server đã mở/mở lại Bước 4: chuyển giao diện theo.
async function showStep4IfReady() {
  if (!S.cfg?.removeLogoEnabled) return false; // đang TẮT thì không hiện Bước 4 dù server đã mở
  try {
    const fresh = await api('GET', `/api/projects/${S.p.id}`);
    if (fresh?.id === S.id && fresh.stage === 4) {
      S.p = fresh; S.stage = 4; S.socialTab = false; S.lastGo = fresh.autoGo?.at;
      renderMain(); return true;
    }
  } catch (_) {}
  return false;
}

// Các nút chạy/làm lại: khoá ngay khi bấm (kể cả các nút giống hệt trong cùng thẻ) để bấm
// liên tiếp 2-3 lần chỉ tạo đúng MỘT lượt — server cũng từ chối lượt trùng tương ứng.
const REDO_ACTS = ['rerun', 'logoretry', 'logoresume', 'logoall', 'retryrun', 'retry2k', 'retryhq', 'run', 'runscene'];
async function act(b) {
  const p = S.p; const a = b.dataset.act; const g = b.dataset.group; const f = b.dataset.file;
  if (REDO_ACTS.includes(a)) {
    b.disabled = true;
    if (b.dataset.sid) document.querySelectorAll(`[data-act="${a}"][data-sid="${b.dataset.sid}"]`).forEach((x) => { x.disabled = true; });
  }
  if (a === 'usemine') return pickFiles(false, async ([f]) => {
    if (!f) return;
    await api('POST', `/api/projects/${p.id}/manual-hq?stage=${S.stage}`, undefined, await normalizedBlob(f));
    toast('Đã nhận ảnh 2K của bạn. Dùng ảnh này cho bước sau.', 'ok');
  });
  if (a === 'finish') {
    if (!confirm('Tải hết ảnh Bước 3 về xong rồi? Tool sẽ xóa VĨNH VIỄN thư mục _tam, chỉ giữ ảnh 2K đã chọn.')) return;
    await api('POST', `/api/projects/${p.id}/finish`);
    toast('Đã tải/dọn xong Bước 3.', 'ok');
    return showStep4IfReady();
  }
  if (a === 'cleanall') {
    if (!confirm('Tải hết ảnh Bước 3 về xong rồi? Tool sẽ xóa VĨNH VIỄN thư mục _tam của các dự án đã xong Bước 3, chỉ giữ ảnh 2K đã chọn.')) return;
    const r = await api('POST', '/api/projects/clean-all');
    toast(`Đã tải/dọn xong ${r.cleaned} dự án.${r.skipped?.length ? ` Bỏ qua ${r.skipped.length} dự án đang chạy: ${r.skipped.join(', ')}.` : ''}`, 'ok');
    return showStep4IfReady();
  }
  if (a === 'dismisspause') { S.hidePause = S.flow.paused?.at; return refreshFlow(); }
  if (a === 'dismissquota') { S.quotaHidden.add(b.dataset.key); refresh(); return; }
  if (a === 'dismisserr') { S.dismissed.add(b.dataset.run); refresh(); return void api('DELETE', `/api/projects/${p.id}/runs/${b.dataset.run}`).catch(() => {}); }
  if (a === 'revealflow') { const st = +b.dataset.stage || null; return void await api('POST', '/api/flow/reveal', p && st ? { projectId: p.id, stage: st, sceneId: b.dataset.sid } : {}); }
  if (a === 'resume') { await api('POST', '/api/flow/resume'); return refreshFlow(); }
  if (a === 'clearqueue') { const r = await api('POST', '/api/flow/clear-queue'); toast(`Đã hủy ${r.cleared} lượt đang chờ.`, 'ok'); return refreshFlow(); }
  if (a === 'retry2k') {
    await api('POST', `/api/projects/${p.id}/upgrade-run`, { stage: +b.dataset.stage, runId: b.dataset.run, sceneId: b.dataset.sid });
    return toast('Đang thử lấy lại bản 2K cho các ảnh còn thiếu…', 'ok');
  }
  if (a === 'retryrun') {
    const r = await api('POST', `/api/projects/${p.id}/retry-run`, { stage: +b.dataset.stage, runId: b.dataset.run, sceneId: b.dataset.sid });
    $('#resPane')?.scrollTo({ top: 0, behavior: 'smooth' });
    return toast('Đã đưa lượt thử lại vào hàng đợi. Lượt lỗi cũ vẫn được giữ lại.', 'ok');
  }
  const p0 = S.p; if (!p0 && a !== 'goto') return;
  if (a === 'retryhq') return api('POST', `/api/projects/${p.id}/retry-hq`, { stage: S.stage });
  if (a === 'goto') {
    const to = +b.dataset.stage;
    if (to === 0) { clearSaveTimer(true); S.socialTab = true; return renderMain(); }
    if (to === 4 && !S.cfg?.removeLogoEnabled) return; // tab Bước 4 đang ẩn
    if (to === 1 && !step0Done(S.p)) { toast('Chưa mở: hoàn tất Bước 0 rồi mới sang Bước 1.', 'warn'); return; }
    clearSaveTimer(true);
    // Chuyển sang Bước 1 (hoặc bước khác) => dọn thư mục tạm _tamanhgoc.
    if (to >= 1) { api('POST', `/api/projects/${p.id}/social/cleanup`).catch(() => {}); }
    S.p = await api('PATCH', `/api/projects/${p.id}`, { stage: to }); S.stage = to; S.socialTab = false; return renderMain();
  }
  if (a === 'openout') return api('POST', `/api/projects/${p.id}/open-output`);
  if (S.stage === 4 && ['retranslate', 'run', 'retryhq'].includes(a)) return; // Bước 4 không gửi lượt lên Flow
  if (a === 'retranslate') { tr[PK[S.stage]].manual = false; return doTranslate(PK[S.stage]); }
  if (a === 'run') { const k = PK[S.stage]; await ensureTranslated(k); const r = await api('POST', `/api/projects/${p.id}/run`, { stage: S.stage }); if (S.stage !== 3) $('#resPane')?.scrollTo({ top: 0, behavior: 'smooth' }); return toast(`Đã đưa ${r.queued} lượt vào hàng đợi.`, 'ok'); }
  if (a === 'runscene') { await ensureTranslated('s3'); await api('POST', `/api/projects/${p.id}/run`, { stage: 3, sceneIds: [b.dataset.sid] }); return toast('Đã đưa cảnh vào hàng đợi.', 'ok'); }
  if (a === 'toggleMultiPick') {
    const sid = b.dataset.sid;
    const on = b.dataset.on === '1';
    await api('POST', `/api/projects/${p.id}/scenes/${sid}/multipick`, { on });
    return;
  }
  if (a === 'unapprove') {
    const c = b.closest('.rc');
    const r = await api('POST', `/api/projects/${p.id}/unapprove`, { stage: +c.dataset.stage, sceneId: c.dataset.sid, runId: c.dataset.run, imageId: c.dataset.img });
    return toast(r.keptFile ? 'Đã bỏ chọn. Ảnh 2K đã lưu trước đó vẫn còn trong thư mục kết quả.' : 'Đã bỏ chọn.', 'ok');
  }
  if (a === 'approve' || a === 'rerun') {
    const c = b.closest('.rc'); const body = { stage: +c.dataset.stage, runId: c.dataset.run, imageId: c.dataset.img, sceneId: c.dataset.sid };
    if (a === 'rerun') { await api('POST', `/api/projects/${p.id}/rerun`, body); $('#resPane')?.scrollTo({ top: 0, behavior: 'smooth' }); return toast('Đang chạy lại từ ảnh này trong Flow…', 'ok'); }
    await api('POST', `/api/projects/${p.id}/approve`, body);
    return toast(body.stage === 3 ? 'Đã chọn — đang lưu ảnh 2K vào thư mục.' : 'Đã chọn ảnh.', 'ok');
  }
  if (a === 'rm') {
    if (g === 's1in') await api('PATCH', `/api/projects/${p.id}`, { s1: { inputs: p.s1.inputs.filter((x) => x !== f) } });
    if (g === 's2ex') await api('PATCH', `/api/projects/${p.id}`, { s2: { extras: p.s2.extras.filter((x) => x !== f) } });
    if (g === 's3ex') await api('PATCH', `/api/projects/${p.id}`, { s3: { extras: (p.s3.extras || []).filter((x) => x !== f) } });
    return;
  }
  if (a === 'rmscenesall') {
    const n = (p.s3?.scenes || []).length;
    if (!n) return;
    if (!confirm(`Xóa tất cả ${n} cảnh người thật của Bước 3?\n\nẢnh cảnh sẽ bị xóa khỏi dự án. Ảnh đã chọn/tải 2K của các cảnh cũng bị bỏ theo cảnh.`)) return;
    const r = await api('DELETE', `/api/projects/${p.id}/scenes`);
    S.p = await api('GET', `/api/projects/${p.id}`).catch(() => S.p);
    toast(`Đã xóa tất cả ${r.removed ?? n} cảnh thật.`, 'ok');
    return refresh();
  }
  if (a === 'rmscene') {
    const sid = b.dataset.sid;
    return api('DELETE', `/api/projects/${p.id}/scenes/${sid}`);
  }
  if (a === 'retrysave') return api('POST', `/api/projects/${p.id}/retry-save`, { sceneId: b.dataset.sid });
  if (a === 'opensaved') { const sid = b.dataset.sid; return openLightboxList([`/files/saved/${p.id}/${sid}?t=${Date.now()}`], 0); }
  if (a === 'openclean') { const sid = b.dataset.sid; return openLightboxList([`/files/saved/${p.id}/${sid}?clean=1&t=${Date.now()}`], 0); }
  if (a === 'logook') return api('POST', `/api/projects/${p.id}/logo-remove/ok`, { sceneId: b.dataset.sid });
  if (a === 'logoretry') return api('POST', `/api/projects/${p.id}/logo-remove/retry`, { sceneId: b.dataset.sid });
  if (a === 'logoskip') { if (!confirm('Bỏ qua xóa logo cho cảnh này? Ảnh gốc có logo sẽ được giữ lại để bạn tự xử lý.')) return; return api('POST', `/api/projects/${p.id}/logo-remove/skip`, { sceneId: b.dataset.sid }); }
  if (a === 'resumestep') {
    const stage = +b.dataset.stage || S.stage;
    if (stage === 4) {
      const r = await api('POST', `/api/projects/${p.id}/logo-remove/resume-stopped`);
      toast(r.resumed
        ? `Đã tiếp tục ${r.resumed} ảnh đã dừng. Nút chuyển lại thành "Dừng".`
        : 'Không có ảnh nào đã dừng để chạy tiếp.', r.resumed ? 'ok' : '');
      return refresh();
    }
    const r = await api('POST', `/api/projects/${p.id}/resume`, { stage });
    toast(r.resumed
      ? `Đã tiếp tục ${r.resumed} việc đã dừng của bước ${stage}. Nút chuyển lại thành "Dừng".`
      : `Bước ${stage} không còn việc nào đã dừng.`, r.resumed ? 'ok' : '');
    return refresh();
  }
  if (a === 'resumescene') {
    const stage = +b.dataset.stage || S.stage;
    const sid = b.dataset.sid;
    if (stage === 4) {
      const r = await api('POST', `/api/projects/${p.id}/logo-remove/resume-stopped`, { sceneId: sid });
      toast(r.resumed ? 'Đã tiếp tục ảnh này.' : 'Ảnh này không còn việc đã dừng.', r.resumed ? 'ok' : '');
      return refresh();
    }
    const r = await api('POST', `/api/projects/${p.id}/resume`, { stage, sceneId: sid });
    toast(r.resumed ? `Đã tiếp tục ${r.resumed} việc đã dừng của cảnh này.` : 'Cảnh này không còn việc đã dừng.', r.resumed ? 'ok' : '');
    return refresh();
  }
  if (a === 'stopstage') {
    const stage = +b.dataset.stage || S.stage;
    if (stage === 4) {
      const r = await api('POST', `/api/projects/${p.id}/logo-remove/stop`);
      toast(r.stopped
        ? `Đã dừng xóa logo ${r.stopped} ảnh đang chạy/chờ. Nút đã chuyển thành "Tiếp tục chạy" để làm tiếp.`
        : 'Không có ảnh nào đang xóa logo.', 'ok');
      return refresh();
    }
    const r = await api('POST', `/api/projects/${p.id}/stop`, { stage });
    toast(r.stopped || r.dropped
      ? `Đã dừng bước ${stage}: ${r.stopped || r.dropped} lượt đang chạy/chờ. Nút đã chuyển thành "Tiếp tục chạy" để làm tiếp.`
      : `Bước ${stage} không có lượt nào đang chạy.`, 'ok');
    return refresh();
  }
  if (a === 'stopscene') {
    const stage = +b.dataset.stage || S.stage;
    const sid = b.dataset.sid;
    if (stage === 4) {
      const r = await api('POST', `/api/projects/${p.id}/logo-remove/stop`, { sceneId: sid });
      toast(r.stopped ? 'Đã dừng ảnh này. Bấm "Tiếp tục" trên ảnh để chạy tiếp.' : 'Ảnh này không đang chạy.', 'ok');
      return refresh();
    }
    const r = await api('POST', `/api/projects/${p.id}/stop`, { stage, sceneId: sid });
    toast(r.stopped || r.dropped ? `Đã dừng cảnh này: ${r.stopped || r.dropped} lượt đang chạy/chờ.` : 'Cảnh này không có lượt đang chạy.', 'ok');
    return refresh();
  }
  if (a === 'logoall') {
    const stAll = localChooseAllState(p);
    if (stAll.allDone && !stAll.waiting) { toast('Tất cả ảnh đã chọn xong nên không thể chạy lại.', 'warn'); return; }
    const r = await api('POST', `/api/projects/${p.id}/logo-remove/run-all`);
    const local = logoMode() === 'local';
    toast(r.queued
      ? (local ? `Đã xếp ${r.queued} ảnh vào hàng chờ; AI cục bộ chạy song song tối đa 4 ảnh.` : `Đã xếp ${r.queued} ảnh vào hàng chờ; tool chạy từng ảnh một.`)
      : 'Không còn ảnh nào chờ xóa logo.', 'ok');
    return refreshFlow();
  }
  if (a === 'logoallok') {
    if (!localChooseAllState(p).can) {
      toast('Chỉ bấm “Chọn tất cả” khi tất cả ảnh đã xử lý xong.', 'warn');
      return;
    }
    if (!confirm('Lưu TẤT CẢ ảnh đã xóa vào thư mục anhdaxoalogo và gửi Telegram (nếu đã bật)?\n\nẢnh đang chờ Chọn sẽ được lưu hết; ảnh đã Chọn/bỏ qua giữ nguyên. Sau khi gửi Telegram thành công, dự án sẽ tự xóa theo quy định hiện có.')) return;
    const r = await api('POST', `/api/projects/${p.id}/logo-remove/ok-all`);
    toast(`Đã lưu ${r.saved || 0} ảnh vào anhdaxoalogo.` + (S.cfg?.telegramAutoSend ? ' Đang gửi Telegram nếu đã cấu hình.' : ''), 'ok');
    refresh();
    return refreshFlow();
  }
  if (a === 'localopen') {
    const r = await api('POST', '/api/local-logo/open', { projectId: p.id }).catch((e) => { fail(e); return null; });
    if (r) toast('Đã mở cửa sổ Xóa logo Local.', 'ok');
    return;
  }
  if (a === 'gmailchange') {
    markGmailChanged(b.dataset.sid);
    // Đổi nút sang “Tiếp tục” NGAY, không đợi Firefly đăng nhập xong.
    refresh();
    connectFirefly('reveal', false).catch(() => {}); // mở Firefly để đăng nhập ở nền
    return;
  }
  if (a === 'logoresume') {
    clearGmailChanged(b.dataset.sid);
    // Bấm “Tiếp tục”: tắt ngay thông báo hết lượt và chạy lại đúng ảnh đang chờ.
    S.flow.fireflyQuotaPaused = null;
    S.fireflyQuota = null;
    const r = await api('POST', `/api/projects/${p.id}/logo-remove/resume`);
    await refreshFlow();
    toast('Đã tiếp tục bằng Gmail mới — tool tạo lại ảnh đang chờ ngay.', 'ok');
    return r;
  }
  if (a === 'fireflyopen') return connectFirefly('open');
  if (a === 'fireflyreveal') return connectFirefly('reveal');
  if (a === 'savefireflycfg') {
    const val = (id, def) => { const el = $('#' + id); return el ? +el.value : def; };
    await api('POST', '/api/config', {
      logoBrushSize: val('fBrush', 16),
      logoRemoveMask: { xPct: val('fMaskX', 89.940), yPct: val('fMaskY', 94.352), wPct: val('fMaskW', 6.12), hPct: val('fMaskH', 3.343) },
    });
    S.cfg = await api('GET', '/api/config');
    syncLogoToggle();
    if (S.p && S.stage === 4) refresh();
    return toast('Đã lưu cỡ cọ và vùng logo.', 'ok');
  }
  if (a === 'flowsettings') return openFlowSettings();
  if (a === 'addflowmodels') {
    const add = flowNewModels();
    if (!add.length) return;
    const models = [...new Set([...(S.cfg?.flowModels || []), ...add])];
    await api('POST', '/api/config', { flowModels: models });
    S.cfg = await api('GET', '/api/config');
    renderMain();
    return toast('Đã thêm model mới vào ô chọn ở Bước 3.', 'ok');
  }
  if (a === 'opensettings') return $('#btnSettings')?.click();
  if (a === 'openlogoout') return api('POST', `/api/projects/${p.id}/open-logo-output`);
  if (a === 'recrop') return recrop(g, f, b.dataset.sid);
  if (a === 'addimg') return pickFiles(true, (files) => addImages(files, g));
  if (a === 'changekoc') return kocDialog(true);
  if (a === 'socialopen') { S.socialTab = true; return renderMain(); }
}

// ---------- ảnh: chọn / kéo thả / dán ----------
function pickFiles(multiple, cb) {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = 'image/*'; i.multiple = multiple;
  // Callback chạy sau khi người dùng chọn file (ngoài try/catch của act) → tự báo lỗi để không im lặng.
  i.onchange = () => { Promise.resolve().then(() => cb([...i.files])).catch(fail); };
  i.click();
}
const defaultGroup = () => (S.socialTab ? 's1in' : S.stage === 1 ? 's1in' : S.stage === 2 ? 's2ex' : S.stage === 4 ? 's3ex' : 'scene');
const isImg = (f) => f.type && f.type.startsWith('image/');

document.addEventListener('paste', (e) => {
  if (!S.p || !$('#modal').classList.contains('hidden')) return;
  const files = [...(e.clipboardData?.files || [])].filter(isImg);
  if (!files.length) return; // dán chữ bình thường thì để yên
  // Đang gõ trong ô chữ mà clipboard vừa có chữ vừa có ảnh (copy từ web): ưu tiên dán chữ,
  // không biến nội dung copy thành ảnh dự án ngoài ý muốn.
  const typing = e.target?.closest?.('input, textarea, [contenteditable="true"]');
  const hasText = [...(e.clipboardData?.items || [])].some((it) => it.kind === 'string');
  if (typing && hasText) return;
  e.preventDefault(); // có ảnh: nhận luôn
  addImages(files, defaultGroup()).catch(fail);
});
document.addEventListener('dragover', (e) => { if (S.p && [...(e.dataTransfer?.types || [])].includes('Files')) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  if (!S.p || !$('#modal').classList.contains('hidden')) return; // đang mở hộp thoại thì không nhận ảnh
  const files = [...(e.dataTransfer?.files || [])].filter(isImg); if (!files.length) return;
  e.preventDefault(); addImages(files, defaultGroup()).catch(fail);
});

// Ảnh GIF/BMP/AVIF… được chuyển sang PNG ngay trên máy để Flow và bộ đọc kích thước luôn hiểu.
async function normalizedBlob(blob) {
  if (['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)) return blob;
  let bmp;
  try { bmp = await createImageBitmap(blob); }
  catch (_) { throw new Error('Không đọc được ảnh này. Hãy dùng JPG, PNG hoặc WebP.'); }
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Không chuyển được ảnh sang PNG.'))), 'image/png'));
}
async function uploadBlob(blob, projectId = S.p.id) {
  const out = await normalizedBlob(blob);
  return (await api('POST', `/api/projects/${projectId}/assets`, undefined, out)).file;
}
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}
async function addImages(files, group) {
  const p = S.p; const added = [];
  added.push(...await mapLimit(files, 3, (f) => uploadBlob(f, p.id)));
  if (group === 's1in') await api('PATCH', `/api/projects/${p.id}`, { s1: { inputs: [...p.s1.inputs, ...added] } });
  else if (group === 's2ex') await api('PATCH', `/api/projects/${p.id}`, { s2: { extras: [...p.s2.extras, ...added] } });
  else if (group === 's3ex') await api('PATCH', `/api/projects/${p.id}`, { s3: { extras: [...(p.s3.extras || []), ...added] } });
  else if (group === 'scene') for (const file of added) await api('POST', `/api/projects/${p.id}/scenes`, { file });
  toast(`Đã thêm ${added.length} ảnh. Bấm nút “Cắt” trên ảnh nếu cần cắt sát.`, 'ok');
}
async function recrop(group, file, sid) {
  const src = await (await fetch(imgUrl(file))).blob();
  const blob = await cropDialog(src, 'Cắt sát ảnh'); if (!blob) return;
  const nf = await uploadBlob(blob); const p = S.p; const rep = (arr) => arr.map((x) => (x === file ? nf : x));
  if (group === 's1in') await api('PATCH', `/api/projects/${p.id}`, { s1: { inputs: rep(p.s1.inputs) } });
  else if (group === 's1ap') await api('PATCH', `/api/projects/${p.id}`, { s1: { approved: nf } });
  else if (group === 's2ap') await api('PATCH', `/api/projects/${p.id}`, { s2: { approved: nf } });
  else if (group === 's2ex') await api('PATCH', `/api/projects/${p.id}`, { s2: { extras: rep(p.s2.extras) } });
  else if (group === 's3ex') await api('PATCH', `/api/projects/${p.id}`, { s3: { extras: rep(p.s3.extras || []) } });
  else if (group === 'scene') await api('PATCH', `/api/projects/${p.id}/scenes/${sid}`, { file: nf });
}

// ---------- hộp thoại ----------
// Hộp thoại nào đang mở thì đăng ký close() của nó ở đây để phím Esc gọi đúng (không chỉ ẩn div).
let activeModalClose = null;
function modal(html, narrow) {
  const m = $('#modal'); m.innerHTML = `<div class="box ${narrow ? 'narrow' : ''}">${html}</div>`; m.classList.remove('hidden');
  // #modal dùng chung: nếu dialog cập nhật bị modal khác thay thế, phải xóa cờ để lần sau mở lại được.
  S.updateDialogOpen = false;
  const close = () => {
    m.classList.add('hidden'); m.innerHTML = '';
    if (activeModalClose === close) activeModalClose = null;
  };
  activeModalClose = close;
  m.onmousedown = (e) => { if (e.target === m) close(); };
  return { el: m, close };
}
// Hộp nhập chữ ngay trong app — Electron KHÔNG hỗ trợ hộp thoại nhập liệu của trình duyệt.
// Trả về chuỗi đã trim, hoặc null nếu bấm Hủy / Esc / bấm ra nền.
function askText(title, label, initial, hint) {
  return new Promise((resolve) => {
    const m = modal(`<h3>${esc(title)}</h3>
      ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}
      <label class="lbl" for="askTxt">${esc(label)}</label>
      <input id="askTxt" style="width:100%;box-sizing:border-box" value="${esc(initial || '')}" autocomplete="off" spellcheck="false">
      <div class="foot"><button class="btn primary" id="askOk">Lưu</button><button class="btn" id="askCancel">Hủy</button></div>`, true);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
      activeModalClose = null; // Esc/bấm nền đã xử lý ở đây, đừng để close() cũ treo promise
      m.close();
    };
    activeModalClose = () => finish(null);
    m.el.onmousedown = (e) => { if (e.target === m.el) finish(null); };
    $('#askOk').onclick = () => finish($('#askTxt').value.trim() || 'koc');
    $('#askCancel').onclick = () => finish(null);
    $('#askTxt').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#askOk').click(); } };
    setTimeout(() => { const el = $('#askTxt'); el.focus(); el.select(); }, 0);
  });
}
// Công cụ cắt riêng (public/cropper.js): mượt, không mất chuột, có tỉ lệ, lưới, thu phóng
function cropDialog(blob, title) { return window.openCropper(blob, title); }

// ---------- phóng to ảnh ----------
// Hiện ảnh ở kích thước THẬT (vừa khung nhưng không phóng quá bản gốc) để nhìn rõ nét. Lăn chuột / Ctrl+lăn: zoom; kéo: di chuyển;
// "1:1" = từng điểm ảnh thật; nhấp đúp = vừa khung.
const LB = { list: [], i: 0, s: 1, fit: 1, x: 0, y: 0, nw: 0, nh: 0 };
function openLightbox(imgEl) {
  // Bước 4 gom đủ 3 ô của CÙNG một cảnh (gốc / Firefly / đã xóa logo) để ← → đổi ảnh.
  const scope = imgEl.closest('.logosplit, .grid4, .slots, .scene .src, .approved') || imgEl.parentElement;
  const els = [...scope.querySelectorAll('[data-zoom]')];
  openLightboxList(els.map((e) => e.dataset.zoom), Math.max(0, els.indexOf(imgEl)));
}
function openLightboxList(list, i) {
  LB.list = list; LB.i = i;
  const el = $('#lightbox'); el.classList.remove('hidden');
  el.innerHTML = `<div class="stage" id="lbStage"><img id="lbImg" draggable="false" alt="Ảnh phóng to"></div>
    <div class="tools"><button class="ib" data-lb="out" data-tip="Thu nhỏ (phím -)" aria-label="Thu nhỏ">${ic('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3M8 11h6"/>')}</button><span class="zl" id="lbZ">100%</span><button class="ib" data-lb="in" data-tip="Phóng to (phím +)" aria-label="Phóng to">${I.zoom}</button><button class="ib" data-lb="fit" data-tip="Vừa khung (phím 0 hoặc nhấp đúp)" aria-label="Vừa khung">${I.fit}</button><button class="btn sm" data-lb="one" data-tip="Xem đúng từng điểm ảnh thật, 100% (phím 1)">1:1</button><span class="dim" id="lbDim" data-tip="Kích thước thật của ảnh">—</span><button class="ib" data-lb="close" data-tip="Đóng (Esc)" aria-label="Đóng">${I.x}</button></div>
    ${LB.list.length > 1 ? `<div class="nav l"><button class="ib" data-lb="prev" data-tip="Ảnh trước (←)" aria-label="Ảnh trước">${I.left}</button></div><div class="nav r"><button class="ib" data-lb="next" data-tip="Ảnh sau (→)" aria-label="Ảnh sau">${I.right}</button></div>` : ''}
    <div class="help">Lăn chuột hoặc Ctrl + lăn để phóng to / thu nhỏ · kéo để di chuyển · <b>1:1</b> xem điểm ảnh thật · nhấp đúp để vừa khung${LB.list.length > 1 ? ' · ← → đổi ảnh' : ''}</div>`;
  lbShow();
  const stage = $('#lbStage');
  stage.onwheel = (e) => { e.preventDefault(); lbZoom(e.deltaY < 0 ? 1.18 : 1 / 1.18, e.clientX, e.clientY); };
  let drag = null;
  stage.onpointerdown = (e) => { drag = { sx: e.clientX, sy: e.clientY, x: LB.x, y: LB.y, moved: false }; stage.setPointerCapture(e.pointerId); stage.classList.add('drag'); };
  stage.onpointermove = (e) => { if (!drag) return; const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy; if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true; LB.x = drag.x + dx; LB.y = drag.y + dy; lbApply(); };
  stage.onpointerup = (e) => { const moved = drag?.moved; drag = null; stage.classList.remove('drag'); if (!moved && e.target === stage && LB.s <= LB.fit + 0.001) lbClose(); };
  stage.ondblclick = lbFit;
}
function lbShow() {
  const im = $('#lbImg'); im.style.visibility = 'hidden';
  im.onload = () => {
    LB.nw = im.naturalWidth; LB.nh = im.naturalHeight;
    const st = $('#lbStage').getBoundingClientRect();
    LB.fit = Math.min(1, (st.width * 0.92) / LB.nw, (st.height - 100) / LB.nh); // không phóng to quá bản gốc
    LB.s = LB.fit; LB.x = 0; LB.y = 0;
    im.style.width = LB.nw + 'px'; im.style.height = LB.nh + 'px'; im.style.visibility = '';
    $('#lbDim').textContent = LB.nw + ' × ' + LB.nh + ' px'; lbApply();
  };
  // File đã bị xóa/đổi tên: báo rõ thay vì khung trống không có cách thoát ngoài Esc.
  im.onerror = () => {
    im.style.visibility = 'hidden';
    const dim = $('#lbDim'); if (dim) dim.textContent = 'Không tải được ảnh (file có thể đã bị xóa)';
    const z = $('#lbZ'); if (z) z.textContent = '';
  };
  im.src = LB.list[LB.i];
}
function lbApply() {
  const im = $('#lbImg'); if (!im) return;
  im.style.transform = 'translate(calc(-50% + ' + LB.x + 'px), calc(-50% + ' + LB.y + 'px)) scale(' + LB.s + ')';
  im.style.imageRendering = LB.s >= 2.5 ? 'pixelated' : 'auto'; // zoom sâu thì thấy rõ từng điểm ảnh
  $('#lbZ').textContent = Math.round(LB.s * 100) + '%';
}
function lbZoom(f, cx, cy) {
  const ns = Math.min(16, Math.max(LB.fit * 0.5, LB.s * f)); const r = ns / LB.s;
  const st = $('#lbStage').getBoundingClientRect(); const px = (cx ?? st.left + st.width / 2) - (st.left + st.width / 2); const py = (cy ?? st.top + st.height / 2) - (st.top + st.height / 2);
  LB.x = px - (px - LB.x) * r; LB.y = py - (py - LB.y) * r; LB.s = ns; lbApply();
}
function lbFit() { LB.s = LB.fit; LB.x = 0; LB.y = 0; lbApply(); }
function lbOne() { LB.s = 1; LB.x = 0; LB.y = 0; lbApply(); }
function lbClose() { $('#lightbox').classList.add('hidden'); $('#lightbox').innerHTML = ''; }
function lbStep(d) { LB.i = (LB.i + d + LB.list.length) % LB.list.length; lbShow(); }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-lb]'); if (!b) return; const k = b.dataset.lb;
  if (k === 'close') lbClose(); else if (k === 'in') lbZoom(1.3); else if (k === 'out') lbZoom(1 / 1.3); else if (k === 'fit') lbFit(); else if (k === 'one') lbOne(); else if (k === 'prev') lbStep(-1); else if (k === 'next') lbStep(1);
});
document.addEventListener('keydown', (e) => {
  if ($('#lightbox').classList.contains('hidden')) {
    if (e.key === 'Escape' && !$('#modal').classList.contains('hidden')) {
      // Gọi đúng close() của hộp thoại đang mở: hộp cập nhật tự chặn Esc khi đang tải/đếm ngược
      // và xóa cờ S.updateDialogOpen, nên bấm lại vẫn hiện được dialog.
      if (activeModalClose) activeModalClose();
      else { const m = $('#modal'); m.classList.add('hidden'); m.innerHTML = ''; }
    }
    return;
  }
  if (e.key === 'Escape') lbClose(); else if (e.key === 'ArrowLeft') lbStep(-1); else if (e.key === 'ArrowRight') lbStep(1);
  else if (e.key === '+' || e.key === '=') lbZoom(1.25); else if (e.key === '-') lbZoom(1 / 1.25); else if (e.key === '0') lbFit(); else if (e.key === '1') lbOne();
});

// ---------- thư viện KOC ----------
$('#btnKoc').onclick = () => kocDialog(false).catch(fail);
async function kocDialog(selectMode) {
  try { S.koc = await api('GET', '/api/koc'); } catch (er) { fail(er); return; }
  const cur = S.p?.s2.kocId;
  const m = modal(`<h3>${selectMode ? 'Chọn KOC cho ảnh 1' : 'Thư viện KOC'}</h3>
    <div class="hint">Ảnh mặt KOC dùng xuyên suốt (rõ mặt, nhìn thẳng, đủ sáng). Lưu trên máy bạn.</div>
    <div class="kocgrid" style="margin:14px 0">${S.koc.map((k) => `<div class="koc ${k.id === cur ? 'sel' : ''}" data-koc="${esc(k.id)}"><img src="${kocUrl(k.id)}" alt="KOC ${esc(k.name)}" data-pick="${selectMode ? 1 : ''}"><span>${esc(k.name)}</span><button class="btn sm danger" data-tip="Xóa KOC này khỏi thư viện" data-kdel="${esc(k.id)}">Xóa</button></div>`).join('') || '<div class="hint">Chưa có KOC nào.</div>'}</div>
    <div class="foot"><button class="btn" id="kAdd">${I.plus} Thêm KOC</button><button class="btn primary" id="kClose">Xong</button></div>`);
  $('#kClose').onclick = () => { m.close(); if (S.p) refresh(); };
  $('#kAdd').onclick = () => pickFiles(false, async ([f]) => {
    if (!f) return;
    const name = await askText('Thêm KOC', 'Đặt tên cho KOC này:', f.name.replace(/\.[^.]+$/, ''), 'Tên này chỉ để phân biệt các ảnh KOC trong thư viện.');
    if (name === null) return kocDialog(selectMode); // hủy: hiện lại thư viện
    try { await api('POST', `/api/koc?name=${encodeURIComponent(name)}`, undefined, await normalizedBlob(f)); m.close(); kocDialog(selectMode); } catch (er) { fail(er); }
  });
  m.el.onclick = async (e) => {
    const d = e.target.closest('[data-kdel]');
    if (d) {
      e.stopPropagation();
      // Đang có dự án dùng ảnh KOC này: cảnh báo rõ, tránh xóa xong ảnh "Ảnh 1" bị vỡ ở Bước 2.
      const id = d.dataset.kdel;
      const used = (S.projects || []).filter((x) => x.s2?.kocId === id);
      const extra = used.length
        ? `\n\nẢnh này đang được ${used.length} dự án dùng (${used.slice(0, 3).map((x) => x.name).join(', ')}${used.length > 3 ? '…' : ''}). Xóa xong các dự án đó sẽ mất ảnh KOC ở Bước 2.`
        : '';
      if (!confirm(`Xóa KOC này khỏi thư viện?${extra}`)) return;
      try { await api('DELETE', `/api/koc/${encodeURIComponent(id)}`); } catch (er) { fail(er); return; }
      m.close(); return kocDialog(selectMode);
    }
    const k = e.target.closest('.koc');
    if (k && selectMode && S.p) { await api('PATCH', `/api/projects/${S.p.id}`, { s2: { kocId: k.dataset.koc } }).catch(fail); m.close(); }
  };
}

// ---------- Bước 0: lấy ảnh / video từ link TikTok / Instagram ----------
function fmtVideoTime(t) {
  const sec = Math.max(0, Number(t) || 0);
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const d = Math.floor((sec * 10) % 10);
  return `${m}:${String(s).padStart(2, '0')},${d}`;
}

// Chờ đúng khung hình đang hiển thị (sau khi tua) rồi mới chụp, tránh ảnh đen/ảnh cũ.
// Video đã được tạm dừng trước khi gọi: chờ hết seeking + 2 nhịp vẽ để khung hình mới chắc chắn
// đã lên bộ giải mã/compositor (không dùng requestVideoFrameCallback vì video dừng có thể không bắn sự kiện).
function waitForVideoFrame(video) {
  return new Promise((resolve, reject) => {
    let done = false;
    let timer = null;
    let raf1 = 0, raf2 = 0;
    let scheduled = false;
    const onReady = () => {
      if (done || video.seeking) return;
      settle();
    };
    const settle = () => {
      if (done || scheduled || video.readyState < 2) return;
      scheduled = true;
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => finish());
      });
    };
    const finish = (err) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      video.removeEventListener('seeked', onReady);
      video.removeEventListener('loadeddata', onReady);
      if (err) reject(err); else resolve();
    };
    timer = setTimeout(() => {
      // Hết thời gian chờ: nếu video đã có khung hình thì tia vẽ tiếp rồi chụp, không treo nút.
      if (video.readyState >= 2) finish(); else finish(new Error('Video chưa sẵn sàng để chụp. Đợi video tải xong rồi thử lại.'));
    }, 1800);
    if (video.readyState >= 2 && !video.seeking) { settle(); return; }
    video.addEventListener('seeked', onReady);
    video.addEventListener('loadeddata', onReady);
  });
}

// Chuẩn bị ảnh chụp giống chất lượng ảnh 2K:
// - Lấy đúng khung hình gốc của video (createImageBitmap, không qua ảnh thu nhỏ của giao diện).
// - Đưa cạnh dài về 2048px (nếu video gốc thấp hơn) hoặc giữ tới 2560px (nếu video gốc đã cao hơn),
//   hạ cỡ nhiều bước khi thu nhỏ sâu để không bị vỡ/răng cưa.
// - Làm nét nhẹ kiểu unsharp mask trên kênh sáng (chỉ tăng độ rõ cạnh, không đổi màu,
//   không khử nhiễu/làm mượt nên không mất chi tiết sản phẩm).
// - Xuất PNG không nén mất dữ liệu (thay vì JPEG dễ bị mờ cạnh chữ/đường viền).
const CAPTURE_MIN_LONG = 2048;
const CAPTURE_MAX_LONG = 2560;
async function sharpenCanvasLuma(canvas, amount) {
  if (!(amount > 0)) return;
  const w = canvas.width, h = canvas.height;
  if (w < 3 || h < 3) return;
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, w, h);
  const src = img.data;
  const n = w * h;
  const luma = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) luma[i] = 0.299 * src[p] + 0.587 * src[p + 1] + 0.114 * src[p + 2];
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const c = luma[i];
      const blur = (luma[i - 1] + luma[i + 1] + luma[i - w] + luma[i + w]) * 2
        + (luma[i - w - 1] + luma[i - w + 1] + luma[i + w - 1] + luma[i + w + 1])
        + c * 4;
      const diff = c - blur / 16;
      // Bỏ qua vùng phẳng để không làm nổi hạt nhiễu; chỉ siết cạnh thật.
      if (Math.abs(diff) < 1.4) continue;
      const delta = Math.max(-32, Math.min(32, diff * amount));
      const p = i * 4;
      src[p] = Math.max(0, Math.min(255, src[p] + delta));
      src[p + 1] = Math.max(0, Math.min(255, src[p + 1] + delta));
      src[p + 2] = Math.max(0, Math.min(255, src[p + 2] + delta));
    }
  }
  ctx.putImageData(img, 0, 0);
}
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext('2d', { alpha: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { c, ctx };
}
function drawSourceScaled(source, sw, sh, dw, dh) {
  // Nguồn gốc đưa vào canvas tạm để mọi bước vẽ đều là ảnh tĩnh độ phân giải gốc.
  const base = makeCanvas(sw, sh);
  base.ctx.drawImage(source, 0, 0, sw, sh);
  let cur = base.c, cw = base.c.width, ch = base.c.height;
  // Thu nhỏ sâu: chia đôi từng bước để giữ chi tiết, tránh nhòe/răng cưa.
  while (dw < cw * 0.5 && dh < ch * 0.5) {
    const nw = Math.max(1, Math.round(cw / 2));
    const nh = Math.max(1, Math.round(ch / 2));
    const step = makeCanvas(nw, nh);
    step.ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh);
    cur = step.c; cw = nw; ch = nh;
  }
  const out = makeCanvas(dw, dh);
  out.ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, out.c.width, out.c.height);
  return out.c;
}
async function captureVideoFrame(video) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) throw new Error('Video chưa có khung hình để chụp. Đợi video tải xong rồi thử lại.');
  const nativeLong = Math.max(vw, vh);
  const targetLong = nativeLong < CAPTURE_MIN_LONG
    ? CAPTURE_MIN_LONG
    : Math.min(nativeLong, CAPTURE_MAX_LONG);
  const scale = targetLong / nativeLong;
  const w = Math.max(1, Math.round(vw * scale));
  const h = Math.max(1, Math.round(vh * scale));

  // Chụp đúng khung hình gốc của video; fallback drawImage(video) nếu trình duyệt không tạo được bitmap.
  let source = video, sw = vw, sh = vh, bitmap = null;
  if (typeof createImageBitmap === 'function') {
    try {
      bitmap = await createImageBitmap(video);
      source = bitmap; sw = bitmap.width || vw; sh = bitmap.height || vh;
    } catch (_) { bitmap = null; }
  }
  try {
    const canvas = drawSourceScaled(source, sw, sh, w, h);
    await sharpenCanvasLuma(canvas, scale > 1.01 ? 0.55 : 0.35);
    return canvas.toDataURL('image/png');
  } finally {
    try { bitmap?.close?.(); } catch (_) {}
  }
}

function socialCtl() {
  S.social = S.social || {};
  const state = S.social;
  if (!state.url && S.p?.social?.url) state.url = S.p.social.url;
  if (!state.platform) state.platform = S.p?.social?.platform || 'instagram';
  state.sessionId = state.sessionId || '';
  state.items = Array.isArray(state.items) ? state.items : [];
  if (typeof state.videoMode !== 'boolean') state.videoMode = !!S.p?.social?.videoMode;
  state.videoPlatform = state.videoPlatform || S.p?.social?.videoPlatform || 'instagram';
  if (typeof state.videoUrl !== 'string') state.videoUrl = S.p?.social?.videoUrl || '';
  state.videoSessionId = state.videoSessionId || '';
  state.captures = Array.isArray(state.captures) ? state.captures : [];
  // Bấm vào từng ảnh/cảnh chỉ CHỌN ảnh đó (x.sel); chỉ khi bấm nút Đưa vào Bước 1/2/3 mới đưa vào thật.
  // got theo dõi nội bộ ảnh đã vào bước nào để không đưa trùng vào cùng một bước (không hiển thị lên ảnh).
  const STEP_LABEL = { s1: 'Bước 1', s2: 'Bước 2', s3: 'Bước 3', s3ex: 'ảnh phụ kiện Bước 3' };
  const normalizeGot = (x) => { if (!x.got || typeof x.got !== 'object') x.got = { s1: !!x.imported, s2: false, s3: false }; if (typeof x.got.s3ex !== 'boolean') x.got.s3ex = false; return x.got; };
  const markGot = (x, t) => { normalizeGot(x); x.got[t] = true; x.imported = !!x.got.s1; x.sel = false; };
  const saveSocialLink = (patch = {}) => {
    if (!S.p) return;
    const body = {
      social: {
        url: state.url || '',
        platform: state.platform,
        videoMode: !!state.videoMode,
        videoUrl: state.videoUrl || '',
        videoPlatform: state.videoPlatform || 'instagram',
        ...(patch || {}),
      },
    };
    api('PATCH', `/api/projects/${S.p.id}`, body).then((r) => { if (r && r.id) S.p = r; }).catch(() => {});
  };
  const setStatus = (text, kind = '') => {
    const el = document.getElementById('socialStatus');
    if (!el) return;
    el.textContent = text;
    el.className = 'hint' + (kind ? ' ' + kind : '');
  };
  const setPlatform = (v, persist = true) => {
    state.platform = v === 'tiktok' ? 'tiktok' : 'instagram';
    document.querySelectorAll('#socialPlatform button').forEach((b) => b.classList.toggle('on', b.dataset.platform === state.platform));
    const input = document.getElementById('socialUrl');
    if (input) input.placeholder = state.platform === 'instagram' ? 'https://www.instagram.com/p/…' : 'https://www.tiktok.com/@…/photo/…';
    if (persist) saveSocialLink();
  };
  const updateBar = () => {
    const bar = document.getElementById('socialToolbar');
    if (!bar) return;
    bar.classList.toggle('hidden', !state.items.length);
    const imported = state.items.filter((x) => normalizeGot(x).s1).length;
    const count = document.getElementById('socialCount');
    if (count) count.textContent = `${state.items.length} ảnh${imported ? ` · đã thêm ${imported}` : ''}`;
  };
  const renderGrid = () => {
    const grid = document.getElementById('socialGrid');
    if (!grid) return;
    const acts = document.getElementById('socialActs');
    // Hiện/ẩn hàng nút Đưa sang Bước 1/2/3 dựa trên dữ liệu
    if (acts) {
      if (state.items.length === 0) {
        acts.classList.add('hidden');
      } else {
        acts.classList.remove('hidden');
      }
    }
    const canhBtn = document.getElementById('socialCanh');
    if (canhBtn) canhBtn.classList.toggle('hidden', !state.items.some((x) => x.sel));
    if (!state.sessionId || !state.items.length) { grid.innerHTML = ''; updateBar(); return; }
    grid.innerHTML = state.items.map((it) => {
      const src = `/api/social/image/${state.sessionId}/${it.index}`;
      const dim = it.width && it.height ? `<span class="social-dim">${it.width}×${it.height}</span>` : '';
      return `<div class="social-card${it.sel ? ' imported' : ''}">
        <div class="social-shot"><img src="${src}" data-zoom="${src}" loading="lazy" decoding="async" alt="Ảnh ${it.index + 1} của bài đăng"><span class="social-no">${it.index + 1}</span></div>
        ${dim}
        <button class="btn sm ${it.sel && !it.busy ? 'primary' : ''}" type="button" data-social-pick="${it.index}" ${it.busy ? 'disabled' : ''}>${it.busy ? 'Đang thêm…' : it.sel ? `${I.check} Đã chọn` : 'Chọn ảnh này'}</button>
      </div>`;
    }).join('');
    grid.querySelectorAll('[data-social-pick]').forEach((b) => {
      b.onclick = () => {
        const it = state.items.find((x) => x.index === +b.dataset.socialPick);
        if (it && !it.busy) { it.sel = !it.sel; renderGrid(); }
      };
    });
    updateBar();
  };
  const importIndexes = async (list, target = 's1', opts = {}) => {
    const t = ['s1', 's2', 's3', 's3ex'].includes(target) ? target : 's1';
    // allowAgain: đưa lại ảnh đã từng đưa vào bước này (ví dụ lỡ xoá ở Bước 1 rồi quay lại chọn đưa nữa).
    const todo = [...new Set(list)].filter((i) => {
      const it = state.items.find((x) => x.index === i);
      return it && !it.busy && (opts.allowAgain || !normalizeGot(it)[t]);
    });
    if (!todo.length || !state.sessionId) return;
    todo.forEach((i) => { const it = state.items.find((x) => x.index === i); if (it) it.busy = true; });
    renderGrid();
    setStatus(`Đang tải ${todo.length} ảnh gốc và thêm vào ${STEP_LABEL[t]}…`);
    try {
      const r = await api('POST', `/api/projects/${S.p.id}/social/import`, { sessionId: state.sessionId, indexes: todo, target: t });
      const ok = new Set(r.indexes || []);
      for (const it of state.items) {
        if (ok.has(it.index)) { markGot(it, t); it.busy = false; }
        else if (todo.includes(it.index)) it.busy = false;
      }
      if (r.project) { S.p = r.project; }
      const failed = r.failed || [];
      // Đánh dấu Bước 0 đã xong, mở khoá tới bước đích và TỰ CHUYỂN sang màn hình bước đó.
      const stageNum = t === 's2' ? 2 : (t === 's3' || t === 's3ex') ? 3 : 1;
      S.p = await api('PATCH', `/api/projects/${S.p.id}`, { social: { url: state.url || '', platform: state.platform, done: true }, stage: stageNum }).catch(() => S.p);
      if (r.added?.length) {
        S.stage = stageNum; S.socialTab = false;
        renderMain();
        toast(`Đã đưa ${r.added.length} ảnh vào ${STEP_LABEL[t]} — đang ở ${STEP_LABEL[t]}.`, failed.length ? 'warn' : 'ok');
      } else {
        renderGrid();
        toast(`Chưa đưa được ảnh nào vào ${STEP_LABEL[t]}.`, 'warn');
      }
    } catch (er) {
      todo.forEach((i) => { const it = state.items.find((x) => x.index === i); if (it) it.busy = false; });
      setStatus(er.message, 'err');
      fail(er);
      renderGrid();
    }
  };
  const doFetch = async () => {
    const url = document.getElementById('socialUrl').value.trim();
    state.url = url;
    if (!url) { setStatus('Dán link bài đăng trước đã.', 'warn'); return; }
    saveSocialLink(); // lưu link để lần sau mở lại vẫn còn
    const btn = document.getElementById('socialFetch');
    btn.disabled = true;
    state.sessionId = ''; state.items = [];
    renderGrid();
    setStatus('Đang mở link và đọc ảnh… Có thể mất 10–30 giây.');
    try {
      const r = await api('POST', '/api/social/extract', { platform: state.platform, url, projectId: S.p.id });
      state.sessionId = r.sessionId;
      state.items = (r.images || []).map((x) => ({ index: x.index, width: x.width, height: x.height, imported: false, busy: false, got: { s1: false, s2: false, s3: false } }));
      setStatus(`Tìm thấy ${state.items.length} ảnh. Bấm “Chọn ảnh này” ở từng ảnh, rồi bấm Đưa sang Bước 1/2; hoặc Đưa sang Bước 3 để đưa tất cả.`);
      renderGrid();
    } catch (er) {
      setStatus(er.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };
  // ----- chế độ video: tải video, tua, chụp cảnh -----
  const videoSetStatus = (text, kind = '') => {
    const el = document.getElementById('videoStatus');
    if (!el) return;
    el.textContent = text;
    el.className = 'hint' + (kind ? ' ' + kind : '');
  };
  const setVideoPlatform = (v, persist = true) => {
    state.videoPlatform = v === 'tiktok' ? 'tiktok' : 'instagram';
    document.querySelectorAll('#videoPlatform button').forEach((b) => b.classList.toggle('on', b.dataset.platform === state.videoPlatform));
    const input = document.getElementById('videoUrl');
    if (input) input.placeholder = state.videoPlatform === 'instagram' ? 'https://www.instagram.com/reel/…' : 'https://www.tiktok.com/@…/video/…';
    applyVideoFrameRatio();
    if (persist) saveSocialLink();
  };
  const applyMode = () => {
    const img = document.getElementById('socialImageWrap');
    const vid = document.getElementById('socialVideoWrap');
    if (img) img.classList.toggle('hidden', !!state.videoMode);
    if (vid) vid.classList.toggle('hidden', !state.videoMode);
    const cb = document.getElementById('socialVideoMode');
    if (cb) cb.checked = !!state.videoMode;
    if (!state.videoMode) { const v = document.getElementById('socialVideo'); if (v) v.pause(); }
  };
  const player = () => document.getElementById('socialVideo');
  const applyVideoFrameRatio = () => {
    const frame = document.getElementById('videoFrame');
    const v = player();
    let ratio = '9 / 16';
    if (state.videoPlatform !== 'tiktok' && v && v.videoWidth && v.videoHeight) {
      ratio = `${v.videoWidth} / ${v.videoHeight}`;
    }
    if (frame) { frame.style.aspectRatio = ratio; frame.classList.toggle('ig', state.videoPlatform !== 'tiktok'); }
  };
  const updateVideoTime = () => {
    const v = player();
    const el = document.getElementById('videoTime');
    if (!el) return;
    el.textContent = v ? `${fmtVideoTime(v.currentTime)} / ${fmtVideoTime(v.duration || 0)}` : '0:00,0';
  };
  const bindPlayer = () => {
    const v = player();
    if (!v || v.dataset.bound === '1') return;
    v.dataset.bound = '1';
    v.addEventListener('timeupdate', updateVideoTime);
    v.addEventListener('loadedmetadata', () => {
      if (state.video) {
        state.video.width = v.videoWidth || state.video.width;
        state.video.height = v.videoHeight || state.video.height;
      }
      const stage = document.getElementById('videoStage');
      if (stage) stage.classList.remove('hidden');
      applyVideoFrameRatio();
      updateVideoTime();
    });
    v.addEventListener('error', () => {
      if (v.getAttribute('src')) videoSetStatus('Không phát được video này. Hãy thử tải lại hoặc dùng link khác.', 'err');
    });
  };
  const setPlayer = (src) => {
    const v = player();
    const stage = document.getElementById('videoStage');
    if (!v || !stage) return;
    stage.classList.remove('hidden');
    if (v.getAttribute('src') !== src) {
      v.src = src;
      v.load();
    }
  };
  const resetPlayer = () => {
    const v = player();
    if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
    const stage = document.getElementById('videoStage');
    if (stage) stage.classList.add('hidden');
    updateVideoTime();
  };
  const renderCaps = () => {
    const grid = document.getElementById('videoCapsGrid');
    const count = document.getElementById('videoCapCount');
    const hint = document.getElementById('videoCapsHint');
    const toolbar = document.getElementById('videoCapsToolbar');
    const acts = document.getElementById('videoCapsActs');
    if (!grid) return;
    const n = state.captures.length;
    if (hint) hint.classList.toggle('hidden', n > 0);
    if (toolbar) toolbar.classList.toggle('hidden', n === 0);
    if (acts) acts.classList.toggle('hidden', n === 0);
    if (count) count.textContent = `${n} cảnh đã chụp`;
    const canhBtn = document.getElementById('videoCanh');
    if (canhBtn) canhBtn.classList.toggle('hidden', !state.captures.some((x) => x.sel));
    if (!n) { grid.innerHTML = ''; return; }
    grid.innerHTML = state.captures.map((cap, i) => {
      const dim = cap.width && cap.height ? `<span class="social-dim">${cap.width}×${cap.height} · ${fmtVideoTime(cap.time || 0)}</span>` : '';
      return `<div class="social-card${cap.sel ? ' imported' : ''}">
        <div class="social-shot"><img src="${esc(cap.url)}" data-zoom="${esc(cap.url)}" loading="lazy" decoding="async" alt="Cảnh chụp ${i + 1}"><span class="social-no">${i + 1}</span></div>
        ${dim}
        <button class="btn sm ${cap.sel && !cap.busy ? 'primary' : ''}" type="button" data-cap-pick="${esc(cap.name)}" ${cap.busy ? 'disabled' : ''}>${cap.busy ? 'Đang thêm…' : cap.sel ? `${I.check} Đã chọn` : 'Chọn cảnh này'}</button>
      </div>`;
    }).join('');
    grid.querySelectorAll('[data-cap-pick]').forEach((b) => {
      b.onclick = () => {
        const cap = state.captures.find((x) => x.name === b.dataset.capPick);
        if (cap && !cap.busy) { cap.sel = !cap.sel; renderCaps(); }
      };
    });
  };
  const importCaptures = async (names, target = 's1', opts = {}) => {
    const t = ['s1', 's2', 's3', 's3ex'].includes(target) ? target : 's1';
    const todo = [...new Set(names)].filter((n) => {
      const c = state.captures.find((x) => x.name === n);
      return c && !c.busy && (opts.allowAgain || !normalizeGot(c)[t]);
    });
    if (!todo.length) return;
    todo.forEach((n) => { const c = state.captures.find((x) => x.name === n); if (c) c.busy = true; });
    renderCaps();
    const stepLabel = STEP_LABEL[t];
    videoSetStatus(`Đang thêm ${todo.length} cảnh vào ${stepLabel}…`);
    try {
      const r = await api('POST', `/api/projects/${S.p.id}/social/captures/import`, { names: todo, target: t });
      const ok = new Set(r.names || []);
      for (const c of state.captures) {
        if (ok.has(c.name)) { markGot(c, t); c.busy = false; }
        else if (todo.includes(c.name)) c.busy = false;
      }
      if (r.project) S.p = r.project;
      // Đánh dấu xong Bước 0, mở khoá tới bước đích và TỰ CHUYỂN sang màn hình bước đó.
      const stageNum = t === 's2' ? 2 : (t === 's3' || t === 's3ex') ? 3 : 1;
      S.p = await api('PATCH', `/api/projects/${S.p.id}`, {
        social: {
          url: state.url || '', platform: state.platform,
          videoMode: true, videoUrl: state.videoUrl || '', videoPlatform: state.videoPlatform, done: true,
        },
        stage: stageNum,
      }).catch(() => S.p);
      if (r.added?.length) {
        S.stage = stageNum; S.socialTab = false;
        renderMain();
        toast(`Đã đưa ${r.added.length} cảnh chụp vào ${stepLabel} — đang ở ${stepLabel}.`, 'ok');
      } else {
        renderCaps();
        toast(`Chưa đưa được cảnh nào vào ${stepLabel}.`, 'warn');
      }
    } catch (er) {
      todo.forEach((n) => { const c = state.captures.find((x) => x.name === n); if (c) c.busy = false; });
      renderCaps();
      videoSetStatus(er.message, 'err');
      fail(er);
    }
  };
  const doVideoFetch = async () => {
    const input = document.getElementById('videoUrl');
    const url = (input?.value || '').trim();
    state.videoUrl = url;
    if (!url) { videoSetStatus('Dán link video trước đã.', 'warn'); return; }
    saveSocialLink();
    const btn = document.getElementById('videoFetch');
    if (btn) btn.disabled = true;
    state.videoSessionId = ''; state.video = null; state.captures = [];
    resetPlayer();
    renderCaps();
    videoSetStatus('Đang mở link và tải video… Có thể mất 10–60 giây.');
    try {
      const r = await api('POST', `/api/projects/${S.p.id}/social/video`, { platform: state.videoPlatform, url });
      state.videoSessionId = r.sessionId;
      state.video = { url: r.url, width: r.width || 0, height: r.height || 0 };
      bindPlayer();
      setPlayer(r.url);
      videoSetStatus('Đã tải video. Tua tới cảnh muốn lấy rồi bấm “Chụp cảnh này”.', 'ok');
    } catch (er) {
      videoSetStatus(er.message, 'err');
    } finally {
      if (btn) btn.disabled = false;
    }
  };
  const seekVideoBy = (delta) => {
    const v = player();
    if (!v) return;
    v.pause();
    const end = Number.isFinite(v.duration) ? v.duration : v.currentTime + Math.abs(delta);
    v.currentTime = Math.max(0, Math.min(end, (v.currentTime || 0) + delta));
    updateVideoTime();
  };

  document.querySelectorAll('#socialPlatform button').forEach((b) => {
    b.onclick = () => setPlatform(b.dataset.platform);
  });
  const fetchBtn = document.getElementById('socialFetch');
  if (fetchBtn) fetchBtn.onclick = doFetch;
  const urlEl = document.getElementById('socialUrl');
  if (urlEl) {
    urlEl.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); doFetch(); } };
    let tmr = null;
    urlEl.oninput = (e) => {
      const v = e.target.value;
      state.url = v.trim();
      if (/instagram\.com/i.test(v)) setPlatform('instagram', false);
      else if (/tiktok\.com/i.test(v)) setPlatform('tiktok', false);
      clearTimeout(tmr);
      tmr = setTimeout(() => saveSocialLink(), 500);
    };
  }
  // Bước 1/2: đưa lại được kể cả ảnh đã từng đưa (ví dụ lỡ xoá ở bước đích rồi quay lại chọn đưa nữa).
  const sendSelectedImages = (t) => {
    if (!state.items.some((x) => x.sel)) { toast(`Hãy bấm “Chọn ảnh này” ở từng ảnh trước, rồi bấm Đưa vào ${STEP_LABEL[t]}.`, 'warn'); return; }
    const todo = state.items.filter((x) => x.sel).map((x) => x.index);
    importIndexes(todo, t, { allowAgain: true });
  };
  const sendSelectedCaptures = (t) => {
    if (!state.captures.some((x) => x.sel)) { toast(`Hãy bấm “Chọn cảnh này” ở từng cảnh trước, rồi bấm Đưa vào ${STEP_LABEL[t]}.`, 'warn'); return; }
    const todo = state.captures.filter((x) => x.sel).map((x) => x.name);
    importCaptures(todo, t, { allowAgain: true });
  };
  const to1Btn = document.getElementById('socialTo1');
  if (to1Btn) to1Btn.onclick = () => sendSelectedImages('s1');
  const to2Btn = document.getElementById('socialTo2');
  if (to2Btn) to2Btn.onclick = () => sendSelectedImages('s2');
  const to3Btn = document.getElementById('socialTo3');
  if (to3Btn) to3Btn.onclick = () => {
    if (!state.items.length) { toast('Chưa có ảnh nào để đưa sang Bước 3.', 'ok'); return; }
    // Có ảnh đang bấm chọn: chỉ đưa các ảnh đó sang mục ẢNH PHỤ KIỆN của Bước 3 (không tạo cảnh người thật).
    const selected = state.items.filter((x) => x.sel);
    if (selected.length) {
      importIndexes(selected.map((x) => x.index), 's3ex', { allowAgain: true });
      return;
    }
    // Không chọn ảnh nào: giữ thao tác cũ — đưa TẤT CẢ ảnh sang Bước 3 làm cảnh người thật.
    // Đã đưa vào Bước 3 rồi mà bấm nữa là THÊM các cảnh mới vào Bước 3: phải xác nhận trước để khỏi trùng cảnh.
    const already = state.items.some((x) => normalizeGot(x).s3);
    if (already && !confirm('Các ảnh này đã được đưa vào Bước 3 rồi. Có chắc muốn đưa thêm vào Bước 3 nữa không?')) return;
    const todo = (already ? state.items : state.items.filter((x) => !normalizeGot(x).s3)).map((x) => x.index);
    importIndexes(todo, 's3', { allowAgain: already });
  };
  // Gửi ảnh cảnh đang chọn vào _tamcanh để gửi kèm Telegram cùng ảnh xóa logo của dự án.
  const canhBtn = document.getElementById('socialCanh');
  if (canhBtn) canhBtn.onclick = async () => {
    const selected = state.items.filter((x) => x.sel);
    if (!selected.length) { toast('Hãy bấm “Chọn ảnh này” ở từng ảnh muốn gửi làm ảnh cảnh.', 'warn'); return; }
    canhBtn.disabled = true;
    try {
      const r = await api('POST', `/api/projects/${S.p.id}/social/scene-images`, { sessionId: state.sessionId, indexes: selected.map((x) => x.index) });
      setStatus(`Đã lưu ${r.count} ảnh cảnh. Ảnh cảnh sẽ được gửi kèm Telegram cùng ảnh xóa logo của dự án.`, 'ok');
      toast(`Đã gửi ${r.count} ảnh cảnh của dự án.`, 'ok');
    } catch (er) {
      setStatus(er.message, 'err');
      fail(er);
    } finally { canhBtn.disabled = false; }
  };
  const videoCanhBtn = document.getElementById('videoCanh');
  if (videoCanhBtn) videoCanhBtn.onclick = async () => {
    const selected = state.captures.filter((x) => x.sel);
    if (!selected.length) { toast('Hãy bấm “Chọn cảnh này” ở từng cảnh muốn gửi làm ảnh cảnh.', 'warn'); return; }
    videoCanhBtn.disabled = true;
    try {
      const r = await api('POST', `/api/projects/${S.p.id}/social/scene-images`, { captures: selected.map((x) => x.name) });
      videoSetStatus(`Đã lưu ${r.count} ảnh cảnh. Ảnh cảnh sẽ được gửi kèm Telegram cùng ảnh xóa logo của dự án.`, 'ok');
      toast(`Đã gửi ${r.count} ảnh cảnh của dự án.`, 'ok');
    } catch (er) {
      videoSetStatus(er.message, 'err');
      fail(er);
    } finally { videoCanhBtn.disabled = false; }
  };
  const skipBtn = document.getElementById('socialSkip');
  if (skipBtn) skipBtn.onclick = async () => {
    try {
      await api('POST', `/api/projects/${S.p.id}/social/cleanup`).catch(() => {});
      S.p = await api('PATCH', `/api/projects/${S.p.id}`, { social: { url: state.url || '', platform: state.platform, done: true }, stage: 1 });
      S.stage = 1; S.socialTab = false;
      renderMain();
      toast('Đã sang Bước 1.', 'ok');
    } catch (er) { fail(er); }
  };

  const modeCb = document.getElementById('socialVideoMode');
  if (modeCb) modeCb.onchange = () => {
    state.videoMode = !!modeCb.checked;
    applyMode();
    saveSocialLink();
  };
  document.querySelectorAll('#videoPlatform button').forEach((b) => {
    b.onclick = () => setVideoPlatform(b.dataset.platform);
  });
  const videoFetchBtn = document.getElementById('videoFetch');
  if (videoFetchBtn) videoFetchBtn.onclick = doVideoFetch;
  const videoUrlEl = document.getElementById('videoUrl');
  if (videoUrlEl) {
    videoUrlEl.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); doVideoFetch(); } };
    let tmr = null;
    videoUrlEl.oninput = (e) => {
      const v = e.target.value;
      state.videoUrl = v.trim();
      if (/instagram\.com/i.test(v)) setVideoPlatform('instagram', false);
      else if (/tiktok\.com/i.test(v)) setVideoPlatform('tiktok', false);
      clearTimeout(tmr);
      tmr = setTimeout(() => saveSocialLink(), 500);
    };
  }
  const capBtn = document.getElementById('videoCapture');
  if (capBtn) capBtn.onclick = async () => {
    const v = player();
    if (!v || !v.videoWidth) { videoSetStatus('Video chưa sẵn sàng. Đợi video tải xong rồi chụp.', 'warn'); return; }
    if (state.captures.length >= 40) { videoSetStatus('Đã đủ 40 cảnh chụp. Hãy chọn bớt hoặc xoá bớt rồi chụp tiếp.', 'warn'); return; }
    capBtn.disabled = true;
    try { v.pause(); } catch (_) {}
    const at = v.currentTime || 0;
    try {
      await waitForVideoFrame(v);
      const dataUrl = await captureVideoFrame(v);
      videoSetStatus('Đang lưu cảnh chụp…');
      const r = await api('POST', `/api/projects/${S.p.id}/social/capture`, { dataUrl });
      state.captures.push({ name: r.name, url: r.url, width: r.width, height: r.height, time: at, imported: false, busy: false, got: { s1: false, s2: false, s3: false } });
      renderCaps();
      videoSetStatus(`Đã chụp cảnh ${state.captures.length} tại ${fmtVideoTime(at)}. Bấm “Chọn cảnh này” để chọn, rồi bấm Đưa vào Bước 1/2 ở hàng nút.`, 'ok');
    } catch (er) {
      videoSetStatus(er.message, 'err');
    } finally {
      capBtn.disabled = false;
    }
  };
  const backBtn = document.getElementById('videoBack');
  if (backBtn) backBtn.onclick = () => seekVideoBy(-0.1);
  const fwdBtn = document.getElementById('videoFwd');
  if (fwdBtn) fwdBtn.onclick = () => seekVideoBy(0.1);
  const clearCapsBtn = document.getElementById('videoClearCaps');
  if (clearCapsBtn) clearCapsBtn.onclick = async () => {
    if (!state.captures.length) return;
    if (!confirm('Xoá tất cả ảnh chụp chưa chọn? Video đang xem vẫn giữ nguyên.')) return;
    try {
      await api('POST', `/api/projects/${S.p.id}/social/captures/clear`).catch(() => {});
      state.captures = [];
      renderCaps();
      videoSetStatus('Đã xoá ảnh chụp. Video vẫn giữ nguyên để bạn chụp lại.', 'ok');
    } catch (er) { videoSetStatus(er.message, 'err'); }
  };
  const capTo1Btn = document.getElementById('videoTo1');
  if (capTo1Btn) capTo1Btn.onclick = () => sendSelectedCaptures('s1');
  const capTo2Btn = document.getElementById('videoTo2');
  if (capTo2Btn) capTo2Btn.onclick = () => sendSelectedCaptures('s2');
  const videoTo3Btn = document.getElementById('videoTo3');
  if (videoTo3Btn) videoTo3Btn.onclick = () => {
    if (!state.captures.length) { toast('Chưa có cảnh chụp nào để đưa sang Bước 3.', 'ok'); return; }
    // Có cảnh đang bấm chọn: chỉ đưa các cảnh đó sang mục ẢNH PHỤ KIỆN của Bước 3.
    const selected = state.captures.filter((x) => x.sel);
    if (selected.length) {
      importCaptures(selected.map((x) => x.name), 's3ex', { allowAgain: true });
      return;
    }
    // Không chọn cảnh nào: đưa TẤT CẢ cảnh chụp sang Bước 3 như cũ.
    const already = state.captures.some((c) => normalizeGot(c).s3);
    if (already && !confirm('Các cảnh này đã được đưa vào Bước 3 rồi. Có chắc muốn đưa thêm vào Bước 3 nữa không?')) return;
    const todo = (already ? state.captures : state.captures.filter((c) => !normalizeGot(c).s3)).map((c) => c.name);
    importCaptures(todo, 's3', { allowAgain: already });
  };

  // Khôi phục trạng thái đã có (nếu vừa refresh xong) để không mất lưới ảnh đã đọc.
  setPlatform(state.platform, false);
  const urlInput = document.getElementById('socialUrl');
  if (urlInput && state.url) urlInput.value = state.url;
  setVideoPlatform(state.videoPlatform, false);
  const videoInput = document.getElementById('videoUrl');
  if (videoInput && state.videoUrl) videoInput.value = state.videoUrl;
  bindPlayer();
  renderGrid();
  renderCaps();
  if (state.video?.url) setPlayer(state.video.url);
  applyVideoFrameRatio();
  applyMode();
  if (state.items.length) setStatus(`Tìm thấy ${state.items.length} ảnh. Bấm “Chọn ảnh này” ở từng ảnh, rồi bấm Đưa sang Bước 1/2.`, 'ok');
  if (state.captures.length) videoSetStatus(`Đang có ${state.captures.length} cảnh chụp. Bấm “Chọn cảnh này” để chọn, rồi bấm Đưa vào Bước 1/2 ở hàng nút.`, 'ok');
}

async function openPromptTemplatesModal() {
  const t = await api('GET', '/api/templates');
  const stage = (n, key, label) => `
    <label class="lbl" for="tpl${n}"><b>Bước ${n}</b> — ${esc(label)}</label>
    <textarea id="tpl${n}" rows="6" spellcheck="false" style="width:100%;min-height:120px;resize:vertical">${esc(t?.[key]?.vi || '')}</textarea>`;
  const m = modal(`<h3>Thay đổi câu lệnh mặc định</h3>
    <div class="hint" style="margin:0 0 10px">3 câu lệnh này sẽ là <b>mặc định cho sản phẩm mới</b> (sản phẩm đã tạo giữ nguyên câu lệnh của nó).</div>
    ${stage(1, 'stage1', 'Tách trang phục')}
    ${stage(2, 'stage2', 'Ghép KOC mặc trang phục')}
    ${stage(3, 'stage3', 'Ghép vào cảnh thật (dùng chung)')}
    <div class="foot">
      <button class="btn" id="tplCancel">Đóng</button>
      <button class="btn primary" id="tplSave">Lưu câu lệnh</button>
    </div>`, true);
  $('#tplCancel').onclick = m.close;
  $('#tplSave').onclick = async () => {
    const next = {
      ...t,
      stage1: { ...(t.stage1 || {}), vi: $('#tpl1').value },
      stage2: { ...(t.stage2 || {}), vi: $('#tpl2').value },
      stage3: { ...(t.stage3 || {}), vi: $('#tpl3').value },
    };
    try {
      await api('POST', '/api/templates', next);
      m.close();
      toast('Đã lưu câu lệnh mặc định cho 3 bước.', 'ok');
    } catch (er) { fail(er); }
  };
}

// ---------- cài đặt Flow (bánh răng ở Bước 3) ----------
// Gom các cài đặt ảnh hưởng trực tiếp lúc chạy Flow vào một chỗ cho tiện: model, số lượt chạy,
// số ảnh 2K tải song song, chế độ nhanh, giới hạn tab, lấy bản 2K nét, tự dọn installer.
async function openFlowSettings() {
  S.cfg = await api('GET', '/api/config');
  const c = S.cfg || {};
  const newOnes = flowNewModels();
  const m = modal(`<h3>Cài đặt Flow</h3>
    <div class="hint" style="margin:0 0 8px">Áp dụng ngay cho các lượt chạy tiếp theo. Cài đặt này nằm ở Bước 3 cho tiện, không cần vào Cài đặt chung.</div>
    <label class="lbl" for="fmModel">Model tạo ảnh trên Flow</label>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
      <span style="flex:1;min-width:0">${flowModelSelectHtml('fmModel')}</span>
      <button class="btn ghost sm" id="fmProbe" type="button" data-tip="Mở Flow đọc danh sách model hiện có để phát hiện model mới">Kiểm tra model mới</button>
    </div>
    <div class="hint" id="fmProbeState">${newOnes.length
      ? `Flow có model mới: <b>${newOnes.map(esc).join(', ')}</b> — đã có sẵn trong ô chọn ở trên.`
      : 'Tool luôn chọn đúng model này trên tab Flow (theo tên, không theo vị trí).'}</div>
    <label class="lbl" for="fmPar">Số tab Flow chạy song song trên MỖI trình duyệt</label>
    <input id="fmPar" type="number" min="1" max="4" value="${c.maxParallelRuns ?? 4}">
    <div class="hint">Tối đa 4 tab/trình duyệt × 3 trình duyệt = 12 tab Flow cùng lúc. Khuyên dùng 4; nếu Flow báo hoạt động bất thường hãy giảm xuống.</div>
    <label class="lbl" for="fm2k">Số ảnh 2K tải cùng lúc (các cảnh chạy song song)</label>
    <input id="fm2k" type="number" min="1" max="16" value="${c.concurrent2k ?? 3}">
    <div class="hint">Khuyên dùng 2–3. Cao quá (8+) dễ bị Flow cảnh báo, treo hoặc fail ảnh 2K; máy yếu càng nên để thấp.</div>
    <label class="lbl" style="display:flex;gap:8px;align-items:flex-start;font-weight:500"><input id="fmFast" type="checkbox" ${c.fastMode ? 'checked' : ''} style="margin-top:3px"><span><b>Chế độ nhanh</b>: giảm delay giữa thao tác và bỏ bước kiểm tra thứ tự ảnh trong Flow. Nhanh hơn ~10–20 s/lượt nhưng <b>tăng nguy cơ Flow cảnh báo spam</b>. Chỉ bật khi đã ổn định.</span></label>
    <label class="lbl" for="fmTabs">Giới hạn tab ${esc(flowBrowserLabel())} đang mở cùng lúc</label>
    <input id="fmTabs" type="number" min="4" max="32" value="${c.maxChromeTabs ?? 12}">
    <div class="hint">Tránh hết RAM khi chạy nhiều cảnh + tải 2K song song. Khuyên dùng 12.</div>
    <label class="lbl" style="display:flex;gap:8px;align-items:flex-start;font-weight:500"><input id="fmHq" type="checkbox" ${c.hqIntermediate !== false ? 'checked' : ''} style="margin-top:3px"><span>Lấy <b>bản 2K nét</b> cho ảnh đã chọn ở bước 1 và 2 trước khi dùng cho bước sau (ảnh đầu vào nét hơn, kết quả cuối nét hơn). Mỗi ảnh đã chọn tốn thêm vài giây.</span></label>
    <label class="lbl" style="display:flex;gap:8px;align-items:flex-start;font-weight:500"><input id="fmAutoClean" type="checkbox" ${c.autoCleanOldInstallers !== false ? 'checked' : ''} style="margin-top:3px"><span><b>Tự dọn file cài đặt cũ</b>: sau khi bản mới mở lại, xóa file installer vừa tải và các installer cũ trong thư mục <code>dist</code> (chỉ giữ bản mới nhất). Không đụng vào dự án/ảnh của bạn.</span></label>
    <div class="foot"><button class="btn" id="fmCancel">Đóng</button><button class="btn primary" id="fmSave">Lưu</button></div>`, true);
  $('#fmCancel').onclick = m.close;
  $('#fmProbe').onclick = async () => {
    const btn = $('#fmProbe'); const orig = btn.textContent; btn.disabled = true; btn.textContent = 'Đang kiểm tra…';
    try {
      const r = await api('POST', '/api/flow/probe-models');
      S.cfg = await api('GET', '/api/config');
      const sel = $('#fmModel');
      if (sel) {
        const cur = sel.value;
        const opts = flowModelOptions();
        sel.innerHTML = opts.map((x) => `<option value="${esc(x)}">${esc(x)}</option>`).join('');
        sel.value = opts.includes(cur) ? cur : flowModelName();
      }
      const detected = Array.isArray(r.models) ? r.models.length : 0;
      const fresh = flowNewModels();
      const st = $('#fmProbeState');
      if (st) st.innerHTML = fresh.length
        ? `Flow có model mới: <b>${fresh.map(esc).join(', ')}</b> — đã có sẵn trong ô chọn ở trên.`
        : `Flow hiện có ${detected} model, không có model mới.`;
      toast(fresh.length ? `Flow có model mới: ${fresh.join(', ')}` : 'Không có model mới trên Flow.', fresh.length ? 'ok' : '');
      // Vẽ lại Bước 3 để banner “Flow có model mới” hiện ngay (hộp thoại vẫn mở).
      if (S.p) renderMain();
    } catch (er) { fail(er); }
    finally { btn.disabled = false; btn.textContent = orig; }
  };
  $('#fmSave').onclick = async () => {
    const sel = $('#fmModel');
    const model = sel ? sel.value : flowModelName();
    const models = [...new Set([...flowModelOptions(), model])];
    // Ô số trống/chữ sẽ thành NaN → server bỏ qua âm thầm nhưng vẫn báo "đã lưu". Chặn ngay tại đây.
    const numField = (id, min, max, label) => {
      const raw = String($('#' + id)?.value ?? '').trim();
      const n = Number(raw);
      if (!raw || !Number.isFinite(n) || n < min || n > max) {
        throw new Error(`${label} phải là số từ ${min} đến ${max}.`);
      }
      return Math.round(n);
    };
    let maxParallelRuns, concurrent2k, maxChromeTabs;
    try {
      maxParallelRuns = numField('fmPar', 1, 8, 'Số lượt Flow chạy cùng lúc');
      concurrent2k = numField('fm2k', 1, 16, 'Số ảnh 2K tải cùng lúc');
      maxChromeTabs = numField('fmTabs', 4, 32, 'Giới hạn tab đang mở');
    } catch (er) { toast(er.message, 'err'); return; }
    try {
      await api('POST', '/api/config', {
        flowModel: model,
        flowModels: models,
        maxParallelRuns,
        concurrent2k,
        fastMode: $('#fmFast').checked,
        maxChromeTabs,
        hqIntermediate: $('#fmHq').checked,
        autoCleanOldInstallers: $('#fmAutoClean').checked,
      });
      S.cfg = await api('GET', '/api/config');
      m.close();
      renderMain();
      toast('Đã lưu cài đặt Flow.', 'ok');
    } catch (er) { fail(er); }
  };
}

// ---------- cài đặt ----------
// Cài đặt đang mở có ô nào sửa tay mà chưa bấm Lưu không? Dùng để xác nhận trước khi
// hộp thoại cập nhật thay thế nội dung #modal (hai hộp thoại dùng chung một phần tử).
function settingsHasUnsavedChanges() {
  if (!$('#cCheckUpdate')) return false; // không đang mở Cài đặt
  const c = S.cfg || {};
  const val = (id, fallback) => {
    const el = $('#' + id);
    return el ? (el.type === 'checkbox' ? el.checked : el.value) : fallback;
  };
  const fixed = !!c.fixedOutputRoot;
  if (!fixed && String(val('cOut', c.outputRoot ?? '')) !== String(c.outputRoot ?? '')) return true;
  if (String(val('cChrome', c.chromePath ?? '')) !== String(c.chromePath ?? '')) return true;
  // Các ô Telegram / công tắc cũng là thay đổi thật: đóng mà không lưu thì phải hỏi.
  if (String(val('cTgToken', c.telegramBotToken ?? '')) !== String(c.telegramBotToken ?? '')) return true;
  if (String(val('cTgChatId', c.telegramChatId ?? '')) !== String(c.telegramChatId ?? '')) return true;
  if (!!val('cTgAuto', c.telegramAutoSend !== false) !== (c.telegramAutoSend !== false)) return true;
  if (!!val('cTgAutoDelete', c.autoDeleteSentProjects !== false) !== (c.autoDeleteSentProjects !== false)) return true;
  return false;
}

$('#btnSettings').onclick = async () => {
  // Máy chủ đang khởi động lại / lỗi mạng: báo rõ, không im lặng làm nút như "không có tác dụng".
  try { S.cfg = await api('GET', '/api/config'); } catch (er) { fail(er); return; }
  try { const v = await api('GET', '/api/version'); if (v.version) { const el = $('#appVer'); if (el) el.textContent = 'v' + v.version; } } catch (_) {} const c = S.cfg;
  const fixed = !!c.fixedOutputRoot;
  const browserList = Array.isArray(c.flowBrowsers) && c.flowBrowsers.length ? c.flowBrowsers : [
    { id: 'chrome', label: 'Google Chrome', installed: true },
    { id: 'brave', label: 'Brave', installed: false },
    { id: 'coccoc', label: 'Cốc Cốc', installed: false },
  ];
  const browserRadios = browserList.map((b) => `<label class="lbl" style="display:flex;gap:8px;align-items:flex-start;font-weight:500;margin:4px 0;${b.installed ? '' : 'opacity:.55'}" ${b.installed ? '' : 'data-tip="Chưa tìm thấy trình duyệt này trên máy"'}><input type="radio" name="flowBrowser" value="${esc(b.id)}" ${(c.flowBrowser || 'chrome') === b.id ? 'checked' : ''} ${b.installed ? '' : 'disabled'} style="margin-top:3px"><span><b>${esc(b.label)}</b> — ${b.installed ? 'Đã tìm thấy trên máy này' : 'Chưa tìm thấy trên máy này'}</span></label>`).join('');
  const m = modal(`<h3>Cài đặt</h3>
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 12px">
      <span class="hint" style="margin:0">Phiên bản hiện tại: <b id="cVer">v${esc(CURRENT_VERSION || '...')}</b></span>
      <button class="btn outline sm" id="cCheckUpdate" type="button" data-tip="Kiểm tra xem có phiên bản mới không">Kiểm tra phiên bản mới</button>
    </div>
    <label class="lbl" for="cOut">Thư mục lưu ảnh 2K (mỗi sản phẩm tự tạo thư mục con)</label>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <input id="cOut" style="flex:1;min-width:0" value="${esc(c.outputRoot)}" spellcheck="false" ${fixed ? 'readonly' : ''}>
      <button class="btn ghost sm" id="cOutOpen" type="button" data-tip="Mở thư mục này trong Windows Explorer">Mở thư mục</button>
      ${fixed ? '' : `<button class="btn ghost sm" id="cOutPick" type="button" data-tip="Mở hộp chọn thư mục của Windows">Chọn thư mục…</button>
      <button class="btn ghost sm" id="cOutDef" type="button" data-tip="Trả về thư mục output mặc định nằm trong thư mục tool">Mặc định</button>`}
    </div>
    <div class="hint ${fixed ? '' : 'warn'}">${fixed
      ? 'Trên máy này thư mục ảnh được <b>cố định</b> ở <code>E:\\FlowLookbook\\output</code> — không đổi được từ Cài đặt.'
      : (c.outputRootChosen
        ? 'Nên để <b>mặc định</b> ở thư mục <b>output</b> trong thư mục tool. Chỉ đổi sang ổ khác khi bạn thật sự muốn (ví dụ ổ C sắp đầy). Tránh chọn ổ ngoài / USB vì rút ra giữa chừng có thể làm hỏng ảnh đang tải.'
        : '<b>Chưa chọn thư mục lưu ảnh.</b> Bấm “Chọn thư mục…” rồi Lưu để ảnh 2K đi đúng chỗ.')}</div>
    <fieldset style="margin:12px 0 0;padding:10px 12px;border:1px solid var(--line);border-radius:8px">
      <legend style="padding:0 6px;font-weight:600">Trình duyệt mở Flow</legend>
      ${browserRadios}
      <div class="hint" style="margin-top:6px">Tích vào một trình duyệt là tool <b>tự kết nối ngay</b>: đóng trình duyệt cũ, mở trình duyệt mới chạy ngầm với tab Flow. Mỗi trình duyệt cần đăng nhập Google/Flow riêng ở lần đầu dùng.</div>
    </fieldset>
    <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;align-items:center">
      <button class="btn ghost sm" id="cBackup" type="button" data-tip="Sao lưu toàn bộ dữ liệu (dự án + ảnh) vào thư mục backups trong data/">Sao lưu dữ liệu</button>
      <span class="hint" style="margin:0;align-self:center">${c.lastBackupAt ? 'Lần sao lưu gần nhất: ' + new Date(c.lastBackupAt).toLocaleString('vi-VN') : 'Chưa sao lưu lần nào.'}</span>
    </div>
    <div style="display:flex;gap:8px;margin-top:8px;align-items:center;flex-wrap:wrap">
      <button class="btn ghost sm" id="cPrompts" type="button" data-tip="Sửa câu lệnh mặc định cho Bước 1, 2, 3">Thay đổi câu lệnh…</button>
      <span class="hint" style="margin:0">Câu lệnh mặc định cho sản phẩm mới.</span>
    </div>
    <div class="hint" style="margin-top:10px">Cài đặt chạy Flow (model, số lượt chạy cùng lúc, tải 2K, chế độ nhanh…) đã chuyển vào <b>Bước 3 → nút Cài đặt Flow (bánh răng)</b>.</div>
    <fieldset style="margin:12px 0 0;padding:10px 12px;border:1px solid var(--line);border-radius:8px">
      <legend style="padding:0 6px;font-weight:600">Telegram — gửi ảnh sau khi xóa logo</legend>
      <label class="lbl" for="cTgToken">Bot Token</label>
      <input id="cTgToken" style="width:100%" value="${esc(c.telegramBotToken || '')}" spellcheck="false" autocomplete="off" placeholder="123456789:AA... (lấy từ @BotFather)">
      <label class="lbl" for="cTgChatId">Chat ID</label>
      <input id="cTgChatId" style="width:100%" value="${esc(c.telegramChatId || '')}" spellcheck="false" autocomplete="off" placeholder="Ví dụ 123456789 hoặc -1001234567890">
      <label class="lbl" style="display:flex;gap:8px;align-items:flex-start;font-weight:500;margin-top:8px"><input id="cTgAuto" type="checkbox" ${c.telegramAutoSend !== false ? 'checked' : ''} style="margin-top:3px"><span><b>Tự gửi khi dự án xong</b>: chọn ảnh cuối cùng là gửi <b>toàn bộ ảnh trong <code>anhdaxoalogo</code></b> lên Telegram theo album 10 ảnh (tệp giữ nguyên 2K) với chú thích <code>dự án &lt;số&gt; - ngày/tháng/năm</code>. Mỗi dự án chỉ gửi 1 lần/ngày, các dự án xếp hàng gửi lần lượt.</span></label>
      <label class="lbl" style="display:flex;gap:8px;align-items:flex-start;font-weight:500;margin-top:8px"><input id="cTgAutoDelete" type="checkbox" ${c.autoDeleteSentProjects !== false ? 'checked' : ''} style="margin-top:3px"><span><b>Tự xóa dự án ngay sau khi gửi Telegram xong</b>: gửi đủ toàn bộ ảnh lên Telegram là tool xóa luôn dự án khỏi tool và xóa thư mục ảnh trong <code>output</code> trong cùng ngày. Dự án <b>chưa gửi Telegram thì không bị xóa</b>. Tên dự án đã gửi trong ngày được giữ lại để không tạo trùng (ví dụ đã gửi “dự án 1” thì hôm nay không tạo lại “dự án 1”).</span></label>
      <div class="hint" style="margin-top:6px">Để trống Bot Token/Chat ID nếu chưa muốn gửi. Ảnh gửi dạng Document nên không bị Telegram nén; mỗi album tối đa 10 ảnh.</div>
    </fieldset>
    <details class="adv"><summary>Nâng cao</summary>
      <label class="lbl" for="cChrome">Đường dẫn ${esc(flowBrowserLabel())}</label><input id="cChrome" style="width:100%" value="${esc(c.chromePath)}" placeholder="Để trống — tool tự tìm ${esc(flowBrowserLabel())}" ${(c.flowBrowser || 'chrome') === 'chrome' ? '' : 'disabled'}>
      <div class="hint">Tool điều khiển Flow bằng cửa sổ <b>${esc(flowBrowserLabel())}</b> riêng (theo lựa chọn ở mục Trình duyệt mở Flow phía trên). Bình thường bạn <b>để trống</b> — ô đường dẫn này chỉ áp cho Google Chrome khi Chrome cài ở chỗ không mặc định${(c.flowBrowser || 'chrome') === 'chrome' ? '' : '; trình duyệt đang chọn không phải Chrome nên ô này tạm khoá'}.</div>
    </details>
    <div class="foot"><button class="btn" id="sCancel">Đóng</button><button class="btn primary" id="sOk">Lưu</button></div>`, true);
  // Đóng Cài đặt khi còn ô sửa tay chưa Lưu: hỏi trước, tránh mất Token/Chat ID vừa dán.
  const closeSettings = () => {
    if (settingsHasUnsavedChanges() && !confirm('Có thay đổi trong Cài đặt chưa được lưu. Đóng mà không lưu?')) return;
    m.close();
  };
  $('#sCancel').onclick = closeSettings;
  m.el.onmousedown = (e) => { if (e.target === m.el) closeSettings(); };
  activeModalClose = closeSettings; // phím Esc cũng hỏi như bấm Đóng
  // Đổi thư mục: mở hộp chọn của Windows (chỉ có khi chạy trong app); bản web thì gõ/dán đường dẫn.
  // Máy có đường dẫn cố định thì ẩn hẳn 2 nút này.
  if (!fixed) {
    $('#cOutDef').onclick = () => { $('#cOut').value = c.defaultOutputRoot || c.outputRoot; };
    $('#cOutPick').onclick = async () => {
      if (!window.flowBridge?.pickFolder) { toast('Bản chạy trên trình duyệt không mở được hộp chọn thư mục. Bạn hãy gõ hoặc dán đường dẫn vào ô trên.', ''); return; }
      try { const dir = await window.flowBridge.pickFolder($('#cOut').value.trim()); if (dir) $('#cOut').value = dir; } catch (er) { fail(er); }
    };
  }
  document.querySelectorAll('input[name="flowBrowser"]').forEach((r) => {
    r.onchange = async () => {
      if (!r.checked) return;
      const prev = c.flowBrowser || 'chrome';
      const label = browserList.find((b) => b.id === r.value)?.label || r.value;
      try {
        const res = await api('POST', '/api/flow/browser', { type: r.value });
        S.cfg = { ...(S.cfg || {}), flowBrowser: r.value };
        toast(res.loggedIn
          ? `Đã kết nối ${label} — Flow đã sẵn sàng.`
          : `Đã mở ${label} với tab Flow. Hãy đăng nhập Google/Flow trong cửa sổ đó nếu được hỏi.`, 'ok', { duration: 12000 });
        refreshFlow();
      } catch (er) {
        const back = document.querySelector(`input[name="flowBrowser"][value="${prev}"]`);
        if (back) back.checked = true;
        fail(er);
      }
    };
  });
  $('#cOutOpen').onclick = async () => {
    try { await api('POST', '/api/output/open', { dir: $('#cOut').value.trim() }); }
    catch (er) { fail(er); }
  };
  $('#sOk').onclick = async () => {
    const payload = { chromePath: $('#cChrome').value, telegramBotToken: $('#cTgToken').value, telegramChatId: $('#cTgChatId').value, telegramAutoSend: $('#cTgAuto').checked, autoDeleteSentProjects: $('#cTgAutoDelete').checked };
    if (!fixed) payload.outputRoot = $('#cOut').value;
    try { await api('POST', '/api/config', payload); m.close(); S.cfg = await api('GET', '/api/config').catch(() => S.cfg); syncLogoToggle(); toast('Đã lưu cài đặt.', 'ok'); } catch (er) { fail(er); }
  };
  $('#cCheckUpdate').onclick = async () => {
    const btn = $('#cCheckUpdate'); const orig = btn.textContent; btn.disabled = true; btn.textContent = 'Đang kiểm tra…';
    // showUpdateDialog() sẽ tự hỏi xác nhận nếu các ô Cài đặt đang có thay đổi chưa Lưu.
    try { await checkUpdate(true); } catch (er) { toast(friendlyUpdateError(er), 'err'); } finally { btn.disabled = false; btn.textContent = orig; }
  };
  $('#cBackup').onclick = async () => { const btn = $('#cBackup'); const orig = btn.textContent; btn.disabled = true; btn.textContent = 'Đang sao lưu…'; try { const r = await api('POST', '/api/backup'); toast('Đã sao lưu vào: ' + r.path, 'ok', { duration: 10000, action: { label: 'Mở thư mục sao lưu', title: 'Mở thư mục chứa các bản sao lưu', onClick: () => api('POST', '/api/backup/open') } }); } catch (er) { fail(er); } finally { btn.disabled = false; btn.textContent = orig; } };
  $('#cPrompts').onclick = async () => {
    try { await openPromptTemplatesModal(); } catch (er) { fail(er); }
  };
};

// ---------- cập nhật ----------
// Đọc version.json từ link đặt sẵn trong server.js. Không cần người dùng cấu hình gì.
const UPDATE_TIMEOUT_MS = 15000;
// Không đặt timeout cho tải/cài installer: file ~118 MB có thể tải rất lâu tuỳ mạng.
// Giao diện cứ hiện tiến độ; chỉ báo lỗi khi Electron báo lỗi thật (HTTP lỗi, file hỏng, NSIS thất bại).

// fetch có AbortController: mạng treo thì tự hủy sau 15s, không để nút kẹt "Đang…".
async function fetchWithTimeout(url, opt = {}, ms = UPDATE_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...(opt || {}), signal: ctrl.signal });
  } catch (er) {
    if (er?.name === 'AbortError') throw new Error('Kết nối quá lâu (quá 15 giây). Vui lòng kiểm tra mạng rồi thử lại.');
    throw er;
  } finally {
    clearTimeout(timer);
  }
}
// Mọi lỗi cập nhật đều đổi sang tiếng Việt thân thiện trước khi hiện toast (không lọt AbortError/SyntaxError).
function friendlyUpdateError(er) {
  const name = er?.name || '';
  const msg = String(er?.message || er || '');
  if (name === 'AbortError' || /quá 15 giây/i.test(msg)) return msg;
  if (name === 'SyntaxError' || /unexpected token|invalid json|is not valid json/i.test(msg)) return 'Thông tin cập nhật từ máy chủ không đúng định dạng. Vui lòng thử lại sau.';
  if (/failed to fetch|networkerror|network request failed|load failed|timeout/i.test(msg)) return 'Không kết nối được máy chủ cập nhật. Vui lòng kiểm tra mạng rồi thử lại.';
  if (/^HTTP \d+/.test(msg)) return 'Không tải được thông tin cập nhật (' + msg + '). Vui lòng thử lại sau.';
  if (/^không tải được|^file thông tin|^tải bản cài đặt|^cài đặt quá lâu/i.test(msg)) return msg;
  return 'Kiểm tra cập nhật thất bại. Vui lòng thử lại sau.';
}

const normalizeVersion = (v) => String(v ?? '').trim().replace(/^v(?=\d)/i, '');
const cacheBusted = (url) => {
  const sep = String(url).includes('?') ? '&' : '?';
  return String(url) + sep + '_t=' + Date.now();
};
// raw.githubusercontent.com có CDN cache ~5 phút. Khi manifest trả bản cũ, hỏi thẳng
// GitHub Releases API (không đi qua CDN đó) để không bỏ sót bản vừa phát hành.
function latestReleaseApiUrl(manifestUrl) {
  const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/[^/]+\/version\.json(?:[?#].*)?$/i.exec(String(manifestUrl || ''));
  return m ? `https://api.github.com/repos/${m[1]}/${m[2]}/releases/latest` : '';
}
function parseManifestInfo(data) {
  const version = normalizeVersion(data?.version);
  const url = String(data?.url ?? '').trim();
  if (!version || !/^https:\/\//i.test(url)) throw new Error('File thông tin cập nhật không đúng định dạng.');
  return { version, url, notes: String(data?.notes ?? '').trim() || 'Bản cập nhật mới.' };
}
function parseLatestRelease(release) {
  const version = normalizeVersion(release?.tag_name);
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const installer = assets.find((a) => /\.exe$/i.test(a?.name ?? '') && /setup|installer/i.test(a?.name ?? ''))
    || assets.find((a) => /\.exe$/i.test(a?.name ?? ''))
    || assets.find((a) => /setup|installer/i.test(a?.name ?? ''));
  const url = String(installer?.browser_download_url ?? '').trim();
  if (!version || !/^https:\/\//i.test(url)) throw new Error('File thông tin bản phát hành không đúng định dạng.');
  return { version, url, notes: String(release?.body ?? '').trim() || 'Bản cập nhật mới.' };
}
async function fetchUpdateJson(url, opt = {}) {
  const r = await fetchWithTimeout(cacheBusted(url), { cache: 'no-store', ...opt });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function readUpdateInfo() {
  // GitHub API là nguồn CHÍNH: raw.githubusercontent.com có CDN cache theo Accept-Encoding,
  // thêm ?_t= vẫn có thể trúng đúng biến thể nén cũ (đã reproduce trên máy này).
  let fromApi = null;
  let apiError = null;
  const apiUrl = latestReleaseApiUrl(UPDATE_MANIFEST_URL);
  if (apiUrl) {
    try { fromApi = parseLatestRelease(await fetchUpdateJson(apiUrl, { headers: { Accept: 'application/vnd.github+json' } })); }
    catch (er) { apiError = er; }
  }
  // Raw vẫn đọc để dự phòng khi API lỗi/rate-limit; nhưng không được lấn át API.
  let manifest = null;
  let manifestError = null;
  try { manifest = parseManifestInfo(await fetchUpdateJson(UPDATE_MANIFEST_URL)); }
  catch (er) { manifestError = er; }

  const candidates = [fromApi, manifest].filter(Boolean);
  if (candidates.length) {
    const best = candidates.reduce((a, b) => (compareVer(b.version, a.version) > 0 ? b : a));
    // API là nguồn quyết định. Nếu API lỗi mà raw cũng không có bản mới, KHÔNG được
    // tự tin báo "đang dùng bản mới nhất" — raw có thể đang trả biến thể cache cũ.
    if (apiError && compareVer(best.version, CURRENT_VERSION || '0') <= 0) return { ...best, uncertain: true };
    return best;
  }
  throw apiError || manifestError || new Error('Thông tin cập nhật từ máy chủ không đúng định dạng.');
}
async function checkUpdate(manual) {
  try {
    const info = await readUpdateInfo();
    if (compareVer(info.version, CURRENT_VERSION || '0') <= 0) {
      if (info.uncertain) toast('Chưa xác nhận được bản mới nhất (GitHub API tạm không truy cập). Vui lòng bấm kiểm tra lại.', 'warn', { duration: 12000 });
      else if (manual) toast('Bạn đang dùng phiên bản mới nhất (v' + (CURRENT_VERSION || '?') + ').', 'ok');
      return;
    }
    showUpdateDialog(info);
  } catch (er) {
    throw new Error(friendlyUpdateError(er));
  }
}

function showUpdateDialog(info) {
  if (S.updateDialogOpen && $('#uInstall')) return;
  S.updateDialogOpen = false;
  // #modal dùng chung với Cài đặt: đừng làm mất các ô người dùng sửa nhưng chưa bấm Lưu.
  if (settingsHasUnsavedChanges() && !confirm('Các thay đổi trong Cài đặt chưa được Lưu. Tiếp tục kiểm tra phiên bản mới?')) return;
  const m = modal(`<h3>Có phiên bản mới: v${esc(info.version)}</h3>
    <div class="hint" style="margin:0 0 6px">Phiên bản hiện tại: v${esc(CURRENT_VERSION || '?')}</div>
    <div class="update-notes">${esc(info.notes || 'Bản cập nhật mới.')}</div>
    <div id="uState" class="hint" style="margin-top:10px;min-height:20px"></div>
    <div class="foot"><button class="btn" id="uClose">Để sau</button><button class="btn primary" id="uInstall">Tải về và cập nhật</button></div>`, true);
  S.updateDialogOpen = true;
  let busy = false;
  let countingDown = false;
  let offUpdateProgress = null;
  const close = () => { if (busy) return; S.updateDialogOpen = false; activeModalClose = null; if (offUpdateProgress) { offUpdateProgress(); offUpdateProgress = null; } m.close(); };
  activeModalClose = close; // Esc phải gọi close() này (chặn lúc busy + xóa cờ), không chỉ ẩn div
  $('#uClose').onclick = close;
  m.el.onmousedown = (e) => { if (e.target === m.el) close(); };

  // Một nút duy nhất: tải → cài → đếm ngược 3s → đóng app để hoàn tất cài đặt.
  $('#uInstall').onclick = async () => {
    const btn = $('#uInstall');
    const state = $('#uState');
    if (busy) return;
    busy = true;
    $('#uClose').style.display = 'none';
    btn.disabled = true;
    btn.textContent = 'Đang tải…';
    try {
      if (!window.flowBridge?.downloadUpdate) {
        window.open(info.url, '_blank');
        S.updateDialogOpen = false; activeModalClose = null; m.close();
        return;
      }
      if (offUpdateProgress) offUpdateProgress(); // bấm lại sau lỗi không chồng listener cũ
      offUpdateProgress = window.flowBridge.onUpdateProgress((pct) => {
        btn.textContent = pct >= 0 ? `Đang tải… ${pct}%` : 'Đang tải…';
      }) || null;
      // Không timeout ở đây. Electron trả lỗi thật thì Promise reject → catch bên dưới hiện toast.
      const file = await window.flowBridge.downloadUpdate(info.url);
      btn.textContent = 'Đang cập nhật…';
      state.textContent = 'Đã tải 100%. Đang cập nhật…';
      // Helper đã được khởi và xác nhận chạy; app vẫn mở để kịp hiện thông báo.
      await window.flowBridge.installUpdate(file, info.version);
      let n = 3;
      countingDown = true;
      const tick = () => {
        btn.textContent = n > 0 ? `Đóng sau ${n}s…` : 'Đang đóng…';
        const reopenNote = '<div style="margin-top:4px;font-size:11px;color:var(--muted)">Mở lại sau 10–20 giây; nếu chưa thấy bản mới, mở lại lần nữa.</div>';
        state.innerHTML = n > 0
          ? `App sẽ đóng sau <b>${n} giây</b> để hoàn tất cài đặt.<br>Mở lại app bằng shortcut để dùng phiên bản <b>v${esc(info.version)}</b>.${reopenNote}`
          : `Đang đóng. Mở lại app bằng shortcut để dùng phiên bản <b>v${esc(info.version)}</b>.${reopenNote}`;
        if (n > 0) { n--; setTimeout(tick, 1000); }
        else window.flowBridge?.quitForUpdate?.();
      };
      tick();
    } catch (er) {
      toast(friendlyUpdateError(er), 'err');
    } finally {
      // Lỗi/mạng treo: hiện lại "Để sau" và cho bấm thử lại. Đang đếm ngược thì giữ nguyên.
      if (!countingDown) {
        busy = false;
        const closeBtn = $('#uClose'); if (closeBtn) closeBtn.style.display = '';
        if (document.contains(btn)) { btn.disabled = false; btn.textContent = 'Thử lại'; }
        if (state && document.contains(state)) state.textContent = '';
      }
    }
  };
}

init().catch(fail);

// ---------- chú thích nhỏ khi di chuột / dùng bàn phím ----------
const tipEl = $('#tip'); let tipTarget = null;
function hideTip() { tipEl.classList.remove('show'); tipTarget = null; }
function showTip(el) {
  const text = el.dataset.tip; if (!text) return;
  tipEl.textContent = text;
  const r = el.getBoundingClientRect(); const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
  const x = Math.max(8, Math.min(innerWidth - tw - 8, r.left + r.width / 2 - tw / 2));
  // Ưu tiên hiện BÊN TRÊN như các bước khác. Chỉ các nút trên thanh tiêu đề (sát mép
  // trên) mới lật xuống dưới; còn lại luôn ở trên, sát mép 8px nếu không đủ chỗ.
  let y = r.top - th - 9;
  if (y < 8) y = el.closest('header.top') ? Math.min(innerHeight - th - 8, r.bottom + 9) : 8;
  tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
  tipEl.classList.add('show');
}
document.addEventListener('mouseover', (e) => { const el = e.target.closest?.('[data-tip]'); if (el === tipTarget) return; tipTarget = el; el ? showTip(el) : tipEl.classList.remove('show'); });
document.addEventListener('mousedown', hideTip);
document.addEventListener('scroll', hideTip, true);
document.addEventListener('focusin', (e) => { const el = e.target.closest?.('[data-tip]'); if (el) { tipTarget = el; showTip(el); } });
document.addEventListener('focusout', hideTip);

// chú thích không bị kẹt: ẩn khi chuột rời cửa sổ, khi cửa sổ mất focus, hoặc khi phần tử bị vẽ lại
document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) hideTip(); });
window.addEventListener('blur', hideTip);
setInterval(() => { if (tipTarget && !document.contains(tipTarget)) hideTip(); }, 300);

// đổi cỡ cửa sổ khi đang xem ảnh: tính lại cho vừa khung và căn giữa
window.addEventListener('resize', () => {
  if ($('#lightbox').classList.contains('hidden') || !LB.nw) return;
  const was = Math.abs(LB.s - LB.fit) < 0.002; const st = $('#lbStage').getBoundingClientRect();
  LB.fit = Math.min(1, (st.width * 0.92) / LB.nw, (st.height - 100) / LB.nh);
  if (was) { LB.s = LB.fit; LB.x = 0; LB.y = 0; }
  lbApply();
});
