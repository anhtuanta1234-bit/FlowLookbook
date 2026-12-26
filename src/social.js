// Bước 0: lấy ảnh gốc từ link bài đăng ảnh công khai trên TikTok / Instagram.
// TikTok: tải thẳng HTML bằng user-agent điện thoại — TikTok nhúng sẵn toàn bộ ảnh gốc
//   trong JSON của trang, kể cả khi bản desktop hiện captcha.
// Instagram: mở link trong 1 tab Chrome chạy ngầm của tool (đúng profile đang dùng cho Flow).
// Sau đó tải từng ảnh gốc về thư mục _tamanhgoc của dự án.
// Không dùng dịch vụ ngoài, không thêm thư viện ⇒ installer không to thêm.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const chrome = require('./chrome');
const store = require('./store');
const { imageExtFromBuffer, imageDimensionsFromBuffer } = require('./image');

const TAM_DIRNAME = '_tamanhgoc';
const CANH_DIRNAME = '_tamcanh'; // ảnh cảnh đang chọn ở Bước 0, gửi kèm Telegram cùng ảnh xóa logo
const VIDEO_DIRNAME = '_tamvideo';
const CAPTURE_DIRNAME = 'captures';
const SESSION_TTL = 30 * 60 * 1000; // 30 phút: đủ để xem và chọn ảnh
const MAX_IMAGES = 60;
const MAX_CAPTURES = 40;
const MAX_SESSIONS = 8;
const MAX_VIDEO_BYTES = 400 * 1024 * 1024; // 400 MB: chặn file lạ quá lớn
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
// TikTok trả HTML có sẵn dữ liệu ảnh cho user-agent điện thoại; bản desktop thường bị captcha.
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Chỉ tải từ CDN ảnh của TikTok / Instagram — không cho URL lạ đi qua server.
const IMAGE_HOSTS = [
  'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'tiktokcdn-va.com',
  'ibyteimg.com', 'byteoversea.com', 'tiktokv.com',
  'cdninstagram.com', 'fbcdn.net',
];
// Video TikTok/Instagram nằm trên CDN riêng (v16-webapp.tiktok.com, video.xx.fbcdn.net…).
const VIDEO_HOSTS = [...IMAGE_HOSTS, 'tiktok.com', 'instagram.com'];

function platformFromUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (_) { return ''; }
  const h = u.hostname.toLowerCase().replace(/^www\./, '');
  if (h === 'instagram.com' || h.endsWith('.instagram.com')) return 'instagram';
  if (h === 'tiktok.com' || h.endsWith('.tiktok.com')) return 'tiktok';
  return '';
}

function isAllowedImageUrl(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (_) { return false; }
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  return IMAGE_HOSTS.some((d) => h === d || h.endsWith('.' + d));
}

function isAllowedVideoUrl(raw) {
  let u;
  try { u = new URL(String(raw || '')); } catch (_) { return false; }
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  return VIDEO_HOSTS.some((d) => h === d || h.endsWith('.' + d));
}

// Ảnh giao diện (avatar, icon, sticker…) không phải ảnh của bài đăng.
function looksLikePhoto(raw, platform) {
  if (!isAllowedImageUrl(raw)) return false;
  const u = new URL(raw);
  const host = u.hostname.toLowerCase();
  const target = (u.pathname + ' ' + (u.search || '')).toLowerCase();
  if (/\.(svg|gif)(\?|$)/i.test(u.pathname)) return false;
  if (/\/static\.|static\.cdninstagram|tiktokstatic|ttwstatic/.test(host + u.pathname)) return false;
  if (platform === 'instagram') {
    if (/t51\.2885-19|s150x150|s100x100|s320x320|profile_pic|anonymousprofilepic/.test(target)) return false;
    return true;
  }
  // TikTok: avatar nằm ở /tos-maliva-avt-… hoặc /avt/; ảnh bài đăng nằm ở /tos-…/…
  if (/\/avt\/|avt-|avatar|musically/.test(target)) return false;
  return /\/(tos-|img\/|obj\/)/i.test(u.pathname);
}

// Shortcode Instagram (phần sau /p/) là media id viết theo bảng 64 ký tự của Instagram.
const IG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function shortcodeToMediaId(code) {
  const s = String(code || '').trim();
  if (!s || !/^[A-Za-z0-9_-]+$/.test(s)) return '';
  let id = 0n;
  for (const ch of s) {
    const v = IG_ALPHABET.indexOf(ch);
    if (v < 0) return '';
    id = id * 64n + BigInt(v);
  }
  return id.toString();
}

function shortcodeFromUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    const m = u.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : '';
  } catch (_) { return ''; }
}

// Gộp + lọc + bỏ trùng. Giữ thứ tự xuất hiện: ảnh đầu bài đăng đứng trước.
function normalizeImages(list, platform) {
  const out = [];
  const seen = new Set();
  for (const it of Array.isArray(list) ? list : []) {
    const url = typeof it === 'string' ? it : it?.url;
    if (!looksLikePhoto(url, platform)) continue;
    let u;
    try { u = new URL(url); } catch (_) { continue; }
    // Cùng một ảnh có thể xuất hiện với nhiều query (signature) khác nhau.
    const key = u.hostname.toLowerCase() + u.pathname;
    if (seen.has(key)) continue;
    seen.add(key);
    const w = Math.max(0, Number(it?.width) || 0);
    const h = Math.max(0, Number(it?.height) || 0);
    out.push({ url, width: w, height: h });
    if (out.length >= MAX_IMAGES) break;
  }
  return out;
}

// ---------- video: gom link tải, lọc CDN hợp lệ, bỏ trùng ----------
function urlListOf(x) {
  if (!x) return [];
  if (typeof x === 'string') return [x];
  if (Array.isArray(x)) return x.filter((u) => typeof u === 'string' && u);
  const list = x.urlList || x.url_list || x.urls || x.UrlList;
  if (Array.isArray(list)) return list.filter((u) => typeof u === 'string' && u);
  if (typeof x.url === 'string') return [x.url];
  return [];
}

function tiktokVideoCandidates(item) {
  const v = item?.video || item?.itemStruct?.video;
  if (!v || typeof v !== 'object') return [];
  const out = [];
  const seen = new Set();
  const add = (raw, w, h, bitrate = 0) => {
    if (!isAllowedVideoUrl(raw)) return;
    let key;
    try { const u = new URL(raw); key = u.hostname.toLowerCase() + u.pathname; } catch (_) { return; }
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ url: raw, width: Number(w) || 0, height: Number(h) || 0, bitrate: Number(bitrate) || 0 });
  };
  // bitrateInfo thường có nhiều độ phân giải: lấy hết rồi tự chọn bản nét nhất.
  for (const bi of Array.isArray(v.bitrateInfo) ? v.bitrateInfo : []) {
    const play = bi?.PlayAddr || bi?.playAddr || bi?.play_addr;
    for (const u of urlListOf(play)) {
      add(u, bi?.Width ?? bi?.width ?? v.width, bi?.Height ?? bi?.height ?? v.height, bi?.Bitrate ?? bi?.bitrate);
    }
  }
  for (const u of urlListOf(v.playAddr ?? v.play_addr)) add(u, v.width, v.height, 0);
  for (const u of urlListOf(v.downloadAddr ?? v.download_addr)) add(u, v.width, v.height, 0);
  return normalizeVideoCandidates(out);
}

function normalizeVideoCandidates(list) {
  const byKey = new Map();
  for (const it of Array.isArray(list) ? list : []) {
    const raw = typeof it === 'string' ? it : it?.url;
    if (!isAllowedVideoUrl(raw)) continue;
    let u;
    try { u = new URL(raw); } catch (_) { continue; }
    const key = u.hostname.toLowerCase() + u.pathname;
    const w = Math.max(0, Number(it?.width) || 0);
    const h = Math.max(0, Number(it?.height) || 0);
    const br = Math.max(0, Number(it?.bitrate) || 0);
    const prev = byKey.get(key);
    if (!prev) byKey.set(key, { url: raw, width: w, height: h, bitrate: br });
    else {
      // Cùng một file có thể xuất hiện nhiều query: giữ link đầu nhưng lấy kích thước/bitrate tốt nhất.
      prev.width = Math.max(prev.width, w);
      prev.height = Math.max(prev.height, h);
      prev.bitrate = Math.max(prev.bitrate, br);
    }
  }
  const out = [...byKey.values()];
  // Ưu tiên khung hình lớn nhất, sau đó tới bitrate cao nhất.
  out.sort((a, b) => ((b.width * b.height) - (a.width * a.height)) || (b.bitrate - a.bitrate));
  return out;
}

function videoMime(ext) {
  return ext === 'webm' ? 'video/webm' : 'video/mp4';
}

