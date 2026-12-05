// Gửi ảnh Bước 4 lên Telegram bằng Bot API.
// Ảnh gửi dạng Document (sendDocument) để Telegram giữ nguyên chất lượng 2K,
// không nén lại như khi gửi dạng photo.
const fs = require('fs');
const path = require('path');

const IMAGE_RE = /\.(png|jpe?g|webp)$/i;

function apiUrl(token, method) {
  return `https://api.telegram.org/bot${token}/${method}`;
}

async function callApi(token, method, body, timeoutMs = 120000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (timer.unref) timer.unref();
  try {
    const r = await fetch(apiUrl(token, method), { method: 'POST', body, signal: ctrl.signal });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data.ok === false) {
      const e = new Error(data.description || `Telegram trả lỗi ${r.status}`);
      e.code = 'TELEGRAM';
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

function imageFilesIn(dir) {
  try {
    return fs.readdirSync(dir)
      .filter((name) => IMAGE_RE.test(name))
      .map((name) => path.join(dir, name))
      .filter((file) => { try { return fs.statSync(file).size > 0; } catch (_) { return false; } });
  } catch (_) { return []; }
}

// Gửi từng ảnh một (Document). Ảnh đầu tiên mang chú thích chung của dự án/ngày.
async function sendProjectImages({ token, chatId, files, caption, onProgress }) {
  if (!token || !chatId) throw new Error('Chưa nhập Bot Token / Chat ID Telegram trong Cài đặt.');
  if (!files.length) return { sent: 0 };
  let sent = 0;
  for (const file of files) {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('document', new Blob([fs.readFileSync(file)]), path.basename(file));
    if (sent === 0 && caption) form.append('caption', caption);
    await callApi(token, 'sendDocument', form);
    sent++;
    if (onProgress) { try { onProgress(sent, files.length); } catch (_) {} }
  }
  return { sent };
}

module.exports = { sendProjectImages, imageFilesIn };
