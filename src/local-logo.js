// Xóa logo ngay trên máy bằng AI nội bộ (LaMa inpainting qua ONNX Runtime, CPU).
// Không dùng Adobe/Firefly, không cần đăng nhập Gmail, không giới hạn lượt.
// Ảnh gốc được giữ nguyên kích thước; chỉ vùng logo (cắt khung 512×512 quanh tâm mask)
// được AI xóa rồi ghép lại với viền mềm ~1.5px và làm nét nhẹ.
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const zlib = require('zlib');
const { promisify } = require('util');
const cfg = require('./config');
const store = require('./store');
const chromeLocal = require('./chrome-local');
const { sceneFileBase } = require('./logo-order');

const inflateAsync = promisify(zlib.inflate);
const deflateAsync = promisify(zlib.deflate);

const MODEL_URL = 'https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx';
const MODEL_FILE_NAME = 'lama_fp32.onnx';
const MODEL_MIN_BYTES = 150 * 1024 * 1024; // model thật ~198 MB
const PATCH = 512; // LaMa ONNX nhận đúng 512×512
const FEATHER = 1.06; // viền mềm ngoài elip mask (~6% bán kính ≈ 2–3px)
const PORT = Number(process.env.PORT) || 4177;
const PREVIEW_DIRNAME = '_tamanhxoalogo';
const PREVIEW_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

// ---------- trạng thái model ----------
const modelState = { downloading: false, ratio: 0, received: 0, total: 0, error: '' };
const downloadListeners = new Set();
let downloadPromise = null;
let sessionPromise = null;
let ortModule = null;

function modelFile() {
  return path.join(cfg.dataDir, 'models', MODEL_FILE_NAME);
}

function modelStatus() {
  const file = modelFile();
  let installed = false;
  let bytes = 0;
  try { bytes = fs.statSync(file).size; installed = bytes >= MODEL_MIN_BYTES; } catch (_) {}
  return {
    installed,
    bytes,
    required: MODEL_MIN_BYTES,
    downloading: modelState.downloading,
    ratio: Math.max(0, Math.min(1, modelState.ratio || 0)),
    received: modelState.received || 0,
    total: modelState.total || 0,
    error: modelState.error || '',
    name: 'LaMa (AI xóa logo cục bộ)',
  };
}

function stoppedError() {
  return Object.assign(new Error('Đã dừng xóa logo theo yêu cầu.'), { code: 'STOPPED' });
}

function downloadTo(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => { if (settled) return; settled = true; fn(v); };
    const lib = url.startsWith('https:') ? https : http;
    let req;
    try {
      req = lib.get(url, { headers: { 'User-Agent': 'FlowLookbook', Accept: '*/*' } }, (res) => {
        const code = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
          res.resume();
          if (redirects >= 8) return done(reject, new Error('Tải mô hình AI bị chuyển hướng quá nhiều lần.'));
          const next = new URL(res.headers.location, url).toString();
          return downloadTo(next, dest, redirects + 1).then((v) => done(resolve, v), (e) => done(reject, e));
        }
        if (code !== 200) {
          res.resume();
          return done(reject, new Error(`Không tải được mô hình AI cục bộ (HTTP ${code}). Kiểm tra mạng rồi thử lại.`));
        }
        const total = Number(res.headers['content-length']) || 0;
        modelState.total = total;
        modelState.received = 0;
        const out = fs.createWriteStream(dest);
        out.on('error', (e) => { res.destroy(); done(reject, e); });
        res.on('data', (chunk) => {
          modelState.received += chunk.length;
          modelState.ratio = total > 0 ? modelState.received / total : 0;
          for (const fn of downloadListeners) { try { fn({ ratio: modelState.ratio, received: modelState.received, total }); } catch (_) {} }
        });
        res.on('error', (e) => { out.destroy(); done(reject, e); });
        res.on('aborted', () => { out.destroy(); done(reject, new Error('Kết nối tải mô hình AI bị ngắt giữa chừng. Thử lại.')); });
        res.pipe(out);
        out.on('finish', () => {
          out.close(() => done(resolve, { bytes: modelState.received }));
        });
      });
    } catch (e) { return done(reject, e); }
    req.on('error', (e) => done(reject, e));
    req.setTimeout(120000, () => { try { req.destroy(new Error('Tải mô hình AI quá lâu (quá 2 phút không có phản hồi).')); } catch (_) {} });
  });
}