// ---------- phiên lấy ảnh (giữ URL ở server, giao diện chỉ cầm id) ----------
// Phiên gắn với dự án được lưu xuống đĩa (_tamanhgoc/session.json + cache ảnh, _tamvideo/session.json)
// để kết quả lấy xong vẫn còn nguyên khi mở lại app / chờ lâu; chỉ bị thay khi người dùng bấm lấy link mới.
const sessions = new Map();
const SESSION_FILE = 'session.json';

function pruneSessions() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (!s.persistent && now - s.at > SESSION_TTL) sessions.delete(id);
  }
  // Chỉ giới hạn phiên tạm (không thuộc dự án); kết quả đã lấy của từng dự án được giữ tới khi có link mới.
  const temporary = [...sessions.values()].filter((s) => !s.persistent).sort((a, b) => a.at - b.at);
  while (temporary.length > MAX_SESSIONS) {
    const oldest = temporary.shift();
    if (oldest) sessions.delete(oldest.id);
  }
}

function outputBaseForSession(s) {
  if (s.projectId) {
    try {
      const p = store.load(s.projectId);
      if (p) return store.outputDirFor(p);
    } catch (_) {}
  }
  return s.baseDir || '';
}

function imageCacheDirFor(s) {
  const base = outputBaseForSession(s);
  return base ? path.join(base, TAM_DIRNAME, 'cache', s.id) : '';
}
function imageSessionFile(project) {
  return path.join(store.outputDirFor(project), TAM_DIRNAME, SESSION_FILE);
}
function videoSessionFile(project) {
  return path.join(store.outputDirFor(project), VIDEO_DIRNAME, SESSION_FILE);
}

function saveImageSession(project, s) {
  try {
    const file = imageSessionFile(project);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      id: s.id,
      kind: 'images',
      platform: s.platform,
      sourceUrl: s.sourceUrl,
      images: s.images.map((im) => ({ url: im.url, width: im.width || 0, height: im.height || 0 })),
      at: Date.now(),
    }));
  } catch (_) {}
}

function saveVideoSession(project, s) {
  try {
    const file = videoSessionFile(project);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      id: s.id,
      kind: 'video',
      platform: s.platform,
      sourceUrl: s.sourceUrl,
      file: path.basename(s.file),
      ext: s.ext,
      bytes: s.bytes,
      width: s.width || 0,
      height: s.height || 0,
      duration: s.duration || 0,
      at: Date.now(),
    }));
  } catch (_) {}
}

function dropProjectSessions(projectId, kind) {
  for (const [id, s] of sessions) {
    if (s.projectId === projectId && (!kind || s.kind === kind)) {
      s.cleared = true;
      sessions.delete(id);
    }
  }
}

// Bấm lấy link mới: bỏ hẳn kết quả ảnh cũ của dự án (kể cả ảnh cảnh đã gửi).
function clearImageResult(project) {
  if (!project) return;
  dropProjectSessions(project.id, 'images');
  try { fs.rmSync(path.join(store.outputDirFor(project), TAM_DIRNAME), { recursive: true, force: true }); } catch (_) {}
  clearCanhResult(project);
}

// Bấm lấy video link mới: bỏ hẳn video + ảnh chụp cũ của dự án (kể cả ảnh cảnh đã gửi).
function clearVideoResult(project) {
  if (!project) return;
  dropProjectSessions(project.id, 'video');
  try { fs.rmSync(path.join(store.outputDirFor(project), VIDEO_DIRNAME), { recursive: true, force: true }); } catch (_) {}
  clearCanhResult(project);
}

function canhDirFor(project) {
  return path.join(store.outputDirFor(project), CANH_DIRNAME);
}

function clearCanhResult(project) {
  if (!project) return;
  try { fs.rmSync(canhDirFor(project), { recursive: true, force: true }); } catch (_) {}
}

function createSession(platform, sourceUrl, images, opts = {}) {
  pruneSessions();
  const id = crypto.randomBytes(12).toString('hex');
  const project = opts.project || null;
  const s = {
    id, kind: 'images', platform, sourceUrl, images, at: Date.now(), cache: new Map(),
    projectId: project ? project.id : '',
    persistent: !!project,
    baseDir: project ? store.outputDirFor(project) : '',
  };
  sessions.set(id, s);
  if (project) {
    saveImageSession(project, s);
    warmImageCache(s).catch(() => {});
  }
  return id;
}

function getSession(id) {
  const s = sessions.get(String(id || ''));
  if (!s) return null;
  if (!s.persistent && Date.now() - s.at > SESSION_TTL) { sessions.delete(s.id); return null; }
  return s;
}

function createVideoSession(platform, sourceUrl, saved, meta = {}, opts = {}) {
  pruneSessions();
  const id = crypto.randomBytes(12).toString('hex');
  const project = opts.project || null;
  const s = {
    id,
    kind: 'video',
    platform,
    sourceUrl,
    file: saved.file,
    ext: saved.ext || 'mp4',
    bytes: saved.size || 0,
    width: Number(meta.width) || 0,
    height: Number(meta.height) || 0,
    duration: Number(meta.duration) || 0,
    at: Date.now(),
    projectId: project ? project.id : '',
    persistent: !!project,
    baseDir: project ? store.outputDirFor(project) : '',
  };
  sessions.set(id, s);
  if (project) saveVideoSession(project, s);
  return id;
}

function loadProjectImageSession(project) {
  if (!project) return null;
  let data;
  try { data = JSON.parse(fs.readFileSync(imageSessionFile(project), 'utf8')); } catch (_) { return null; }
  if (!data || data.kind !== 'images' || !Array.isArray(data.images) || !data.images.length) return null;
  const known = data.id && sessions.get(data.id);
  if (known && known.kind === 'images' && known.projectId === project.id) { known.at = Date.now(); return known; }
  const id = /^[a-f0-9]{24}$/.test(String(data.id || '')) ? data.id : crypto.randomBytes(12).toString('hex');
  const s = {
    id,
    kind: 'images',
    platform: data.platform === 'tiktok' ? 'tiktok' : 'instagram',
    sourceUrl: String(data.sourceUrl || ''),
    images: data.images.map((im) => ({ url: String(im?.url || ''), width: Number(im?.width) || 0, height: Number(im?.height) || 0 })),
    at: Date.now(),
    cache: new Map(),
    projectId: project.id,
    persistent: true,
    baseDir: store.outputDirFor(project),
  };
  sessions.set(id, s);
  return s;
}

function loadProjectVideoSession(project) {
  if (!project) return null;
  let data;
  try { data = JSON.parse(fs.readFileSync(videoSessionFile(project), 'utf8')); } catch (_) { return null; }
  if (!data || data.kind !== 'video' || !data.file) return null;
  const dir = path.join(store.outputDirFor(project), VIDEO_DIRNAME);
  const file = path.join(dir, path.basename(String(data.file)));
  try { if (!fs.statSync(file).isFile()) return null; } catch (_) { return null; }
  const known = data.id && sessions.get(data.id);
  if (known && known.kind === 'video' && known.projectId === project.id) { known.at = Date.now(); return known; }
  const id = /^[a-f0-9]{24}$/.test(String(data.id || '')) ? data.id : crypto.randomBytes(12).toString('hex');
  const s = {
    id,
    kind: 'video',
    platform: data.platform === 'tiktok' ? 'tiktok' : 'instagram',
    sourceUrl: String(data.sourceUrl || ''),
    file,
    ext: data.ext === 'webm' ? 'webm' : 'mp4',
    bytes: Number(data.bytes) || 0,
    width: Number(data.width) || 0,
    height: Number(data.height) || 0,
    duration: Number(data.duration) || 0,
    at: Date.now(),
    projectId: project.id,
    persistent: true,
    baseDir: store.outputDirFor(project),
  };
  sessions.set(id, s);
  return s;
}

function getVideoSession(id) {
  const s = getSession(id);
  if (!s || s.kind !== 'video' || !s.file) return null;
  try { if (!fs.statSync(s.file).isFile()) return null; } catch (_) { return null; }
  s.at = Date.now(); // đang xem/tua video thì giữ phiên sống, không hết hạn giữa chừng
  return s;
}

function expiredError() {
  const e = new Error('Phiên lấy ảnh đã hết hạn. Hãy dán lại link và bấm “Lấy ảnh”.');
  e.code = 404;
  return e;
}

// ---------- đọc ảnh từ trang ----------
const PHOTO_HOST_RE = /(tiktokcdn|ibyteimg|byteoversea|cdninstagram|fbcdn)/i;

