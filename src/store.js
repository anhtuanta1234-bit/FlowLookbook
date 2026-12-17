// Lưu dự án dạng file JSON + thư mục ảnh. Đơn giản, không cần cài cơ sở dữ liệu.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./config');
const { cleanPrompt, cleanPromptsIn } = require('./prompt-cleanup');
const { imageDimensions, is2kForReference } = require('./image');
const { normalizeLogoRemoval, logoRemovalPending } = require('./workflow');

const projectsDir = () => path.join(cfg.dataDir, 'projects');
const kocDir = () => path.join(cfg.dataDir, 'koc');
const templatesFile = () => path.join(cfg.dataDir, 'templates.json');

const uid = (n = 8) => crypto.randomBytes(n).toString('hex');

// Tên an toàn cho Windows: bỏ ký tự cấm, ký tự điều khiển, chấm/khoảng trắng cuối,
// và tránh tên thiết bị dành riêng (CON, PRN, AUX, NUL, COM1…9, LPT1…9).
function safeName(s) {
  let out = String(s ?? '')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/[\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(out)) out = '_' + out;
  return out.slice(0, 80).replace(/[. ]+$/g, '') || 'du-an';
}

function suffixedFolder(base, suffix) {
  const tail = ` (${suffix})`;
  return `${base.slice(0, Math.max(1, 80 - tail.length)).trimEnd()}${tail}`;
}

// Máy cài mới: ô prompt để trống. Chính chủ máy lưu 3 prompt riêng trong data/templates.json
// (không nằm trong repo/installer) nên chỉ máy đó có sẵn, máy khác cài lên vẫn trống.
const DEFAULT_TEMPLATES = {
  stage1: {
    vi: '',
    negative: 'plastic skin, CGI, 3D render, AI artifacts, blur, distortion, over-sharpening, over-smoothing',
  },
  stage2: {
    vi: '',
    negative: 'plastic skin, CGI, render, doll face, extra fingers, distorted body, strong HDR, studio lighting, AI artifacts, over-smoothing',
  },
  stage3: {
    vi: '',
    negative: 'plastic skin, CGI, render, doll face, extra fingers, distorted body, strong HDR, studio lighting, AI artifacts, over-smoothing, changing background details',
  },
};

function templates() {
  try {
    const saved = JSON.parse(fs.readFileSync(templatesFile(), 'utf8'));
    const merged = { ...DEFAULT_TEMPLATES, ...saved };
    // templates.json do bản cũ lưu cũng có thể dính đoạn prompt đã bỏ.
    for (const st of Object.keys(merged)) {
      if (merged[st] && typeof merged[st] === 'object') {
        for (const k of Object.keys(merged[st])) merged[st][k] = cleanPrompt(merged[st][k]);
      }
    }
    return merged;
  } catch (_) { return DEFAULT_TEMPLATES; }
}
function saveTemplates(t) {
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  fs.writeFileSync(templatesFile(), JSON.stringify(t, null, 2));
}

// ---------- Dự án ----------
// Chỉ lấy phần cuối của id: không để id điều khiển đường dẫn ra ngoài projects/ (path traversal).
// '.'/'..' là trường hợp đặc biệt của basename → đưa về tên giả vô hại để remove() không xoá nhầm cả thư mục cha.
const pdir = (id) => {
  const base = path.basename(String(id || ''));
  return path.join(projectsDir(), base === '.' || base === '..' ? '__invalid__' : base);
};
// ID dự án do tool tạo (uid(5)) luôn là 10 ký tự hex thường. Dùng để chặn id lạ trước khi đụng file system.
function isValidProjectId(id) {
  return /^[a-f0-9]{10}$/.test(String(id || ''));
}
const pfile = (id) => path.join(pdir(id), 'project.json');

