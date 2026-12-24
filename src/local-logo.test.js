const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const srvSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const cfgSrc = fs.readFileSync(path.join(ROOT, 'src', 'config.js'), 'utf8');
const localSrc = fs.readFileSync(path.join(ROOT, 'src', 'local-logo.js'), 'utf8');

// Module Local (LaMa) được require thật: các hàm computePlan/ellipseAlpha/buildTensors/
// compositeInpaint/encodePng/decodePngBuffer là thuần, không cần model hay Chrome.
const local = require('./local-logo');

function has(src, s, msg) {
  assert.ok(src.includes(s), msg || ('thiếu: ' + JSON.stringify(s)));
}

function hasRe(src, re, msg) {
  assert.ok(re.test(src), msg || ('thiếu regex: ' + re));
}

// ---------- runtime: hàm thuần của src/local-logo.js ----------

test('computePlan tạo khung 512x512 quanh elip mask + cọ/pad theo cỡ cọ dùng chung', () => {
  const plan = local.computePlan(1024, 1024, { xPct: 50, yPct: 50, wPct: 20, hPct: 20 }, 16);
  assert.equal(plan.N, 512, 'LaMa nhận đúng 512x512');
  assert.equal(plan.brush, 16);
  assert.equal(plan.pad, 6);
  assert.ok(Math.abs(plan.cx - 614.4) < 1e-6, 'cx = (xPct + wPct/2)/100 * width');
  assert.ok(Math.abs(plan.cy - 614.4) < 1e-6);
  assert.ok(Math.abs(plan.rx - 108.4) < 1e-6);
  assert.ok(Math.abs(plan.ry - 108.4) < 1e-6);
  assert.equal(plan.x0, 358);
  assert.equal(plan.y0, 358);
  assert.equal(plan.bx0, 499);
  assert.equal(plan.bx1, 730);
  assert.equal(plan.by0, 499);
  assert.equal(plan.by1, 730);
});

test('computePlan clamp giá trị mask ra [0..99]/[0.1..100]', () => {
  const plan = local.computePlan(1024, 1024, { xPct: 150, yPct: 50, wPct: 10, hPct: 10 }, 16);
  // xPct bị clamp về 99 nên cx = (99 + wPct/2)/100*width = (99+5)/100*1024
  assert.ok(Math.abs(plan.cx - (99 + 5) / 100 * 1024) < 1e-6, 'xPct=150 phải được dùng 99, thực tế cx=' + plan.cx);
});

test('ellipseAlpha: 1 trong elip, mềm giảm về 0 trong vành FEATHER, 0 ngoài elip', () => {
  const plan = local.computePlan(1024, 1024, { xPct: 50, yPct: 50, wPct: 20, hPct: 20 }, 16);
  const cx = Math.round(plan.cx), cy = Math.round(plan.cy);
  assert.equal(local.ellipseAlpha(plan, cx, cy), 1, 'tâm elip phải là 1');
  const outside = local.ellipseAlpha(plan, Math.round(plan.cx + plan.rx * 1.2), cy);
  assert.equal(outside, 0, 'vượt elip (d > FEATHER) phải là 0');
  // gần mép elip nhưng vẫn trong FEATHER (d ≈ 1.03 < 1.06) phải có giá trị mềm giữa 0 và 1
  const gx = Math.round(plan.cx + plan.rx * 1.03);
  const a = local.ellipseAlpha(plan, gx, cy);
  assert.ok(a > 0 && a < 1, 'giá trị alpha mềm phải trong (0,1), thực tế: ' + a);
});

test('buildTensors: tensor đúng kích thước, mask 1 trong elip và 0 ngoài', () => {
  const W = 1024, H = 1024;
  const data = Buffer.alloc(W * H * 3);
  const img = { width: W, height: H, data };
  const plan = local.computePlan(W, H, { xPct: 50, yPct: 50, wPct: 20, hPct: 20 }, 16);
  const t = local.buildTensors(img, plan);
  assert.equal(t.imgT.length, 3 * plan.N * plan.N, 'imgT có 3 kênh * N*N');
  assert.equal(t.maskT.length, plan.N * plan.N, 'maskT có N*N');
  const cx = Math.round(plan.cx), cy = Math.round(plan.cy);
  const diCenter = (cy - plan.y0) * plan.N + (cx - plan.x0);
  assert.equal(t.maskT[diCenter], 1, 'pixel tâm elip nằm trong mask');
  assert.equal(t.maskT[0], 0, 'pixel góc khung patch nằm ngoài elip');
  // sample ảnh: pixel (x0, y0) của khung 512x512 phải lấy đúng giá trị nguồn
  const si = (plan.y0 * W + plan.x0) * 3;
  assert.equal(t.imgT[0], data[si] / 255, 'imgT[0] lấy từ pixel nguồn (x0,y0)');
});

