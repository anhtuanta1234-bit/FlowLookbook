const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const telegram = require('./telegram');

test('telegram: chỉ lấy file ảnh có dữ liệu, bỏ file khác và file rỗng', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-tg-'));
  try {
    fs.writeFileSync(path.join(dir, '01.png'), 'x');
    fs.writeFileSync(path.join(dir, '02.JPG'), 'x');
    fs.writeFileSync(path.join(dir, '03.webp'), 'x');
    fs.writeFileSync(path.join(dir, 'ghi-chu.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'rong.png'), '');
    const names = telegram.imageFilesIn(dir).map((f) => path.basename(f)).sort();
    assert.deepEqual(names, ['01.png', '02.JPG', '03.webp']);
    assert.deepEqual(telegram.imageFilesIn(path.join(dir, 'khong-co')), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('telegram: chưa nhập Bot Token / Chat ID thì báo lỗi rõ, không gửi', async () => {
  await assert.rejects(
    telegram.sendProjectImages({ token: '', chatId: '1', files: ['a.png'] }),
    /Bot Token \/ Chat ID/,
  );
  await assert.rejects(
    telegram.sendProjectImages({ token: 'x', chatId: '', files: ['a.png'] }),
    /Bot Token \/ Chat ID/,
  );
  // Không có file thì không gọi mạng, trả về 0.
  assert.deepEqual(await telegram.sendProjectImages({ token: 'x', chatId: '1', files: [] }), { sent: 0, groups: 0 });
});

test('telegram: gửi cả thư mục thành album 10 ảnh một lần (không gửi lẻ từng ảnh)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-tg-group-'));
  const realFetch = globalThis.fetch;
  try {
    for (let i = 1; i <= 12; i++) fs.writeFileSync(path.join(dir, `${String(i).padStart(2, '0')}.png`), 'x');
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), body: opts.body });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: [] }) };
    };
    const out = await telegram.sendProjectImages({
      token: 'x', chatId: '1', files: telegram.imageFilesIn(dir), caption: 'dự án 1 - 06/12/2026',
    });
    assert.deepEqual(out, { sent: 12, groups: 2 });
    assert.equal(calls.length, 2, '12 ảnh → 2 album (10 + 2), không gửi 12 lần');
    assert.ok(calls.every((c) => /sendMediaGroup/.test(c.url)));
    // Album gửi song song nên thứ tự gọi không cố định: phân theo số ảnh trong album.
    const medias = calls.map((c) => JSON.parse(c.body.get('media')));
    const ten = medias.find((m) => m.length === 10);
    const two = medias.find((m) => m.length === 2);
    assert.ok(ten && two, 'phải có đúng một album 10 ảnh và một album 2 ảnh');
    assert.equal(ten[0].type, 'document');
    assert.equal(ten[0].caption, 'dự án 1 - 06/12/2026', 'chú thích nằm ở ảnh đầu album đầu');
    assert.ok(!two[0].caption, 'album sau không lặp chú thích');
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('telegram: album bị từ chối thì tự gửi từng ảnh để không mất ảnh', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-tg-fallback-'));
  const realFetch = globalThis.fetch;
  try {
    for (let i = 1; i <= 3; i++) fs.writeFileSync(path.join(dir, `${i}.png`), 'x');
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), body: opts.body });
      if (String(url).includes('/sendMediaGroup')) {
        return { ok: false, status: 400, json: async () => ({ ok: false, description: 'Bad Request: wrong file type' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    };
    const out = await telegram.sendProjectImages({
      token: 'x', chatId: '1', files: telegram.imageFilesIn(dir), caption: 'dự án 2 - 06/12/2026',
    });
    assert.deepEqual(out, { sent: 3, groups: 1 });
    assert.equal(calls.filter((c) => c.url.includes('/sendDocument')).length, 3, 'gửi bù đủ 3 ảnh');
    const docs = calls.filter((c) => c.url.includes('/sendDocument'));
    assert.equal(docs[0].body.get('caption'), 'dự án 2 - 06/12/2026', 'chú thích chỉ gắn 1 lần');
    assert.ok(!docs[1].body.get('caption'));
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('telegram: ảnh lấy theo thứ tự tự nhiên 1, 2, …, 10 để album đúng thứ tự cảnh', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-tg-order-'));
  try {
    for (const name of ['10.png', '2.png', '1.png']) fs.writeFileSync(path.join(dir, name), 'x');
    assert.deepEqual(
      telegram.imageFilesIn(dir).map((f) => path.basename(f)),
      ['1.png', '2.png', '10.png'],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