// Tải model lần đầu (198 MB) vào <data>/models. Nếu đang tải dở thì dùng chung promise.
async function ensureModel(onProgress) {
  const file = modelFile();
  modelState.error = '';
  try {
    if (fs.statSync(file).size >= MODEL_MIN_BYTES) {
      modelState.ratio = 1;
      return file;
    }
  } catch (_) {}
  if (onProgress) downloadListeners.add(onProgress);
  if (!downloadPromise) {
    downloadPromise = (async () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const part = file + '.part';
      modelState.downloading = true;
      modelState.ratio = 0;
      modelState.received = 0;
      modelState.total = 0;
      try {
        let lastErr = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try { fs.rmSync(part, { force: true }); } catch (_) {}
          try {
            const got = await downloadTo(MODEL_URL, part);
            const size = got?.bytes || fs.statSync(part).size;
            if (size < MODEL_MIN_BYTES) throw new Error('File mô hình AI tải về không đầy đủ. Thử lại.');
            fs.renameSync(part, file);
            lastErr = null;
            break;
          } catch (e) {
            lastErr = e;
            try { fs.rmSync(part, { force: true }); } catch (_) {}
          }
        }
        if (lastErr) throw lastErr;
        modelState.ratio = 1;
        return file;
      } catch (e) {
        modelState.error = e?.message || 'Không tải được mô hình AI cục bộ.';
        throw e;
      } finally {
        modelState.downloading = false;
        downloadPromise = null;
      }
    })();
  }
  try {
    return await downloadPromise;
  } finally {
    if (onProgress) downloadListeners.delete(onProgress);
  }
}

// ---------- ảnh: đọc/ghi PNG (RGB 8-bit) ----------
function crcTable() {
  if (crcTable.t) return crcTable.t;
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  crcTable.t = t;
  return t;
}
function crc32(buf) {
  const t = crcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function electronNativeImage() {
  try {
    const e = require('electron');
    if (e && typeof e === 'object' && e.nativeImage && typeof e.nativeImage.createFromPath === 'function') return e.nativeImage;
  } catch (_) {}
  return null;
}

// Giải mã PNG (8-bit, không interlace) → RGB. Hỗ trợ ảnh xám/RGB/RGBA + bảng màu đơn giản.
async function decodePngBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') throw new Error('Không phải file PNG hợp lệ.');
  let pos = 8, w = 0, h = 0, bitDepth = 8, colorType = 2, interlace = 0;
  let palette = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!w || !h) throw new Error('Ảnh PNG không đọc được kích thước.');
  if (bitDepth !== 8) throw new Error('Ảnh PNG không hỗ trợ độ sâu bit này.');
  if (interlace) throw new Error('Ảnh PNG không hỗ trợ chế độ interlace.');
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (!channels) throw new Error('Ảnh PNG không hỗ trợ kiểu màu này.');
  const raw = await inflateAsync(Buffer.concat(idat));
  const stride = w * channels;
  const out = Buffer.alloc(w * h * 3);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const base = y * (stride + 1);
    const ft = raw[base];
    const line = raw.subarray(base + 1, base + 1 + stride);
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (ft === 1) v = (v + a) & 255;
      else if (ft === 2) v = (v + b) & 255;
      else if (ft === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (ft === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      cur[x] = v;
    }
    const rowOut = y * w * 3;
    if (colorType === 0 || colorType === 4) {
      for (let x = 0; x < w; x++) {
        const g = cur[x * channels];
        out[rowOut + x * 3] = g; out[rowOut + x * 3 + 1] = g; out[rowOut + x * 3 + 2] = g;
      }
    } else if (colorType === 3) {
      if (!palette) throw new Error('Ảnh PNG thiếu bảng màu.');
      for (let x = 0; x < w; x++) {
        const idx = cur[x] * 3;
        out[rowOut + x * 3] = palette[idx] || 0;
        out[rowOut + x * 3 + 1] = palette[idx + 1] || 0;
        out[rowOut + x * 3 + 2] = palette[idx + 2] || 0;
      }
    } else {
      for (let x = 0; x < w; x++) {
        const si = x * channels, di = rowOut + x * 3;
        out[di] = cur[si]; out[di + 1] = cur[si + 1]; out[di + 2] = cur[si + 2];
      }
    }
    prev = cur;
  }
  return { width: w, height: h, data: out };
}

