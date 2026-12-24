// Xóa logo Local: MỖI DỰ ÁN một cửa sổ Chrome riêng (profile + cổng CDP riêng), không dùng chung
// cửa sổ giữa các dự án và tách hoàn toàn với 3 trình duyệt Flow / Firefly.
// Không đăng nhập Gmail; chỉ mở trang tiến trình local-logo.html của đúng dự án.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./config');
const chrome = require('./chrome');

const BASE_PORT = 19400;
const instances = new Map(); // projectId -> { chrome, port, profileName }
let nextPort = BASE_PORT;

function projectKey(projectId) {
  return String(projectId || '').trim();
}

// Tên hồ sơ riêng, an toàn cho đường dẫn và không trùng/không chứa tên hồ sơ của dự án khác
// hay của Flow/Firefly (chrome.js nhận diện tiến trình theo chuỗi con của đường dẫn hồ sơ).
function profileNameFor(projectId) {
  const id = projectKey(projectId);
  const safe = id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'x';
  const hash = crypto.createHash('sha1').update(id).digest('hex').slice(0, 8);
  return `local-logo-${safe}-${hash}-profile`;
}

function portFor(projectId) {
  const inst = instances.get(projectKey(projectId));
  return inst ? inst.port : 0;
}

// Lấy (hoặc tạo) bộ Chrome riêng cho đúng dự án này.
function forProject(projectId) {
  const id = projectKey(projectId);
  if (!id) return null;
  const existing = instances.get(id);
  if (existing) return existing.chrome;
  const port = nextPort++;
  const profileName = profileNameFor(id);
  const ch = chrome.createChrome({
    getPort: () => port,
    profileName: () => profileName,
    startUrl: 'about:blank',
    muteTranslate: true,
  });
  instances.set(id, { chrome: ch, port, profileName });
  return ch;
}

function get(projectId) {
  return instances.get(projectKey(projectId))?.chrome || null;
}

async function removeProfileDir(dir) {
  for (let i = 0; i < 8; i++) {
    try {
      if (!fs.existsSync(dir)) break;
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {}
    if (!fs.existsSync(dir)) break;
    await new Promise((r) => setTimeout(r, 300));
  }
}

// Đóng cửa sổ Local của đúng dự án (khi dự án xong/bị xóa) để không tốn RAM.
async function closeProject(projectId) {
  const id = projectKey(projectId);
  const inst = instances.get(id);
  if (!inst) return;
  instances.delete(id);
  try { await inst.chrome.close(); } catch (_) {}
  await removeProfileDir(path.join(cfg.dataDir, inst.profileName));
}

async function closeAll() {
  const ids = [...instances.keys()];
  await Promise.allSettled(ids.map((id) => closeProject(id)));
}

module.exports = {
  BASE_PORT,
  profileNameFor,
  portFor,
  forProject,
  get,
  closeProject,
  closeAll,
  _test: { instances },
};
