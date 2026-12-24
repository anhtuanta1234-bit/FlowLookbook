// Quản lý tối đa 3 trình duyệt Flow riêng (cùng loại trình duyệt đã chọn trong Cài đặt).
// - Mỗi dự án được gán cố định 1 trình duyệt riêng để chạy song song, không dùng chung tab/phiên Flow.
// - Phân công dự án ↔ trình duyệt được lưu xuống đĩa: khởi động lại app vẫn chạy đúng trình duyệt cũ.
// - Trình duyệt trống chờ dự án mới; không chiếm trình duyệt của dự án khác (hết chỗ thì dự án xếp hàng chờ).
// - Khi dự án bị xóa/giải phóng bình thường: chỉ trả trình duyệt về trống, GIỮ phiên Gmail.
// - Chỉ khi gửi hết ảnh sang Telegram xong mới dọn sạch hồ sơ (wipe: true) và bắt buộc đăng nhập Gmail lại.
// - Trình duyệt phụ chỉ mở khi thật sự có dự án dùng, rảnh lâu sẽ tự đóng để tiết kiệm RAM/CPU.
const fs = require('fs');
const path = require('path');
const cfg = require('./config');
const chrome = require('./chrome');

const MAX_SLOTS = 3;
const MAX_TABS_PER_BROWSER = 4; // mỗi trình duyệt Flow chạy tối đa 4 tab song song (3 trình duyệt = 12 tab)
const IDLE_CLOSE_MS = 2 * 60 * 1000; // trình duyệt phụ rảnh quá 2 phút thì đóng để nhả RAM
const HOLD_MS = 10 * 60 * 1000; // đang mở cửa sổ cho người dùng đăng nhập/xem thì không tự đóng
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function enabledCount() {
  const n = Number(cfg.get().flowBrowserSlots);
  return Math.min(MAX_SLOTS, Math.max(1, Number.isFinite(n) ? Math.round(n) : MAX_SLOTS));
}

// Số tab Flow được chạy song song trên MỖI trình duyệt (tối đa 4).
// Cấu hình cũ maxParallelRuns được dùng làm giới hạn thấp hơn nếu người dùng chủ động đặt;
// mặc định 4 → 3 trình duyệt chạy tối đa 12 tab Flow cùng lúc.
function maxTabsPerSlot() {
  const n = Number(cfg.get().maxParallelRuns);
  return Math.min(MAX_TABS_PER_BROWSER, Math.max(1, Number.isFinite(n) ? Math.round(n) : MAX_TABS_PER_BROWSER));
}

// Tên thư mục hồ sơ riêng cho từng slot. Không được chứa tên hồ sơ slot 1 làm chuỗi con:
// chrome.js nhận diện tiến trình theo tên hồ sơ nên trùng chuỗi con sẽ đóng/nối nhầm trình duyệt.
function profileNameFor(id) {
  if (id === 0) return chrome.flowProfileName();
  const type = cfg.get().flowBrowser || 'chrome';
  const base = ['chrome', 'brave', 'coccoc'].includes(type) ? type : 'chrome';
  return `${base}-slot${id + 1}-profile`;
}

function profileDir(id) {
  return path.join(cfg.dataDir, profileNameFor(id));
}
let profileDirResolver = profileDir; // test có thể trỏ sang thư mục tạm để không đụng hồ sơ thật

function portFor(id) {
  const type = cfg.get().flowBrowser || 'chrome';
  const base = chrome.FLOW_BROWSER_PORTS[type] || 9333;
  // Cổng riêng từng slot: 9333 / 9343 / 9353 (Brave, Cốc Cốc tương tự). Tránh Firefly (9334) và Local (9336).
  return base + id * 10;
}

function makeChrome(id) {
  if (id === 0) return chrome.flow; // slot 1 dùng đúng trình duyệt/hồ sơ cũ → nâng cấp không phải đăng nhập lại
  return chrome.createChrome({
    getPort: () => portFor(id),
    profileName: () => profileNameFor(id),
    startUrl: 'https://flow.google.com/',
    stagingDownload: true,
    findExe: () => chrome.findBrowserExe(cfg.get().flowBrowser || 'chrome'),
  });
}