// Đọc PNG/JPEG/WebP thành RGB: ưu tiên nativeImage của Electron (nhanh, mọi định dạng),
// không có Electron (test/Node thuần) thì đọc PNG trực tiếp.
async function decodeImageFile(file) {
  const native = electronNativeImage();
  if (native) {
    try {
      const img = native.createFromPath(file);
      if (img && !img.isEmpty()) {
        const png = img.toPNG();
        if (png?.length) return await decodePngBuffer(png);
      }
    } catch (_) {}
  }
  const buf = fs.readFileSync(file);
  if (buf.length >= 24 && buf.toString('ascii', 1, 4) === 'PNG') return decodePngBuffer(buf);
  throw new Error('Không đọc được ảnh này (cần PNG, JPG hoặc WebP).');
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

async function encodePng(width, height, rgb) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = await deflateAsync(raw, { level: 6 });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- hình học mask + inpaint ----------
function computePlan(width, height, mask, brushSize = 16, N = PATCH) {
  const num = (v, d) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
  const xPct = Math.min(99, Math.max(0, num(mask?.xPct, 89.940)));
  const yPct = Math.min(99, Math.max(0, num(mask?.yPct, 94.352)));
  const wPct = Math.min(100, Math.max(0.1, num(mask?.wPct, 6.120)));
  const hPct = Math.min(100, Math.max(0.1, num(mask?.hPct, 3.343)));
  const cx = (xPct + wPct / 2) / 100 * width;
  const cy = (yPct + hPct / 2) / 100 * height;
  const brush = Math.min(128, Math.max(5, Math.round(num(brushSize, 16))));
  // Cỡ cọ dùng chung với Firefly: cọ càng lớn thì vùng xóa nới rộng thêm quanh elip mask.
  const pad = Math.max(2, (brush / 16) * 6);
  const rx = Math.max(3, (wPct / 100 * width) / 2 + pad);
  const ry = Math.max(3, (hPct / 100 * height) / 2 + pad);
  const maxX = Math.max(0, width - N);
  const maxY = Math.max(0, height - N);
  const x0 = Math.max(0, Math.min(maxX, Math.round(cx - N / 2)));
  const y0 = Math.max(0, Math.min(maxY, Math.round(cy - N / 2)));
  return {
    width, height, cx, cy, rx, ry, brush, pad, N, x0, y0,
    bx0: Math.max(0, Math.floor(cx - rx * FEATHER)),
    bx1: Math.min(width - 1, Math.ceil(cx + rx * FEATHER)),
    by0: Math.max(0, Math.floor(cy - ry * FEATHER)),
    by1: Math.min(height - 1, Math.ceil(cy + ry * FEATHER)),
  };
}

// alpha theo elip: 1 trong mask, giảm mềm về 0 trong vành FEATHER (≈2–3px) để không lộ viền.
function ellipseAlpha(plan, gx, gy) {
  const nx = (gx - plan.cx) / plan.rx;
  const ny = (gy - plan.cy) / plan.ry;
  const d = Math.sqrt(nx * nx + ny * ny);
  if (d <= 1) return 1;
  if (d >= FEATHER) return 0;
  return (FEATHER - d) / (FEATHER - 1);
}

function buildTensors(img, plan) {
  const { width: w, height: h, data } = img;
  const N = plan.N, NN = N * N;
  const imgT = new Float32Array(3 * NN);
  const maskT = new Float32Array(NN);
  for (let y = 0; y < N; y++) {
    const gy = plan.y0 + y;
    const sy = gy < 0 ? 0 : gy >= h ? h - 1 : gy;
    for (let x = 0; x < N; x++) {
      const gx = plan.x0 + x;
      const sx = gx < 0 ? 0 : gx >= w ? w - 1 : gx;
      const si = (sy * w + sx) * 3;
      const di = y * N + x;
      imgT[di] = data[si] / 255;
      imgT[NN + di] = data[si + 1] / 255;
      imgT[2 * NN + di] = data[si + 2] / 255;
      if (gx >= 0 && gy >= 0 && gx < w && gy < h) {
        const nx = (gx - plan.cx) / plan.rx;
        const ny = (gy - plan.cy) / plan.ry;
        maskT[di] = nx * nx + ny * ny <= 1 ? 1 : 0;
      }
    }
  }
  return { imgT, maskT, N };
}

// Ghép kết quả LaMa vào ảnh gốc + làm nét nhẹ trong vùng mask để bù độ mềm của AI.
function compositeInpaint(img, plan, outData, outScale = 1) {
  const { width: w, height: h, data: src } = img;
  const out = Buffer.from(src);
  const N = plan.N, NN = N * N;
  const clip = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  const conv = (v) => clip(v * outScale);
  for (let gy = plan.by0; gy <= plan.by1; gy++) {
    for (let gx = plan.bx0; gx <= plan.bx1; gx++) {
      const a = ellipseAlpha(plan, gx, gy);
      if (a <= 0) continue;
      const lx = gx - plan.x0, ly = gy - plan.y0;
      if (lx < 0 || ly < 0 || lx >= N || ly >= N) continue;
      const di = ly * N + lx;
      const p = (gy * w + gx) * 3;
      out[p] = Math.round(src[p] * (1 - a) + conv(outData[di]) * a);
      out[p + 1] = Math.round(src[p + 1] * (1 - a) + conv(outData[NN + di]) * a);
      out[p + 2] = Math.round(src[p + 2] * (1 - a) + conv(outData[2 * NN + di]) * a);
    }
  }
  // Unsharp mask nhẹ (3×3) trong lòng vùng xóa: giúp cạnh/chi tiết quanh logo sắc hơn.
  const pre = Buffer.from(out);
  const sample = (x, y, c) => pre[(Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))) * 3 + c];
  const STRENGTH = 0.45;
  for (let gy = plan.by0; gy <= plan.by1; gy++) {
    for (let gx = plan.bx0; gx <= plan.bx1; gx++) {
      const nx = (gx - plan.cx) / plan.rx, ny = (gy - plan.cy) / plan.ry;
      if (nx * nx + ny * ny > 0.98) continue;
      const p = (gy * w + gx) * 3;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let yy = -1; yy <= 1; yy++) for (let xx = -1; xx <= 1; xx++) sum += sample(gx + xx, gy + yy, c);
        const avg = sum / 9;
        const v = pre[p + c] + STRENGTH * (pre[p + c] - avg);
        out[p + c] = Math.round(clip(v));
      }
    }
  }
  return out;
}

