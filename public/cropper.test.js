const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'cropper.js'), 'utf8');

function cropOutputSize() {
  const start = src.indexOf('function cropOutputSize(');
  const end = src.indexOf('(function () {', start);
  assert.ok(start >= 0 && end > start, 'Phải có hàm tính kích thước ảnh sau khi cắt');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(src.slice(start, end) + '\nglobalThis.fn = cropOutputSize;', ctx);
  // Sao chép sang realm của test, nếu không deepEqual sẽ so lầm prototype của object trong vm.
  return (...args) => {
    const r = ctx.fn(...args);
    return { w: r.w, h: r.h };
  };
}

test('cắt từ ảnh 2K thì ảnh trả về vẫn đạt chuẩn 2K, giữ nguyên tỉ lệ', () => {
  const f = cropOutputSize();
  const r = f(1533, 1877, 1536, 2752); // đúng ảnh đang lỗi: gốc 1536×2752, cắt còn 1533×1877
  assert.ok(Math.max(r.w, r.h) >= 2048, 'cạnh dài phải đạt 2048');
  assert.ok(Math.min(r.w, r.h) >= 1024, 'cạnh ngắn phải đạt 1024');
  assert.ok(Math.abs(r.w / r.h - 1533 / 1877) < 0.001, 'không được bóp méo khung đã cắt');
});

test('vùng cắt đã đạt 2K thì không phóng thêm', () => {
  assert.deepEqual(cropOutputSize()(2048, 1536, 2752, 2048), { w: 2048, h: 1536 });
});

test('ảnh nguồn không 2K thì không giả thành 2K', () => {
  assert.deepEqual(cropOutputSize()(900, 1200, 1000, 1400), { w: 900, h: 1200 });
});

test('vùng cắt dẹt cũng được đưa về cạnh ngắn tối thiểu 1024', () => {
  const r = cropOutputSize()(2000, 100, 2048, 2048);
  assert.ok(Math.min(r.w, r.h) >= 1024, 'cạnh ngắn không được tụt dưới 1024');
});

test('hộp thoại cắt vẽ đúng vào kích thước mới sau khi tính', () => {
  assert.match(src, /const size = cropOutputSize\(w, h, iw, ih\)/, 'phải tính kích thước trước khi tạo canvas');
  assert.match(src, /out\.width = size\.w; out\.height = size\.h/, 'canvas phải lấy kích thước mới');
  assert.match(src, /drawImage\(bmp, x, y, w, h, 0, 0, size\.w, size\.h\)/, 'vẽ vùng cắt vào đúng khung mới');
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert.match(html, /\/cropper\.js\?v=20261129-crop-keep2k-1/, 'phải bump cache-buster của cropper');
});
