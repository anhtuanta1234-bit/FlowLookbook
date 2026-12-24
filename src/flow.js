// Điều khiển Google Flow qua Chrome thật (Playwright + CDP).
// Mọi chỗ phụ thuộc giao diện Flow nằm trong file này (SEL + L + các hàm nhỏ) để dễ sửa khi Flow đổi giao diện.
// Mỗi "khóa" (key) = một dự án Flow riêng = một tab riêng. Bước 1, bước 2 và MỖI CẢNH ở bước 3 đều có khóa riêng.
const fs = require('fs');
const os = require('os');
const path = require('path');
const cfg = require('./config');
const chrome = require('./chrome');
const flowPool = require('./flow-slots');
const { validate2kFile } = require('./image');
const chromeFor = (slot) => flowPool.chromeFor(slot);

const FLOW_HOME = 'https://flow.google.com/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const human = () => { const c = cfg.get(); if (c.fastMode) return sleep(50 + Math.random() * 100); const [a, b] = c.humanDelayMs; return sleep(a + Math.random() * (b - a)); };

// ---- selector gom một chỗ ----
const SEL = {
  tile: 'flow-grid-tile-container',
};
const L = {
  newProject: (p) => p.getByRole('button', { name: /Dự án mới/ }).first(),
  composer: (p) => p.getByRole('textbox', { name: /Bạn muốn tạo/ }).first(),
  plus: (p) => p.getByRole('button', { name: /Thêm thành phần/ }).first(),
  submit: (p) => p.getByRole('button', { name: /Bắt đầu tạo/ }).first(),
  // nút cài đặt model/tỉ lệ/số ảnh; aria-label "Điều kiện kích hoạt cài đặt", chữ hiển thị chứa tên model.
  // CHỈ lấy nút ĐANG HIỆN: menu model ẩn trong DOM cũng chứa chữ "Nano Banana" — lấy nhầm sẽ tưởng đã chọn đúng model.
  // (TUYỆT ĐỐI không bấm nút "Tác nhân" bên cạnh)
  chip: (p) => p.locator('button:visible[aria-label="Điều kiện kích hoạt cài đặt"], button:visible:has-text("Nano Banana"), button:visible:has-text("Veo")').first(),
  // Flow mới: tỉ lệ khung hình là nút xổ xuống (16:9 ▾), 9:16 nằm trong menu.
  ratio: (p) => p.locator('button[aria-label^="Tỷ lệ khung hình"], button[aria-label^="Aspect ratio"]').first(),
  ratio916: (p) => p.locator('[role=menuitemradio]', { hasText: /^\s*9:16\b/ }).first(),
  reuse: (tile) => tile.getByRole('button', { name: /Sử dụng lại câu lệnh/ }).first(),
  // Giao diện Flow mới: nút "Sử dụng lại câu lệnh" nằm trong menu dấu ⋮ ("Tuỳ chọn khác") của ảnh,
  // không còn là nút riêng trên ô ảnh. Mục trong menu là thẻ span chữ nên tìm theo text.
  moreOptions: (tile) => tile.getByRole('button', { name: /Tuỳ chọn khác|Tùy chọn khác|More options/i }).first(),
  reuseMenuItem: (p) => p.locator('text=Sử dụng lại câu lệnh').first(),
};

class Lock {
  constructor() { this.p = Promise.resolve(); }
  run(fn) { const r = this.p.then(fn, fn); this.p = r.catch(() => {}); return r; }
}

class Semaphore {
  constructor(limit) { this.limit = limit; this.active = 0; this.waiters = []; }
  // Đổi giới hạn ngay khi người dùng sửa cài đặt: tăng thì đánh thức bớt việc đang chờ,
  // giảm thì các việc đang chạy cứ chạy xong rồi mới thu về đúng mức mới.
  setLimit(n) {
    const next = Math.max(1, Math.floor(n) || 1);
    this.limit = next;
    while (this.waiters.length && this.active < this.limit) {
      this.active++;
      this.waiters.shift()();
    }
  }
  async run(fn) {
    if (this.active >= this.limit) await new Promise((resolve) => this.waiters.push(resolve));
    else this.active++;
    try { return await fn(); }
    finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.active--;
    }
  }
}

// ---------------- trạng thái ----------------
const browserName = () => (chrome.browserLabel ? chrome.browserLabel() : 'Google Chrome');

async function status(slot = 0) {
  const chrome = chromeFor(slot);
  const c = cfg.get();
  const browserType = c.flowBrowser || 'chrome';
  const browserLabel = browserName();
  const http = require('http');
  const up = await new Promise((res) => {
    const r = http.get({ host: '127.0.0.1', port: chrome.currentPort ? chrome.currentPort() : c.cdpPort, path: '/json/list', timeout: 1200 }, (resp) => {
      let d = ''; resp.on('data', (x) => (d += x)); resp.on('end', () => { try { res(JSON.parse(d)); } catch (_) { res(null); } });
    });
    r.on('error', () => res(null)); r.on('timeout', () => { r.destroy(); res(null); });
  });
  if (!up) return { browser: false, loggedIn: false, browserType, browserLabel };
  const pages = up.filter((t) => t.type === 'page');
  const loggedIn = pages.some((t) => /^https:\/\/flow\.google\.com\/(project|$|\?)/.test(t.url) && !/accounts\.google/.test(t.url));
  const onLogin = pages.some((t) => /accounts\.google\.com/.test(t.url));
  return { browser: true, loggedIn, onLogin, browserType, browserLabel };
}

// Đưa cửa sổ app lên trên mà không cần cướp focus khỏi Chrome:
// Chrome vẫn full màn hình nhưng nằm dưới, không che tool.
function focusAppWindow() {
  try {
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow && BrowserWindow.getAllWindows()[0];
    if (!win || win.isDestroyed()) return;
    if (typeof win.moveTop === 'function') win.moveTop();
    win.focus();
  } catch (_) {}
}

// Hiện cửa sổ Chrome để đăng nhập / xem; còn lại tool chạy ngầm.
async function open() {
  const slot = Number.isInteger(arguments[0]) ? arguments[0] : 0;
  const chrome = chromeFor(slot);
  flowPool.markVisible(slot);
  const before = await status();
  if (slot) Object.assign(before, await status(slot).catch(() => ({ loggedIn: true })));
  await chrome.ensureBrowser({ visible: true });
  if (!before.loggedIn) {
    // Lần đầu đăng nhập: mở full màn hình nhưng để Chrome ở dưới app.
    await chrome.showWindow({ maximize: true, focus: false });
    focusAppWindow();
    await sleep(150); // Chrome có thể giành foreground muộn → đưa app lên lại
    focusAppWindow();
    return;
  }
  await chrome.showWindow({ maximize: true });
  // Đóng popup chào mừng (Next/Skip) nếu đang che trang chủ Flow.
  const home = (await chrome.getContext().catch(() => null))?.pages()
    ?.find((p) => /^https:\/\/flow\.google\.com\/?(\?|$)/.test(p.url()));
  if (home) await dismissCoachmark(home).catch(() => {});
}
const hide = (slot = 0) => chromeFor(slot).hideWindow().catch(() => {});

// Kết nối trình duyệt Flow đã chọn trong Cài đặt (Chrome/Brave/Cốc Cốc):
// đổi loại thì đóng hẳn trình duyệt cũ, mở trình duyệt mới chạy ngầm với tab Flow.
async function connectBrowser(type) {
  const want = ['chrome', 'brave', 'coccoc'].includes(type) ? type : (cfg.get().flowBrowser || 'chrome');
  const found = (chrome.listBrowsers ? chrome.listBrowsers() : []).find((b) => b.id === want);
  if (found && !found.installed) throw new Error(`Chưa tìm thấy ${found.label} trên máy này. Hãy cài trình duyệt đó rồi thử lại.`);
  if (want !== (cfg.get().flowBrowser || 'chrome')) {
    // Đổi loại trình duyệt: đóng hẳn mọi trình duyệt Flow của tool (cả các slot phụ), đổi cài đặt rồi mở lại trình duyệt chính.
    await flowPool.resetForBrowserChange().catch(() => {});
    cfg.set({ flowBrowser: want });
    // Đợi cổng CDP trống hẳn rồi mới mở trình duyệt mới (tránh nối nhầm tiến trình cũ).
    const t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      const st = await status().catch(() => ({ browser: false }));
      if (!st.browser) break;
      await sleep(300);
    }
  } else {
    cfg.set({ flowBrowser: want });
  }
  const primary = chromeFor(0);
  await primary.ensureBrowser({ visible: false });
  await primary.hideWindow().catch(() => {});
  return status();
}
// Hiện cửa sổ Chrome và đưa tới đúng dự án Flow (để người dùng tự xem/xử lý lỗi trực tiếp).
async function reveal(url, slot = 0) {
  const chrome = chromeFor(slot);
  flowPool.markVisible(slot);
  await chrome.ensureBrowser({ visible: true });
  await chrome.showWindow();
  const ctx = await chrome.getContext();
  const norm = (u) => String(u || '').split('?')[0].replace(/\/$/, '');
  const target = url || FLOW_HOME; // chưa có dự án Flow (lỗi xảy ra trước khi tạo) thì mở trang chủ Flow
  let pg = ctx.pages().find((x) => norm(x.url()) === norm(target)) || (!url ? ctx.pages().find((x) => /flow.google.com/.test(x.url())) : null);
  if (!pg) { pg = (ctx.pages().find((x) => x.url() === 'about:blank')) || await ctx.newPage(); await pg.goto(target, { waitUntil: 'domcontentloaded' }).catch(() => {}); }
  await pg.bringToFront().catch(() => {});
  // Dự án đã bị xóa/hết hạn: Flow hiện "Không tìm thấy dự án" — bấm "Quay lại dự án" để về danh sách dự án.
  // Bỏ qua nếu tab đang được một lượt chạy dùng (lượt đó tự xử lý để không cắt ngang).
  const busy = liveTabs.has(pg) || [...dlPages].some((e) => e.page === pg);
  if (!busy && (await projectNotFound(pg))) await backToProjects(pg).catch(() => {});
  // Popup chào mừng của Flow mới (Next/Skip) che trang chủ: đóng luôn cho người dùng thấy trang sạch.
  if (!busy && /flow\.google\.com/.test(pg.url())) await dismissCoachmark(pg).catch(() => {});
}

async function isLoggedIn(page) {
  if (/accounts\.google\.com/.test(page.url())) return false;
  return page.getByRole('button', { name: /Tài khoản Google|Thông tin về tài khoản/ }).first().isVisible().catch(() => false);
}

// ---------------- tab = dự án Flow ----------------
const tabs = new Map(); // key -> Promise<tab>
const liveTabs = new WeakSet(); // các tab đang được một lượt chạy dùng (không tự bấm "Quay lại dự án" trên đó)