const slots = Array.from({ length: MAX_SLOTS }, (_, id) => ({
  id,
  chrome: makeChrome(id),
  ownerProjectId: null, // dự án "sở hữu" cố định trình duyệt này
  reserved: null, // đang chuẩn bị (dọn hồ sơ) cho dự án này
  needsLogin: true, // hồ sơ mới/dọn xong → phải đăng nhập Gmail trước khi chạy
  initialized: false,
  activeTasks: 0, // số thao tác Flow đang chạy trên trình duyệt này
  jobs: 0, // số lượt Flow đang giữ suất chạy (giới hạn tối đa 4 tab/trình duyệt)
  everUsed: false,
  lastUsedAt: 0,
  holdUntil: 0,
  purging: null,
}));

const purgeHooks = [];
const changeListeners = new Set();
let isOwnerBusy = () => false;
let notifyTimer = null;
const state = { file: '' }; // file lưu phân công dự án ↔ trình duyệt (server gắn lúc khởi động)

function saveState() {
  if (!state.file) return;
  const owners = {};
  const needs = {};
  for (const s of slots) {
    if (s.ownerProjectId) owners[s.id] = s.ownerProjectId;
    if (s.initialized) needs[s.id] = !!s.needsLogin;
  }
  try {
    fs.mkdirSync(path.dirname(state.file), { recursive: true });
    fs.writeFileSync(state.file, JSON.stringify({ owners, needsLogin: needs }, null, 2));
  } catch (_) {}
}

// Gắn file trạng thái (server gọi 1 lần lúc khởi động) và khôi phục phân công trình duyệt của từng dự án.
function attachState(file) {
  state.file = file;
  let data = null;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  if (data && typeof data === 'object') {
    const seen = new Set();
    const owners = data.owners && typeof data.owners === 'object' ? data.owners : {};
    for (const [k, v] of Object.entries(owners)) {
      const id = Number(k);
      if (!Number.isInteger(id) || id < 0 || id >= MAX_SLOTS) continue;
      if (typeof v !== 'string' || !v || seen.has(v)) continue;
      seen.add(v);
      slots[id].ownerProjectId = v;
    }
    const needs = data.needsLogin && typeof data.needsLogin === 'object' ? data.needsLogin : {};
    for (const [k, v] of Object.entries(needs)) {
      const id = Number(k);
      if (!Number.isInteger(id) || id < 0 || id >= MAX_SLOTS) continue;
      // Chỉ áp dụng cho slot được lưu rõ ràng; slot chưa từng lưu (nâng cấp từ bản cũ) vẫn theo hồ sơ có sẵn.
      if (slots[id].ownerProjectId || v === true) {
        slots[id].initialized = true;
        slots[id].needsLogin = !!v;
      }
    }
  }
  notifyChanged();
  return slotsForStatus();
}

// Bỏ chủ sở hữu của dự án không còn tồn tại (vd. dự án tự xóa lúc app tắt).
// Giữ nguyên phiên Gmail (chỉ xóa dự án thông thường, chưa gửi Telegram xong thì không dọn hồ sơ).
// Hồ sơ còn sót của slot đang chờ đăng nhập lại (app tắt giữa chừng lúc dọn sau Telegram) thì dọn nốt.
function reconcile(validOwner) {
  let changed = false;
  for (const s of slots) {
    if (s.ownerProjectId && typeof validOwner === 'function' && !validOwner(s.ownerProjectId)) {
      s.ownerProjectId = null;
      changed = true;
    }
    if (!s.ownerProjectId && s.initialized && s.needsLogin && fs.existsSync(profileDirResolver(s.id))) {
      // Hồ sơ còn sót của slot đang chờ đăng nhập lại (vd. app tắt giữa chừng lúc dọn sau Telegram): dọn nốt.
      if (!s.purging) s.purging = purgeSlot(s).finally(() => { s.purging = null; notifyChanged(); });
    }
  }
  if (changed) saveState();
  return changed;
}