function pageCollector(platform, captured) {
  const seen = new Set();
  return (res) => {
    try {
      const u = res.url();
      if (!PHOTO_HOST_RE.test(u) || !looksLikePhoto(u, platform)) return;
      const ct = String(res.headers()?.['content-type'] || '').toLowerCase();
      if (ct && !ct.startsWith('image/')) return;
      const key = new URL(u).hostname + new URL(u).pathname;
      if (seen.has(key)) return;
      seen.add(key);
      captured.push({ url: u, width: 0, height: 0 });
    } catch (_) {}
  };
}

// TikTok: dữ liệu ảnh nằm trong JSON nhúng của trang (__UNIVERSAL_DATA_FOR_REHYDRATION__, SIGI_STATE…).
async function tiktokImagesFromPage(page) {
  return page.evaluate(() => {
    const out = [];
    const push = (url, w, h) => {
      if (typeof url === 'string' && /^https?:/.test(url)) {
        out.push({ url, width: Number(w) || 0, height: Number(h) || 0 });
      }
    };
    function addPost(post) {
      if (!post || typeof post !== 'object') return;
      const imgs = post.images || post.imageList || post.imagePost?.images || post.imagePostInfo?.images || [];
      if (!Array.isArray(imgs)) return;
      for (const im of imgs) {
        if (!im || typeof im !== 'object') continue;
        // Bài video cũng có ảnh bìa — bỏ qua, Bước 0 chỉ nhận bài đăng ảnh.
        if (im.video || im.videoURL || im.videoUrl || im.isVideo) continue;
        const src = im.imageURL || im.displayImage || im.image || im;
        let list = src?.urlList || src?.url_list || src?.urls;
        if (!Array.isArray(list)) list = typeof src === 'string' ? [src] : (src?.url ? [src.url] : []);
        const url = list.find((x) => typeof x === 'string' && x) || '';
        push(url,
          im.imageWidth || im.width || src?.width,
          im.imageHeight || im.height || src?.height);
      }
    }
    function walk(node, depth) {
      if (!node || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
      if (node.imagePost) addPost(node.imagePost);
      if (node.imagePostInfo) addPost(node.imagePostInfo);
      if (node.itemStruct) addPost(node.itemStruct.imagePost || node.itemStruct.imagePostInfo);
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (v && typeof v === 'object') walk(v, depth + 1);
      }
    }
    for (const id of ['__UNIVERSAL_DATA_FOR_REHYDRATION__', 'SIGI_STATE']) {
      const el = document.getElementById(id);
      if (!el?.textContent) continue;
      try { walk(JSON.parse(el.textContent), 0); } catch (_) {}
    }
    for (const el of document.querySelectorAll('script[type="application/json"]')) {
      const t = el.textContent || '';
      if (t.length < 40 || t.length > 8000000 || !/imagePost|imagePostInfo/.test(t)) continue;
      try { walk(JSON.parse(t), 0); } catch (_) {}
    }
    // Ảnh đang hiện trong DOM (phòng khi JSON đổi cấu trúc).
    for (const img of document.querySelectorAll('img')) {
      const s = img.currentSrc || img.src || '';
      if (!/(tiktokcdn|ibyteimg|byteoversea)/i.test(s)) continue;
      if (/\/avt\/|avt-|avatar/i.test(s)) continue;
      push(s, img.naturalWidth, img.naturalHeight);
    }
    const og = document.querySelector('meta[property="og:image"]')?.content;
    if (og) push(og, 0, 0);
    return out;
  });
}

