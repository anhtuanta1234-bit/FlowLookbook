const test = require('node:test');
const assert = require('node:assert/strict');
const flowSlots = require('./flow-slots');

// Giữ lại trạng thái ban đầu để các test không ảnh hưởng lẫn nhau.
const slots = flowSlots._test.slots;

function resetSlots() {
  for (const s of slots) {
    s.ownerProjectId = null;
    s.reserved = null;
    s.needsLogin = true;
    s.initialized = true;
    s.activeTasks = 0;
    s.everUsed = false;
    s.lastUsedAt = 0;
    s.holdUntil = 0;
    s.purging = null;
    s.chrome.close = async () => {};
    s.chrome.isRunning = async () => false;
  }
}

test('3 trình duyệt Flow có hồ sơ và cổng riêng, không đụng Firefly/Local và không trùng tên hồ sơ', () => {
  const names = [0, 1, 2].map((id) => flowSlots.profileNameFor(id));
  assert.equal(new Set(names).size, 3, 'mỗi trình duyệt một thư mục hồ sơ riêng');
  assert.ok(!names[1].includes(names[0]) && !names[2].includes(names[0]), 'tên hồ sơ phụ không chứa tên hồ sơ chính (tránh đóng nhầm tiến trình)');
  assert.ok(!names[1].includes(names[2]) && !names[2].includes(names[1]), 'các hồ sơ phụ không chứa tên của nhau');
  const ports = [0, 1, 2].map((id) => flowSlots.portFor(id));
  assert.equal(new Set(ports).size, 3, 'mỗi trình duyệt một cổng CDP riêng');
  for (const p of ports) assert.ok(p !== 9334 && p !== 9336, 'không trùng cổng Firefly (9334) hay Local (9336)');
});

test('mỗi dự án được gán trình duyệt riêng; dự án thứ 4 chờ tới khi có trình duyệt rảnh', async () => {
  resetSlots();
  flowSlots.setBusyCheck(() => true);
  const a = flowSlots.requestSlot('proj-A');
  const b = flowSlots.requestSlot('proj-B');
  const c = flowSlots.requestSlot('proj-C');
  assert.deepEqual([a.id, b.id, c.id], [0, 1, 2], '3 dự án đầu dùng 3 trình duyệt khác nhau');
  assert.equal(flowSlots.requestSlot('proj-D'), null, 'chỉ tối đa 3 trình duyệt, dự án thứ 4 phải xếp hàng');
  // Cùng một dự án luôn nhận lại đúng trình duyệt của mình.
  assert.equal(flowSlots.requestSlot('proj-B').id, 1, 'dự án giữ đúng trình duyệt đã gán');
});

test('trình duyệt rảnh của dự án cũ được dọn hồ sơ và bắt đăng nhập Gmail lại trước khi giao dự án mới', async () => {
  resetSlots();
  flowSlots.setBusyCheck(() => false);
  flowSlots.requestSlot('proj-A');
  flowSlots.requestSlot('proj-B');
  flowSlots.requestSlot('proj-C');
  flowSlots.markNeedsLogin(0, false);
  const d = flowSlots.requestSlot('proj-D');
  assert.equal(d.id, 0, 'lấy lại trình duyệt đang rảnh của dự án cũ');
  assert.equal(d.ownerProjectId, 'proj-D');
  assert.equal(flowSlots.needsLogin(0), true, 'bắt buộc đăng nhập lại Gmail trước khi chạy dự án mới');
  assert.ok(d.purging, 'đang dọn hồ sơ cũ');
  await d.purging;
  assert.equal(d.purging, null);
  assert.equal(d.reserved, null);
});

test('dự án đang có việc chạy/chờ thì không bị lấy lại trình duyệt; dự án đang xem không bị đóng', () => {
  resetSlots();
  flowSlots.setBusyCheck((id) => ['proj-A', 'proj-B', 'proj-C'].includes(id));
  flowSlots.requestSlot('proj-A');
  flowSlots.requestSlot('proj-B');
  flowSlots.requestSlot('proj-C');
  assert.equal(flowSlots.requestSlot('proj-D'), null, 'không cướp trình duyệt của dự án đang bận');
  flowSlots.setBusyCheck(() => false);
  flowSlots.markVisible(1, 10 * 60 * 1000);
  flowSlots.markVisible(2, 10 * 60 * 1000);
  const d = flowSlots.requestSlot('proj-D');
  assert.equal(d.id, 0, 'chỉ lấy trình duyệt không bận và không đang mở cho người dùng xem');
  return slots[0].purging;
});