function onPurge(fn) { if (typeof fn === 'function') purgeHooks.push(fn); }
function onChange(fn) { if (typeof fn === 'function') changeListeners.add(fn); }
function setBusyCheck(fn) { isOwnerBusy = typeof fn === 'function' ? fn : () => false; }

// Báo cho server biết có slot vừa rảnh/đổi trạng thái để chạy tiếp hàng đợi (gộp nhiều lần gọi trong 30ms).
function notifyChanged() {
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    for (const fn of changeListeners) { try { fn(); } catch (_) {} }
  }, 30);
  notifyTimer.unref?.();
}

function initSlot(s) {
  if (s.initialized) return s;
  s.initialized = true;
  // Slot 1 (hồ sơ cũ) có sẵn đăng nhập từ trước → không bắt đăng nhập lại khi nâng cấp.
  // Slot mới chưa có hồ sơ → cần đăng nhập Gmail lần đầu.
  try { s.needsLogin = !fs.existsSync(profileDirResolver(s.id)); } catch (_) { s.needsLogin = true; }
  return s;
}

function chromeFor(id) {
  const i = Math.min(MAX_SLOTS - 1, Math.max(0, Number.isInteger(id) ? id : 0));
  return slots[i].chrome;
}

function allSlotIds() { return slots.map((s) => s.id); }

function slotOfProject(projectId) {
  if (!projectId) return null;
  return slots.find((s) => s.ownerProjectId === projectId) || null;
}

function slotIdOfProject(projectId) {
  const s = slotOfProject(projectId);
  return s ? s.id : null;
}

// Luôn hiện đủ các trình duyệt Flow đang bật (mặc định 3) để người dùng thấy và đăng nhập trước khi chạy.
function slotsForStatus() {
  const n = enabledCount();
  return slots.filter((s, i) => i < n || s.ownerProjectId || s.reserved || s.purging || s.activeTasks > 0 || s.jobs > 0);
}

function markVisible(id, ms = HOLD_MS) {
  const s = slots[id];
  if (!s) return;
  s.everUsed = true;
  s.lastUsedAt = Date.now();
  s.holdUntil = Date.now() + ms;
}

function beginTask(id) {
  const s = slots[Math.min(MAX_SLOTS - 1, Math.max(0, Number(id) || 0))];
  initSlot(s);
  s.everUsed = true;
  s.activeTasks++;
  s.lastUsedAt = Date.now();
  return s.id;
}

function endTask(id) {
  const s = slots[Math.min(MAX_SLOTS - 1, Math.max(0, Number(id) || 0))];
  s.activeTasks = Math.max(0, s.activeTasks - 1);
  s.lastUsedAt = Date.now();
  notifyChanged();
}

function isSlotBusy(id) {
  const s = slots[id];
  if (!s) return false;
  return s.activeTasks > 0 || s.jobs > 0 || !!s.reserved || !!s.purging;
}

// Còn suất chạy tab Flow trên trình duyệt này không (tối đa 4 tab/trình duyệt).
function hasCapacity(id) {
  const s = slots[id];
  if (!s) return false;
  return s.jobs < maxTabsPerSlot();
}

function reserveTask(id) {
  const s = slots[id];
  if (!s) return 0;
  initSlot(s);
  s.jobs++;
  s.everUsed = true;
  s.lastUsedAt = Date.now();
  return s.jobs;
}

function releaseTask(id) {
  const s = slots[id];
  if (!s) return;
  s.jobs = Math.max(0, s.jobs - 1);
  s.lastUsedAt = Date.now();
  notifyChanged();
}

function markNeedsLogin(id, v = true) {
  const s = slots[id];
  if (!s) return;
  initSlot(s);
  const next = !!v;
  if (s.needsLogin === next) return;
  s.needsLogin = next;
  saveState();
  notifyChanged();
}

function needsLogin(id) {
  const s = slots[id];
  if (!s) return true;
  initSlot(s);
  return !!s.needsLogin;
}