async function getOrt() {
  if (ortModule) return ortModule;
  ortModule = require('onnxruntime-node');
  return ortModule;
}

async function getSession(modelPath, onProgress) {
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async () => {
    onProgress?.('Đang nạp mô hình AI cục bộ vào bộ nhớ…');
    const ort = await getOrt();
    return ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 4,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all',
    });
  })();
  try { return await sessionPromise; } catch (e) { sessionPromise = null; throw e; }
}

// Xóa logo trong 1 file ảnh → trả { buffer PNG, width, height, ext: '.png' }.
async function inpaintFile({ imagePath, mask, brushSize = 16, onProgress, isCanceled } = {}) {
  if (!imagePath || !fs.existsSync(imagePath)) throw new Error('Không tìm thấy ảnh gốc để xóa logo.');
  const modelPath = await ensureModel((p) => {
    onProgress?.(`Đang tải mô hình AI cục bộ lần đầu (${Math.round((p.ratio || 0) * 100)}%)…`);
  });
  if (isCanceled?.()) throw stoppedError();
  onProgress?.('Đang đọc ảnh gốc…');
  const img = await decodeImageFile(imagePath);
  if (isCanceled?.()) throw stoppedError();
  const plan = computePlan(img.width, img.height, mask, brushSize);
  const { imgT, maskT, N } = buildTensors(img, plan);
  const session = await getSession(modelPath, onProgress);
  if (isCanceled?.()) throw stoppedError();
  onProgress?.('AI cục bộ đang xóa logo trong vùng đã chọn…');
  const ort = await getOrt();
  const feeds = {
    image: new ort.Tensor('float32', imgT, [1, 3, N, N]),
    mask: new ort.Tensor('float32', maskT, [1, 1, N, N]),
  };
  const result = await session.run(feeds);
  if (isCanceled?.()) throw stoppedError();
  const outData = result[session.outputNames[0]].data;
  // LaMa ONNX trả giá trị 0..255; một số bản trả 0..1 — tự nhận biết để không bị tối/hỏng màu.
  let maxV = 0;
  for (let i = 0; i < outData.length; i += 97) { const v = outData[i]; if (Number.isFinite(v) && v > maxV) maxV = v; }
  const outScale = maxV <= 2.5 ? 255 : 1;
  onProgress?.('Đang hoàn thiện ảnh và giữ nét…');
  const rgb = compositeInpaint(img, plan, outData, outScale);
  const buffer = await encodePng(img.width, img.height, rgb);
  return { buffer, width: img.width, height: img.height, ext: '.png' };
}