// Việc Flow/2K thật sự đang chạy. Tách khỏi xóa logo để một dự án đang chờ Chọn ảnh Bước 4
// không chặn dự án khác bấm “Tải hết ảnh về & Dọn dẹp”.
function hasFlowWork(proj) {
  const states = [proj?.s1, proj?.s2, ...(proj?.s3?.scenes || [])].filter(Boolean);
  return states.some((state) =>
    state.hq?.status === 'loading' ||
    (state.runs || []).some((run) =>
      run.status === 'queued' ||
      run.status === 'running' ||
      run.upgrading === true
    ) ||
    state.chosen?.status === 'saving'
  );
}

function hasActiveWork(proj) {
  return hasFlowWork(proj) || [proj?.s1, proj?.s2, ...(proj?.s3?.scenes || [])]
    .filter(Boolean)
    .some((state) => logoRemovalPending(state));
}

function legacyOutputFolder(proj, projects) {
  const base = safeName(proj.name);
  const key = base.toLowerCase();
  const claimed = projects.some((other) => other.id !== proj.id && other.outputFolder && safeName(other.outputFolder).toLowerCase() === key);
  if (claimed) return suffixedFolder(base, proj.id);
  const peers = projects.filter((other) => other.id !== proj.id && !other.outputFolder && safeName(other.name).toLowerCase() === key);
  const owner = [...peers, proj].sort((a, b) => (a.createdAt - b.createdAt) || a.id.localeCompare(b.id))[0];
  return owner.id === proj.id ? base : suffixedFolder(base, proj.id);
}

function outputFolderFor(proj) {
  if (proj.outputFolder) return safeName(proj.outputFolder);
  const projects = list();
  return legacyOutputFolder(proj, projects);
}

function allocateOutputFolder(name, id) {
  const projects = list();
  const occupied = new Set(projects.map((p) => p.outputFolder ? safeName(p.outputFolder) : legacyOutputFolder(p, projects)).map((x) => x.toLowerCase()));
  const base = safeName(name);
  const root = cfg.get().outputRoot;
  let candidate = base;
  if (occupied.has(candidate.toLowerCase()) || fs.existsSync(path.join(root, candidate))) candidate = suffixedFolder(base, id);
  let suffix = 1;
  while (occupied.has(candidate.toLowerCase()) || fs.existsSync(path.join(root, candidate))) {
    candidate = suffixedFolder(base, `${id}-${suffix++}`);
  }
  return candidate;
}

// Đổi tên dự án thì thư mục ảnh 2K cũng đổi theo tên mới: tính tên thư mục đích
// (tránh trùng thư mục của dự án khác / thư mục mồ côi trên ổ), rồi chuyển thư mục thật.
function planRenamedFolder(proj, newName) {
  const oldFolder = outputFolderFor(proj);
  const base = safeName(newName);
  if (base.toLowerCase() === oldFolder.toLowerCase()) return oldFolder;
  return allocateOutputFolder(newName, proj.id);
}

function moveProjectOutputFolder(proj, newName) {
  const oldFolder = outputFolderFor(proj);
  const target = planRenamedFolder(proj, newName);
  if (target.toLowerCase() === oldFolder.toLowerCase()) return { folder: oldFolder, moved: false };
  const root = cfg.get().outputRoot;
  const oldPath = path.join(root, oldFolder);
  const newPath = path.join(root, target);
  if (!fs.existsSync(oldPath)) return { folder: target, moved: false };
  if (fs.existsSync(newPath)) throw new Error(`Thư mục “${target}” đã tồn tại trong thư mục lưu ảnh.`);
  fs.renameSync(oldPath, newPath);
  return { folder: target, moved: true };
}

function newRuns() { return []; }

// So tên dự án không phân biệt hoa/thường, bỏ khoảng trắng thừa — dùng để chặn trùng tên.
function nameExists(name, excludeId) {
  const key = safeName(name).toLowerCase();
  return list().some((p) => p.id !== excludeId && safeName(p.name).toLowerCase() === key);
}

