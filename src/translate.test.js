const test = require('node:test');
const assert = require('node:assert/strict');
const { viToEn } = require('./translate');

const realFetch = global.fetch;
function stubFetch(handler) {
  let calls = 0;
  global.fetch = async (...args) => { calls++; return handler(calls, ...args); };
  return { calls: () => calls, restore: () => { global.fetch = realFetch; } };
}
const okRes = (en) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => [[[en, 'x']]] });
const errRes = (status) => ({ ok: false, status, headers: { get: (h) => (h === 'retry-after' ? '0' : null) } });

test('bị giới hạn 429 thì tự thử lại và dịch thành công', async () => {
  const s = stubFetch(async (n) => (n < 3 ? errRes(429) : okRes('separate the outfit')));
  try {
    const r = await viToEn('tách trang phục lần một');
    assert.equal(r.en, 'separate the outfit');
    assert.equal(s.calls(), 3);
  } finally { s.restore(); }
});

test('bản dịch đã có trong bộ nhớ đệm thì không gọi mạng lại', async () => {
  const s = stubFetch(async () => okRes('cached result'));
  try {
    const a = await viToEn('câu cần nhớ lần hai');
    const b = await viToEn('câu cần nhớ lần hai');
    assert.equal(a.en, 'cached result');
    assert.equal(b.en, 'cached result');
    assert.equal(s.calls(), 1);
  } finally { s.restore(); }
});

test('hai lần dịch cùng một đoạn chạy song song chỉ gọi mạng một lần', async () => {
  const s = stubFetch(async () => {
    await new Promise((r) => setTimeout(r, 30));
    return okRes('shared result');
  });
  try {
    const [a, b] = await Promise.all([viToEn('câu dịch song song'), viToEn('câu dịch song song')]);
    assert.equal(a.en, 'shared result');
    assert.equal(b.en, 'shared result');
    assert.equal(s.calls(), 1);
  } finally { s.restore(); }
});

test('hết lượt thử lại vẫn 429 thì báo lỗi một lần tiền tố, không lặp chữ', async () => {
  const s = stubFetch(async () => errRes(429));
  try {
    await assert.rejects(() => viToEn('câu luôn bị giới hạn'), (e) => {
      assert.match(e.message, /^Google Dịch lỗi 429\. Kiểm tra mạng/);
      assert.equal((e.message.match(/Google Dịch lỗi/g) || []).length, 1);
      return true;
    });
    assert.equal(s.calls(), 3, 'thử tối đa 3 lần');
  } finally { s.restore(); }
});
