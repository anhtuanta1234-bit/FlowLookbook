// Bước 0: lấy ảnh gốc từ link bài đăng ảnh công khai trên TikTok / Instagram.
// TikTok: tải thẳng HTML bằng user-agent điện thoại — TikTok nhúng sẵn toàn bộ ảnh gốc
//   trong JSON của trang, kể cả khi bản desktop hiện captcha.
// Instagram: mở link trong 1 tab Chrome chạy ngầm của tool (đúng profile đang dùng cho Flow).
// Sau đó tải từng ảnh gốc về thư mục _tamanhgoc của dự án.
// Không dùng dịch vụ ngoài, không thêm thư viện ⇒ installer không to thêm.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const chrome = require('./chrome');
const store = require('./store');
const { imageExtFromBuffer, imageDimensionsFromBuffer } = require('./image');

const TAM_DIRNAME = '_tamanhgoc';
const SESSION_TTL = 30 * 60 * 1000; // 30 phút: đủ để xem và chọn ảnh
const MAX_IMAGES = 60;
const MAX_SESSIONS = 8;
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

// ---------- phiên lấy ảnh (giữ URL ở server, giao diện chỉ cầm id) ----------
const sessions = new Map();

function pruneSessions() {
  const now = Date.now();
  for (const [id, s] of sessions) if (now - s.at > SESSION_TTL) sessions.delete(id);
  while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
}

function createSession(platform, sourceUrl, images) {
  pruneSessions();
  const id = crypto.randomBytes(12).toString('hex');
  sessions.set(id, {
    id, platform, sourceUrl, images, at: Date.now(), cache: new Map(),
  });
  return id;
}

function getSession(id) {
  const s = sessions.get(String(id || ''));
  if (!s) return null;
  if (Date.now() - s.at > SESSION_TTL) { sessions.delete(s.id); return null; }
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
  let item = null;
  let status = 0;
  for (const j of jsonScripts(html)) {
    const detail = j?.videoDetail;
    if (detail && Number(detail.statusCode) > 0) status = Number(detail.statusCode);
    const it = detail?.itemInfo?.itemStruct || j?.itemInfo?.itemStruct;
    if (it) item = it;
    collectTikTokPosts(j, posts, 0);
  }

  const raw = [];
  for (const post of posts) for (const im of post.images) {
    const src = im?.imageURL || im?.displayImage || im?.image;
    const list = src?.urlList || src?.url_list || src?.urls;
    const imgUrl = Array.isArray(list) ? list.find((x) => typeof x === 'string' && x)
      : (typeof src === 'string' ? src : src?.url);
    if (imgUrl) raw.push({ url: imgUrl, width: im.imageWidth || im.width || src?.width, height: im.imageHeight || im.height || src?.height });
  }
  return {
    images: normalizeImages(raw, 'tiktok'),
    isVideo: !!(item && item.video && !item.imagePost),
    status,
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

async function readImage(sessionId, index) {
  const s = getSession(sessionId);
  if (!s) throw expiredError();
  const i = Number(index);
  const img = s.images[i];
  if (!Number.isInteger(i) || !img) {
    const e = new Error('Ảnh không còn trong phiên lấy ảnh này.');
    e.code = 404;
    throw e;
  }
  if (s.cache.has(i)) return s.cache.get(i);
  const got = await fetchImage(img.url, s.platform);
  s.cache.set(i, got);
  return got;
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
  if (!s) throw expiredError();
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

module.exports = {
  TAM_DIRNAME, MAX_IMAGES,
  platformFromUrl, isAllowedImageUrl, looksLikePhoto, shortcodeToMediaId, shortcodeFromUrl,
  normalizeImages, createSession, getSession, extract, readImage, prepareProjectImages, extToMime,
  tiktokDirect, jsonScripts, collectTikTokPosts,
  _test: { pruneSessions, sessions, fetchImage, tiktokDirect },
};