// ---------- Tên dự án đã gửi Telegram trong ngày ----------
// Dự án gửi Telegram xong sẽ bị xóa ngay, nên phải lưu riêng tên đã dùng trong ngày:
// hôm nay đã gửi “dự án 1” thì không cho tạo lại “dự án 1” nữa (tránh nhầm lẫn).
const sentProjectsFile = () => path.join(cfg.dataDir, 'sent-projects.json');
function sentProjectsToday() {
  try {
    const hist = JSON.parse(fs.readFileSync(sentProjectsFile(), 'utf8'));
    const list = hist && typeof hist === 'object' && Array.isArray(hist[cfg.todayKey()]) ? hist[cfg.todayKey()] : [];
    return list.map((n) => safeName(n)).filter(Boolean);
  } catch (_) { return []; }
}
function sentProjectNameToday(name) {
  const key = safeName(name).toLowerCase();
  return sentProjectsToday().some((n) => safeName(n).toLowerCase() === key);
}
function markSentProjectName(name) {
  const clean = safeName(name);
  if (!clean) return;
  const key = clean.toLowerCase();
  const today = cfg.todayKey();
  const names = sentProjectsToday();
  if (!names.some((n) => n.toLowerCase() === key)) names.push(clean);
  // Chỉ giữ tên của hôm nay; sang ngày mới thì danh sách tự làm lại từ đầu.
  try {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    fs.writeFileSync(sentProjectsFile(), JSON.stringify({ [today]: names }));
  } catch (_) {}
}

function createProject(name) {
  const id = uid(5);
  const t = templates();
  const proj = {
    id,
    name: safeName(name),
    outputFolder: allocateOutputFolder(name, id),
    createdAt: Date.now(),
    stage: 1, // bước đang mở
    maxStage: 1, // bước cao nhất đã mở (các bước sau còn khóa)
    // bước 1: tách trang phục
    s1: { inputs: [], promptVi: t.stage1.vi, promptEn: '', runs: newRuns(), approved: null, flowUrl: null },
    // bước 2: ghép KOC
    s2: { kocId: null, extras: [], promptVi: t.stage2.vi, promptEn: '', runs: newRuns(), approved: null, flowUrl: null },
    // bước 3: ghép cảnh thật; mỗi cảnh có runs riêng
    s3: { promptVi: t.stage3.vi, promptEn: '', extras: [], scenes: [], nextOrder: 1 },
    // bước 0: lấy ảnh / video từ link
    social: { platform: 'instagram', url: '', done: false, videoMode: false, videoPlatform: 'instagram', videoUrl: '' },
  };
  fs.mkdirSync(path.join(pdir(id), 'assets'), { recursive: true });
  save(proj, { immediate: true });
  return proj;
}

// Dự án cũ còn lưu chữ “bấm Ổn” trong nhật ký Bước 4: đổi sang “bấm Chọn” ngay khi đọc,
// không cần người dùng làm lại ảnh. Ghi đè project.json lúc migrate để không hiện lại ở lần mở sau.
function cleanOldLogoWordingIn(p) {
  const fix = (s) => (typeof s === 'string' && s.includes('Ổn') ? s.replace(/Ổn/g, 'Chọn') : s);
  for (const sc of p?.s3?.scenes || []) {
    const lr = sc?.logoRemoval;
    if (!lr) continue;
    lr.note = fix(lr.note);
    lr.error = fix(lr.error);
    if (Array.isArray(lr.phases)) for (const ph of lr.phases) if (ph) ph.note = fix(ph.note);
  }
}

