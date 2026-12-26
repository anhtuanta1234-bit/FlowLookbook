// Máy chủ cục bộ: giao diện + API + hàng đợi chạy Flow.
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const cfg = require('./src/config');
const store = require('./src/store');
const { completeHqStage, finishHqBatch, dropQueuedRuns, MAX_FLOW_REOPEN, shouldReopenFlow, flowReopenDelayMs, flowBlockedMessage, LOGO_PENDING_STATUSES, LOGO_DONE_STATUSES, allLogoRemovalDone, logoCleanupTargets, normalizeLogoRemoval, appendLogoPhase, step3ReadyForLogo, logoResumeStatus, isFatalHqError } = require('./src/workflow');
const { imageDimensions, imageDimensionsFromBuffer, imageExtFromBuffer, is2kDimensions, is2kForReference } = require('./src/image');
const { viToEn } = require('./src/translate');
const flow = require('./src/flow');
const flowSlots = require('./src/flow-slots');
const firefly = require('./src/firefly');
const localLogo = require('./src/local-logo');
const telegram = require('./src/telegram');
const social = require('./src/social');
const { sceneNo, sceneFileBase, logoSceneDone, nextLogoScene } = require('./src/logo-order');

const PORT = Number(process.env.PORT) || 4177;
const APP_ID = 'flow-lookbook';
// Ảnh sạch sau khi xóa logo Firefly: output/<dự án>/anhdaxoalogo/
const LOGO_OUTPUT_DIRNAME = 'anhdaxoalogo';
// Link file version.json dùng để báo cập nhật cho người dùng. Sửa 1 dòng này khi đổi repo,
// rồi build installer mới — mọi app đã cài sẽ tự nhận diện bản mới (không cần cấu hình trong UI).
const UPDATE_MANIFEST_URL = process.env.FLOW_UPDATE_URL
  || 'https://raw.githubusercontent.com/anhtuanta1234-bit/FlowLookbook/main/version.json';
// Link placeholder = chưa cấu hình thật: app sẽ không gọi ra ngoài, không báo lỗi 404.
const UPDATE_CONFIGURED = !!UPDATE_MANIFEST_URL && !/YOUR_GITHUB_USERNAME|example\.com/i.test(UPDATE_MANIFEST_URL);
const logDir = path.join(cfg.dataDir, 'logs');
function appendLog(line) {
  const text = `[${new Date().toISOString()}] ${line}\n`;
  console.log(text.trimEnd());
  try {
    fs.mkdirSync(logDir, { recursive: true });
    const file = path.join(logDir, 'app.log');
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) {
        const old = path.join(logDir, 'app.1.log');
        fs.rmSync(old, { force: true });
        fs.renameSync(file, old);
      }
    } catch (_) {}
    fs.appendFileSync(file, text);
  } catch (_) {}
}
// Log riêng theo dự án để dễ tra cứu khi nhiều dự án chạy cùng lúc.
function appendProjectLog(projectId, line) {
  if (!projectId) return appendLog(line);
  const text = `[${new Date().toISOString()}] ${line}\n`;
  try {
    fs.mkdirSync(logDir, { recursive: true });
    const file = path.join(logDir, `project-${projectId}.log`);
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 1 * 1024 * 1024) {
        const old = path.join(logDir, `project-${projectId}.1.log`);
        try { fs.rmSync(old, { force: true }); } catch (_) {}
        fs.renameSync(file, old);
      }
    } catch (_) {}
    fs.appendFileSync(file, text);
  } catch (_) {}
}
// Một lỗi bất ngờ không được làm sập cả app đang chạy nhiều luồng; ghi lại để còn truy nguyên.
process.on('unhandledRejection', (e) => appendLog('unhandledRejection ' + (e?.stack || e)));
process.on('uncaughtException', (e) => appendLog('uncaughtException ' + (e?.stack || e)));
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '40mb' })); // ảnh chụp khung hình video gửi lên dạng data URL (PNG 2K ~10–20 MB)

// Chặn trang web khác gửi POST/PATCH/DELETE tới server localhost (CSRF).
// Yêu cầu không có Origin (curl, Electron, script nội bộ) vẫn được phép.
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.get('origin');
  if (origin) {
    let ok = false;
    try {
      const u = new URL(origin);
      ok = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname) && (!u.port || u.port === String(PORT));
    } catch (_) { ok = false; }
    if (!ok) return res.status(403).json({ error: 'Yêu cầu bị chặn vì đến từ một trang khác (CSRF).' });
  }
  const site = req.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') {
    return res.status(403).json({ error: 'Yêu cầu bị chặn vì đến từ một trang khác (CSRF).' });
  }
  next();
});

// Nhận diện đúng app khi Electron kiểm tra cổng đã có server chưa.
app.get('/api/ping', (req, res) => res.json({ app: APP_ID, port: PORT }));
app.get('/api/version', (req, res) => {
  let pkg = {};
  try { pkg = require('./package.json'); } catch (_) {}
  res.json({ name: 'Flow Lookbook', version: pkg.version || '1.0.0', updateUrl: UPDATE_CONFIGURED ? UPDATE_MANIFEST_URL : '' });
});
app.get('/favicon.ico', (req, res) => res.sendStatus(204));
// ---------- tĩnh ----------
app.use(express.static(path.join(__dirname, 'public')));
app.use('/files/koc', (req, res, next) => express.static(path.join(cfg.dataDir, 'koc'))(req, res, next));
// Chặn id dự án lạ trước khi chạm file system. id KOC là tên file nên KHÔNG dùng hàm này cho /api/koc/:id.
function rejectInvalidProjectId(req, res) {
  if (store.isValidProjectId(req.params.id)) return false;
  res.status(400).json({ error: 'Mã dự án không hợp lệ' });
  return true;
}
app.get('/files/p/:id/:file', (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.assetPath(req.params.id, req.params.file);
  if (!fs.existsSync(p)) return res.sendStatus(404);
  res.sendFile(p);
});

// ---------- Bước 0: lấy ảnh từ link TikTok / Instagram ----------
// TikTok: đọc thẳng HTML (có sẵn trong JSON) hoặc qua tab Chrome. Instagram: qua tab Chrome.
// Giữ URL ảnh ở server; giao diện chỉ nhận sessionId, không nhận URL lạ để tránh SSRF.
app.post('/api/social/extract', async (req, res) => {
  const platform = String(req.body?.platform || '').toLowerCase();
  const url = String(req.body?.url || '').trim();
  if (!['instagram', 'tiktok'].includes(platform)) {
    return res.status(400).json({ error: 'Hãy chọn Instagram hoặc TikTok.' });
  }
  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).json({ error: 'Dán link bài đăng (bắt đầu bằng https://) rồi bấm “Lấy ảnh”.' });
  }
  const detected = social.platformFromUrl(url);
  if (!detected) {
    return res.status(400).json({ error: 'Link này không phải Instagram hoặc TikTok. Hãy dán link bài đăng công khai.' });
  }
  if (detected !== platform) {
    return res.status(400).json({ error: `Link này là ${detected === 'instagram' ? 'Instagram' : 'TikTok'}. Hãy chọn đúng nền tảng ở phía trên rồi thử lại.` });
  }
  const projectId = String(req.body?.projectId || '').trim();
  let project = null;
  if (projectId) {
    project = store.load(projectId);
    if (!project) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  }
  try {
    // Dán link mới bấm lấy: bỏ kết quả ảnh cũ của dự án rồi lấy kết quả mới.
    if (project) social.clearImageResult(project);
    const images = await social.extract(platform, url);
    const sessionId = social.createSession(platform, url, images, project ? { project } : {});
    res.json({
      sessionId,
      platform,
      count: images.length,
      images: images.map((im, index) => ({ index, width: im.width, height: im.height })),
    });
  } catch (e) {
    res.status(400).json({ error: e.message || 'Không lấy được ảnh từ link này.' });
  }
});

// Xem trước ảnh: server tải hộ với Referer/UA đúng để CDN TikTok/Instagram không chặn.
app.get('/api/social/image/:sid/:index', async (req, res) => {
  try {
    const got = await social.readImage(req.params.sid, req.params.index);
    res.set('Cache-Control', 'private, max-age=1800');
    res.type(social.extToMime(got.ext)).send(got.buffer);
  } catch (e) {
    res.status(e.code || 404).json({ error: e.message || 'Không tải được ảnh xem trước.' });
  }
});

// Giữ cố định ảnh/video/ảnh chụp đã lấy ở Bước 0 cho tới khi dán link mới bấm lấy lại.
// Chuyển sang Bước 1/2/3 hoặc bấm “Tôi có ảnh sẵn” không được xóa kết quả đã lấy.
app.post('/api/projects/:id/social/cleanup', async (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.load(req.params.id);
  if (!p) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  res.json({ ok: true });
});

// Trạng thái kết quả lấy ảnh / video đã lấy xong của dự án (khôi phục khi mở lại app / đổi dự án).
app.get('/api/projects/:id/social/result', (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.load(req.params.id);
  if (!p) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  try {
    const img = social.loadProjectImageSession(p);
    const vid = social.loadProjectVideoSession(p);
    res.json({
      ok: true,
      captures: social.listCaptures(p),
      image: img ? {
        sessionId: img.id,
        platform: img.platform,
        url: img.sourceUrl,
        items: img.images.map((im, index) => ({ index, width: im.width || 0, height: im.height || 0 })),
      } : null,
      video: vid ? {
        sessionId: vid.id,
        platform: vid.platform,
        sourceUrl: vid.sourceUrl,
        url: `/api/social/video/${vid.id}`,
        width: vid.width || 0,
        height: vid.height || 0,
      } : null,
    });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Không đọc được kết quả lấy ảnh / video.' });
  }
});

// Tải ảnh đã chọn về output/<dự án>/_tamanhgoc/ rồi thêm vào ảnh đầu vào Bước 1.
app.post('/api/projects/:id/social/import', async (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.load(req.params.id);
  if (!p) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  const sessionId = String(req.body?.sessionId || '');
  const target = ['s1', 's2', 's3', 's3ex'].includes(req.body?.target) ? req.body.target : 's1';
  const indexes = Array.isArray(req.body?.indexes)
    ? req.body.indexes.map(Number).filter((n) => Number.isInteger(n) && n >= 0)
    : [];
  try {
    const prepared = await social.prepareProjectImages(p, sessionId, indexes);
    const out = await writeLock.run(() => {
      const fresh = store.load(req.params.id);
      if (!fresh) return { code: 404 };
      const added = [];
      for (const it of prepared.items) {
        const file = store.saveAsset(fresh.id, it.buffer, it.ext);
        if (target === 's3') {
          fresh.s3 = fresh.s3 || {};
          if (!Array.isArray(fresh.s3.scenes)) fresh.s3.scenes = [];
          const maxOrder = fresh.s3.scenes.reduce((m, s) => Math.max(m, Number.isInteger(s?.order) ? s.order : 0), 0);
          const order = Number.isInteger(fresh.s3.nextOrder) && fresh.s3.nextOrder > maxOrder ? fresh.s3.nextOrder : maxOrder + 1;
          fresh.s3.nextOrder = order + 1;
          fresh.s3.scenes.push({ id: store.uid(4), order, file, label: `Cảnh ${order}`, runs: [], chosen: null, flowUrl: null });
        } else if (target === 's3ex') {
          // Ảnh người dùng bấm chọn ở Bước 0 đưa sang Bước 3: vào mục ảnh phụ kiện, không tạo cảnh người thật.
          fresh.s3 = fresh.s3 || {};
          if (!Array.isArray(fresh.s3.extras)) fresh.s3.extras = [];
          fresh.s3.extras.push(file);
        } else if (target === 's2') {
          fresh.s2 = fresh.s2 || { extras: [] };
          if (!Array.isArray(fresh.s2.extras)) fresh.s2.extras = [];
          fresh.s2.extras.push(file);
        } else {
          fresh.s1.inputs.push(file);
        }
        added.push(file);
      }
      delete fresh.cleaned; // có ảnh mới → Bước 3 có dữ liệu mới
      pushProject(fresh);
      return { p: fresh, added };
    });
    // KHÔNG xoá _tamanhgoc ở đây: người dùng có thể còn chọn tiếp ảnh khác để đưa vào Bước 1/2/3.
    // Thư mục tạm chỉ dọn khi bấm "Tôi có ảnh sẵn" hoặc lấy link mới (route cleanup).
    if (out.code) return res.status(out.code).json({ error: 'Dự án không còn tồn tại.' });
    res.json({
      project: out.p,
      added: out.added,
      target,
      indexes: prepared.items.map((it) => it.index),
      failed: prepared.errors.map((er) => ({ index: er.index, error: er.error })),
      folder: social.TAM_DIRNAME,
    });
  } catch (e) {
    res.status(e.code || 400).json({ error: e.message || `Không thêm được ảnh vào ${{ s1: 'Bước 1', s2: 'Bước 2', s3: 'Bước 3', s3ex: 'ảnh phụ kiện Bước 3' }[target]}.` });
  }
});

// ---------- Bước 0: lấy video từ link TikTok / Instagram ----------
// Tải video về output/<dự án>/_tamvideo/ rồi phát lại qua endpoint có hỗ trợ Range (tua mượt).
app.post('/api/projects/:id/social/video', async (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.load(req.params.id);
  if (!p) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  const platform = String(req.body?.platform || '').toLowerCase();
  const url = String(req.body?.url || '').trim();
  if (!['instagram', 'tiktok'].includes(platform)) {
    return res.status(400).json({ error: 'Hãy chọn Instagram hoặc TikTok.' });
  }
  if (!/^https?:\/\//i.test(url)) {
    return res.status(400).json({ error: 'Dán link video (bắt đầu bằng https://) rồi bấm “Lấy video”.' });
  }
  const detected = social.platformFromUrl(url);
  if (!detected) {
    return res.status(400).json({ error: 'Link này không phải Instagram hoặc TikTok. Hãy dán link video công khai.' });
  }
  if (detected !== platform) {
    return res.status(400).json({ error: `Link này là ${detected === 'instagram' ? 'Instagram' : 'TikTok'}. Hãy chọn đúng nền tảng ở phía trên rồi thử lại.` });
  }
  const dir = path.join(store.outputDirFor(p), social.VIDEO_DIRNAME);
  social.clearVideoResult(p); // dán link mới bấm lấy video: bỏ video + ảnh chụp cũ
  fs.mkdirSync(path.join(dir, 'captures'), { recursive: true });
  try {
    const info = await social.extractVideo(platform, url);
    let saved = null;
    let used = null;
    let lastErr = null;
    // Thử tối đa 3 link (CDN đôi khi trả link hỏng); dừng ngay khi tải được.
    for (const c of (info.candidates || []).slice(0, 3)) {
      try {
        saved = await social.downloadVideo(c.url, platform, dir, { referer: url });
        used = c;
        break;
      } catch (e) { lastErr = e; }
    }
    if (!saved) {
      // TikTok thường chặn tải trực tiếp (403) nếu thiếu cookie phiên trình duyệt:
      // mở 1 tab nền, lấy đúng link video đang phát rồi tải kèm cookie.
      try {
        const via = await social.downloadVideoViaBrowser(platform, url, dir);
        saved = via;
        used = { width: via.width || 0, height: via.height || 0 };
        lastErr = null;
      } catch (e) {
        lastErr = e || lastErr;
      }
    }
    if (!saved) {
      throw new Error(lastErr?.message ? `Không tải được video: ${lastErr.message}` : 'Không tải được video từ link này.');
    }
    const sessionId = social.createVideoSession(platform, url, saved, {
      width: used?.width || 0, height: used?.height || 0, duration: info.duration || 0,
    }, { project: p });
    res.json({
      sessionId,
      platform,
      url: `/api/social/video/${sessionId}`,
      width: used?.width || 0,
      height: used?.height || 0,
      bytes: saved.size || 0,
    });
  } catch (e) {
    social.clearVideoResult(p);
    res.status(400).json({ error: e.message || 'Không lấy được video từ link này.' });
  }
});

// Phát video đã tải: hỗ trợ Range để tua và phát ổn định trong thẻ <video>.
app.get('/api/social/video/:sid', (req, res) => {
  const s = social.getVideoSession(req.params.sid);
  if (!s) return res.status(404).json({ error: 'Phiên video đã hết hạn. Hãy dán lại link và bấm “Lấy video”.' });
  let total = 0;
  try { total = fs.statSync(s.file).size; } catch (_) { return res.status(404).json({ error: 'File video tạm không còn.' }); }
  res.set('Content-Type', social.videoMime(s.ext));
  res.set('Accept-Ranges', 'bytes');
  res.set('Cache-Control', 'private, max-age=1800');
  const range = String(req.headers.range || '');
  if (!range) {
    res.set('Content-Length', String(total));
    return fs.createReadStream(s.file).pipe(res);
  }
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m) return res.status(416).set('Content-Range', `bytes */${total}`).end();
  let start = m[1] === '' ? null : Number(m[1]);
  let end = m[2] === '' ? null : Number(m[2]);
  if (start === null && end === null) return res.status(416).set('Content-Range', `bytes */${total}`).end();
  if (start === null) { start = Math.max(0, total - end); end = total - 1; }
  else {
    if (!Number.isFinite(start) || start < 0) start = 0;
    if (end === null || !Number.isFinite(end) || end >= total) end = total - 1;
  }
  if (start > end || start >= total) return res.status(416).set('Content-Range', `bytes */${total}`).end();
  res.status(206);
  res.set('Content-Range', `bytes ${start}-${end}/${total}`);
  res.set('Content-Length', String(end - start + 1));
  fs.createReadStream(s.file, { start, end }).pipe(res);
});

// Lưu 1 ảnh chụp khung hình vào thư mục tạm _tamvideo/captures (client đã chụp 2K, làm nét nhẹ, xuất PNG).
app.post('/api/projects/:id/social/capture', async (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.load(req.params.id);
  if (!p) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  try {
    const cap = social.saveCapture(p, req.body?.dataUrl);
    res.json({ ...cap, url: `/api/projects/${p.id}/social/capture/${cap.name}` });
  } catch (e) {
    res.status(e.code || 400).json({ error: e.message || 'Không lưu được ảnh chụp.' });
  }
});

app.get('/api/projects/:id/social/capture/:name', (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.load(req.params.id);
  if (!p) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  const file = social.capturePath(p, req.params.name);
  if (!file || !fs.existsSync(file)) return res.sendStatus(404);
  res.sendFile(file);
});

// Xoá riêng ảnh chụp, giữ video đang xem.
app.post('/api/projects/:id/social/captures/clear', (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.load(req.params.id);
  if (!p) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  try { social.clearCaptures(p); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message || 'Không xoá được ảnh chụp.' }); }
});

// Thêm ảnh chụp đã chọn vào Bước 1 (đầu vào) hoặc Bước 3 (ảnh cảnh), giống luồng lấy ảnh từ link.
app.post('/api/projects/:id/social/captures/import', async (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.load(req.params.id);
  if (!p) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  const names = Array.isArray(req.body?.names) ? req.body.names.map(String) : [];
  const target = ['s1', 's2', 's3', 's3ex'].includes(req.body?.target) ? req.body.target : 's1';
  try {
    const prepared = await social.prepareCaptures(p, names);
    const out = await writeLock.run(() => {
      const fresh = store.load(req.params.id);
      if (!fresh) return { code: 404 };
      const added = [];
      for (const it of prepared.items) {
        const file = store.saveAsset(fresh.id, it.buffer, it.ext);
        if (target === 's3') {
          fresh.s3 = fresh.s3 || {};
          if (!Array.isArray(fresh.s3.scenes)) fresh.s3.scenes = [];
          const maxOrder = fresh.s3.scenes.reduce((m, s) => Math.max(m, Number.isInteger(s?.order) ? s.order : 0), 0);
          const order = Number.isInteger(fresh.s3.nextOrder) && fresh.s3.nextOrder > maxOrder ? fresh.s3.nextOrder : maxOrder + 1;
          fresh.s3.nextOrder = order + 1;
          fresh.s3.scenes.push({ id: store.uid(4), order, file, label: `Cảnh ${order}`, runs: [], chosen: null, flowUrl: null });
        } else if (target === 's3ex') {
          // Ảnh người dùng bấm chọn ở Bước 0 đưa sang Bước 3: vào mục ảnh phụ kiện, không tạo cảnh người thật.
          fresh.s3 = fresh.s3 || {};
          if (!Array.isArray(fresh.s3.extras)) fresh.s3.extras = [];
          fresh.s3.extras.push(file);
        } else if (target === 's2') {
          fresh.s2 = fresh.s2 || { extras: [] };
          if (!Array.isArray(fresh.s2.extras)) fresh.s2.extras = [];
          fresh.s2.extras.push(file);
        } else {
          fresh.s1.inputs.push(file);
        }
        added.push(file);
      }
      delete fresh.cleaned;
      pushProject(fresh);
      return { p: fresh, added };
    });
    // Giữ cố định _tamvideo/captures cho tới khi dán link video mới bấm lấy lại.
    if (out.code) return res.status(out.code).json({ error: 'Dự án không còn tồn tại.' });
    res.json({
      project: out.p,
      added: out.added,
      names: prepared.items.map((it) => it.name),
      failed: prepared.errors,
      folder: social.VIDEO_DIRNAME,
      target,
    });
  } catch (e) {
    res.status(e.code || 400).json({ error: e.message || 'Không thêm được ảnh chụp vào dự án.' });
  }
});

// Lưu ảnh cảnh đang chọn ở Bước 0 vào _tamcanh để gửi Telegram cùng ảnh xóa logo của dự án.
app.post('/api/projects/:id/social/scene-images', async (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  const p = store.load(req.params.id);
  if (!p) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
  const captures = Array.isArray(req.body?.captures) ? req.body.captures.map(String) : [];
  const indexes = Array.isArray(req.body?.indexes) ? req.body.indexes.map(Number).filter((n) => Number.isInteger(n) && n >= 0) : [];
  try {
    const out = captures.length
      ? social.saveSceneCaptures(p, captures)
      : await social.prepareSceneImages(p, String(req.body?.sessionId || ''), indexes);
    res.json({ ok: true, count: out.count, names: out.names, folder: social.CANH_DIRNAME });
  } catch (e) {
    res.status(e.code || 400).json({ error: e.message || 'Không lưu được ảnh cảnh.' });
  }
});

// ---------- SSE: đẩy cập nhật dự án tới giao diện ----------
const clients = new Set();
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 2000\n\n');
  clients.add(res);
  req.on('close', () => clients.delete(res));
});
// Giữ kết nối sống và dọn client đã chết: một tab đóng không được làm hỏng luồng cập nhật của tab khác.
const heartbeat = setInterval(() => {
  for (const c of [...clients]) {
    try { c.write(': ping\n\n'); } catch (_) { clients.delete(c); }
  }
}, 15000);
heartbeat.unref?.();
function broadcast(type, data) {
  if (!clients.size) return;
  const msg = `data: ${JSON.stringify({ type, data })}\n\n`;
  for (const c of [...clients]) {
    try { c.write(msg); } catch (_) { clients.delete(c); }
  }
}
// Gộp thông báo thay đổi của MỘT dự án trong ~100ms: đang chạy nhiều dự án thì giao diện
// chỉ phải vẽ lại vài chục lần/giây thay vì mỗi lần đổi tiến trình.
const pendingProjectBroadcasts = new Map();
let projectBroadcastTimer = 0;
function broadcastProjectSoon(p) {
  if (!p?.id) return;
  pendingProjectBroadcasts.set(p.id, p);
  if (projectBroadcastTimer) return;
  projectBroadcastTimer = setTimeout(() => {
    projectBroadcastTimer = 0;
    const items = [...pendingProjectBroadcasts.values()];
    pendingProjectBroadcasts.clear();
    for (const proj of items) broadcast('project', proj);
  }, 100);
  projectBroadcastTimer.unref?.();
}
// Dự án đã bị xóa thì không được ghi lại (job nền có thể còn cầm bản cũ trong RAM).
function pushProject(p) {
  if (!p || canceledProjects.has(p.id)) return;
  store.save(p); broadcastProjectSoon(p);
}

// ---------- cấu hình ----------
app.get('/api/config', (req, res) => {
  const c = { ...cfg.get() };
  delete c.geminiKey; delete c.geminiModel;
  // fixedOutputRoot: máy này khóa cứng thư mục ảnh; outputRootChosen=false → giao diện nhắc chọn thư mục.
  res.json({
    ...c,
    defaultOutputRoot: cfg.fixedOutputRoot || cfg.defaultOutputRoot,
    fixedOutputRoot: cfg.fixedOutputRoot || '',
    outputRootChosen: cfg.hasSavedOutputRoot(),
    flowBrowsers: flow.listBrowsers ? flow.listBrowsers() : [],
  });
});
app.post('/api/config', (req, res) => {
  const patch = {};
  for (const k of ['chromePath']) if (typeof req.body[k] === 'string') patch[k] = req.body[k].trim();
  // Thư mục lưu ảnh: chuẩn hóa và thử tạo luôn, báo lỗi rõ nếu ổ/nhánh không ghi được.
  if (typeof req.body.outputRoot === 'string' && req.body.outputRoot.trim()) {
    const dir = path.resolve(req.body.outputRoot.trim());
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { return res.status(400).json({ error: `Không tạo được thư mục lưu ảnh: ${dir}` }); }
    patch.outputRoot = dir;
  }
  if (typeof req.body.hqIntermediate === 'boolean') patch.hqIntermediate = req.body.hqIntermediate;
  if (typeof req.body.fastMode === 'boolean') patch.fastMode = req.body.fastMode;
  if (typeof req.body.autoCleanOldInstallers === 'boolean') patch.autoCleanOldInstallers = req.body.autoCleanOldInstallers;
  if (typeof req.body.removeLogoEnabled === 'boolean') patch.removeLogoEnabled = req.body.removeLogoEnabled;
  if (['firefly', 'local'].includes(req.body.logoEngine)) patch.logoEngine = req.body.logoEngine;
  if (req.body.logoBrushSize !== undefined) patch.logoBrushSize = Math.min(128, Math.max(5, Math.round(Number(req.body.logoBrushSize) || 16)));
  if (typeof req.body.fireflyHomeUrl === 'string' && req.body.fireflyHomeUrl.trim()) patch.fireflyHomeUrl = req.body.fireflyHomeUrl.trim();
  if (typeof req.body.telegramBotToken === 'string') patch.telegramBotToken = req.body.telegramBotToken.trim();
  if (typeof req.body.telegramChatId === 'string') patch.telegramChatId = req.body.telegramChatId.trim();
  if (typeof req.body.telegramAutoSend === 'boolean') patch.telegramAutoSend = req.body.telegramAutoSend;
  if (typeof req.body.autoDeleteSentProjects === 'boolean') patch.autoDeleteSentProjects = req.body.autoDeleteSentProjects;
  if (['chrome', 'brave', 'coccoc'].includes(req.body.flowBrowser)) patch.flowBrowser = req.body.flowBrowser;
  // Model Flow: lưu theo tên; danh sách model dùng cho ô chọn ở Bước 3.
  if (typeof req.body.flowModel === 'string' && req.body.flowModel.trim()) {
    patch.flowModel = req.body.flowModel.replace(/\s+/g, ' ').trim().slice(0, 60);
  }
  const modelList = (v) => [...new Set((Array.isArray(v) ? v : [])
    .map((x) => String(x || '').replace(/\s+/g, ' ').trim())
    .filter((x) => x && x.length <= 60))].slice(0, 40);
  if (Array.isArray(req.body.flowModels)) patch.flowModels = modelList(req.body.flowModels);
  if (Array.isArray(req.body.flowDetectedModels)) patch.flowDetectedModels = modelList(req.body.flowDetectedModels);
  if (req.body.logoRemoveMask && typeof req.body.logoRemoveMask === 'object') {
    const m = req.body.logoRemoveMask;
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
    const cur = cfg.get().logoRemoveMask || {};
    patch.logoRemoveMask = {
      // Tọa độ chốt: tâm (93%, 96%) = trái 2%, xuống 4% từ (95%, 92%).
      xPct: Math.min(100, Math.max(0, num(m.xPct, cur.xPct ?? 89.940))),
      yPct: Math.min(100, Math.max(0, num(m.yPct, cur.yPct ?? 94.352))),
      wPct: Math.min(100, Math.max(0.1, num(m.wPct, cur.wPct ?? 6.12))),
      hPct: Math.min(100, Math.max(0.1, num(m.hPct, cur.hPct ?? 3.343))),
    };
  }
  if (Number.isInteger(req.body.maxChromeTabs)) patch.maxChromeTabs = Math.min(32, Math.max(4, req.body.maxChromeTabs));
  if (Number.isInteger(req.body.maxParallelRuns)) patch.maxParallelRuns = Math.min(4, Math.max(1, req.body.maxParallelRuns));
  if (Number.isInteger(req.body.concurrent2k)) patch.concurrent2k = Math.min(16, Math.max(1, req.body.concurrent2k));
  const logoJustEnabled = patch.removeLogoEnabled === true && !cfg.get().removeLogoEnabled;
  const engineChanged = patch.logoEngine !== undefined && patch.logoEngine !== cfg.get().logoEngine && patch.removeLogoEnabled !== true && cfg.get().removeLogoEnabled;
  cfg.set(patch);
  // Tăng hạn mức lượt chạy Flow cùng lúc thì đánh thức hàng đợi ngay (không phải chờ lượt đang chạy xong).
  if (patch.maxParallelRuns !== undefined) pump();
  res.json({ ok: true });
  if (logoJustEnabled || engineChanged) {
    for (const meta of store.list()) queueLogoRemovalForEngine(meta.id).catch((e) => appendLog('logo remove enable queue err: ' + (e?.message || e)));
  }
});