// Instagram: ưu tiên API nội bộ same-origin (trả đủ carousel), sau đó JSON nhúng / DOM / mạng.
async function instagramImagesFromPage(page, sourceUrl, captured) {
  const code = shortcodeFromUrl(sourceUrl);
  const mediaId = shortcodeToMediaId(code);
  const fromPage = await page.evaluate(async ({ code, mediaId }) => {
    const out = [];
    const push = (url, w, h) => {
      if (typeof url === 'string' && /^https?:/.test(url)) out.push({ url, width: Number(w) || 0, height: Number(h) || 0 });
    };
    function bestCandidate(cands) {
      if (!Array.isArray(cands) || !cands.length) return null;
      return [...cands].sort((a, b) =>
        ((Number(b.width) || 0) * (Number(b.height) || 0)) - ((Number(a.width) || 0) * (Number(a.height) || 0)))[0];
    }
    function addMedia(m) {
      if (!m || typeof m !== 'object') return;
      // Bỏ slide video: Bước 0 chỉ nhận ảnh.
      const type = m.media_type ?? m.mediaType ?? m.__typename;
      if (type === 2 || type === '2' || /Video/i.test(String(type || '')) || m.is_video === true) return;
      const iv = m.image_versions2?.candidates || m.image_versions?.candidates || m.display_resources;
      const best = bestCandidate(iv);
      if (best?.src || best?.url) { push(best.src || best.url, best.width, best.height); return; }
      if (m.display_url) push(m.display_url, m.original_width, m.original_height);
    }
    function addPost(post) {
      if (!post || typeof post !== 'object') return;
      const sides = post.edge_sidecar_to_children?.edges || post.carousel_media;
      if (Array.isArray(sides)) {
        for (const edge of sides) addMedia(edge?.node || edge);
        return;
      }
      addMedia(post);
    }
    function isTarget(o) {
      return o && (o.shortcode === code || o.code === code);
    }
    function collect(node, depth, targeted) {
      if (!node || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) { for (const x of node) collect(x, depth + 1, targeted); return; }
      const target = targeted || isTarget(node);
      if (target) addPost(node);
      if (Array.isArray(node.items)) for (const it of node.items) if (target || isTarget(it)) addPost(it);
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (v && typeof v === 'object') collect(v, depth + 1, target);
      }
    }
    function pickDomImages() {
      const byLink = code ? document.querySelector(`main article a[href*="/p/${code}/"]`) : null;
      const root = byLink?.closest('article')
        || document.querySelector('main article')
        || document.querySelector('article')
        || document.querySelector('main')
        || document.body;
      const imgs = root ? [...root.querySelectorAll('img')] : [];
      const picked = [];
      for (const img of imgs) {
        const s = img.currentSrc || img.src || '';
        if (!/(cdninstagram|fbcdn)/i.test(s)) continue;
        if (/t51\.[^/]+-19\/|s150x150|s100x100|profile_pic|_s150x150_/i.test(s)) continue;
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (w && h && Math.max(w, h) < 200) continue; // bỏ icon/thumbnail
        // Bỏ ảnh thuộc bài đăng KHÁC (phần "Xem thêm bài viết" / gợi ý).
        const a = img.closest('a[href]');
        const href = a?.getAttribute('href') || '';
        const postMatch = href.match(/\/(p|reel|reels|tv)\/([^/?#]+)/);
        if (postMatch) {
          // Ảnh thuộc bài khác (vd /username/p/OTHER/) => bỏ qua.
          if (!code || postMatch[2] !== code) continue;
        }
        picked.push({ url: s, width: w, height: h });
      }
      return picked;
    }

    // 1) API nội bộ của Instagram, gọi ngay trong trang để có cookie/session.
    if (mediaId) {
      try {
        const r = await fetch('/api/v1/media/' + mediaId + '/info/', {
          credentials: 'include',
          headers: { 'x-ig-app-id': '936619743392459', 'x-requested-with': 'XMLHttpRequest' },
        });
        if (r.ok) {
          const j = await r.json();
          for (const it of j.items || []) addPost(it);
        }
      } catch (_) {}
    }
    // 2) JSON server render sẵn trong trang.
    if (!out.length) {
      const scripts = [...document.querySelectorAll('script[type="application/json"]')];
      for (const el of scripts) {
        const t = el.textContent || '';
        if (t.length < 40 || t.length > 800000) continue;
        if (!/carousel_media|image_versions2|display_url|shortcode_media/.test(t)) continue;
        try { collect(JSON.parse(t), 0, false); } catch (_) {}
      }
    }
    // 3) DOM: chỉ lấy ảnh trong vùng bài đăng chính (không lấy gợi ý/bài khác).
    if (!out.length) {
      for (const it of pickDomImages()) push(it.url, it.width, it.height);
    }
    return out;
  }, { code, mediaId });

  // Chỉ dùng ảnh trúng đúng bài đăng. Không gộp ảnh CDN bắt được rải rác (dễ lẫn bài khác).
  let images = normalizeImages(fromPage, 'instagram');

  // Carousel: bấm "Next" trong bài đăng để lấy nốt các ảnh còn lại (kể cả khi đã thấy >1 ảnh).
  {
    const more = [];
    for (let i = 0; i < 20; i++) {
      const clicked = await page.evaluate((code) => {
        const byLink = code ? document.querySelector(`main article a[href*="/p/${code}/"]`) : null;
        const root = byLink?.closest('article') || document.querySelector('main article') || document.querySelector('article') || document;
        const btn = root.querySelector('button[aria-label="Next"], button[aria-label="Tiếp"], button[aria-label="Trang tiếp"]')
          || [...root.querySelectorAll('button')].find((b) => /^(next|tiếp|trang tiếp|go to next slide)$/i.test((b.getAttribute('aria-label') || '').trim()))
          || root.querySelector('[aria-label="Next"]');
        if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return false;
        btn.click();
        return true;
      }, code).catch(() => false);
      if (!clicked) break;
      await new Promise((r) => setTimeout(r, 450));
      const now = await page.evaluate((code) => {
        const byLink = code ? document.querySelector(`main article a[href*="/p/${code}/"]`) : null;
        const root = byLink?.closest('article') || document.querySelector('main article') || document.querySelector('article') || document.querySelector('main') || document.body;
        const imgs = root ? [...root.querySelectorAll('img')] : [];
        const picked = [];
        for (const img of imgs) {
          const s = img.currentSrc || img.src || '';
          if (!/(cdninstagram|fbcdn)/i.test(s)) continue;
          if (/t51\.[^/]+-19\/|s150x150|s100x100|profile_pic|_s150x150_/i.test(s)) continue;
          const w = img.naturalWidth || img.width || 0;
          const h = img.naturalHeight || img.height || 0;
          if (w && h && Math.max(w, h) < 200) continue;
          const a = img.closest('a[href]');
          const href = a?.getAttribute('href') || '';
          const postMatch = href.match(/\/(p|reel|reels|tv)\/([^/?#]+)/);
          if (postMatch) {
            // Ảnh thuộc bài khác (vd /username/p/OTHER/) => bỏ qua.
            if (!code || postMatch[2] !== code) continue;
          }
          picked.push({ url: s, width: w, height: h });
        }
        return picked;
      }, code).catch(() => []);
      more.push(...now);
    }
    if (more.length) images = normalizeImages([...fromPage, ...more], 'instagram');
  }

  // Tuyệt đối không lấy ảnh CDN rải rác của trang (dễ lẫn bài khác). Không có kết quả thì để caller báo lỗi.
  return images;
}

// ---------- đọc link video từ trang ----------
// TikTok: dữ liệu video (playAddr / bitrateInfo / downloadAddr) nằm trong JSON nhúng.
async function tiktokVideoFromPage(page) {
  return page.evaluate(() => {
    const out = [];
    const seen = new Set();
    const hosts = ['tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com', 'tiktokcdn-va.com',
      'ibyteimg.com', 'byteoversea.com', 'tiktokv.com', 'tiktok.com'];
    const okHost = (h) => hosts.some((d) => h === d || h.endsWith('.' + d));
    const listOf = (x) => {
      if (!x) return [];
      if (typeof x === 'string') return [x];
      if (Array.isArray(x)) return x.filter((u) => typeof u === 'string' && u);
      const list = x.urlList || x.url_list || x.urls || x.UrlList;
      if (Array.isArray(list)) return list.filter((u) => typeof u === 'string' && u);
      return typeof x.url === 'string' ? [x.url] : [];
    };
    const add = (raw, w, h, bitrate) => {
      if (typeof raw !== 'string' || !/^https:\/\//i.test(raw)) return;
      let u;
      try { u = new URL(raw); } catch (_) { return; }
      if (!okHost(u.hostname.toLowerCase())) return;
      const key = u.hostname.toLowerCase() + u.pathname;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ url: raw, width: Number(w) || 0, height: Number(h) || 0, bitrate: Number(bitrate) || 0 });
    };
    const videos = [];
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 14) return;
      if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
      const v = node.video || node.itemStruct?.video;
      if (v && typeof v === 'object') videos.push(v);
      for (const k of Object.keys(node)) {
        const child = node[k];
        if (child && typeof child === 'object') walk(child, depth + 1);
      }
    };
    for (const id of ['__UNIVERSAL_DATA_FOR_REHYDRATION__', 'SIGI_STATE', 'api-data']) {
      const el = document.getElementById(id);
      if (!el?.textContent) continue;
      try { walk(JSON.parse(el.textContent), 0); } catch (_) {}
    }
    for (const el of document.querySelectorAll('script[type="application/json"]')) {
      const t = el.textContent || '';
      if (t.length < 40 || t.length > 8000000 || !/playAddr|play_addr|bitrateInfo|downloadAddr/.test(t)) continue;
      try { walk(JSON.parse(t), 0); } catch (_) {}
    }
    for (const v of videos) {
      for (const bi of Array.isArray(v.bitrateInfo) ? v.bitrateInfo : []) {
        const play = bi?.PlayAddr || bi?.playAddr || bi?.play_addr;
        for (const u of listOf(play)) add(u, bi?.Width ?? bi?.width ?? v.width, bi?.Height ?? bi?.height ?? v.height, bi?.Bitrate ?? bi?.bitrate);
      }
      for (const u of listOf(v.playAddr ?? v.play_addr)) add(u, v.width, v.height, 0);
      for (const u of listOf(v.downloadAddr ?? v.download_addr)) add(u, v.width, v.height, 0);
    }
    // DOM: video đang phát (bỏ blob: vì không tải lại được).
    for (const el of document.querySelectorAll('video')) {
      const cands = [el.currentSrc, el.src, ...[...el.querySelectorAll('source')].map((s) => s.src)];
      for (const u of cands) add(u, el.videoWidth, el.videoHeight, 0);
    }
    for (const sel of ['meta[property="og:video"]', 'meta[property="og:video:url"]', 'meta[property="og:video:secure_url"]']) {
      const u = document.querySelector(sel)?.content;
      if (u) add(u, 0, 0, 0);
    }
    out.sort((a, b) => ((b.width * b.height) - (a.width * a.height)) || (b.bitrate - a.bitrate));
    return out;
  });
}

// Instagram: ưu tiên API nội bộ (trả video_versions), sau đó JSON nhúng / DOM / og:video.
async function instagramVideoFromPage(page, sourceUrl) {
  const code = shortcodeFromUrl(sourceUrl);
  const mediaId = shortcodeToMediaId(code);
  return page.evaluate(async ({ code, mediaId }) => {
    const out = [];
    const seen = new Set();
    const hosts = ['cdninstagram.com', 'fbcdn.net', 'instagram.com'];
    const okHost = (h) => hosts.some((d) => h === d || h.endsWith('.' + d));
    const add = (raw, w, h) => {
      if (typeof raw !== 'string' || !/^https:\/\//i.test(raw)) return;
      let u;
      try { u = new URL(raw); } catch (_) { return; }
      if (!okHost(u.hostname.toLowerCase())) return;
      const key = u.hostname.toLowerCase() + u.pathname;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ url: raw, width: Number(w) || 0, height: Number(h) || 0, bitrate: 0 });
    };
    function addMedia(m) {
      if (!m || typeof m !== 'object') return;
      const versions = m.video_versions || m.videoVersions || m.video_versions2;
      for (const v of Array.isArray(versions) ? versions : []) add(v?.url || v?.src, v?.width, v?.height);
      if (m.video_url) add(m.video_url, m.original_width, m.original_height);
      const sides = m.edge_sidecar_to_children?.edges || m.carousel_media;
      if (Array.isArray(sides)) for (const edge of sides) addMedia(edge?.node || edge);
    }
    const isTarget = (o) => o && (o.shortcode === code || o.code === code);
    function collect(node, depth, targeted) {
      if (!node || typeof node !== 'object' || depth > 12) return;
      if (Array.isArray(node)) { for (const x of node) collect(x, depth + 1, targeted); return; }
      const target = targeted || isTarget(node);
      if (target) addMedia(node);
      if (Array.isArray(node.items)) for (const it of node.items) if (target || isTarget(it)) addMedia(it);
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (v && typeof v === 'object') collect(v, depth + 1, target);
      }
    }

    if (mediaId) {
      try {
        const r = await fetch('/api/v1/media/' + mediaId + '/info/', {
          credentials: 'include',
          headers: { 'x-ig-app-id': '936619743392459', 'x-requested-with': 'XMLHttpRequest' },
        });
        if (r.ok) {
          const j = await r.json();
          for (const it of j.items || []) addMedia(it);
        }
      } catch (_) {}
    }
    if (!out.length) {
      for (const el of document.querySelectorAll('script[type="application/json"]')) {
        const t = el.textContent || '';
        if (t.length < 40 || t.length > 800000) continue;
        if (!/video_versions|video_url|carousel_media|shortcode_media/.test(t)) continue;
        try { collect(JSON.parse(t), 0, false); } catch (_) {}
      }
    }
    for (const el of document.querySelectorAll('video')) {
      const cands = [el.currentSrc, el.src, ...[...el.querySelectorAll('source')].map((s) => s.src)];
      for (const u of cands) add(u, el.videoWidth, el.videoHeight);
    }
    for (const sel of ['meta[property="og:video"]', 'meta[property="og:video:url"]', 'meta[property="og:video:secure_url"]']) {
      const u = document.querySelector(sel)?.content;
      if (u) add(u, 0, 0);
    }
    out.sort((a, b) => (b.width * b.height) - (a.width * a.height));
    return out;
  }, { code, mediaId });
}