test('compositeInpaint: pixel tâm elip được thay bằng output LaMa, ngoài khung giữ nguyên ảnh gốc', () => {
  const W = 1024, H = 1024;
  const img = { width: W, height: H, data: Buffer.alloc(W * H * 3) };
  const plan = local.computePlan(W, H, { xPct: 50, yPct: 50, wPct: 20, hPct: 20 }, 16);
  // output LaMa toàn trắng (255)
  const outData = Buffer.alloc(3 * plan.N * plan.N);
  for (let i = 0; i < outData.length; i++) outData[i] = 255;
  const out = local.compositeInpaint(img, plan, outData, 1);
  const cx = Math.round(plan.cx), cy = Math.round(plan.cy);
  const pCenter = (cy * W + cx) * 3;
  assert.equal(out[pCenter], 255, 'pixel tâm elip phải là output LaMa (255)');
  assert.equal(out[pCenter + 1], 255);
  assert.equal(out[pCenter + 2], 255);
  // pixel ngoài khung bbox (0,0) không bị đụng
  const p0 = (0 * W + 0) * 3;
  assert.equal(out[p0], 0);
  assert.equal(out[p0 + 1], 0);
  assert.equal(out[p0 + 2], 0);
  // ảnh gốc không bị sửa
  assert.equal(img.data[p0], 0);
});

test('encodePng/decodePngBuffer làm roundtrip ảnh RGB 8-bit', async () => {
  const w = 4, h = 3;
  const data = Buffer.alloc(w * h * 3);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7 + 3) % 256;
  const buf = await local.encodePng(w, h, data);
  const dec = await local.decodePngBuffer(buf);
  assert.equal(dec.width, w);
  assert.equal(dec.height, h);
  assert.ok(dec.data.equals(data), 'RGB sau decode phải khớp nguyên bản');
});

// ---------- source: server.js ----------

test('server: route API cho Xóa logo Local (trang Chrome riêng + ảnh xem trước)', () => {
  has(srvSrc, "app.get('/api/local-logo/state'", 'phải có route GET /api/local-logo/state');
  has(srvSrc, "app.get('/api/local-logo/prepared'", 'phải có route GET /api/local-logo/prepared');
  has(srvSrc, "app.get('/api/local-logo/preview'", 'phải có route GET /api/local-logo/preview (chụp cửa sổ Chrome Local)');
  has(srvSrc, "app.post('/api/local-logo/open'", 'phải có route POST /api/local-logo/open');
  has(srvSrc, 'localLogo.modelStatus()', 'trang local cần biết trạng thái model LaMa');
  has(srvSrc, 'const img = localLogo.preparedImage(', 'prepared endpoint phải đọc ảnh xem trước từ localLogo.preparedImage');
  has(srvSrc, 'const out = await localLogo.previewFrame(String(req.query.projectId || \'\'));', 'preview endpoint phải chụp khung từ localLogo.previewFrame theo đúng dự án');
  // Nút xem cửa sổ Flow: rê chuột / bấm mở menu chọn Flow 1 → Flow 3.
  has(indexHtml, 'id="flowOpenAnchor"', 'bọc nút xem cửa sổ Flow + menu trong 1 khối để rê chuột không bị đóng');
  has(indexHtml, 'id="flowOpenMenu" class="flow-open-menu" role="menu"', 'có menu chọn Flow 1 → Flow 3');
  has(appSrc, "anchor.addEventListener('mouseenter', () => setFlowMenuOpen(true))", 'rê chuột vào nút là xổ menu các Flow');
  has(appSrc, 'data-flow-slot-open="${s.id}"', 'mỗi Flow 1 → 3 có mục bấm mở đúng cửa sổ');
  has(appSrc, "api('POST', '/api/flow/open', { slot })", 'gửi đúng số thứ tự trình duyệt Flow cần mở');
  has(appSrc, 'setFlowMenuOpen(true, { focusFirst: true })', 'bàn phím ↓ cũng mở được menu');
  has(srvSrc, 'const wasWaitingLogin = loginPending.has(slot) || (slotInfo ? flowSlots.needsLogin(slot) : false);', 'chỉ hết giữ cửa sổ khi vừa đăng nhập xong');
  has(srvSrc, 'if (wasWaitingLogin) { loginPending.delete(slot); flowSlots.endHold(slot); }', 'mở xem cửa sổ đã đăng nhập thì vẫn giữ cửa sổ một lúc, không tự đóng ngay');
  has(srvSrc, "localLogo.openWindow(String(req.body?.projectId || ''))", 'open endpoint phải gọi localLogo.openWindow');
});