app.get('/api/templates', (req, res) => res.json(store.templates()));
app.post('/api/templates', (req, res) => { store.saveTemplates({ ...store.templates(), ...req.body }); res.json({ ok: true }); });

// Mở thư mục lưu ảnh 2K trong Windows Explorer (nút cạnh ô đường dẫn ở Cài đặt).
app.post('/api/output/open', (req, res) => {
  const dir = (typeof req.body?.dir === 'string' && req.body.dir.trim() && !cfg.fixedOutputRoot)
    ? path.resolve(req.body.dir.trim())
    : cfg.get().outputRoot;
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  require('child_process').spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
  res.json({ ok: true });
});

// ---------- Flow ----------
const loginPending = new Set(); // các slot đang chờ người dùng đăng nhập Google xong
function slotUiState(s, st) {
  if (s.reserved || s.purging) return 'preparing';
  if (flowSlots.needsLogin(s.id)) return 'login';
  // Cứ dự án còn sở hữu trình duyệt (kể cả lúc dừng chờ người dùng chọn, tạm dừng hay lỗi chờ xử lý)
  // thì vẫn hiện "Đang chạy <dự án>" cho tới khi nhả trình duyệt (xóa thường) hoặc dọn sau Telegram.
  if (s.ownerProjectId) return 'running';
  return 'ready';
}
app.get('/api/flow/status', async (req, res) => {
  const visible = flowSlots.slotsForStatus();
  const metas = store.list();
  const states = await Promise.all(visible.map(async (s) => {
    const st = await flow.status(s.id).catch(() => ({ browser: false, loggedIn: false }));
    // Vừa đăng nhập xong thì tự thu nhỏ cửa sổ trình duyệt của slot đó: từ đây tool chạy ngầm.
    // Không đánh dấu đã đăng nhập khi slot đang dọn hồ sơ cũ (trình duyệt cũ sắp bị xóa).
    const preparing = !!(s.reserved || s.purging);
    if (st.loggedIn && !preparing) {
      if (loginPending.has(s.id)) {
        loginPending.delete(s.id);
        setTimeout(() => { flowSlots.endHold(s.id); flow.hide(s.id); }, s.id === 0 ? 3000 : 1500);
      }
      if (flowSlots.needsLogin(s.id)) flowSlots.markNeedsLogin(s.id, false);
    } else if (st.browser && !st.loggedIn && !preparing) {
      // Trình duyệt đang mở mà không còn phiên Flow (logout / hết hạn): bắt buộc đăng nhập lại trước khi chạy.
      if (!flowSlots.needsLogin(s.id)) flowSlots.markNeedsLogin(s.id, true);
    }
    const ownerMeta = s.ownerProjectId ? metas.find((m) => m.id === s.ownerProjectId) : null;
    return {
      id: s.id,
      active: s.id < flowSlots.enabledCount(),
      ownerProjectId: s.ownerProjectId || null,
      projectName: ownerMeta ? ownerMeta.name : '',
      state: slotUiState(s, st),
      needsLogin: flowSlots.needsLogin(s.id),
      browser: !!st.browser,
      loggedIn: !!st.loggedIn,
      onLogin: !!st.onLogin,
      browserType: st.browserType || cfg.get().flowBrowser || 'chrome',
      browserLabel: st.browserLabel || flow.browserLabel || 'Google Chrome',
      activeTasks: s.activeTasks || 0,
    };
  }));
  const primary = states.find((x) => x.id === 0) || { browser: false, loggedIn: false, onLogin: false, browserType: cfg.get().flowBrowser || 'chrome', browserLabel: 'Google Chrome' };
  const st = { browser: primary.browser, loggedIn: primary.loggedIn, onLogin: primary.onLogin, browserType: primary.browserType, browserLabel: primary.browserLabel };
  res.json({ ...st, slots: states, paused, queued: queue.length, auto: autoOn, interrupted: interruptedCount, fireflyQuotaPaused: !!logoRemovePausedQuota,
    fireflyDaily: cfg.fireflyDailyFree(),
    fireflyStatus: await firefly.status(),
    logoQueue: { active: logoRemoveActiveKey, waiting: logoRemoveQueue.length, pausedQuota: !!logoRemovePausedQuota },
    localLogo: { model: localLogo.modelStatus(), active: localLogoActive.size, queued: localLogoQueue.length } });
});
app.post('/api/auto', (req, res) => { setAuto(!!req.body.on); if (autoOn) resumeAuto(); res.json({ auto: autoOn }); });
app.post('/api/flow/resume', (req, res) => { setPaused(null); pump(); resumePendingSharpUpgrades(); res.json({ ok: true }); });
// Kết nối trình duyệt Flow đã chọn trong Cài đặt (Chrome/Brave/Cốc Cốc): đổi trình duyệt là đóng hẳn cái cũ.
app.post('/api/flow/browser', async (req, res) => {
  try {
    const type = String(req.body?.type || '');
    const found = (flow.listBrowsers ? flow.listBrowsers() : []).find((b) => b.id === type);
    if (!found) return res.status(400).json({ error: 'Trình duyệt không hợp lệ.' });
    if (!found.installed) return res.status(400).json({ error: `Chưa tìm thấy ${found.label} trên máy này. Hãy cài trình duyệt đó rồi thử lại.` });
    let busy = queue.length > 0;
    if (!busy) {
      for (const meta of store.list()) {
        const p = store.load(meta.id);
        if (p && projectHasFlowWork(p)) { busy = true; break; }
      }
    }
    if (busy) return res.status(400).json({ error: 'Đang có lượt Flow chạy. Đợi chạy xong rồi mới đổi trình duyệt.' });
    const st = await flow.connectBrowser(type);
    res.json({ ok: true, browser: type, label: found.label, ...st });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Đọc danh sách model hiện có trên Flow để báo model mới (nút "Kiểm tra model mới" ở Bước 3).
app.post('/api/flow/probe-models', async (req, res) => {
  try { res.json(await flow.probeModels()); } catch (e) { res.status(400).json({ error: e.message }); }
});
// Hủy các lượt đang chờ: bỏ khỏi hàng đợi VÀ xóa luôn các lượt chờ / lượt lỗi chưa có ảnh khỏi danh sách (về lại trạng thái ban đầu).
// Lượt đã có ảnh thì giữ nguyên.
app.post('/api/flow/clear-queue', async (req, res) => {
  try {
    const n = queue.length;
    queue.length = 0;
    await writeLock.run(() => {
      for (const p of store.list()) {
        const full = store.load(p.id); if (!full) continue; let ch = false;
        const clean = (st) => { const k = st.runs.length; st.runs = st.runs.filter((r) => !((r.status === 'queued' || r.status === 'error') && !(r.images || []).length)); if (st.runs.length !== k) ch = true; };
        clean(full.s1); clean(full.s2); for (const sc of full.s3.scenes) clean(sc);
        if (ch) pushProject(full);
      }
    });
    res.json({ cleared: n });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Xóa 1 lượt lỗi chưa có ảnh (nút × ở dòng lỗi)
app.delete('/api/projects/:id/runs/:rid', async (req, res) => {
  try {
    const ch = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return null;
      let changed = false;
      const clean = (st) => { const k = st.runs.length; st.runs = st.runs.filter((r) => !(r.id === req.params.rid && r.status === 'error' && !(r.images || []).length)); if (st.runs.length !== k) changed = true; };
      clean(p.s1); clean(p.s2); for (const sc of p.s3.scenes) clean(sc);
      if (changed) pushProject(p);
      return changed;
    });
    if (ch === null) return res.sendStatus(404);
    res.json({ ok: ch });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/flow/open', async (req, res) => {
  try {
    const n = flowSlots.enabledCount();
    const slot = Number.isInteger(req.body?.slot) ? Math.min(n - 1, Math.max(0, req.body.slot)) : 0;
    const slotInfo = flowSlots.slotsForStatus().find((s) => s.id === slot);
    if (slotInfo && (slotInfo.reserved || slotInfo.purging)) return res.status(409).json({ error: 'Trình duyệt này đang được dọn hồ sơ cũ, đợi một chút rồi thử lại.' });
    await flow.open(slot);
    const st = await flow.status(slot).catch(() => ({ loggedIn: false }));
    const wasWaitingLogin = loginPending.has(slot) || (slotInfo ? flowSlots.needsLogin(slot) : false);
    if (st.loggedIn) {
      flowSlots.markNeedsLogin(slot, false);
      // Chỉ khi vừa hoàn tất đăng nhập mới hết giữ cửa sổ; còn mở xem bình thường thì giữ
      // cửa sổ mở một lúc (hold) để người dùng kịp xem, không tự đóng ngay sau 30 giây.
      if (wasWaitingLogin) { loginPending.delete(slot); flowSlots.endHold(slot); }
    }
    else {
      loginPending.add(slot);
      if (!slotInfo || (!slotInfo.reserved && !slotInfo.purging)) flowSlots.markNeedsLogin(slot, true);
    }
    res.json({ ...st, slot, slots: flowSlots.slotsForStatus().map((s) => ({ id: s.id, ownerProjectId: s.ownerProjectId || null, needsLogin: flowSlots.needsLogin(s.id) })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/firefly/status', async (req, res) => {
  try { res.json(await firefly.status()); } catch (e) { res.status(500).json({ error: e.message }); }
});
// Bấm “Kết nối Firefly”: đọc trực tiếp trang Firefly để biết Gmail này hôm nay hết lượt free chưa.
// Chỉ đọc DOM, không tạo ảnh / không tốn lượt.
app.post('/api/firefly/check-quota', async (req, res) => {
  try { res.json(await firefly.checkQuota()); } catch (e) { res.status(500).json({ error: e.message }); }
});
// Ảnh vừa tạo (giữ trong RAM) để hiện vào khung “Ảnh đã xóa logo” TRƯỚC khi người dùng bấm Chọn.
app.get('/api/firefly/prepared', (req, res) => {
  const img = firefly.preparedImage(String(req.query.projectId || ''), String(req.query.sceneId || ''));
  const buf = img?.buffer?.length ? img.buffer : (img?.file && fs.existsSync(img.file) ? fs.readFileSync(img.file) : null);
  if (!buf?.length) return res.status(404).json({ error: 'Ảnh xem trước đã hết. Bấm “Làm lại” để tạo lại ảnh này.' });
  res.set('Cache-Control', 'no-store');
  res.type((img.ext || '.png').replace('.', '').replace(/^jpg$/, 'jpeg')).send(buf);
});
app.post('/api/firefly/open', async (req, res) => {
  try { res.json(await firefly.open()); } catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/firefly/reveal', async (req, res) => {
  try { await firefly.reveal(); res.json({ ok: true }); } catch (e) { res.status(500).json({ error: e.message }); }
});
// Gập cửa sổ Firefly về nền ngay khi bắt đầu chạy: không để Chrome nổi lên che app.
app.post('/api/firefly/background', async (req, res) => {
  try { res.json(await firefly.background()); } catch (e) { res.status(500).json({ error: e.message }); }
});
// Xem trước Firefly trên app: ảnh lỗi thì trả {ok:false} chứ không báo lỗi lên giao diện.
app.get('/api/firefly/preview', async (req, res) => {
  try {
    const out = await firefly.preview({ projectId: String(req.query.projectId || ''), sceneId: String(req.query.sceneId || '') });
    res.json(out?.ok ? out : { ok: false });
  } catch (_) { res.json({ ok: false }); }
});

// ---------- Xóa logo Local: cửa sổ Chrome riêng + trạng thái cho trang local ----------
app.get('/api/local-logo/state', (req, res) => {
  const projectId = String(req.query.projectId || '');
  const p = projectId ? store.load(projectId) : null;
  if (!p) return res.status(404).json({ error: 'Không tìm thấy dự án.' });
  const scenes = (p.s3?.scenes || []).slice().sort((a, b) => sceneNo(p, a.id) - sceneNo(p, b.id)).map((s, i) => {
    const lr = s.logoRemoval || {};
    const t = encodeURIComponent(lr.updatedAt || 0);
    const prepared = lr.prepared && ['waiting_ok', 'approved'].includes(lr.status)
      ? `/api/local-logo/prepared?projectId=${encodeURIComponent(p.id)}&sceneId=${encodeURIComponent(s.id)}&t=${t}` : '';
    const clean = lr.status === 'approved' && lr.cleanFile
      ? `/files/saved/${encodeURIComponent(p.id)}/${encodeURIComponent(s.id)}?clean=1&t=${t}` : '';
    return {
      id: s.id, no: +(s.order || i + 1), label: s.label || `Cảnh ${i + 1}`,
      status: lr.status || 'queued', note: lr.note || '', error: lr.error || '',
      preview: prepared, clean, src: `/files/saved/${encodeURIComponent(p.id)}/${encodeURIComponent(s.id)}`,
      updatedAt: lr.updatedAt || 0,
    };
  });
  res.set('Cache-Control', 'no-store');
  res.json({
    project: { id: p.id, name: p.name },
    model: localLogo.modelStatus(),
    engine: logoEngine(), enabled: logoRemovalEnabled(),
    active: [...localLogoActive.values()], queued: localLogoQueue.length, scenes,
  });
});
app.get('/api/local-logo/prepared', (req, res) => {
  const img = localLogo.preparedImage(String(req.query.projectId || ''), String(req.query.sceneId || ''));
  const buf = img?.buffer?.length ? img.buffer : (img?.file && fs.existsSync(img.file) ? fs.readFileSync(img.file) : null);
  if (!buf?.length) return res.status(404).json({ error: 'Ảnh xem trước đã hết. Bấm “Làm lại” để tạo lại ảnh này.' });
  res.set('Cache-Control', 'no-store');
  res.type((img.ext || '.png').replace('.', '').replace(/^jpg$/, 'jpeg')).send(buf);
});
app.get('/api/local-logo/preview', async (req, res) => {
  try {
    const out = await localLogo.previewFrame(String(req.query.projectId || ''));
    res.json(out?.ok ? out : { ok: false });
  } catch (_) { res.json({ ok: false }); }
});
app.post('/api/local-logo/open', async (req, res) => {
  try { res.json(await localLogo.openWindow(String(req.body?.projectId || ''))); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

// Mở Flow ở đúng dự án đang gặp lỗi (body: { url } hoặc { projectId, stage, sceneId })
app.post('/api/flow/reveal', async (req, res) => {
  try {
    let url = req.body.url;
    if (!url && req.body.projectId) {
      const p = store.load(req.body.projectId);
      const st = p && stageState(p, req.body.stage, req.body.sceneId);
      const latestRun = st?.runs?.find((r) => r.flowUrl);
      url = (latestRun && latestRun.flowUrl) || st?.flowUrl || null;
    }
    if (url && !/^https:\/\/flow\.google\.com\//.test(url)) return res.status(400).json({ error: 'Địa chỉ không hợp lệ.' });
    const owner = req.body.projectId ? flowSlots.slotIdOfProject(req.body.projectId) : null;
    const slot = owner !== null ? owner : (Number.isInteger(req.body.slot) ? req.body.slot : 0);
    await flow.reveal(url, slot); res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Ngắt kết nối: xóa hàng đợi đang chờ + đóng toàn bộ cửa sổ Chrome của tool.
// Lượt đang chạy sẽ tự ngắt (mất kết nối Chrome); không tạo ảnh nữa.
app.post('/api/flow/close', async (req, res) => {
  try {
    // Xóa các lượt đang chờ trong hàng đợi (không tạo ảnh nữa)
    queue.length = 0;
    await writeLock.run(() => {
      for (const p of store.list()) {
        const full = store.load(p.id); if (!full) continue; let ch = false;
        const clean = (st) => { const k = st.runs.length; st.runs = dropQueuedRuns(st.runs); if (st.runs.length !== k) ch = true; };
        clean(full.s1); clean(full.s2); for (const sc of full.s3.scenes) clean(sc);
        if (ch) pushProject(full);
      }
    });
    await Promise.allSettled([flow.close(), firefly.closeAll(), localLogo.closeAll()]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Chỉ sao lưu dữ liệu thật. chrome-profile / chrome-firefly-profile bị Chrome khoá (EBUSY) nên KHÔNG đụng vào; logs/backups cũng bỏ qua.
const BACKUP_ENTRIES = ['projects', 'koc', 'config.json', 'templates.json', 'auto.json', 'paused.json'];

// Đếm số file + tổng byte của một mục (file đơn hoặc thư mục, đệ quy) để ghi vào manifest.
async function backupEntryStats(target) {
  const fsp = fs.promises;
  let files = 0;
  let bytes = 0;
  const top = await fsp.stat(target);
  if (top.isFile()) return { files: 1, bytes: top.size };
  if (!top.isDirectory()) return { files, bytes };
  const stack = [target];
  while (stack.length) {
    const cur = stack.pop();
    for (const ent of await fsp.readdir(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile()) {
        files++;
        try { bytes += (await fsp.stat(full)).size; } catch (_) {}
      }
    }
  }
  return { files, bytes };
}

async function doBackup() {
  const fsp = fs.promises;
  // Chốt các project.json đang chờ ghi (bộ đệm 120ms) để bản sao lưu là mới nhất.
  try { store.flushAll(); } catch (_) {}
  const backupRoot = path.join(cfg.dataDir, 'backups');
  await fsp.mkdir(backupRoot, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  let dest = path.join(backupRoot, stamp);
  for (let i = 2; fs.existsSync(dest); i++) dest = path.join(backupRoot, `${stamp}-${i}`);
  const tmp = path.join(backupRoot, `.tmp-${stamp}-${crypto.randomBytes(4).toString('hex')}`);
  let ownsTmp = false;
  try {
    await fsp.mkdir(tmp);
    ownsTmp = true;
    const copied = [];
    let projectsEmpty = false;
    for (const name of BACKUP_ENTRIES) {
      const src = path.join(cfg.dataDir, name);
      let st;
      try { st = await fsp.stat(src); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      const target = path.join(tmp, name);
      if (st.isDirectory()) await fsp.cp(src, target, { recursive: true, force: true });
      else if (st.isFile()) await fsp.copyFile(src, target);
      else continue;
      copied.push(name);
    }
    // Dù chưa có project nào thì backup vẫn phải có thư mục projects (đánh dấu trong manifest).
    if (!copied.includes('projects')) {
      await fsp.mkdir(path.join(tmp, 'projects'), { recursive: true });
      projectsEmpty = true;
      copied.push('projects');
    }
    // Verify tối thiểu TRƯỚC khi rename: có projects/ và có config.json nếu nguồn có.
    const pStat = await fsp.stat(path.join(tmp, 'projects'));
    if (!pStat.isDirectory()) throw new Error('Backup không hợp lệ: thiếu thư mục projects.');
    if (copied.includes('config.json')) {
      const cStat = await fsp.stat(path.join(tmp, 'config.json'));
      if (!cStat.isFile()) throw new Error('Backup không hợp lệ: thiếu config.json.');
    }
    const entries = [];
    for (const name of copied) {
      const s = await backupEntryStats(path.join(tmp, name));
      const entry = { name, files: s.files, bytes: s.bytes, fileCount: s.files, totalBytes: s.bytes };
      if (name === 'projects' && projectsEmpty) entry.empty = true;
      entries.push(entry);
    }
    let pkg = {};
    try { pkg = require('./package.json'); } catch (_) {}
    const manifest = {
      createdAt: new Date().toISOString(),
      appVersion: pkg.version || '1.0.0',
      entries,
      includesChromeProfile: false,
    };
    if (projectsEmpty) manifest.projectsEmpty = true;
    await fsp.writeFile(path.join(tmp, 'manifest.json'), JSON.stringify(manifest, null, 2));
    // Đổi tên nguyên tử: backup chỉ "tồn tại" khi mọi thứ đã copy + verify xong.
    await fsp.rename(tmp, dest);
    ownsTmp = false;
    // Không để lỗi ghi config biến một backup đã hoàn tất thành lỗi 400.
    try { cfg.set({ lastBackupAt: Date.now() }); } catch (_) {}
    return { ok: true, path: dest, at: Date.now() };
  } catch (e) {
    if (ownsTmp) { try { await fsp.rm(tmp, { recursive: true, force: true }); } catch (_) {} }
    throw e;
  } finally {
    // Dọn backup cũ hơn 2 ngày; KHÔNG xoá thư mục .tmp-* (đang xử lý hoặc do lần trước bỏ lại).
    try {
      const cutoff = Date.now() - 2 * 24 * 60 * 60 * 1000;
      for (const name of await fsp.readdir(backupRoot)) {
        if (name.startsWith('.tmp-')) continue;
        const full = path.join(backupRoot, name);
        try {
          const st = await fsp.stat(full);
          if (st.isDirectory() && st.mtimeMs < cutoff) await fsp.rm(full, { recursive: true, force: true });
        } catch (_) {}
      }
    } catch (_) {}
  }
}
app.post('/api/backup', async (req, res) => {
  try {
    const out = await doBackup();
    res.json(out);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/backup/open', (req, res) => {
  const backupRoot = path.join(cfg.dataDir, 'backups');
  try { fs.mkdirSync(backupRoot, { recursive: true }); } catch (_) {}
  require('child_process').spawn('explorer.exe', [backupRoot], { detached: true, stdio: 'ignore' }).unref();
  res.json({ ok: true });
});
app.get('/api/backup/list', (req, res) => {
  try {
    const backupRoot = path.join(cfg.dataDir, 'backups');
    if (!fs.existsSync(backupRoot)) return res.json([]);
    const list = fs.readdirSync(backupRoot).map((name) => {
      const full = path.join(backupRoot, name);
      try { return { name, at: fs.statSync(full).mtimeMs }; } catch (_) { return null; }
    }).filter(Boolean).sort((a, b) => b.at - a.at);
    res.json(list);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/translate', async (req, res) => {
  try { res.json(await viToEn(req.body.text)); } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------- KOC ----------
app.get('/api/koc', (req, res) => res.json(store.listKoc()));
app.post('/api/koc', express.raw({ type: () => true, limit: '30mb' }), (req, res) => {
  const ext = imageExtFromBuffer(req.body);
  if (!ext) return res.status(400).json({ error: 'Chỉ nhận ảnh JPEG, PNG hoặc WebP.' });
  if (!imageDimensionsFromBuffer(req.body)) return res.status(400).json({ error: 'File ảnh không hợp lệ hoặc bị hỏng.' });
  res.json({ id: store.saveKoc(req.query.name || 'koc', req.body, ext) });
});
app.delete('/api/koc/:id', (req, res) => { store.removeKoc(req.params.id); res.json({ ok: true }); });

// ---------- dự án ----------
app.get('/api/projects', (req, res) => res.json(store.list()));
app.post('/api/projects', async (req, res) => {
  try {
    const p = await writeLock.run(() => {
      const raw = String(req.body?.name ?? '').trim();
      if (!raw) throw new Error('Vui lòng nhập tên sản phẩm.');
      if (store.nameExists(raw)) throw new Error(`Tên sản phẩm "${store.safeName(raw)}" đã tồn tại. Vui lòng đặt tên khác.`);
      if (store.sentProjectNameToday(raw)) throw new Error(`Hôm nay đã có dự án "${store.safeName(raw)}" gửi qua Telegram rồi. Hãy đặt tên dự án tiếp theo (ví dụ "dự án 2") để tránh nhầm lẫn.`);
      const created = store.createProject(raw);
      try { store.outputDirFor(created); } catch (_) {}
      return created;
    });
    res.json(p);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Thư mục kết quả của dự án nằm trong outputRoot. Chỉ xóa khi đường dẫn vẫn nằm trọn trong
// outputRoot (store.safeName đã chặn ../ nhưng vẫn kiểm tra lại trước khi rm -rf).
function projectOutputDir(p) {
  const root = path.resolve(cfg.get().outputRoot || '');
  const dir = path.resolve(root, store.outputFolderFor(p));
  const rel = path.relative(root, dir);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? dir : null;
}
function removeProjectOutput(p) {
  const dir = projectOutputDir(p);
  if (!dir) return null;
  try { fs.rmSync(dir, { recursive: true, force: true }); return fs.existsSync(dir) ? null : dir; }
  catch (e) { appendLog(`Không xóa được thư mục kết quả "${dir}": ${e.message}`); return null; }
}
// Xóa thư mục kết quả sau khi đã hủy việc/đóng tab: file có thể còn bị Windows giữ trong
// vài trăm ms, nên thử lại vài lần thay vì bỏ luôn khiến thư mục ảnh còn sót.
async function removeProjectOutputWithRetry(p, attempts = 6) {
  let dir = projectOutputDir(p);
  if (!dir) return null;
  for (let i = 0; i < attempts; i++) {
    const removed = removeProjectOutput(p);
    if (removed) return removed;
    await new Promise((r) => setTimeout(r, 150 * (i + 1)));
  }
  appendLog(`Không xóa được thư mục kết quả sau nhiều lần thử: "${dir}"`);
  return null;
}
// Hủy mọi việc + đóng mọi tab Chrome của dự án trước khi xóa, để không còn ai ghi vào output.
async function prepareProjectDeletion(projectId) {
  pendingProjectBroadcasts.delete(projectId);
  cancelProjectWork(projectId);
  await Promise.allSettled([
    flow.closeProjectTabs(projectId),
    firefly.closeProjectTabs(projectId),
  ]);
}

// Dọn dẹp _tam của TẤT CẢ dự án — PHẢI đứng trước /:id để không bị Express khớp nhầm
app.post('/api/projects/clean-all', async (req, res) => {
  try {
    const result = await writeLock.run(() => {
      const removed = [];
      const startLogo = [];
      const skipped = [];
      for (const meta of store.list()) {
        const p = store.load(meta.id); if (!p) continue;
        // Không dọn khi dự án còn chạy Flow / đang tải 2K: _tam có thể đang được ghi.
        // Việc Bước 4 của dự án khác (chờ Chọn ảnh) không được chặn dự án này.
        if (projectHasFlowWork(p)) { skipped.push(p.name); continue; }
        // Chưa lưu xong toàn bộ ảnh Bước 3 thì không tải/dọn và KHÔNG sang Bước 4.
        if (!allStep3Saved(p)) continue;
        const outDir = projectOutputDir(p);
        if (!outDir) { skipped.push(p.name); continue; }
        const tam = path.join(outDir, '_tam');
        const hadTam = fs.existsSync(tam);
        if (hadTam) fs.rmSync(tam, { recursive: true, force: true });
        removeStaleTemp(outDir);
        removeStaleTemp(path.join(outDir, LOGO_OUTPUT_DIRNAME));
        // Mốc "đã tải hết ảnh về": Bước 4 chỉ được phép bắt đầu từ đây.
        p.cleaned = Date.now();
        // Bước 3 vừa xong hành động cuối: mở và tự chuyển giao diện sang Bước 4 nối tiếp.
        p.maxStage = Math.max(p.maxStage || p.stage || 1, 4);
        p.stage = 4;
        p.autoGo = { to: 4, at: Date.now() };
        if (ensureLogoRemovalState(p)) startLogo.push(p.id);
        store.save(p);
        broadcastProjectSoon(p);
        // Dự án đã sẵn sàng Bước 4 dù không có thư mục _tam để xóa — phải đếm để giao diện
        // báo đúng “đã dọn dẹp N dự án” thay vì “0 dự án”.
        removed.push(meta.id);
      }
      return { ok: true, cleaned: removed.length, skipped, startLogo };
    });
    for (const id of result.startLogo || []) queueLogoRemovalForEngine(id).catch((e) => appendLog('logo remove queue err: ' + (e?.message || e)));
    res.json(result);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Chỉ việc Flow/2K (Bước 1–3) mới chặn dọn dẹp/xóa. Ảnh Bước 4 đang chờ bấm Chọn KHÔNG chặn
// dự án khác bấm “Tải hết ảnh về & Dọn dẹp”.
function projectHasFlowWork(p) {
  return store.hasFlowWork(p) || busyProjects.has(p.id) || queue.some((job) => job.projectId === p.id);
}
function projectHasActiveWork(p) {
  return projectHasFlowWork(p) || store.hasActiveWork(p)
    || logoRemoveQueue.some((job) => job.projectId === p.id)
    || localLogoQueue.some((job) => job.projectId === p.id)
    || [...localLogoActive.values()].some((job) => job.projectId === p.id)
    || (!!logoRemoveActiveKey && logoRemoveActiveKey.startsWith(p.id + ':'));
}
// File tạm còn sót do lần lưu 2K bị gián đoạn (mất điện, tắt app…) — chỉ xóa khi dự án đang rảnh.
function removeStaleTemp(dir) {
  try {
    for (const f of fs.readdirSync(dir)) {
      if (/\.(pending|part)-|\.part$/i.test(f)) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch (_) {}
}
app.post('/api/projects/bulk-delete', async (req, res) => {
  try {
    const allProjects = store.list();
    const ids = req.body.all === true
      ? allProjects.map((p) => p.id)
      : [...new Set(Array.isArray(req.body.ids) ? req.body.ids.filter((id) => typeof id === 'string') : [])];
    if (!ids.length) return res.status(400).json({ error: 'Chưa có dự án nào được chọn để xóa.' });
    const projects = ids.map((id) => store.load(id)).filter(Boolean);
    if (!projects.length) return res.status(404).json({ error: 'Các dự án này không còn tồn tại. Hãy tải lại danh sách.' });

    // Xóa LUÔN, kể cả khi dự án đang chạy/tải 2K: hủy việc và đóng tab của nó trước.
    await Promise.allSettled(projects.map((p) => prepareProjectDeletion(p.id)));
    const outputDirs = (await Promise.all(projects.map((p) => removeProjectOutputWithRetry(p)))).filter(Boolean);
    const deleted = await writeLock.run(() => {
      const done = [];
      for (const p of projects) { store.remove(p.id); done.push(p.id); }
      return done;
    });
    res.json({ deleted, outputDirs });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.get('/api/projects/delete-capabilities', (req, res) => res.json({ safeDelete: true }));
app.get('/api/projects/:id', (req, res) => {
  const p = store.load(req.params.id);
  p ? res.json(p) : res.sendStatus(404);
});
app.delete('/api/projects/:id', async (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  try {
    const id = req.params.id;
    const p = store.load(id);
    if (!p) return res.sendStatus(404);
    // Xóa LUÔN, kể cả khi dự án đang chạy/tải 2K: hủy việc, đóng tab rồi xóa file.
    await prepareProjectDeletion(id);
    const outputDir = await removeProjectOutputWithRetry(p);
    await writeLock.run(() => { store.remove(id); });
    res.json({ ok: true, outputRemoved: !!outputDir });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// tải ảnh lên dự án (ảnh đã cắt sẵn từ giao diện)
app.post('/api/projects/:id/assets', express.raw({ type: () => true, limit: '40mb' }), (req, res) => {
  if (!store.load(req.params.id)) return res.sendStatus(404);
  const ext = imageExtFromBuffer(req.body);
  if (!ext) return res.status(400).json({ error: 'Chỉ nhận ảnh JPEG, PNG hoặc WebP. Hãy chuyển ảnh sang một trong các định dạng này.' });
  if (!imageDimensionsFromBuffer(req.body)) return res.status(400).json({ error: 'File ảnh không hợp lệ hoặc bị hỏng.' });
  res.json({ file: store.saveAsset(req.params.id, req.body, ext) });
});

// cập nhật một phần: tên, bước, prompt, danh sách ảnh đầu vào...
app.patch('/api/projects/:id', async (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id);
      if (!p) return { code: 404 };
      const b = req.body;
      let contentChanged = false;
      if (typeof b.name === 'string') {
        const raw = b.name.trim();
        if (!raw) return { code: 400, error: 'Vui lòng nhập tên sản phẩm.' };
        if (store.nameExists(raw, p.id)) return { code: 400, error: `Tên sản phẩm "${store.safeName(raw)}" đã tồn tại. Vui lòng đặt tên khác.` };
        const newName = store.safeName(raw);
        if (newName !== p.name && store.sentProjectNameToday(raw)) return { code: 400, error: `Hôm nay đã có dự án "${newName}" gửi qua Telegram rồi. Hãy đặt tên dự án tiếp theo (ví dụ "dự án 2") để tránh nhầm lẫn.` };
        if (newName !== p.name) {
          if (store.hasActiveWork(p)) return { code: 400, error: 'Dự án đang có lượt chạy. Đợi chạy xong rồi đổi tên để thư mục ảnh được chuyển theo tên mới.' };
          let moved;
          try { moved = store.moveProjectOutputFolder(p, raw); }
          catch (e) { return { code: 400, error: `Không chuyển được thư mục ảnh 2K theo tên mới: ${e.message}` }; }
          p.outputFolder = moved.folder;
        } else if (!p.outputFolder) p.outputFolder = store.outputFolderFor(p);
        p.name = newName;
      }
      if (b.stage === 4) {
        // Bước 4 là bước thật, nối ngay sau Bước 3 nhưng chỉ mở sau khi đã tải/dọn xong.
        if (!step3ReadyForLogo(p)) return { code: 400, error: 'Hoàn tất Bước 3: chọn & lưu hết ảnh 2K rồi bấm “Tải hết ảnh về & Dọn dẹp” xong rồi mới sang Bước 4.' };
        p.maxStage = Math.max(p.maxStage || p.stage || 1, 4);
        p.stage = 4;
      } else if ([1, 2, 3].includes(b.stage)) {
        const max = p.maxStage || p.stage || 1;
        if (b.stage > max && ((b.stage === 2 && !p.s1.approved) || (b.stage === 3 && !p.s2.approved))) {
          return { code: 400, error: `Hoàn tất bước ${b.stage - 1} (chọn 1 ảnh) rồi mới sang bước ${b.stage}.` };
        }
        if (b.stage > max) {
          const prev = b.stage === 2 ? p.s1 : b.stage === 3 ? p.s2 : null;
          if (prev?.hq?.status === 'loading') return { code: 400, error: 'Đang lấy bản 2K nét, đợi xong rồi sang bước tiếp.' };
          if (prev?.hq?.status === 'error') return { code: 400, error: 'Chưa lấy được bản 2K. Bấm “Thử lại” rồi mới sang bước tiếp.' };
        }
        p.stage = b.stage; p.maxStage = Math.max(max, b.stage);
      }
      if (b.s1) {
        const patch = pick(b.s1, ['inputs', 'promptVi', 'promptEn', 'enFrom', 'approved']);
        Object.assign(p.s1, patch);
        if ('inputs' in patch) contentChanged = true;
        if ('approved' in patch) syncApprovedHq(p, p.s1);
      }
      if (b.s2) {
        const patch = pick(b.s2, ['kocId', 'extras', 'promptVi', 'promptEn', 'enFrom', 'approved']);
        Object.assign(p.s2, patch);
        if ('extras' in patch) contentChanged = true;
        if ('approved' in patch) syncApprovedHq(p, p.s2);
      }
      if (b.s3) {
        const patch = pick(b.s3, ['promptVi', 'promptEn', 'enFrom', 'extras']);
        Object.assign(p.s3, patch);
        if ('extras' in patch) contentChanged = true;
      }
      if (b.social && typeof b.social === 'object') {
        p.social = p.social || { platform: 'instagram', url: '', done: false };
        if (typeof b.social.url === 'string') p.social.url = b.social.url;
        if (b.social.platform === 'tiktok' || b.social.platform === 'instagram') p.social.platform = b.social.platform;
        if ('done' in b.social) p.social.done = !!b.social.done;
        if ('videoMode' in b.social) p.social.videoMode = !!b.social.videoMode;
        if (typeof b.social.videoUrl === 'string') p.social.videoUrl = b.social.videoUrl;
        if (b.social.videoPlatform === 'tiktok' || b.social.videoPlatform === 'instagram') p.social.videoPlatform = b.social.videoPlatform;
      }
      if (contentChanged) delete p.cleaned; // có ảnh mới → thư mục _tam sẽ có dữ liệu mới
      pushProject(p);
      return { p };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json(out.p);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

// Ảnh đã chọn (kể cả ảnh vừa cắt lại) quyết định trạng thái 2K thực tế của bước 1/2.
function syncApprovedHq(p, st) {
  if (!st.approved) { st.hq = null; return; }
  const size = imageDimensions(store.assetPath(p.id, st.approved));
  if (is2kForReference(size)) { st.hq = { status: 'done', for: st.approved, manual: true }; return; }
  // Cắt từ bản 1K (hoặc ảnh nhỏ quá): báo rõ để chọn lại ảnh gốc, lấy 2K rồi cắt trên bản nét.
  if (autoOn && cfg.get().hqIntermediate !== false) {
    st.hq = {
      status: 'error', code: 'cropped', for: st.approved,
      error: `Ảnh đã chọn chỉ ${size ? size.width + '×' + size.height : 'không đọc được kích thước'}, chưa đạt chuẩn ảnh tham chiếu (cần cạnh dài ≥ 2048px và cạnh ngắn ≥ 512px). Hãy bấm “Chọn ảnh này” lại ở ảnh gốc bên dưới để tool lấy bản 2K, rồi cắt trên bản 2K.`,
    };
  } else {
    st.hq = null;
  }
}

// thêm / xóa cảnh ở bước 3
app.post('/api/projects/:id/scenes', async (req, res) => {
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id);
      if (!p) return { code: 404 };
      // Ảnh cảnh phải là file có thật trong dự án; thiếu/sai tên thì báo lỗi rõ ràng,
      // không tạo "cảnh ma" trỏ tới file không tồn tại (ảnh vỡ, chạy Flow bằng ảnh rỗng).
      const file = typeof req.body?.file === 'string' ? req.body.file.trim() : '';
      if (!file || file !== path.basename(file) || !fs.existsSync(store.assetPath(p.id, file))) {
        return { code: 400, error: 'Ảnh của cảnh không hợp lệ hoặc không còn tồn tại. Hãy tải lại ảnh và thử lại.' };
      }
      const maxOrder = p.s3.scenes.reduce((m, s) => Math.max(m, Number.isInteger(s.order) ? s.order : 0), 0);
      const order = Number.isInteger(p.s3.nextOrder) && p.s3.nextOrder > maxOrder ? p.s3.nextOrder : maxOrder + 1;
      p.s3.nextOrder = order + 1;
      const scene = { id: store.uid(4), order, file, label: `Cảnh ${order}`, runs: [], chosen: null, flowUrl: null };
      p.s3.scenes.push(scene);
      delete p.cleaned;
      pushProject(p);
      return { scene };
    });
    if (out.code) return res.status(out.code).json({ error: out.error || 'Không tạo được cảnh.' });
    res.json(out.scene);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.patch('/api/projects/:id/scenes/:sid', async (req, res) => {
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id);
      const s = p?.s3.scenes.find((x) => x.id === req.params.sid);
      if (!s) return { code: 404 };
      if (req.body.file !== undefined) {
        const file = typeof req.body.file === 'string' ? req.body.file.trim() : '';
        if (!file || file !== path.basename(file) || !fs.existsSync(store.assetPath(p.id, file))) {
          return { code: 400, error: 'Ảnh của cảnh không hợp lệ hoặc không còn tồn tại.' };
        }
        s.file = file; delete p.cleaned;
      }
      if (typeof req.body.label === 'string') s.label = req.body.label.slice(0, 40);
      pushProject(p);
      return { s };
    });
    if (out.code) return res.status(out.code).json({ error: out.error || 'Không lưu được cảnh.' });
    res.json(out.s);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Bật/tắt chọn nhiều ảnh cho 1 cảnh (Bước 3).
app.post('/api/projects/:id/scenes/:sid/multipick', async (req, res) => {
  if (rejectInvalidProjectId(req, res)) return;
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id);
      if (!p) return { code: 404 };
      const sc = (p.s3.scenes || []).find((s) => s.id === req.params.sid);
      if (!sc) return { code: 404, error: 'Không tìm thấy cảnh.' };
      sc.multiPick = !!req.body?.on;
      if (!Array.isArray(sc.chosens)) sc.chosens = [];
      // Khi tắt chọn nhiều, giữ lại 1 ảnh đã chọn (ưu tiên ảnh saved/đang lưu gần nhất).
      if (!sc.multiPick && sc.chosens.length > 1) {
        const keep = sc.chosens.find((c) => c.imageId === sc.chosen?.imageId) || sc.chosens[sc.chosens.length - 1];
        sc.chosens = keep ? [keep] : [];
        sc.chosen = keep || null;
        // bỏ dấu chosen trên các run không còn được chọn
        for (const r of sc.runs || []) { if (keep?.runId !== r.id) r.chosen = null; else r.chosen = keep.imageId; }
      }
      pushProject(p);
      return { p };
    });
    if (out.code) return res.status(out.code).json({ error: out.error || 'Không tìm thấy dự án.' });
    res.json(out.p);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Xóa TẤT CẢ cảnh thật của Bước 3 (nút "Xóa tất cảnh"): dừng việc đang chạy của mọi cảnh trước.
app.delete('/api/projects/:id/scenes', async (req, res) => {
  try {
    const projectId = req.params.id;
    const before = store.load(projectId);
    if (!before) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
    const scenes = before.s3?.scenes || [];
    for (const sc of scenes) {
      bumpStopSceneEpoch(projectId, 3, sc.id);
      cancelLogoScene(projectId, sc.id);
    }
    for (let i = queue.length - 1; i >= 0; i--) {
      const j = queue[i];
      if (j.projectId === projectId && j.stage === 3) queue.splice(i, 1);
    }
    const out = await writeLock.run(() => {
      const p = store.load(projectId);
      if (!p) return { code: 404 };
      const removed = (p.s3?.scenes || []).length;
      p.s3 = p.s3 || {};
      p.s3.scenes = [];
      p.s3.nextOrder = 1;
      delete p.cleaned;
      pushProject(p);
      return { ok: true, removed };
    });
    if (out.code) return res.status(404).json({ error: 'Dự án không còn tồn tại.' });
    for (const sc of scenes) {
      firefly.discardScene({ projectId, sceneId: sc.id }).catch(() => {});
      releaseLogoJob(projectId, sc.id);
    }
    res.json(out);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.delete('/api/projects/:id/scenes/:sid', async (req, res) => {
  try {
    const projectId = req.params.id;
    const sceneId = req.params.sid;
    // Luôn cho phép xóa cảnh (kể cả đang chạy/đang lấy 2K/lỗi): dừng và đóng tab cảnh đó trước.
    bumpStopSceneEpoch(projectId, 3, sceneId);
    for (let i = queue.length - 1; i >= 0; i--) {
      const j = queue[i];
      if (j.projectId === projectId && j.stage === 3 && j.sceneId === sceneId) queue.splice(i, 1);
    }
    cancelLogoScene(projectId, sceneId);
    const out = await writeLock.run(() => {
      const p = store.load(projectId);
      if (!p) return { code: 404 };
      const scene = (p.s3.scenes || []).find((s) => s.id === sceneId);
      if (!scene) return { code: 404 };
      for (const r of scene.runs || []) {
        if (!['queued', 'running'].includes(r.status)) continue;
        r.status = 'stopped'; r.error = ''; r.tiles = []; r.stoppedAt = Date.now();
        delete r.note;
      }
      if (scene.chosen?.status === 'saving') {
        scene.chosen.status = 'error';
        scene.chosen.code = 'STOPPED';
        scene.chosen.error = 'Đã dừng lưu ảnh 2K vì cảnh đã bị xóa.';
      }
      p.s3.scenes = p.s3.scenes.filter((s) => s.id !== sceneId);
      delete p.cleaned;
      pushProject(p);
      return { ok: true };
    });
    if (out.code) return res.status(out.code).json({ error: out.error || 'Không tìm thấy cảnh.' });
    firefly.discardScene({ projectId, sceneId }).catch(() => {});
    releaseLogoJob(projectId, sceneId);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------- chạy Flow ----------
// Mỗi bước (1, 2) và MỖI CẢNH ở bước 3 có dự án Flow riêng (st.flowUrl). Cảnh nào chưa có thì tool bấm "Dự án mới".
// body: { stage, sceneIds? }
function stageBusy(p, stage, sceneId) {
  const st = stageState(p, stage, sceneId);
  if (st && st.runs.some((r) => r.status === 'queued' || r.status === 'running')) return true;
  return queue.some((j) => j.projectId === p.id && j.stage === stage && (stage !== 3 || j.sceneId === sceneId));
}
app.post('/api/projects/:id/run', async (req, res) => {
  try {
    const stage = req.body.stage;
    if (![1, 2, 3].includes(stage)) return res.status(400).json({ error: 'Bước chạy không hợp lệ.' });
    if (paused) return res.status(409).json({ error: 'Tool đang tạm dừng vì Flow cảnh báo. Hãy bấm “Tiếp tục chạy” trước.' });
    const out = await writeLock.run(async () => {
      const p = store.load(req.params.id);
      if (!p) return { code: 404 };
      let targets;
      if (stage === 1 || stage === 2) targets = [null];
      else {
        targets = req.body.sceneIds?.length ? req.body.sceneIds : p.s3.scenes.map((s) => s.id);
        const missing = targets.filter((sid) => !p.s3.scenes.some((s) => s.id === sid));
        if (missing.length) return { code: 400, error: 'Một số cảnh không còn tồn tại. Hãy tải lại danh sách.' };
      }
      if (!targets.length) return { code: 400, error: 'Chưa có cảnh nào để chạy.' };
      const busy = targets.filter((sid) => stageBusy(p, stage, sid));
      if (busy.length) {
        const names = busy.map((sid) => (sid ? (p.s3.scenes.find((s) => s.id === sid)?.label || 'cảnh') : `bước ${stage}`));
        return { code: 409, error: `Đang có lượt chờ hoặc đang chạy: ${names.join(', ')}. Hãy đợi xong rồi chạy tiếp.` };
      }
      const jobs = [];
      // Tạo hết run trước; nếu một cảnh lỗi thì không lưu gì (tránh run "ma" trong danh sách).
      for (const sid of targets) jobs.push(await makeRun(p, stage, sid || undefined));
      pushProject(p);
      // Đưa vào hàng đợi ngay trong khoá để hai lần bấm "Chạy" liên tiếp không tạo lượt trùng.
      // “Chạy” = mở một dự án Flow MỚI + tab mới cho lượt này (ảnh cũ vẫn dùng đúng dự án của nó khi tải 2K).
      jobs.forEach((j) => { j.newProject = true; enqueue(j); });
      return { jobs };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json({ queued: out.jobs.length });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Chạy lại theo MỘT ảnh: tool tìm đúng ảnh đó trong Flow, bấm "Sử dụng lại câu lệnh", rồi bấm tạo.
// body: { stage, runId, imageId, sceneId? }
app.post('/api/projects/:id/rerun', async (req, res) => {
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id);
      if (!p) return { code: 404 };
      const { stage, runId, imageId, sceneId } = req.body;
      const st = stageState(p, stage, sceneId);
      if (!st) return { code: 400, error: 'Không tìm thấy bước hoặc cảnh cần làm lại.' };
      if (!runId || !imageId) return { code: 400, error: 'Thiếu thông tin ảnh cần làm lại (runId, imageId).' };
      const sourceRun = st.runs.find((r) => r.id === runId);
      const src = sourceRun?.images.find((i) => i.id === imageId);
      if (!src) return { code: 400, error: 'Không tìm thấy ảnh trong lượt chạy này. Hãy tải lại dự án và thử lại.' };
      if (!st.flowUrl && !sourceRun.flowUrl) return { code: 400, error: 'Ảnh này chưa có dự án Flow để chạy lại.' };
      const promptEn = String(sourceRun.promptEn || '').trim();
      if (!promptEn) return { code: 400, error: 'Lượt gốc không còn lưu prompt tiếng Anh. Tool dừng để tránh chạy lại bằng prompt khác.' };
      if (stageBusy(p, stage, sceneId)) return { code: 409, error: 'Bước này đang có lượt chờ hoặc đang chạy. Hãy đợi xong rồi làm lại.' };
      const run = { id: store.uid(4), status: 'queued', progress: 0, tiles: [], images: [], chosen: null, error: null, createdAt: Date.now(), rerunOf: imageId, promptEn };
      st.runs.unshift(run);
      pushProject(p);
      enqueue({ projectId: p.id, stage, sceneId, runId: run.id, files: [], promptEn, rerunRef: src.flowRef, flowUrl: sourceRun.flowUrl || st.flowUrl });
      return { ok: true };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json({ queued: 1 });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Tạo lượt mới cho một lượt lỗi; giữ lượt lỗi cũ để không mất ảnh đã tạo dở.
app.post('/api/projects/:id/retry-run', async (req, res) => {
  try {
    const out = await writeLock.run(async () => {
      const p = store.load(req.params.id);
      if (!p) return { code: 404 };
      const { stage, runId, sceneId } = req.body;
      const st = stageState(p, stage, sceneId);
      const failed = st?.runs.find((r) => r.id === runId);
      if (!failed || !['error', 'stopped'].includes(failed.status)) return { code: 400, error: 'Chỉ có thể thử lại một lượt đang ở trạng thái lỗi hoặc đã dừng.' };
      const retryPrompt = String(failed.promptEn || '').trim();
      if (!retryPrompt) return { code: 400, error: 'Lượt lỗi không còn lưu prompt gốc. Tool dừng để tránh thử lại bằng prompt khác.' };
      if (!failed.rerunOf && !Array.isArray(failed.inputHashes)) {
        return { code: 400, error: 'Lượt lỗi chưa lưu snapshot ảnh đầu vào. Tool dừng để tránh thử lại bằng ảnh khác.' };
      }
      if (paused) return { code: 409, error: 'Tool vẫn đang tạm dừng. Hãy kiểm tra Flow rồi bấm “Tiếp tục chạy” trước.' };
      if (st.runs.some((r) => r.status === 'queued' || r.status === 'running') || stageBusy(p, stage, sceneId)) {
        return { code: 409, error: 'Bước này đang có lượt chờ hoặc đang chạy.' };
      }
      let job;
      if (failed.rerunOf) {
        const sourceRun = st.runs.find((r) => r.images?.some((im) => im.id === failed.rerunOf));
        const source = st.runs.flatMap((r) => r.images).find((im) => im.id === failed.rerunOf);
        if (!source?.flowRef || (!st.flowUrl && !sourceRun?.flowUrl)) return { code: 400, error: 'Không tìm thấy ảnh tham chiếu của lượt chạy lại trong Flow.' };
        const retry = {
          id: store.uid(4), status: 'queued', progress: 0, tiles: [], images: [],
          chosen: null, error: null, createdAt: Date.now(), rerunOf: failed.rerunOf,
          retryOf: runId, promptEn: retryPrompt,
        };
        st.runs.unshift(retry);
        job = { projectId: p.id, stage, sceneId, runId: retry.id, files: [], promptEn: retryPrompt, rerunRef: source.flowRef, flowUrl: sourceRun?.flowUrl || st.flowUrl };
      } else {
        job = await makeRun(p, stage, sceneId);
        job.newProject = true; // thử lại lượt lỗi bằng dự án Flow mới
        const retry = st.runs.find((r) => r.id === job.runId);
        retry.promptEn = retryPrompt; job.promptEn = retryPrompt;
        retry.inputHashes = failed.inputHashes;
        job.inputSnapshot = failed.inputHashes;
        retry.retryOf = runId;
      }
      pushProject(p);
      enqueue(job);
      return { job };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json({ queued: 1, runId: out.job.runId });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Người dùng bấm "Dừng" ở Bước 1/2/3: hủy lượt đang chạy + lượt đang chờ của bước đó.
// Bước 3 gửi kèm sceneId thì chỉ dừng đúng cảnh đó, các cảnh khác vẫn chạy bình thường.
// Ảnh đã tạo xong vẫn giữ nguyên; lượt đã dừng bấm "Chạy lại lượt" được ngay.
app.post('/api/projects/:id/stop', async (req, res) => {
  try {
    const projectId = req.params.id;
    const stage = +req.body.stage;
    const sceneId = stage === 3 ? (req.body.sceneId || null) : null;
    if (![1, 2, 3].includes(stage)) return res.status(400).json({ error: 'Bước cần dừng không hợp lệ.' });
    if (sceneId) bumpStopSceneEpoch(projectId, stage, sceneId);
    else bumpStopEpoch(projectId, stage);
    const matchJob = (j) => j.projectId === projectId && j.stage === stage && (!sceneId || j.sceneId === sceneId);
    let dropped = 0;
    for (let i = queue.length - 1; i >= 0; i--) {
      if (matchJob(queue[i])) { queue.splice(i, 1); dropped++; }
    }
    const out = await writeLock.run(() => {
      const p = store.load(projectId);
      if (!p) return { code: 404 };
      let stopped = 0;
      const states = stage === 3 ? (sceneId ? p.s3.scenes.filter((s) => s.id === sceneId) : p.s3.scenes) : [stageState(p, stage)];
      for (const st of states) {
        if (!st) continue;
        for (const r of st.runs || []) {
          if (!['queued', 'running'].includes(r.status)) continue;
          r.status = 'stopped'; r.error = ''; r.tiles = []; r.stoppedAt = Date.now();
          delete r.note;
          stopped++;
        }
        if (stage !== 3 && st.hq?.status === 'loading') {
          st.hq = { status: 'error', code: 'STOPPED', for: st.hq.for, error: 'Đã dừng lấy bản 2K theo yêu cầu. Bấm "Tải 2K ngay" khi cần.' };
          stopped++;
        }
      }
      if (stage === 3) {
        for (const sc of states) {
          if (sc.chosen?.status !== 'saving') continue;
          sc.chosen.status = 'error';
          sc.chosen.code = 'STOPPED';
          sc.chosen.error = 'Đã dừng lưu ảnh 2K theo yêu cầu. Bấm "Tiếp tục chạy" để làm tiếp.';
          stopped++;
        }
      }
      if (stopped) pushProject(p);
      return { stopped, dropped };
    });
    if (out.code) return res.status(404).json({ error: 'Không tìm thấy dự án.' });
    res.json({ ok: true, stopped: out.stopped, dropped: out.dropped });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Người dùng bấm "Tiếp tục chạy" sau khi đã dừng: chạy lại ĐÚNG những việc đã dừng của bước đó
// (Bước 3 gửi kèm sceneId thì chỉ chạy lại các lượt đã dừng của cảnh đó).
app.post('/api/projects/:id/resume', async (req, res) => {
  try {
    const stage = +req.body.stage;
    const sceneId = stage === 3 ? (req.body.sceneId || null) : null;
    if (![1, 2, 3].includes(stage)) return res.status(400).json({ error: 'Bước cần chạy tiếp không hợp lệ.' });
    if (paused) return res.status(409).json({ error: 'Tool đang tạm dừng. Hãy kiểm tra Flow rồi bấm “Tiếp tục chạy” ở thanh trên trước.' });
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id);
      if (!p) return { code: 404 };
      const states = stage === 3 ? (sceneId ? p.s3.scenes.filter((s) => s.id === sceneId) : p.s3.scenes) : [stageState(p, stage)];
      const jobs = []; const saves = []; const upgrades = [];
      for (const st of states) {
        if (!st) continue;
        // runs xếp mới nhất trước: chỉ chạy tiếp lượt mới nhất đang dừng.
        // Lượt đã dừng cũ (sau đó đã có lượt mới) là lịch sử, không tự chạy lại.
        for (const r of st.runs || []) {
          if (r.status !== 'stopped') break;
          const promptEn = String(r.promptEn || '').trim();
          if (!promptEn) break;
          let rerunRef = null;
          if (r.rerunOf) {
            const source = st.runs.flatMap((x) => x.images).find((im) => im.id === r.rerunOf);
            if (!source?.flowRef) break;
            rerunRef = source.flowRef;
          } else if (!Array.isArray(r.inputHashes)) break;
          r.status = 'queued'; r.progress = 0; r.tiles = []; r.images = [];
          r.error = '';
          delete r.stoppedAt; delete r.note; delete r.errorCode;
          jobs.push({ projectId: p.id, stage, sceneId: stage === 3 ? st.id : null, runId: r.id, files: [], promptEn, inputSnapshot: r.inputHashes, rerunRef });
        }
        // Dừng lúc đang lấy bản 2K (Bước 1/2) → chạy lại đúng ảnh đó.
        if (stage !== 3 && st.hq?.status === 'error' && st.hq.code === 'STOPPED') {
          const file = st.hq.for || st.approved;
          const img = (st.runs || []).flatMap((r) => r.images || []).find((im) => im.file === file);
          if (img?.flowRef) { st.hq = { status: 'loading', for: img.file }; upgrades.push({ stage, img }); }
        }
        // Dừng lúc đang lưu ảnh 2K (Bước 3) → lưu lại đúng cảnh đó.
        if (stage === 3 && st.chosen?.status === 'error'
          && (st.chosen.code === 'STOPPED' || /^Đã dừng lưu ảnh 2K/.test(st.chosen.error || ''))) {
          const img = (st.runs || []).find((r) => r.id === st.chosen.runId)?.images.find((im) => im.id === st.chosen.imageId);
          if (img) {
            st.chosen.status = 'saving';
            delete st.chosen.error; delete st.chosen.code;
            saves.push({ sceneId: st.id, img });
          }
        }
      }
      if (jobs.length || saves.length || upgrades.length) pushProject(p);
      return { jobs, saves, upgrades };
    });
    if (out.code) return res.status(404).json({ error: 'Không tìm thấy dự án.' });
    for (const job of out.jobs) enqueue(job);
    for (const up of out.upgrades) upgradeHq(req.params.id, up.stage, up.img);
    for (const sv of out.saves) save2k(req.params.id, sv.sceneId, sv.img);
    res.json({ ok: true, resumed: out.jobs.length + out.saves.length + out.upgrades.length });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

function stageState(p, stage, sceneId) {
  if (stage === 1) return p.s1;
  if (stage === 2) return p.s2;
  return p.s3.scenes.find((s) => s.id === sceneId);
}

// Danh sách ảnh gửi lên Flow cho mỗi bước (số thứ tự = "ảnh 1, ảnh 2…" trong prompt).
// ĐÂY LÀ NGUỒN DUY NHẤT: cả việc gửi Flow, băm snapshot và kiểm tra thay đổi đều dùng hàm này.
function assetFile(p, file, label) {
  if (!file) throw new Error(`${label} chưa có ảnh.`);
  const fp = store.assetPath(p.id, file);
  if (!fs.existsSync(fp)) throw new Error(`${label} không còn trên đĩa (${file}). Hãy thêm lại ảnh.`);
  return fp;
}
function kocFile(id, label) {
  if (!id) throw new Error(`${label} chưa chọn KOC.`);
  const fp = store.kocPath(id);
  if (!fs.existsSync(fp)) throw new Error(`${label} không còn trong thư viện KOC (${id}). Hãy chọn lại.`);
  return fp;
}
function buildFiles(p, stage, st) {
  if (stage === 1) {
    if (!p.s1.inputs.length) throw new Error('Bước 1 chưa có ảnh sản phẩm.');
    return p.s1.inputs.map((f, i) => assetFile(p, f, `Ảnh sản phẩm ${i + 1}`));
  }
  if (stage === 2) {
    if (!p.s2.kocId) throw new Error('Bước 2 chưa chọn KOC.');
    if (!p.s1.approved) throw new Error('Chưa duyệt ảnh trang phục ở bước 1.');
    return [kocFile(p.s2.kocId, 'Bước 2'), assetFile(p, p.s1.approved, 'Ảnh trang phục đã chọn'), ...p.s2.extras.map((f, i) => assetFile(p, f, `Ảnh phụ kiện ${i + 3}`))];
  }
  if (!st) throw new Error('Không tìm thấy cảnh cần chạy.');
  if (!p.s2.approved) throw new Error('Chưa duyệt ảnh KOC mặc đồ ở bước 2.');
  return [assetFile(p, p.s2.approved, 'Ảnh KOC đã chọn'), assetFile(p, st.file, 'Ảnh cảnh'), ...(p.s3.extras || []).map((f, i) => assetFile(p, f, `Ảnh phụ kiện ${i + 3}`))];
}

// Ảnh đã chọn thực tế đang dùng cho bước sau (có thể là bản 2K hoặc bản vừa cắt lại).
function approvedSourceFile(st) { return st?.approved || null; }

function inputSources(p, stage, st) { return buildFiles(p, stage, st); }

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
  });
}
async function snapshotInputs(p, stage, st) {
  return Promise.all(inputSources(p, stage, st).map(hashFile));
}

async function inputsMatch(snapshot, p, stage, st) {
  try { return JSON.stringify(snapshot) === JSON.stringify(await snapshotInputs(p, stage, st)); }
  catch (_) { return false; }
}

async function makeRun(p, stage, sceneId) {
  const st = stageState(p, stage, sceneId);
  if (!st) throw new Error('Không tìm thấy cảnh cần chạy.');
  const promptEn = (stage === 3 ? p.s3.promptEn : st.promptEn || '').trim();
  if (!promptEn) throw new Error('Chưa có prompt tiếng Anh (đợi tool dịch xong hoặc tự gõ ở ô tiếng Anh).');
  buildFiles(p, stage, st); // kiểm tra đủ ảnh trước khi xếp hàng
  const inputSnapshot = await snapshotInputs(p, stage, st);
  const run = { id: store.uid(4), status: 'queued', progress: 0, tiles: [], images: [], chosen: null, error: null, createdAt: Date.now(), promptEn, inputHashes: inputSnapshot };
  st.runs.unshift(run);
  return { projectId: p.id, stage, sceneId, runId: run.id, promptEn, inputSnapshot };
}

function is2kAsset(projectId, file) {
  if (!file) return false;
  return is2kDimensions(imageDimensions(store.assetPath(projectId, file)));
}

const queue = [];
let active = 0;
// Dự án đang thực sự có lượt chạy (đã ra khỏi hàng đợi) — để không xóa nhầm dự án đang chạy.
const busyProjects = new Map(); // projectId -> số lượt đang chạy
// Dự án vừa bị xóa: mọi việc còn chờ / đang chạy của nó bị hủy, không gửi thêm lệnh nào lên Flow.
const canceledProjects = new Set();
// Người dùng bấm "Dừng" (không xóa dự án): mỗi lần bấm tăng "epoch" của dự án + bước để mọi việc đang chạy
// của đúng bước đó tự nhận ra và dừng, còn lượt bấm chạy SAU ĐÓ dùng epoch mới nên không bị hủy oan.
const stopEpochs = new Map(); // "projectId:stage" -> số lần dừng
const stopEpochKey = (projectId, stage) => `${projectId}:${stage}`;
const stopEpochOf = (projectId, stage) => stopEpochs.get(stopEpochKey(projectId, stage)) || 0;
function bumpStopEpoch(projectId, stage) {
  const k = stopEpochKey(projectId, stage);
  stopEpochs.set(k, (stopEpochs.get(k) || 0) + 1);
}
// Dừng RIÊNG một cảnh (Bước 3/4): mỗi lần bấm tăng epoch của đúng cảnh đó,
// nhờ vậy cảnh khác trong cùng bước vẫn chạy bình thường.
const stopSceneEpochs = new Map(); // "projectId:stage:sceneId" -> số lần dừng
const stopSceneKey = (projectId, stage, sceneId) => `${projectId}:${stage}:${sceneId}`;
const stopSceneEpochOf = (projectId, stage, sceneId) => stopSceneEpochs.get(stopSceneKey(projectId, stage, sceneId)) || 0;
function bumpStopSceneEpoch(projectId, stage, sceneId) {
  const k = stopSceneKey(projectId, stage, sceneId);
  stopSceneEpochs.set(k, (stopSceneEpochs.get(k) || 0) + 1);
}
function workCanceled(projectId, stage, epoch, sceneId, sceneEpoch = 0) {
  if (canceledProjects.has(projectId)) return true;
  if (stopEpochOf(projectId, stage) !== epoch) return true;
  if (sceneId && stopSceneEpochOf(projectId, stage, sceneId) !== sceneEpoch) return true;
  return false;
}
// Hủy việc đang chạy và đang chờ của một dự án (gọi ngay sau khi xóa dự án).
function cancelProjectWork(projectId) {
  canceledProjects.add(projectId);
  const timer = setTimeout(() => canceledProjects.delete(projectId), 60 * 60 * 1000);
  timer.unref?.();
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].projectId === projectId) queue.splice(i, 1);
  for (let i = logoRemoveQueue.length - 1; i >= 0; i--) if (logoRemoveQueue[i].projectId === projectId) logoRemoveQueue.splice(i, 1);
  for (let i = localLogoQueue.length - 1; i >= 0; i--) if (localLogoQueue[i].projectId === projectId) localLogoQueue.splice(i, 1);
  localLogo.cancelProject(projectId);
  flow.closeProjectTabs(projectId).catch(() => {});
  flowSlots.releaseProject(projectId);
  firefly.closeProjectTabs(projectId).catch(() => {});
  releaseLogoJobForProject(projectId); // dự án bị xóa: nhả khóa hàng đợi để ảnh khác vẫn chạy tiếp
}
// Xóa 1 cảnh thì chỉ hủy riêng lượt Firefly của cảnh đó — các cảnh khác vẫn chạy bình thường.
const canceledLogoScenes = new Set(); // "projectId:sceneId"
const logoSceneCancelKey = (projectId, sceneId) => `${projectId}:${sceneId}`;
function cancelLogoScene(projectId, sceneId) {
  const key = logoSceneCancelKey(projectId, sceneId);
  canceledLogoScenes.add(key);
  const timer = setTimeout(() => canceledLogoScenes.delete(key), 60 * 60 * 1000);
  timer.unref?.();
  for (let i = logoRemoveQueue.length - 1; i >= 0; i--) {
    const j = logoRemoveQueue[i];
    if (j.projectId === projectId && j.sceneId === sceneId) logoRemoveQueue.splice(i, 1);
  }
  for (let i = localLogoQueue.length - 1; i >= 0; i--) {
    const j = localLogoQueue[i];
    if (j.projectId === projectId && j.sceneId === sceneId) localLogoQueue.splice(i, 1);
  }
}
function logoIsCanceled(projectId, sceneId) {
  return canceledProjects.has(projectId) || canceledLogoScenes.has(logoSceneCancelKey(projectId, sceneId))
    || !logoRemovalEnabled() || !!paused;
}
// Người dùng bấm chạy lại ảnh đã dừng: gỡ cờ hủy để lần chạy mới không bị hủy oan.
function clearLogoSceneCancel(projectId, sceneId) {
  canceledLogoScenes.delete(logoSceneCancelKey(projectId, sceneId));
}
// { at, message } khi Flow cảnh báo hoạt động bất thường. Lưu ra file để khởi động lại tool KHÔNG làm mất lệnh dừng an toàn này.
const pausedFile = path.join(cfg.dataDir, 'paused.json');
let paused = (() => { try { return JSON.parse(fs.readFileSync(pausedFile, 'utf8')); } catch (_) { return null; } })();
const autoFile = path.join(cfg.dataDir, 'auto.json');
let autoOn = (() => { try { return JSON.parse(fs.readFileSync(autoFile, 'utf8')).on !== false; } catch (_) { return true; } })();
function setAuto(v) { autoOn = v; try { fs.writeFileSync(autoFile, JSON.stringify({ on: v })); } catch (_) {} }
// Bật lại tự động: quét mọi sản phẩm, thấy ảnh đã chọn mà chưa có bản 2K thì làm tiếp đúng chỗ đang dở
function resumeAuto() {
  writeLock.run(() => {
    for (const meta of store.list()) {
      const p = store.load(meta.id); if (!p) continue;
      for (const [stage, key] of [[1, 's1'], [2, 's2']]) {
        const st = p[key]; if (st.approved && st.hq?.status === 'manual') {
          const img = st.runs.flatMap((r) => r.images).find((i) => i.file === st.hq.for);
          if (img) { st.hq = { status: 'loading', for: img.file }; pushProject(p); upgradeHq(p.id, stage, img); }
        }
      }
      for (const sc of p.s3.scenes) {
        if (sc.chosen?.status === 'manual') {
          const img = sc.runs.find((r) => r.id === sc.chosen.runId)?.images.find((i) => i.id === sc.chosen.imageId);
          if (img) { sc.chosen.status = 'saving'; pushProject(p); save2k(p.id, sc.id, img); }
        }
      }
    }
  }).catch((e) => appendLog('resumeAuto lỗi: ' + (e?.message || e)));
}
function setPaused(v) { paused = v; try { if (v) fs.writeFileSync(pausedFile, JSON.stringify(v)); else fs.rmSync(pausedFile, { force: true }); } catch (_) {} }
function enqueue(job) { queue.push(job); pump(); }
// Một dự án đang có việc chờ/chạy thì giữ trình duyệt của mình, không bị dự án khác lấy lại.
flowSlots.setBusyCheck((projectId) => {
  if (busyProjects.has(projectId)) return true;
  if (queue.some((j) => j.projectId === projectId)) return true;
  const p = store.load(projectId);
  return !!(p && store.hasFlowWork(p));
});
flowSlots.onChange(() => pump());
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
// Lấy slot trình duyệt cho việc nền (tải 2K…): đợi tới khi dự án có trình duyệt đã dọn xong và đã đăng nhập.
async function slotForProjectTask(projectId, isCanceled) {
  for (;;) {
    if (isCanceled && isCanceled()) { const e = new Error('Đã hủy'); e.code = 'CANCELED'; throw e; }
    const s = flowSlots.requestReadySlot(projectId);
    if (s && !s.reserved && !s.purging && !flowSlots.needsLogin(s.id)) return s.id;
    await sleepMs(500);
  }
}
// Mỗi trình duyệt Flow chạy tối đa 4 tab song song (3 trình duyệt = tối đa 12 tab Flow).
// Dự án có trình duyệt riêng; chỉ bắt đầu khi trình duyệt đã dọn xong hồ sơ, đã đăng nhập và còn suất tab.
function pump() {
  if (paused) return;
  for (let i = 0; i < queue.length;) {
    const job = queue[i];
    const slot = flowSlots.requestReadySlot(job.projectId);
    if (!slot || slot.reserved || slot.purging || flowSlots.needsLogin(slot.id) || !flowSlots.hasCapacity(slot.id)) { i++; continue; }
    queue.splice(i, 1);
    job.slot = slot.id;
    flowSlots.reserveTask(slot.id);
    active++;
    busyProjects.set(job.projectId, (busyProjects.get(job.projectId) || 0) + 1);
    execute(job).catch(() => {}).finally(() => {
      active--;
      flowSlots.releaseTask(slot.id);
      const left = (busyProjects.get(job.projectId) || 1) - 1;
      if (left <= 0) busyProjects.delete(job.projectId); else busyProjects.set(job.projectId, left);
      pump();
    });
  }
}

async function execute(job) {
  const st = (p) => stageState(p, job.stage, job.sceneId);
  const find = (p) => st(p)?.runs.find((r) => r.id === job.runId);
  const slot = Number.isInteger(job.slot) ? job.slot : (flowSlots.slotIdOfProject(job.projectId) ?? 0);
  // Mọi thay đổi project đều đi qua writeLock: nhiều cảnh chạy song song không ghi đè lẫn nhau.
  const update = (fn) => writeLock.run(() => {
    const p = store.load(job.projectId); if (!p) return null;
    const r = find(p); if (r) fn(r, p);
    pushProject(p); return p;
  }).catch((e) => { appendLog(`update lỗi project=${job.projectId} run=${job.runId}: ${e?.message || e}`); return null; });
  // Ghi lại epoch lúc bắt đầu: nếu người dùng bấm "Dừng" thì epoch đổi và lượt này tự hủy.
  const stopEpoch = stopEpochOf(job.projectId, job.stage);
  const sceneStopEpoch = job.sceneId ? stopSceneEpochOf(job.projectId, job.stage, job.sceneId) : 0;
  const canceled = () => workCanceled(job.projectId, job.stage, stopEpoch, job.sceneId, sceneStopEpoch);
  let lastProgressAt = 0;
  // Ghi lại thời gian từng pha để tìm nguyên nhân treo/chậm (xem debug-flow-stall-delay.md).
  const startedAt = Date.now();
  let phaseAt = startedAt;
  let reopens = 0; // số lần đã đóng tab Flow / mở dự án mới vì Flow báo "hoạt động bất thường"
  const logPhase = (note) => {
    const now = Date.now();
    const line = `flow project=${job.projectId} stage=${job.stage}${job.sceneId ? ':' + job.sceneId : ''} run=${job.runId} phase="${note}" +${now - phaseAt}ms total=${now - startedAt}ms`;
    appendLog(line);
    appendProjectLog(job.projectId, line);
    phaseAt = now;
  };
  try {
    if (canceled()) return; // dự án đã bị xóa trước khi lượt này bắt đầu
    // Ảnh đầu vào lấy từ ảnh đã chọn ở bước trước: nếu bản 2K nét của nó đang được tải thì đợi xong rồi mới chạy
    // (bạn không phải đứng chờ ở màn hình, cứ sang bước tiếp và bấm chạy).
    const need = job.stage === 2 ? 's1' : job.stage === 3 ? 's2' : null;
    if (need && !job.rerunRef) {
      let waited = false; const t0 = Date.now();
      while (Date.now() - t0 < 180000) {
        const pp = store.load(job.projectId); if (!pp || pp[need].hq?.status !== 'loading') break;
        if (!waited) { waited = true; update((r) => { r.note = 'Đợi bản 2K nét của ảnh đã chọn…'; }); }
        await new Promise((r) => setTimeout(r, 700));
      }
      if (waited) update((r) => { delete r.note; });
      const latest = store.load(job.projectId);
      const input = latest?.[need];
      const inputIs2k = input?.hq?.status === 'done' || is2kAsset(job.projectId, input?.approved);
      // Chỉ chặn khi chế độ tự động đang bật; người dùng tắt tự động thì chủ động dùng ảnh 1K.
      if (autoOn && cfg.get().hqIntermediate !== false && !inputIs2k) {
        const note = 'Đã dừng trước khi gửi Flow vì ảnh tham chiếu chưa có bản 2K. Chọn lại ảnh nguồn hoặc thử lấy 2K rồi chạy tiếp.';
        update((r) => { r.inputNote = 'Chưa có bản 2K; lượt đã dừng để không dùng ảnh 1K.'; });
        throw new Error(note);
      }
      update((r) => {
        if (inputIs2k) delete r.inputNote;
        else r.inputNote = 'Ảnh đầu vào dùng bản 1K (chế độ tự động đang tắt hoặc đã tắt lấy 2K trong cài đặt).';
      });
    }
    const proj = store.load(job.projectId);
    if (!proj) throw new Error('Không còn tìm thấy dự án của lượt đang chạy.');
    const currentStage = st(proj);
    if (!job.rerunRef && job.inputSnapshot && !(await inputsMatch(job.inputSnapshot, proj, job.stage, currentStage))) {
      throw new Error('Ảnh đầu vào đã thay đổi sau khi xếp hàng. Tool dừng để không ghép nhầm prompt với ảnh; hãy kiểm tra đầu vào rồi chạy lại.');
    }
    const files = job.rerunRef ? [] : buildFiles(proj, job.stage, currentStage);
    logPhase('start');
    update((r) => { r.status = 'running'; r.startedAt = Date.now(); });
    const flowKey = `${job.projectId}:${job.stage}${job.sceneId ? ':' + job.sceneId : ''}`;
    let result;
    for (;;) {
      // Mỗi lần lặp đọc lại dự án: flowUrl của lượt đã bị xóa → getTab bấm "Dự án mới".
      const fresh = store.load(job.projectId);
      const runRec = fresh ? st(fresh)?.runs.find((r) => r.id === job.runId) : null;
      // “Chạy” luôn tạo dự án Flow MỚI (job.newProject); “Làm lại”/chạy tiếp mở lại đúng
      // dự án của lượt gốc (job.flowUrl hoặc flowUrl đã lưu riêng trên lượt chạy).
      const flowUrl = job.newProject ? null
        : (job.flowUrl || runRec?.flowUrl || (fresh && st(fresh)?.flowUrl) || null);
      try {
        result = await flow.generate({
          key: flowKey,
          url: flowUrl,
          files,
          prompt: job.promptEn,
          rerunRef: job.rerunRef,
          slot,
          isCanceled: canceled,
          onUrl: (url) => update((r, p) => { r.flowUrl = url; st(p).flowUrl = url; }),
          onPhase: (note) => { logPhase(note); return update((r) => { r.note = note; }); },
          // Giới hạn tần suất ghi tiến độ (200ms) để nhiều luồng chạy vẫn mượt, không ghi đĩa liên tục.
          onProgress: (pct, tiles) => {
            const now = Date.now();
            if (pct < 100 && now - lastProgressAt < 200) return;
            lastProgressAt = now;
            update((r) => { r.progress = pct; r.tiles = tiles; if (pct > 0) delete r.note; });
          },
          // từng ảnh về tới đâu, hiện ở tool tới đó
          onTile: async (ix, img) => {
            const saved = await update((r, p) => { r.images.push({ id: store.uid(3), file: store.saveAsset(p.id, img.buffer, img.ext || 'png'), flowRef: img.flowRef, slot: ix }); r.images.sort((x, y) => x.slot - y.slot); });
            // Không ghi được ảnh (đầy đĩa / mất quyền) thì phải báo lỗi, không được coi như đã lấy xong.
            if (!saved) throw new Error('Không lưu được ảnh Flow về dự án. Kiểm tra dung lượng ổ đĩa và quyền ghi.');
          },
        });
        break;
      } catch (e) {
        if (!shouldReopenFlow({ code: e.code, stage: job.stage, sceneId: job.sceneId, reopens }) || canceled()) throw e;
        reopens++;
        const waitMs = flowReopenDelayMs(reopens);
        await flow.closeSceneTab(job.projectId, job.stage, job.sceneId);
        update((r, p) => {
          const s = st(p); if (s) delete s.flowUrl; // lần sau chắc chắn tạo dự án Flow mới
          delete r.flowUrl;
          r.images = []; r.tiles = []; r.progress = 0; // bỏ ảnh dở của lượt bị chặn
          r.abuseReopens = reopens;
          r.note = `Flow báo hoạt động bất thường — mở dự án Flow mới (lần ${reopens}/${MAX_FLOW_REOPEN})…`;
        });
        appendLog(`flow blocked project=${job.projectId} scene=${job.sceneId} — mở lại Flow lần ${reopens}/${MAX_FLOW_REOPEN}; chờ ${waitMs}ms`);
        await new Promise((res) => setTimeout(res, waitMs));
      }
    }
    logPhase(`done ${result.count} ảnh`);
    update((r, p) => {
      if (result.url) { r.flowUrl = result.url; st(p).flowUrl = result.url; }
      r.status = 'done'; r.progress = 100; r.tiles = []; r.finishedAt = Date.now(); delete r.note;
    });
    // Lượt chạy xong: tự lấy bản NÉT cho ảnh xem trước (không chặn hàng đợi, chạy nền).
    // Khoá tuần tự 1 lượt một để không mở quá nhiều tab nền cùng lúc.
    sharpUpgrade(job.projectId, job.stage, job.runId, job.sceneId).catch(() => {});
  } catch (e) {
    // Lượt bị hủy vì dự án đã bị xóa: không báo lỗi, không tạm dừng.
    if (e.code === 'CANCELED') {
      if (!canceledProjects.has(job.projectId)) {
        // Người dùng bấm "Dừng": đánh dấu riêng để giao diện hiện "đã dừng" + cho chạy lại lượt này.
        await update((r) => {
          if (r.status !== 'running') return;
          r.status = 'stopped'; r.error = ''; r.tiles = []; r.stoppedAt = Date.now();
          delete r.note;
        });
      }
      return;
    }
    if (/Chưa đăng nhập Google/i.test(String(e?.message || ''))) flowSlots.markNeedsLogin(slot, true);
    appendLog(`flow error project=${job.projectId} stage=${job.stage}${job.sceneId ? ':' + job.sceneId : ''} run=${job.runId} +${Date.now() - startedAt}ms: ${e?.message || e}`);
    // Bước 3 đã mở lại Flow đủ 5 lần mà vẫn bị chặn: chỉ báo riêng cho cảnh này,
    // không tạm dừng toàn tool để các cảnh khác vẫn chạy bình thường.
    if (e.code === 'FLOW_BLOCKED' && job.stage === 3 && job.sceneId && reopens >= MAX_FLOW_REOPEN) {
      const pp = store.load(job.projectId);
      const order = pp ? store.sceneOrder(pp, job.sceneId) : 0;
      const message = flowBlockedMessage(order);
      update((r) => {
        r.status = 'error'; r.error = message; r.errorCode = 'FLOW_BLOCKED_GIVE_UP';
        r.abuseReopens = reopens; r.tiles = []; delete r.note;
      });
      appendLog(`flow blocked exhausted project=${job.projectId} scene=${job.sceneId}: ${message}`);
      return;
    }
    if (e.code === 'FLOW_BLOCKED') setPaused({ at: Date.now(), message: e.message });
    update((r) => { r.status = 'error'; r.error = e.message; delete r.note; });
  }
}

// ---------- tự nâng ảnh xem trước lên bản 2K nét ----------
// Chạy nền. Nhiều cảnh / cả bộ ảnh tải SONG SONG (giới hạn toàn cục bởi dlLock = cài đặt "concurrent2k"),
// nhưng MỌI thao tác ghi dữ liệu project đều đi qua writeLock để không ghi đè lẫn nhau.
const writeLock = { p: Promise.resolve(), run(fn) { const r = this.p.then(fn, fn); this.p = r.catch(() => {}); return r; } };
const activeSharpUpgrades = new Set();
// Đọc–sửa–ghi một lượt (run) trong project. Không tự khoá: hãy gọi bên trong writeLock.run.
function withRun(projectId, stage, sceneId, runId, fn) {
  const p = store.load(projectId); if (!p) return;
  const st = stageState(p, stage, sceneId);
  const run = st?.runs.find((r) => r.id === runId);
  if (!run) return;
  fn(run, st, p);
  pushProject(p);
}
async function sharpUpgrade(projectId, stage, runId, sceneId, retryRefs = null, retryRound = 0) {
  const key = `${projectId}:${stage}:${sceneId || ''}:${runId}`;
  if (activeSharpUpgrades.has(key)) return;
  const stopEpoch = stopEpochOf(projectId, stage);
  const sceneStopEpoch = sceneId ? stopSceneEpochOf(projectId, stage, sceneId) : 0;
  activeSharpUpgrades.add(key);
  let retryJob = null;
  try {
  // 1) Chuẩn bị (ghi dữ liệu dưới khoá): đọc trạng thái + đánh dấu đang lấy 2K.
  const prep = await writeLock.run(() => {
    const p0 = store.load(projectId); if (!p0) return null;
    const st0 = stageState(p0, stage, sceneId);
    const run0 = st0?.runs.find((r) => r.id === runId);
    const sourceUrl = run0?.flowUrl || st0?.flowUrl;
    if (!run0 || !sourceUrl || !run0.images.length) return null;
    const wanted = retryRefs ? new Set(retryRefs) : null;
    const images = run0.images.filter((im) => !wanted || wanted.has(im.flowRef));
    const missingWithoutRef = run0.images.filter((im) => !im.flowRef && !is2kAsset(projectId, im.file)).length;
    if (!images.length) return null;
    if (paused) {
      withRun(projectId, stage, sceneId, runId, (run) => {
        run.upgrading = false;
        run.preview2kPending = images.map((im) => im.flowRef).filter(Boolean);
        run.sharpRetryRound = retryRound;
        run.upgradeError = 'Đang tạm hoãn việc lấy 2K vì Flow đã tạm dừng. Sẽ tự tiếp tục sau khi bạn bấm “Tiếp tục chạy”.';
      });
      return null;
    }
    withRun(projectId, stage, sceneId, runId, (run) => {
      run.upgrading = true;
      run.sharpRetryRound = retryRound;
      run.preview2kPending = images.map((im) => im.flowRef).filter(Boolean);
      run.upgradeProgress = { done: 0, total: images.length };
      delete run.upgradeError;
      delete run.upgradeErrorCode;
    });
    return { outputDir: store.outputDirFor(p0), flowUrl: sourceUrl, images, missingWithoutRef };
  });
  if (!prep) return;
  const { outputDir, flowUrl, images, missingWithoutRef } = prep;
  const tmp = path.join(outputDir, '_tam');
  try { fs.mkdirSync(tmp, { recursive: true }); }
  catch (e) {
    await writeLock.run(() => withRun(projectId, stage, sceneId, runId, (run) => {
      run.upgrading = false;
      run.upgradeError = 'Không ghi được ảnh 2K vào thư mục lưu tạm. Kiểm tra ổ đĩa và quyền ghi.';
    }));
    return;
  }
  // 2) Tải ảnh 2K SONG SONG (mỗi ảnh tự xếp hàng ở dlLock). Tải xong ảnh nào ghi lên khung xem trước
  // của cảnh ảnh đó ngay (không chờ cả lượt xong mới hiện) để người dùng xem/chọn liền.
  const failedRefs = [];
  let completed = 0;
  const applyOne = async (im, final, cached) => {
    const ext = path.extname(final).slice(1) || 'jpg';
    const ref = String(im.flowRef).replace(/[^a-z0-9_-]/gi, '');
    const nf = cached ? path.basename(final) : `hq-${ref}.${ext}`;
    const dest = store.assetPath(projectId, nf);
    if (!cached && (!fs.existsSync(dest) || !is2kAsset(projectId, nf))) fs.copyFileSync(final, dest);
    if (!is2kAsset(projectId, nf)) throw new Error('File lưu về chưa đạt độ phân giải 2K.');
    await writeLock.run(() => withRun(projectId, stage, sceneId, runId, (run, st) => {
      const img = run.images.find((x) => x.id === im.id);
      if (!img) return;
      const old = img.file;
      img.file = nf;
      // Bước 3: KHÔNG xóa chosen.target. Nếu ảnh đang chờ lưu, save2k vẫn dùng target đó;
      // nếu đã lưu xong thì file kết quả vẫn còn nguyên.
      if (stage !== 3 && st.approved === old) {
        st.approved = nf;
        if (st.hq?.for === old) st.hq = { status: 'done', for: old };
      }
      run.preview2kPending = (run.preview2kPending || []).filter((r) => r !== im.flowRef);
    }));
  };
  const results = await Promise.all(images.map(async (im) => {
    try {
      if (paused || !im.flowRef) throw new Error(paused ? 'Flow đang tạm dừng.' : 'Ảnh không còn liên kết Flow nguồn.');
      const cached = findHq(projectId, im.flowRef);
      if (cached && is2kAsset(projectId, cached)) {
        const final = store.assetPath(projectId, cached);
        await applyOne(im, final, true);
        return { im, final, cached: true };
      }
      const slot = await slotForProjectTask(projectId, () => workCanceled(projectId, stage, stopEpoch, sceneId, sceneStopEpoch));
      const final = await flow.download2k({ url: flowUrl, flowRef: im.flowRef, target: path.join(tmp, `prev-${im.flowRef}.png`), projectId, slot, isCanceled: () => workCanceled(projectId, stage, stopEpoch, sceneId, sceneStopEpoch) });
      if (!final || !fs.existsSync(final)) throw new Error('Flow không trả về file 2K.');
      await applyOne(im, final, false);
      return { im, final, cached: false };
    } catch (error) {
      if (im.flowRef) failedRefs.push(im.flowRef);
      return { im, error };
    } finally {
      completed++;
      const done = completed;
      await writeLock.run(() => withRun(projectId, stage, sceneId, runId, (run) => { run.upgradeProgress = { done, total: images.length }; }));
    }
  }));
  // Người dùng bấm "Dừng" trong lúc đang tải 2K: kết thúc gọn, không ghi file dở, không báo lỗi kỹ thuật.
  if (workCanceled(projectId, stage, stopEpoch, sceneId, sceneStopEpoch)) {
    await writeLock.run(() => withRun(projectId, stage, sceneId, runId, (run) => {
      run.upgrading = false;
      delete run.upgradeProgress;
      run.upgradeError = 'Đã dừng lấy bản 2K theo yêu cầu.';
    }));
    return;
  }
  // 3) Kết quả từng ảnh đã ghi lên khung xem trước ngay khi tải xong ở bước 2 (applyOne).
  // 4) Chốt trạng thái và hẹn tự thử lại nếu còn ảnh lỗi.
  await writeLock.run(() => withRun(projectId, stage, sceneId, runId, (run) => {
    const errors = results
      .filter((r) => r.error)
      .map((r) => ({ ref: r.im?.flowRef || '', code: r.error?.code || '', message: r.error?.message || String(r.error) }));
    const fatal = errors.find((e) => isFatalHqError(e.code));
    if (fatal) appendLog(`2K ${projectId}: ${fatal.message}`);
    retryJob = finishHqBatch(run, { failedRefs, failedWithoutRef: missingWithoutRef, paused, retryRound, errors });
  }));
  if (retryJob) {
    const timer = setTimeout(() => sharpUpgrade(projectId, stage, runId, sceneId, retryJob.refs, retryJob.round), 15000 * retryJob.round);
    timer.unref?.();
  }
  } finally {
    activeSharpUpgrades.delete(key);
  }
}

function resumePendingSharpUpgrades(includeLegacy = false) {
  if (paused) return;
  writeLock.run(() => {
    for (const meta of store.list()) {
      const p = store.load(meta.id); if (!p) continue;
      const groups = [[1, null, p.s1], [2, null, p.s2], ...p.s3.scenes.map((s) => [3, s.id, s])];
      for (const [stage, sceneId, st] of groups) {
        for (const run of st?.runs || []) {
          const pending = run.preview2kPending || [];
          const shouldCheck = includeLegacy
            ? run.status === 'done' && run.images?.length
            : pending.length > 0 || !!run.upgradeError || !!run.upgrading;
          if (!shouldCheck) continue;

          const missing = (run.images || []).filter((im) => !is2kAsset(p.id, im.file));
          const refs = [...new Set(missing.map((im) => im.flowRef).filter(Boolean))];
          const missingWithoutRef = missing.filter((im) => !im.flowRef).length;
          if (!refs.length) {
            const hadState = pending.length > 0 || run.upgrading || !!run.upgradeError || !!run.upgradeProgress || !run.preview2kDoneAt;
            run.preview2kPending = [];
            run.upgrading = false;
            delete run.upgradeProgress;
            if (missingWithoutRef) {
              delete run.preview2kDoneAt;
              run.upgradeError = `${missingWithoutRef} ảnh thiếu liên kết Flow nên không thể tự lấy bản 2K.`;
            }
            else {
              delete run.upgradeError;
              delete run.upgradeErrorCode;
              run.preview2kDoneAt ||= Date.now();
            }
            if (hadState) pushProject(p);
            continue;
          }

          const upgradeKey = `${p.id}:${stage}:${sceneId || ''}:${run.id}`;
          if (activeSharpUpgrades.has(upgradeKey)) continue;
          // Flow đã báo rõ không tăng được độ phân giải / dự án mất: không tự thử lại khi mở app.
          if (isFatalHqError(run.upgradeErrorCode)) continue;
          run.preview2kPending = refs;
          run.upgrading = true;
          run.upgradeProgress = { done: 0, total: refs.length };
          run.sharpRetryRound = 0;
          delete run.preview2kDoneAt;
          pushProject(p);
          sharpUpgrade(p.id, stage, run.id, sceneId, refs, 0).catch(() => {});
        }
      }
    }
  }).catch((e) => appendLog('resumePendingSharpUpgrades lỗi: ' + (e?.message || e)));
}

// ---------- duyệt ảnh ----------
// body: { stage, runId, imageId, sceneId? }
// sceneNo / sceneFileBase / logoSceneDone / nextLogoScene ở src/logo-order.js:
// Bước 3 và Bước 4 dùng chung số thứ tự ảnh (01, 02, 03, …).
function sceneTargetPath(p, sceneId, index = 0) {
  const outDir = store.outputDirFor(p);
  const base = sceneFileBase(p, sceneId);
  const suffix = index > 0 ? `-${index + 1}` : '';
  let target = path.join(outDir, `${base}${suffix}.png`);
  const lower = path.resolve(target).toLowerCase();
  const usedByOthers = (p.s3.scenes || []).some((s) => {
    if (s.id === sceneId) return false;
    const picks = Array.isArray(s.chosens) && s.chosens.length ? s.chosens : (s.chosen ? [s.chosen] : []);
    return picks.some((c) => c?.target && path.resolve(c.target).toLowerCase() === lower);
  });
  if (usedByOthers) target = path.join(outDir, `${base}${suffix}-${sceneId}.png`);
  return target;
}
// File 2K đã ghi xong cho một đích đến (Flow có thể trả .jpg/.png/.webp thay vì đuôi dự kiến).
// Dùng khi khôi phục sau khởi động lại: nếu file đã có và đủ 2K thì đánh dấu đã lưu thay vì bắt tải lại.
function findSaved2kForTarget(target) {
  if (!target) return null;
  const ext = path.extname(target) || '.png';
  const stem = path.basename(target.slice(0, -ext.length));
  const dir = path.dirname(target);
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(png|jpe?g|webp)$/i.test(name)) continue;
      if (path.basename(name, path.extname(name)) !== stem) continue;
      const full = path.join(dir, name);
      if (is2kDimensions(imageDimensions(full))) return full;
    }
  } catch (_) {}
  return null;
}

function logoRemovalDirFor(p) {
  const dir = path.join(store.outputDirFor(p), LOGO_OUTPUT_DIRNAME);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function logoCleanTargetPath(p, sceneId) {
  return path.join(logoRemovalDirFor(p), `${sceneFileBase(p, sceneId)}.png`);
}
function logoRemovalEnabled() { return !!cfg.get().removeLogoEnabled; }
function logoEngine() { return cfg.get().logoEngine === 'local' ? 'local' : 'firefly'; }
function sceneWantsLogoRemoval(sc) {
  return !!(sc?.chosen?.status === 'saved' && sc?.chosen?.target);
}
function allStep3Saved(p) {
  const scenes = p.s3?.scenes || [];
  return scenes.length > 0 && scenes.every((s) => {
    const picks = Array.isArray(s.chosens) && s.chosens.length ? s.chosens : (s.chosen ? [s.chosen] : []);
    return picks.length > 0 && picks.every((c) => c?.status === 'saved');
  });
}
function shouldStartLogoRemoval(p) {
  // p.cleaned: người dùng đã bấm “Tải hết ảnh về & Dọn dẹp” → Bước 3 thật sự xong.
  return logoRemovalEnabled() && step3ReadyForLogo(p);
}
function cleanupLogoOriginalsIfComplete(p) {
  const approved = logoCleanupTargets(p);
  if (!approved.length) return false;
  let changed = false;
  for (const s of approved) {
    const t = s.chosen?.target;
    // Chỉ xóa ảnh gốc khi file ảnh sạch tương ứng vẫn còn trên đĩa.
    if (t && fs.existsSync(t) && fs.existsSync(s.logoRemoval.cleanFile)) {
      try { fs.rmSync(t, { force: true }); changed = true; } catch (_) {}
    }
  }
  if (changed) p.cleanedLogosAt = Date.now();
  return changed;
}
// Xong cả khung Bước 4 (mọi ảnh đã bấm “Chọn” hoặc “Bỏ qua”): dọn thư mục xem trước tạm.
function cleanupLogoPreviewIfComplete(p) {
  if (!allLogoRemovalDone(p)) return false;
  localLogo.cancelProject(p.id);
  return firefly.removePreviewDir(p.id);
}
// ---------- Telegram: gửi ảnh Bước 4 khi cả dự án đã xong ----------
// Mọi lượt gửi (mọi dự án) xếp hàng TOÀN CỤC: một dự án đang gửi thì dự án khác chờ, gửi xong mới tới lượt.
const telegramSending = new Set();
let telegramSendChain = Promise.resolve();
function enqueueTelegramSend(projectId, job) {
  const run = telegramSendChain.then(job, job);
  telegramSendChain = run.catch(() => {});
  return run;
}
function telegramCaption(p) {
  const m = String(p?.name || '').match(/(\d+)\s*$/);
  const no = m ? m[1] : String(store.list().findIndex((x) => x.id === p.id) + 1);
  const d = new Date();
  const day = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  return `dự án ${no} - ${day}`;
}
async function markTelegramSent(projectId) {
  const today = cfg.todayKey();
  await writeLock.run(() => {
    const latest = store.load(projectId);
    if (!latest) return;
    latest.telegramSentDay = today;
    latest.telegramSentAt = Date.now();
    delete latest.telegramError;
    pushProject(latest);
  });
  return today;
}
async function recordTelegramError(projectId, e) {
  await writeLock.run(() => {
    const latest = store.load(projectId);
    if (!latest) return;
    latest.telegramError = e.message;
    pushProject(latest);
  }).catch(() => {});
}
// Chỉ gửi khi: bật tự gửi, đã nhập Bot Token + Chat ID, mọi cảnh đã Chọn/Bỏ qua,
// hôm nay chưa gửi dự án này, và thư mục anhdaxoalogo còn ảnh.
// Chọn ảnh cuối cùng xong là xếp hàng gửi ngay (album 10 ảnh một lượt như trước).
function maybeAutoSendTelegram(projectId) {
  const c = cfg.get();
  if (!c.telegramAutoSend || !c.telegramBotToken || !c.telegramChatId) return Promise.resolve();
  const project = store.load(projectId);
  if (!project || !allLogoRemovalDone(project)) return Promise.resolve();
  if (project.telegramSentDay === cfg.todayKey()) return Promise.resolve();
  if (telegramSending.has(projectId)) return Promise.resolve();
  return enqueueTelegramSend(projectId, () => runTelegramJob(projectId, 'bộ ảnh', async () => {
    const fresh = store.load(projectId);
    if (!fresh || fresh.telegramSentDay === cfg.todayKey()) return 0;
    const outDir = store.outputDirFor(fresh);
    const logoFiles = telegram.imageFilesIn(path.join(outDir, LOGO_OUTPUT_DIRNAME));
    const canhFiles = telegram.imageFilesIn(path.join(outDir, social.CANH_DIRNAME));
    const files = [...logoFiles, ...canhFiles];
    if (!logoFiles.length) return 0;
    await telegram.sendProjectImages({
      token: c.telegramBotToken,
      chatId: c.telegramChatId,
      files,
      caption: telegramCaption(fresh),
    });
    appendLog(`telegram: đã gửi ${logoFiles.length} ảnh xóa logo${canhFiles.length ? ` + ${canhFiles.length} ảnh cảnh` : ''} của dự án "${fresh.name}".`);
    return files.length;
  }));
}
// Gửi hết ảnh sang Telegram xong: đóng nốt tab Flow còn sót của dự án, dọn sạch nhật kí/hồ sơ
// trình duyệt Flow đã dùng rồi bắt đăng nhập Gmail lại. Dự án đang chờ chỉ chạy tiếp sau khi
// người dùng đăng nhập lại trên đúng trình duyệt đó (không tự đăng nhập, không chạy khi chưa đăng nhập).
async function wipeFlowBrowserAfterTelegram(projectId) {
  const s = flowSlots.slotOfProject(projectId);
  if (!s) return;
  await flow.closeProjectTabs(projectId).catch(() => {});
  const purging = flowSlots.releaseProject(projectId, { wipe: true });
  if (purging) await purging.catch(() => {});
  appendLog(`telegram: đã gửi hết ảnh dự án "${projectId}" — đã xóa nhật kí trình duyệt Flow ${s.id + 1}, chờ đăng nhập Gmail lại.`);
}

// Chạy một lượt gửi trong hàng đợi toàn cục; ghi mốc đã gửi trong ngày khi thành công hết.
// Gửi xong TOÀN BỘ ảnh (Telegram đã nhận đủ) là xóa luôn dự án + thư mục output trong ngày.
async function runTelegramJob(projectId, label, job) {
  telegramSending.add(projectId);
  let sent = 0;
  try {
    sent = await job();
    if (sent > 0) {
      const fresh = store.load(projectId);
      if (fresh) store.markSentProjectName(fresh.name);
      const today = await markTelegramSent(projectId);
      appendLog(`telegram: đã gửi xong ${label} của dự án (mốc ${today}).`);
      // Gửi xong hết ảnh rồi mới dọn sạch nhật kí trình duyệt Flow của dự án và bắt đăng nhập lại.
      await wipeFlowBrowserAfterTelegram(projectId);
    }
  } catch (e) {
    await recordTelegramError(projectId, e).catch(() => {});
    appendLog(`telegram: gửi ${label} lỗi: ${e.message}`);
    throw e;
  } finally {
    telegramSending.delete(projectId);
  }
  if (sent > 0) {
    await deleteSentProjectNow(projectId).catch((e) => appendLog(`tự xóa sau khi gửi lỗi: ${e.message}`));
  }
  return { sent };
}

// ---------- Đã gửi Telegram xong: xóa dự án + thư mục output ngay trong ngày ----------
// Chỉ dự án ĐÃ gửi Telegram thành công mới bị xóa; dự án chưa gửi luôn được giữ.
const autoDeleteInFlight = new Set();
async function deleteSentProject(p) {
  autoDeleteInFlight.add(p.id);
  try {
    // Đã gửi xong nghĩa là không còn việc chạy; đóng tab để nhả file rồi xóa thư mục.
    pendingProjectBroadcasts.delete(p.id);
    await Promise.allSettled([flow.closeProjectTabs(p.id), firefly.closeProjectTabs(p.id)]);
    const outDir = await removeProjectOutputWithRetry(p);
    const left = projectOutputDir(p);
    if (left && fs.existsSync(left)) throw new Error(`thư mục output còn bận: ${left}`);
    await writeLock.run(() => {
      cancelProjectWork(p.id);
      pendingProjectBroadcasts.delete(p.id);
      store.remove(p.id);
    });
    broadcast('project-delete', { id: p.id, name: p.name });
    appendLog(`tự xóa: dự án "${p.name}" đã gửi Telegram ${p.telegramSentDay}${outDir ? ` — đã xóa thư mục output "${path.basename(outDir)}"` : ' — thư mục output đã trống/không còn'}.`);
    return true;
  } catch (e) {
    appendLog(`tự xóa dự án "${p.name}" lỗi: ${e.message}`);
    return false;
  } finally {
    autoDeleteInFlight.delete(p.id);
  }
}
// Xóa ngay một dự án vừa gửi Telegram xong (cùng ngày).
async function deleteSentProjectNow(projectId) {
  if (cfg.get().autoDeleteSentProjects === false) return false;
  const p = store.load(projectId);
  if (!p || !p.telegramSentDay || autoDeleteInFlight.has(projectId)) return false;
  if (telegramSending.has(projectId) || !allLogoRemovalDone(p) || projectHasActiveWork(p)) return false;
  return deleteSentProject(p);
}
// Quét định kỳ: dọn nốt dự án đã gửi mà lần xóa ngay bị kẹt file (thử lại trong cùng ngày).
async function autoDeleteSentProjects() {
  const c = cfg.get();
  if (c.autoDeleteSentProjects === false) return;
  const today = cfg.todayKey();
  let candidates;
  try {
    candidates = store.list().filter((p) => !!p.telegramSentDay
      && p.telegramSentDay <= today
      && !telegramSending.has(p.id)
      && !autoDeleteInFlight.has(p.id)
      && allLogoRemovalDone(p)
      && !projectHasActiveWork(p));
  } catch (e) {
    appendLog('tự xóa dự án đã gửi lỗi khi đọc danh sách: ' + e.message);
    return;
  }
  for (const p of candidates) await deleteSentProject(p);
}
function startAutoDeleteSentProjects() {
  // Chờ app ổn định rồi kiểm tra (mở lại app vẫn dọn nốt dự án đã gửi còn sót).
  const first = setTimeout(() => { autoDeleteSentProjects().catch(() => {}); }, 5000);
  first.unref?.();
  const timer = setInterval(() => { autoDeleteSentProjects().catch(() => {}); }, 60 * 1000);
  timer.unref?.();
}
function ensureLogoRemovalState(p) {
  if (!shouldStartLogoRemoval(p)) return false;
  let changed = false;
  for (const sc of p.s3.scenes) {
    if (!sceneWantsLogoRemoval(sc)) continue;
    if (!sc.logoRemoval) {
      sc.logoRemoval = {
        status: 'queued',
        engine: logoEngine(),
        code: '',
        error: '',
        note: 'Chờ xóa logo sau khi đã tải hết ảnh Bước 3',
        sourceTarget: sc.chosen.target,
        cleanFile: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      changed = true;
    }
    // error/quota_blocked/approved/skipped là trạng thái cuối do người dùng quản lý:
    // không tự chạy lại ở đây (chỉ “Làm lại” / “Đã kết nối Gmail khác” mới reset).
  }
  return changed;
}

// Đưa MỘT cảnh về hàng đợi làm lại: bỏ ảnh sạch/xem trước cũ để giao diện không hiện
// ảnh đã xong trong lúc đang chạy lại. Không đụng ảnh đang chạy thật.
function resetLogoSceneForRetry(sc, note, status = 'retrying') {
  const lr = sc.logoRemoval || {};
  sc.logoRemoval = normalizeLogoRemoval({
    ...lr,
    status,
    code: '',
    error: '',
    note,
    cleanFile: '',
    prepared: false,
    generated: false,
    fireflyCountedOn: '',
    sourceTarget: sc.chosen?.target || lr.sourceTarget || '',
    createdAt: lr.createdAt || Date.now(),
    updatedAt: Date.now(),
  });
  appendLogoPhase(sc.logoRemoval, note);
  return sc.logoRemoval;
}

function findLogoRemovalScene(p, sceneId) {
  return p?.s3?.scenes?.find((s) => s.id === sceneId) || null;
}
// Thứ tự xử lý (1 ảnh một lần): dùng trong nhật ký để biết ảnh nào đang làm / còn chờ.
function logoQueuePosition(p, sceneId) {
  const pending = (p?.s3?.scenes || []).filter((s) => !['approved', 'skipped'].includes(s.logoRemoval?.status));
  const at = pending.findIndex((s) => s.id === sceneId) + 1;
  return at ? `${at}/${pending.length}` : '';
}
app.post('/api/projects/:id/approve', async (req, res) => {
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id);
      if (!p) return { code: 404 };
      const { stage, runId, imageId, sceneId } = req.body;
      const st = stageState(p, stage, sceneId);
      if (!st) return { code: 400, error: 'Không tìm thấy bước hoặc cảnh cần chọn ảnh.' };
      if (!runId || !imageId) return { code: 400, error: 'Thiếu thông tin ảnh cần chọn (runId, imageId).' };
      const run = st.runs.find((r) => r.id === runId);
      const img = run?.images.find((i) => i.id === imageId);
      if (!img) return { code: 400, error: 'Không tìm thấy ảnh trong lượt chạy này. Hãy tải lại dự án và thử lại.' };
      let startUpgrade = false;
      let completeNow = false;
      const savePicks = []; // [{img,target,runId,imageId}] for stage 3
      if (stage === 1 || stage === 2) {
        for (const r of st.runs) r.chosen = null; // mỗi bước / cảnh chỉ có đúng 1 ảnh được chọn
        run.chosen = imageId;
        const already2k = is2kAsset(p.id, img.file);
        st.approved = img.file;
        st.hq = already2k
          ? { status: 'done', for: img.file, manual: true }
          : (cfg.get().hqIntermediate && img.flowRef && (run.flowUrl || st.flowUrl))
            ? { status: autoOn ? 'loading' : 'manual', for: img.file }
            : null;
        startUpgrade = st.hq?.status === 'loading';
        completeNow = !startUpgrade && autoOn;
      } else {
        if (!Array.isArray(st.chosens)) st.chosens = [];
        if (st.multiPick) {
          const exists = st.chosens.find((c) => c.runId === runId && c.imageId === imageId);
          if (exists) {
            st.chosens = st.chosens.filter((c) => !(c.runId === runId && c.imageId === imageId));
          } else {
            const idx = st.chosens.length;
            const target = sceneTargetPath(p, sceneId, idx);
            const pick = { runId, imageId, status: autoOn ? 'saving' : 'manual', target };
            st.chosens.push(pick);
            savePicks.push({ runId, imageId, target, img });
          }
          // sync run.chosen markers (one marker per run for UI compat; chosens is source of truth)
          for (const r of st.runs || []) {
            const pick = st.chosens.find((c) => c.runId === r.id);
            r.chosen = pick ? pick.imageId : null;
          }
          st.chosen = st.chosens[st.chosens.length - 1] || null;
          delete p.cleaned;
          if (st.logoRemoval) { firefly.discardScene({ projectId: p.id, sceneId }).catch(() => {}); st.logoRemoval = null; }
        } else {
          for (const r of st.runs) r.chosen = null; // mỗi bước / cảnh chỉ có đúng 1 ảnh được chọn
          run.chosen = imageId;
          const prev = st.chosen;
          st.chosen = { runId, imageId, status: autoOn ? 'saving' : 'manual' };
          st.chosen.target = sceneTargetPath(p, sceneId, 0);
          st.chosens = [st.chosen];
          // Đổi ảnh Bước 3 → mốc "đã tải hết" không còn đúng, phải tải/dọn lại trước Bước 4.
          delete p.cleaned;
          if (prev && (prev.runId !== runId || prev.imageId !== imageId)) {
            if (st.logoRemoval) firefly.discardScene({ projectId: p.id, sceneId }).catch(() => {});
            st.logoRemoval = null;
          }
          savePicks.push({ runId, imageId, target: st.chosen.target, img });
        }
      }
      pushProject(p);
      return { p, img, stage, sceneId, startUpgrade, completeNow, savePicks };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json({ ok: true });
    if (out.stage === 3) {
      if (autoOn) {
        for (const pick of (out.savePicks || [])) save2k(out.p.id, out.sceneId, pick.img, pick.target, pick.runId, pick.imageId);
      }
    }
    else if (out.startUpgrade) upgradeHq(out.p.id, out.stage, out.img);
    else if (out.completeNow) { await writeLock.run(() => { const p2 = store.load(out.p.id); if (!p2) return; completeHqStage(p2, out.stage, autoOn); pushProject(p2); }); }
  } catch (e) { res.status(400).json({ error: e.message }); }
});

function findHq(projectId, flowRef) {
  try { return fs.readdirSync(path.join(store.pdir(projectId), 'assets')).find((f) => f.startsWith('hq-' + flowRef + '.') && !f.endsWith('.part') && is2kAsset(projectId, f)) || null; } catch (_) { return null; }
}
// Bỏ chọn ảnh (bấm lần nữa vào nút "Đã chọn"). Ảnh 2K đã lưu ở thư mục kết quả (bước 3) KHÔNG bị xóa.
// body: { stage, sceneId? }
app.post('/api/projects/:id/unapprove', async (req, res) => {
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return { code: 404 };
      const { stage, sceneId, runId, imageId } = req.body;
      const st = stageState(p, stage, sceneId);
      if (!st) return { code: 400, error: 'Không tìm thấy.' };
      const keptFile = stage === 3 ? (st.chosen?.target || null) : null;
      if (stage === 1 || stage === 2) {
        for (const r of st.runs) r.chosen = null;
        st.approved = null; st.hq = null;
      } else {
        if (st.multiPick && runId && imageId && Array.isArray(st.chosens)) {
          st.chosens = st.chosens.filter((c) => !(c.runId === runId && c.imageId === imageId));
          for (const r of st.runs || []) {
            const pick = st.chosens.find((c) => c.runId === r.id);
            r.chosen = pick ? pick.imageId : null;
          }
          st.chosen = st.chosens[st.chosens.length - 1] || null;
        } else {
          for (const r of st.runs) r.chosen = null;
          st.chosen = null;
          st.chosens = [];
        }
        delete p.cleaned; // bỏ chọn ảnh Bước 3 → khóa lại Bước 4 cho đến khi tải/dọn lại
        // Bỏ chọn ảnh thì mọi kết quả xóa logo của ảnh cũ cũng không còn đại diện cho cảnh này.
        if (st.logoRemoval) firefly.discardScene({ projectId: p.id, sceneId }).catch(() => {});
        st.logoRemoval = null;
      }
      pushProject(p);
      return { keptFile };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json({ ok: true, keptFile: out.keptFile });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Ảnh đã chọn ở bước 1, 2: tải bản 2K (nét hơn bản xem trước 1K) rồi thay vào để các bước sau dùng ảnh nét.
async function upgradeHq(projectId, stage, img) {
  const key = stage === 1 ? 's1' : 's2';
  const stopEpoch = stopEpochOf(projectId, stage);
  // Ghi kết quả 2K phải đi qua writeLock: nhiều cảnh / nhiều bước có thể xong cùng lúc.
  const patch = (fn) => writeLock.run(() => {
    const p = store.load(projectId); if (!p) return;
    if (p[key].hq?.for !== img.file) return;
    fn(p[key], p); pushProject(p);
  });
  try {
    if (paused) throw new Error('Tool đang tạm dừng vì Flow cảnh báo.');
    const p = store.load(projectId);
    if (!p) return; // dự án đã bị xóa trong lúc chờ
    // đã có bản 2K của ảnh này (duyệt lại cùng ảnh) thì dùng luôn, không tải lại
    const tam = path.join(store.outputDirFor(p), '_tam');
    fs.mkdirSync(tam, { recursive: true });
    const base = `buoc${stage}-${String(img.flowRef).slice(0, 8)}`;
    const have = () => fs.readdirSync(tam).find((f) => f.startsWith(base + '.') && !f.endsWith('.part'));
    let name = findHq(projectId, img.flowRef);
    let file = have();
    if (!file) {
      // Lượt chứa ảnh này có dự án Flow riêng; dùng đúng dự án đó để tải 2K.
      const sourceRun = (p[key].runs || []).find((r) => (r.images || []).some((im) => im.id === img.id));
      const sourceUrl = sourceRun?.flowUrl || p[key].flowUrl;
      const slot = name ? 0 : await slotForProjectTask(projectId, () => workCanceled(projectId, stage, stopEpoch));
      const dl = name ? path.join(store.pdir(projectId), 'assets', name) : await flow.download2k({ url: sourceUrl, flowRef: img.flowRef, target: path.join(tam, base + '.png'), projectId, slot, isCanceled: () => workCanceled(projectId, stage, stopEpoch) });
      if (name) fs.copyFileSync(dl, path.join(tam, base + path.extname(dl))); else file = path.basename(dl);
    }
    if (!name) { file = file || have(); name = 'hq-' + img.flowRef + path.extname(file); fs.copyFileSync(path.join(tam, file), store.assetPath(projectId, name)); }
    await patch((st, pp) => {
      if (st.approved === img.file) {
        st.approved = name;
        st.hq = { status: 'done', for: img.file };
        completeHqStage(pp, stage, autoOn);
      } else if (st.hq?.status === 'done' && st.hq?.for === img.file) {
        // Việc lấy 2K nền của cả lượt đã thay approved bằng đúng bản 2K của ảnh này → coi như xong.
        completeHqStage(pp, stage, autoOn);
      }
      // ảnh đã chọn đã bị cắt từ bản 1K trước khi có 2K: không thay lặng lẽ, báo rõ để người dùng chọn lại
      else st.hq = { status: 'error', code: 'cropped', for: img.file, error: 'Ảnh đã được cắt từ bản 1K trước khi có bản 2K. Hãy bấm “Chọn ảnh này” lại ở ảnh bên dưới để lấy 2K, rồi cắt trên bản 2K.' };
    });
  } catch (e) {
    if (workCanceled(projectId, stage, stopEpoch)) {
      await patch((st) => { st.hq = { status: 'error', code: 'STOPPED', for: img.file, error: 'Đã dừng lấy bản 2K theo yêu cầu. Bấm "Tải 2K ngay" khi cần.' }; }).catch(() => {});
      return;
    }
    await patch((st) => { st.hq = { status: 'error', for: img.file, error: friendlyHqError(e), detail: e.message }; }).catch(() => {});
  }
}
const flowBrowserLabel = () => ((flow.listBrowsers ? flow.listBrowsers() : []).find((b) => b.id === (cfg.get().flowBrowser || 'chrome')) || {}).label || 'Google Chrome';
// Lý do lỗi lấy 2K nói bằng lời dễ hiểu (chi tiết kỹ thuật vẫn lưu ở "detail").
function friendlyHqError(e) {
  const m = String(e?.message || e);
  if (isFatalHqError(e?.code)) return m;
  if (/ENOENT|saveAs|artifact/i.test(m)) return `${flowBrowserLabel()} của tool bị gián đoạn khi nhận file (thường do có chương trình khác cùng điều khiển ${flowBrowserLabel()}). Bấm “Thử lại”.`;
  if (/Timeout|timeout/.test(m)) return 'Flow xử lý quá lâu hoặc mạng chậm. Bấm “Thử lại”.';
  if (/tạm dừng/.test(m)) return m;
  if (/đăng nhập|login/i.test(m)) return 'Chưa đăng nhập Flow. Bấm “Đăng nhập Flow” rồi thử lại.';
  return 'Không lấy được file 2K từ Flow (' + m.slice(0, 80) + '). Bấm “Thử lại”.';
}
// Lý do lưu ảnh 2K lỗi: Flow báo rõ (không tăng được độ phân giải / dự án mất) thì giữ đúng câu của Flow.
function friendlySave2kError(e) {
  const m = String(e?.message || e);
  if (isFatalHqError(e?.code)) return m;
  if (/ENOENT|saveAs|artifact/i.test(m)) return `${flowBrowserLabel()} của tool bị gián đoạn khi nhận file (thường do có chương trình khác cùng điều khiển ${flowBrowserLabel()}). Bấm “Lưu lại”.`;
  if (/Timeout|timeout|quá lâu/.test(m)) return 'Flow xử lý quá lâu hoặc mạng chậm. Bấm “Lưu lại”.';
  if (/đăng nhập|login/i.test(m)) return 'Chưa đăng nhập Flow. Bấm “Đăng nhập Flow” rồi lưu lại.';
  return 'Không lưu được ảnh 2K (' + m.slice(0, 90) + '). Bấm “Lưu lại”.';
}
app.post('/api/projects/:id/retry-hq', async (req, res) => {
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id); const stage = req.body.stage;
      const st = p && (stage === 1 ? p.s1 : stage === 2 ? p.s2 : null);
      if (!p || !st) return { code: 400, error: 'Không tìm thấy bước cần lấy 2K.' };
      const wanted = st.hq?.for || st.approved;
      const img = st.runs.flatMap((r) => r.images).find((i) => i.flowRef && (i.file === wanted || i.file === st.approved));
      if (!img) return { code: 400, error: 'Không tìm thấy ảnh gốc để lấy bản 2K.' };
      st.hq = { status: 'loading', for: img.file };
      pushProject(p);
      return { p, stage, img };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json({ ok: true });
    upgradeHq(out.p.id, out.stage, out.img);
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// Người dùng tự tải ảnh 2K bằng tay rồi đưa vào tool: nhận làm ảnh 2K của ảnh đã chọn (lưu vào _tam, bước sau dùng ảnh này)
app.post('/api/projects/:id/manual-hq', express.raw({ type: () => true, limit: '60mb' }), async (req, res) => {
  try {
    const stage = +req.query.stage;
    if (!req.body || req.body.length < 1000) return res.status(400).json({ error: 'File ảnh không hợp lệ.' });
    const size = imageDimensionsFromBuffer(req.body);
    if (!size) return res.status(400).json({ error: 'File không phải ảnh JPEG, PNG hoặc WebP hợp lệ.' });
    if (!is2kDimensions(size)) {
      return res.status(400).json({ error: `Ảnh ${size.width}×${size.height} chưa đạt 2K (cạnh dài ≥ 2048 px và cạnh ngắn ≥ 1024 px).` });
    }
    const ext = imageExtFromBuffer(req.body) || 'png';
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return { code: 404 };
      const st = stage === 1 ? p.s1 : stage === 2 ? p.s2 : null;
      if (!st || !st.approved) return { code: 400, error: 'Hãy chọn một ảnh trước.' };
      // Giữ liên kết tới ảnh gốc (đang chờ 2K) để "Thử lại"/tự động vẫn tìm đúng ảnh về sau.
      const forFile = st.hq?.for || st.approved;
      const name = store.saveAsset(p.id, req.body, ext);
      const tam = path.join(store.outputDirFor(p), '_tam'); fs.mkdirSync(tam, { recursive: true });
      fs.writeFileSync(path.join(tam, `buoc${stage}-tay.${ext}`), req.body);
      st.approved = name; st.hq = { status: 'done', for: forFile, manual: true };
      completeHqStage(p, stage, autoOn);
      delete p.cleaned;
      pushProject(p);
      return { ok: true };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
function isInside(dir, file) {
  if (!file) return false;
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function discardOldCleanFile(p, oldFile, newFile) {
  if (!oldFile || oldFile === newFile) return;
  const dir = path.join(store.outputDirFor(p), LOGO_OUTPUT_DIRNAME);
  if (isInside(dir, oldFile)) fs.rmSync(oldFile, { force: true });
}

// Hoàn tất Bước 3: xóa _tam, chỉ giữ ảnh 2K đã chọn — rồi MỚI bắt đầu Bước 4 (nếu bật).
app.post('/api/projects/:id/finish', async (req, res) => {
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return { code: 404 };
      if (!allStep3Saved(p)) return { code: 400, error: 'Cần chọn và lưu xong ảnh 2K cho tất cả các cảnh ở bước 3 trước.' };
      if (projectHasFlowWork(p)) return { code: 409, error: 'Dự án còn đang chạy hoặc đang tải ảnh 2K. Hãy đợi xong rồi dọn dẹp.' };
      const outDir = projectOutputDir(p);
      if (!outDir) return { code: 400, error: 'Đường dẫn thư mục kết quả không hợp lệ.' };
      fs.rmSync(path.join(outDir, '_tam'), { recursive: true, force: true });
      removeStaleTemp(outDir);
      removeStaleTemp(path.join(outDir, LOGO_OUTPUT_DIRNAME));
      p.cleaned = Date.now();
      p.maxStage = Math.max(p.maxStage || p.stage || 1, 4);
      p.stage = 4;
      p.autoGo = { to: 4, at: Date.now() };
      const startedLogo = ensureLogoRemovalState(p);
      pushProject(p);
      return { ok: true, startedLogo };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    if (out.startedLogo) queueLogoRemovalForEngine(req.params.id).catch((e) => appendLog('logo remove queue err: ' + (e?.message || e)));
    res.json({ ok: true, startedLogo: !!out.startedLogo });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
// xem ảnh 2K đã lưu của một cảnh ngay trong tool
app.get('/files/saved/:id/:sid', (req, res) => {
  const p = store.load(req.params.id);
  const sc = p?.s3.scenes.find((x) => x.id === req.params.sid);
  const clean = req.query.clean === '1';
  const t = clean ? sc?.logoRemoval?.cleanFile : sc?.chosen?.target;
  if (!t || !fs.existsSync(t)) return res.sendStatus(404);
  res.set('Cache-Control', 'no-store'); res.sendFile(t);
});

const logoRemoveQueue = [];
let logoRemoveActive = false;
let logoRemoveActiveKey = '';
let logoRemovePausedQuota = null; // { at, message }
const logoJobKey = (projectId, sceneId) => `${projectId}:${sceneId}`;

// Firefly free hiện chỉ 3 ảnh/ngày cho mỗi mail. Đạt giới hạn thì dừng hàng chờ,
// không mở ảnh kế và báo đúng lý do để người dùng đổi Gmail.
const fireflyDailyMessage = () => `Firefly đang dùng lượt free hàng ngày (tối đa ${cfg.fireflyDailyFree().limit} ảnh). Vui lòng đổi mail khác để tiếp tục.`;
function pauseForDailyFreeLimit() {
  logoRemovePausedQuota = { at: Date.now(), message: fireflyDailyMessage(), kind: 'daily' };
}
function setDailyQuotaOn(lr) {
  if (!lr) return false;
  lr.status = 'quota_blocked';
  lr.code = '';
  lr.error = fireflyDailyMessage();
  lr.note = lr.error;
  lr.updatedAt = Date.now();
  appendLogoPhase(lr, lr.note);
  return true;
}
function markSceneDailyQuota(projectId, sceneId) {
  return writeLock.run(() => {
    const p = store.load(projectId); const sc = p?.s3?.scenes?.find((s) => s.id === sceneId);
    if (!sc?.logoRemoval || !setDailyQuotaOn(sc.logoRemoval)) return;
    pushProject(p);
  });
}
// Đạt 3 ảnh thì đánh dấu ảnh kế tiếp (nếu có) để banner đổi mail hiện ngay trên giao diện.
function blockNextQueuedForDaily(p, doneSceneId) {
  const next = (p?.s3?.scenes || [])
    .filter((s) => s.id !== doneSceneId && ['queued', 'retrying'].includes(s.logoRemoval?.status))
    .sort((a, b) => sceneNo(p, a.id) - sceneNo(p, b.id))[0];
  return setDailyQuotaOn(next?.logoRemoval);
}

// Một thời điểm chỉ có ĐÚNG 1 cảnh được mở trên Firefly. Ảnh đang chờ bấm Chọn / đang tải
// vẫn giữ khóa: không được mở ảnh kế tiếp làm cùng lúc 3 tab Firefly.
function anyLogoJobWaiting() {
  for (const meta of store.list()) {
    const p = store.load(meta.id);
    // 'retrying' chỉ là ảnh đang xếp lại hàng chờ, CHƯA chiếm Firefly. Nếu tính cả nó ở đây,
    // hàng đợi tự chặn chính nó: bấm "Chạy tất cả" / "Làm lại" xong mọi ảnh đứng ở
    // "đang làm lại" mãi mà không ảnh nào được mở.
    if (p?.s3?.scenes?.some((s) => ['preparing', 'downloading', 'waiting_ok'].includes(s.logoRemoval?.status))) return true;
  }
  return false;
}
function releaseLogoJob(projectId, sceneId, pump = true) {
  const key = logoJobKey(projectId, sceneId);
  if (logoRemoveActiveKey === key || (!logoRemoveActiveKey && logoRemoveActive)) {
    logoRemoveActiveKey = '';
    logoRemoveActive = false;
  }
  if (pump) setImmediate(logoQueuePump);
}
function releaseLogoJobForProject(projectId) {
  if (!logoRemoveActiveKey.startsWith(projectId + ':')) return;
  releaseLogoJob(projectId, logoRemoveActiveKey.slice(projectId.length + 1));
}
function logoQueuePump() {
  if (logoRemoveActive || logoRemovePausedQuota || anyLogoJobWaiting()) return;
  while (logoRemoveQueue.length) {
    const next = logoRemoveQueue.shift();
    const p = store.load(next.projectId);
    const sc = p?.s3?.scenes?.find((s) => s.id === next.sceneId);
    // Bỏ job cũ nếu người dùng đã duyệt/bỏ qua/lỗi cảnh này từ trước.
    if (!p || !['queued', 'retrying'].includes(sc?.logoRemoval?.status)) continue;
    // CHỈ mở đúng ảnh đầu tiên chưa bấm Chọn/Bỏ qua. Ảnh số sau dù đã nằm trong
    // hàng đợi cũng phải đợi ảnh trước Chọn xong mới được chạy.
    const first = nextLogoScene(p);
    if (!first || first.id !== next.sceneId) continue;
    logoRemoveActive = true;
    logoRemoveActiveKey = logoJobKey(next.projectId, next.sceneId);
    // prepareLogoRemoval() chỉ nhả khóa khi lỗi / hết lượt. Khi ảnh đã tạo xong nó đứng ở
    // waiting_ok và GIỮ khóa cho đến khi người dùng bấm Chọn (hoặc Bỏ qua / Làm lại).
    prepareLogoRemoval(next.projectId, next.sceneId)
      .catch((e) => appendLog('logo remove prepare err: ' + (e?.message || e)));
    return;
  }
}
function enqueueLogoRemoval(projectId, sceneId) {
  if (logoRemoveQueue.some((j) => j.projectId === projectId && j.sceneId === sceneId)) return;
  logoRemoveQueue.push({ projectId, sceneId });
  logoQueuePump();
}
async function queueLogoRemoval(projectId) {
  await writeLock.run(() => {
    const p = store.load(projectId);
    if (!p || !shouldStartLogoRemoval(p)) return;
    ensureLogoRemovalState(p);
    // Xếp hàng theo đúng thứ tự ảnh 1, 2, 3, … chứ không theo thứ tự mảng (có thể bị xóa/chèn).
    for (const sc of p.s3.scenes.slice().sort((a, b) => sceneNo(p, a.id) - sceneNo(p, b.id))) {
      if (sc.logoRemoval && !sc.logoRemoval.engine) sc.logoRemoval.engine = 'firefly';
      if (['queued', 'retrying'].includes(sc.logoRemoval?.status) && sc.logoRemoval?.engine !== 'local') enqueueLogoRemoval(projectId, sc.id);
    }
    pushProject(p);
  });
}

// ---------- Xóa logo Local: AI cục bộ (LaMa) chạy song song tối đa 4 ảnh ----------
// Mỗi job chỉ chiếm 1 trong 4 "khe" CPU; ảnh còn lại nằm trong localLogoQueue chờ tới lượt.
// Không cần Gmail, không giới hạn lượt, không mở tab Firefly.
const localLogoQueue = [];
const localLogoActive = new Map(); // "projectId:sceneId" -> { projectId, sceneId }
const LOCAL_LOGO_CONCURRENCY = 4;
function localLogoCancelled(projectId, sceneId) {
  return canceledProjects.has(projectId) || canceledLogoScenes.has(logoSceneCancelKey(projectId, sceneId))
    || !logoRemovalEnabled() || logoEngine() !== 'local';
}
function localLogoPump() {
  while (localLogoActive.size < LOCAL_LOGO_CONCURRENCY && localLogoQueue.length) {
    const next = localLogoQueue.shift();
    const key = logoJobKey(next.projectId, next.sceneId);
    if (localLogoActive.has(key)) continue;
    const p = store.load(next.projectId);
    const sc = p?.s3?.scenes?.find((s) => s.id === next.sceneId);
    if (!p || !shouldStartLogoRemoval(p) || logoEngine() !== 'local') continue;
    if (!['queued', 'retrying'].includes(sc?.logoRemoval?.status)) continue;
    if (localLogoCancelled(next.projectId, next.sceneId)) continue;
    localLogoActive.set(key, { projectId: next.projectId, sceneId: next.sceneId });
    runLocalLogoScene(next.projectId, next.sceneId)
      .catch((e) => appendLog('local logo err: ' + (e?.message || e)))
      .finally(() => { localLogoActive.delete(key); setImmediate(localLogoPump); });
  }
}
function enqueueLocalLogo(projectId, sceneId) {
  const key = logoJobKey(projectId, sceneId);
  if (localLogoActive.has(key)) return;
  if (localLogoQueue.some((j) => j.projectId === projectId && j.sceneId === sceneId)) return;
  localLogoQueue.push({ projectId, sceneId });
  setImmediate(localLogoPump);
}
async function queueLocalLogoRemoval(projectId) {
  await writeLock.run(() => {
    const p = store.load(projectId);
    if (!p || !shouldStartLogoRemoval(p) || logoEngine() !== 'local') return;
    ensureLogoRemovalState(p);
    for (const sc of p.s3.scenes.slice().sort((a, b) => sceneNo(p, a.id) - sceneNo(p, b.id))) {
      if (['queued', 'retrying'].includes(sc.logoRemoval?.status)) enqueueLocalLogo(projectId, sc.id);
    }
    pushProject(p);
  });
  localLogoPump();
}
async function queueLogoRemovalForEngine(projectId) {
  if (logoEngine() === 'local') return queueLocalLogoRemoval(projectId);
  return queueLogoRemoval(projectId);
}
async function runLocalLogoScene(projectId, sceneId) {
  const prep = await writeLock.run(() => {
    const p = store.load(projectId);
    if (!p || !shouldStartLogoRemoval(p) || logoEngine() !== 'local') return null;
    const sc = p.s3.scenes.find((s) => s.id === sceneId);
    if (!sc?.chosen?.target || !fs.existsSync(sc.chosen.target)) {
      if (sc?.logoRemoval) {
        sc.logoRemoval.status = 'error';
        sc.logoRemoval.error = 'Không tìm thấy ảnh 2K Bước 3 để xóa logo.';
        sc.logoRemoval.note = sc.logoRemoval.error;
        appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
        sc.logoRemoval.updatedAt = Date.now();
        pushProject(p);
      }
      return null;
    }
    if (!sc.logoRemoval) sc.logoRemoval = normalizeLogoRemoval({ status: 'queued', sourceTarget: sc.chosen.target, createdAt: Date.now() });
    if (!['queued', 'retrying'].includes(sc.logoRemoval.status)) return null;
    sc.logoRemoval.engine = 'local';
    sc.logoRemoval.status = 'preparing';
    sc.logoRemoval.code = '';
    sc.logoRemoval.error = '';
    sc.logoRemoval.prepared = false;
    sc.logoRemoval.generated = false;
    sc.logoRemoval.cleanFile = '';
    sc.logoRemoval.sourceTarget = sc.chosen.target;
    sc.logoRemoval.note = 'AI cục bộ đang xóa logo (chạy tối đa 4 ảnh song song)…';
    appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
    sc.logoRemoval.updatedAt = Date.now();
    pushProject(p);
    return { imagePath: sc.chosen.target };
  });
  if (!prep) return;
  const onPhase = (note) => writeLock.run(() => {
    const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
    if (!sc?.logoRemoval || sc.logoRemoval.status !== 'preparing' || sc.logoRemoval.note === note) return;
    sc.logoRemoval.note = note; appendLogoPhase(sc.logoRemoval, note);
    sc.logoRemoval.updatedAt = Date.now(); pushProject(p);
  }).catch(() => {});
  try {
    const c = cfg.get();
    const result = await localLogo.inpaintFile({
      imagePath: prep.imagePath,
      mask: c.logoRemoveMask,
      brushSize: c.logoBrushSize,
      onProgress: onPhase,
      isCanceled: () => localLogoCancelled(projectId, sceneId),
    });
    if (localLogoCancelled(projectId, sceneId)) throw Object.assign(new Error('Đã dừng xóa logo theo yêu cầu.'), { code: 'STOPPED' });
    localLogo.storePrepared(projectId, sceneId, result);
    await writeLock.run(() => {
      const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
      if (!sc?.logoRemoval || sc.logoRemoval.status !== 'preparing') { localLogo.discardScene(projectId, sceneId); return; }
      sc.logoRemoval.status = 'waiting_ok';
      sc.logoRemoval.engine = 'local';
      sc.logoRemoval.generated = true;
      sc.logoRemoval.prepared = true;
      sc.logoRemoval.cleanFile = '';
      sc.logoRemoval.code = '';
      sc.logoRemoval.error = '';
      sc.logoRemoval.note = 'AI cục bộ đã xóa xong. Ảnh đang hiện trong khung “Ảnh đã xóa logo” để bạn xem; bấm “Chọn” để lưu vào anhdaxoalogo.';
      appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
      sc.logoRemoval.updatedAt = Date.now();
      pushProject(p);
    });
  } catch (e) {
    await writeLock.run(() => {
      const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
      if (!sc?.logoRemoval || sc.logoRemoval.status !== 'preparing') return;
      sc.logoRemoval.status = 'error';
      sc.logoRemoval.code = e?.code || '';
      sc.logoRemoval.error = e?.message || 'Lỗi xóa logo cục bộ.';
      sc.logoRemoval.note = sc.logoRemoval.error;
      appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
      sc.logoRemoval.updatedAt = Date.now();
      pushProject(p);
    });
  }
}

// Bấm “Chọn” ở chế độ Local: ảnh AI đã nằm sẵn trong _tamanhxoalogo / RAM → ghi sang anhdaxoalogo.
async function downloadLogoRemovalLocal(projectId, sceneId) {
  const out = await writeLock.run(() => {
    const p = store.load(projectId); if (!p) return { code: 404 };
    const sc = p.s3.scenes.find((s) => s.id === sceneId);
    const lr = sc?.logoRemoval;
    if (!lr) return { code: 400, error: 'Cảnh này chưa có trạng thái xóa logo.' };
    if (lr.status !== 'waiting_ok') return { code: 400, error: 'Chỉ có thể chọn ảnh đang chờ bạn bấm “Chọn”.' };
    const prep = localLogo.preparedImage(projectId, sceneId);
    if (!prep?.buffer?.length) return { code: 400, error: 'Ảnh xem trước đã hết. Bấm “Làm lại” để tạo lại ảnh này.' };
    const target = logoCleanTargetPath(p, sceneId);
    fs.writeFileSync(target, prep.buffer);
    const oldClean = lr.cleanFile;
    discardOldCleanFile(p, oldClean, target);
    lr.status = 'approved';
    lr.engine = 'local';
    lr.cleanFile = target;
    lr.prepared = false;
    lr.code = '';
    lr.error = '';
    lr.note = 'Đã lưu ảnh sạch vào thư mục anhdaxoalogo.';
    appendLogoPhase(lr, lr.note);
    lr.updatedAt = Date.now();
    cleanupLogoOriginalsIfComplete(p);
    cleanupLogoPreviewIfComplete(p);
    pushProject(p);
    return { ok: true };
  });
  if (out?.code) return out;
  localLogo.discardScene(projectId, sceneId);
  localLogoPump();
  maybeAutoSendTelegram(projectId).catch(() => {});
  return { ok: true };
}

// “Chọn tất cả” (chỉ có ở Local): chỉ chạy khi MỌI ảnh đã xử lý xong (chờ Chọn / đã Chọn / bỏ qua).
async function approveAllLocalLogo(projectId) {
  const out = await writeLock.run(() => {
    const p = store.load(projectId); if (!p) return { code: 404 };
    if (!shouldStartLogoRemoval(p)) return { code: 400, error: 'Hãy hoàn tất Bước 3: bấm “Tải hết ảnh về & Dọn dẹp” rồi mới xóa logo.' };
    const scenes = (p.s3.scenes || []).slice().sort((a, b) => sceneNo(p, a.id) - sceneNo(p, b.id));
    if (!scenes.length) return { code: 400, error: 'Chưa có ảnh nào để chọn.' };
    const pending = scenes.filter((s) => !['waiting_ok', 'approved', 'skipped'].includes(s.logoRemoval?.status));
    if (pending.length) return { code: 409, error: `Còn ${pending.length} ảnh chưa xử lý xong. Hãy đợi tất cả ảnh hoàn tất rồi mới bấm “Chọn tất cả”.` };
    const waiting = scenes.filter((s) => s.logoRemoval?.status === 'waiting_ok');
    if (!waiting.length) return { code: 400, error: 'Không còn ảnh nào đang chờ Chọn.' };
    const prepared = new Map();
    for (const sc of waiting) {
      const prep = localLogo.preparedImage(projectId, sc.id);
      if (!prep?.buffer?.length) return { code: 409, error: `Ảnh xem trước của ảnh ${String(scSceneNo(p, sc.id)).padStart(2, '0')} đã hết. Bấm “Làm lại” trên ảnh đó rồi thử lại.` };
      prepared.set(sc.id, prep);
    }
    let saved = 0;
    for (const sc of waiting) {
      const lr = sc.logoRemoval;
      const target = logoCleanTargetPath(p, sc.id);
      fs.writeFileSync(target, prepared.get(sc.id).buffer);
      discardOldCleanFile(p, lr.cleanFile, target);
      lr.status = 'approved';
      lr.engine = 'local';
      lr.cleanFile = target;
      lr.prepared = false;
      lr.code = '';
      lr.error = '';
      lr.note = 'Bạn đã bấm “Chọn tất cả”: ảnh sạch được giữ trong anhdaxoalogo.';
      appendLogoPhase(lr, lr.note);
      lr.updatedAt = Date.now();
      saved++;
    }
    cleanupLogoOriginalsIfComplete(p);
    cleanupLogoPreviewIfComplete(p);
    pushProject(p);
    return { ok: true, saved };
  });
  if (out?.code) return out;
  for (const sc of store.load(projectId)?.s3?.scenes || []) localLogo.discardScene(projectId, sc.id);
  localLogoPump();
  maybeAutoSendTelegram(projectId).catch(() => {});
  return { ok: true, saved: out.saved };
}
function scSceneNo(p, sceneId) { return sceneNo(p, sceneId); }

async function prepareLogoRemoval(projectId, sceneId) {
  const dailyBefore = cfg.fireflyDailyFree();
  // Qua nửa đêm bộ đếm tự reset: không giữ cờ tạm dừng của ngày hôm trước.
  if (logoRemovePausedQuota?.kind === 'daily' && dailyBefore.count < dailyBefore.limit) logoRemovePausedQuota = null;
  if (logoRemovePausedQuota) return;
  if (dailyBefore.count >= dailyBefore.limit) {
    pauseForDailyFreeLimit();
    await markSceneDailyQuota(projectId, sceneId);
    releaseLogoJob(projectId, sceneId);
    return;
  }
  const prep = await writeLock.run(() => {
    const p = store.load(projectId);
    if (!p || !shouldStartLogoRemoval(p)) return null;
    const sc = p.s3.scenes.find((s) => s.id === sceneId);
    if (!sc?.chosen?.target || !fs.existsSync(sc.chosen.target)) {
      if (sc?.logoRemoval) { sc.logoRemoval.status = 'error'; sc.logoRemoval.error = 'Không tìm thấy ảnh 2K Bước 3 để xóa logo.'; sc.logoRemoval.updatedAt = Date.now(); pushProject(p); }
      return null;
    }
    if (!sc.logoRemoval) sc.logoRemoval = normalizeLogoRemoval({ status: 'queued', sourceTarget: sc.chosen.target, createdAt: Date.now() });
    if (['waiting_ok', 'downloading', 'approved', 'skipped', 'error', 'quota_blocked', 'stopped'].includes(sc.logoRemoval.status)) return null;
    sc.logoRemoval.engine = 'firefly';
    sc.logoRemoval.status = 'preparing';
    sc.logoRemoval.generated = false; // mỗi lần tạo mới là một lượt Firefly mới
    sc.logoRemoval.code = '';
    sc.logoRemoval.error = '';
    const pos = logoQueuePosition(p, sceneId);
    sc.logoRemoval.note = `Đang chuẩn bị xóa logo trên Firefly${pos ? ` (ảnh ${pos})` : ''}…`;
    appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
    sc.logoRemoval.sourceTarget = sc.chosen.target;
    sc.logoRemoval.updatedAt = Date.now();
    pushProject(p);
    return { imagePath: sc.chosen.target };
  });
  if (!prep) { releaseLogoJob(projectId, sceneId); return; }
  try {
    await firefly.prepareScene({
      projectId, sceneId, imagePath: prep.imagePath,
      isCanceled: () => logoIsCanceled(projectId, sceneId),
      onPhase: (note) => writeLock.run(() => {
        const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
        if (!sc?.logoRemoval || sc.logoRemoval.status !== 'preparing') return;
        sc.logoRemoval.note = note; appendLogoPhase(sc.logoRemoval, note);
        sc.logoRemoval.updatedAt = Date.now(); pushProject(p);
      }).catch(() => {}),
    });
    // Firefly vừa báo hoàn tất: chỉ GIỮ bytes trong RAM để app hiện vào khung xem trước.
    // CHƯA ghi ra anhdaxoalogo — chỉ bấm “Chọn” mới lưu (không còn lỗi saveAs file tạm).
    await firefly.holdPrepared({
      projectId, sceneId,
      isCanceled: () => logoIsCanceled(projectId, sceneId),
      onPhase: (note) => writeLock.run(() => {
        const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
        if (!sc?.logoRemoval || sc.logoRemoval.status !== 'preparing') return;
        sc.logoRemoval.note = note; appendLogoPhase(sc.logoRemoval, note);
        sc.logoRemoval.updatedAt = Date.now(); pushProject(p);
      }).catch(() => {}),
    });
    await writeLock.run(() => {
      const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
      if (!sc?.logoRemoval || sc.logoRemoval.status !== 'preparing') return;
      sc.logoRemoval.status = 'waiting_ok';
      // Mốc ảnh ĐÃ tạo xong: ảnh đang nằm trong khung xem trước, đợi người dùng bấm Chọn mới ghi đĩa.
      sc.logoRemoval.generated = true;
      sc.logoRemoval.cleanFile = '';
      sc.logoRemoval.prepared = true;
      sc.logoRemoval.note = 'Firefly đã hoàn tất. Ảnh đang hiện trong khung “Ảnh đã xóa logo” để bạn xem; bấm “Chọn” để tải về anhdaxoalogo.';
      appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
      sc.logoRemoval.code = '';
      sc.logoRemoval.error = '';
      sc.logoRemoval.updatedAt = Date.now();
      // Mỗi ảnh tạo thành công tiêu 1 lượt free của ngày hôm nay; làm lại cùng ảnh không tính thêm.
      const today = cfg.todayKey();
      if (sc.logoRemoval.fireflyCountedOn !== today) {
        cfg.consumeFireflyDailyFree();
        sc.logoRemoval.fireflyCountedOn = today;
      }
      const usedNow = cfg.fireflyDailyFree();
      if (usedNow.count >= usedNow.limit) {
        pauseForDailyFreeLimit();
        blockNextQueuedForDaily(p, sceneId);
      }
      pushProject(p);
    });
  } catch (e) {
    const quota = e?.code === 'FIREFLY_QUOTA' || /hết lượt|quota|generative credits|limit reached|nâng cấp.*(?:trả phí|premium|paid)|upgrade.*paid plan/i.test(String(e?.message || ''));
    await writeLock.run(() => {
      const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
      if (!sc?.logoRemoval || sc.logoRemoval.status !== 'preparing') return;
      sc.logoRemoval.status = quota ? 'quota_blocked' : 'error';
      sc.logoRemoval.code = e?.code || '';
      sc.logoRemoval.error = quota ? 'Firefly đang dùng lượt free hàng ngày và đã hết. Vui lòng đổi mail khác rồi tiếp tục.' : (e?.message || 'Lỗi xóa logo.');
      sc.logoRemoval.note = sc.logoRemoval.error;
      appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
      sc.logoRemoval.updatedAt = Date.now();
      pushProject(p);
    });
    if (quota) {
      // Giữ hàng đợi lại, không bỏ cảnh của dự án khác; chỉ tạm dừng cho đến khi user đổi tài khoản.
      logoRemovePausedQuota = { at: Date.now(), message: 'Firefly đang dùng lượt free hàng ngày và đã hết. Vui lòng đổi mail khác rồi tiếp tục.' };
      await firefly.closeIdleNow().catch(() => {}); // hết lượt thì đóng Chrome ngay, không chờ hẹn ấm máy
    }
    // Lỗi/hết lượt là trạng thái cuối của ảnh này: nhả khóa để không chặn vĩnh viễn hàng đợi.
    releaseLogoJob(projectId, sceneId);
  }
}

async function downloadLogoRemoval(projectId, sceneId) {
  const prep = await writeLock.run(() => {
    const p = store.load(projectId); if (!p) return { code: 404 };
    const sc = p.s3.scenes.find((s) => s.id === sceneId);
    if (!sc?.logoRemoval) return { code: 400, error: 'Cảnh này chưa có trạng thái xóa logo.' };
    if (sc.logoRemoval.status !== 'waiting_ok') return { code: 400, error: 'Chỉ có thể tải xuống khi cảnh đang chờ bạn bấm “Chọn”.' };
    // Ảnh sạch đã tự tải xong lúc Firefly tạo ảnh: bấm Chọn chỉ duyệt, không tải lại lần 2.
    if (sc.logoRemoval.cleanFile && fs.existsSync(sc.logoRemoval.cleanFile)) {
      sc.logoRemoval.status = 'approved';
      sc.logoRemoval.code = '';
      sc.logoRemoval.error = '';
      sc.logoRemoval.note = 'Bạn đã bấm “Chọn”: ảnh sạch được giữ trong anhdaxoalogo.';
      appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
      sc.logoRemoval.updatedAt = Date.now();
      cleanupLogoOriginalsIfComplete(p);
      cleanupLogoPreviewIfComplete(p);
      pushProject(p);
      return { ready: true };
    }
    const target = logoCleanTargetPath(p, sceneId);
    const oldClean = sc.logoRemoval.cleanFile;
    sc.logoRemoval.status = 'downloading';
    sc.logoRemoval.code = '';
    sc.logoRemoval.error = '';
    sc.logoRemoval.note = 'Đang tải ảnh sạch từ Firefly…';
    appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
    sc.logoRemoval.updatedAt = Date.now();
    pushProject(p);
    return { target, source: sc.chosen?.target, oldClean, prepared: !!sc.logoRemoval.prepared };
  });
  if (prep.code) return prep;
  if (prep.ready) {
    await firefly.discardScene({ projectId, sceneId }).catch(() => {});
    releaseLogoJob(projectId, sceneId);
    maybeAutoSendTelegram(projectId).catch(() => {});
    return { ok: true };
  }
  try {
    const srcSizeForMatch = prep.source && fs.existsSync(prep.source) ? imageDimensions(prep.source) : null;
    const opts = {
      projectId, sceneId, targetPath: prep.target,
      matchSize: srcSizeForMatch,
      // Lỗi/hết lượt/tạm dừng: Firefly đóng tab ngay, không giữ Chrome ăn RAM.
      isCanceled: () => logoIsCanceled(projectId, sceneId),
      onPhase: (note) => writeLock.run(() => {
        const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
        if (!sc?.logoRemoval || sc.logoRemoval.status !== 'downloading') return;
        sc.logoRemoval.note = note; appendLogoPhase(sc.logoRemoval, note);
        sc.logoRemoval.updatedAt = Date.now(); pushProject(p);
      }).catch(() => {}),
    };
    // Ảnh mới: bytes đã giữ lúc Firefly báo xong → chỉ ghi đĩa, không bấm tải lần 2.
    // Dự án cũ chưa có ảnh giữ sẵn vẫn đi đường downloadPrepared như trước.
    const result = prep.prepared ? await firefly.savePrepared(opts) : await firefly.downloadPrepared(opts);
    await writeLock.run(() => {
      const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
      if (!sc?.logoRemoval) return;
      // Người dùng đã bấm "Dừng" trong lúc tải: bỏ kết quả vừa tải, giữ nguyên trạng thái đã dừng.
      if (sc.logoRemoval.status !== 'downloading') { try { fs.rmSync(result.file, { force: true }); } catch (_) {} return; }
      // Ảnh sạch đã được fitImageToSize ép đúng kích thước gốc ở trên; giữ ngưỡng cũ làm
      // phương án dự phòng nếu canvas không chạy được (vẫn ưu tiên không hỏng lượt đã tạo).
      const srcSize = srcSizeForMatch;
      const is916 = Math.abs(result.width / result.height - 9 / 16) < 0.01;
      const okSize = !srcSize
        || (result.width === srcSize.width && result.height === srcSize.height)
        || (result.width <= srcSize.width && result.height <= srcSize.height && is916);
      if (!okSize) {
        sc.logoRemoval.status = 'error';
        sc.logoRemoval.error = `Ảnh tải về ${result.width}×${result.height} khác kích thước gốc ${srcSize.width}×${srcSize.height}.`;
        sc.logoRemoval.note = sc.logoRemoval.error;
        try { fs.rmSync(result.file, { force: true }); } catch (_) {}
        sc.logoRemoval.updatedAt = Date.now();
        pushProject(p);
        return;
      }
      discardOldCleanFile(p, prep.oldClean, result.file);
      sc.logoRemoval.status = 'approved';
      sc.logoRemoval.cleanFile = result.file;
      sc.logoRemoval.prepared = false;
      sc.logoRemoval.code = '';
      sc.logoRemoval.error = '';
      sc.logoRemoval.note = 'Đã lưu ảnh sạch vào thư mục anhdaxoalogo.';
      appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
      sc.logoRemoval.updatedAt = Date.now();
      cleanupLogoOriginalsIfComplete(p);
      cleanupLogoPreviewIfComplete(p);
      pushProject(p);
    });
    await firefly.discardScene({ projectId, sceneId }).catch(() => {});
    // Ảnh này đã xong: mới được mở ảnh kế tiếp trong hàng đợi.
    releaseLogoJob(projectId, sceneId);
    // Cả dự án vừa xong ảnh cuối → tự gửi Telegram (nếu đã bật và nhập Chat ID).
    maybeAutoSendTelegram(projectId).catch(() => {});
    return { ok: true };
  } catch (e) {
    const quota = e?.code === 'FIREFLY_QUOTA' || /hết lượt|quota|generative credits|limit reached|nâng cấp.*(?:trả phí|premium|paid)|upgrade.*paid plan/i.test(String(e?.message || ''));
    await writeLock.run(() => {
      const p = store.load(projectId); const sc = p?.s3.scenes.find((s) => s.id === sceneId);
      if (!sc?.logoRemoval) return;
      // Người dùng đã bấm "Dừng" trong lúc ảnh đang chạy: giữ nguyên trạng thái đã dừng,
      // không biến thành lỗi đỏ (lỗi chỉ là hệ quả của việc đóng tab Firefly).
      if (sc.logoRemoval.status === 'stopped') return;
      sc.logoRemoval.status = quota ? 'quota_blocked' : 'error';
      // Tab Firefly đã đóng ngay: không còn ảnh để tải lại, sẽ tạo lại đúng ảnh này bằng Gmail mới.
      sc.logoRemoval.generated = false;
      sc.logoRemoval.code = e?.code || '';
      sc.logoRemoval.error = quota ? 'Firefly đang dùng lượt free hàng ngày và đã hết. Vui lòng đổi mail khác rồi tiếp tục.' : (e?.message || 'Lỗi tải ảnh sạch.');
      sc.logoRemoval.note = quota
        ? 'Firefly đã đóng tab để nhẹ RAM. Đăng nhập Gmail khác rồi bấm “Đã đổi Gmail khác, tiếp tục”; tool tạo lại đúng ảnh này, không làm lại ảnh cũ.'
        : sc.logoRemoval.error;
      appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
      sc.logoRemoval.updatedAt = Date.now();
      pushProject(p);
    });
    if (quota) {
      logoRemovePausedQuota = { at: Date.now(), message: 'Firefly đang dùng lượt free hàng ngày và đã hết. Vui lòng đổi mail khác rồi tiếp tục.' };
      await firefly.closeIdleNow().catch(() => {});
    }
    releaseLogoJob(projectId, sceneId);
    return { code: 400, error: e?.message || 'Lỗi tải ảnh sạch.' };
  }
}

async function save2k(projectId, sceneId, img, targetOverride = null, runIdOverride = null, imageIdOverride = null) {
  const stopEpoch = stopEpochOf(projectId, 3);
  const sceneStopEpoch = stopSceneEpochOf(projectId, 3, sceneId);
  const initial = store.load(projectId);
  const sc0 = initial?.s3.scenes.find((x) => x.id === sceneId);
  if (!sc0) return;
  const pickId = { runId: runIdOverride || sc0.chosen?.runId, imageId: imageIdOverride || img.id };
  const target0 = targetOverride || sc0.chosen?.target || (Array.isArray(sc0.chosens) ? (sc0.chosens.find((c)=>c.runId===pickId.runId&&c.imageId===pickId.imageId)?.target) : null);
  if (!pickId.runId || !pickId.imageId || !target0) return;
  const identity = { runId: pickId.runId, imageId: pickId.imageId, target: target0 };
  const findPick = (sc) => {
    if (!sc) return null;
    if (Array.isArray(sc.chosens)) {
      const m = sc.chosens.find((c) => c.runId === identity.runId && c.imageId === identity.imageId && c.target === identity.target);
      if (m) return m;
    }
    const ch = sc.chosen;
    if (ch && ch.runId === identity.runId && ch.imageId === identity.imageId && ch.target === identity.target) return ch;
    return null;
  };
  const isCurrent = (requireSaving = false) => {
    const p = store.load(projectId);
    const sc = p?.s3.scenes.find((x) => x.id === sceneId);
    const choice = findPick(sc);
    return choice && (!requireSaving || choice.status === 'saving') ? p : null;
  };
  const ext = path.extname(identity.target) || '.png';
  const stem = identity.target.slice(0, -ext.length);
  const tempTarget = `${stem}.pending-${identity.runId}-${identity.imageId}-${store.uid(3)}${ext}`;
  let downloaded = null;
  try {
    const p = isCurrent();
    if (!p) return;
    const sc = p.s3.scenes.find((x) => x.id === sceneId);
    const cached = img.flowRef ? findHq(projectId, img.flowRef) : null;
    const chosenRun = sc?.runs?.find((r) => r.id === identity.runId);
    const sourceUrl = chosenRun?.flowUrl || sc.flowUrl;
    if (cached) {
      const src = store.assetPath(projectId, cached);
      downloaded = `${tempTarget}.cached${path.extname(src) || ext}`;
      fs.copyFileSync(src, downloaded);
    } else {
      const slot = await slotForProjectTask(projectId, () => workCanceled(projectId, 3, stopEpoch, sceneId, sceneStopEpoch));
      downloaded = await flow.download2k({ url: sourceUrl, flowRef: img.flowRef, target: tempTarget, projectId, slot, isCanceled: () => workCanceled(projectId, 3, stopEpoch, sceneId, sceneStopEpoch) });
    }
    if (!downloaded || !fs.existsSync(downloaded)) throw new Error('Flow không trả về file 2K.');
    const size = imageDimensions(downloaded);
    if (!is2kDimensions(size)) throw new Error(`File tải về ${size ? size.width + '×' + size.height : 'không đọc được'} chưa đạt 2K.`);
    if (!isCurrent()) return;
    const finalTarget = `${stem}${path.extname(downloaded) || ext}`;
    const tmpFinal = `${finalTarget}.part-${store.uid(3)}`;
    fs.copyFileSync(downloaded, tmpFinal);
    fs.renameSync(tmpFinal, finalTarget);
    await writeLock.run(() => {
      const latest = isCurrent();
      if (!latest) { fs.rmSync(finalTarget, { force: true }); return; }
      const sc2 = latest.s3.scenes.find((x) => x.id === sceneId);
      const current = findPick(sc2);
      if (!current) { fs.rmSync(finalTarget, { force: true }); return; }
      current.status = 'saved';
      current.target = finalTarget;
      delete current.error;
      if (sc2.chosen && sc2.chosen.runId === identity.runId && sc2.chosen.imageId === identity.imageId) {
        sc2.chosen.status = 'saved'; sc2.chosen.target = finalTarget; delete sc2.chosen.error;
      }
      pushProject(latest);
    });
  } catch (e) {
    const stopped = workCanceled(projectId, 3, stopEpoch, sceneId, sceneStopEpoch);
    await writeLock.run(() => {
      const latest = isCurrent(true);
      if (!latest) return;
      const sc2 = latest.s3.scenes.find((x) => x.id === sceneId);
      const current = findPick(sc2);
      if (!current) return;
      if (stopped) {
        current.status = 'error';
        current.code = 'STOPPED';
        current.error = 'Đã dừng lưu ảnh 2K theo yêu cầu.';
        delete current.log;
      } else {
        current.status = 'error';
        current.code = isFatalHqError(e?.code) ? e.code : 'SAVE_2K';
        current.error = friendlySave2kError(e);
        current.log = e.log || null;
      }
      pushProject(latest);
    });
  } finally {
    for (const f of [downloaded, tempTarget]) {
      try { if (f && fs.existsSync(f)) fs.rmSync(f, { force: true }); } catch (_) {}
    }
  }
}

app.post('/api/projects/:id/retry-save', async (req, res) => {
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id);
      const s = p?.s3.scenes.find((x) => x.id === req.body.sceneId);
      if (!s) return { code: 400, error: 'Không tìm thấy cảnh.' };
      const picks = Array.isArray(s.chosens) && s.chosens.length ? s.chosens : (s.chosen ? [s.chosen] : []);
      if (!picks.length) return { code: 400, error: 'Không tìm thấy ảnh đã chọn để lưu lại.' };
      const toRetry = picks.filter((c) => c.status !== 'saved');
      const list = (toRetry.length ? toRetry : picks);
      const jobs = [];
      for (const c of list) {
        const img = s?.runs.find((r) => r.id === c.runId)?.images.find((i) => i.id === c.imageId);
        if (!img) continue;
        if (!c.target) c.target = sceneTargetPath(p, s.id, picks.indexOf(c));
        c.status = 'saving'; delete c.error; delete c.code;
        if (s.chosen && s.chosen.runId === c.runId && s.chosen.imageId === c.imageId) { s.chosen.status = 'saving'; delete s.chosen.error; delete s.chosen.code; }
        jobs.push({ img, target: c.target, runId: c.runId, imageId: c.imageId });
      }
      if (!jobs.length) return { code: 400, error: 'Không tìm thấy ảnh đã chọn để lưu lại.' };
      delete p.cleaned; // ảnh 2K sắp đổi → phải tải/dọn lại mới sang Bước 4
      if (s.logoRemoval && s.logoRemoval.status !== 'approved') s.logoRemoval = null;
      pushProject(p);
      return { p, s, jobs };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json({ ok: true });
    for (const job of out.jobs) save2k(out.p.id, out.s.id, job.img, job.target, job.runId, job.imageId);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/projects/:id/logo-remove/ok', async (req, res) => {
  try {
    const { sceneId } = req.body || {};
    if (logoEngine() === 'local') {
      const result = await downloadLogoRemovalLocal(req.params.id, sceneId);
      if (result?.code) return res.status(result.code).json({ error: result.error });
      res.json({ ok: true });
      return;
    }
    const result = await downloadLogoRemoval(req.params.id, sceneId);
    if (result?.code) return res.status(result.code).json({ error: result.error });
    // Ảnh này đã Chọn xong → xếp ảnh kế tiếp CHƯA Chọn vào hàng đợi (nếu có).
    await queueLogoRemoval(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// “Chọn tất cả” Bước 4 — chỉ có ở chế độ Xóa logo Local.
app.post('/api/projects/:id/logo-remove/ok-all', async (req, res) => {
  try {
    if (logoEngine() !== 'local') return res.status(400).json({ error: '“Chọn tất cả” chỉ dùng cho Xóa logo Local.' });
    const result = await approveAllLocalLogo(req.params.id);
    if (result?.code) return res.status(result.code).json({ error: result.error });
    res.json({ ok: true, saved: result.saved });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// “Chạy tất cả” Bước 4: đưa MỌI ảnh chưa xong vào hàng chờ theo đúng số 01, 02, 03…
// Tool vẫn mở từng ảnh một; đạt 3 ảnh/mail thì dừng và báo đổi Gmail (không tự tăng lượt).
// Ảnh đã có ảnh sạch (approved/skipped) KHÔNG bao giờ bị đưa lại vào hàng đợi.
app.post('/api/projects/:id/logo-remove/run-all', async (req, res) => {
  try {
    if (logoEngine() === 'local') {
      const out = await writeLock.run(() => {
        const p = store.load(req.params.id); if (!p) return { code: 404 };
        if (!shouldStartLogoRemoval(p)) return { code: 400, error: 'Hãy hoàn tất Bước 3: bấm “Tải hết ảnh về & Dọn dẹp” rồi mới xóa logo.' };
        ensureLogoRemovalState(p);
        let queued = 0;
        const ordered = p.s3.scenes.slice().sort((a, b) => sceneNo(p, a.id) - sceneNo(p, b.id));
        for (const sc of ordered) {
          if (logoSceneDone(p, sc)) continue; // đã Chọn/Bỏ qua: giữ nguyên
          const lr = sc.logoRemoval;
          const st = lr?.status;
          // Ảnh Local đang chạy / đang chờ Chọn / đã xếp hàng: giữ nguyên, không tạo lại.
          if (lr?.engine === 'local' && ['preparing', 'downloading', 'waiting_ok', 'queued', 'retrying'].includes(st)) {
            if (['queued', 'retrying'].includes(st)) { clearLogoSceneCancel(p.id, sc.id); queued++; }
            continue;
          }
          resetLogoSceneForRetry(sc, 'Chạy tất cả: AI cục bộ xóa logo', 'retrying');
          sc.logoRemoval.engine = 'local';
          clearLogoSceneCancel(p.id, sc.id);
          queued++;
        }
        pushProject(p);
        return { queued };
      });
      if (out.code) return res.status(out.code).json({ error: out.error });
      // Cửa sổ Chrome riêng của Local hiện trang tiến trình (không cần đăng nhập).
      await localLogo.openWindow(req.params.id).catch(() => {});
      await queueLocalLogoRemoval(req.params.id);
      res.json({ ok: true, queued: out.queued });
      return;
    }
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return { code: 404 };
      if (!shouldStartLogoRemoval(p)) return { code: 400, error: 'Hãy hoàn tất Bước 3: bấm “Tải hết ảnh về & Dọn dẹp” rồi mới xóa logo.' };
      ensureLogoRemovalState(p);
      const daily = cfg.fireflyDailyFree();
      // Qua ngày mới thì cờ tạm dừng của hôm trước không còn ý nghĩa.
      if (logoRemovePausedQuota?.kind === 'daily' && daily.count < daily.limit) logoRemovePausedQuota = null;
      let queued = 0;
      const ordered = p.s3.scenes.slice().sort((a, b) => sceneNo(p, a.id) - sceneNo(p, b.id));
      // Ảnh đầu tiên CHƯA bấm Chọn/Bỏ qua phải chạy trước, kể cả đang lỗi/hết lượt/đã dừng.
      // Ảnh số sau chỉ được xếp hàng chờ, chưa được mở khi ảnh trước chưa xong.
      const first = nextLogoScene(p);
      for (const sc of ordered) {
        if (logoSceneDone(p, sc)) continue; // đã Chọn/Bỏ qua: giữ nguyên
        const st = sc.logoRemoval?.status;
        // Đang chạy thật hoặc đang chờ bấm Chọn: không tạo lại, nhưng vẫn chặn ảnh sau.
        if (['preparing', 'downloading', 'waiting_ok'].includes(st)) continue;
        const isFirst = !!first && first.id === sc.id;
        if (!st || ['error', 'stopped', 'quota_blocked'].includes(st)) {
          resetLogoSceneForRetry(sc, isFirst
            ? 'Chạy tất cả: làm lại đúng ảnh đầu tiên chưa bấm Chọn'
            : 'Chờ ảnh trước bấm Chọn rồi mới chạy ảnh này',
          // Chỉ ảnh đầu tiên mới "đang làm lại"; ảnh sau để "chờ hàng đợi" cho đúng thực tế.
          isFirst ? 'retrying' : 'queued');
        }
        clearLogoSceneCancel(p.id, sc.id);
        if (['queued', 'retrying'].includes(sc.logoRemoval?.status)) queued++;
      }
      pushProject(p);
      return { queued };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    // Bấm Chạy tất cả là Chrome phải gập về nền ngay, kể cả lúc đang mở để đổi Gmail.
    await firefly.background().catch(() => {});
    await queueLogoRemoval(req.params.id);
    res.json({ ok: true, queued: out.queued });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Người dùng bấm "Dừng" ở Bước 4: dừng các ảnh đang chạy/đang chờ xóa logo, giữ nguyên ảnh đã xong.
// Gửi kèm sceneId thì chỉ dừng đúng ảnh đó, các ảnh khác trong hàng đợi vẫn chạy tiếp.
// Ảnh đã tạo nhưng chưa bấm Chọn (waiting_ok) vẫn giữ để người dùng xem/chọn; chỉ dừng việc đang chạy.
app.post('/api/projects/:id/logo-remove/stop', async (req, res) => {
  try {
    const projectId = req.params.id;
    const onlySceneId = req.body?.sceneId || null;
    const out = await writeLock.run(() => {
      const p = store.load(projectId);
      if (!p) return { code: 404 };
      let stopped = 0; const sceneIds = [];
      for (const sc of p.s3.scenes) {
        if (onlySceneId && sc.id !== onlySceneId) continue;
        const lr = sc.logoRemoval;
        if (!lr || !['queued', 'retrying', 'preparing', 'downloading'].includes(lr.status)) continue;
        cancelLogoScene(projectId, sc.id);
        sceneIds.push(sc.id);
        lr.status = 'stopped';
        lr.code = 'STOPPED';
        lr.error = '';
        lr.prepared = false;
        lr.note = onlySceneId
          ? 'Đã dừng xóa logo ảnh này theo yêu cầu. Bấm "Tiếp tục" trên ảnh này để làm tiếp.'
          : 'Đã dừng xóa logo theo yêu cầu. Bấm "Tiếp tục chạy" để làm tiếp các ảnh đã dừng.';
        appendLogoPhase(lr, lr.note);
        lr.updatedAt = Date.now();
        stopped++;
      }
      if (stopped) pushProject(p);
      return { stopped, sceneIds };
    });
    if (out.code) return res.status(404).json({ error: 'Không tìm thấy dự án.' });
    if (out.stopped) {
      if (logoEngine() === 'local') {
        // Ảnh Local đang chạy sẽ thấy cờ hủy sau khi AI trả kết quả rồi tự nhả khe; ảnh chờ bị bỏ khỏi hàng đợi.
        localLogoPump();
      } else {
        // Đóng tab Firefly của đúng các ảnh vừa dừng để thoát ngay cả khi Firefly đang chờ mạng.
        await firefly.cancelScenes(projectId, out.sceneIds).catch(() => {});
        // Chỉ nhả khóa của đúng ảnh vừa dừng; ảnh khác trong dự án đang chờ Chọn vẫn giữ khóa của nó.
        for (const sid of out.sceneIds) releaseLogoJob(projectId, sid);
      }
    }
    res.json({ ok: true, stopped: out.stopped });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// Người dùng bấm "Tiếp tục chạy" ở Bước 4: chỉ chạy tiếp những ảnh đã bấm Dừng.
// Ảnh lỗi / hết lượt / đang chờ Chọn KHÔNG bị đụng tới (vẫn dùng "Làm lại" như cũ).
app.post('/api/projects/:id/logo-remove/resume-stopped', async (req, res) => {
  try {
    const onlySceneId = req.body?.sceneId || null;
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return { code: 404 };
      if (!shouldStartLogoRemoval(p)) return { code: 400, error: 'Hãy hoàn tất Bước 3: bấm “Tải hết ảnh về & Dọn dẹp” rồi mới xóa logo.' };
      let resumed = 0;
      for (const sc of p.s3.scenes) {
        if (onlySceneId && sc.id !== onlySceneId) continue;
        if (sc.logoRemoval?.status !== 'stopped') continue;
        sc.logoRemoval = normalizeLogoRemoval({
          ...sc.logoRemoval,
          status: 'queued',
          engine: logoEngine(),
          code: '',
          error: '',
          note: onlySceneId ? 'Đã tiếp tục: chờ đến lượt xóa logo ảnh này' : 'Đã tiếp tục: chờ đến lượt xóa logo',
          prepared: false,
          updatedAt: Date.now(),
        });
        clearLogoSceneCancel(p.id, sc.id);
        appendLogoPhase(sc.logoRemoval, sc.logoRemoval.note);
        resumed++;
      }
      if (resumed) pushProject(p);
      return { resumed };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    if (out.resumed) await queueLogoRemovalForEngine(req.params.id);
    res.json({ ok: true, resumed: out.resumed });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/projects/:id/logo-remove/retry', async (req, res) => {
  try {
    const { sceneId } = req.body || {};
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return { code: 404 };
      if (!shouldStartLogoRemoval(p)) return { code: 400, error: 'Hãy hoàn tất Bước 3: bấm “Tải hết ảnh về & Dọn dẹp” rồi mới xóa logo.' };
      const sc = findLogoRemovalScene(p, sceneId); if (!sc) return { code: 404, error: 'Không tìm thấy cảnh.' };
      if (!sc.chosen?.target || !fs.existsSync(sc.chosen.target)) return { code: 400, error: 'Không tìm thấy ảnh 2K Bước 3 để xóa logo.' };
      if (sc.logoRemoval?.status === 'approved') return { code: 400, error: 'Cảnh này đã có ảnh sạch được xác nhận.' };
      // Chống bấm Làm lại nhiều lần liên tiếp: cảnh đang xếp hàng/đang xử lý thì bỏ qua lần bấm trùng,
      // không huỷ tab đang chạy rồi xếp lại từ đầu (tốn lượt free Firefly theo vòng lặp).
      if (['preparing', 'downloading', 'queued', 'retrying'].includes(sc.logoRemoval?.status)) return { ok: true, ignored: true };
      // Trạng thái RIÊNG để giao diện báo “đang làm lại” thay vì “chờ hàng đợi” như lần đầu.
      sc.logoRemoval = { status: 'retrying', engine: logoEngine(), code: '', error: '', note: 'Đang làm lại: chờ đến lượt xóa logo', sourceTarget: sc.chosen.target, cleanFile: '', prepared: false, createdAt: Date.now(), updatedAt: Date.now() };
      logoRemovePausedQuota = null;
      clearLogoSceneCancel(p.id, sceneId);
      pushProject(p);
      return { ok: true };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    if (out.ignored) return res.json({ ok: true, ignored: true });
    if (logoEngine() === 'local') {
      localLogo.discardScene(req.params.id, sceneId);
      enqueueLocalLogo(req.params.id, sceneId);
      localLogoPump();
      return res.json({ ok: true });
    }
    // Làm lại từ waiting_ok: nhả khóa cũ trước khi xếp lại hàng đợi.
    releaseLogoJob(req.params.id, sceneId, false);
    firefly.discardScene({ projectId: req.params.id, sceneId }).catch(() => {});
    enqueueLogoRemoval(req.params.id, sceneId);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/projects/:id/logo-remove/skip', async (req, res) => {
  try {
    const { sceneId } = req.body || {};
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return { code: 404 };
      const sc = findLogoRemovalScene(p, sceneId); if (!sc) return { code: 404, error: 'Không tìm thấy cảnh.' };
      if (!sc.logoRemoval || !LOGO_PENDING_STATUSES.includes(sc.logoRemoval.status)) return { code: 400, error: 'Chỉ có thể bỏ qua cảnh đang chờ xử lý logo.' };
      firefly.discardScene({ projectId: p.id, sceneId }).catch(() => {});
      sc.logoRemoval.status = 'skipped';
      sc.logoRemoval.code = '';
      sc.logoRemoval.error = '';
      sc.logoRemoval.note = 'Bạn đã bỏ qua xóa logo; ảnh gốc có logo được giữ lại.';
      sc.logoRemoval.updatedAt = Date.now();
      cleanupLogoOriginalsIfComplete(p);
      cleanupLogoPreviewIfComplete(p);
      pushProject(p);
      return { ok: true };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    localLogo.discardScene(req.params.id, sceneId);
    if (logoEngine() === 'local') {
      maybeAutoSendTelegram(req.params.id).catch(() => {});
      localLogoPump();
      return res.json({ ok: true });
    }
    // Bỏ qua ảnh đang chờ Chọn thì mới được mở ảnh kế tiếp.
    releaseLogoJob(req.params.id, sceneId);
    maybeAutoSendTelegram(req.params.id).catch(() => {});
    await queueLogoRemoval(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/projects/:id/logo-remove/resume', async (req, res) => {
  try {
    // Người dùng xác nhận đã đổi Gmail: mở một lượt free mới (3 ảnh) cho tài khoản mới —
    // chỉ reset bộ đếm khi thật sự có cảnh được mở lại (bấm trùng nhiều lần không xoá số lượt đã dùng).
    logoRemovePausedQuota = null;
    const allowed = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return false;
      if (!shouldStartLogoRemoval(p)) return false;
      // Đổi Gmail chỉ mở lại ĐÚNG ảnh đầu tiên CHƯA bấm “Chọn” (01 → 02 → 03…).
      // Ảnh đã Chọn/bỏ qua giữ nguyên; ảnh chờ Chọn làm lại chính nó, không nhảy ảnh kế.
      const resumeScene = nextLogoScene(p, true);
      let changed = false;
      for (const sc of p.s3.scenes) {
        const lr = sc.logoRemoval;
        // Đã bấm Chọn / bỏ qua thì coi như xong, dù còn file sạch cũ hoặc trạng thái sót.
        if (logoSceneDone(p, sc)) continue;
        // Không đụng ảnh đang chạy thật; chỉ xét đúng ảnh đầu tiên chưa Chọn.
        if (sc.id !== resumeScene?.id) continue;
        // Hết lượt / lỗi / đã dừng / đã tạo nhưng CHƯA bấm Chọn → đều làm lại bằng Gmail mới.
        // Ảnh đang queued/retrying thì cứ để hàng đợi chạy đúng ảnh đó.
        const next = logoResumeStatus(lr);
        if (!next) continue;
        resetLogoSceneForRetry(sc, 'Ảnh chưa bấm Chọn sẽ được tạo lại bằng Gmail mới; ảnh đã Chọn giữ nguyên.', next);
        clearLogoSceneCancel(p.id, sc.id);
        changed = true;
      }
      if (changed) pushProject(p);
      return { allowed: true, changed };
    });
    if (!allowed) return res.status(400).json({ error: 'Hãy hoàn tất Bước 3: bấm “Tải hết ảnh về & Dọn dẹp” rồi mới xóa logo.' });
    if (allowed.changed) cfg.resetFireflyDailyFree();
    await queueLogoRemovalForEngine(req.params.id);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/projects/:id/open-logo-output', (req, res) => {
  const p = store.load(req.params.id);
  if (!p) return res.sendStatus(404);
  const dir = logoRemovalDirFor(p);
  require('child_process').spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
  res.json({ ok: true });
});

// Lấy lại bản ảnh NÉT (2K) cho 1 lượt cũ (ảnh xem trước đã lưu là bản nhỏ).
app.post('/api/projects/:id/upgrade-run', async (req, res) => {
  try {
    const out = await writeLock.run(() => {
      const p = store.load(req.params.id); if (!p) return { code: 404 };
      const { stage, runId, sceneId } = req.body;
      const selectedIds = Array.isArray(req.body.imageIds) ? new Set(req.body.imageIds) : null;
      const st = stageState(p, stage, sceneId); const run = st?.runs.find((r) => r.id === runId);
      if (!run || !run.images.length) return { code: 400, error: 'Không tìm thấy lượt này.' };
      if (!run.flowUrl && !st.flowUrl) return { code: 400, error: 'Lượt này chưa có dự án Flow.' };
      if (paused) return { code: 400, error: 'Tool đang tạm dừng vì Flow cảnh báo.' };
      // Bấm hai lần (hoặc bấm trong lúc đang tự lấy 2K) không được mở hai luồng ghi cùng file.
      if (run.upgrading) return { code: 409, error: 'Lượt này đang lấy bản 2K. Đợi xong rồi thử lại.' };
      const imagesToUpgrade = selectedIds
        ? run.images.filter((im) => selectedIds.has(im.id))
        : (run.preview2kPending?.length
          ? run.images.filter((im) => im.flowRef && run.preview2kPending.includes(im.flowRef))
          : run.images);
      if (!imagesToUpgrade.length) return { code: 400, error: 'Không tìm thấy ảnh cần lấy bản nét trong lượt này.' };
      run.upgrading = true; run.upgradeProgress = { done: 0, total: imagesToUpgrade.length };
      delete run.upgradeError; delete run.upgradeErrorCode; delete run.preview2kDoneAt; pushProject(p);
      return { projectId: p.id, stage, runId, sceneId, flowUrl: run.flowUrl || st.flowUrl, imagesToUpgrade, outputDir: store.outputDirFor(p) };
    });
    if (out.code) return res.status(out.code).json({ error: out.error });
    res.json({ ok: true });
    const { projectId, stage, runId, sceneId, flowUrl, imagesToUpgrade, outputDir } = out;
    const stopEpoch = stopEpochOf(projectId, stage);
    const sceneStopEpoch = sceneId ? stopSceneEpochOf(projectId, stage, sceneId) : 0;
    const tmp = path.join(outputDir, '_tam');
    try { fs.mkdirSync(tmp, { recursive: true }); }
    catch (e) {
      await writeLock.run(() => withRun(projectId, stage, sceneId, runId, (run2) => { run2.upgrading = false; run2.upgradeError = 'Không ghi được thư mục tạm: ' + e.message; }));
      return;
    }
    const finish = (fn) => writeLock.run(() => { const p2 = store.load(projectId); if (!p2) return; const st2 = stageState(p2, stage, sceneId); const run2 = st2?.runs.find((r) => r.id === runId); if (run2) fn(run2, st2, p2); pushProject(p2); });
    try {
      let okCount = 0;
      let failedCount = 0;
      const errors = [];
      const failedRefs = [];
      // Tải SONG SONG cả 4 ảnh của lượt (dlLock tự xếp hàng theo giới hạn tải cùng lúc trong Cài đặt),
      // xong ảnh nào ghi lên khung xem trước ảnh đó ngay để người dùng xem/chọn.
      await Promise.all(imagesToUpgrade.filter((im) => im.flowRef).map(async (im) => {
        try {
          if (paused) throw new Error('Flow đang tạm dừng.');
          const slot = await slotForProjectTask(projectId, () => workCanceled(projectId, stage, stopEpoch, sceneId, sceneStopEpoch));
          const final = await flow.download2k({ url: flowUrl, flowRef: im.flowRef, target: path.join(tmp, `up-${im.flowRef}.png`), projectId, slot, isCanceled: () => workCanceled(projectId, stage, stopEpoch, sceneId, sceneStopEpoch) });
          if (!final || !fs.existsSync(final)) throw new Error('Flow không trả về file 2K.');
          const size = imageDimensions(final);
          if (!is2kDimensions(size)) throw new Error(`File tải về ${size ? size.width + '×' + size.height : 'không đọc được'} chưa đạt 2K.`);
          const nf = store.saveAsset(projectId, fs.readFileSync(final), path.extname(final).slice(1) || 'jpg');
          await finish((run2, st2) => {
            const img = run2.images.find((x) => x.id === im.id); if (!img) return;
            const old = img.file; img.file = nf;
            if (st2.approved === old) { st2.approved = nf; if (st2.hq?.for === old) st2.hq = { status: 'done', for: old }; }
            run2.preview2kPending = (run2.preview2kPending || []).filter((r) => r !== im.flowRef);
            run2.upgradeProgress = { done: okCount + failedCount + 1, total: imagesToUpgrade.length };
            okCount++;
          });
          fs.rmSync(final, { force: true });
        } catch (e) {
          failedCount++;
          errors.push(e);
          if (im.flowRef) failedRefs.push(im.flowRef);
          /* ảnh lỗi thì giữ nguyên ảnh cũ */
        }
      }));
      await finish((run2) => {
        run2.upgrading = false;
        delete run2.upgradeProgress;
        run2.preview2kPending = [...new Set(failedRefs)];
        // Giữ câu Flow báo (không tăng được độ phân giải / dự án mất) để giao diện hiện đúng lý do.
        const fatal = errors.find((e) => isFatalHqError(e.code));
        const detail = fatal?.message || errors.find((e) => e?.message)?.message || '';
        if (fatal) {
          run2.upgradeErrorCode = fatal.code;
          run2.upgradeError = fatal.message;
          delete run2.preview2kDoneAt;
        } else if (!okCount) {
          delete run2.upgradeErrorCode;
          run2.upgradeError = detail || 'Không lấy được bản 2K (có thể ảnh đã bị xóa khỏi Flow).';
          delete run2.preview2kDoneAt;
        } else if (failedCount) {
          delete run2.upgradeErrorCode;
          run2.upgradeError = `Đã lấy nét ${okCount}/${imagesToUpgrade.length} ảnh; còn ${failedCount} ảnh chưa lên 2K.${detail ? ` Lỗi: ${detail}` : ''} Bạn có thể thử lại.`;
          delete run2.preview2kDoneAt;
        } else {
          delete run2.upgradeError;
          delete run2.upgradeErrorCode;
          run2.preview2kPending = [];
          run2.preview2kDoneAt ||= Date.now();
        }
      });
    } catch (e) {
      await finish((run2) => { run2.upgrading = false; delete run2.upgradeProgress; run2.upgradeError = e.message; });
    }
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// mở thư mục kết quả trong Explorer
app.post('/api/projects/:id/open-output', (req, res) => {
  const p = store.load(req.params.id);
  if (!p) return res.sendStatus(404);
  require('child_process').spawn('explorer.exe', [store.outputDirFor(p)], { detached: true, stdio: 'ignore' }).unref();
  res.json({ ok: true });
});

// Dọn prompt 35mm còn lưu trong project.json của các dự án CŨ. Đổi mẫu mặc định chỉ có tác dụng
// với dự án mới — nếu không migrate, user cập nhật app vẫn thấy đoạn đã bỏ trong dự án cũ.
try { store.migrateProjects(appendLog); } catch (e) { appendLog('prompt migrate lỗi: ' + e.message); }

let interruptedCount = 0;
// Khi máy chủ khởi động lại, các lượt đang chạy dở không còn ai theo dõi: đánh dấu lỗi để giao diện không treo.
function recoverInterruptedRuns() {
  for (const p of store.list()) {
    let n = 0;
    for (const runs of [p.s1.runs, p.s2.runs, ...p.s3.scenes.map((s) => s.runs)]) {
      for (const r of runs) if (r.status === 'running' || r.status === 'queued') { r.status = 'error'; r.error = 'Bị gián đoạn vì tool khởi động lại. Bấm chạy lại.'; n++; }
      for (const r of runs) if (r.upgrading) {
        r.upgrading = false;
        r.preview2kPending ||= r.images.map((im) => im.flowRef).filter(Boolean);
        n++;
      }
    }
    for (const sc of p.s3.scenes) if (sc.chosen?.status === 'saving') {
      // Lần tải trước có thể đã ghi xong file 2K rồi mới bị gián đoạn: dùng lại, không bắt tải lại.
      const done = findSaved2kForTarget(sc.chosen.target);
      if (done) {
        sc.chosen.status = 'saved';
        sc.chosen.target = done;
        delete sc.chosen.error;
      } else {
        sc.chosen.status = 'error';
        sc.chosen.error = 'Bị gián đoạn khi lưu 2K. Bấm “Lưu lại”.';
        n++;
      }
    }
    // waiting_ok cũng phải đưa về error: tool mất bộ nhớ tab Firefly sau khi khởi động lại,
    // nếu cứ giữ trạng thái chờ Chọn thì hàng đợi Bước 4 bị kẹt vĩnh viễn (kể cả dự án khác).
    // Riêng ảnh Local đã xong: file xem trước còn trong _tamanhxoalogo → khôi phục luôn để bấm Chọn.
    for (const sc of p.s3.scenes) {
      const lr = sc.logoRemoval;
      if (lr?.engine === 'local' && lr.status === 'waiting_ok' && localLogo.previewExists(p.id, sc.id)) {
        lr.prepared = true; lr.cleanFile = '';
        continue;
      }
      if (['queued', 'retrying', 'preparing', 'waiting_ok', 'downloading'].includes(sc.logoRemoval?.status)) {
        lr.status = 'error'; lr.error = 'Bị gián đoạn vì tool khởi động lại. Bấm “Làm lại xóa logo”.'; lr.updatedAt = Date.now(); n++;
      }
    }
    if (n) { store.save(p); removeStaleTemp(store.outputDirFor(p)); interruptedCount += n; }
  }
}
// Khôi phục phân công dự án ↔ trình duyệt Flow đã lưu xuống đĩa; dự án không còn tồn tại thì trả trình duyệt về trống.
try {
  flowSlots.attachState(path.join(cfg.dataDir, 'flow-slots.json'));
  flowSlots.reconcile((id) => !!store.load(id));
} catch (e) { appendLog('khôi phục phân công trình duyệt Flow lỗi: ' + (e?.message || e)); }
recoverInterruptedRuns();
// Dọn dự án đã gửi Telegram xong (xóa ngay sau khi gửi; quét định kỳ để dọn nốt nếu kẹt file).
startAutoDeleteSentProjects();
// Dọn backup cũ hơn 2 ngày khi khởi động.
try {
  const backupRoot = path.join(cfg.dataDir, 'backups');
  if (fs.existsSync(backupRoot)) {
    const cutoff = Date.now() - 2 * 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(backupRoot)) {
      if (name.startsWith('.tmp-')) continue; // thư mục tạm không bị dọn, dù để lại từ lần trước
      const full = path.join(backupRoot, name);
      try {
        const st = fs.statSync(full);
        if (st.isDirectory() && st.mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
      } catch (_) {}
    }
  }
} catch (_) {}
// Tự sao lưu nếu đã hơn 7 ngày chưa backup (chạy nền, không chặn khởi động).
try {
  const c = cfg.get();
  if (!c.lastBackupAt || Date.now() - c.lastBackupAt > 7 * 24 * 60 * 60 * 1000) {
    setTimeout(() => {
      doBackup()
        .then(() => appendLog('Tự sao lưu dữ liệu (định kỳ 7 ngày).'))
        .catch((e) => appendLog('Tự sao lưu lỗi: ' + e.message));
    }, 10000);
  }
} catch (_) {}
// Dọn tab Flow còn sót từ lần chạy trước (dự án có thể đã bị xóa nhưng tab vẫn mở khiến Flow chạy tiếp).
// Phải xong việc dọn rồi mới bắt đầu lấy lại 2K, tránh đóng nhầm tab vừa mở.
flow.closeStrayTabs().catch(() => {}).finally(() => {
  if (!paused) resumePendingSharpUpgrades(true);
  if (logoRemovalEnabled()) {
    for (const meta of store.list()) queueLogoRemovalForEngine(meta.id).catch((e) => appendLog('logo remove resume startup err: ' + (e?.message || e)));
  }
});

const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Flow Lookbook đang chạy: http://localhost:${PORT}\n`);
});
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`\n  Cổng ${PORT} đang được chương trình khác sử dụng. Hãy đóng app Flow Lookbook cũ rồi mở lại.\n`);
  } else {
    console.error('\n  Không khởi động được máy chủ Flow Lookbook:', err);
  }
  if (!process.versions.electron) process.exit(1);
});

