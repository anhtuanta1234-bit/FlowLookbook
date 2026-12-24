const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const flowSlots = require('./flow-slots');

// Giữ lại trạng thái ban đầu để các test không ảnh hưởng lẫn nhau.
const slots = flowSlots._test.slots;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-slots-test-'));
test.after(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {} });
flowSlots._test.setProfileDir((id) => path.join(tmpRoot, 'profile-' + id));

function resetSlots() {
  for (const s of slots) {
    s.ownerProjectId = null;
    s.reserved = null;
    s.needsLogin = true;
    s.initialized = true;
    s.activeTasks = 0;
    s.jobs = 0;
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
  assert.equal(flowSlots.MAX_SLOTS, 3, 'tối đa 3 trình duyệt Flow');
});

test('mỗi dự án được gán cố định một trình duyệt; dự án thứ 4 chờ, không chiếm trình duyệt của dự án khác', async () => {
  resetSlots();
  flowSlots.setBusyCheck(() => false);
  const a = flowSlots.requestSlot('proj-A');
  const b = flowSlots.requestSlot('proj-B');
  const c = flowSlots.requestSlot('proj-C');
  assert.deepEqual([a.id, b.id, c.id], [0, 1, 2], '3 dự án đầu dùng 3 trình duyệt khác nhau');
  assert.equal(flowSlots.requestSlot('proj-D'), null, 'hết trình duyệt trống thì dự án thứ 4 phải xếp hàng');
  assert.equal(flowSlots.ownerOf(0), 'proj-A', 'không lấy lại trình duyệt đang thuộc dự án khác dù dự án đó đang rảnh');
  // Cùng một dự án luôn nhận lại đúng trình duyệt của mình (kể cả khi trình duyệt khác trống).
  assert.equal(flowSlots.requestSlot('proj-B').id, 1, 'dự án giữ đúng trình duyệt đã gán');
  flowSlots.releaseProject('proj-A');
  await slots[0].purging;
  assert.equal(flowSlots.requestSlot('proj-D').id, 0, 'chỉ khi dự án cũ bị xóa/giải phóng thì dự án mới mới nhận trình duyệt trống');
  assert.equal(flowSlots.requestSlot('proj-B').id, 1, 'dự án 2 vẫn giữ Flow 2, không nhảy sang Flow 1 đang trống');
});

test('giải phóng trình duyệt bình thường (xóa dự án chưa gửi Telegram): giữ phiên Gmail, không dọn hồ sơ', async () => {
  resetSlots();
  flowSlots.setBusyCheck(() => false);
  flowSlots.requestSlot('proj-A');
  flowSlots.requestSlot('proj-B');
  flowSlots.requestSlot('proj-C');
  flowSlots.markNeedsLogin(0, false);
  let purged = false;
  flowSlots.onPurge((id) => { if (id === 0) purged = true; });
  flowSlots.releaseProject('proj-A');
  assert.equal(flowSlots.ownerOf(0), null, 'dự án bị xóa thì trả lại trình duyệt');
  assert.equal(flowSlots.needsLogin(0), false, 'giữ nguyên đăng nhập Gmail của trình duyệt');
  assert.equal(slots[0].purging, null, 'không dọn hồ sơ');
  assert.equal(purged, false, 'không xóa dữ liệu trình duyệt');
  const d = flowSlots.requestSlot('proj-D');
  assert.equal(d.id, 0, 'dự án mới nhận đúng trình duyệt vừa giải phóng');
  assert.equal(d.ownerProjectId, 'proj-D');
  assert.equal(flowSlots.needsLogin(0), false, 'vẫn dùng phiên Gmail đã đăng nhập');
});

test('chỉ khi gửi hết Telegram xong (wipe): dọn sạch hồ sơ và bắt buộc đăng nhập Gmail lại', async () => {
  resetSlots();
  flowSlots.setBusyCheck(() => false);
  flowSlots.requestSlot('proj-A');
  flowSlots.markNeedsLogin(0, false);
  let purged = false;
  flowSlots.onPurge((id) => { if (id === 0) purged = true; });
  const purging = flowSlots.releaseProject('proj-A', { wipe: true });
  assert.equal(flowSlots.ownerOf(0), null, 'bỏ chủ sở hữu');
  assert.equal(flowSlots.needsLogin(0), true, 'phải đăng nhập lại Gmail trước khi chạy');
  assert.ok(purging, 'đang dọn hồ sơ cũ');
  await purging;
  assert.equal(slots[0].purging, null);
  assert.equal(purged, true, 'hồ sơ cũ (cookie/cache/lịch sử) bị xóa sạch');
  const d = flowSlots.requestSlot('proj-D');
  assert.equal(d.id, 0, 'dự án mới nhận đúng trình duyệt vừa giải phóng');
  assert.equal(d.ownerProjectId, 'proj-D');
  assert.equal(flowSlots.needsLogin(0), true, 'chưa đăng nhập thì không được chạy');
});