// ---------- ảnh xem trước (giữ RAM + file _tamanhxoalogo) ----------
const preparedImages = new Map();
const preparedKey = (projectId, sceneId) => `${projectId}:${sceneId}`;

function previewInfo(projectId, sceneId) {
  try {
    const p = store.load(String(projectId));
    if (!p) return null;
    return {
      dir: path.join(store.outputDirFor(p), PREVIEW_DIRNAME),
      base: sceneFileBase(p, sceneId),
    };
  } catch (_) { return null; }
}

function previewPath(projectId, sceneId, ext = '.png') {
  const info = previewInfo(projectId, sceneId);
  return info ? path.join(info.dir, `${info.base}${ext}`) : '';
}

function removePreviewFiles(projectId, sceneId) {
  const info = previewInfo(projectId, sceneId);
  if (!info) return;
  for (const ext of PREVIEW_EXTS) {
    try { fs.rmSync(path.join(info.dir, `${info.base}${ext}`), { force: true }); } catch (_) {}
  }
}

function storePrepared(projectId, sceneId, { buffer, width, height }) {
  const file = previewPath(projectId, sceneId, '.png');
  let savedFile = '';
  if (file) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      for (const ext of PREVIEW_EXTS) {
        if (ext !== '.png') fs.rmSync(path.join(path.dirname(file), `${path.basename(file, '.png')}${ext}`), { force: true });
      }
      fs.writeFileSync(file, buffer);
      savedFile = file;
    } catch (_) {}
  }
  preparedImages.set(preparedKey(projectId, sceneId), {
    buffer, file: savedFile, ext: '.png', width, height, at: Date.now(), engine: 'local',
  });
}

function preparedImage(projectId, sceneId) {
  const key = preparedKey(projectId, sceneId);
  const hit = preparedImages.get(key);
  if (hit) return hit;
  // App khởi động lại: ảnh xem trước vẫn còn trong _tamanhxoalogo → dùng lại, không mất ảnh đã xóa.
  const file = previewPath(projectId, sceneId, '.png');
  if (file && fs.existsSync(file)) {
    try {
      const buf = fs.readFileSync(file);
      const data = { buffer: buf, file, ext: '.png', at: Date.now(), engine: 'local' };
      preparedImages.set(key, data);
      return data;
    } catch (_) {}
  }
  return null;
}

function previewExists(projectId, sceneId) {
  const file = previewPath(projectId, sceneId, '.png');
  return !!(file && fs.existsSync(file));
}

function forgetPrepared(projectId, sceneId) {
  preparedImages.delete(preparedKey(projectId, sceneId));
}

function discardScene(projectId, sceneId) {
  forgetPrepared(projectId, sceneId);
  removePreviewFiles(projectId, sceneId);
}

async function cancelProject(projectId) {
  for (const key of [...preparedImages.keys()]) {
    if (key.startsWith(projectId + ':')) preparedImages.delete(key);
  }
  await closeWindow(projectId).catch(() => {});
}