// ---------- TikTok: đọc thẳng HTML (nhanh, không cần mở tab) ----------
// HTML của TikTok chứa các <script type="application/json">; dữ liệu bài đăng nằm ở
// #api-data (videoDetail.itemInfo.itemStruct.imagePost.images) hoặc __UNIVERSAL_DATA… / SIGI_STATE.
function jsonScripts(html) {
  const out = [];
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    if (!/application\/json/i.test(m[1])) continue;
    const text = m[2];
    if (text.length < 2 || text.length > 8000000) continue;
    if (!/imagePost|itemStruct|SIGI_STATE|ItemModule|statusCode/.test(text)) continue;
    try { out.push(JSON.parse(text)); } catch (_) {}
  }
  return out;
}

function collectTikTokPosts(node, out, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 16) return;
  if (Array.isArray(node)) { for (const x of node) collectTikTokPosts(x, out, depth + 1); return; }
  if (node.imagePost && Array.isArray(node.imagePost.images)) out.push(node.imagePost);
  if (node.imagePostInfo && Array.isArray(node.imagePostInfo.images)) out.push(node.imagePostInfo);
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (v && typeof v === 'object') collectTikTokPosts(v, out, depth + 1);
  }
}

async function tiktokFallback(url) {
  // Dự phòng công khai (không cần đăng nhập): dùng khi TikTok ẩn URL video trong HTML/DOM.
  const api = 'https://www.tikwm.com/api/?url=' + encodeURIComponent(url) + '&hd=1';
  const res = await fetch(api, {
    signal: AbortSignal.timeout(30000),
    headers: {
      'Accept': 'application/json, text/plain, */*',
      'User-Agent': USER_AGENT,
    },
  });
  if (!res.ok) throw new Error('Dịch vụ đọc TikTok tạm lỗi (HTTP ' + res.status + ').');
  const j = await res.json().catch(() => null);
  if (!j || j.code !== 0 || !j.data) {
    const msg = (j && (j.msg || j.message)) ? String(j.msg || j.message) : 'không có dữ liệu';
    throw new Error('Không đọc được dữ liệu TikTok: ' + msg);
  }
  const d = j.data;
  const images = [];
  if (Array.isArray(d.images)) {
    for (const img of d.images) {
      if (typeof img === 'string' && img) images.push({ url: img, width: 0, height: 0 });
    }
  }
  const video = [];
  const pushVideo = (u, w, h) => {
    if (typeof u === 'string' && /^https?:\/\//i.test(u)) video.push({ url: u, width: Number(w) || 0, height: Number(h) || 0, bitrate: 0 });
  };
  // Ưu tiên bản HD không watermark.
  pushVideo(d.hdplay, d.width || d.video?.width, d.height || d.video?.height);
  pushVideo(d.play, d.width || d.video?.width, d.height || d.video?.height);
  pushVideo(d.wmplay, d.width || d.video?.width, d.height || d.video?.height);
  return {
    images: normalizeImages(images, 'tiktok'),
    video: normalizeVideoCandidates(video),
    isVideo: video.length > 0 && !images.length,
    status: 0,
  };
}

async function tiktokDirect(url) {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
    headers: {
      'User-Agent': MOBILE_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,vi;q=0.8',
      Referer: 'https://www.tiktok.com/',
    },
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const html = await res.text();
  if (!html || html.length < 1000) throw new Error('Trang TikTok trả về rỗng.');

  const posts = [];
  const videoItems = [];
  let item = null;
  let status = 0;
  const walkVideo = (node, depth = 0) => {
    if (!node || typeof node !== 'object' || depth > 16) return;
    if (Array.isArray(node)) { for (const x of node) walkVideo(x, depth + 1); return; }
    const v = node.video;
    if (v && typeof v === 'object' && (v.playAddr || v.play_addr || v.downloadAddr || v.download_addr || v.bitrateInfo)) {
      videoItems.push(node);
    }
    for (const k of Object.keys(node)) {
      const child = node[k];
      if (child && typeof child === 'object') walkVideo(child, depth + 1);
    }
  };
  for (const j of jsonScripts(html)) {
    const detail = j?.videoDetail;
    if (detail && Number(detail.statusCode) > 0) status = Number(detail.statusCode);
    const it = detail?.itemInfo?.itemStruct || j?.itemInfo?.itemStruct;
    if (it) item = it;
    collectTikTokPosts(j, posts, 0);
    walkVideo(j, 0);
  }

  const raw = [];
  for (const post of posts) for (const im of post.images) {
    const src = im?.imageURL || im?.displayImage || im?.image;
    const list = src?.urlList || src?.url_list || src?.urls;
    const imgUrl = Array.isArray(list) ? list.find((x) => typeof x === 'string' && x)
      : (typeof src === 'string' ? src : src?.url);
    if (imgUrl) raw.push({ url: imgUrl, width: im.imageWidth || im.width || src?.width, height: im.imageHeight || im.height || src?.height });
  }
  // Ưu tiên video của đúng bài đăng; chỉ quét toàn trang khi không đọc được itemStruct.
  const fromItem = item ? tiktokVideoCandidates(item) : [];
  const video = normalizeVideoCandidates(
    fromItem.length ? fromItem : videoItems.flatMap((x) => tiktokVideoCandidates(x)),
  );
  return {
    images: normalizeImages(raw, 'tiktok'),
    isVideo: !!(video.length || (item && item.video && !item.imagePost)),
    status,
    video,
  };
}

let extractChain = Promise.resolve();
// Serialize các lần mở link: mỗi lúc chỉ 1 tab nền, tránh tranh tab với Flow.
function extract(platform, url) {
  const run = () => extractRun(platform, url);
  const r = extractChain.then(run, run);
  extractChain = r.catch(() => {});
  return r;
}

async function extractRun(platform, url) {
  // TikTok: đọc thẳng HTML trước. Chỉ mở tab Chrome khi cách này lỗi mạng/cấu trúc lạ.
  if (platform === 'tiktok') {
    try {
      const direct = await tiktokDirect(url);
      if (direct.images.length) return direct.images;
      if (direct.isVideo) {
        throw new Error('Link này là video. Hiện chỉ hỗ trợ bài đăng ảnh (photo post) trên TikTok.');
      }
      if (direct.status) {
        throw new Error('Không tìm thấy bài đăng TikTok này. Bài có thể đã bị xoá hoặc ở chế độ riêng tư.');
      }
      // Không có ảnh + không phải video + không lỗi nghiệp vụ ⇒ thử ở tab Chrome.
    } catch (e) {
      // Lỗi nghiệp vụ ở trên thì báo luôn; lỗi mạng thì thử bằng tab Chrome.
      if (/Link này là video|Không tìm thấy bài đăng/.test(e.message)) throw e;
    }
    // Dự phòng công khai (không cần đăng nhập).
    try {
      const fb = await tiktokFallback(url);
      if (fb.images.length) return fb.images;
      if (fb.isVideo) {
        throw new Error('Link này là video. Hiện chỉ hỗ trợ bài đăng ảnh (photo post) trên TikTok.');
      }
    } catch (e) {
      if (/Link này là video/.test(e.message)) throw e;
      // Bỏ qua, thử browser path.
    }
  }

  const page = await chrome.flow.newBackgroundPage();
  const captured = [];
  const onResponse = pageCollector(platform, captured);
  page.on('response', onResponse);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    // Trang cần thêm thời gian nạp JSON/ảnh (TikTok hay chậm hơn Instagram).
    await sleep(platform === 'tiktok' ? 1200 : 800);
    const finalUrl = page.url();
    if (/\/accounts\/login|\/login\/?\?|\/challenge\//i.test(finalUrl)) {
      throw new Error('Trang đang yêu cầu đăng nhập. Hãy dùng link bài đăng công khai, hoặc đăng nhập Instagram trong cửa sổ Chrome của tool rồi thử lại.');
    }
    if (platform === 'tiktok' && /\/video\//.test(finalUrl) && !/\/photo\//.test(finalUrl)) {
      throw new Error('Link này là video. Hiện chỉ hỗ trợ bài đăng ảnh (photo post) trên TikTok.');
    }

    let images;
    if (platform === 'tiktok') {
      images = normalizeImages([...(await tiktokImagesFromPage(page)), ...captured], 'tiktok');
    } else {
      if (/\/(reel|reels|tv)\//.test(finalUrl) && !/\/p\//.test(finalUrl)) {
        throw new Error('Link này là video/reel. Hiện chỉ hỗ trợ bài đăng ảnh (carousel) trên Instagram.');
      }
      images = await instagramImagesFromPage(page, finalUrl, captured);
    }

    if (!images.length && platform === 'tiktok') {
      try {
        const fb = await tiktokFallback(url);
        if (fb.images.length) images = fb.images;
        if (!images.length && fb.isVideo) {
          throw new Error('Link này là video. Hiện chỉ hỗ trợ bài đăng ảnh (photo post) trên TikTok.');
        }
      } catch (e) {
        if (/Link này là video/.test(e.message)) throw e;
      }
    }
    if (!images.length) {
      if (platform === 'instagram') {
        const loginWall = await page.evaluate(() => {
          const t = (document.body?.innerText || '').toLowerCase();
          return /đăng nhập|đăng ký|log in|sign up|never miss a post|không bao giờ bỏ lỡ/.test(t)
            && /instagram/.test((document.title || '').toLowerCase() + ' ' + t.slice(0, 300));
        }).catch(() => false);
        if (loginWall) {
          throw new Error('Instagram đang yêu cầu đăng nhập để xem bài này (dù bài có thể công khai). Hãy đăng nhập Instagram trong cửa sổ Chrome của tool rồi thử lại.');
        }
      }
      throw new Error(platform === 'tiktok'
        ? 'Không tìm thấy ảnh trong bài đăng TikTok này. Bài có thể là video, ở chế độ riêng tư, hoặc TikTok vừa đổi cấu trúc trang. Hãy thử lại hoặc dùng link khác.'
        : 'Không tìm thấy ảnh trong bài đăng Instagram này. Bài có thể là video, bài riêng tư, hoặc Instagram đang chặn xem. Hãy thử lại hoặc dùng link khác.');
    }
    return images;
  } finally {
    page.off('response', onResponse);
    await page.close().catch(() => {});
  }
}