test('mỗi trình duyệt chạy tối đa 4 tab Flow song song (3 trình duyệt = 12 tab) và chờ suất theo từng trình duyệt', () => {
  resetSlots();
  flowSlots.setBusyCheck(() => false);
  // Slot chưa đăng nhập thì không nhận dự án, cũng không chiếm giữ chỗ.
  assert.equal(flowSlots.requestReadySlot('proj-X'), null, 'slot chưa đăng nhập thì không nhận');
  assert.equal(flowSlots.ownerOf(0), null, 'không giữ chỗ slot chưa đăng nhập');
  for (const id of ['proj-A', 'proj-B', 'proj-C']) {
    const idx = ['proj-A', 'proj-B', 'proj-C'].indexOf(id);
    flowSlots.markNeedsLogin(idx, false);
    const s = flowSlots.requestReadySlot(id);
    assert.ok(s, 'có trình duyệt cho ' + id);
    assert.equal(s.id, idx, 'mỗi dự án 1 trình duyệt riêng');
    for (let i = 0; i < 4; i++) {
      assert.equal(flowSlots.hasCapacity(s.id), true, `${id} còn suất tab ${i + 1}/4`);
      flowSlots.reserveTask(s.id);
    }
    assert.equal(flowSlots.hasCapacity(s.id), false, `${id} đã đủ 4 tab song song`);
    flowSlots.releaseTask(s.id);
    assert.equal(flowSlots.hasCapacity(s.id), true, 'xong 1 tab thì còn suất lại');
  }
  assert.equal(flowSlots.MAX_TABS_PER_BROWSER, 4);
  // Đủ 12 tab trên 3 trình duyệt, dự án thứ 4 vẫn chờ vì hết trình duyệt trống.
  for (const s of slots) { s.jobs = 4; }
  assert.equal(flowSlots.requestReadySlot('proj-D'), null, 'hết trình duyệt trống thì dự án mới chờ');
});

test('slot chưa đăng nhập không chiếm giữ dự án mới; dự án đang chờ chỉ nhận slot sau khi đã đăng nhập', () => {
  resetSlots();
  flowSlots.setBusyCheck(() => false);
  flowSlots.markNeedsLogin(0, false);
  flowSlots.requestReadySlot('proj-A');
  flowSlots.markNeedsLogin(0, true);
  flowSlots.markNeedsLogin(1, false);
  const b = flowSlots.requestReadySlot('proj-B');
  assert.equal(b.id, 1, 'dự án mới dùng trình duyệt đã đăng nhập khác, không kẹt vào slot chưa đăng nhập');
  assert.equal(flowSlots.slotOfProject('proj-A').id, 0, 'dự án A giữ đúng trình duyệt cũ');
  assert.equal(flowSlots.ownerOf(0), 'proj-A');
  assert.equal(flowSlots.needsLogin(0), true, 'trình duyệt cũ vẫn chờ đăng nhập lại');
});

test('phân công dự án ↔ trình duyệt được lưu xuống đĩa, khởi động lại vẫn đúng và bỏ dự án không còn tồn tại', async () => {
  resetSlots();
  flowSlots.setBusyCheck(() => false);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-slots-'));
  const file = path.join(tmp, 'flow-slots.json');
  flowSlots.attachState(file);
  flowSlots.requestSlot('proj-A');
  flowSlots.requestSlot('proj-B');
  flowSlots.markNeedsLogin(1, false);
  flowSlots._test.saveState();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.owners, { 0: 'proj-A', 1: 'proj-B' });
  // Giả lập khởi động lại: xóa RAM rồi nạp lại từ đĩa.
  resetSlots();
  flowSlots.attachState(file);
  assert.equal(flowSlots.ownerOf(0), 'proj-A');
  assert.equal(flowSlots.ownerOf(1), 'proj-B');
  assert.equal(flowSlots.needsLogin(1), false, 'trạng thái đã đăng nhập được giữ');
  assert.equal(flowSlots.requestSlot('proj-A').id, 0, 'dự án cũ vẫn chạy đúng trình duyệt cũ sau khi khởi động lại');
  // Dự án A không còn tồn tại (bị xóa lúc app tắt) → giải phóng để dự án mới dùng.
  flowSlots.reconcile((id) => id === 'proj-B');
  assert.equal(flowSlots.ownerOf(0), null);
  assert.equal(flowSlots.needsLogin(0), true);
  await slots[0].purging;
});
