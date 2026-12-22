const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const flow = require('./flow');

const { projectNotFound, backToProjects, reopenFlowProject, waitProjectLocator, setAspect916, upscaleNotice, flowUpscaleError, chipHasModel, srcId, verifyComposerOrder, cleanModelLabel, findModelButton, moveDownload, Semaphore, openPicker, waitPickerItem, dismissCoachmark } = flow._test;

const resolveNow = () => Promise.resolve();
const never = () => new Promise(() => {});
const rejectSoon = () => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5));

// Trang giả tối thiểu: đủ API locator để kiểm tra dismissCoachmark mà không cần trình duyệt.
function fakeCoachPage(items) {
  const loc = (re) => {
    const hit = items.filter((it) => it.role !== 'text' && re.test(it.text));
    const any = items.filter((it) => re.test(it.text));
    const list = (arr) => ({
      count: async () => arr.length,
      nth: (i) => ({
        isVisible: async () => !!arr[i]?.visible,
        click: async () => { arr[i].clicked = true; },
      }),
    });
    return { role: list(hit), any: list(any) };
  };
  return {
    items,
    getByRole: (role, opts) => loc(opts.name).role,
    getByText: (re) => loc(re).any,
  };
}

test('popup chào mừng của Flow mới: bấm Skip để đóng rồi chạy tiếp như cũ', async () => {
  const items = [
    { text: 'Next', visible: true, clicked: false },
    { text: 'Skip', visible: true, clicked: false },
  ];
  const page = fakeCoachPage(items);
  assert.equal(await dismissCoachmark(page), true, 'phải bấm được Skip');
  assert.equal(items.find((i) => i.text === 'Skip').clicked, true, 'bấm đúng nút Skip, không bấm Next');
  assert.equal(items.find((i) => i.text === 'Next').clicked, false);

  const vi = fakeCoachPage([{ text: 'Bỏ qua', visible: true, clicked: false }]);
  assert.equal(await dismissCoachmark(vi), true, 'giao diện tiếng Việt dùng “Bỏ qua”');

  const hidden = fakeCoachPage([{ text: 'Skip', visible: false, clicked: false }]);
  assert.equal(await dismissCoachmark(hidden), false, 'popup đã tắt thì không bấm gì');

  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  assert.match(src, /await dismissCoachmark\(keep\)/, 'dọn popup ngay khi tool mở tab Flow lúc khởi động');
  assert.match(src, /async function openProjectsTab\(page\) \{\n  await dismissCoachmark\(page\)/, 'dọn popup trước khi bấm tab Dự án');
});

test('dọn tab sót lúc khởi động: đóng cả tab about:blank rỗng, giữ một tab thật', () => {
  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  const start = src.indexOf('async function closeStrayTabs()');
  const block = src.slice(start, src.indexOf('// Kiểm tra danh sách model', start));
  assert.match(block, /u === 'about:blank'/, 'đóng các tab about:blank còn sót từ lần chạy trước');
  assert.match(block, /const keep = pages\.find/, 'chọn một tab thật để giữ cửa sổ');
  assert.ok(!/pages\.slice\(1\)/.test(block), 'không bỏ qua tab rỗng ở vị trí đầu');
  assert.match(block, /p\.url\(\) !== 'about:blank'/, 'không chọn tab about:blank làm tab giữ lại');
  assert.ok(block.includes('flow\\.google\\.com\\/?(\\?|$)'), 'ưu tiên giữ trang chủ Flow thật');
});

test('trình duyệt Flow vừa mở lại thì dọn tab khôi phục từ phiên cũ', () => {
  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  assert.match(src, /chrome\.setLaunchCleanup\(\(\) => closeStrayTabs\(\)\.catch\(\(\) => \{\}\)\)/, 'đăng ký dọn tab ngay khi Chrome vừa spawn lại');
});

// Tab Flow giả: đủ hành vi để kiểm tra luồng "Không tìm thấy dự án" -> "Quay lại dự án" -> "Dự án mới".
function fakePage({ notFound = false, loggedIn = true } = {}) {
  const p = {
    current: notFound ? 'https://flow.google.com/404?reason=project' : 'https://flow.google.com/project/old',
    body: notFound ? 'Không tìm thấy dự án. Quay lại dự án' : 'Bạn muốn tạo gì?',
    clicks: [],
    url: () => p.current,
    evaluate: async () => /Không tìm thấy dự án/.test(p.body),
    waitForTimeout: async () => {},
    goto: async (u) => {
      p.current = u;
      p.body = /^https:\/\/flow\.google\.com\/?$/.test(u) ? 'Dự án mới' : 'Không tìm thấy dự án';
    },
    waitForURL: async (m) => {
      const ok = m instanceof RegExp ? m.test(p.current) : m(new URL(p.current));
      if (!ok) throw new Error('waitForURL: ' + p.current);
    },
    getByRole: (role, opts = {}) => ({ first: () => locator(role, opts.name) }),
    getByText: () => ({ first: () => locator('text', null) }),
  };
  function locator(role, name) {
    return {
      async count() {
        if (role === 'link') return /Quay lại dự án/.test(p.body) ? 1 : 0;
        if (role === 'button') return /Dự án mới/.test(p.body) ? 1 : 0;
        return 0;
      },
      async isVisible() { return loggedIn; },
      async click() {
        p.clicks.push(role + (name && name.source ? ':' + name.source : ''));
        if (role === 'link') { p.current = 'https://flow.google.com/'; p.body = 'Dự án mới'; }
        if (role === 'button' && /Dự án mới/.test(p.body)) {
          p.current = 'https://flow.google.com/project/new';
          p.body = 'Bạn muốn tạo gì?';
        }
      },
      async waitFor() {
        // ô nhập câu lệnh chỉ có khi đang đứng trong một dự án
        if (role === 'textbox' && !/\/project\//.test(p.current)) throw new Error('Không thấy ô nhập');
      },
    };
  }
  return p;
}

test('projectNotFound: nhận diện qua địa chỉ 404 của Flow', async () => {
  const page = { url: () => 'https://flow.google.com/404?reason=project', evaluate: async () => false };
  assert.equal(await projectNotFound(page), true);
});

test('projectNotFound: nhận diện qua chữ "Không tìm thấy dự án" trên trang', async () => {
  const page = { url: () => 'https://flow.google.com/', evaluate: async () => true };
  assert.equal(await projectNotFound(page), true);
});

test('projectNotFound: dự án bình thường thì không nhận nhầm', async () => {
  const page = { url: () => 'https://flow.google.com/project/abc', evaluate: async () => false };
  assert.equal(await projectNotFound(page), false);
});

test('backToProjects: bấm link "Quay lại dự án" và về trang chủ Flow', async () => {
  const page = fakePage({ notFound: true });
  await backToProjects(page);
  assert.equal(page.current, 'https://flow.google.com/');
  assert.deepEqual(page.clicks, ['link:Quay lại dự án']);
});

test('backToProjects: dùng nút "Quay lại dự án" nếu Flow đổi link thành nút', async () => {
  const page = fakePage({ notFound: true });
  page.getByRole = (role, opts = {}) => ({
    first: () => ({
      count: async () => (role === 'button' ? 1 : 0),
      click: async () => { page.clicks.push(role); page.current = 'https://flow.google.com/'; },
    }),
  });
  await backToProjects(page);
  assert.equal(page.current, 'https://flow.google.com/');
  assert.deepEqual(page.clicks, ['button']);
});

test('reopenFlowProject: quay lại dự án rồi tạo dự án Flow mới như quy trình cũ', async () => {
  const page = fakePage({ notFound: true });
  const url = await reopenFlowProject(page);
  assert.equal(url, 'https://flow.google.com/project/new');
  assert.deepEqual(page.clicks, ['link:Quay lại dự án', 'button:Dự án mới']);
  assert.equal(page.body, 'Bạn muốn tạo gì?');
});

test('waitProjectLocator: báo "gone" ngay khi Flow hiện không tìm thấy dự án', async () => {
  const page = { getByText: () => ({ first: () => ({ waitFor: resolveNow }) }) };
  assert.equal(await waitProjectLocator(page, { waitFor: never }, 50), 'gone');
});

test('waitProjectLocator: báo "ready" khi dự án mở được bình thường', async () => {
  const page = { getByText: () => ({ first: () => ({ waitFor: never }) }) };
  assert.equal(await waitProjectLocator(page, { waitFor: resolveNow }, 50), 'ready');
});

test('waitProjectLocator: "timeout" khi không thấy cả hai', async () => {
  const page = { getByText: () => ({ first: () => ({ waitFor: rejectSoon }) }) };
  assert.equal(await waitProjectLocator(page, { waitFor: rejectSoon }, 5), 'timeout');
});

test('chipHasModel: nhận đúng model theo tên, không nhầm 2.1 với 3 hay x3', () => {
  assert.equal(chipHasModel('🍌 Nano Banana 2.1 crop_9_16 x4', 'Nano Banana 2.1'), true);
  assert.equal(chipHasModel('🍌 Nano Banana 2.1 crop_9_16 x3', 'Nano Banana 3'), false);
  assert.equal(chipHasModel('🍌 Nano Banana 3 crop_9_16 x4', 'Nano Banana 2.1'), false);
  assert.equal(chipHasModel('🍌 Nano Banana 3 crop_9_16 x4', 'Nano Banana 3'), true);
  assert.equal(chipHasModel('🍌 Nano Banana 2 Lite crop_9_16 x4', 'Nano Banana 2.1'), false);
});

test('srcId: cùng ảnh với hậu tố kích thước khác nhau cho cùng một mã', () => {
  assert.equal(srcId('https://lh3.googleusercontent.com/ABC123=s1024'), 'ABC123');
  assert.equal(srcId('https://lh3.googleusercontent.com/ABC123=w800-h600?x=1'), 'ABC123');
  assert.equal(srcId('https://lh3.googleusercontent.com/ABC123=s1024-rj'), 'ABC123');
  assert.notEqual(srcId('https://x/AAA=s64'), srcId('https://x/BBB=s64'));
});

test('verifyComposerOrder: chờ thumbnail hiện rồi đối chiếu đúng thứ tự; lệch thứ tự thì dừng', async () => {
  let calls = 0;
  const slowPage = { evaluate: async () => { calls++; return calls < 3 ? [] : ['https://x/AAA=s64', 'https://x/BBB=w64']; } };
  const ok = await verifyComposerOrder(slowPage, ['https://x/AAA=s1024', 'https://x/BBB=s1024']);
  assert.deepEqual(ok, { verified: true, count: 2 });
  const wrongOrder = { evaluate: async () => ['https://x/BBB=s64', 'https://x/AAA=s64'] };
  await assert.rejects(() => verifyComposerOrder(wrongOrder, ['https://x/AAA=s1024', 'https://x/BBB=s1024']), /thứ tự/i);
});

test('chip model chỉ lấy nút đang hiện, không bắt nhầm menu model ẩn trong DOM', () => {
  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  assert.match(src, /button:visible\[aria-label="Điều kiện kích hoạt cài đặt"\]/);
  assert.doesNotMatch(src, /const match = names\.find\(\(n\) => lc\(n\) === lc\(want\)\)[\s\S]*?nano banana 2\\\.1/i, 'không được tự rơi về 2.1 khi model muốn chọn không có');
});

test('cleanModelLabel: bỏ 🍌 và arrow_drop_down khỏi tên model trên Flow', () => {
  assert.equal(cleanModelLabel('🍌 Nano Banana 2.1'), 'Nano Banana 2.1');
  assert.equal(cleanModelLabel('🍌 Nano Banana 3 arrow_drop_down'), 'Nano Banana 3');
  assert.equal(cleanModelLabel('Nano Banana 2 Lite'), 'Nano Banana 2 Lite');
});

test('findModelButton: bấm đúng nút mục model đang hiện, bỏ qua chip và nút xổ xuống', async () => {
  const labels = [
    '🍌 Nano Banana 3 crop_9_16 x4', // chip
    '🍌 Nano Banana 3 arrow_drop_down', // nút xổ xuống (aria Chọn nhóm mô hình)
    '🍌 Nano Banana 2 Lite',
    '🍌 Nano Banana 2.1',
    '🍌 Nano Banana 3',
  ];
  const ariaOf = (i) => (i === 0 ? 'Điều kiện kích hoạt cài đặt' : i === 1 ? 'Chọn nhóm mô hình' : null);
  const page = {
    locator: () => ({
      count: async () => labels.length,
      nth: (i) => ({
        getAttribute: async () => ariaOf(i),
        innerText: async () => labels[i],
      }),
    }),
  };
  assert.equal(await findModelButton(page, 'Nano Banana 2.1'), 3);
  assert.equal(await findModelButton(page, 'Nano Banana 3'), 4);
  assert.equal(await findModelButton(page, 'Nano Banana 9'), -1);
});

test('moveDownload: chuyển thẳng file ở thư mục tạm vào đích, không giữ bản sao', async () => {
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-movedl-'));
  try {
    const srcFile = path.join(dir, 'tai-pham-vi.png');
    fs.writeFileSync(srcFile, Buffer.alloc(4096, 7));
    const tmp = path.join(dir, 'dich.part');
    const fakeDl = { path: async () => srcFile, saveAs: async () => { throw new Error('không được gọi'); } };
    assert.equal(await moveDownload(fakeDl, tmp), true);
    assert.equal(fs.existsSync(tmp), true, 'file đích đã có');
    assert.equal(fs.existsSync(srcFile), false, 'bản tạm đã chuyển đi, không còn bản sao');
    // Đường dự phòng saveAs: phải xoá file gốc sau khi chép.
    const src2 = path.join(dir, 'goc2.png');
    fs.writeFileSync(src2, Buffer.alloc(4096, 9));
    const tmp2 = path.join(dir, 'dich2.part');
    const fakeDl2 = {
      path: async () => (fs.existsSync(src2) ? src2 : null),
      saveAs: async (p) => { fs.copyFileSync(src2, p); },
    };
    // path() còn tồn tại nên ưu tiên chuyển thẳng; mô phỏng path() rỗng để ép saveAs:
    const fakeDl3 = { path: async () => null, saveAs: async (p) => { fs.copyFileSync(src2, p); } };
    assert.equal(await moveDownload(fakeDl3, tmp2), true);
    assert.equal(fs.existsSync(tmp2), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('tải 2K thẳng về _tam: không đặt thư mục tải trung gian qua CDP (gây mất file tải)', () => {
  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  assert.doesNotMatch(src, /setDownloadBehavior/, 'không override thư mục tải của Playwright');
  assert.doesNotMatch(src, /_tam-tai2k/, 'không còn thư mục tạm trung gian');
});

test('Semaphore tải 2K: chạy đúng giới hạn song song, không hoá tuần tự', async () => {
  const sem = new Semaphore(4);
  let active = 0;
  let maxSeen = 0;
  const task = () => sem.run(async () => {
    active++;
    maxSeen = Math.max(maxSeen, active);
    await new Promise((r) => setTimeout(r, 60));
    active--;
  });
  await Promise.all([task(), task(), task(), task(), task(), task(), task(), task()]);
  assert.equal(maxSeen, 4, '8 việc với giới hạn 4 phải chạy 4 cùng lúc');
  assert.equal(sem.active, 0);
});

test('nút Làm lại theo giao diện Flow mới: bấm dấu ⋮ rồi mục Sử dụng lại câu lệnh trong menu', () => {
  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  assert.match(src, /moreOptions: \(tile\) => tile\.getByRole\('button', \{ name: \/Tuỳ chọn khác/, 'dấu ⋮ trên ảnh');
  assert.match(src, /reuseMenuItem: \(p\) => p\.locator\('text=Sử dụng lại câu lệnh'\)/, 'mục trong menu là text, không phải button role');
  assert.match(src, /async function clickReusePrompt\(p, tile\)[\s\S]*?L\.reuse\(tile\)\.click/, 'giữ đường cũ làm dự phòng sau đường menu mới');
});

test('trang chủ Flow mới: phải bấm tab Dự án trước thì nút Dự án mới mới hiện', () => {
  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  assert.match(src, /getByRole\('tab', \{ name: \/Dự án\/ \}\)/, 'bấm tab Dự án ở hàng Quy trình nhanh/Dự án/Học viện');
  assert.match(src, /async function openProjectsTab\(page\)[\s\S]*?await openProjectsTab\(page\);/, 'newFlowProject qua tab Dự án trước khi bấm Dự án mới');
});

test('Flow báo không tăng được độ phân giải: giữ đúng câu của Flow', () => {
  const notice = upscaleNotice('Rất tiếc, không thể tăng độ phân giải cho ảnh này.\nThử ảnh khác.');
  assert.equal(notice, 'Rất tiếc, không thể tăng độ phân giải cho ảnh này.');
  const e = flowUpscaleError(notice);
  assert.equal(e.code, 'FLOW_NO_UPSCALE');
  assert.match(e.message, /không thể tăng độ phân giải/);
  assert.match(e.message, /Thử lại 2K/);
});

test('Flow báo không nâng được độ phân giải bằng tiếng Anh', () => {
  assert.match(upscaleNotice('Unable to upscale this image to 2K.'), /Unable to upscale/);
  assert.equal(upscaleNotice('Upscale complete'), '');
  assert.equal(upscaleNotice('Bạn muốn tạo gì?'), '');
});

test('tải 2K đóng tab ngay khi xong và bỏ qua thử lại khi Flow báo rõ lỗi', () => {
  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  assert.match(src, /function keepDlPage\(page\)/, 'phải có điểm đóng tab 2K sau khi dùng');
  assert.match(src, /page\.close\(\)\.catch/, 'tab 2K phải được đóng để tiết kiệm RAM/CPU');
  assert.match(src, /if \(isFatalDlError\(e\)\) throw e;/, 'Flow báo không tăng được độ phân giải thì không thử lại');
  assert.match(src, /download\.saveAs\(tmp\)/, 'ưu tiên ghi file trực tiếp thay vì chuyển base64 qua CDP');
});

// Tab giả cho giao diện cài đặt Flow mới: tỉ lệ là nút xổ xuống, 9:16 nằm trong menu.
function fakeAspectPage({ aspect = '16:9', newUi = true, legacy = false, menu = true } = {}) {
  const state = { aspect, opened: false, esc: 0, picked: '' };
  const page = {
    state,
    keyboard: { press: async () => { state.esc++; } },
    locator(selector, opts = {}) {
      if (/Tỷ lệ khung hình|Aspect ratio/.test(selector)) {
        return {
          first() { return this; },
          count: async () => (newUi ? 1 : 0),
          getAttribute: async () => 'Tỷ lệ khung hình: ' + state.aspect,
          innerText: async () => state.aspect + ' arrow_drop_down',
          click: async () => { state.opened = true; },
        };
      }
      if (selector === '[role=menuitemradio]') {
        return {
          first() { return this; },
          waitFor: async () => { if (!menu) throw new Error('không có menu'); },
          click: async () => { state.aspect = '9:16'; state.picked = 'menu'; },
        };
      }
      // lựa chọn 9:16 kiểu cũ trong bảng cài đặt
      return {
        first() { return this; },
        count: async () => (legacy ? 1 : 0),
        click: async () => { state.aspect = '9:16'; state.picked = 'legacy'; },
      };
    },
  };
  return page;
}

test('Flow mới: chọn 9:16 từ nút xổ xuống "Tỷ lệ khung hình", không phải role=radio', async () => {
  const page = fakeAspectPage({ aspect: '16:9' });
  assert.equal(await setAspect916(page), true);
  assert.equal(page.state.aspect, '9:16');
  assert.equal(page.state.picked, 'menu');
  assert.equal(page.state.opened, true, 'phải mở menu tỉ lệ trước khi chọn');
});

test('Flow mới: đã đúng 9:16 thì không mở menu lần nữa', async () => {
  const page = fakeAspectPage({ aspect: '9:16' });
  assert.equal(await setAspect916(page), true);
  assert.equal(page.state.opened, false);
});

test('Flow cũ vẫn chọn được 9:16 dạng radio trong bảng cài đặt', async () => {
  const page = fakeAspectPage({ aspect: '16:9', newUi: false, legacy: true });
  assert.equal(await setAspect916(page), true);
  assert.equal(page.state.aspect, '9:16');
  assert.equal(page.state.picked, 'legacy');
});

test('Flow đổi giao diện lạ: không tìm thấy 9:16 thì báo thất bại và đóng menu', async () => {
  const page = fakeAspectPage({ aspect: '16:9', menu: false });
  assert.equal(await setAspect916(page), false);
  assert.equal(page.state.esc, 1, 'phải đóng menu để không chặn thao tác sau');
});

test('Đăng nhập Flow: Chrome full màn hình nhưng nằm dưới app; xem lại thì đưa lên trước', () => {
  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  const open = src.slice(src.indexOf('async function open()'), src.indexOf('const hide ='));
  assert.match(open, /const before = await status\(\)/, 'kiểm tra trạng thái đăng nhập trước khi mở');
  assert.match(open, /if \(!before\.loggedIn\)[\s\S]*?chrome\.showWindow\(\{ maximize: true, focus: false \}\)/, 'chưa đăng nhập: full màn hình nhưng không kéo Chrome lên trước');
  assert.match(open, /if \(!before\.loggedIn\)[\s\S]*?focusAppWindow\(\)/, 'giữ app ở trên để Chrome không che tool');
  assert.match(open, /await sleep\(150\);[\s\S]*?focusAppWindow\(\)/, 'đưa app lên lại nếu Chrome giành foreground muộn');
  assert.match(open, /await chrome\.showWindow\(\{ maximize: true \}\)/, 'đã đăng nhập: mở full màn hình và đưa lên xem');
  assert.match(src, /win\.moveTop\(\)[\s\S]*?win\.focus\(\)/, 'đưa cửa sổ app lên trên mà vẫn giữ Chrome full màn hình');
});

// ---- H?p ch?n ?nh c?a Flow: m? l?i h?p ch?n v� t�m l?i m?c ?nh khi Flow v? l?i danh s�ch ----
// ---- Hộp chọn ảnh của Flow: mở lại hộp chọn và tìm lại mục ảnh khi Flow vẽ lại danh sách ----
// Page giả: ô tìm kiếm hiện sau `visibleOnTry` lần bấm dấu +; mục ảnh hiện sau `appearAt` lần dò.
function fakePickerPage({ visibleOnTry = 1, appearAt = 1, clearOnRead = false, initialValue = '' } = {}) {
  const state = { opens: 0, searchVisible: false, fills: [], value: initialValue, polls: 0, reads: 0 };
  const searchNode = {
    isVisible: async () => state.searchVisible,
    inputValue: async () => {
      state.reads++;
      return clearOnRead && state.reads % 2 === 0 ? '' : state.value;
    },
    fill: async (v) => { state.fills.push(v); state.value = v; },
  };
  const itemNode = {
    first() { return this; }, last() { return this; }, filter() { return this; }, locator() { return this; },
    isVisible: async () => { state.polls++; return state.polls >= appearAt; },
    evaluate: async () => false,
    fill: async () => {},
  };
  const panelNode = {
    first() { return this; }, last() { return this; }, filter() { return this; }, locator() { return this; },
    isVisible: async () => false,
    count: async () => 0,
    evaluate: async () => false,
    click: async () => {},
    waitFor: async () => {},
  };
  const page = {
    state,
    mouse: { move: async () => {} },
    keyboard: { press: async () => {} },
    getByPlaceholder: () => ({ first: () => searchNode }),
    locator: (sel) => (String(sel).startsWith('button:visible') ? itemNode : panelNode),
    getByRole: () => ({
      first: () => ({ click: async () => { state.opens++; state.searchVisible = state.opens >= visibleOnTry; } }),
    }),
  };
  return page;
}

test('waitPickerItem: điền lại tên khi Flow xoá chữ trong ô tìm kiếm rồi trả về mục ảnh', async () => {
  const page = fakePickerPage({ appearAt: 3, clearOnRead: true });
  page.state.searchVisible = true;
  const item = await waitPickerItem(page, 'flmxroy02wej0f', 3000);
  assert.ok(item, 'phải tìm thấy mục ảnh');
  assert.ok(page.state.fills.length >= 2, 'phải điền lại tên sau khi ô tìm kiếm bị xoá');
  assert.equal(page.state.fills.pop(), 'flmxroy02wej0f');
});

test('waitPickerItem: hết thời gian mà không thấy mục ảnh thì trả null (không ném lỗi Playwright thô)', async () => {
  const page = fakePickerPage({ appearAt: Infinity });
  page.state.searchVisible = true;
  const t0 = Date.now();
  const item = await waitPickerItem(page, 'flxxx', 80);
  assert.equal(item, null);
  assert.ok(Date.now() - t0 < 3000);
});

test('openPicker: bấm dấu + lần đầu chỉ đóng hộp chọn cũ thì tự mở lại', async () => {
  const page = fakePickerPage({ visibleOnTry: 2 });
  await openPicker(page);
  assert.equal(page.state.opens, 2);
  assert.equal(page.state.searchVisible, true);
});

test('openPicker: không mở được hộp chọn thì báo lỗi tiếng Việt rõ ràng', async () => {
  const page = fakePickerPage({ visibleOnTry: 99 });
  await assert.rejects(() => openPicker(page), /Không mở được hộp chọn ảnh của Flow/);
});

test('attachFiles: mục ảnh không hiện thì thử lại một lần và báo lỗi kèm tên tệp thật', () => {
  const src = fs.readFileSync(path.join(__dirname, 'flow.js'), 'utf8');
  const block = src.slice(src.indexOf('async function attachFiles'), src.indexOf('async function verifyByFingerprint'));
  assert.match(block, /let item = await waitPickerItem\(p, x\.name, 25000\)/, 'chờ mục ảnh có giới hạn, không chờ mù 30 giây');
  assert.match(block, /await openPicker\(p\);[\s\S]*?item = await waitPickerItem\(p, x\.name, 25000\)/, 'đóng/mở lại hộp chọn rồi tìm lại một lần');
  assert.match(block, /Flow không hiện ảnh vừa tải lên trong hộp chọn/, 'báo lỗi tiếng Việt rõ ràng');
  assert.ok(!/pickerItem\(p, x\.name\)\.waitFor\(\{ timeout: 30000 \}\)/.test(block), 'không còn chờ thô 30 giây trên locator nội bộ');
});