// ---------- Bước 0: lấy link video từ bài đăng / reel ----------
function extractVideo(platform, url) {
  const run = () => extractVideoRun(platform, url);
  const r = extractChain.then(run, run);
  extractChain = r.catch(() => {});
  return r;
}

async function extractVideoRun(platform, url) {
  // TikTok: thử đọc thẳng HTML trước (nhanh, không mở tab).
  if (platform === 'tiktok') {
    try {
      const direct = await tiktokDirect(url);
      if (direct.video.length) return { candidates: direct.video, duration: 0 };
      if (direct.images.length) {
        throw new Error('Link này là bài đăng ảnh, không phải video. Tắt “Chế độ video” để lấy ảnh.');
      }
      if (direct.status) {
        throw new Error('Không tìm thấy video TikTok này. Bài có thể đã bị xoá hoặc ở chế độ riêng tư.');
      }
    } catch (e) {
      if (/Link này là bài đăng ảnh|Không tìm thấy video/.test(e.message)) throw e;
      // Lỗi mạng/cấu trúc lạ ⇒ thử cách khác.
    }
    // Dự phòng công khai (không cần đăng nhập): khi HTML không có URL video.
    try {
      const fb = await tiktokFallback(url);
      if (fb.video.length) return { candidates: fb.video, duration: 0 };
      if (fb.images.length) {
        throw new Error('Link này là bài đăng ảnh, không phải video. Tắt “Chế độ video” để lấy ảnh.');
      }
    } catch (e) {
      if (/Link này là bài đăng ảnh/.test(e.message)) throw e;
      // Bỏ qua, thử browser path.
    }
  }

  const page = await chrome.flow.newBackgroundPage();
  const captured = [];
  const onResponse = (res) => {
    try {
      const u = res.url();
      if (!isAllowedVideoUrl(u)) return;
      const ct = String(res.headers()?.['content-type'] || '').toLowerCase();
      if (ct && !ct.startsWith('video/') && !/\.mp4(\?|$)/i.test(u)) return;
      captured.push({ url: u, width: 0, height: 0 });
    } catch (_) {}
  };
  page.on('response', onResponse);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(1400); // chờ trang nạp JSON / video element
    const finalUrl = page.url();
    if (/\/accounts\/login|\/login\/?\?|\/challenge\//i.test(finalUrl)) {
      throw new Error('Trang đang yêu cầu đăng nhập. Hãy dùng link video công khai, hoặc đăng nhập Instagram trong cửa sổ Chrome của tool rồi thử lại.');
    }
    let list;
    if (platform === 'tiktok') {
      list = await tiktokVideoFromPage(page);
    } else {
      list = await instagramVideoFromPage(page, finalUrl);
    }
    list = normalizeVideoCandidates([...(Array.isArray(list) ? list : []), ...captured]);
    if (!list.length && platform === 'tiktok') {
      try {
        const fb = await tiktokFallback(url);
        if (fb.video.length) list = fb.video;
        if (!list.length && fb.images.length) {
          throw new Error('Link này là bài đăng ảnh, không phải video. Tắt “Chế độ video” để lấy ảnh.');
        }
      } catch (e) {
        if (/Link này là bài đăng ảnh/.test(e.message)) throw e;
      }
    }
    if (!list.length) {
      if (platform === 'instagram') {
        const loginWall = await page.evaluate(() => {
          const t = (document.body?.innerText || '').toLowerCase();
          return /đăng nhập|đăng ký|log in|sign up|never miss a post|không bao giờ bỏ lỡ/.test(t)
            && /instagram/.test((document.title || '').toLowerCase() + ' ' + t.slice(0, 300));
        }).catch(() => false);
        if (loginWall) {
          throw new Error('Instagram đang yêu cầu đăng nhập để xem video này. Hãy đăng nhập Instagram trong cửa sổ Chrome của tool rồi thử lại.');
        }
        throw new Error('Không tìm thấy video trong link Instagram này. Bài có thể là ảnh, video riêng tư, hoặc Instagram đang chặn xem. Hãy thử link khác.');
      }
      throw new Error('Không tìm thấy video trong link TikTok này. Bài có thể là ảnh, ở chế độ riêng tư, hoặc TikTok vừa đổi cấu trúc trang.');
    }
    return { candidates: list, duration: 0 };
  } finally {
    page.off('response', onResponse);
    await page.close().catch(() => {});
  }
}

// ---------- tải video gốc ----------
function isMp4Head(buf) {
  return buf.length >= 12 && buf.toString('ascii', 4, 8) === 'ftyp';
}
function isWebmHead(buf) {
  return buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
}