// ---------- cửa sổ Chrome riêng của từng dự án Local (không đăng nhập, chỉ xem trang local) ----------
let localLastProject = '';
const frameCaches = new Map(); // projectId -> { at, data }

async function openWindow(projectId) {
  if (!projectId) return { ok: false, error: 'Thiếu dự án.' };
  const id = String(projectId);
  localLastProject = id;
  const chrome = chromeLocal.forProject(id);
  if (!chrome) return { ok: false, error: 'Thiếu dự án.' };
  const url = `http://127.0.0.1:${PORT}/local-logo.html?projectId=${encodeURIComponent(id)}`;
  await chrome.ensureBrowser({ visible: true });
  const ctx = await chrome.getContext();
  let page = ctx.pages().find((pg) => /\/local-logo\.html/i.test(pg.url() || '')) || ctx.pages()[0];
  if (!page) page = await chrome.newBackgroundPage();
  if (page.url() !== url) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(async () => {
      // Trang local đôi khi chưa kịp phản hồi trong lúc server bận: thử lại 1 lần.
      await new Promise((r) => setTimeout(r, 600));
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    });
  }
  await chrome.showWindow({ focus: true }).catch(() => {});
  return { ok: true };
}

async function revealWindow(projectId) {
  if (projectId) return openWindow(projectId);
  if (localLastProject) return openWindow(localLastProject);
  return openWindow('');
}

// Đóng cửa sổ Chrome Local của đúng dự án (dự án xong/bị xóa) để nhả RAM/CPU.
async function closeWindow(projectId) {
  const id = String(projectId || '');
  if (!id) return;
  frameCaches.delete(id);
  if (localLastProject === id) localLastProject = '';
  await chromeLocal.closeProject(id).catch(() => {});
}

// Khung chiếu trực tiếp: chụp trang local đang mở trong cửa sổ Chrome RIÊNG của dự án (cache ngắn).
const shotPromises = new Map(); // projectId -> Promise (mỗi dự án một lượt chụp riêng)
async function previewFrame(projectId) {
  const id = String(projectId || localLastProject || '');
  if (!id) return { ok: false };
  const now = Date.now();
  const cached = frameCaches.get(id);
  if (cached?.data && now - cached.at < 350) return { ok: true, data: cached.data };
  if (shotPromises.has(id)) return shotPromises.get(id);
  const shotPromise = (async () => {
    try {
      const chrome = chromeLocal.get(id);
      if (!chrome || !(await chrome.isRunning())) return { ok: false };
      const ctx = await chrome.getContext();
      const page = ctx.pages().find((pg) => !pg.isClosed() && /\/local-logo\.html/i.test(pg.url() || ''));
      if (!page) return { ok: false };
      const buf = await Promise.race([
        page.screenshot({ type: 'jpeg', quality: 62, timeout: 2500 }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('screenshot timeout')), 3000)),
      ]);
      if (!buf?.length) return { ok: false };
      const data = `data:image/jpeg;base64,${buf.toString('base64')}`;
      frameCaches.set(id, { at: Date.now(), data });
      return { ok: true, data };
    } catch (_) {
      return { ok: false };
    } finally {
      shotPromises.delete(id);
    }
  })();
  shotPromises.set(id, shotPromise);
  return shotPromise;
}

async function closeAll() {
  frameCaches.clear();
  shotPromises.clear();
  localLastProject = '';
  preparedImages.clear();
  await chromeLocal.closeAll().catch(() => {});
}

module.exports = {
  MODEL_URL,
  modelFile,
  modelStatus,
  ensureModel,
  decodePngBuffer,
  decodeImageFile,
  encodePng,
  computePlan,
  ellipseAlpha,
  buildTensors,
  compositeInpaint,
  inpaintFile,
  storePrepared,
  preparedImage,
  previewExists,
  previewPath,
  forgetPrepared,
  discardScene,
  cancelProject,
  openWindow,
  revealWindow,
  closeWindow,
  previewFrame,
  closeAll,
  _test: { decodePngBuffer, encodePng, computePlan, ellipseAlpha, buildTensors, compositeInpaint, FEATHER, PATCH },
};
