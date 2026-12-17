const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Dùng thư mục dữ liệu tạm để test được bộ đệm project.json mà không đụng data/ thật.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-store-'));
process.env.FLOW_DATA_DIR = dataDir;
process.env.FLOW_OUTPUT_ROOT = path.join(dataDir, 'output');
process.env.FLOW_DISABLE_FIXED_OUTPUT = '1';
const store = require('./store');
const { templates, cleanOldLogoWordingIn } = store;

// Câu phong cách chụp 35mm/film grain và danh sách "Tránh: da nhựa..." đã bị bỏ
// ở v1.1.18 nhưng chỉ ở bước 1 → user vẫn thấy ở bước 2, 3. Khoá lại ở đây cho mọi bước.
const REMOVED = [
  'Phong cách ảnh chụp đời thực',
  'shot on 35mm',
  'slight film grain',
  'Tránh: da nhựa',
  'da nhựa, CGI',
];

test('mẫu prompt mặc định của mọi bước không chứa đoạn phong cách 35mm / Tránh da nhựa', () => {
  const all = templates();
  const steps = Object.keys(all);
  assert.ok(steps.length >= 3, 'phải có đủ các bước 1, 2, 3');

  for (const step of steps) {
    const prompt = String(all[step]?.vi ?? '');
    for (const phrase of REMOVED) {
      assert.ok(!prompt.toLowerCase().includes(phrase.toLowerCase()),
        `${step}.vi không được chứa "${phrase}"`);
    }
  }
});

test('máy cài mới có ô prompt trống; prompt riêng nằm ở data/templates.json', () => {
  const all = templates();
  for (const step of Object.keys(all)) assert.equal(all[step].vi, '', `${step}.vi phải trống`);
});

test('tên dự án đã gửi Telegram trong ngày được lưu riêng và chặn tạo lại', () => {
  store.markSentProjectName('dự án 1');
  store.markSentProjectName('Dự án 1'); // gọi lại không tạo bản trùng
  assert.equal(store.sentProjectNameToday('dự án 1'), true, 'nhớ tên đã gửi hôm nay dù dự án đã bị xóa');
  assert.equal(store.sentProjectNameToday('DỰ ÁN 1'), true, 'so tên không phân biệt hoa/thường');
  assert.equal(store.sentProjectNameToday('dự án 2'), false, 'tên khác vẫn tạo được');
  assert.deepEqual(store.sentProjectsToday(), ['dự án 1'], 'chỉ lưu một lần cho mỗi tên');
});

test('dự án cũ còn nhật ký “Bạn đã bấm Ổn” tự đổi thành Chọn khi đọc project', () => {
  const p = {
    s3: {
      scenes: [{
        logoRemoval: {
          note: 'Bạn đã bấm “Ổn”: ảnh sạch được giữ trong anhdaxoalogo.',
          error: 'Chờ bấm Ổn để tải ảnh.',
          phases: [{ note: 'Đã xóa logo, bấm Ổn để lưu ảnh sạch.' }],
        },
      }],
    },
  };
  cleanOldLogoWordingIn(p);
  const lr = p.s3.scenes[0].logoRemoval;
  assert.equal(lr.note, 'Bạn đã bấm “Chọn”: ảnh sạch được giữ trong anhdaxoalogo.');
  assert.equal(lr.error, 'Chờ bấm Chọn để tải ảnh.');
  assert.equal(lr.phases[0].note, 'Đã xóa logo, bấm Chọn để lưu ảnh sạch.');
  assert.equal(cleanOldLogoWordingIn(null), undefined, 'không crash khi dự án chưa có s3');
});