// Flow mới bật popup chào mừng "Welcome to the new Flow homepage" (1/3, có nút Next/Skip) đè lên
// trang chủ và chắn nút "Dự án mới". Bấm "Skip" / "Bỏ qua" để đóng rồi làm tiếp như thao tác cũ.
async function dismissCoachmark(page) {
  const RE = /^(?:Skip|Bỏ qua|Bỏ qua bước này)$/i;
  let clicked = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    let hit = false;
    for (const loc of [
      page.getByRole('button', { name: RE }),
      page.getByRole('link', { name: RE }),
      page.getByText(RE),
    ]) {
      const n = Math.min(await loc.count().catch(() => 0), 5);
      for (let i = 0; i < n; i++) {
        const el = loc.nth(i);
        if (!(await el.isVisible().catch(() => false))) continue;
        if (await el.click({ force: true, timeout: 5000 }).then(() => true, () => false)) {
          hit = true;
          clicked = true;
          break;
        }
      }
      if (hit) break;
    }
    if (!hit) break;
    await sleep(300); // popup nhiều bước: bấm Skip lần nữa nếu vẫn còn
  }
  return clicked;
}

// Giao diện Flow mới ở trang chủ: phải bấm tab “Dự án” trước thì nút “Dự án mới” mới hiện ra.
// Giao diện cũ thì nút “Dự án mới” có sẵn — kiểm tra thấy thì bấm luôn, khỏi cần qua tab.
async function openProjectsTab(page) {
  await dismissCoachmark(page).catch(() => {}); // popup chào mừng có thể che tab "Dự án"
  const np = L.newProject(page);
  if (await np.isVisible().catch(() => false)) return;
  const tab = page.getByRole('tab', { name: /Dự án/ }).first();
  if (await tab.count().catch(() => 0)) {
    await tab.click({ force: true }).catch(() => {});
    await human();
  }
  await np.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
}

// Trang chủ Flow mới tải chậm hơn: chờ tín hiệu đăng nhập hiện ra (tối đa ~20 giây) thay vì kết luận sau 2 giây.
async function waitLoggedIn(page, timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await isLoggedIn(page)) return true;
    await sleep(500);
  }
  return isLoggedIn(page);
}

// Bấm "Sử dụng lại câu lệnh" cho nút Làm lại theo giao diện Flow mới:
// dấu ⋮ ("Tuỳ chọn khác") trên ảnh -> mục "Sử dụng lại câu lệnh" trong menu.
// Giao diện cũ (nút riêng trên ô ảnh) vẫn dùng làm dự phòng.
async function clickReusePrompt(p, tile) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const dots = L.moreOptions(tile);
    if (await dots.count().catch(() => 0)) {
      await tile.hover().catch(() => {});
      await dots.click().catch(async () => dots.click({ force: true }));
      await human();
      const item = L.reuseMenuItem(p);
      const seen = await item.waitFor({ state: 'visible', timeout: 6000 }).then(() => true).catch(() => false);
      if (seen) {
        await item.click().catch(async () => item.click({ force: true }));
        return true;
      }
      await p.keyboard.press('Escape').catch(() => {});
      await human();
    } else break;
  }
  // Dự phòng giao diện cũ: nút "Sử dụng lại câu lệnh" ngay trên ô ảnh.
  await tile.hover().catch(() => {});
  await L.reuse(tile).click({ force: true, timeout: 15000 });
  return true;
}

