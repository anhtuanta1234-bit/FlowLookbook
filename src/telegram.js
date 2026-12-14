// Gửi ảnh Bước 4 lên Telegram bằng Bot API.
// Ảnh gửi dạng Document (sendDocument / sendMediaGroup kiểu document) để Telegram
// giữ nguyên chất lượng 2K, không nén lại như khi gửi dạng photo.
const fs = require('fs');
const path = require('path');

const IMAGE_RE = /\.(png|jpe?g|webp)$/i;
// Telegram chỉ nhận tối đa 10 ảnh trong một "album" (media group). Gửi hết thư mục
// thành các album 10 ảnh liên tiếp để bên Telegram hiện đúng dạng danh sách ảnh.
const MEDIA_GROUP_LIMIT = 10;

function apiUrl(token, method) {
  return `https://api.telegram.org/bot${token}/${method}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callApi(token, method, body, timeoutMs = 300000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (timer.unref) timer.unref();
  try {
    const r = await fetch(apiUrl(token, method), { method: 'POST', body, signal: ctrl.signal });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) {
      const e = new Error(data.description || `Telegram trả lỗi ${r.status}`);
      e.code = 'TELEGRAM';
      // Telegram báo giới hạn tốc độ: chờ đúng số giây rồi gửi lại thay vì bỏ cả album.
      if (r.status === 429) e.retryAfter = Math.max(1, Number(data?.parameters?.retry_after) || 5);
      throw e;
    }
    return data.result;
  } catch (e) {
    if (e?.name === 'AbortError') {
      const err = new Error('Gửi Telegram quá lâu, đã hủy.');
      err.code = 'TELEGRAM_TIMEOUT';
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function withRateLimitRetry(fn, attempts = 3) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (e?.retryAfter && i < attempts - 1) {
        await sleep(Math.min(60, e.retryAfter) * 1000);
        continue;
      }
      throw e;
    }
  }
}

function imageFilesIn(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((name) => IMAGE_RE.test(name))
      .map((name) => path.join(dir, name))
      .filter((file) => { try { return fs.statSync(file).size > 0; } catch (_) { return false; } })
      // Thứ tự tự nhiên (1, 2, …, 10) để album bên Telegram đúng thứ tự cảnh.
      .sort((a, b) => path.basename(a).localeCompare(path.basename(b), 'vi', { numeric: true }));
  } catch (_) { return []; }
}

function chunkFiles(files, size = MEDIA_GROUP_LIMIT) {
  const out = [];
  for (let i = 0; i < files.length; i += size) out.push(files.slice(i, i + size));
  return out;
}

// Một album (tối đa 10 ảnh). Ảnh đầu tiên của album đầu tiên mang chú thích chung.
async function sendMediaGroup({ token, chatId, files, caption, withCaption }) {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  const media = files.map((file, i) => {
    const item = { type: 'document', media: `attach://file${i}` };
    if (withCaption && i === 0 && caption) item.caption = caption;
    return item;
  });
  form.append('media', JSON.stringify(media));
  // Đọc file bất đồng bộ song song: tránh đọc đồng bộ từng file ~10MB chặn luồng của cả tool.
  const bufs = await Promise.all(files.map((f) => fs.promises.readFile(f)));
  bufs.forEach((buf, i) => {
    form.append(`file${i}`, new Blob([buf]), path.basename(files[i]));
  });
  await withRateLimitRetry(() => callApi(token, 'sendMediaGroup', form));
}

// Gửi lần lượt từng ảnh (dự phòng cuối cùng khi Telegram từ chối cả album nhỏ).
async function sendDocumentsOneByOne({ token, chatId, files, caption, withCaption }) {
  for (let i = 0; i < files.length; i++) {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('document', new Blob([await fs.promises.readFile(files[i])]), path.basename(files[i]));
    if (withCaption && i === 0 && caption) form.append('caption', caption);
    await withRateLimitRetry(() => callApi(token, 'sendDocument', form));
  }
}

// Gửi 1 nhóm dạng media group (documents) để Telegram hiện thành một cụm dọc liền nhau.
// Nếu Telegram từ chối nhóm, tách đôi để giữ dạng nhóm; chỉ gửi lẻ khi còn 1 ảnh.
async function sendDocumentGroup({ token, chatId, files, caption, withCaption }) {
  if (!files.length) return;
  if (files.length === 1) {
    await sendDocumentsOneByOne({ token, chatId, files, caption, withCaption });
    return;
  }
  try {
    await sendMediaGroup({ token, chatId, files, caption, withCaption });
  } catch (e) {
    if (e?.code === 'TELEGRAM_TIMEOUT') throw e;
    const mid = Math.ceil(files.length / 2);
    const left = files.slice(0, mid);
    const right = files.slice(mid);
    await sendDocumentGroup({ token, chatId, files: left, caption, withCaption });
    if (right.length) await sendDocumentGroup({ token, chatId, files: right, caption, withCaption: false });
  }
}

// Gửi TOÀN BỘ ảnh của thư mục trong một lượt: gom thành các album 10 ảnh (documents).
// Gửi tối đa 3 album cùng lúc: nhanh gần bằng gửi hết song song nhưng đỡ bị Telegram
// chặn tốc độ (429) vì dồn cả chục album nặng cùng lúc. Ảnh trong album giữ đúng thứ tự.
const GROUP_CONCURRENCY = 3;
async function sendProjectImages({ token, chatId, files, caption, onProgress }) {
  if (!token || !chatId) throw new Error('Chưa nhập Bot Token / Chat ID Telegram trong Cài đặt.');
  if (!files.length) return { sent: 0, groups: 0 };
  const groups = chunkFiles(files, MEDIA_GROUP_LIMIT);
  let sent = 0;
  let next = 0;
  const progress = () => {
    if (onProgress) { try { onProgress(sent, files.length); } catch (_) {} }
  };
  const workers = Array.from({ length: Math.min(GROUP_CONCURRENCY, groups.length) }, async () => {
    while (true) {
      const gi = next++;
      if (gi >= groups.length) return;
      await sendDocumentGroup({ token, chatId, files: groups[gi], caption, withCaption: gi === 0 });
      sent += groups[gi].length;
      progress();
    }
  });
  await Promise.all(workers);
  return { sent, groups: groups.length };
}

module.exports = { sendProjectImages, imageFilesIn, chunkFiles, MEDIA_GROUP_LIMIT };
