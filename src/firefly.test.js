const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const cfg = require('./config');
const firefly = require('./firefly');
const { _test } = firefly;

const src = fs.readFileSync(path.join(__dirname, 'firefly.js'), 'utf8');

test('vùng xóa logo luôn nằm trọn trong khung ảnh', () => {
  const m = _test.normalizeMask({ xPct: -20, yPct: 120, wPct: 500, hPct: -9 });
  assert.equal(m.xPct, 0);
  assert.equal(m.yPct, 99);
  assert.ok(m.wPct > 0 && m.xPct + m.wPct <= 100);
  assert.ok(m.hPct > 0 && m.yPct + m.hPct <= 100);
});

test('mask mặc định đúng vùng logo ảnh mẫu 768x1376', () => {
  assert.deepEqual(_test.normalizeMask(undefined), { xPct: 89.94, yPct: 94.352, wPct: 6.12, hPct: 3.343 });
  assert.match(_test.fireflyHome(), /^https:\/\/firefly\.adobe\.com(?:\/|$)/);
});

test('nhận diện đúng thông báo hết lượt, không nhầm nút "Lượt tạo miễn phí theo ngày"', () => {
  assert.equal(_test.isQuotaText('Bạn đã sử dụng hết lượt tạo miễn phí theo ngày.'), true);
  assert.equal(_test.isQuotaText('Out of generative credits'), true);
  assert.equal(_test.isQuotaText('Lượt tạo miễn phí theo ngày'), false);
  assert.equal(_test.isQuotaText('Chấm sửa và xóa'), false);
});

test('màn hình nâng cấp trả phí cũng là hết lượt free, báo đổi mail khác', () => {
  assert.equal(_test.isQuotaText('Nâng cấp lên gói trả phí để tiếp tục.'), true);
  assert.equal(_test.isQuotaText('Upgrade to a paid plan to continue generating.'), true);
  assert.equal(_test.isQuotaText('Mua thêm lượt tạo sinh'), true);
  assert.equal(_test.isQuotaText('Bạn có 10 lượt tạo miễn phí theo ngày'), false);
  assert.equal(_test.isQuotaText('Hôm nay còn 0 lượt tạo'), true, 'Firefly hiện báo số lượt còn lại bằng câu này');
  assert.equal(_test.isQuotaText('Bạn đã dùng hết số lượt tạo miễn phí hằng ngày.'), true);
  assert.match(src, /Firefly đang dùng lượt free hàng ngày và đã hết\. Vui lòng đổi mail khác/);
});