async function newFlowProject(page) {
  await page.goto(FLOW_HOME, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  if (!(await waitLoggedIn(page))) throw new Error(`Chưa đăng nhập Google trong ${browserName()} của tool. Bấm "Đăng nhập Flow" ở góc trên rồi đăng nhập.`);
  await openProjectsTab(page);
  await L.newProject(page).click({ force: true, timeout: 20000 });
  await page.waitForURL(/\/project\//, { timeout: 30000 });
  await L.composer(page).waitFor({ timeout: 30000 });
  return page.url();
}

// Flow trả trang "Không tìm thấy dự án" (dự án đã bị xóa / hết hạn) kèm nút "Quay lại dự án".
// Nhận diện để bấm nút đó rồi chạy tiếp như quy trình cũ, thay vì báo lỗi.
const PROJECT_NOT_FOUND = /Không tìm thấy dự án/i;

async function projectNotFound(page) {
  if (/\/404(\/|\?|$)/.test(page.url())) return true;
  return page
    .evaluate((src) => new RegExp(src, 'i').test(document.body ? document.body.innerText : ''), PROJECT_NOT_FOUND.source)
    .catch(() => false);
}

// Bấm "Quay lại dự án" để về trang chủ Flow (nơi có nút "Dự án mới").
async function backToProjects(page) {
  const re = /Quay lại dự án/i;
  const link = page.getByRole('link', { name: re }).first();
  const btn = page.getByRole('button', { name: re }).first();
  if (await link.count().catch(() => 0)) await link.click({ force: true }).catch(() => {});
  else if (await btn.count().catch(() => 0)) await btn.click({ force: true }).catch(() => {});
  await page.waitForURL((u) => !/\/404(\/|\?|$)/.test(String(u)), { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(500);
}

// Dự án Flow đã mất: bấm "Quay lại dự án" rồi tạo dự án mới, trả về địa chỉ dự án mới.
async function reopenFlowProject(page) {
  await backToProjects(page);
  return newFlowProject(page);
}

// Chờ một phần tử của dự án: 'ready' khi phần tử hiện ra, 'gone' khi Flow báo không tìm thấy dự án.
async function waitProjectLocator(page, locator, timeout = 30000) {
  const ready = locator.waitFor({ timeout }).then(() => 'ready', () => null);
  const gone = page.getByText(PROJECT_NOT_FOUND).first().waitFor({ timeout }).then(() => 'gone', () => null);
  const first = await Promise.race([ready, gone]);
  return first || (await ready) || (await gone) || 'timeout';
}

const waitProjectState = async (page, timeout) => {
  if (await projectNotFound(page)) return 'gone'; // đã đứng ngay trang lỗi: xử lý luôn, khỏi chờ
  return waitProjectLocator(page, L.composer(page), timeout);
};

// Lấy (hoặc tạo) tab của một dự án Flow. url có sẵn -> mở lại đúng dự án; chưa có -> bấm "Dự án mới".
function getTab({ key, url, onUrl, slot = 0 }) {
  const existing = tabs.get(key);
  if (existing) return existing.then((t) => { t.users++; return t; });
  const pr = (async () => {
    const chrome = chromeFor(slot);
    const page = await chrome.newBackgroundPage();
    liveTabs.add(page);
    const t = { key, page, lock: new Lock(), settingsOk: false, uploaded: new Map(), users: 1, url: null, slot };
    try {
      if (url) {
        await page.goto(url, { waitUntil: 'domcontentloaded' });
        const state = await waitProjectState(page);
        if (state === 'gone') {
          // Dự án đã bị xóa/hết hạn: bấm "Quay lại dự án" rồi tạo dự án mới, chạy tiếp như bình thường.
          t.url = await reopenFlowProject(page);
          onUrl && onUrl(t.url);
        } else if (state === 'ready') {
          t.url = page.url();
        } else {
          if (!(await isLoggedIn(page))) throw new Error(`Chưa đăng nhập Google trong ${browserName()} của tool.`);
          throw new Error('Không mở được dự án Flow. Thử lại.');
        }
      } else {
        t.url = await newFlowProject(page);
        onUrl && onUrl(t.url);
      }
    } catch (e) { await page.close().catch(() => {}); tabs.delete(key); throw e; }
    return t;
  })();
  tabs.set(key, pr);
  pr.catch(() => tabs.delete(key));
  return pr;
}

async function releaseTab(t) {
  if (--t.users > 0) return;
  tabs.delete(t.key);
  await t.page.close().catch(() => {});
}

// Đóng đúng tab Flow của một bước/cảnh. generate() đã release tab khi lỗi, nhưng đề phòng
// tab còn sót thì đóng hẳn để lần sau chắc chắn mở cửa sổ Flow + dự án mới.
async function closeSceneTab(projectId, stage, sceneId) {
  const key = `${projectId}:${stage}${sceneId ? ':' + sceneId : ''}`;
  const pr = tabs.get(key);
  if (!pr) return 0;
  tabs.delete(key);
  try {
    const t = await pr;
    if (t.users > 1) { t.users--; return 0; }
    await t.page.close().catch(() => {});
  } catch (_) {}
  return 1;
}

// Đóng ngay các tab Flow của một dự án (dùng khi bạn xóa dự án: không để Flow chạy tiếp việc của dự án đó).
async function closeProjectTabs(projectId) {
  const prefix = projectId + ':';
  const closing = [];
  for (const [key, pr] of [...tabs]) {
    if (!key.startsWith(prefix)) continue;
    tabs.delete(key);
    closing.push(pr.then((t) => t.page.close().catch(() => {})).catch(() => {}));
  }
  // đóng luôn các tab đang tải 2K của dự án này (không để Flow chạy tiếp việc đã bị bỏ)
  for (const entry of [...dlPages]) {
    if (entry.projectId !== projectId) continue;
    dlPages.delete(entry);
    closing.push(entry.page.close().catch(() => {}));
  }
  // Tab 2K đang chờ tái sử dụng cũng thuộc dự án này: đóng để không giữ tab của dự án đã xóa.
  for (const entry of [...dlIdlePages]) {
    if (entry.projectId && entry.projectId !== projectId) continue;
    closeIdleDlPage(entry);
  }
  await Promise.all(closing);
  return closing.length;
}

// Dọn tab Flow còn sót của lần chạy trước (chỉ gọi lúc khởi động tool, khi chưa có việc nào đang chạy).
// Giữ lại một tab thật của cửa sổ; đóng các tab dự án mở ở nền và các tab about:blank rỗng
// (tab rỗng còn sót lại qua nhiều lần chạy trước đây — chính là các tab trống người dùng thấy).
async function closeStrayTabs() {
  const slot = Number.isInteger(arguments[0]) ? arguments[0] : 0;
  const chrome = chromeFor(slot);
  if (!(await chrome.isRunning())) return 0;
  const ctx = await chrome.getContext();
  const pages = ctx.pages();
  // Giữ tab Flow thật (ưu tiên trang chủ, rồi tab dự án); nếu không có mới giữ tab đầu tiên.
  const flowPage = (p) => /^https:\/\/flow\.google\.com\/(project\/|$|\?)/.test(p.url()) && !/accounts\.google/.test(p.url());
  const keep = pages.find((p) => flowPage(p) && /^https:\/\/flow\.google\.com\/?(\?|$)/.test(p.url()))
    || pages.find(flowPage)
    || pages.find((p) => p.url() !== 'about:blank')
    || pages[0];
  let closed = 0;
  for (const page of pages) {
    if (page === keep) continue;
    const u = page.url();
    // chỉ đóng tab dự án mở ở nền, tab lỗi "Không tìm thấy dự án", và tab about:blank rỗng còn sót
    if (u === 'about:blank' || /^https:\/\/flow\.google\.com\/(project\/|404(\/|\?|$))/.test(u)) {
      await page.close().catch(() => {});
      closed++;
    }
  }
  // Trang chủ Flow có popup chào mừng mới (Next/Skip): bấm Skip ngay khi tool mở tab Flow.
  if (keep && /flow\.google\.com/.test(keep.url())) await dismissCoachmark(keep).catch(() => {});
  return closed;
}

// Kiểm tra danh sách model hiện có trên Flow (mở 1 tab nền, tạo dự án tạm rồi đọc menu model).
// Dùng cho nút "Kiểm tra model mới" ở Bước 3.
let probingModels = false;
async function probeModels(slot = 0) {
  if (probingModels) throw new Error('Đang kiểm tra model trên Flow, vui lòng chờ…');
  probingModels = true;
  flowPool.beginTask(slot);
  let page = null;
  try {
    const chrome = chromeFor(slot);
    page = await chrome.newBackgroundPage();
    await page.goto(FLOW_HOME, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    if (!(await waitLoggedIn(page))) throw new Error(`Chưa đăng nhập Google trong ${browserName()} của tool. Bấm “Đăng nhập Flow” ở góc trên rồi thử lại.`);
    await openProjectsTab(page);
    await L.newProject(page).click({ force: true, timeout: 20000 });
    await page.waitForURL(/\/project\//, { timeout: 30000 });
    await L.composer(page).waitFor({ timeout: 30000 });
    await openSettings(page);
    const group = page.getByRole('button', { name: /Chọn nhóm mô hình/ }).first();
    if (await group.count().catch(() => 0)) { await group.click({ force: true }); await human(); }
    await page.waitForTimeout(400);
    const models = await visibleModelNames(page);
    rememberDetectedModels(models);
    return { models: [...new Set([...(cfg.get().flowModels || []), ...models])], current: cfg.get().flowModel };
  } finally {
    probingModels = false;
    if (page) await page.close().catch(() => {});
    flowPool.endTask(slot);
  }
}

// ---------------- cài đặt: 9:16, số ảnh, model ----------------
async function chipText(p) {
  const chip = L.chip(p);
  const [label, text] = await Promise.all([
    chip.getAttribute('aria-label').catch(() => ''),
    chip.innerText().catch(() => ''),
  ]);
  // aria-label của nút cài đặt không chứa tên model → chỉ ghép khi nó nêu tên model.
  const extra = /nano banana|imagen|veo|gemini|flux/i.test(label || '') ? label : '';
  return `${extra} ${text || ''}`.replace(/\s+/g, ' ').trim();
}

const normalizeModel = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const MODEL_WORD = /^(Nano Banana|Imagen|Veo|Gemini|Flux)\b/i;

// Chip/tên model trên Flow có chứa đúng model muốn chọn không (không dựa vào vị trí).
function chipHasModel(text, want) {
  const t = normalizeModel(text).toLowerCase();
  const w = normalizeModel(want).toLowerCase();
  if (!w) return true;
  if (t.includes(w)) return true;
  // Nếu chip đã hiện tên model đầy đủ mà khác model muốn chọn thì chắc chắn là chưa đúng.
  // (Tránh nhầm "x3" trong chip với "Nano Banana 3".)
  const named = t.match(/(nano banana|imagen|veo|gemini|flux)(?:\s+(?:2\s+lite|lite|pro|flash|ultra))?(?:\s+\d+(?:\.\d+)?)?/g) || [];
  if (named.some((n) => n.trim() === w)) return true;
  if (named.length) return false;
  // Chip chỉ hiện số phiên bản thì so số phiên bản dạng token, không dính chữ "x" của "x4".
  const ver = w.match(/\d+(?:\.\d+)?/);
  return !!(ver && new RegExp(`(?<![\\dx])${ver[0].replace('.', '\\.')}(?![\\d.])`).test(t));
}

// Chuẩn hoá chữ trên nút model của Flow: bỏ biểu tượng 🍌 đầu dòng và chữ "arrow_drop_down" cuối.
function cleanModelLabel(s) {
  return normalizeModel(s)
    .replace(/^[^A-Za-z]+/, '')
    .replace(/\s*arrow_drop_down\s*$/i, '')
    .trim();
}

// Danh sách model đang hiện trong menu "Chọn nhóm mô hình" (đọc theo chữ, không theo vị trí).
// Chỉ đọc nút/mục menu ĐANG HIỆN; mục model của Flow có thêm 🍌 nên phải bỏ biểu tượng trước khi so.
async function visibleModelNames(p) {
  return p.evaluate(() => {
    const seen = new Set();
    const nodes = document.querySelectorAll('button,[role=menuitemradio],[role=menuitem],[role=option],[role=radio]');
    for (const el of nodes) {
      const aria = el.getAttribute('aria-label') || '';
      if (/Chọn nhóm mô hình|Điều kiện kích hoạt cài đặt/i.test(aria)) continue; // nút mở menu/chip, không phải mục model
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 60) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      if (el.checkVisibility && !el.checkVisibility()) continue; // mục model ẩn trong menu đóng không tính
      const clean = t.replace(/^[^A-Za-z]+/, '').replace(/\s*arrow_drop_down\s*$/i, '').trim();
      if (!/^(Nano Banana|Imagen|Veo|Gemini|Flux)\b/i.test(clean)) continue;
      seen.add(clean);
    }
    return [...seen];
  });
}

// Tìm nút mục model ĐANG HIỆN trong menu theo đúng tên (bỏ qua chip và nút xổ xuống).
async function findModelButton(p, want) {
  const btns = p.locator('button:visible');
  const n = await btns.count().catch(() => 0);
  const lc = (s) => s.toLowerCase();
  let fallback = -1;
  for (let i = 0; i < n; i++) {
    const b = btns.nth(i);
    const aria = await b.getAttribute('aria-label').catch(() => '') || '';
    if (/Chọn nhóm mô hình|Điều kiện kích hoạt cài đặt/i.test(aria)) continue;
    const label = cleanModelLabel(await b.innerText().catch(() => ''));
    if (lc(label) === lc(want)) return i;
    if (fallback < 0 && lc(label).startsWith(lc(want))) fallback = i;
  }
  return fallback;
}

// Ghi nhớ các model Flow đang có để giao diện báo khi Flow thêm model mới.
function rememberDetectedModels(models) {
  const list = (Array.isArray(models) ? models : []).map(normalizeModel).filter(Boolean);
  if (!list.length) return;
  const c = cfg.get();
  const prev = Array.isArray(c.flowDetectedModels) ? c.flowDetectedModels : [];
  const merged = [...new Set([...prev, ...list])];
  if (merged.length !== prev.length) cfg.set({ flowDetectedModels: merged });
}

// Mở menu model và chọn đúng tên model đã cấu hình.
async function chooseModel(p, wanted) {
  const want = normalizeModel(wanted) || 'Nano Banana 2.1';
  if (chipHasModel(await chipText(p), want)) return true;
  const lc = (s) => s.toLowerCase();
  for (let attempt = 0; attempt < 2; attempt++) {
    const group = p.getByRole('button', { name: /Chọn nhóm mô hình/ }).first();
    if (!(await group.count().catch(() => 0))) return false;
    await group.click({ force: true });
    await human();
    // Đợi menu hiện thật rồi mới đọc danh sách (đọc ngay dễ hụt lúc menu chưa mở).
    let names = [];
    for (let i = 0; i < 10 && !names.length; i++) {
      names = await visibleModelNames(p).catch(() => []);
      if (!names.length) await sleep(300);
    }
    rememberDetectedModels(names);
    const match = names.find((n) => lc(n) === lc(want))
      || names.find((n) => lc(n).startsWith(lc(want)))
      || names.find((n) => lc(n).includes(lc(want)));
    if (names.length && !match) {
      await p.keyboard.press('Escape').catch(() => {});
      throw new Error(`Model “${want}” không có trên Flow. Flow hiện có: ${names.join(', ')}. Vào Bước 3 → Cài đặt Flow để chọn model khác.`);
    }
    const pick = match || want;
    // Mục model trong menu có thêm 🍌 nên getByText(exact) không bao giờ khớp — bấm theo nút đang hiện theo tên đã chuẩn hoá.
    const idx = await findModelButton(p, pick);
    if (idx < 0) {
      await p.keyboard.press('Escape').catch(() => {});
      throw new Error(`Không thấy mục model “${pick}” trong menu model của Flow${names.length ? ' (Flow hiện có: ' + names.join(', ') + ')' : ''}.`);
    }
    const item = p.locator('button:visible').nth(idx);
    await item.click({ timeout: 8000 }).catch(async () => item.click({ force: true, timeout: 8000 }));
    await human();
    if (chipHasModel(await chipText(p), want)) return true;
    await p.keyboard.press('Escape').catch(() => {});
    await human();
  }
  return false;
}

// Bảng cài đặt đang mở sẵn (tránh bấm chip lần nữa làm nó đóng lại).
async function settingsOpen(p) {
  if (await L.ratio(p).isVisible().catch(() => false)) return true;
  return p.locator('[role=radio]', { hasText: /^\s*x\d+\s*$/ }).first().isVisible().catch(() => false);
}

async function openSettings(p) {
  if (await settingsOpen(p)) return;
  await L.chip(p).click({ force: true });
  await human();
  // Bấm nhầm lúc bảng đang mở thì nó vừa đóng: mở lại một lần.
  if (!(await settingsOpen(p))) { await L.chip(p).click({ force: true }); await human(); }
}

// Chọn 9:16 trên giao diện Flow mới (nút xổ xuống "Tỷ lệ khung hình").
// Vẫn giữ đường cũ: một số tài khoản còn lựa chọn 9:16 dạng radio trong bảng cài đặt.
async function setAspect916(p) {
  const btn = L.ratio(p);
  if (await btn.count().catch(() => 0)) {
    const label = [await btn.getAttribute('aria-label').catch(() => ''), await btn.innerText().catch(() => '')].filter(Boolean).join(' ');
    if (/9:16/.test(label)) return true;
    await btn.click({ force: true });
    await human();
    const opt = L.ratio916(p);
    const found = await opt.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
    if (found) {
      await opt.click({ force: true });
      await human();
      return true;
    }
    await p.keyboard.press('Escape').catch(() => {});
  }
  // Giao diện cũ: 9:16 là role=radio ngay trong bảng cài đặt.
  const legacy = p.locator('[role=radio]', { hasText: /9:16/ }).first();
  if (await legacy.count().catch(() => 0)) {
    await legacy.click({ force: true });
    await human();
    return true;
  }
  return false;
}

async function ensureSettings(t) {
  const p = t.page; const c = cfg.get();
  const model = c.flowModel || 'Nano Banana 2.1';
  const txt = await chipText(p);
  if (new RegExp(`crop_9_16.*x${c.imagesPerRun}\\b`).test(txt) && chipHasModel(txt, model)) { t.settingsOk = true; return; }
  await openSettings(p);
  await human();
  // Flow mới mặc định 16:9 + x2 → luôn đặt lại đúng 9:16 và số ảnh của tool.
  await setAspect916(p);
  let countRadio = p.locator('[role=radio]', { hasText: new RegExp(`^\\s*x${c.imagesPerRun}\\s*$`) }).first();
  if (!(await countRadio.isVisible().catch(() => false))) { await openSettings(p); }
  countRadio = p.locator('[role=radio]', { hasText: new RegExp(`^\\s*x${c.imagesPerRun}\\s*$`) }).first();
  await countRadio.click({ force: true });
  await human();
  await chooseModel(p, model);
  await p.keyboard.press('Escape');
  await human();
  const after = await chipText(p);
  if (!new RegExp(`x${c.imagesPerRun}\\b`).test(after) || !/crop_9_16/.test(after)) throw new Error('Không đặt được 9:16 / x' + c.imagesPerRun + ' trên Flow. Giao diện: ' + after);
  if (!chipHasModel(after, model)) throw new Error('Không chọn được model “' + model + '” trên Flow. Giao diện: ' + after);
  t.settingsOk = true;
}

// ---------------- ô nhập câu lệnh ----------------
// Số ảnh đang đính kèm: khối nhỏ nhất chứa cả ô gõ lẫn nút "Bắt đầu tạo", đếm <img>.
async function composerAttachCount(p) {
  return p.evaluate(() => {
    const submit = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Bắt đầu tạo');
    const box = [...document.querySelectorAll('[role=textbox]')].find((e) => /Bạn muốn tạo/.test(e.getAttribute('aria-label') || ''));
    if (!submit || !box) return 0;
    let el = submit;
    while (el && !el.contains(box)) el = el.parentElement;
    return el ? el.querySelectorAll('img').length : 0;
  });
}

// Đảm bảo hộp chọn ảnh đã đóng và mọi lớp phủ (tooltip/metadata) đã tắt — lớp phủ còn mở sẽ chặn mọi cú bấm.
async function closePicker(p) {
  // Di chuyển chuột ra vùng trống để tắt tooltip "Ngày tạo..." đang phủ lên nút.
  await p.mouse.move(5, 5).catch(() => {});
  const search = p.getByPlaceholder(/Tìm kiếm thành phần/).first();
  for (let i = 0; i < 4; i++) {
    if (!(await search.isVisible().catch(() => false)) && (await p.locator('.cdk-overlay-backdrop-showing').count()) === 0 && (await p.locator('.cdk-overlay-container .metadata-row:visible').count()) === 0) return;
    await p.keyboard.press('Escape');
    await sleep(200);
  }
  await p.locator('.cdk-overlay-backdrop-showing').first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
  await p.mouse.move(5, 5).catch(() => {});
}

// Ô tìm kiếm trong hộp chọn thành phần của Flow.
const pickerSearch = (p) => p.getByPlaceholder(/Tìm kiếm thành phần/).first();

// Mở hộp chọn ảnh ở trạng thái chắc chắn. Dấu + là nút bật/tắt: hộp chọn còn mở từ lượt trước
// thì bấm + sẽ ĐÓNG nó, và lượt tải ảnh sau đó không còn hộp chọn để thao tác (lỗi "fileChooser.setFiles
// Timeout 30000ms exceeded" hoặc chờ mục ảnh 30 giây không thấy). Đóng → mở → kiểm tra ô tìm kiếm,
// chưa hiện thì làm lại thay vì chờ hết thời gian rồi báo lỗi khó hiểu.
async function openPicker(p) {
  const search = pickerSearch(p);
  for (let i = 0; i < 3; i++) {
    await closePicker(p);
    await L.plus(p).click({ force: true });
    await human();
    if (await search.isVisible().catch(() => false)) {
      // Hộp chọn có thể còn giữ chữ tìm kiếm của lượt trước: xoá để danh sách hiện đầy đủ.
      if (await search.inputValue().catch(() => '')) await search.fill('').catch(() => {});
      return;
    }
    await sleep(300);
  }
  throw new Error('Không mở được hộp chọn ảnh của Flow. Hãy tải lại trang dự án Flow rồi chạy lại lượt này.');
}

// Tìm mục ảnh trong hộp chọn. Flow có lúc xoá chữ vừa điền vào ô tìm kiếm (component vẽ lại),
// nên phải điền lại; mục vừa tải lên cũng có thể mất vài giây mới hiện. Trả về locator đang hiện,
// hoặc null khi hết thời gian để nơi gọi tự báo lỗi kèm tên tệp thật.
async function waitPickerItem(p, name, timeout = 30000, { search = true } = {}) {
  const box = pickerSearch(p);
  // Ưu tiên tìm trong đúng khung hộp chọn (tránh nút cùng tên ở lưới dự án phía sau lớp phủ).
  const panel = p.locator('.cdk-overlay-pane').filter({ has: p.getByPlaceholder(/Tìm kiếm thành phần/) }).last();
  const cands = [
    panel.locator('button:visible', { hasText: name }).first(),
    p.locator('button:visible', { hasText: name }).filter({ hasText: 'Hình ảnh' }).first(),
    p.locator('[role=option]:visible, [role=button]:visible, li:visible').filter({ hasText: name }).filter({ has: p.locator('img') }).first(),
  ];
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (search && (await box.isVisible().catch(() => false))) {
      const val = await box.inputValue().catch(() => '');
      if (val !== name) await box.fill(name).catch(() => {});
    }
    for (const loc of cands) if (await loc.isVisible().catch(() => false)) return loc;
    await sleep(300);
  }
  return null;
}

// Đợi Flow xử lý xong ảnh vừa tải: đóng hộp chọn khi mục còn hiện "Đang tải/đang xử lý/%" sẽ huỷ lượt tải.
async function waitPickerReady(item, timeout = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const busy = await item.evaluate((el) => {
      const txt = `${el.innerText || ''} ${el.getAttribute('aria-label') || ''}`;
      return el.getAttribute('aria-busy') === 'true' || /đang tải|đang xử lý|đang chuẩn bị|uploading|processing|\d+\s*%/i.test(txt);
    }).catch(() => false);
    if (!busy) return true;
    await sleep(400);
  }
  return false;
}

// Link ảnh trong hộp chọn: lấy currentSrc (ảnh đang hiển thị) thay vì thuộc tính src thô.
// Bản Flow mới có mục ảnh không chứa thẻ <img> bên trong nút — đọc nhanh vài lần rồi thôi,
// phần đối chiếu thứ tự sẽ dùng vân tay ảnh dự phòng (verifyByFingerprint) khi không đọc được link.
async function pickerImgSrc(item) {
  const img = item.locator('img').first();
  for (let i = 0; i < 12; i++) {
    const n = await img.count().catch(() => 0);
    if (!n) return '';
    const src = await img.evaluate((el) => el.currentSrc || el.src || el.getAttribute('src') || '').catch(() => '');
    if (src && !/^data:/i.test(src)) return src;
    await sleep(250);
  }
  return '';
}

// Sau khi bấm 1 mục ảnh: Flow có lúc thêm luôn vào câu lệnh, có lúc cần bấm "Thêm vào câu lệnh". Xử lý cả hai.
async function confirmAdd(p, before) {
  const t1 = Date.now();
  while (Date.now() - t1 < 5000) {
    if ((await composerAttachCount(p)) > before) return;
    const btn = p.locator('button:visible', { hasText: /Thêm vào câu lệnh/ }).first();
    if (await btn.count()) { await btn.click().catch(() => {}); return; }
    await sleep(250);
  }
}

// Chép file sang tên duy nhất để chọn đúng ảnh vừa upload trong danh sách (nhiều ảnh có thể trùng tên).
function uniqueCopy(file) {
  const dir = path.join(os.tmpdir(), 'flow-lookbook-upload');
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(file) || '.png';
  const name = `fl${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const dest = path.join(dir, name + ext);
  fs.copyFileSync(file, dest);
  return { dest, name };
}

const fileKey = (f) => { const s = fs.statSync(f); return `${path.resolve(f)}|${s.size}|${s.mtimeMs}`; };

async function attachFile(t, file) {
  const p = t.page;
  const before = await composerAttachCount(p);
  const key = fileKey(file);
  const known = t.uploaded.get(key);
  const { dest, name } = known ? { dest: null, name: known } : uniqueCopy(file);
  try {
    await openPicker(p);
    if (!known) {
      const [chooser] = await Promise.all([
        p.waitForEvent('filechooser', { timeout: 15000 }),
        p.locator('button', { hasText: /Tải nội dung nghe nhìn lên/ }).first().click({ force: true }),
      ]).catch(() => { throw new Error('Flow không mở hộp chọn tệp để tải ảnh: ' + path.basename(file) + '. Hãy thử lại lượt này.'); });
      await chooser.setFiles(dest).catch(() => { throw new Error('Không tải được ảnh lên Flow: ' + path.basename(file) + '. Hãy thử lại lượt này.'); });
    } else {
      await pickerSearch(p).fill(name);
    }
    const item = await waitPickerItem(p, name, 90000, { search: !!known });
    if (!item) throw new Error('Tải ảnh lên Flow quá lâu hoặc thất bại: ' + path.basename(file));
    await waitPickerReady(item);
    const expected = await pickerImgSrc(item);
    t.uploaded.set(key, name);
    await item.click({ force: true });
    await human();
    await confirmAdd(p, before);
    const t0 = Date.now();
    while (Date.now() - t0 < 30000) {
      if ((await composerAttachCount(p)) > before) { await closePicker(p); return expected; }
      await sleep(200);
    }
    throw new Error('Flow không đính ảnh vào ô nhập: ' + path.basename(file));
  } catch (e) {
    await closePicker(p).catch(() => {});
    throw e;
  } finally {
    if (dest) fs.rmSync(dest, { force: true });
  }
}

// Các ảnh đang đính kèm trong ô nhập, theo đúng thứ tự hiện trong ô.
async function composerThumbSrcs(p) {
  return p.evaluate(() => {
    const submit = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Bắt đầu tạo');
    const box = [...document.querySelectorAll('[role=textbox]')].find((e) => /Bạn muốn tạo/.test(e.getAttribute('aria-label') || ''));
    if (!submit || !box) return [];
    let el = submit; while (el && !el.contains(box)) el = el.parentElement;
    return el ? [...el.querySelectorAll('img')].map((i) => i.currentSrc || i.src) : [];
  });
}
const srcBase = (u) => String(u || '').split('?')[0].replace(/=[sw]\d+[^/]*$/i, '');

// Mã định danh của ảnh: bỏ query và hậu tố kích thước kiểu Google (=s1024, =w800-h600…) để
// so sánh link ở hộp chọn với thumbnail trong ô nhập (Flow trả kích thước khác nhau cho cùng một ảnh).
function srcId(u) {
  const s = srcBase(u).split('#')[0];
  if (!s || /^(data|blob):/i.test(s)) return s;
  const seg = s.split('/').filter(Boolean).pop() || s;
  return seg.replace(/=[^/]*$/, '');
}

async function verifyComposerOrder(p, expected) {
  const want = expected.map(srcId);
  if (!want.length || want.some((src) => !src)) {
    throw new Error('Không thể xác minh đầy đủ ảnh tham chiếu trong Flow. Tool đã dừng để tránh tạo ảnh với ảnh sai hoặc thiếu.');
  }
  // Flow render thumbnail chậm sau khi đính ảnh xong: chờ tối đa ~20 giây rồi mới kết luận.
  let got = [];
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    got = (await composerThumbSrcs(p).catch(() => [])).map(srcId).filter(Boolean);
    if (got.length >= want.length) break;
    await sleep(400);
  }
  // Các ảnh kỳ vọng phải xuất hiện ĐÚNG THỨ TỰ trong ô nhập (thừa ảnh trang trí khác thì bỏ qua).
  let gi = 0;
  for (const src of got) { if (src === want[gi]) gi++; if (gi >= want.length) break; }
  if (gi < want.length) {
    if (got.length < want.length) {
      throw new Error(`Không thể xác minh đầy đủ ảnh tham chiếu trong Flow (ô nhập có ${got.length}/${want.length} ảnh). Tool đã dừng để tránh tạo ảnh với ảnh sai hoặc thiếu.`);
    }
    throw new Error('Thứ tự ảnh trong ô nhập của Flow bị lệch. Tool đã dừng để không gửi sai thứ tự.');
  }
  return { verified: true, count: want.length };
}

// Gửi TẤT CẢ ảnh đầu vào lên Flow trong MỘT lượt chọn file (nhanh hơn tải từng ảnh), rồi thêm vào ô nhập ĐÚNG THỨ TỰ
// ảnh 1, 2, 3, 4… Cuối cùng kiểm tra lại thứ tự trong ô nhập; nếu lệch thì dừng, không gửi sai thứ tự.
async function attachFiles(t, files) {
  const p = t.page;
  const items = files.map((file) => { const key = fileKey(file); return { file, key, name: t.uploaded.get(key) || null }; });
  const fresh = items.filter((x) => !x.name);
  if (fresh.length) {
    const copies = fresh.map((x) => { const c = uniqueCopy(x.file); x.name = c.name; return c; });
    try {
      await openPicker(p);
      const [chooser] = await Promise.all([
        p.waitForEvent('filechooser', { timeout: 15000 }),
        p.locator('button', { hasText: /Tải nội dung nghe nhìn lên/ }).first().click({ force: true }),
      ]).catch(() => { throw new Error('Flow không mở hộp chọn tệp để tải ảnh. Hãy thử lại lượt này.'); });
      if (copies.length > 1 && !chooser.isMultiple()) throw new Error('MULTI_UNSUPPORTED');
      await chooser.setFiles(copies.map((c) => c.dest)).catch(() => { throw new Error('Không tải được ảnh lên Flow: ' + path.basename(fresh[0].file) + (fresh.length > 1 ? ` và ${fresh.length - 1} ảnh khác` : '') + '. Hãy thử lại lượt này.'); });
      // đợi tất cả ảnh vừa tải lên hiện trong danh sách (Flow xử lý song song)
      for (const x of fresh) {
        const item = await waitPickerItem(p, x.name, 120000, { search: false });
        if (!item) throw new Error('Tải ảnh lên Flow quá lâu hoặc thất bại: ' + path.basename(x.file));
        await waitPickerReady(item);
        t.uploaded.set(x.key, x.name);
      }
      await closePicker(p);
    } finally { for (const c of copies) fs.rmSync(c.dest, { force: true }); }
  }
  // thêm vào ô nhập lần lượt đúng thứ tự (ảnh đã tải sẵn nên mỗi ảnh chỉ vài giây)
  const expected = [];
  for (const x of items) {
    const before = await composerAttachCount(p);
    await openPicker(p);
    let item = await waitPickerItem(p, x.name, 25000);
    if (!item) {
      // Danh sách của hộp chọn có lúc chưa kịp cập nhật: đóng rồi mở lại và tìm lại một lần.
      await openPicker(p);
      item = await waitPickerItem(p, x.name, 25000);
    }
    if (!item) throw new Error('Flow không hiện ảnh vừa tải lên trong hộp chọn (' + path.basename(x.file) + '). Hãy bấm “Thử lại lượt lỗi” để chạy lại lượt này.');
    expected.push(await pickerImgSrc(item));
    await item.click({ force: true });
    await human();
    await confirmAdd(p, before);
    const t0 = Date.now(); let ok = false;
    while (Date.now() - t0 < 30000) { if ((await composerAttachCount(p)) > before) { ok = true; break; } await sleep(150); }
    if (!ok) throw new Error('Flow không đính ảnh vào ô nhập: ' + path.basename(x.file));
    await closePicker(p);
  }
  if (cfg.get().fastMode) return { verified: true, count: items.length, skipped: true };
  return verifyAttachOrder(p, files, expected);
}

// Đối chiếu thứ tự ảnh đính kèm: ưu tiên so link (nhanh), không đọc được link hộp chọn
// (bản Flow mới bỏ thẻ <img> trong mục ảnh) thì đối chiếu vân tay ảnh gốc với thumbnail trong ô nhập.
async function verifyByFingerprint(p, files) {
  let thumbs = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    thumbs = await composerThumbSrcs(p).catch(() => []);
    if (thumbs.length >= files.length) break;
    await sleep(400);
  }
  if (thumbs.length < files.length) return null;
  const mine = thumbs.slice(-files.length); // ảnh vừa đính nằm ở cuối ô nhập, đúng thứ tự thêm vào
  const fp = await fingerprints(p.context(), p, files, mine).catch(() => null);
  return fp ? matchOrder(fp) : null;
}

async function verifyAttachOrder(p, files, expected) {
  try {
    return await verifyComposerOrder(p, expected);
  } catch (e) {
    const order = await verifyByFingerprint(p, files).catch(() => null);
    if (order && order.every((v, i) => v === i)) return { verified: true, count: files.length, byFingerprint: true };
    if (order) throw new Error('Thứ tự ảnh trong ô nhập của Flow bị lệch. Tool đã dừng để không gửi sai thứ tự.');
    throw e;
  }
}

// ---------------- KÉO-THẢ ảnh thẳng vào khung nhập (nhanh hơn bấm dấu +) ----------------
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

// Thả các file vào khung nhập của Flow (giống kéo ảnh từ máy vào). Trả về khi Flow đã đính đủ số ảnh.
async function dropOnComposer(p, list, timeoutMs) {
  const before = await composerAttachCount(p);
  const payload = list.map((f) => ({ name: path.basename(f), type: MIME[path.extname(f).toLowerCase()] || 'image/png', b64: fs.readFileSync(f).toString('base64') }));
  const hit = await p.evaluate(async (payload) => {
    const submit = [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Bắt đầu tạo');
    const box = [...document.querySelectorAll('[role=textbox]')].find((e) => /Bạn muốn tạo/.test(e.getAttribute('aria-label') || ''));
    if (!submit || !box) return false;
    let el = submit; while (el && !el.contains(box)) el = el.parentElement;
    const target = el || box;
    const dt = new DataTransfer();
    for (const f of payload) {
      const bin = atob(f.b64); const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      dt.items.add(new File([u8], f.name, { type: f.type }));
    }
    const r = target.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, composed: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, o));
    return true;
  }, payload);
  if (!hit) throw new Error('Không tìm thấy khung nhập của Flow để thả ảnh.');
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((await composerAttachCount(p)) >= before + list.length) return;
    await sleep(400);
  }
  throw new Error('Thả ảnh vào Flow nhưng Flow không đính đủ ảnh (quá thời gian).');
}

// Dấu vân tay nhỏ (16x16 xám) của ảnh để so khớp ảnh gốc với ảnh thu nhỏ trong khung nhập.
async function fingerprints(ctx, p, originals, thumbs) {
  const loaded = [];
  for (const s of thumbs) {
    let b64 = await p.evaluate(async (u) => {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const r = await fetch(u, { signal: controller.signal });
        if (!r.ok) return null;
        const b = new Uint8Array(await r.arrayBuffer()); let s = '';
        for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
        return btoa(s);
      } catch (_) { return null; } finally { clearTimeout(timer); }
    }, s);
    if (!b64) {
      try {
        const r = await ctx.request.get(s, { timeout: 8000 });
        b64 = r.ok() ? (await r.body()).toString('base64') : null;
      } catch (_) { b64 = null; }
    }
    loaded.push(b64);
  }
  const origB64 = originals.map((f) => fs.readFileSync(f).toString('base64'));
  return p.evaluate(async ({ a, b }) => {
    const hash = async (b64) => {
      if (!b64) return null;
      const bin = atob(b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([u8]));
      const c = document.createElement('canvas'); c.width = 16; c.height = 16;
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 16, 16); g.drawImage(bmp, 0, 0, 16, 16);
      const d = g.getImageData(0, 0, 16, 16).data; const v = [];
      for (let i = 0; i < d.length; i += 4) v.push(d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11);
      const m = v.reduce((x, y) => x + y, 0) / v.length;
      return v.map((x) => x - m);
    };
    return { orig: await Promise.all(a.map(hash)), thumb: await Promise.all(b.map(hash)) };
  }, { a: origB64, b: loaded });
}

// Mỗi ảnh trong khung nhập → ảnh gốc giống nhất. Trả về mảng chỉ số (null nếu không so được).
function matchOrder(fp) {
  if (!fp.thumb.length || fp.thumb.some((x) => !x) || fp.orig.some((x) => !x)) return null;
  const dist = (x, y) => { let s = 0; for (let i = 0; i < x.length; i++) s += (x[i] - y[i]) ** 2; return s; };
  return fp.thumb.map((th) => { let bi = 0, bd = Infinity; fp.orig.forEach((o, i) => { const d = dist(th, o); if (d < bd) { bd = d; bi = i; } }); return bi; });
}

// Kéo-thả TẤT CẢ ảnh cùng lúc; kiểm tra thứ tự ảnh 1, 2, 3… trong khung. Nếu Flow xếp sai thứ tự → nạp lại trang và thả LẦN LƯỢT
// từng ảnh (đợi ảnh trước vào khung rồi mới thả ảnh sau) cho đúng thứ tự, rồi kiểm tra lại. Vẫn sai thì dừng, không gửi.
let dropOk = null; // null = chưa biết; false = Flow không nhận kéo-thả vào khung nhập (chỉ tải ảnh lên dự án) -> khỏi thử lại
async function attachByDrop(t, files) {
  if (dropOk === false) throw new Error('DROP_UNSUPPORTED');
  const p = t.page; const ctx = p.context();
  const n = files.length;
  await closePicker(p);
  if ((await composerAttachCount(p)) > 0) { await p.reload({ waitUntil: 'domcontentloaded' }); t.settingsOk = false; await sleep(2500); await ensureSettings(t); }
  const check = async () => {
    await sleep(2500); // chờ ảnh thu nhỏ tải xong
    const thumbs = (await composerThumbSrcs(p));
    if (thumbs.length !== n) return { ok: false, why: `khung có ${thumbs.length}/${n} ảnh` };
    const order = matchOrder(await fingerprints(ctx, p, files, thumbs));
    if (!order) return { ok: true, verified: false };
    return order.every((v, i) => v === i) ? { ok: true, verified: true } : { ok: false, why: 'thứ tự ' + order.map((v) => v + 1).join(',') };
  };
  try { await dropOnComposer(p, files, dropOk ? 120000 : 15000); }
  catch (e) { if (dropOk === null) dropOk = false; throw e; }
  dropOk = true;
  let r = await check();
  if (r.ok) return r;
  if (n > 1) { // làm lại từng ảnh một
    await p.reload({ waitUntil: 'domcontentloaded' }); t.settingsOk = false; await sleep(2500); await ensureSettings(t);
    for (const f of files) {
      const before = await composerAttachCount(p);
      await dropOnComposer(p, [f], 90000);
      const t0 = Date.now(); while (Date.now() - t0 < 15000 && (await composerAttachCount(p)) < before + 1) await sleep(300);
      await human();
    }
    r = await check();
    if (r.ok) return r;
  }
  throw new Error('Ảnh trong khung nhập của Flow không đúng thứ tự (' + r.why + '). Tool đã dừng để không gửi sai.');
}

// ---------------- ô ảnh (tile) ----------------
const tileCount = (p) => p.locator(SEL.tile).count();

async function tagNewest(p, tag, n) {
  return p.evaluate(({ sel, tag, n }) => {
    let k = 0;
    for (const el of document.querySelectorAll(sel)) { if (k >= n) break; if (!el.dataset.fl) { el.dataset.fl = tag; k++; } }
    return k;
  }, { sel: SEL.tile, tag, n });
}

async function readTag(p, tag) {
  return p.evaluate(({ sel, tag }) => [...document.querySelectorAll(sel)].filter((e) => e.dataset.fl === tag).map((e) => {
    const img = e.querySelector('img[data-media-id]');
    const txt = (e.innerText || '').trim();
    const m = txt.match(/(\d{1,3})\s*%/);
    return { mediaId: img?.dataset.mediaId || null, src: img && img.complete && img.naturalWidth > 100 ? img.src : null, pct: m ? +m[1] : null, text: txt.slice(0, 120) };
  }), { sel: SEL.tile, tag });
}

// Địa chỉ ảnh ở lưới Flow kết thúc bằng "=s512-rw" (bản nhỏ, nén mạnh -> mờ). Đổi thành "=s0" là bản GỐC đầy đủ,
// đúng bản Flow tải khi bạn mở ảnh ra xem chi tiết.
const fullUrl = (u) => u.replace(/=s\d+(?:-[a-z]+)*(?=$|\?)/i, '=s0');
async function getBytes(ctx, src) {
  const full = fullUrl(src);
  for (const u of full !== src ? [full, src] : [src]) {
    try {
      const r = await ctx.request.get(u, { timeout: 12000 });
      const type = r.headers()['content-type'] || '';
      if (r.ok() && /^image\//.test(type)) return { buffer: await r.body(), ext: /jpe?g/.test(type) ? 'jpg' : /webp/.test(type) ? 'webp' : 'png', full: u === full && full !== src };
    } catch (_) { /* thử địa chỉ kế tiếp */ }
  }
  throw new Error('Không tải được ảnh xem trước từ Flow.');
}

const BAD = /không thành công|thất bại|lỗi|failed|error/i;
// Flow cảnh báo nghi tự động hóa: DỪNG ngay, không thử lại, không tìm cách né.
const ABUSE = /hoạt động bất thường|unusual activity|suspicious activity/i;

// ---------------- gõ prompt vào Flow: BẢO ĐẢM ĐÚNG TỪNG CHỮ ----------------
// Đối chiếu bỏ MỌI khoảng trắng/xuống dòng (Flow có thể trình bày lại chỗ xuống dòng),
// nhưng toàn bộ CHỮ phải có đủ, đúng thứ tự, không thừa không thiếu. Nghiêm cấm gửi sai / lệch prompt.
const normPrompt = (s) => String(s || '').replace(/\u00a0/g, '').replace(/\s+/g, '');
const readablePrompt = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// Đọc đúng nội dung đang có trong ô nhập của Flow (hỗ trợ cả <textarea> lẫn ô contenteditable).
function readComposer(p) {
  return p.evaluate(() => {
    const box = [...document.querySelectorAll('[role=textbox]')].find((e) => /Bạn muốn tạo/.test(e.getAttribute('aria-label') || ''));
    if (!box) return null;
    if (typeof box.value === 'string') return box.value;
    return box.innerText || box.textContent || '';
  }).catch(() => null);
}

// Xóa sạch ô nhập (chọn hết rồi xóa; lặp vài lần cho chắc) để prompt mới KHÔNG bị nối thêm vào chữ cũ.
async function clearComposer(p) {
  await L.composer(p).click({ force: true });
  for (let i = 0; i < 3; i++) {
    await p.keyboard.press('Control+A');
    await p.keyboard.press('Delete');
    await sleep(100);
    const cur = await readComposer(p);
    if (cur !== null && normPrompt(cur) === '') return;
  }
}

// Gõ prompt rồi ĐỌC LẠI đối chiếu. Lệch thì xóa rồi gõ lại; vẫn lệch thì DỪNG, tuyệt đối không bấm tạo.
async function setPromptVerified(p, prompt) {
  const want = normPrompt(prompt);
  if (!want) throw new Error('Prompt gửi Flow đang trống.');
  let raw = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    await clearComposer(p);
    await L.composer(p).click({ force: true });
    await p.keyboard.insertText(prompt);
    await sleep(250);
    raw = (await readComposer(p)) || '';
    if (normPrompt(raw) === want) return;
  }
  const e = new Error('Ô nhập của Flow không khớp prompt chuẩn nên tool đã DỪNG, không gửi để tránh sai prompt.'
    + '\n• Mong đợi: ' + readablePrompt(prompt).slice(0, 140)
    + '\n• Thực tế: ' + readablePrompt(raw).slice(0, 140));
  e.code = 'PROMPT_MISMATCH';
  throw e;
}

// ---------------- chạy 1 lượt ----------------
// Hai kiểu: (1) lượt mới: đính ảnh + gõ prompt + bấm tạo; (2) chạy lại theo 1 ảnh (rerunRef = media id của ảnh đó):
// tìm đúng ảnh, di chuột, bấm "Sử dụng lại câu lệnh" (Flow nạp lại prompt + ảnh tham chiếu), rồi bấm tạo.
// Lỗi khi lượt chạy bị hủy vì dự án đã bị xóa khỏi tool (không phải lỗi của Flow).
function canceledError() {
  const e = new Error('Đã hủy lượt này vì dự án đã bị xóa khỏi tool.');
  e.code = 'CANCELED';
  return e;
}

async function generate({ key, url, files, prompt, rerunRef, isCanceled, onUrl, onProgress, onPhase, onTile, slot = 0 }) {
  const c = cfg.get();
  const N = c.imagesPerRun;
  onPhase && onPhase('Đang kết nối Flow…');
  hide(slot); // luôn chạy ngầm: thu nhỏ cửa sổ Chrome nếu đang hiện
  flowPool.beginTask(slot);
  let taskEnded = false;
  const endTask = () => { if (!taskEnded) { taskEnded = true; flowPool.endTask(slot); } };
  let t;
  try {
    t = await getTab({ key, url, onUrl, slot });
  } catch (e) { endTask(); throw e; }
  const p = t.page;
  const tag = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  let fetchingTiles = false;
  try {
    await t.lock.run(async () => {
      onPhase && onPhase('Đang chuẩn bị dự án Flow…');
      if (cfg.get().foregroundTabs) await p.bringToFront().catch(() => {});
      // Tab dùng lại có thể đã bị Flow đẩy sang trang "Không tìm thấy dự án": bấm "Quay lại dự án"
      // rồi tạo dự án mới, bỏ dấu ảnh đã tải của dự án cũ và chạy tiếp như bình thường.
      if (await projectNotFound(p)) {
        onPhase && onPhase('Dự án Flow không còn; đang mở dự án mới…');
        t.url = await reopenFlowProject(p);
        t.uploaded.clear();
        t.settingsOk = false;
        onUrl && onUrl(t.url);
      }
      await closePicker(p);
      if (rerunRef) {
        const tile = p.locator(SEL.tile).filter({ has: p.locator(`img[data-media-id="${rerunRef}"]`) }).first();
        await tile.waitFor({ timeout: 30000 }).catch(() => { throw new Error('Không tìm thấy ảnh này trong dự án Flow (có thể đã bị xóa).'); });
        await tile.scrollIntoViewIfNeeded();
        await tile.hover();
        await human();
        await clickReusePrompt(p, tile);
        await human();
        // đợi Flow nạp lại câu lệnh vào ô nhập
        const t0 = Date.now();
        while (Date.now() - t0 < 20000) {
          const txt = (await readComposer(p)) || '';
          if (txt.trim()) break;
          await sleep(300);
        }
        await ensureSettings(t);
        await setPromptVerified(p, prompt);
      } else {
        await ensureSettings(t);
        onPhase && onPhase('Đang tải ảnh tham chiếu lên Flow một lần…');
        try { await attachFiles(t, files); } // tải theo một lượt chọn file; không thử kéo-thả rồi tải lại khi fallback
        catch (e) {
          if (e.message !== 'MULTI_UNSUPPORTED') throw e;
          const expected = [];
          for (const f of files) { expected.push(await attachFile(t, f)); await human(); }
          await verifyAttachOrder(p, files, expected);
        }
        // Gõ prompt đúng từng chữ (xóa ô trước, gõ xong đọc lại đối chiếu; lệch thì dừng, không gửi sai).
        await setPromptVerified(p, prompt);
        await human();
      }
      const before = await tileCount(p);
      if (isCanceled && isCanceled()) throw canceledError(); // dự án đã bị xóa: không gửi lệnh tạo lên Flow
      onPhase && onPhase('Đang gửi yêu cầu tạo ảnh…');
      await L.submit(p).click({ force: true });
      onPhase && onPhase('Flow đã nhận lệnh; đang chờ ảnh…');
      const t0 = Date.now();
      while ((await tileCount(p)) < before + N) {
        if (Date.now() - t0 > 30000) throw new Error('Flow không nhận lệnh tạo (không thấy ô ảnh mới).');
        await sleep(300);
      }
      if ((await tagNewest(p, tag, N)) < N) throw new Error('Không xác định được các ô ảnh của lượt này.');
      await human();
    });

    // theo dõi tiến độ; gửi TỪNG ẢNH về tool ngay khi Flow tạo xong ô đó (để tool hiện trực tiếp)
    const t0 = Date.now();
    const sent = new Set();
    let last = [];
    const pull = async (tiles) => {
      const pending = tiles.map((x, i) => ({ x, i })).filter(({ x }) => x.mediaId && x.src && !sent.has(x.mediaId));
      if (pending.length && !fetchingTiles) {
        fetchingTiles = true;
        onPhase && onPhase('Flow đã trả ảnh; đang tải ảnh về tool…');
      }
      // Tải song song tối đa 4 ảnh (một bộ) để rút ngắn thời gian chờ mạng; vẫn lưu ảnh tuần tự để giữ đúng thứ tự và trạng thái.
      for (let i = 0; i < pending.length; i += 4) {
        const batch = pending.slice(i, i + 4);
        const fetched = await Promise.all(batch.map(async ({ x, i: slot }) => {
          try { return { x, slot, got: await getBytes(p.context(), x.src) }; }
          catch (_) { return null; } // lần đọc tiếp theo sẽ tự thử lại ảnh này
        }));
        for (const item of fetched) {
          if (!item) continue;
          if (onTile) await onTile(item.slot, { buffer: item.got.buffer, ext: item.got.ext, flowRef: item.x.mediaId });
          sent.add(item.x.mediaId);
        }
      }
    };
    while (Date.now() - t0 < 6 * 60 * 1000) {
      if (isCanceled && isCanceled()) throw canceledError(); // dừng ngay, không chờ Flow tạo tiếp
      last = await readTag(p, tag);
      const pcts = last.map((x) => (x.mediaId && x.src ? 100 : x.pct ?? 0));
      onProgress && onProgress(Math.round(pcts.reduce((s, v) => s + v, 0) / (pcts.length || 1)), pcts);
      await pull(last);
      const done = last.length === N && last.every((x) => x.mediaId && x.src);
      if (done) break;
      const abuse = last.find((x) => ABUSE.test(x.text));
      if (abuse) { const e = new Error('Flow báo “hoạt động bất thường”. Tool đã tạm dừng để bảo vệ tài khoản của bạn.'); e.code = 'FLOW_BLOCKED'; throw e; }
      // một số ô báo lỗi thật (có chữ lỗi, chưa có ảnh); các ô còn lại đã ra ảnh -> lấy phần ảnh đã ra
      const failedTiles = last.filter((x) => !x.mediaId && BAD.test(x.text));
      if (failedTiles.length && last.length === N && last.every((x) => x.mediaId || BAD.test(x.text))) {
        const okTiles = last.filter((x) => x.mediaId);
        if (!okTiles.length) throw new Error('Flow báo lỗi khi tạo ảnh: ' + failedTiles[0].text.replace(/\s+/g, ' '));
        if (okTiles.every((x) => x.src)) break;
      }
      await sleep(500);
    }
    last = await readTag(p, tag);
    await pull(last);
    if (!sent.size) throw new Error('Hết thời gian chờ Flow tạo ảnh.');
    return { url: t.url, count: sent.size };
  } finally {
    await releaseTab(t);
    endTask();
  }
}

// Lấy BẢN NÉT của các ảnh đã tạo: mở từng ảnh ra xem chi tiết (lightbox) trong dự án Flow,
// đọc địa chỉ ảnh độ phân giải cao rồi tải về. Khỏi động ở nền (tab riêng), không đụng tới tab đang chạy.
// Trước đây chỉ đọc ảnh từ lưới (bản 768px -> mờ); giờ mở lightbox lấy bản lớn hơn nhiều.
async function fetchFull({ url, refs, slot = 0 }) {
  if (!url) throw new Error('Lượt này chưa có dự án Flow.');
  flowPool.beginTask(slot);
  let page = null;
  try {
    const chrome = chromeFor(slot);
    page = await chrome.newBackgroundPage();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const state = await waitProjectState(page);
    if (state === 'gone') {
      // Dự án đã bị xóa/hết hạn: bấm "Quay lại dự án" cho tab về trang chủ rồi báo rõ.
      await backToProjects(page).catch(() => {});
      const e = new Error('Dự án Flow không còn tồn tại nên không lấy được bản nét.');
      e.code = 'FLOW_PROJECT_GONE';
      throw e;
    }
    if (state !== 'ready') throw new Error('Không mở được dự án Flow.');
    const out = {};
    for (const ref of refs) {
      let src = null;
      try {
        const tile = page.locator(SEL.tile).filter({ has: page.locator(`img[data-media-id="${ref}"]`) }).first();
        await tile.scrollIntoViewIfNeeded().catch(() => {});
        // 1) đọc ảnh từ lưới làm dự phòng (nếu mở lightbox không được)
        const gridSrc = await tile.locator('img[data-media-id]').first().evaluate((e) => e.currentSrc).catch(() => null);
        // 2) bấm mở lightbox để lấy bản nét
        await tile.click({ force: true, timeout: 10000 });
        const t0 = Date.now();
        while (Date.now() - t0 < 8000) {
          src = await page.evaluate(() => {
            const imgs = [...document.querySelectorAll('img')].filter((im) => im.complete && im.naturalWidth >= 1200);
            if (!imgs.length) return null;
            imgs.sort((a, b) => b.naturalWidth - a.naturalWidth);
            return imgs[0].currentSrc || imgs[0].src;
          }).catch(() => null);
          if (src) break;
          await sleep(400);
        }
        if (!src) src = gridSrc; // không mở được lightbox thì dùng ảnh lưới
      } catch (_) { /* bỏ qua ảnh này */ }
      // đóng lightbox để chuẩn bị ảnh tiếp theo
      await page.keyboard.press('Escape').catch(() => {});
      await sleep(250);
      if (!src) continue;
      try {
        const got = await getBytes(page.context(), src);
        if (got) out[ref] = got;
      } catch (_) { /* giữ ảnh cũ nếu tải bản nét lỗi */ }
    }
    return out;
  } finally {
    if (page) await page.close().catch(() => {});
    flowPool.endTask(slot);
  }
}

// Đọc 1 địa chỉ blob: ngay trong trang đang mở, trả về Buffer.
async function readBlob(page, url) {
  const b64 = await page.evaluate(async (u) => {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const r = await fetch(u, { signal: controller.signal });
      if (!r.ok) throw new Error('Không đọc được ảnh tải xuống.');
      const buf = new Uint8Array(await r.arrayBuffer());
      let s = ''; for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
      return btoa(s);
    } finally { clearTimeout(timer); }
  }, url);
  return Buffer.from(b64, 'base64');
}

// Flow báo không nâng được ảnh lên 2K (tiếng Việt hoặc tiếng Anh). Giữ nguyên câu của Flow
// để người dùng biết chính xác vì sao ảnh không có bản 2K.
const UPSCALE_NOTICE_RE = new RegExp([
  String.raw`(?:không|chưa|ko|k)\s*(?:thể\s*)?(?:tăng|nâng)[^.!?\n]{0,50}(?:độ\s*phân\s*giải|phân\s*giải|độ\s*nét|chất\s*lượng)`,
  String.raw`(?:tăng|nâng)[^.!?\n]{0,40}(?:độ\s*phân\s*giải|phân\s*giải)[^.!?\n]{0,40}(?:không|thất\s*bại)`,
  String.raw`(?:unable|failed|cannot|can'?t|couldn'?t|not\s+able)\s*(?:to\s*)?(?:upscal\w*|increase\w*|upgrad\w*|enhanc\w*)[^.!?\n]{0,60}(?:resolution|quality|image)?`,
  String.raw`(?:upscal\w*|resolution|2K)[^.!?\n]{0,50}(?:not\s+available|unavailable|not\s+supported|failed)`,
].join('|'), 'i');

function upscaleNotice(text) {
  for (const line of String(text || '').replace(/\r/g, '').split('\n')) {
    const s = line.replace(/\s+/g, ' ').trim();
    if (s && UPSCALE_NOTICE_RE.test(s)) return s.slice(0, 220);
  }
  return '';
}

function flowUpscaleError(notice) {
  const e = new Error(notice
    ? `Flow báo: “${notice}”. Ảnh gốc vẫn được giữ; hãy bấm “Thử lại 2K” hoặc chạy lại cảnh.`
    : 'Flow không tăng được độ phân giải cho ảnh này. Ảnh gốc vẫn được giữ; hãy bấm “Thử lại 2K” hoặc chạy lại cảnh.');
  e.code = 'FLOW_NO_UPSCALE';
  e.flowNotice = notice || '';
  return e;
}

// Chỉ đọc thông báo đang hiện (alert/dialog/snackbar) để không nhận nhầm chữ trong menu.
function visibleNoticeText(page) {
  return page.evaluate(() => {
    const pick = '[role="alert"],[role="status"],[role="dialog"],[role="alertdialog"],[aria-live],.mat-mdc-snack-bar-label,.mat-snack-bar-container,.material-snackbar,.snackbar';
    const nodes = [...document.querySelectorAll(pick)];
    const text = nodes.map((n) => n.innerText || '').filter(Boolean).join('\n');
    return text || (document.body ? document.body.innerText || '' : '');
  }).catch(() => '');
}

async function waitForUpscaleNotice(page, timeoutMs, stop) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (stop && stop()) return '';
    const notice = upscaleNotice(await visibleNoticeText(page));
    if (notice) return notice;
    await sleep(700);
  }
  return '';
}

// Chờ nút "Tải" của Flow xuất hiện. Có hai lớp locator: tên đầy đủ ("Tải nội dung nghe nhìn xuống")
// và tên rộng hơn ("tải") để không vấp khi Flow đổi chữ nút; song song vẫn nhận diện trang "Không tìm thấy dự án".
async function waitDownloadButton(page, timeout = DL_PAGE_READY_TIMEOUT_MS) {
  const strict = page.getByRole('button', { name: /Tải nội dung nghe nhìn xuống/ }).first();
  const loose = page.getByRole('button', { name: /tải/i }).first();
  const strictP = strict.waitFor({ timeout }).then(() => 'ready', () => null);
  const looseP = loose.waitFor({ timeout }).then(() => 'ready', () => null);
  const goneP = page.getByText(PROJECT_NOT_FOUND).first().waitFor({ timeout }).then(() => 'gone', () => null);
  const first = await Promise.race([strictP, looseP, goneP]);
  return first;
}

// Mỗi lần thử tải 2K: Flow cần thời gian nâng ảnh nên chờ file tối đa 3 phút.
const DL_DOWNLOAD_TIMEOUT_MS = 180000;
const DL_PAGE_READY_TIMEOUT_MS = 40000;
// Lớn hơn tổng thời gian mở trang + chờ Flow nâng ảnh + ghi/kiểm tra file, để không cắt ngang lúc file đang về.
const DL_ATTEMPT_TIMEOUT_MS = 300000;
const DL_ATTEMPTS = 2;
const FATAL_DL_CODES = new Set(['FLOW_NO_UPSCALE', 'FLOW_NO_2K', 'FLOW_PROJECT_GONE']);
const isFatalDlError = (e) => !!e && FATAL_DL_CODES.has(e.code);

// Tab 2K: đóng ngay khi xong để tiết kiệm RAM/CPU (không giữ tab rảnh).
const dlIdlePages = [];
function closeIdleDlPage(entry) {
  const i = dlIdlePages.indexOf(entry);
  if (i >= 0) dlIdlePages.splice(i, 1);
  if (entry.timer) clearTimeout(entry.timer);
  entry.page.close().catch(() => {});
}
function takeDlPage(slot = 0) {
  for (let i = dlIdlePages.length - 1; i >= 0; i--) {
    const entry = dlIdlePages[i];
    if (entry.slot !== slot) continue;
    if (entry.timer) clearTimeout(entry.timer);
    dlIdlePages.splice(i, 1);
    if (!entry.page.isClosed()) return entry.page;
  }
  return null;
}
function keepDlPage(page) {
  // Người dùng ưu tiên tiết kiệm RAM/CPU: đóng tab 2K ngay khi dùng xong.
  if (page && !page.isClosed()) page.close().catch(() => {});
}

// Tải 2K theo lô: cùng lúc tối đa `concurrent2k` ảnh (mặc định 3) để nhiều cảnh chạy song song mà không mở quá nhiều tab.
const dlLock = new Semaphore(cfg.get().concurrent2k || 3);
const dlPages = new Set(); // các tab đang tải 2K: { page, projectId } — để đóng được khi dự án bị xóa
async function download2k(args) {
  dlLock.setLimit(cfg.get().concurrent2k || 3); // đọc lại để đổi cài đặt có hiệu lực ngay
  const canceled = () => !!(args.isCanceled && args.isCanceled());
  if (canceled()) throw canceledError(); // dự án đã bị xóa: không chiếm suất chờ của dự án khác
  const slot = Number.isInteger(args.slot) ? args.slot : 0;
  // Giữ chỗ trình duyệt ngay cả lúc đang xếp hàng chờ dlLock để dự án khác không lấy mất và dọn hồ sơ.
  flowPool.beginTask(slot);
  let taskEnded = false;
  const endTask = () => { if (!taskEnded) { taskEnded = true; flowPool.endTask(slot); } };
  return dlLock.run(async () => {
    let lastErr;
    try {
    for (let i = 0; i < DL_ATTEMPTS; i++) {
      if (canceled()) throw canceledError();
      // Dọn file tạm còn sót của lần trước để lần đọc sau không nhầm file dở dang.
      try { fs.rmSync(args.target + '.part', { force: true }); } catch (_) {}
      let page = takeDlPage(slot);
      const reused = !!page;
      if (!page) page = await chromeFor(slot).newBackgroundPage();
      const entry = { page, projectId: args.projectId || null, slot };
      dlPages.add(entry);
      let keep = false;
      try {
        const result = await Promise.race([
          download2kOnce({ ...args, slot, page }),
          new Promise((_, reject) => {
            const t = setTimeout(() => reject(new Error('Tải bản 2K quá lâu (quá 5 phút). Flow có thể đang bận; tool sẽ thử lại.')), DL_ATTEMPT_TIMEOUT_MS);
            t.unref?.();
          }),
        ]);
        keep = true;
        return result;
      } catch (e) {
        lastErr = e;
        if (canceled()) throw canceledError();
        // Flow đã báo rõ (không tăng được độ phân giải / dự án mất): thử lại chỉ tốn thời gian.
        if (isFatalDlError(e)) throw e;
      } finally {
        dlPages.delete(entry);
        if (keep && !canceled() && !page.isClosed()) keepDlPage(page);
        else if (page && !page.isClosed()) await Promise.race([page.close(), sleep(5000)]).catch(() => {});
      }
      // Tab cũ đã nạp sẵn Flow nên lần sau thử lại ngay; tab mới thì giãn để Flow ổn định.
      await sleep(reused ? 800 : 1500 * (i + 1));
    }
    throw lastErr;
    } finally { endTask(); }
  });
}

// Chờ file tải ghi xong trên đĩa: sự kiện tải của Playwright có thể đến trước khi file kịp ghi đầy đủ
// (đặc biệt với tải blob của Flow) — chép ngay lúc đó sẽ hụt/rỗng file. Chờ tới khi kích thước ổn định.
async function waitDownloadFile(download, timeoutMs = 60000) {
  const p = await download.path().catch(() => null);
  if (!p) return null;
  const deadline = Date.now() + timeoutMs;
  let lastSize = -1;
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(p)) {
        const size = fs.statSync(p).size;
        if (size > 1000 && size === lastSize) return p;
        lastSize = size;
        if (size > 1000) { await sleep(400); continue; }
      }
    } catch (_) {}
    await sleep(400);
  }
  try { return fs.existsSync(p) && fs.statSync(p).size > 1000 ? p : null; } catch (_) { return null; }
}

// Chuyển file vừa tải thẳng tới tmp trong _tam của dự án rồi xoá bản tạm của Playwright.
// Trả true khi tmp đã có file đủ lớn. Thất bại thì thử saveAs rồi xoá file gốc.
async function moveDownload(download, tmp) {
  const sizeOk = () => { try { return fs.existsSync(tmp) && fs.statSync(tmp).size > 1000; } catch (_) { return false; } };
  const srcPath = await waitDownloadFile(download).catch(() => null);
  if (srcPath && path.resolve(srcPath) !== path.resolve(tmp)) {
    try {
      try { fs.renameSync(srcPath, tmp); }
      catch (_) { fs.copyFileSync(srcPath, tmp); fs.rmSync(srcPath, { force: true }); }
      if (sizeOk()) return true;
    } catch (_) { /* rơi xuống saveAs bên dưới */ }
  }
  try {
    await download.saveAs(tmp);
    if (srcPath && path.resolve(srcPath) !== path.resolve(tmp)) {
      try { fs.rmSync(srcPath, { force: true }); } catch (_) {}
    }
    if (sizeOk()) return true;
  } catch (_) { /* thử lại sau khi chờ file ghi xong */ }
  const retryPath = await waitDownloadFile(download, 15000).catch(() => null);
  if (retryPath && path.resolve(retryPath) !== path.resolve(tmp)) {
    try {
      try { fs.renameSync(retryPath, tmp); }
      catch (_) { fs.copyFileSync(retryPath, tmp); fs.rmSync(retryPath, { force: true }); }
    } catch (_) {}
  }
  return sizeOk();
}

async function download2kOnce({ url, flowRef, target, projectId, page: givenPage, isCanceled, slot = 0 }) {
  const base = (url || '').replace(/\/$/, '');
  if (!base) throw new Error('Chưa có liên kết dự án Flow của ảnh này.');
  const page = givenPage || await chromeFor(slot).newBackgroundPage();
  const ownPage = !givenPage;
  try {
    // Không đợi trang tải xong hẳn, bấm ngay khi nút xuất hiện (bỏ các chờ thừa). Phần còn lại là thời gian Flow tự nâng ảnh lên 2K.
    await page.goto(`${base}/edit/${flowRef}`, { waitUntil: 'commit', timeout: 20000 });
    const dl = page.getByRole('button', { name: /Tải nội dung nghe nhìn xuống/ }).first();
    const state = await waitDownloadButton(page, DL_PAGE_READY_TIMEOUT_MS);
    if (state === 'gone') {
      // Dự án đã bị xóa/hết hạn: Flow trả trang "Không tìm thấy dự án", không có nút tải bản 2K.
      // Bấm "Quay lại dự án" để tab không kẹt ở trang lỗi rồi báo rõ để chạy lại cảnh.
      await backToProjects(page).catch(() => {});
      const e = new Error('Dự án Flow của ảnh này không còn tồn tại nên không tải được bản 2K. Hãy chạy lại để tạo dự án Flow mới.');
      e.code = 'FLOW_PROJECT_GONE';
      throw e;
    }
    if (state !== 'ready') {
      const notice = upscaleNotice(await visibleNoticeText(page));
      if (notice) throw flowUpscaleError(notice);
      throw new Error('Không mở được nút tải bản 2K trên Flow (trang tải quá lâu). Tool sẽ thử lại.');
    }
    await dl.click({ force: true });
    // Lựa chọn "2K" của Flow: chấp nhận cả tên đầy đủ lẫn tên ngắn, không vấp khi chữ đụng.
    const item = page.getByRole('menuitem', { name: /^\s*2K/ }).first();
    const looseItem = page.getByRole('menuitem', { name: /2K/ }).first();
    const itemP = item.waitFor({ timeout: 15000 }).then(() => item, () => null);
    const itemL = looseItem.waitFor({ timeout: 15000 }).then(() => looseItem, () => null);
    const foundItem = await Promise.race([itemP, itemL]);
    if (!foundItem) {
      const notice = upscaleNotice(await visibleNoticeText(page));
      if (notice) throw flowUpscaleError(notice);
      const e = new Error('Flow không hiện lựa chọn tải bản 2K cho ảnh này (có thể Flow không tăng được độ phân giải). Ảnh gốc vẫn được giữ; hãy thử lại hoặc chạy lại cảnh.');
      e.code = 'FLOW_NO_2K';
      throw e;
    }
    // Theo dõi thông báo "không tăng được độ phân giải" song song lúc chờ file tải về.
    let settled = false;
    const noticeCheck = waitForUpscaleNotice(page, DL_DOWNLOAD_TIMEOUT_MS + 2000, () => settled || !!(isCanceled && isCanceled()));
    let download;
    try {
      await foundItem.click({ force: true }); // bấm bình thường: đợi menu hiện xong, tránh trượt
      const first = await Promise.race([
        page.waitForEvent('download', { timeout: DL_DOWNLOAD_TIMEOUT_MS })
          .then((d) => ({ download: d }), (error) => ({ error })),
        noticeCheck.then((notice) => (notice ? { notice } : { noNotice: true })),
      ]);
      settled = true;
      if (first.notice) throw flowUpscaleError(first.notice);
      if (!first.download) {
        const notice = upscaleNotice(await visibleNoticeText(page));
        if (notice) throw flowUpscaleError(notice);
        throw first.error || new Error('Flow không trả file 2K.');
      }
      download = first.download;
    } finally {
      settled = true;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = target + '.part';
    let saved = false;
    // File tải về được chuyển thẳng vào tmp trong _tam của dự án, xoá bản tạm của trình duyệt.
    try {
      saved = await moveDownload(download, tmp);
    } catch (_) { /* thử blob bên dưới */ }
    if (!saved) {
      // Dự phòng: đọc thẳng blob trong trang (một số máy chặn thư mục tải của Chrome).
      try {
        const u = download.url();
        if (/^blob:/.test(u)) {
          const got = await readBlob(page, u);
          if (got && got.length > 1000) { fs.writeFileSync(tmp, got); saved = true; }
        }
      } catch (_) { /* báo lỗi bên dưới */ }
    }
    try {
      if (!saved) throw new Error('Flow không trả về file 2K hoàn chỉnh. Hãy bấm “Thử lại 2K”.');
      try {
        validate2kFile(tmp);
      } catch (e) {
        const err = new Error(`Flow trả file chưa đạt 2K: ${e.message}. Có thể Flow không tăng được độ phân giải cho ảnh này.`);
        err.code = 'FLOW_NO_2K';
        throw err;
      }
      // đặt đuôi file đúng theo nội dung thật (Flow có thể trả JPEG, PNG hoặc WebP)
      const head = fs.readFileSync(tmp).subarray(0, 12);
      const ext = head[0] === 0xff && head[1] === 0xd8 ? '.jpg' : head.subarray(1, 4).toString() === 'PNG' ? '.png' : head.subarray(8, 12).toString() === 'WEBP' ? '.webp' : path.extname(target) || '.png';
      const final = target.replace(/\.[^.\\/]+$/, '') + ext;
      fs.rmSync(final, { force: true });
      fs.renameSync(tmp, final);
      return final;
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      try { if (download.delete) await download.delete(); } catch (_) {}
      throw error;
    }
  } finally {
    if (ownPage) {
      await Promise.race([page.close(), new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
    }
  }
}

// Trình duyệt Flow vừa được mở lại (sau khi app/Chrome bị kill): dọn tab khôi phục từ phiên cũ
// ngay trước lượt mở tab đầu tiên, không để tab about:blank/dự án cũ nằm cạnh tab Flow.
chrome.setLaunchCleanup(() => closeStrayTabs().catch(() => {}));
// Các trình duyệt Flow phụ (slot 2, 3) cũng dọn tab phiên cũ khi vừa được mở lại.
for (const id of flowPool.allSlotIds()) {
  if (id === 0) continue;
  flowPool.chromeFor(id).setLaunchCleanup(() => closeStrayTabs(id).catch(() => {}));
}
// Khi một trình duyệt bị dọn hồ sơ để giao cho dự án khác: bỏ mọi tab 2K/tab dự án cũ khỏi sổ theo dõi.
flowPool.onPurge((slotId) => {
  for (const [key, pr] of [...tabs]) {
    pr.then((t) => { if (t.slot === slotId && tabs.get(key) === pr) tabs.delete(key); }).catch(() => {});
  }
  for (const entry of [...dlPages]) if (entry.slot === slotId) dlPages.delete(entry);
});

module.exports = { status, open, reveal, hide, close: async () => { await flowPool.closeAll(); }, connectBrowser, listBrowsers: () => chrome.listBrowsers(), generate, download2k, fetchFull, closeSceneTab, closeProjectTabs, closeStrayTabs, probeModels, _test: { getTab, releaseTab, attachFiles, composerThumbSrcs, composerAttachCount, closePicker, openPicker, waitPickerItem, waitPickerReady, verifyComposerOrder, projectNotFound, backToProjects, reopenFlowProject, waitProjectLocator, waitProjectState, setAspect916, settingsOpen, ensureSettings, upscaleNotice, flowUpscaleError, waitDownloadButton, chipHasModel, visibleModelNames, srcId, verifyComposerOrder, cleanModelLabel, findModelButton, moveDownload, Semaphore, openProjectsTab, newFlowProject, clickReusePrompt, dismissCoachmark } };