// Dữ liệu cũ có thể thiếu trường (hoặc bị sửa tay). Chuẩn hóa để server không crash và giao diện luôn có mảng/object.
function normalizeProject(p) {
  if (!p || typeof p !== 'object') return null;
  if (!Array.isArray(p.s1?.inputs)) p.s1 = { ...(p.s1 || {}), inputs: [] };
  if (!Array.isArray(p.s1.runs)) p.s1.runs = [];
  if (!Array.isArray(p.s2?.extras)) p.s2 = { ...(p.s2 || {}), extras: [] };
  if (!Array.isArray(p.s2.runs)) p.s2.runs = [];
  if (!p.s3 || typeof p.s3 !== 'object') p.s3 = {};
  if (!Array.isArray(p.s3.extras)) p.s3.extras = [];
  if (!Array.isArray(p.s3.scenes)) p.s3.scenes = [];
  p.s3.scenes = p.s3.scenes.filter((sc) => sc && typeof sc === 'object');
  for (const sc of p.s3.scenes) {
    if (!Array.isArray(sc.runs)) sc.runs = [];
    if (!Array.isArray(sc.extras)) sc.extras = [];
    sc.multiPick = !!sc.multiPick;
    if (!Array.isArray(sc.chosens)) sc.chosens = [];
    // migrate: nếu có chosen đơn mà chưa có chosens
    if (sc.chosen && sc.chosens.length === 0) sc.chosens = [sc.chosen];
    if (!sc.chosen && sc.chosens.length > 0) sc.chosen = sc.chosens[sc.chosens.length - 1];
    sc.logoRemoval = normalizeLogoRemoval(sc.logoRemoval);
  }
  cleanOldLogoWordingIn(p);
  if (!p.social || typeof p.social !== 'object') p.social = { platform: 'instagram', url: '', done: false };
  p.social.platform = p.social.platform === 'tiktok' ? 'tiktok' : 'instagram';
  p.social.url = typeof p.social.url === 'string' ? p.social.url : '';
  p.social.done = !!p.social.done;
  p.social.videoMode = !!p.social.videoMode;
  p.social.videoPlatform = p.social.videoPlatform === 'tiktok' ? 'tiktok' : 'instagram';
  p.social.videoUrl = typeof p.social.videoUrl === 'string' ? p.social.videoUrl : '';
  const allRuns = [p.s1, p.s2, ...p.s3.scenes].flatMap((st) => st.runs);
  for (const r of allRuns) {
    if (!r || typeof r !== 'object') continue;
    if (!Array.isArray(r.images)) r.images = [];
    if (!Array.isArray(r.tiles)) r.tiles = [];
    if (!Array.isArray(r.preview2kPending)) r.preview2kPending = [];
  }
  // Số thứ tự cảnh ổn định: dùng để đặt tên file output, không đổi khi xóa cảnh phía trước.
  const used = new Set(p.s3.scenes.filter((s) => s && Number.isInteger(s.order) && s.order > 0).map((s) => s.order));
  for (const sc of p.s3.scenes) {
    if (!sc || typeof sc !== 'object') continue;
    if (!Number.isInteger(sc.order) || sc.order < 1) {
      let n = 1; while (used.has(n)) n++;
      sc.order = n; used.add(n);
    }
  }
  // Bộ đếm chỉ tăng: xóa cảnh cuối rồi thêm cảnh mới KHÔNG được dùng lại số cũ (tránh ghi đè ảnh đã lưu).
  const maxOrder = p.s3.scenes.reduce((m, s) => Math.max(m, s.order || 0), 0);
  if (!Number.isInteger(p.s3.nextOrder) || p.s3.nextOrder <= maxOrder) p.s3.nextOrder = maxOrder + 1;
  // Bước 4 (xóa logo) cũng là bước thật: giữ nguyên khi mở lại app, không để dự án
  // đang ở Bước 4 bị đẩy về Bước 1 sau khi khởi động lại.
  p.stage = [1, 2, 3, 4].includes(p.stage) ? p.stage : 1;
  p.maxStage = Math.max(p.maxStage || 1, p.stage);
  // Ảnh cắt gọn từ bản 2K trước đây bị gắn "chưa đạt 2K" ở ngưỡng cạnh ngắn 1024px.
  // Theo chuẩn ảnh tham chiếu mới (≥512px) ảnh đó hợp lệ → bỏ lỗi cũ ngay khi đọc dự án.
  for (const key of ['s1', 's2']) {
    const st = p[key];
    if (st?.hq?.code === 'cropped' && st.approved
      && is2kForReference(imageDimensions(assetPath(p.id, st.approved)))) {
      st.hq = { status: 'done', for: st.approved, manual: true };
    }
  }
  // Dự án cũ lưu sẵn prompt 35mm trong project.json → dọn ngay khi đọc, kể cả bản Anh.
  cleanPromptsIn(p);
  return p;
}

