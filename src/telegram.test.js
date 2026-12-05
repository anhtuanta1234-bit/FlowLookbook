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
  assert.deepEqual(await telegram.sendProjectImages({ token: 'x', chatId: '1', files: [] }), { sent: 0 });
});