function ownerOf(id) {
  const s = slots[id];
  return s ? s.ownerProjectId : null;
}

function claim(s, projectId) {
  initSlot(s);
  s.ownerProjectId = projectId;
  s.reserved = null;
  s.lastUsedAt = Date.now();
  s.everUsed = true;
  saveState();
  return s;
}

// Dọn sạch trình duyệt của slot: đóng hẳn tiến trình + xóa hồ sơ (cookie, đăng nhập, lịch sử Flow cũ).
async function purgeSlot(s) {
  for (const hook of purgeHooks) { try { hook(s.id); } catch (_) {} }
  try { await s.chrome.close(); } catch (_) {}
  const dir = profileDirResolver(s.id);
  for (let i = 0; i < 8; i++) {
    try {
      if (!fs.existsSync(dir)) break;
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {}
    if (!fs.existsSync(dir)) break;
    await sleep(300);
  }
  s.purging = null;
}

// Xin cấp trình duyệt cho dự án (đồng bộ).
// - Dự án đã có trình duyệt riêng thì LUÔN dùng lại đúng trình duyệt đó (giữ phiên đăng nhập).
// - Dự án mới chỉ nhận trình duyệt đang trống; KHÔNG chiếm trình duyệt của dự án khác.
// - Hết trình duyệt trống thì trả null: dự án xếp hàng chờ tới khi có dự án bị xóa/giải phóng.
function requestSlot(projectId) {
  if (!projectId) return null;
  const existing = slotOfProject(projectId);
  if (existing) return existing;
  const n = enabledCount();
  for (let i = 0; i < n; i++) {
    const s = slots[i];
    if (s.ownerProjectId || s.reserved || s.purging || s.activeTasks > 0 || s.jobs > 0) continue;
    return claim(s, projectId);
  }
  return null;
}

// Chỉ nhận trình duyệt đã sẵn sàng chạy (không đang dọn hồ sơ và đã đăng nhập Gmail).
// Dự án đã có trình duyệt riêng thì trả về đúng trình duyệt đó (dù chưa đăng nhập) để nơi gọi tự chờ.
function requestReadySlot(projectId) {
  if (!projectId) return null;
  const existing = slotOfProject(projectId);
  if (existing) return existing;
  const n = enabledCount();
  for (let i = 0; i < n; i++) {
    const s = slots[i];
    if (s.ownerProjectId || s.reserved || s.purging || s.activeTasks > 0 || s.jobs > 0) continue;
    initSlot(s);
    if (s.needsLogin) continue; // chưa đăng nhập: không chiếm slot, chờ người dùng đăng nhập
    return claim(s, projectId);
  }
  return null;
}

// Dự án bị xóa / hủy khỏi hàng đợi: trả trình duyệt của dự án đó về trạng thái trống.
// Mặc định GIỮ phiên Gmail (chỉ xóa dự án thông thường). Chỉ khi opts.wipe = true
// (gửi hết ảnh Telegram xong) mới dọn sạch hồ sơ và bắt buộc đăng nhập Gmail lại.
function releaseProject(projectId, opts = {}) {
  if (!projectId) return null;
  const s = slotOfProject(projectId);
  if (!s) return null;
  initSlot(s);
  const wipe = !!(opts && opts.wipe);
  if (!wipe) {
    s.ownerProjectId = null;
    s.reserved = null;
    saveState();
    notifyChanged();
    return s.purging || null;
  }
  if (s.purging) {
    // Đang dọn hồ sơ của lần giải phóng trước: vẫn bỏ chủ để dự án mới không bị kẹt, dọn lại cho sạch.
    s.ownerProjectId = null;
    s.needsLogin = true;
    s.everUsed = false;
    s.reserved = null;
    saveState();
    notifyChanged();
    return s.purging;
  }
  s.ownerProjectId = null;
  s.reserved = null;
  s.needsLogin = true;
  s.everUsed = false;
  saveState();
  s.purging = purgeSlot(s).finally(() => { s.purging = null; notifyChanged(); });
  notifyChanged();
  return s.purging;
}

// Dùng cho việc nền (tải 2K…): đợi đến khi dự án có trình duyệt sẵn sàng (đã dọn xong + đã đăng nhập).
async function ensureSlot(projectId) {
  for (;;) {
    const s = requestSlot(projectId);
    if (s && !s.reserved && !s.purging && !needsLogin(s.id)) return s;
    await sleep(500);
  }
}

// Người dùng vừa đăng nhập xong: hết thời gian giữ cửa sổ mở, cho phép tự đóng trình duyệt phụ khi rảnh.
function endHold(id) {
  const s = slots[id];
  if (!s) return;
  s.holdUntil = 0;
  if (s.lastUsedAt) s.lastUsedAt = Math.min(s.lastUsedAt, Date.now() - IDLE_CLOSE_MS);
}

// Đóng toàn bộ trình duyệt Flow (giữ nguyên hồ sơ + chủ sở hữu để lần sau cùng dự án mở lại không phải đăng nhập lại).
async function closeAll() {
  await Promise.allSettled(slots.map(async (s) => {
    if (s.id !== 0 && !s.initialized && !s.everUsed) return;
    try { await s.chrome.close(); } catch (_) {}
  }));
}

// Đổi loại trình duyệt (Chrome/Brave/Cốc Cốc): đóng hết, bỏ chủ sở hữu cũ; hồ sơ của loại mới dùng trạng thái đăng nhập riêng.
async function resetForBrowserChange() {
  await closeAll();
  for (const s of slots) {
    s.ownerProjectId = null;
    s.reserved = null;
    s.purging = null;
    s.activeTasks = 0;
    s.jobs = 0;
    s.everUsed = false;
    s.lastUsedAt = 0;
    s.holdUntil = 0;
    s.initialized = false;
  }
  saveState();
}

// Đóng trình duyệt phụ đang rảnh lâu để nhả RAM/CPU. Không đóng trình duyệt chính (slot 1) để giữ nguyên trải nghiệm cũ.
async function closeIdleExtras() {
  const n = enabledCount();
  for (let i = 1; i < MAX_SLOTS; i++) {
    const s = slots[i];
    if (!s.initialized || !s.everUsed) continue;
    if (s.activeTasks > 0 || s.jobs > 0 || s.reserved || s.purging) continue;
    if (s.ownerProjectId) { try { if (isOwnerBusy(s.ownerProjectId)) continue; } catch (_) {} }
    if (Date.now() < s.holdUntil) continue;
    if (Date.now() - (s.lastUsedAt || 0) < IDLE_CLOSE_MS) continue;
    let running = false;
    try { running = await s.chrome.isRunning(); } catch (_) {}
    if (!running) continue;
    if (i >= n && s.ownerProjectId) continue; // vừa giảm số slot nhưng dự án cũ còn giữ: để yên cho tới khi đổi dự án
    try { await s.chrome.close(); } catch (_) {}
  }
}

const idleTimer = setInterval(() => { closeIdleExtras().catch(() => {}); }, 30000);
idleTimer.unref?.();

module.exports = {
  MAX_SLOTS,
  MAX_TABS_PER_BROWSER,
  enabledCount,
  maxTabsPerSlot,
  chromeFor,
  profileNameFor,
  profileDir,
  portFor,
  allSlotIds,
  slotsForStatus,
  slotOfProject,
  releaseProject,
  slotIdOfProject,
  ownerOf,
  requestSlot,
  requestReadySlot,
  ensureSlot,
  beginTask,
  endTask,
  hasCapacity,
  reserveTask,
  releaseTask,
  isSlotBusy,
  markVisible,
  endHold,
  markNeedsLogin,
  needsLogin,
  closeAll,
  resetForBrowserChange,
  onPurge,
  onChange,
  setBusyCheck,
  attachState,
  reconcile,
  closeIdleExtras,
  _test: { slots, purgeSlot, IDLE_CLOSE_MS, saveState, setProfileDir: (fn) => { profileDirResolver = typeof fn === 'function' ? fn : profileDir; } },
};