// Chạy 1 lần lúc server khởi động: ghi đè project.json của các dự án cũ đã được dọn.
function migrateProjects(log = () => {}) {
  let changed = 0;
  fs.mkdirSync(projectsDir(), { recursive: true });
  for (const id of fs.readdirSync(projectsDir())) {
    const file = pfile(id);
    let raw;
    try {
      if (!fs.statSync(file).isFile()) continue;
      raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch (_) { continue; }
    const before = JSON.stringify(raw);
    cleanPromptsIn(raw);
    cleanOldLogoWordingIn(raw);
    if (JSON.stringify(raw) !== before) {
      try {
        // Ghi ngay (không gộp) để lần đọc kế tiếp trên đĩa đã là bản mới.
        save(raw, { immediate: true });
        projectCache.delete(path.basename(String(raw.id || id)));
        changed++;
      }
      catch (er) { log('prompt migrate failed ' + id + ': ' + er.message); }
    }
  }
  if (changed) log('dọn prompt 35mm cũ trong ' + changed + ' dự án');
  return changed;
}

// Số thứ tự hiển thị/tên file của một cảnh (ổn định qua các lần xóa/thêm cảnh).
function sceneOrder(proj, sceneId) {
  const scenes = proj?.s3?.scenes || [];
  const sc = scenes.find((s) => s.id === sceneId);
  if (!sc) return 0;
  if (!Number.isInteger(sc.order) || sc.order < 1) {
    const used = new Set(scenes.filter((s) => s !== sc && Number.isInteger(s.order) && s.order > 0).map((s) => s.order));
    let n = 1; while (used.has(n)) n++;
    sc.order = n;
  }
  return sc.order;
}

// ---------- Bộ đệm dự án ----------
// Khi nhiều dự án chạy cùng lúc, mỗi bước tiến trình lại ghi/đọc project.json.
// Giữ bản mới nhất trong RAM và gộp ghi đĩa (~120ms/lần) để giao diện không bị giật;
// load() luôn trả bản mới nhất nên dữ liệu vẫn nhất quán trong suốt phiên chạy.
const PROJECT_FLUSH_MS = 120;
const projectCache = new Map(); // id -> bản dự án mới nhất (đóng băng)
const flushTimers = new Map(); // id -> timer ghi đĩa

function cloneProject(p) {
  try { return structuredClone(p); }
  catch (_) { return JSON.parse(JSON.stringify(p)); }
}

function writeProjectFile(proj) {
  fs.mkdirSync(pdir(proj.id), { recursive: true });
  const json = JSON.stringify(proj, null, 2);
  const tmp = pfile(proj.id) + '.tmp';
  try {
    fs.writeFileSync(tmp, json);
    fs.renameSync(tmp, pfile(proj.id));
  } catch (e) {
    // Windows/antivirus có thể khóa file tạm trong chốc lát: ghi thẳng để không mất dữ liệu.
    try { fs.writeFileSync(pfile(proj.id), json); } catch (e2) { throw e2; }
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
  }
}

function flushProject(id) {
  const key = path.basename(String(id || ''));
  const t = flushTimers.get(key);
  if (t) { clearTimeout(t); flushTimers.delete(key); }
  const proj = projectCache.get(key);
  if (!proj) return;
  try { writeProjectFile(proj); }
  catch (e) {
    // Không làm sập server vì một lần ghi lỗi; lần save kế tiếp sẽ thử lại.
    console.error('Không ghi được project.json:', e.message);
  }
}

function scheduleFlush(id) {
  const key = path.basename(String(id || ''));
  if (flushTimers.has(key)) return;
  const t = setTimeout(() => { flushTimers.delete(key); flushProject(key); }, PROJECT_FLUSH_MS);
  t.unref?.();
  flushTimers.set(key, t);
}

function flushAll() {
  for (const key of [...flushTimers.keys()]) flushProject(key);
}
// Chốt dữ liệu xuống đĩa trước khi sao lưu / thoát app.
process.on('exit', () => { try { flushAll(); } catch (_) {} });

function save(proj, opts = {}) {
  const key = path.basename(String(proj.id || ''));
  const snapshot = cloneProject(proj);
  projectCache.set(key, snapshot);
  if (opts.immediate) {
    const t = flushTimers.get(key);
    if (t) { clearTimeout(t); flushTimers.delete(key); }
    writeProjectFile(snapshot);
    return;
  }
  scheduleFlush(key);
}

function load(id) {
  const key = path.basename(String(id || ''));
  if (projectCache.has(key)) return cloneProject(projectCache.get(key));
  let p;
  try { p = normalizeProject(JSON.parse(fs.readFileSync(pfile(id), 'utf8').replace(/^\uFEFF/, ''))); }
  catch (_) { return null; }
  if (p) projectCache.set(key, cloneProject(p));
  return p;
}

function list() {
  fs.mkdirSync(projectsDir(), { recursive: true });
  return fs.readdirSync(projectsDir())
    .map((id) => load(id))
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}

function remove(id) {
  const key = path.basename(String(id || ''));
  const t = flushTimers.get(key);
  if (t) { clearTimeout(t); flushTimers.delete(key); }
  projectCache.delete(key);
  fs.rmSync(pdir(id), { recursive: true, force: true });
}

function assetPath(id, file) {
  return path.join(pdir(id), 'assets', path.basename(file));
}

function saveAsset(id, buffer, ext = 'png') {
  const file = `${uid(6)}.${ext}`;
  fs.mkdirSync(path.join(pdir(id), 'assets'), { recursive: true });
  fs.writeFileSync(assetPath(id, file), buffer);
  return file;
}

// ---------- Thư viện KOC ----------
function listKoc() {
  fs.mkdirSync(kocDir(), { recursive: true });
  return fs.readdirSync(kocDir()).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).map((f) => ({ id: f, name: f.replace(/\.[^.]+$/, '') }));
}
function saveKoc(name, buffer, ext) {
  fs.mkdirSync(kocDir(), { recursive: true });
  const base = safeName(name);
  const e = String(ext || 'jpg').replace(/[^a-z]/gi, '').toLowerCase() || 'jpg';
  let file = `${base}.${e}`;
  for (let i = 1; fs.existsSync(path.join(kocDir(), file)); i++) file = `${base} (${i}).${e}`;
  fs.writeFileSync(path.join(kocDir(), file), buffer);
  return file;
}
function kocPath(id) { return path.join(kocDir(), path.basename(id)); }
function removeKoc(id) { fs.rmSync(kocPath(id), { force: true }); }

// ---------- Thư mục xuất ảnh 2K ----------
function outputDirFor(proj) {
  const dir = path.join(cfg.get().outputRoot, outputFolderFor(proj));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

module.exports = {
  uid, safeName, templates, saveTemplates,
  createProject, nameExists, sentProjectNameToday, markSentProjectName, sentProjectsToday, save, load, list, remove, assetPath, saveAsset, migrateProjects,
  listKoc, saveKoc, kocPath, removeKoc, outputDirFor, pdir,
  outputFolderFor, allocateOutputFolder, planRenamedFolder, moveProjectOutputFolder, hasActiveWork, hasFlowWork, sceneOrder, normalizeProject, isValidProjectId, cleanOldLogoWordingIn,
  flushAll,
  _test: { legacyOutputFolder, suffixedFolder },
};