test('server: “Chọn tất cả” chỉ dùng ở engine Local, yêu cầu mọi ảnh xử lý xong rồi lưu waiting_ok vào anhdaxoalogo', () => {
  has(srvSrc, "app.post('/api/projects/:id/logo-remove/ok-all'", 'phải có route POST /api/projects/:id/logo-remove/ok-all');
  hasRe(srvSrc, /if \(logoEngine\(\) !== 'local'\) return res\.status\(400\)\.json\(\{ error: '[^']*' \}\);/, 'ok-all chỉ cho engine Local');
  has(srvSrc, 'await approveAllLocalLogo(req.params.id)', 'ok-all phải gọi approveAllLocalLogo');
  has(srvSrc, 'async function approveAllLocalLogo(projectId)', 'phải có hàm approveAllLocalLogo');
  has(srvSrc, "const pending = scenes.filter((s) => !['waiting_ok', 'approved', 'skipped'].includes(s.logoRemoval?.status));", 'phải lọc ảnh chưa xử lý xong');
  has(srvSrc, 'Còn ${pending.length} ảnh chưa xử lý xong', 'còn ảnh chưa xử lý xong thì trả 409');
  has(srvSrc, "const waiting = scenes.filter((s) => s.logoRemoval?.status === 'waiting_ok');", 'chỉ ảnh đang chờ Chọn mới được lưu');
  has(srvSrc, 'const prep = localLogo.preparedImage(projectId, sc.id);', 'phải lấy ảnh xem trước của từng ảnh chờ Chọn');
  has(srvSrc, 'if (!prep?.buffer?.length) return { code: 409, error: `', 'phải báo 409 khi ảnh xem trước đã hết');
  has(srvSrc, 'fs.writeFileSync(target, prepared.get(sc.id).buffer);', 'phải ghi buffer đã xóa vào anhdaxoalogo (target = logoCleanTargetPath)');
  has(srvSrc, "lr.status = 'approved';", 'ảnh được đánh dấu approved');
  has(srvSrc, "lr.engine = 'local';", 'ảnh được đánh dấu engine local');
});

test('server: hàng đợi Local tối đa 4 ảnh song song, mỗi ảnh dùng LaMa inpainting', () => {
  has(srvSrc, 'const LOCAL_LOGO_CONCURRENCY = 4;', 'tối đa 4 ảnh chạy song song');
  has(srvSrc, 'while (localLogoActive.size < LOCAL_LOGO_CONCURRENCY && localLogoQueue.length) {', 'bơm hàng đợi chỉ khi dưới 4 đang chạy');
  has(srvSrc, 'const result = await localLogo.inpaintFile({', 'mỗi ảnh Local phải chạy inpaintFile (LaMa)');
  has(srvSrc, 'localLogo.storePrepared(projectId, sceneId, result);', 'ảnh xong phải được giữ để hiện trong khung');
});

test('server: các endpoint dừng/làm lại chạy đúng theo engine Local', () => {
  has(srvSrc, 'const result = await downloadLogoRemovalLocal(req.params.id, sceneId);', 'endpoint ok phải dùng downloadLogoRemovalLocal');
  has(srvSrc, 'localLogo.discardScene(req.params.id, sceneId);', 'retry/skip phải dọn ảnh xem trước của đúng cảnh');
  has(srvSrc, 'enqueueLocalLogo(req.params.id, sceneId);', 'retry Local phải xếp lại hàng đợi qua enqueueLocalLogo');
  has(srvSrc, 'await localLogo.openWindow(req.params.id).catch(() => {});', 'run-all Local phải mở cửa sổ Chrome riêng');
  has(srvSrc, 'await queueLocalLogoRemoval(req.params.id);', 'run-all Local phải đưa ảnh vào hàng đợi Local');
  has(srvSrc, 'if (out.resumed) await queueLogoRemovalForEngine(req.params.id);', 'resume-stopped phải dùng đúng engine');
});

// ---------- source: public/app.js + index.html ----------

test('UI: hai nút Xóa logo Firefly/Local trên thanh công cụ, Chọn tất cả chỉ có ở Local', () => {
  has(indexHtml, 'id="btnLogoFirefly"', 'index.html phải có nút btnLogoFirefly');
  has(indexHtml, 'id="btnLogoLocal"', 'index.html phải có nút btnLogoLocal');
  has(indexHtml, 'data-tip="Bật/tắt Bước 4 xóa logo bằng Adobe Firefly', 'nút Firefly nói rõ chức năng');
  has(indexHtml, 'data-tip="Bật/tắt Bước 4 xóa logo bằng AI chạy ngay trên máy', 'nút Local nói rõ chạy trên máy');
  has(appSrc, "$('#btnLogoFirefly').onclick = () => toggleLogo('firefly');", 'handler nút Firefly');
  has(appSrc, "$('#btnLogoLocal').onclick = () => toggleLogo('local');", 'handler nút Local');
  has(appSrc, "['#btnLogoLocal', 'local', 'Local'],", 'syncLogoToggle gồm cả 2 chế độ');
  has(appSrc, 'id="btnLogoChooseAll"', 'Phải có nút Chọn tất cả');
  has(appSrc, 'data-act="logoallok"', 'nút Chọn tất cả dùng data-act="logoallok"');
  has(appSrc, "${allDoneFinal ? 'Đã chọn tất cả' : 'Chọn tất cả'}</button>", 'nút Chọn tất cả hiển thị đúng (đổi nhãn khi đã chọn xong)');
  const chooseAllFn = appSrc.slice(appSrc.indexOf('function localChooseAllState'), appSrc.indexOf('function syncLogoChooseAll'));
  has(chooseAllFn, "const allDone = scenes.length > 0 && scenes.every((s) => ['waiting_ok', 'approved', 'skipped'].includes(s.logoRemoval?.status));", 'Chọn tất cả chỉ bật khi tất cả ảnh đã xử lý xong');
  has(chooseAllFn, "const waiting = scenes.some((s) => s.logoRemoval?.status === 'waiting_ok');", 'Chọn tất cả chỉ bật khi còn ảnh đang chờ Chọn');
  has(chooseAllFn, 'return { can: allDone && waiting, allDone, waiting };', 'can = tất cả xong VÀ còn ảnh chờ Chọn');
});

test('UI: “Chọn tất cả” hỏi xác nhận rồi gọi ok-all; Local có Mở cửa sổ Local', () => {
  const okAll = appSrc.slice(appSrc.indexOf("if (a === 'logoallok')"), appSrc.indexOf("if (a === 'localopen')"));
  has(okAll, "if (!confirm('Lưu TẤT CẢ ảnh đã xóa vào thư mục anhdaxoalogo và gửi Telegram", 'phải hỏi xác nhận trước khi chọn tất cả');
  has(okAll, 'api(\'POST\', `/api/projects/${p.id}/logo-remove/ok-all`)', 'phải gọi POST ok-all');
  has(okAll, 'Đã lưu ${r.saved || 0} ảnh vào anhdaxoalogo.', 'thông báo sau khi chọn tất cả');
  has(appSrc, "api('POST', '/api/local-logo/open', { projectId: p.id })", 'Mở cửa sổ Local phải gọi POST /api/local-logo/open');
  has(appSrc, "if (a === 'localopen') {", 'xử lý thao tác Mở cửa sổ Local');
});

test('UI: ảnh xem trước của engine Local dùng endpoint /api/local-logo/* thay vì /api/firefly/*', () => {
  has(appSrc, "const prepUrl = lr.engine === 'local' ? '/api/local-logo/prepared' : '/api/firefly/prepared';", 'prepared URL chọn đúng engine');
  has(appSrc, "const apiUrl = local ? '/api/local-logo/preview' : '/api/firefly/preview';", 'preview URL chọn đúng engine');
  has(appSrc, '/api/local-logo/prepared?projectId=', 'prepared URL của Local có đúng projectId/sceneId');
  has(appSrc, '${apiUrl}?projectId=', 'preview URL cho Local có query projectId/sceneId');
});

// ---------- runtime: chrome-local.js (mỗi dự án 1 cửa sổ Chrome Local riêng) ----------

const chromeLocal = require('./chrome-local');
const chromeLocalSrc = fs.readFileSync(path.join(__dirname, 'chrome-local.js'), 'utf8');

test('Xóa logo Local: mỗi dự án một cửa sổ Chrome + profile + cổng CDP riêng, tách khỏi Flow/Firefly', () => {
  has(chromeLocalSrc, "startUrl: 'about:blank'", 'cửa sổ Local chỉ mở trang local, không đăng nhập');
  has(chromeLocalSrc, 'const instances = new Map(); // projectId', 'quản lý riêng từng dự án');
  has(chromeLocalSrc, 'chrome.createChrome({', 'dùng bộ Chrome riêng cho từng dự án');
  has(chromeLocalSrc, 'getPort: () => port,', 'mỗi cửa sổ Local một cổng CDP riêng');
  has(chromeLocalSrc, 'profileName: () => profileName,', 'mỗi dự án một profile Chrome riêng');
  has(chromeLocalSrc, 'await inst.chrome.close();', 'đóng đúng cửa sổ của dự án');
  has(localSrc, 'const chrome = chromeLocal.forProject(id);', 'mở cửa sổ theo đúng projectId');
  has(localSrc, 'async function closeWindow(projectId)', 'có hàm đóng cửa sổ theo dự án');
  has(localSrc, 'await chromeLocal.closeProject(id)', 'đóng đúng cửa sổ của dự án đó');
  has(srvSrc, 'localLogo.cancelProject(p.id);', 'dự án xong thì đóng cửa sổ Local');
  const nameA = chromeLocal.profileNameFor('proj-A');
  const nameB = chromeLocal.profileNameFor('proj-B');
  assert.notEqual(nameA, nameB, 'hai dự án không dùng chung profile');
  assert.ok(!nameA.includes('chrome-profile') && !nameA.includes('chrome-firefly-profile'), 'không trùng/đụng profile Flow hay Firefly');
  assert.ok(!nameA.includes('chrome-slot'), 'không đụng profile slot Flow');
  const a = chromeLocal.forProject('proj-A');
  const b = chromeLocal.forProject('proj-B');
  assert.equal(chromeLocal.forProject('proj-A'), a, 'cùng dự án dùng lại đúng cửa sổ của nó');
  assert.notEqual(a, b, 'hai dự án có hai cửa sổ Chrome riêng');
  assert.notEqual(chromeLocal.portFor('proj-A'), chromeLocal.portFor('proj-B'), 'hai cửa sổ Local không dùng chung cổng');
  // Dọn khỏi danh sách để không ảnh hưởng test khác (không mở Chrome thật).
  chromeLocal._test.instances.delete('proj-A');
  chromeLocal._test.instances.delete('proj-B');
});

test('src/config.js mặc định engine Firefly; src/local-logo.js dùng patch 512x512 của LaMa', () => {
  has(cfgSrc, "logoEngine: 'firefly'", 'mặc định engine là Firefly');
  has(localSrc, 'const PATCH = 512; // LaMa ONNX nhận đúng 512×512', 'LaMa nhận đúng 512x512');
});

test('UI: sau khi chọn tất cả xong thì nút Chạy tất cả bị khóa và nút Chọn tất cả đổi thành Đã chọn tất cả', () => {
  has(appSrc, "const allDoneFinal = !!(allState.allDone && !allState.waiting);", 'phải tính trạng thái đã chọn tất cả xong');
  has(appSrc, "${allDoneFinal ? 'Đã chọn tất cả' : 'Chọn tất cả'}</button>", 'nút Chọn tất cả đổi nhãn khi đã xong');
  has(appSrc, "allDoneFinal ? 'Đã chọn tất cả ảnh. Không thể bấm lại.' : 'Chỉ bật khi TẤT CẢ ảnh đã xử lý xong'", 'nút Đã chọn tất cả phải có tip rõ ràng');
  has(appSrc, "data-act=\"logoall\" ${allDoneFinal ? 'disabled' : ''}", 'Chạy tất cả phải bị disabled khi đã chọn xong');
  has(appSrc, "allDoneFinal ? 'Tất cả ảnh đã chọn xong nên không thể chạy lại.' : runTip", 'Chạy tất cả phải có tip khi bị khóa');
  has(appSrc, "if (stAll.allDone && !stAll.waiting) { toast('Tất cả ảnh đã chọn xong nên không thể chạy lại.', 'warn'); return; }", 'handler Chạy tất cả phải chặn khi đã chọn xong');
  has(appSrc, "b.textContent = allDoneFinal ? 'Đã chọn tất cả' : 'Chọn tất cả';", 'syncLogoChooseAll phải cập nhật nhãn');
});

test('UI: Local chỉ chiếu trực tiếp cảnh đang chạy (1 cảnh), không chiếu cảnh đang xếp hàng', () => {
  has(appSrc, "const activeIds = (S.localStatus?.active || []).filter((x) => x.projectId === S.p.id).map((x) => x.sceneId);", 'phải lấy danh sách cảnh Local đang chạy của đúng dự án này');
  has(appSrc, "const firstActive = activeIds[0];", 'chỉ chiếu 1 cảnh đang chạy');
  has(appSrc, "if (!isActive) { setLiveDot(s.id, false); continue; }", 'cảnh không active thì không chiếu trực tiếp');
});

test('UI: sau khi chọn tất cả xong thì nút Chạy tất cả bị khóa và nút Chọn tất cả đổi thành Đã chọn tất cả', () => {
  has(appSrc, "const allDoneFinal = !!(allState.allDone && !allState.waiting);", 'phải tính trạng thái đã chọn tất cả xong');
  has(appSrc, "${allDoneFinal ? 'Đã chọn tất cả' : 'Chọn tất cả'}</button>", 'nút Chọn tất cả đổi nhãn khi đã xong');
  has(appSrc, "allDoneFinal ? 'Đã chọn tất cả ảnh. Không thể bấm lại.' : 'Chỉ bật khi TẤT CẢ ảnh đã xử lý xong'", 'nút Đã chọn tất cả phải có tip rõ ràng');
  has(appSrc, "data-act=\"logoall\" ${allDoneFinal ? 'disabled' : ''}", 'Chạy tất cả phải bị disabled khi đã chọn xong');
  has(appSrc, "allDoneFinal ? 'Tất cả ảnh đã chọn xong nên không thể chạy lại.' : runTip", 'Chạy tất cả phải có tip khi bị khóa');
  has(appSrc, "if (stAll.allDone && !stAll.waiting) { toast('Tất cả ảnh đã chọn xong nên không thể chạy lại.', 'warn'); return; }", 'handler Chạy tất cả phải chặn khi đã chọn xong');
  has(appSrc, "b.textContent = allDoneFinal ? 'Đã chọn tất cả' : 'Chọn tất cả';", 'syncLogoChooseAll phải cập nhật nhãn');
});

test('UI: Local chỉ chiếu trực tiếp cảnh đang chạy (1 cảnh), không chiếu cảnh đang xếp hàng', () => {
  has(appSrc, "const activeIds = (S.localStatus?.active || []).filter((x) => x.projectId === S.p.id).map((x) => x.sceneId);", 'phải lấy danh sách cảnh Local đang chạy của đúng dự án này');
  has(appSrc, "const firstActive = activeIds[0];", 'chỉ chiếu 1 cảnh đang chạy');
  has(appSrc, "if (!isActive) { setLiveDot(s.id, false); continue; }", 'cảnh không active thì không chiếu trực tiếp');
});