// Nhiều dự án chạy cùng lúc: ghi/đọc project.json quá nhiều làm giao diện giật.
// Bộ đệm phải trả ngay bản mới nhất cho load() và chỉ ghi đĩa khi tới lượt.
test('bộ đệm dự án: load thấy ngay thay đổi vừa save, flushAll mới ghi xuống đĩa', () => {
  const p = store.createProject('Áo thun nam');
  p.telegramSentDay = '2026-12-06';
  p.s3.scenes.push({ id: 'scene1', order: 1, runs: [], extras: [], chosen: null });
  store.save(p);

  const fromRam = store.load(p.id);
  assert.equal(fromRam.s3.scenes.length, 1, 'load phải thấy dữ liệu vừa save (chưa cần chờ ghi đĩa)');
  assert.equal(fromRam.telegramSentDay, '2026-12-06', 'mốc ngày gửi Telegram phải được giữ nguyên');

  store.flushAll();
  const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects', p.id, 'project.json'), 'utf8'));
  assert.equal(raw.s3.scenes.length, 1, 'flushAll ghi đúng bản mới nhất xuống đĩa');
  assert.equal(raw.telegramSentDay, '2026-12-06');

  // Sửa bản đang giữ trong RAM không được làm bẩn bộ đệm khi chưa save lại.
  fromRam.s3.scenes.push({ id: 'khong-luu', order: 2, runs: [], extras: [], chosen: null });
  assert.equal(store.load(p.id).s3.scenes.length, 1, 'load trả bản độc lập, không lộ thay đổi chưa save');
});

test('xóa dự án là bỏ luôn bộ đệm: không còn ảnh cũ hiện lại sau khi xóa', () => {
  const p = store.createProject('Quần jean');
  store.save(p);
  assert.ok(store.load(p.id));
  store.remove(p.id);
  assert.equal(store.load(p.id), null, 'load sau khi xóa phải là null');
  assert.equal(fs.existsSync(path.join(dataDir, 'projects', p.id)), false, 'thư mục dự án cũng bị xóa');
});

test('đổi tên dự án: thư mục ảnh 2K chuyển theo tên mới, giữ nguyên file bên trong', () => {
  const p = store.createProject('Áo cũ đổi tên');
  store.save(p);
  const dir = store.outputDirFor(p);
  fs.mkdirSync(path.join(dir, 'anhdaxoalogo'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'anhdaxoalogo', 'anh-sach.png'), 'x');
  const { folder, moved } = store.moveProjectOutputFolder(p, 'Áo mới đổi tên');
  assert.equal(moved, true);
  assert.equal(folder, 'Áo mới đổi tên');
  assert.equal(fs.existsSync(path.join(dir, 'anhdaxoalogo', 'anh-sach.png')), false, 'thư mục cũ đã chuyển đi');
  assert.equal(fs.readFileSync(path.join(path.dirname(dir), folder, 'anhdaxoalogo', 'anh-sach.png'), 'utf8'), 'x', 'file còn nguyên trong thư mục mới');
  // Đổi hoa/thường cùng một thư mục thì giữ nguyên, không tạo thư mục hậu tố.
  const q = store.createProject('Quần jean đổi tên');
  store.save(q);
  store.outputDirFor(q);
  const same = store.moveProjectOutputFolder(q, 'QUẦN JEAN ĐỔI TÊN');
  assert.equal(same.moved, false);
  assert.equal(same.folder.toLowerCase(), 'quần jean đổi tên');
});

test('dự án cũ thiếu trường vẫn được chuẩn hóa và giữ mốc ngày gửi Telegram', () => {
  const p = store.normalizeProject({
    id: 'abcdef1234', name: 'DA1', createdAt: 1, stage: 4, telegramSentDay: '2026-12-06', s3: {},
  });
  assert.equal(p.telegramSentDay, '2026-12-06', 'mốc ngày gửi phải còn để sang ngày mới tự xóa');
  assert.deepEqual(p.s3.scenes, [], 'dự án thiếu s3 vẫn có mảng cảnh rỗng, không crash');
  assert.equal(p.stage, 4, 'dự án đang ở Bước 4 phải giữ Bước 4 khi mở lại');
  assert.equal(p.maxStage, 4, 'bước cao nhất cũng phải giữ Bước 4');
});

test('dự án có stage lạ (không phải 1-4) được đưa về Bước 1', () => {
  const p = store.normalizeProject({ id: 'abcdef1234', name: 'DA2', stage: 9, s3: {} });
  assert.equal(p.stage, 1);
});