test('checkQuota đọc ngay trang Firefly khi bấm Kết nối, không tạo ảnh và không tự mở Chrome', () => {
  assert.equal(typeof firefly.checkQuota, 'function', 'phải có hàm kiểm tra lượt theo yêu cầu nút Kết nối');
  assert.match(src, /async function checkQuota\(\) \{[\s\S]{0,900}chromium\.connectOverCDP/, 'chỉ đính vào Chrome đang chạy');
  assert.match(src, /cfg\.get\(\)\.fireflyCdpPort/, 'đúng cổng Firefly như hàm status(), không đọc nhầm cổng Flow');
  assert.match(src, /if \(!st\.browser\) return out/, 'Chrome chưa mở thì không tự spawn');
  assert.match(src, /browser\.close\(\)\.catch/, 'đọc xong chỉ ngắt CDP, không tắt Chrome');
  assert.match(src, /isFireflyUrl\(p\.url\(\)\)/, 'chỉ đọc tab Firefly');
  assert.match(src, /detectQuotaBlock\(p, state\)/, 'dùng lại bộ nhận diện banner hết lượt đã kiểm tra');
  assert.match(src, /out\.quota = true/, 'trả về cờ hết lượt cho giao diện');
  assert.match(src, /checkedAt: Date\.now\(\)/, 'có mốc thời gian để giao diện khóa banner đã tắt');
  const check = src.slice(src.indexOf('async function checkQuota()'), src.indexOf('async function open()'));
  assert.ok(!/ensureBrowser\(/.test(check), 'không tự mở Chrome chỉ để kiểm tra lượt');
});

test('chỉ coi banner hết lượt là có thật khi nó visible, không đếm tooltip ẩn trong shadow DOM', () => {
  assert.match(src, /function stateHasQuota\(state\) \{[\s\S]*?return isQuotaText\(state\?\.body\);/, 'chỉ tin body, không tin deepText/uiText');
  assert.ok(!/isQuotaText\(state\?\.deepText\)/.test(src), 'không đọc text ẩn');
  assert.ok(!/isQuotaText\(state\?\.uiText\)/.test(src), 'không đọc text ẩn');
  assert.match(src, /const count = Math\.min\(await loc\.count\(\)\.catch\(\(\) => 0\), 12\)/);
  assert.match(src, /loc\.nth\(i\)\.isVisible\(\)/, 'kiểm tra từng kết quả có thật sự hiện không');
});

test('đường dẫn editor luôn nằm trên firefly.adobe.com', () => {
  assert.equal(_test.editorUrl(), 'https://firefly.adobe.com/image-editor');
});

test('trạng thái Firefly đọc cổng CDP riêng 9334, không đọc nhầm cổng Flow 9333', async () => {
  const flowHits = { n: 0 };
  const fireflyHits = { n: 0 };
  const flowSrv = http.createServer((req, res) => {
    flowHits.n++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify([{ type: 'page', url: 'about:blank' }]));
  });
  const fireflySrv = http.createServer((req, res) => {
    fireflyHits.n++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify([{ type: 'page', url: 'https://firefly.adobe.com/' }]));
  });
  await Promise.all([
    new Promise((r) => flowSrv.listen(0, '127.0.0.1', r)),
    new Promise((r) => fireflySrv.listen(0, '127.0.0.1', r)),
  ]);
  const originalGet = cfg.get;
  cfg.get = () => ({ ...originalGet(), cdpPort: flowSrv.address().port, fireflyCdpPort: fireflySrv.address().port });
  try {
    const st = await firefly.status();
    assert.equal(st.browser, true);
    assert.equal(st.loggedIn, true, 'phải thấy tab Firefly trên cổng riêng');
    assert.ok(fireflyHits.n > 0, 'phải hỏi /json/list cổng Firefly');
  } finally {
    cfg.get = originalGet;
    await Promise.all([
      new Promise((r) => flowSrv.close(r)),
      new Promise((r) => fireflySrv.close(r)),
    ]);
  }
});

test('Firefly dùng web component, chờ ổn định và đóng tab khi lỗi/xong', () => {
  assert.match(src, /sp-menu-item\[href="\/image-editor"\]/, 'Phải nhận diện menu item thật của Firefly');
  assert.match(src, /await waitForFireflyReady\(p\)/, 'Phải đợi tài khoản ổn định trước khi bấm menu');
  assert.match(src, /await waitForEditorReady\(p\)/, 'Phải đợi trình chỉnh sửa sẵn sàng');
  assert.match(src, /await clickEnabledAny\(/, 'Chỉ bấm nút đang active');
  assert.match(src, /await input\.setInputFiles\(imagePath\)/, 'Upload thẳng vào input file ẩn');
  assert.match(src, /applyBrush\(p, cfg\.get\(\)\.logoRemoveMask, imagePath, cfg\.get\(\)\.logoBrushSize, ratio916\)/, 'Chấm mask theo khung 9:16 với cỡ cọ đã cấu hình');
  assert.match(src, /catch \(e\) \{[\s\S]*?await releaseTab\(key\)/, 'Lỗi prepare phải đóng tab Firefly');
  assert.match(src, /finally \{[\s\S]*?await releaseTab\(key\)/, 'Tải xong atau lỗi đều đóng tab Firefly');
});

test('nhận diện màn hình chọn ảnh Firefly mới: nút "Tải lên", không chỉ "Tải ảnh lên"', () => {
  assert.match(src, /uploadBtn:[\s\S]{0,260}Tải lên/);
  assert.match(src, /uploadBtnText:/);
  assert.match(src, /hasEditorApp:[\s\S]{0,320}Tải lên/);
  assert.match(src, /\[L\.uploadBtn, L\.uploadBtnText\]/, 'phải bấm được cả nút dạng text trong shadow DOM');
  assert.match(src, /input file=\$\{!!st\.hasUpload\}/, 'lỗi upload phải kèm trạng thái để dễ tra cứu');
});

test('banner hết lượt không làm mất ảnh đã tạo: có nút Tải xuống thì tải tiếp', () => {
  assert.match(src, /async function downloadReady\(page\)[\s\S]*?isVisible\([\s\S]*?isEnabled/);
  assert.match(src, /if \(await downloadReady\(page\)\) return true; \/\/ Ảnh đã tạo xong/);
  assert.match(src, /detectQuotaBlock\(page, state\) && !\(await downloadReady\(page\)\)/, 'đợi tải: chỉ báo hết lượt khi không có nút tải');
  assert.match(src, /!\(await downloadReady\(p\)\) && await detectQuotaBlock\(p\)/, 'bấm tải: ảnh đã tạo thì không chặn');
});

test('lỗi / hết lượt / tạm dừng thì đóng ngay tab Firefly để nhẹ RAM', () => {
  assert.match(src, /require\('\.\/chrome-firefly'\)/, 'Firefly phải dùng Chrome riêng, không chung profile với Flow');
  assert.ok(!src.includes('keepTabOnQuota'), 'không còn giữ tab khi Firefly chặn tải');
  assert.match(src, /async function closeIfIdle\(\)[\s\S]*?if \(tabs\.size \|\| loginKeepAlive\) return;[\s\S]*?setTimeout\(\(\) => \{ idleCloseTimer = null; chrome\.close\(\)\.catch\(\(\) => \{\}\); \}, 30000\)/, 'không còn tab nào thì đóng Chrome Firefly sau 30 giây để tiết kiệm RAM/CPU');
  assert.match(src, /function cancelIdleClose\(\)[\s\S]*?clearTimeout\(idleCloseTimer\)/, 'có tab mới thì hủy hẹn tắt Chrome');
  assert.match(src, /async function getTab\(key\)[\s\S]*?cancelIdleClose\(\)/, 'ảnh kế tiếp dùng lại Chrome đang ấm');
  assert.match(src, /async function closeIdleNow\(\)[\s\S]*?await chrome\.close\(\)/, 'lỗi/quota đóng ngay khi cần');
  assert.match(src, /async function releaseTab\(key\)[\s\S]*?await closeIfIdle\(\)/, 'xong / lỗi thì đóng tab và hẹn tắt process Chrome');
  assert.match(src, /async function downloadPrepared\([\s\S]*?finally \{\s*await releaseTab\(key\);\s*\}/, 'tải lỗi cũng đóng tab ngay');
  assert.ok(!src.includes('quotaBlocked'), 'không giữ cửa sổ Firefly chờ đổi Gmail');
  const prepareQuota = src.slice(src.indexOf('async function prepareScene('), src.indexOf('async function downloadPrepared('));
  assert.ok(!/await open\(\)\.catch/.test(prepareQuota), 'hết lượt KHÔNG tự bật cửa sổ Chrome: chỉ mở khi bấm “Đổi Gmail”');
  assert.match(prepareQuota, /loginKeepAlive = false;[\s\S]*?throw e;/, 'hết lượt thì đóng Chrome ẩn, không giữ cửa sổ');
  assert.match(src, /closeProjectTabs, closeAll, closeIdleNow/, 'tắt tool / hết lượt phải đóng luôn Chrome Firefly');
});

test('ảnh sạch tải về được fit đúng chiều rộng/cao của ảnh gốc', () => {
  assert.match(src, /async function fitImageToSize\(page, file, size\)/, 'có bộ ép kích thước file sạch');
  assert.match(src, /c\.width = w; c\.height = h;/, 'canvas đúng kích thước ảnh gốc');
  assert.match(src, /Math\.max\(w \/ bmp\.width, h \/ bmp\.height\)/, 'crop giữa theo tỷ lệ gốc, không kéo giãn');
  assert.match(src, /imageSmoothingQuality = 'high'/, 'scale chất lượng cao');
  const dl = src.slice(src.indexOf('async function downloadPrepared('), src.indexOf('function hasSceneTab('));
  assert.match(dl, /matchSize/, 'downloadPrepared nhận kích thước ảnh gốc');
  assert.match(dl, /await fitImageToSize\(p, final, matchSize\)/, 'tải xong thì fit ngay trên tab Firefly');
  assert.match(dl, /outSize = \{ width: matchSize\.width, height: matchSize\.height \}/, 'trả về đúng kích thước đã ép');
  assert.match(src, /return buf\.length > 1024 \? buf : null/, 'fit lỗi thì giữ nguyên ảnh đã tải, không hỏng lượt');
});

test('canvas mask dù bị thu nhỏ vẫn được chọn, không chấm nhầm canvas nền', () => {
  assert.match(src, /if \(isMask \? \(box\.width < 10 \|\| box\.height < 10\)/, 'không loại canvas mask vì nhỏ hơn 60/100px');
  assert.match(src, /score = isMask \? -Infinity : Math\.abs/, 'mask-canvas được ưu tiên tuyệt đối');
  assert.ok(!src.includes('box.width < 60'), 'ngưỡng cũ loại canvas mask khi cửa sổ nhỏ đã bỏ');
});

test('chấm cọ thử lại khi Firefly chưa nhận nét, mỗi lần lấy box canvas mới', () => {
  assert.match(src, /const boxBefore = \(await waitForMaskCanvas\(page\)\)\.box/);
  assert.match(src, /const brush = await setBrushSize\(page, brushSize\);[\s\S]*?const boxAfter = \(await waitForMaskCanvas\(page\)\)\.box/, 'đóng hộp cọ xong phải lấy box mới');
  assert.match(src, /for \(; attempts < 3 && !ready; attempts\+\+\)/, 'nút Xóa chưa bật thì chấm lại tối đa 3 lần');
  assert.match(src, /box = \(await waitForMaskCanvas\(page\)\)\.box;[\s\S]*?cx = box\.x \+ rel\.x \* box\.width/, 'mỗi lần thử tính lại tọa độ theo box hiện tại');
  assert.match(src, /if \(!ready\) throw new Error\('Firefly không nhận nét chấm/);
});

test('chiếu NGUYÊN tab Chrome, không chụp riêng canvas/không phóng to, mượt và không nổi cửa sổ', () => {
  const previewFn = src.slice(src.indexOf('async function preview('), src.indexOf('module.exports ='));
  assert.match(src, /Chiếu TRỰC TIẾP nguyên tab Chrome/);
  assert.ok(!/findCanvas\(page, \{ prefer9x16: true \}\)\)\.box/.test(previewFn), 'không còn chụp riêng vùng canvas để rồi phóng to');
  assert.ok(!/scale: 2|clip:/.test(previewFn), 'không scale, không truyền clip: giữ đúng viewport tab');
  assert.match(src, /Page\.startScreencast', \{\s*format: 'jpeg', quality: 60, maxWidth: 960, maxHeight: 540, everyNthFrame: 1,/, 'chiếu bằng CDP screencast: Chrome tự đẩy khung, không chụp lại từng ảnh');
  assert.match(src, /Page\.screencastFrame/, 'nhận khung liên tục từ Chrome');
  assert.match(src, /Page\.screencastFrameAck/, 'ack từng khung để Chrome tiếp tục gửi');
  assert.match(previewFn, /await startScreencast\(tab, page\)/, 'dùng khung screencast mới nhất trước');
  assert.ok(!/quality: 82/.test(src), 'bỏ chụp JPEG 82 chậm 0,5 giây/khung');
  assert.match(previewFn, /now - previewCache\.at < 180/, 'chỉ cache ngắn cho khung dự phòng đầu tiên');
  assert.match(previewFn, /if \(!\/image-editor\/i\.test\(page\.url\(\)\)\) return \{ ok: false \}/, 'chỉ chiếu đúng tab editor của cảnh, không lấy tab Firefly gốc');
  assert.match(previewFn, /const pr = tabs\.get\(key\);/, 'chiếu đúng tab của cảnh đó, không lấy nhầm tab cảnh khác');
  assert.ok(!/\.\.\.tabs\.entries\(\)/.test(previewFn), 'bỏ dự phòng vớt tab cùng dự án');
  assert.match(src, /if \(!tab\.cdp\) \{[\s\S]*?Emulation\.setFocusEmulationEnabled', \{ enabled: true \}/, 'giữ focus trang để minimize không làm đứng/đen khung chiếu');
  assert.match(src, /tab\.cdp = await previewTimeout\(page\.context\(\)\.newCDPSession\(page\), 1500\)/, 'dùng lại session CDP, không tạo lại mỗi lần chụp');
  assert.match(src, /await detachPreview\(t\); await t\.page\.close\(\)/, 'đóng tab thì huỷ session chụp');
  const prepare = src.slice(src.indexOf('async function prepareScene('), src.indexOf('async function downloadPrepared('));
  assert.ok(!/showWindow\(|bringToFront\(/.test(prepare), 'chạy Firefly không làm Chrome nổi lên');
  assert.match(prepare, /await chrome\.hideWindow\(\)\.catch\(\(\) => \{\}\)/, 'bắt đầu xóa logo thì dời cửa sổ cũ ra ngoài màn hình (vẫn full size)');
  assert.match(src, /async function background\(\) \{[\s\S]*?loginKeepAlive = false;[\s\S]*?chrome\.hideWindow\(\)/, 'có hàm đưa Firefly về nền ngay khi bấm Chạy tất cả');
  assert.match(src, /status, checkQuota, open, reveal, background, preview,/, 'endpoint gọi được hàm đưa về nền và hàm check lượt');
  assert.match(src, /const pg = pages\.find\(\(x\) => \/image-editor\/i\.test\(x\.url\(\)\)\) \|\| pages\[0\]/, '“Xem Firefly” mở đúng tab editor của ảnh đang xem');
  assert.match(src, /isFireflyUrl\(x\.url\(\)\) && !\/image-editor\/i\.test\(x\.url\(\)\)/, '“Kết nối” không kéo tab editor về trang chủ');
});

test('đọc trạng thái Firefly qua shadow DOM, không đếm sai nút bị ẩn', () => {
  assert.match(src, /el\.shadowRoot/, 'Phải đi qua shadowRoot của web component');
  assert.match(src, /const deepText =/, 'Phải gom text từ trong shadow DOM');
  assert.match(src, /hasEditorApp:/, 'Phải nhận diện editor thật, không phải khung điều hướng');
  assert.match(src, /Không tin cookie _pin_unauth/, 'Không được chặn nhầm sau khi đã đăng nhập');
  assert.match(src, /if \(!\(await waitForFireflyReady\(p\)\)\) throw loginError\(\)/, 'Chưa đăng nhập thì báo lỗi đăng nhập ngay');
  assert.match(src, /if \(state\.login\) return false;[\s\S]*hasEditorApp/, 'Editor chỉ sẵn sàng khi có công cụ xóa');
  assert.match(src, /if \(!ready\) throw loginError\(\);/, 'Editor không tải được thì báo đăng nhập rõ ràng');
  assert.ok(src.includes('depth > 26'), 'Editor nằm sâu hơn 10 lớp shadow root: không được dừng sớm');
  assert.ok(src.includes("await p.goto(editorUrl(), { waitUntil: 'domcontentloaded', timeout: 45000 })"), 'Vào thẳng editor, không lệ thuộc role của menu');
});

test('chọn khung hình chuẩn 9:16 trước khi chấm vùng logo', () => {
  assert.ok(src.includes('async function selectAspect916(page)'));
  assert.ok(src.includes('sp-menu-item[value="9:16"]'), 'Preset 9:16 nằm trong picker "Thêm" của Firefly');
  assert.ok(src.includes("getByRole('combobox', { name: /^Thêm$|More/i })"), 'Phải mở picker "Thêm" trước khi chọn 9:16');
  assert.ok(src.includes("getByRole('button', { name: /^Cắt$/i })"), 'Chọn xong phải bấm "Cắt" để áp dụng khung');
  assert.ok(src.includes('const ratio916 = await selectAspect916(p)'), 'Phải chọn khung ngay sau khi upload, trước khi chấm mask');
  assert.match(src, /const ratio916 = await selectAspect916\(p\)[\s\S]*?applyBrush\(p, cfg\.get\(\)\.logoRemoveMask, imagePath, cfg\.get\(\)\.logoBrushSize, ratio916\)/);
  assert.match(src, /waitClickable\(page, \[L\.ratioPicker, L\.moreRatio\]/, 'Chờ picker thật active thay vì sleep cố định');
  assert.match(src, /dismissFireflyDialogs\(page, 1500\)/, 'Chờ hộp Xác nhận cắt theo điều kiện, không ngủ 1500ms rồi mới bấm');
});

test('báo rõ từng thao tác Firefly trên Bước 4, có xác nhận cắt và chờ thông báo hoàn tất', () => {
  assert.ok(src.includes("name: /^Xác nhận cắt$/i"), 'Giao diện hiện có hộp xác nhận sau khi bấm Cắt');
  assert.ok(src.includes('await dismissFireflyDialogs(p)'), 'Phải đóng hộp chắn trước khi chấm cọ');
  assert.match(src, /logoBrushSize\}…`\);\n(?:.*\n){0,2}?\s*await dismissFireflyDialogs\(p\)\.catch\(\(\) => \{\}\);\n\s*onPhase\?\.\('Đang chấm vào đúng vùng logo/, 'Đóng hộp thoại lần nữa ngay trước khi chấm cọ');
  assert.ok(src.includes('await waitForRemovalComplete(p)'), 'Chờ Firefly báo xong mới cho tải');
  assert.ok(src.includes('Đang cắt ảnh về khung chuẩn 9:16…'));
  assert.ok(src.includes('Đang bấm công cụ Chấm sửa và xóa…'));
  assert.ok(src.includes('Đang mở Cài đặt cọ, chọn cỡ ${cfg.get().logoBrushSize}…'));
  assert.ok(src.includes('Đang chấm vào đúng vùng logo trên ảnh 9:16…'));
  assert.ok(src.includes('Đang bấm Xóa để Firefly xóa logo…'));
  assert.ok(src.includes('Bấm “Chọn” để lưu ảnh sạch'));
  assert.ok(src.includes('Đang bấm nút Tải xuống trên Firefly…'), 'Tool tự bấm Tải xuống trước khi bạn bấm Chọn');
});

test('giữ ảnh Firefly trong _tamanhxoalogo của dự án, bấm Chọn mới chuyển sang anhdaxoalogo', () => {
  assert.ok(src.includes('const preparedImages = new Map()'), 'có bộ đệm ảnh xem trước');
  assert.match(src, /async function holdPrepared\(/, 'xong thì giữ bytes trước, chưa ghi ra anhdaxoalogo');
  assert.match(src, /const PREVIEW_DIRNAME = '_tamanhxoalogo'/, 'ảnh xem trước nằm trong thư mục _tamanhxoalogo');
  assert.match(src, /const LEGACY_PREVIEW_DIRNAME = '_tamxoalogo'/, 'có tên cũ để tự đổi thư mục đã có');
  assert.match(src, /function migrateLegacyPreviewDir\(projectId, outDir\)/, 'tự chuyển ảnh từ thư mục tạm cũ sang tên mới');
  assert.match(src, /function previewInfo\(projectId, sceneId\)[\s\S]*?store\.outputDirFor\(p\)/, 'thư mục xem trước lấy theo output của dự án');
  assert.match(src, /path\.join\(outDir, PREVIEW_DIRNAME\)/, 'nằm ngay trong output dự án, không phải %APPDATA%');
  assert.match(src, /const info = previewInfo\(projectId, sceneId\);[\s\S]*?fs\.writeFileSync\(file, buffer\)/, 'ghi ảnh vừa tải vào _tamanhxoalogo ngay, không đợi bấm Chọn');
  assert.ok(!src.includes('preparedPreviewDir()'), 'không còn dùng thư mục firefly-preview tạm cũ');
  assert.match(src, /download\.url\(\)/, 'ưu tiên đọc blob ngay trong tab Firefly');
  assert.match(src, /function installDownloadHook\(page\)/, 'bắt blob đúng lúc Firefly bấm tải');
  assert.match(src, /HTMLAnchorElement\.prototype\.click/, 'hook chỉ vào anchor tải ảnh, không bắt mọi blob');
  assert.match(src, /async function readHookedBlob\(page, url\)/, 'đọc blob đã bắt trước khi bị thu hồi');
  assert.match(src, /readBlobInPage\(page, url\)/, 'fetch blob trong trang, không phụ thuộc file tạm');
  assert.match(src, /for await \(const chunk of download\.createReadStream\(\)\)/, 'stream chỉ là dự phòng');
  assert.match(src, /const saved = download\.saveAs\(tmp\)/, 'saveAs chạy ngay, không chờ đọc blob xong mới chép');
  assert.match(src, /Promise\.race\(\[saved, sleep\(5000\)\]\)/, 'đợi chép xong (có giới hạn) rồi mới dọn file tạm của tool');
  assert.match(src, /download\.path\(\)/, 'dự phòng: đọc trực tiếp file tạm Playwright nếu stream/blob lỗi');
  assert.match(src, /isImageBytes\(buf\)/, 'chỉ nhận file thật sự là ảnh, không lưu nhầm trang lỗi');
  assert.match(src, /preparedImages\.set\(key, \{ buffer/, 'lưu bytes theo projectId:sceneId');
  assert.match(src, /imageExtFromBuffer\(buffer\)/, 'đuôi ảnh lấy theo nội dung, không tin tên Firefly trả về');
  assert.match(src, /function preparedImage\(projectId, sceneId\)[\s\S]*?fs\.readFileSync\(file\)/, 'mất RAM thì vẫn đọc lại được từ _tamxoalogo');
  assert.match(src, /downloadGoneError\(e\)/, 'file tạm mất thì báo lỗi dễ hiểu');
  assert.ok(src.includes('FIREFLY_DOWNLOAD_GONE'));
  assert.match(src, /async function savePrepared\(/, 'bấm Chọn mới có hàm ghi đĩa');
  assert.match(src, /fs\.writeFileSync\(tmp, data\.buffer \|\| fs\.readFileSync\(data\.file\)\)/, 'ghi từ bytes/file đã giữ, không bấm tải lần 2');
  assert.match(src, /removePreparedPreview\(projectId, sceneId\)/, 'xong thì dọn file xem trước trong _tamanhxoalogo');
  assert.match(src, /fitImageToSize\(t\.page, tmp, matchSize\)/, 'vẫn ép đúng kích thước ảnh gốc');
  assert.match(src, /function removePreviewDir\(projectId\)[\s\S]*?migrateLegacyPreviewDir\(String\(projectId\), outDir\)[\s\S]*?fs\.rmSync\(path\.join\(outDir, PREVIEW_DIRNAME\), \{ recursive: true, force: true \}\)/, 'xong cả khung thì xóa _tamanhxoalogo');
});

test('tự bấm tải lại nếu file tạm Firefly bị dọn, không bắt nhầm ảnh trung gian', () => {
  assert.match(src, /async function grabDownloadBytes\(p\)/, 'có hàm tải + đọc an toàn');
  assert.match(src, /e\.code !== 'FIREFLY_DOWNLOAD_GONE'/, 'chỉ thử lại khi mất file tạm');
  assert.match(src, /const buffer = await grabDownloadBytes\(p\)/, 'holdPrepared dùng đường đọc an toàn');
  assert.ok(!/URL\.createObjectURL\s*=/.test(src), 'không hook createObjectURL dễ bắt nhầm ảnh trung gian');
  assert.match(src, /download\.path\(\)/, 'dự phòng đọc file tạm Playwright');
  assert.match(src, /download\.saveAs\(tmp\)/, 'dự phòng cuối lưu ra file do tool quản lý');
});

test('chọn cỡ cọ thật trong hộp Cài đặt cọ vẽ, rồi chấm đúng 1 lần vào canvas mask', () => {
  assert.ok(src.includes("#gen-remove-brush-settings-trigger"), 'Phải mở nút Cài đặt cọ vẽ thật của Firefly');
  assert.ok(src.includes('sp-slider[label="Kích thước cọ"]'), 'Slider thật nằm trong web component sp-slider');
  assert.match(src, /await range\.focus\(\);[\s\S]*?page\.keyboard\.press\('Home'\)[\s\S]*?ArrowRight/, 'Phải tăng cỡ cọ bằng bàn phím như người thật, không gán .value');
  assert.match(src, /await page\.keyboard\.press\('Escape'\)/, 'Đóng hộp cài đặt cọ trước khi chấm');

  assert.match(src, /async function findCanvas\(page, \{ prefer9x16 = false \} = \{\}\)/);
  assert.ok(src.includes('/mask-canvas/i.test(cls)'), 'Chọn canvas mask 9:16, không chọn canvas nền to hơn');
  assert.match(src, /await waitForMaskCanvas\(page\)\)\.box/, 'Chấm trên canvas mask thật');
  assert.match(src, /await page\.mouse\.move\(cx, cy\);[\s\S]*?await page\.mouse\.down\(\);[\s\S]*?await page\.mouse\.up\(\);/, 'Chấm tại tâm logo (có thử lại nếu Firefly chưa nhận)');
  assert.ok(!src.includes('strokes.push'), 'Không quét nhiều nét làm sai thao tác người dùng');
  assert.match(src, /cfg\.get\(\)\.logoBrushSize/, 'Cỡ cọ lấy từ cài đặt, mặc định 16');
});

test('chờ đúng câu Firefly báo hoàn tất tạo sinh trước khi tải', () => {
  assert.equal(_test.isRemovalDone('Đã hoàn tất thao tác tạo sinh'), true);
  assert.equal(_test.isRemovalDone('Hoàn tất thao tác tạo sinh'), true);
  assert.equal(_test.isRemovalDone('Lượt tạo miễn phí theo ngày'), false);
  assert.equal(_test.isRemovalDone('Bạn đã tải xuống xong'), false);
  assert.match(src, /async function waitForRemovalComplete\(page, timeoutMs = 180000\)/);
  assert.match(src, /if \(await removalComplete\(page, state\)\) return true; \/\/ Firefly đã báo xong mới được phép tải\./);
});

test('canvas mask 2K rộng ~199px vẫn được chọn, kể cả khi thu nhỏ còn ~50px', () => {
  assert.match(src, /isMask \? \(box\.width < 10 \|\| box\.height < 10\) : \(box\.width < 200 \|\| box\.height < 200\)/);
  assert.match(src, /score = isMask \? -Infinity : Math\.abs\(box\.width \/ box\.height - 9 \/ 16\)/);
});

test('mỗi ảnh mở một tab Firefly mới và đóng tab khi ảnh xong', () => {
  assert.match(src, /async function getTab\(key\)[\s\S]*?chrome\.newBackgroundPage\(\)/, 'mỗi project:scene có tab riêng');
  assert.match(src, /await page\.goto\(editorUrl\(\), \{ waitUntil: 'domcontentloaded' \}\)/, 'tab mới vào thẳng editor, không tải trang chủ rồi tải lại');
  assert.match(src, /async function releaseTab\(key\)[\s\S]*?t\.page\.close\(\)/, 'xong/lỗi thì đóng tab, ảnh kế mở tab mới');
});

test('nhận nhiều cách Firefly báo hoàn tất (không bỏ sót khi Adobe đổi câu chữ)', () => {
  assert.equal(_test.isRemovalDone('Đã hoàn tất thao tác tạo sinh'), true);
  assert.equal(_test.isRemovalDone('Hoàn tất thao tác'), true, 'bản không có chữ “tạo sinh” vẫn phải nhận');
  assert.equal(_test.isRemovalDone('Hoàn thành thao tác xóa'), true);
  assert.equal(_test.isRemovalDone('Generative remove complete'), true);
  assert.equal(_test.isRemovalDone('Removal done'), true);
  assert.equal(_test.isRemovalDone('Đang xóa đối tượng'), false);
  assert.equal(_test.isRemovalDone('Lượt tạo miễn phí theo ngày'), false);
});

test('tab Firefly bị đóng giữa chừng thì báo ngay, không treo 3 phút', () => {
  assert.match(src, /function tabClosedError\(what\)/);
  assert.match(src, /FIREFLY_PAGE_LEFT/, 'bị đẩy khỏi trang chỉnh sửa thì báo ngay, không chờ đủ 3 phút');
  assert.match(src, /if \(page\.isClosed\(\)\) throw tabClosedError\('chờ xóa logo'\)/);
  assert.match(src, /if \(page\.isClosed\(\)\) throw tabClosedError\('tải ảnh sạch'\)/, 'lúc tải ảnh cũng báo đúng lý do');
  assert.match(src, /for \(const f of page\.frames\(\)\)[\s\S]*?isRemovalDone\(t\)/, 'đọc thêm iframe phụ của Adobe');
});

test('nút Tải xuống được bấm lại định kỳ thay vì chỉ một lần', () => {
  assert.match(src, /let nextClick = 0;/);
  assert.match(src, /nextClick = Date\.now\(\) \+ 6000;/, 'bấm lại mỗi ~6 giây nếu chưa có download');
  assert.match(src, /await btn\.click\(\{ force: true, timeout: 8000 \}\)\.catch\(\(\) => null\)/);
});

test('tải ảnh sạch bằng đường downloadPrepared không còn lỗi biến download', () => {
  assert.ok(!/download\.suggestedFilename\(\)/.test(src), 'không đọc biến download không tồn tại');
  assert.match(src, /const extByBytes = imageExtFromBuffer\(buffer\);/, 'lấy đuôi ảnh theo nội dung tải về');
});

test('dọn tab Firefly cũ khi app khởi động lại và chỉ dọn khi không có tab đang dùng', () => {
  assert.match(src, /async function closeStrayTabs\(\) \{\n  if \(tabs\.size \|\| loginKeepAlive\) return 0;/);
  assert.match(src, /if \(!tabs\.size\) await closeStrayTabs\(\)\.catch\(\(\) => \{\}\);/, 'mở tab mới thì dọn tab phiên cũ trước');
  assert.match(src, /chrome\.setLaunchCleanup\(\(\) => closeStrayTabs\(\)\.catch\(\(\) => \{\}\)\)/);
});

test('tăng tốc bằng chờ theo điều kiện thật, không sleep cố định dài', () => {
  assert.match(src, /const UI_TICK_MS = 150/);
  assert.match(src, /async function waitUntil\(check, timeoutMs, label, tickMs = UI_TICK_MS\)/);
  assert.match(src, /async function waitClickable\(page, locators,/);
  assert.match(src, /async function dismissFireflyDialogs\(page, graceMs = 400\)/);
  assert.ok(!/await sleep\((?:600|800|900|1000|1200|1500)\)/.test(src), 'Không được ngủ cố định các mốc cũ');
  assert.match(src, /const remain = minWaitMs - \(Date\.now\(\) - start\);[\s\S]*?return true;\r?\n\}/, 'Editor không cộng thêm 5s sau khi đã chờ lúc mở tab');
  assert.match(src, /await waitClickable\(page, \[L\.removeBtn, L\.removeBtnText\], \{ timeout: 2500/, 'Chờ cọ được Firefly ghi nhận thay vì sleep 900ms');
  assert.match(src, /await sleep\(250\);\n  \}\n  if \(page\.isClosed\(\)\) throw tabClosedError\('chờ xóa logo'\);\n  throw new Error\('Firefly chưa báo/);
});

