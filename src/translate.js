// Dịch prompt Việt -> Anh bằng Google Dịch (miễn phí, không cần khóa).
// Chỉ gửi đoạn chữ prompt, không gửi ảnh hay dữ liệu cá nhân. Dịch sát chữ nên giữ đúng văn phong câu tiếng Việt.
// Endpoint miễn phí hay bị Google giới hạn tần suất (HTTP 429) theo mạng/IP khi gọi dồn dập:
// thử lại có giãn cách khi bị giới hạn/lỗi tạm thời, lưu bộ nhớ đệm bản dịch và gộp các lần dịch trùng.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cache = new Map(); // text -> bản dịch (đổi ô qua lại không gọi lại mạng)
const inflight = new Map(); // text -> Promise đang dịch dở

async function fetchPart(q) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=vi&tl=en&dt=t', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ q }).toString(),
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        const data = await res.json();
        return (data[0] || []).map((x) => x[0]).join('');
      }
      lastErr = new Error('Google Dịch lỗi ' + res.status);
      if (!(res.status === 429 || res.status >= 500) || attempt === 2) throw lastErr;
      const ra = Number(res.headers && res.headers.get ? res.headers.get('retry-after') : NaN);
      const wait = Number.isFinite(ra) ? Math.min(Math.max(ra, 0) * 1000, 10000) : 800 * 2 ** attempt;
      if (wait > 0) await sleep(wait);
    } catch (e) {
      if (e === lastErr) throw e;
      lastErr = e;
      if (attempt === 2) throw e;
      await sleep(800 * 2 ** attempt);
    }
  }
  throw lastErr;
}

async function googleTranslate(text) {
  // giữ cách gọi ảnh: "ảnh 1" -> "image 1" trước khi dịch
  const src = text.replace(/ảnh\s*(\d+)/gi, 'image $1');
  const parts = [];
  for (const block of src.split(/(\n+)/)) {
    if (!block.trim()) { parts.push({ raw: block }); continue; }
    // cắt khối dài theo câu để không vượt giới hạn
    let cur = '';
    for (const sentence of block.split(/(?<=[.;!?])\s+/)) {
      if (cur && (cur + ' ' + sentence).length > 1200) { parts.push({ q: cur }); cur = sentence; }
      else cur = cur ? cur + ' ' + sentence : sentence;
    }
    if (cur) parts.push({ q: cur });
  }
  let out = '';
  for (const part of parts) {
    if (part.raw !== undefined) { out += part.raw; continue; }
    out += (await fetchPart(part.q)) + ' ';
  }
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\b[Pp]hoto (\d)/g, 'image $1')
    .replace(/\b[Pp]icture (\d)/g, 'image $1')
    .replace(/\bcostumes\b/g, 'outfits').replace(/\bcostume\b/g, 'outfit').replace(/\bCostume\b/g, 'Outfit')
    .trim();
}

// Trả về { en, engine }
async function viToEn(text) {
  if (!text || !text.trim()) return { en: '', engine: null };
  if (cache.has(text)) return { en: cache.get(text), engine: 'google' };
  if (inflight.has(text)) return inflight.get(text);
  const job = (async () => {
    try {
      const en = await googleTranslate(text);
      cache.set(text, en);
      if (cache.size > 200) cache.delete(cache.keys().next().value);
      return { en, engine: 'google' };
    } catch (e) {
      const msg = String(e?.message || e);
      const base = /^Google Dịch lỗi/.test(msg) ? msg : 'Google Dịch lỗi: ' + msg;
      throw new Error(base + '. Kiểm tra mạng hoặc tự gõ ô tiếng Anh.');
    } finally {
      inflight.delete(text);
    }
  })();
  inflight.set(text, job);
  return job;
}

module.exports = { viToEn };