async function downloadVideo(rawUrl, platform, destDir, opts = {}) {
  let current = String(rawUrl || '');
  const referer = opts.referer || (platform === 'instagram' ? 'https://www.instagram.com/' : 'https://www.tiktok.com/');
  let file = '';
  try {
    let res = null;
    for (let hop = 0; hop < 6; hop++) {
      if (!isAllowedVideoUrl(current)) throw new Error('Link tải video không nằm trên CDN TikTok/Instagram.');
      res = await fetch(current, {
        redirect: 'manual',
        signal: AbortSignal.timeout(180000),
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'video/mp4,video/webm,video/*;q=0.9,*/*;q=0.5',
          'Accept-Language': 'en-US,en;q=0.9,vi;q=0.8',
          Referer: referer,
          ...(opts.cookie ? { Cookie: opts.cookie } : {}),
        },
      });
      if (![301, 302, 303, 307, 308].includes(res.status)) break;
      const loc = res.headers.get('location');
      if (!loc) throw new Error('CDN chuyển hướng nhưng thiếu địa chỉ mới.');
      current = new URL(loc, current).toString();
    }
    if (!res) throw new Error('Không gửi được yêu cầu tải video.');
    if (!res.ok) throw new Error('CDN trả về HTTP ' + res.status + '.');
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (ct && !/^(video\/|application\/octet-stream|binary\/)/.test(ct)) {
      throw new Error('Link trả về không phải video (' + ct + ').');
    }
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_VIDEO_BYTES) throw new Error('Video quá lớn (>400 MB).');

    fs.mkdirSync(destDir, { recursive: true });
    const ext = /webm/.test(ct) || /\.webm(\?|$)/i.test(current) ? 'webm' : 'mp4';
    file = path.join(destDir, `video-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(file));

    const stat = fs.statSync(file);
    if (!stat.size || stat.size < 20 * 1024) throw new Error('Video tải về rỗng hoặc quá nhỏ.');
    if (stat.size > MAX_VIDEO_BYTES) throw new Error('Video quá lớn (>400 MB).');
    const head = Buffer.alloc(Math.min(16, stat.size));
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, head, 0, head.length, 0); } finally { fs.closeSync(fd); }
    // Nhận diện bằng byte đầu file: CDN có khi trả octet-stream hoặc URL không có đuôi.
    const sniffed = isWebmHead(head) ? 'webm' : isMp4Head(head) ? 'mp4' : '';
    if (!sniffed) {
      throw new Error('File tải về không phải video MP4/WebM hợp lệ.');
    }
    return { file, ext: sniffed, size: stat.size };
  } catch (e) {
    if (file) { try { fs.rmSync(file, { force: true }); } catch (_) {} }
    throw e;
  }
}

// Lọc các link video bắt được từ tab Chrome: bỏ link trùng, ưu tiên video bài đăng
// (đường dẫn /video/tos/…) rồi mới tới file lớn hơn.
function pickCapturedVideos(list) {
  const byPath = new Map();
  for (const it of Array.isArray(list) ? list : []) {
    const url = typeof it === 'string' ? it : it?.url;
    if (!isAllowedVideoUrl(url)) continue;
    let u;
    try { u = new URL(url); } catch (_) { continue; }
    const key = u.hostname.toLowerCase() + u.pathname;
    const size = Number(it?.size) || 0;
    const prev = byPath.get(key);
    // Cùng đường dẫn mà khác query: giữ bản có content-length lớn hơn (bản đầy đủ).
    if (!prev || size > prev.size) byPath.set(key, { url, size });
  }
  const out = [...byPath.values()];
  const rank = (x) => (/\/video\/tos\//i.test(x.url) ? 0 : 1);
  out.sort((a, b) => rank(a) - rank(b) || b.size - a.size);
  return out;
}

// TikTok chặn tải trực tiếp (HTTP 403) khi thiếu cookie của phiên trình duyệt.
// Mở 1 tab nền, chờ trình phát gọi đúng CDN rồi tải link đó kèm cookie của tab.
async function downloadVideoViaBrowser(platform, url, destDir) {
  const page = await chrome.flow.newBackgroundPage();
  const captured = [];
  const onResponse = (res) => {
    try {
      const u = res.url();
      if (!isAllowedVideoUrl(u)) return;
      const ct = String(res.headers()?.['content-type'] || '').toLowerCase();
      if (ct && !ct.startsWith('video/')) return;
      captured.push({ url: u, size: Number(res.headers()?.['content-length'] || 0) });
    } catch (_) {}
  };
  page.on('response', onResponse);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    // Trình phát chỉ gọi CDN sau khi trang nạp xong; chờ tối đa ~12 giây.
    const deadline = Date.now() + 12000;
    while (!captured.length && Date.now() < deadline) await sleep(400);
    if (captured.length) await sleep(700); // bắt thêm link dự phòng

    const candidates = pickCapturedVideos(captured);
    if (!candidates.length) {
      const finalUrl = page.url();
      if (/\/accounts\/login|\/login\/?\?|\/challenge\//i.test(finalUrl)) {
        throw new Error('Trang đang yêu cầu đăng nhập. Hãy đăng nhập trong cửa sổ Chrome của tool rồi thử lại.');
      }
      throw new Error('Trình duyệt không phát được video này. Hãy thử lại hoặc dùng link khác.');
    }

    const dims = await page.evaluate(() => {
      const v = [...document.querySelectorAll('video')].sort(
        (a, b) => (b.videoWidth * b.videoHeight) - (a.videoWidth * a.videoHeight),
      )[0];
      return v ? { width: v.videoWidth || 0, height: v.videoHeight || 0 } : { width: 0, height: 0 };
    }).catch(() => ({ width: 0, height: 0 }));

    let lastErr = null;
    for (const c of candidates.slice(0, 4)) {
      let cookie = '';
      try {
        cookie = (await page.context().cookies([c.url])).map((x) => `${x.name}=${x.value}`).join('; ');
      } catch (_) {}
      try {
        const saved = await downloadVideo(c.url, platform, destDir, { referer: url, cookie });
        return { ...saved, width: dims.width, height: dims.height };
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('Không tải được video từ link này.');
  } finally {
    page.off('response', onResponse);
    await page.close().catch(() => {});
  }
}

// ---------- ảnh chụp khung hình (client gửi data URL, server lưu tạm) ----------
function decodeImageDataUrl(dataUrl) {
  const m = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || '').trim());
  if (!m) {
    const e = new Error('Dữ liệu ảnh chụp không hợp lệ.');
    e.code = 400;
    throw e;
  }
  let buffer;
  try { buffer = Buffer.from(m[2].replace(/\s+/g, ''), 'base64'); } catch (_) { buffer = null; }
  if (!buffer || !buffer.length) {
    const e = new Error('Ảnh chụp bị rỗng. Hãy thử chụp lại.');
    e.code = 400;
    throw e;
  }
  if (buffer.length > 36 * 1024 * 1024) {
    const e = new Error('Ảnh chụp quá lớn (>36 MB).');
    e.code = 400;
    throw e;
  }
  const ext = imageExtFromBuffer(buffer);
  const size = ext ? imageDimensionsFromBuffer(buffer) : null;
  if (!ext || !size) {
    const e = new Error('Ảnh chụp không phải JPEG/PNG/WebP hợp lệ.');
    e.code = 400;
    throw e;
  }
  if (size.width < 16 || size.height < 16 || Math.max(size.width, size.height) > 8192) {
    const e = new Error('Kích thước ảnh chụp không hợp lệ.');
    e.code = 400;
    throw e;
  }
  return { buffer, ext, width: size.width, height: size.height };
}

function captureDirFor(project) {
  return path.join(store.outputDirFor(project), VIDEO_DIRNAME, CAPTURE_DIRNAME);
}

function saveCapture(project, dataUrl) {
  const got = decodeImageDataUrl(dataUrl);
  const dir = captureDirFor(project);
  fs.mkdirSync(dir, { recursive: true });
  const existing = fs.readdirSync(dir).filter((f) => /^cap-/i.test(f)).length;
  if (existing >= MAX_CAPTURES) {
    const e = new Error(`Chỉ giữ tối đa ${MAX_CAPTURES} ảnh chụp. Hãy chọn bớt hoặc xoá bớt rồi chụp tiếp.`);
    e.code = 400;
    throw e;
  }
  const name = `cap-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${got.ext}`;
  fs.writeFileSync(path.join(dir, name), got.buffer);
  return { name, width: got.width, height: got.height, ext: got.ext, bytes: got.buffer.length };
}

const CAPTURE_NAME_RE = /^cap-[a-z0-9]+-[a-f0-9]{8}\.(png|jpg|webp)$/i;
function capturePath(project, name) {
  const safe = String(name || '');
  if (!CAPTURE_NAME_RE.test(safe)) return '';
  return path.join(captureDirFor(project), safe);
}

function clearCaptures(project) {
  fs.rmSync(captureDirFor(project), { recursive: true, force: true });
}

function prepareCaptures(project, names) {
  const dir = captureDirFor(project);
  const list = [...new Set((Array.isArray(names) ? names : []).map((n) => String(n || '')))]
    .filter((n) => CAPTURE_NAME_RE.test(n))
    .slice(0, MAX_CAPTURES);
  if (!list.length) {
    const e = new Error('Chưa chọn ảnh chụp nào để thêm.');
    e.code = 400;
    throw e;
  }
  const started = Date.now();
  const items = [];
  const errors = [];
  for (const name of list) {
    try {
      const file = path.join(dir, name);
      const buffer = fs.readFileSync(file);
      const ext = imageExtFromBuffer(buffer);
      const size = ext ? imageDimensionsFromBuffer(buffer) : null;
      if (!ext || !size) throw new Error('Ảnh chụp không hợp lệ.');
      items.push({ name, buffer, ext, width: size.width, height: size.height });
    } catch (e) {
      errors.push({ name, error: e.message || String(e) });
    }
  }
  if (!items.length) {
    const e = new Error(errors[0]?.error || 'Không đọc được ảnh chụp nào. Hãy chụp lại.');
    e.code = 400;
    throw e;
  }
  return { items, errors, dir, elapsedMs: Date.now() - started };
}

// ---------- tải ảnh gốc ----------
function extToMime(ext) {
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'application/octet-stream';
}

async function fetchImage(url, platform) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'image/jpeg,image/png,image/webp,image/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9,vi;q=0.8',
          Referer: platform === 'instagram' ? 'https://www.instagram.com/' : 'https://www.tiktok.com/',
        },
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 200) throw new Error('Ảnh rỗng hoặc quá nhỏ');
      if (buf.length > 48 * 1024 * 1024) throw new Error('Ảnh quá lớn (>48 MB)');
      const ext = imageExtFromBuffer(buf);
      if (!ext) throw new Error('Định dạng ảnh không hỗ trợ (chỉ nhận JPEG/PNG/WebP)');
      return { buffer: buf, ext, width: imageDimensionsFromBuffer(buf)?.width || 0, height: imageDimensionsFromBuffer(buf)?.height || 0 };
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await sleep(400 * (attempt + 1));
    }
  }
  throw new Error('Không tải được ảnh: ' + (lastErr?.message || 'lỗi mạng'));
}

function readCachedImage(s, index) {
  const dir = s.projectId ? imageCacheDirFor(s) : '';
  if (!dir) return null;
  for (const ext of ['jpg', 'jpeg', 'png', 'webp']) {
    const file = path.join(dir, `${index}.${ext}`);
    try {
      if (!fs.existsSync(file)) continue;
      const buffer = fs.readFileSync(file);
      if (!buffer.length) continue;
      const size = imageDimensionsFromBuffer(buffer);
      return {
        buffer,
        ext: ext === 'jpeg' ? 'jpg' : ext,
        width: size?.width || s.images[index]?.width || 0,
        height: size?.height || s.images[index]?.height || 0,
      };
    } catch (_) {}
  }
  return null;
}

function writeCachedImage(s, index, got) {
  if (!s || s.cleared || sessions.get(s.id) !== s || !s.projectId) return;
  const dir = imageCacheDirFor(s);
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (s.cleared || sessions.get(s.id) !== s) return;
    fs.writeFileSync(path.join(dir, `${index}.${got.ext}`), got.buffer);
  } catch (_) {}
}

async function readImage(sessionId, index) {
  const s = getSession(sessionId);
  if (!s || s.kind === 'video') throw expiredError();
  const i = Number(index);
  const img = s.images[i];
  if (!Number.isInteger(i) || !img) {
    const e = new Error('Ảnh không còn trong phiên lấy ảnh này.');
    e.code = 404;
    throw e;
  }
  if (s.cache.has(i)) return s.cache.get(i);
  const cached = readCachedImage(s, i);
  if (cached) { s.cache.set(i, cached); return cached; }
  const got = await fetchImage(img.url, s.platform);
  if (s.cleared || sessions.get(s.id) !== s) throw expiredError();
  s.cache.set(i, got);
  writeCachedImage(s, i, got);
  return got;
}

// Tải sẵn toàn bộ ảnh vừa lấy về cache trên đĩa để kết quả không mất khi CDN hết hạn / mở lại app.
async function warmImageCache(s) {
  if (!s || !s.projectId) return;
  const count = Array.isArray(s.images) ? s.images.length : 0;
  if (!count) return;
  await mapLimit(Array.from({ length: count }, (_, i) => i), 4, async (i) => {
    if (s.cleared || sessions.get(s.id) !== s) return;
    try { await readImage(s.id, i); } catch (_) {}
  });
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

// Tải ảnh đã chọn về output/<dự án>/_tamanhgoc/ rồi trả buffer để server lưu vào assets.
async function prepareProjectImages(project, sessionId, indexes) {
  const s = getSession(sessionId);
  if (!s || s.kind === 'video') throw expiredError();
  const list = [...new Set((Array.isArray(indexes) ? indexes : []).map(Number))]
    .filter((i) => Number.isInteger(i) && i >= 0 && i < s.images.length)
    .slice(0, MAX_IMAGES);
  if (!list.length) {
    const e = new Error('Chưa chọn ảnh nào để thêm.');
    e.code = 400;
    throw e;
  }
  const dir = path.join(store.outputDirFor(project), TAM_DIRNAME);
  fs.mkdirSync(dir, { recursive: true });

  const started = Date.now();
  const results = await mapLimit(list, 3, async (index) => {
    try {
      const got = await readImage(sessionId, index);
      const hash = crypto.createHash('sha1').update(got.buffer).digest('hex').slice(0, 8);
      const name = `${String(index + 1).padStart(2, '0')}-${hash}.${got.ext}`;
      const file = path.join(dir, name);
      fs.writeFileSync(file, got.buffer);
      return { index, buffer: got.buffer, ext: got.ext, name, file, width: got.width, height: got.height };
    } catch (e) {
      return { index, error: e.message || String(e) };
    }
  });

  s.at = Date.now();
  const items = results.filter((r) => r && !r.error);
  const errors = results.filter((r) => r && r.error);
  if (!items.length) {
    const e = new Error(errors[0]?.error || 'Không tải được ảnh nào. Hãy thử lại.');
    e.code = 400;
    throw e;
  }
  return { items, errors, dir, elapsedMs: Date.now() - started };
}

// Lưu một danh sách ảnh cảnh đã chọn vào _tamcanh (thay bộ ảnh cảnh cũ nếu có).
function writeCanhDir(project, items) {
  if (!items.length) {
    const e = new Error('Chưa chọn ảnh cảnh nào để gửi.');
    e.code = 400;
    throw e;
  }
  const dir = canhDirFor(project);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const names = [];
  items.forEach((it, i) => {
    const hash = crypto.createHash('sha1').update(it.buffer).digest('hex').slice(0, 8);
    const name = `canh-${String(i + 1).padStart(2, '0')}-${hash}.${it.ext || 'jpg'}`;
    fs.writeFileSync(path.join(dir, name), it.buffer);
    names.push(name);
  });
  return { count: names.length, names, dir };
}

// Ảnh cảnh lấy từ ảnh của link ở Bước 0.
async function prepareSceneImages(project, sessionId, indexes) {
  const s = getSession(sessionId);
  if (!s || s.kind === 'video') throw expiredError();
  const list = [...new Set((Array.isArray(indexes) ? indexes : []).map(Number))]
    .filter((i) => Number.isInteger(i) && i >= 0 && i < s.images.length)
    .slice(0, MAX_IMAGES);
  if (!list.length) {
    const e = new Error('Chưa chọn ảnh nào để gửi làm ảnh cảnh.');
    e.code = 400;
    throw e;
  }
  const results = await mapLimit(list, 3, async (index) => {
    try { return await readImage(sessionId, index); } catch (_) { return null; }
  });
  const items = results.filter(Boolean);
  if (!items.length) {
    const e = new Error('Không tải được ảnh cảnh nào. Hãy thử lại.');
    e.code = 400;
    throw e;
  }
  s.at = Date.now();
  return writeCanhDir(project, items);
}

// Ảnh cảnh lấy từ cảnh đã chụp của video ở Bước 0.
function saveSceneCaptures(project, names) {
  const srcDir = captureDirFor(project);
  const list = [...new Set((Array.isArray(names) ? names : []).map((n) => String(n || '')))]
    .filter((n) => CAPTURE_NAME_RE.test(n))
    .slice(0, MAX_CAPTURES);
  const items = [];
  for (const name of list) {
    try {
      const buffer = fs.readFileSync(path.join(srcDir, name));
      const ext = imageExtFromBuffer(buffer);
      if (!ext) continue;
      items.push({ buffer, ext });
    } catch (_) {}
  }
  if (!items.length) {
    const e = new Error('Chưa chọn cảnh chụp nào để gửi làm ảnh cảnh.');
    e.code = 400;
    throw e;
  }
  return writeCanhDir(project, items);
}

function listCaptures(project) {
  if (!project) return [];
  const dir = captureDirFor(project);
  try {
    return fs.readdirSync(dir)
      .filter((name) => CAPTURE_NAME_RE.test(name))
      .sort((a, b) => a.localeCompare(b, 'vi', { numeric: true }))
      .map((name) => ({ name, url: `/api/projects/${project.id}/social/capture/${name}`, width: 0, height: 0, time: 0 }));
  } catch (_) { return []; }
}

module.exports = {
  TAM_DIRNAME, CANH_DIRNAME, VIDEO_DIRNAME, MAX_IMAGES, MAX_CAPTURES,
  platformFromUrl, isAllowedImageUrl, isAllowedVideoUrl, looksLikePhoto, shortcodeToMediaId, shortcodeFromUrl,
  normalizeImages, normalizeVideoCandidates, tiktokVideoCandidates,
  createSession, getSession, createVideoSession, getVideoSession,
  clearImageResult, clearVideoResult, loadProjectImageSession, loadProjectVideoSession,
  extract, extractVideo, readImage, prepareProjectImages, extToMime, videoMime,
  downloadVideo, downloadVideoViaBrowser, pickCapturedVideos, saveCapture, capturePath, clearCaptures, prepareCaptures, listCaptures,
  clearCanhResult, prepareSceneImages, saveSceneCaptures,
  tiktokDirect, jsonScripts, collectTikTokPosts, tiktokVideoFromPage, instagramVideoFromPage,
  _test: { pruneSessions, sessions, fetchImage, tiktokDirect, decodeImageDataUrl },
};
