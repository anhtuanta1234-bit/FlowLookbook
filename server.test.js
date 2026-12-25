const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
const slice = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));

test('xóa dự án cũng xóa luôn thư mục ảnh trong output (bulk và đơn lẻ)', () => {
  assert.match(src, /function removeProjectOutput\(p\)[\s\S]*?fs\.rmSync\(dir, \{ recursive: true, force: true \}\)/);
  const bulk = slice("app.post('/api/projects/bulk-delete'", "app.get('/api/projects/delete-capabilities'");
  assert.match(bulk, /removeProjectOutputWithRetry\(p\)/, 'bulk-delete phải xóa thư mục kết quả trước khi remove()');
  assert.ok(!/projectHasActiveWork|projectHasFlowWork/.test(bulk), 'bulk-delete không được chặn khi dự án đang chạy');
  const single = slice("app.delete('/api/projects/:id'", '// tải ảnh lên dự án');
  assert.match(single, /removeProjectOutputWithRetry\(p\)/, 'xóa 1 dự án cũng phải xóa thư mục kết quả');
  assert.ok(!/409/.test(single), 'xóa 1 dự án luôn thực hiện, không trả 409 khi đang chạy');
  assert.match(src, /logoRemoveQueue\[i\]\.projectId === projectId/, 'xóa dự án phải dọn cả hàng đợi xóa logo');
});

test('dọn dẹp đếm dự án đã sẵn sàng Bước 4 ngay cả khi không còn thư mục _tam', () => {
  const cleanAll = slice("app.post('/api/projects/clean-all'", 'function projectHasFlowWork');
  assert.match(cleanAll, /removed\.push\(meta\.id\)/, 'mọi dự án đủ điều kiện đều được đếm là đã dọn');
  assert.match(cleanAll, /projectHasFlowWork\(p\)/, 'chỉ việc Flow/2K mới chặn dọn dẹp');
  assert.ok(!/projectHasActiveWork\(p\)/.test(cleanAll), 'ảnh Bước 4 chờ Chọn không được chặn dọn dẹp dự án khác');
});

test('xóa cảnh Bước 4: đang chờ/chạy Firefly vẫn xóa được, hủy riêng cảnh đó và dọn tab', () => {
  const del = slice("app.delete('/api/projects/:id/scenes/:sid'", '// ---------- chạy Flow ----------');
  assert.ok(!/đang chạy hoặc đang lấy ảnh 2K\. Hãy đợi xong rồi xóa/.test(del), 'không chặn xóa khi đang chạy/lấy 2K');
  assert.match(del, /bumpStopSceneEpoch\(projectId, 3, sceneId\)/, 'dừng/đóng tab cảnh đang chạy');
  assert.match(del, /cancelLogoScene\(projectId, sceneId\)/, 'hủy riêng lượt Firefly của cảnh này');
  assert.match(del, /releaseLogoJob\(projectId, sceneId\)/, 'nhả khóa để ảnh kế tiếp được vào Firefly');
  assert.match(del, /firefly\.discardScene\(\{ projectId, sceneId \}\)/, 'xóa cảnh thì đóng luôn tab Firefly của cảnh đó');
});

test('Bước 0: ảnh đang chọn đưa sang Bước 3 vào mục ảnh phụ kiện, không tạo cảnh người thật', () => {
  const imp = slice("app.post('/api/projects/:id/social/import'", '// ---------- Bước 0: lấy video');
  assert.match(imp, /\['s1', 's2', 's3', 's3ex'\]/, 'nhận đích s3ex cho ảnh phụ kiện Bước 3');
  assert.match(imp, /target === 's3ex'[\s\S]*?fresh\.s3\.extras\.push\(file\)/, 's3ex ghi vào extras chứ không phải scenes');
  const cap = slice("app.post('/api/projects/:id/social/captures/import'", '// ---------- SSE:');
  assert.match(cap, /\['s1', 's2', 's3', 's3ex'\]/, 'cảnh chụp cũng nhận đích s3ex');
  assert.match(cap, /target === 's3ex'[\s\S]*?fresh\.s3\.extras\.push\(file\)/, 'cảnh chụp đang chọn cũng vào ảnh phụ kiện');
});

test('Bước 0: giữ kết quả ảnh/video đã lấy; chỉ bỏ cái cũ khi bấm lấy link mới', () => {
  const ext = slice("app.post('/api/social/extract'", '// Xem trước ảnh');
  assert.match(ext, /const projectId = String\(req\.body\?\.projectId/, 'nhận projectId để lưu kết quả theo dự án');
  assert.match(ext, /if \(project\) social\.clearImageResult\(project\)/, 'lấy link mới thì bỏ kết quả ảnh cũ');
  assert.match(ext, /social\.createSession\(platform, url, images, project \? \{ project \} : \{\}\)/, 'lưu phiên ảnh gắn với dự án');

  const result = slice("app.get('/api/projects/:id/social/result'", '// Tải ảnh đã chọn');
  assert.match(result, /social\.loadProjectImageSession\(p\)/, 'khôi phục kết quả ảnh đã lấy');
  assert.match(result, /social\.loadProjectVideoSession\(p\)/, 'khôi phục kết quả video đã lấy');

  const vid = slice("app.post('/api/projects/:id/social/video'", '// Phát video đã tải');
  assert.match(vid, /social\.clearVideoResult\(p\)/, 'lấy video mới thì bỏ video + ảnh chụp cũ');
  assert.match(vid, /social\.createVideoSession\([\s\S]*?\{ project: p \}\)/, 'lưu phiên video gắn với dự án');

  const clean = slice("app.post('/api/projects/:id/social/cleanup'", '// Trạng thái kết quả');
  assert.ok(!/social\.clearImageResult|social\.clearVideoResult/.test(clean), 'chuyển bước / bỏ qua Bước 0 không xóa kết quả ảnh/video đã lấy');
  assert.match(clean, /res\.json\(\{ ok: true \}\)/, 'cleanup giữ nguyên kết quả cố định');
  assert.match(result, /captures: social\.listCaptures\(p\)/, 'mở lại dự án vẫn khôi phục ảnh chụp video');
});

test('Bước 0: nút Gửi ảnh cảnh lưu vào _tamcanh và Telegram gửi kèm ảnh xóa logo của dự án', () => {
  const scene = slice("app.post('/api/projects/:id/social/scene-images'", '// ---------- SSE:');
  assert.match(scene, /social\.saveSceneCaptures\(p, captures\)/, 'cảnh chụp video gửi làm ảnh cảnh');
  assert.match(scene, /social\.prepareSceneImages\(p,/, 'ảnh từ link gửi làm ảnh cảnh');
  assert.match(fs.readFileSync(path.join(__dirname, 'src', 'social.js'), 'utf8'), /const CANH_DIRNAME = '_tamcanh'/, 'lưu tạm vào thư mục _tamcanh');

  const tg = slice('function maybeAutoSendTelegram(', '// ---------- Đã gửi Telegram xong');
  assert.match(tg, /telegram\.imageFilesIn\(path\.join\(outDir, social\.CANH_DIRNAME\)\)/, 'lấy ảnh cảnh của đúng dự án');
  assert.match(tg, /const files = \[\.\.\.logoFiles, \.\.\.canhFiles\]/, 'gửi ảnh xóa logo + ảnh cảnh cùng lượt');
  assert.match(tg, /telegram\.sendProjectImages\(\{/, 'gửi cả bộ qua Telegram');
});

test('Flow: trình duyệt chưa đăng nhập thật thì không chạy, logout giữa chừng thì báo đăng nhập lại', () => {
  const status = slice("app.get('/api/flow/status'", "app.post('/api/auto'");
  assert.match(status, /st\.browser && !st\.loggedIn[\s\S]*?flowSlots\.markNeedsLogin\(s\.id, true\)/, 'trình duyệt đang mở mà mất phiên thì đánh dấu cần đăng nhập lại');
  assert.match(status, /flowSlots\.endHold\(s\.id\)/, 'đăng nhập xong mới cho trình duyệt phụ tự đóng khi rảnh');
  const open = slice("app.post('/api/flow/open'", "app.get('/api/firefly/status'");
  assert.match(open, /else \{[\s\S]*?flowSlots\.markNeedsLogin\(slot, true\)/, 'mở trình duyệt chưa đăng nhập thì giữ trạng thái cần đăng nhập');
  const execute = slice('async function execute(', '// ---------- tự nâng ảnh xem trước lên bản 2K nét');
  assert.match(execute, /if \(\/Chưa đăng nhập Google\/i\.test\(String\(e\?\.message \|\| ''\)\)\) flowSlots\.markNeedsLogin\(slot, true\)/, 'lượt chạy gặp lỗi chưa đăng nhập thì khóa trình duyệt tới khi đăng nhập lại');
  const pump = slice('function pump() {', 'async function execute(');
  assert.match(pump, /flowSlots\.requestReadySlot\(job\.projectId\)/, 'chỉ lấy trình duyệt đã gán/đang trống và đã đăng nhập');
  assert.match(pump, /slot \|\| slot\.reserved \|\| slot\.purging \|\| flowSlots\.needsLogin\(slot\.id\)/, 'chưa đăng nhập thì không bắt đầu lượt chạy');
  assert.match(pump, /flowSlots\.hasCapacity\(slot\.id\)/, 'giới hạn số tab Flow song song theo từng trình duyệt');
  assert.match(pump, /flowSlots\.reserveTask\(slot\.id\)/, 'chiếm 1 suất tab khi bắt đầu lượt chạy');
  assert.match(pump, /flowSlots\.releaseTask\(slot\.id\)/, 'nhả suất tab khi lượt chạy xong');
  assert.match(src, /flowSlots\.attachState\(path\.join\(cfg\.dataDir, 'flow-slots\.json'\)\)/, 'khôi phục phân công dự án ↔ trình duyệt khi khởi động');
  assert.match(src, /flowSlots\.reconcile\(\(id\) => !!store\.load\(id\)\)/, 'dự án đã bị xóa thì trả trình duyệt về trống');
});

test('xóa 1 cảnh chỉ hủy lượt Firefly của cảnh đó, không hủy cả dự án', () => {
  assert.match(src, /const canceledLogoScenes = new Set\(\)/, 'có danh sách hủy riêng theo cảnh');
  assert.match(src, /function cancelLogoScene\(projectId, sceneId\)[\s\S]*?logoRemoveQueue\.splice\(i, 1\)/, 'bỏ job đang chờ của đúng cảnh đó khỏi hàng đợi');
  assert.match(src, /function logoIsCanceled\(projectId, sceneId\)[\s\S]*?canceledLogoScenes\.has\(logoSceneCancelKey\(projectId, sceneId\)\)/, 'lệnh hủy chỉ đúng projectId:sceneId');
  const checks = src.match(/isCanceled: \(\) => logoIsCanceled\(projectId, sceneId\),/g) || [];
  assert.equal(checks.length, 3, 'prepare / hold / save Firefly đều nhận lệnh hủy theo từng cảnh');
});

test('chọn từng ảnh 2K không tự động sang Bước 4', () => {
  const save2k = slice('async function save2k(', "app.post('/api/projects/:id/retry-save'");
  assert.ok(!/ensureLogoRemovalState/.test(save2k), 'save2k không được tạo trạng thái xóa logo');
  assert.ok(!/queueLogoRemoval/.test(save2k), 'save2k không được đưa vào hàng đợi xóa logo');
});

test('tải hết ảnh về & dọn dẹp xong mới đánh dấu Bước 3 xong và khởi động Bước 4', () => {
  const cleanAll = slice("app.post('/api/projects/clean-all'", 'function projectHasActiveWork');
  assert.match(cleanAll, /fs\.rmSync\(tam, \{ recursive: true, force: true \}\)/);
  assert.match(cleanAll, /p\.cleaned = Date\.now\(\)/);
  assert.match(cleanAll, /ensureLogoRemovalState\(p\)/);
  assert.match(cleanAll, /queueLogoRemovalForEngine\(id\)/, 'phải đưa vào hàng chờ xóa logo đúng engine sau khi đã dọn xong');

  const finish = slice("app.post('/api/projects/:id/finish'", '// xem ảnh 2K đã lưu');
  assert.match(finish, /p\.cleaned = Date\.now\(\)/);
  assert.match(finish, /ensureLogoRemovalState\(p\)/);
});

test('Bước 4 bị khóa khi chưa tải hết ảnh, kể cả bấm làm lại / tiếp tục', () => {
  assert.match(src, /function shouldStartLogoRemoval\(p\)[\s\S]*?step3ReadyForLogo\(p\)/);
  assert.match(src, /if \(!p \|\| !shouldStartLogoRemoval\(p\)\) return null;/, 'prepare phải dùng chung cổng kiểm tra');
  const retry = slice("app.post('/api/projects/:id/logo-remove/retry'", "app.post('/api/projects/:id/logo-remove/skip'");
  assert.match(retry, /if \(!shouldStartLogoRemoval\(p\)\)/);
  assert.match(retry, /Hãy hoàn tất Bước 3/);
  const resume = slice("app.post('/api/projects/:id/logo-remove/resume'", 'app.post(\'/api/projects/:id/open-logo-output\'');
  assert.match(resume, /if \(!shouldStartLogoRemoval\(p\)\) return false;/);
});

test('hết lượt Firefly rồi đổi Gmail: làm lại đúng ảnh chưa Chọn, không đụng ảnh đã Chọn', () => {
  const prepare = slice('async function prepareLogoRemoval(', 'async function downloadLogoRemoval(');
  assert.match(prepare, /sc\.logoRemoval\.generated = false/, 'mỗi lần tạo mới phải reset mốc ảnh đã tạo');
  assert.match(prepare, /sc\.logoRemoval\.generated = true/, 'tạo xong thì đánh dấu có ảnh trên Firefly');

  const download = slice('async function downloadLogoRemoval(', 'async function save2k(');
  assert.match(download, /Lỗi\/hết lượt\/tạm dừng: Firefly đóng tab ngay/, 'tải bị lỗi / hết lượt thì đóng tab, không giữ Chrome');
  assert.match(download, /sc\.logoRemoval\.generated = false/, 'tab đã đóng nên không còn ảnh để tải lại');

  const resume = slice("app.post('/api/projects/:id/logo-remove/resume'", 'app.post(\'/api/projects/:id/open-logo-output\'');
  assert.match(resume, /logoResumeStatus\(lr\)/, 'chỉ xử lý đúng ảnh chưa Chọn theo thứ tự ảnh');
  assert.match(resume, /resetLogoSceneForRetry\(sc,/, 'ảnh đầu tiên chưa Chọn được đưa về hàng đợi làm lại');
  assert.match(resume, /const resumeScene = nextLogoScene\(p, true\)/, 'đổi Gmail xong phải làm lại đúng ảnh số nhỏ nhất chưa Chọn');
});

test('Chạy tất cả / hàng đợi luôn đi đúng ảnh đầu tiên chưa Chọn, không bỏ qua ảnh hết lượt', () => {
  const runAll = slice("app.post('/api/projects/:id/logo-remove/run-all'", "app.post('/api/projects/:id/logo-remove/stop'");
  assert.match(runAll, /const first = nextLogoScene\(p\)/, 'xác định đúng ảnh đầu tiên chưa Chọn');
  assert.match(runAll, /const isFirst = !!first && first\.id === sc\.id/, 'biết ảnh nào là ảnh đầu tiên');
  assert.match(runAll, /resetLogoSceneForRetry\(sc, isFirst/, 'ảnh đầu tiên lỗi/hết lượt/đã dừng được làm lại trước');
  assert.ok(!/\['approved', 'skipped', 'waiting_ok', 'preparing', 'downloading', 'quota_blocked'\]\.includes\(st\)\) continue/.test(runAll),
    'không được bỏ qua quota_blocked để ảnh số sau chạy trước');

  const pump = slice('function logoQueuePump()', 'function enqueueLogoRemoval(');
  assert.match(pump, /const first = nextLogoScene\(p\)/, 'hàng đợi kiểm tra lại ảnh đầu tiên chưa Chọn');
  assert.match(pump, /if \(!first \|\| first\.id !== next\.sceneId\) continue/, 'ảnh số sau phải đợi ảnh trước Chọn xong');

  const ok = slice("app.post('/api/projects/:id/logo-remove/ok'", "app.post('/api/projects/:id/logo-remove/run-all'");
  assert.match(ok, /await queueLogoRemoval\(req\.params\.id\)/, 'Chọn xong mới xếp ảnh kế tiếp');
  const skip = slice("app.post('/api/projects/:id/logo-remove/skip'", "app.post('/api/projects/:id/logo-remove/resume'");
  assert.match(skip, /await queueLogoRemoval\(req\.params\.id\)/, 'Bỏ qua xong cũng chạy tiếp ảnh kế');
});

test('ảnh xem trước Bước 4 nằm trong _tamanhxoalogo, xong cả khung mới xóa thư mục tạm', () => {
  assert.match(src, /function cleanupLogoPreviewIfComplete\(p\)[\s\S]*?allLogoRemovalDone\(p\)/, 'chỉ dọn khi mọi ảnh đã Chọn/Bỏ qua');
  assert.match(src, /cleanupLogoPreviewIfComplete\(p\)[\s\S]*?firefly\.removePreviewDir\(p\.id\)/, 'dọn đúng thư mục _tamanhxoalogo của dự án');
  const download = slice('async function downloadLogoRemoval(', 'async function save2k(');
  assert.match(download, /cleanupLogoOriginalsIfComplete\(p\);\s*cleanupLogoPreviewIfComplete\(p\);/, 'bấm Chọn xong thì dọn ảnh gốc và thư mục xem trước');
  const skip = slice("app.post('/api/projects/:id/logo-remove/skip'", "app.post('/api/projects/:id/logo-remove/resume'");
  assert.match(skip, /cleanupLogoPreviewIfComplete\(p\)/, 'bỏ qua ảnh cuối cũng dọn thư mục xem trước');
});

test('hết free dạng màn hình nâng cấp trả phí cũng báo đúng dùng lượt free hàng ngày', () => {  const prepare = slice('async function prepareLogoRemoval(', 'async function downloadLogoRemoval(');
  assert.ok(prepare.includes('nâng cấp.*(?:trả phí|premium|paid)'), 'nhận cả thông báo nâng cấp phí từ Firefly');
  assert.match(prepare, /Firefly đang dùng lượt free hàng ngày và đã hết\. Vui lòng đổi mail khác/);
  const download = slice('async function downloadLogoRemoval(', 'async function save2k(');
  assert.match(download, /Firefly đang dùng lượt free hàng ngày và đã hết\. Vui lòng đổi mail khác/);
});

test('Firefly free tối đa 3 ảnh/ngày: đạt giới hạn thì dừng, báo đổi mail; đổi mail thì mở lượt mới', () => {
  const prepare = slice('async function prepareLogoRemoval(', 'async function downloadLogoRemoval(');
  assert.match(prepare, /const dailyBefore = cfg\.fireflyDailyFree\(\)/, 'trước khi mở tab phải kiểm tra lượt free');
  assert.match(prepare, /dailyBefore\.count >= dailyBefore\.limit/, 'đạt 3 ảnh thì không mở ảnh kế');
  assert.match(prepare, /pauseForDailyFreeLimit\(\)/, 'phải tạm dừng hàng chờ');
  assert.match(prepare, /cfg\.consumeFireflyDailyFree\(\)/, 'mỗi ảnh tạo xong tiêu 1 lượt');
  assert.match(prepare, /fireflyCountedOn/, 'làm lại cùng ảnh trong ngày không tính thêm lượt');
  assert.match(prepare, /blockNextQueuedForDaily\(p, sceneId\)/, 'đánh dấu ảnh kế để banner đổi mail hiện ngay');

  const resume = slice("app.post('/api/projects/:id/logo-remove/resume'", "app.post('/api/projects/:id/open-logo-output'");
  assert.match(resume, /cfg\.resetFireflyDailyFree\(\)/, 'đổi Gmail thì reset bộ đếm cho tài khoản mới');
  assert.match(src, /function resetLogoSceneForRetry\(sc, note, status = 'retrying'\) \{[\s\S]*?fireflyCountedOn: ''/, 'ảnh tạo lại bằng Gmail mới phải được tính vào lượt mới');

  assert.match(src, /kind: 'daily'/, 'cờ dừng theo ngày tự mở lại qua nửa đêm');
  assert.match(src, /fireflyDaily: cfg\.fireflyDailyFree\(\)/, 'status phải trả số lượt đã dùng cho UI');
});

test('Firefly xong chỉ đưa ảnh vào khung xem trước; bấm Chọn mới tải vào anhdaxoalogo', () => {
  const prepare = slice('async function prepareLogoRemoval(', 'async function downloadLogoRemoval(');
  assert.match(prepare, /await firefly\.holdPrepared\(/, 'vừa tạo xong thì giữ bytes ảnh trong RAM để hiện vào khung');
  assert.ok(!/autoClean = await firefly\.downloadPrepared\(/.test(prepare), 'không tự saveAs ra đĩa lúc Firefly vừa báo xong');
  assert.match(prepare, /sc\.logoRemoval\.prepared = true/, 'đánh dấu ảnh đang chờ Chọn để giao diện hiện ảnh');
  assert.match(prepare, /sc\.logoRemoval\.cleanFile = ''/, 'chưa có file sạch trên đĩa lúc này');
  assert.match(prepare, /Ảnh đang hiện trong khung/, 'nhắc người dùng xem rồi bấm Chọn');
  assert.match(prepare, /await firefly\.closeIdleNow\(\)/, 'hết lượt thì đóng Chrome ngay');

  const download = slice('async function downloadLogoRemoval(', 'async function save2k(');
  assert.match(download, /prepared: !!sc\.logoRemoval\.prepared/, 'chuyển cờ ảnh xem trước sang bước lưu');
  assert.match(download, /prep\.prepared \? await firefly\.savePrepared\(opts\) : await firefly\.downloadPrepared\(opts\)/, 'bấm Chọn thì ghi bytes đã giữ, không bấm tải lần 2');
  assert.match(download, /sc\.logoRemoval\.prepared = false/, 'xong thì bỏ cờ xem trước');
  assert.match(download, /matchSize: srcSizeForMatch/, 'vẫn ép đúng kích thước ảnh gốc');
  assert.match(download, /sc\.logoRemoval\.status = 'approved'/, 'bấm Chọn thì duyệt ảnh sạch');
  assert.match(download, /cleanupLogoOriginalsIfComplete\(p\)/, 'duyệt xong vẫn dọn ảnh gốc khi mọi cảnh xong');
});

test('endpoint ảnh xem trước Firefly trả bytes đang giữ, không đụng file tạm Playwright', () => {
  const route = slice("app.get('/api/firefly/prepared'", "app.post('/api/firefly/open'");
  assert.match(route, /firefly\.preparedImage\(/, 'lấy ảnh theo projectId + sceneId (có fallback file riêng)');
  assert.match(route, /res\.set\('Cache-Control', 'no-store'\)/, 'không cache ảnh cũ');
  assert.match(route, /img\?\.buffer\?\.length \? img\.buffer[\s\S]*?fs\.readFileSync\(img\.file\)/, 'RAM mất thì đọc lại file xem trước, không trả 404');
  assert.match(route, /\.send\(buf\)/, 'trả đúng bytes ảnh để hiện trong khung');
});

test('nút Chạy tất cả: xếp mọi ảnh chưa xong theo thứ tự, không đụng ảnh cũ và không reset lượt free', () => {
  const all = slice("app.post('/api/projects/:id/logo-remove/run-all'", "app.post('/api/projects/:id/logo-remove/stop'");
  assert.match(all, /shouldStartLogoRemoval\(p\)/, 'phải xong Bước 3 mới chạy');
  assert.match(all, /ensureLogoRemovalState\(p\)/, 'tạo trạng thái chờ cho ảnh chưa có');
  assert.match(all, /sort\(\(a, b\) => sceneNo\(p, a\.id\) - sceneNo\(p, b\.id\)\)/, 'xếp theo đúng số ảnh 01, 02, 03');
  assert.match(all, /const first = nextLogoScene\(p\)/, 'luôn xác định ảnh đầu tiên chưa bấm Chọn');
  assert.match(all, /if \(logoSceneDone\(p, sc\)\) continue/, 'không đưa lại ảnh đã Chọn/Bỏ qua');
  assert.match(all, /\['preparing', 'downloading', 'waiting_ok'\]\.includes\(st\)\) continue/, 'không ngắt ảnh đang chạy/chờ Chọn');
  assert.match(all, /resetLogoSceneForRetry\(sc, isFirst/, 'ảnh lỗi/hết lượt/dừng được đưa lại hàng đợi đúng thứ tự');
  assert.match(all, /isFirst \? 'retrying' : 'queued'/, 'chỉ ảnh đầu tiên "đang làm lại"; ảnh sau "chờ hàng đợi" để không tự khoá hàng đợi');
  assert.ok(!/resetFireflyDailyFree/.test(all), 'Chạy tất cả KHÔNG tự mở thêm lượt free');
  assert.match(all, /await firefly\.background\(\)\.catch\(\(\) => \{\}\)/, 'bấm Chạy tất cả thì gập Chrome về nền ngay, không nổi lên màn hình');
  assert.match(all, /await queueLogoRemoval\(req\.params\.id\)/, 'dùng lại hàng đợi một ảnh một lần');
  assert.match(src, /app\.post\('\/api\/firefly\/background'/, 'có endpoint gập Firefly về nền');
  const status = slice("app.get('/api/flow/status'", "app.post('/api/auto'");
  assert.match(status, /fireflyStatus: await firefly\.status\(\)/, 'status phải trả trạng thái kết nối Firefly cho khung trái');
  const check = slice("app.post('/api/firefly/check-quota'", "app.post('/api/firefly/open'");
  assert.match(check, /firefly\.checkQuota\(\)/, 'nút Kết nối có endpoint đọc lượt free ngay trên trang Firefly');
  assert.match(check, /res\.json\(await firefly\.checkQuota\(\)\)/, 'trả kết quả.checked / .quota cho giao diện');
  assert.ok(!/fireflyDailyFree\(\)/.test(check), 'endpoint không dùng bộ đếm nội bộ làm nguồn duy nhất');
});

test('ảnh Firefly tải về lưu đúng vào output/<dự án>/anhdaxoalogo', () => {
  assert.match(src, /const LOGO_OUTPUT_DIRNAME = 'anhdaxoalogo'/, 'giữ nguyên tên thư mục anhdaxoalogo');
  assert.match(src, /function logoRemovalDirFor\(p\)[\s\S]*?store\.outputDirFor\(p\), LOGO_OUTPUT_DIRNAME/, 'thư mục nằm ngay trong thư mục dự án');
  assert.match(src, /function discardOldCleanFile\(p, oldFile, newFile\)[\s\S]*?LOGO_OUTPUT_DIRNAME/, 'xóa ảnh cũ cũng trong thư mục đó');
  assert.match(src, /removeStaleTemp\(path\.join\(outDir, LOGO_OUTPUT_DIRNAME\)\)/, 'dọn file tạm trong thư mục đó');
  assert.match(src, /Đã lưu ảnh sạch vào thư mục anhdaxoalogo/);
});

test('Bước 3 và 4 chung số thứ tự ảnh; đổi Gmail lấy đúng ảnh đầu chưa Chọn', () => {
  assert.match(src, /require\('\.\/src\/logo-order'\)/, 'dùng chung module thứ tự ảnh');
  assert.match(src, /function sceneTargetPath\(p, sceneId, index = 0\)[\s\S]*?sceneFileBase\(p, sceneId\)/, 'ảnh Bước 3 dùng tên có số thứ tự');
  assert.match(src, /function logoCleanTargetPath\(p, sceneId\)[\s\S]*?sceneFileBase\(p, sceneId\)/, 'ảnh sạch Bước 4 giữ cùng số');

  const queue = slice('async function queueLogoRemoval(', 'async function prepareLogoRemoval(');
  assert.match(queue, /sort\(\(a, b\) => sceneNo\(p, a\.id\) - sceneNo\(p, b\.id\)\)/, 'xếp hàng theo đúng 1, 2, 3, 4');

  const daily = slice('function blockNextQueuedForDaily(', '// Một thời điểm chỉ có ĐÚNG 1 cảnh');
  assert.match(daily, /sort\(\(a, b\) => sceneNo\(p, a\.id\) - sceneNo\(p, b\.id\)\)/, 'ảnh bị chặn là ảnh số kế tiếp');

  const resume = slice("app.post('/api/projects/:id/logo-remove/resume'", "app.post('/api/projects/:id/open-logo-output'");
  assert.match(resume, /const resumeScene = nextLogoScene\(p, true\)/, 'chỉ lấy đúng ảnh đầu tiên chưa bấm Chọn');
  assert.match(resume, /if \(logoSceneDone\(p, sc\)\) continue/, 'ảnh đã Chọn/bỏ qua thì bỏ qua');
  assert.match(resume, /if \(sc\.id !== resumeScene\?\.id\) continue/, 'không đụng ảnh đã Chọn hoặc đang chạy thật');
});

test('khởi động lại tool không giữ ảnh chờ Chọn làm kẹt hàng chờ Bước 4', () => {
  assert.match(src, /\['queued', 'retrying', 'preparing', 'waiting_ok', 'downloading'\]\.includes\(sc\.logoRemoval\?\.status\)/, 'Ảnh đang làm lại / chờ Chọn cũng phải reset khi mất tab Firefly sau restart');
});

test('xóa logo tuần tự từng ảnh một: ảnh chờ Chọn giữ khóa, không mở ảnh kế tiếp cùng lúc', () => {
  const waiting = src.slice(src.indexOf('function anyLogoJobWaiting()'), src.indexOf('function releaseLogoJob('));
  assert.match(waiting, /\.some\(\(s\) => \['preparing', 'downloading', 'waiting_ok'\]\.includes\(s\.logoRemoval\?\.status\)/, 'ảnh đang xóa / chờ Chọn phải chặn ảnh kế tiếp');
  assert.ok(!/\[[^\]]*'retrying'[^\]]*\]\.includes\(s\.logoRemoval\?\.status\)/.test(waiting), 'ảnh đang xếp lại hàng chờ KHÔNG được chặn chính hàng đợi (sẽ đứng mãi)');
  assert.match(src, /if \(logoRemoveActive \|\| logoRemovePausedQuota \|\| anyLogoJobWaiting\(\)\) return;/);
  assert.match(src, /function releaseLogoJob\(projectId, sceneId, pump = true\)/);

  const prepare = slice('async function prepareLogoRemoval(', 'async function downloadLogoRemoval(');
  assert.match(prepare, /if \(!prep\) \{ releaseLogoJob\(projectId, sceneId\); return; \}/);
  assert.match(prepare, /releaseLogoJob\(projectId, sceneId\);[\s\S]*?\n\}/, 'lỗi/hết lượt phải nhả khóa');

  const download = slice('async function downloadLogoRemoval(', 'async function save2k(');
  assert.match(download, /releaseLogoJob\(projectId, sceneId\);/, 'tải xong / lỗi tải thì nhả khóa');

  const retry = slice("app.post('/api/projects/:id/logo-remove/retry'", "app.post('/api/projects/:id/logo-remove/skip'");
  assert.match(retry, /releaseLogoJob\(req\.params\.id, sceneId, false\)/, 'làm lại từ waiting_ok phải nhả khóa cũ');

  const skip = slice("app.post('/api/projects/:id/logo-remove/skip'", "app.post('/api/projects/:id/logo-remove/resume'");
  assert.match(skip, /releaseLogoJob\(req\.params\.id, sceneId\)/, 'bỏ qua ảnh đang chờ Chọn thì chạy ảnh kế');

  assert.match(src, /releaseLogoJobForProject\(projectId\)/, 'xóa dự án đang chạy cũng phải nhả khóa hàng đợi');
});

test('Làm lại / Tiếp tục dùng trạng thái riêng, hàng chờ vẫn nhận ảnh đang làm lại', () => {
  const retry = slice("app.post('/api/projects/:id/logo-remove/retry'", "app.post('/api/projects/:id/logo-remove/skip'");
  assert.match(retry, /status: 'retrying'/, 'bấm Làm lại thì ảnh mang trạng thái đang làm lại');
  assert.ok(!/status: 'queued', code: ''/.test(retry), 'không gộp làm lại vào chờ hàng đợi lần đầu');

  const pump = slice('function logoQueuePump()', 'function enqueueLogoRemoval(');
  assert.match(pump, /\['queued', 'retrying'\]\.includes\(sc\?\.logoRemoval\?\.status\)/, 'pump phải chạy cả ảnh đang làm lại');
  const enqueue = slice('async function queueLogoRemoval(', 'async function prepareLogoRemoval(');
  assert.match(enqueue, /\['queued', 'retrying'\]\.includes\(sc\.logoRemoval\?\.status\)/, 'xếp hàng cả ảnh đang làm lại');
  const daily = slice('function blockNextQueuedForDaily(', '// Một thời điểm chỉ có ĐÚNG 1 cảnh');
  assert.match(daily, /\['queued', 'retrying'\]\.includes\(s\.logoRemoval\?\.status\)/, 'hết free thì chặn đúng ảnh kế dù ảnh đó đang làm lại');
});

test('đổi hoặc bỏ chọn ảnh Bước 3 thì khóa lại Bước 4', () => {
  assert.match(src, /Đổi ảnh Bước 3[\s\S]{0,160}delete p\.cleaned;/, 'đổi ảnh Bước 3 phải xóa mốc đã tải');
  assert.match(src, /delete p\.cleaned; \/\/ bỏ chọn ảnh Bước 3/);
  assert.match(src, /delete p\.cleaned; \/\/ ảnh 2K sắp đổi/);
});

test('Bước 4 là bước thật: chỉ mở sau dọn xong, tự chuyển giao diện và ghi nhật ký', () => {
  const patch = slice("app.patch('/api/projects/:id',", 'const pick =');
  assert.match(patch, /if \(b\.stage === 4\)/, 'PATCH phải nhận bước 4');
  assert.match(patch, /if \(!step3ReadyForLogo\(p\)\) return \{ code: 400/, 'chưa dọn xong thì không mở Bước 4');
  assert.match(patch, /p\.stage = 4/);

  for (const from of ["app.post('/api/projects/clean-all'", "app.post('/api/projects/:id/finish'"]) {
    const to = from.includes('clean-all') ? 'function projectHasActiveWork' : '// xem ảnh 2K đã lưu';
    const block = slice(from, to);
    assert.match(block, /p\.stage = 4/, 'dọn xong phải chuyển hẳn sang Bước 4');
    assert.match(block, /p\.autoGo = \{ to: 4/, 'phát tín hiệu để giao diện tự sang Bước 4');
  }

  assert.match(src, /appendLogoPhase\(sc\.logoRemoval, note\)/, 'mỗi phase Firefly phải lưu lại cho giao diện Bước 4');
  assert.match(src, /appendLogoPhase\(sc\.logoRemoval, sc\.logoRemoval\.note\)/, 'mốc chuyển trạng thái cũng phải hiện trong nhật ký');
});

test('ảnh sạch sau khi cắt 9:16 thấp hơn ảnh gốc vẫn được chấp nhận', () => {
  const dl = slice('async function downloadLogoRemoval(', 'async function save2k(');
  assert.match(dl, /const is916 = Math\.abs\(result\.width \/ result\.height - 9 \/ 16\) < 0\.01/);
  assert.match(dl, /result\.width <= srcSize\.width && result\.height <= srcSize\.height && is916/, 'không được bắt ảnh 9:16 phải bằng đúng kích thước gốc');
  assert.ok(!/const okSize = !srcSize \|\| \(result\.width === srcSize\.width && result\.height === srcSize\.height\);/.test(dl));
});

test('chỉ tải ảnh khi đã chờ Chọn, xong ảnh mới mở ảnh kế tiếp', () => {
  const dl = slice('async function downloadLogoRemoval(', 'async function save2k(');
  assert.match(dl, /status !== 'waiting_ok'.*Chỉ có thể tải xuống khi cảnh đang chờ bạn bấm “Chọn”/, 'không có Chọn thì không tải');
  assert.match(dl, /Ảnh này đã xong: mới được mở ảnh kế tiếp trong hàng đợi[\s\S]*?releaseLogoJob\(projectId, sceneId\)/, 'xong ảnh mới nhả khóa hàng đợi');
  const waiting = src.slice(src.indexOf('function anyLogoJobWaiting()'), src.indexOf('function releaseLogoJob('));
  assert.match(waiting, /'preparing', 'downloading', 'waiting_ok'/, 'ảnh đang ở Firefly hoặc chờ Chọn vẫn giữ khóa');
  assert.ok(!/\[[^\]]*'retrying'[^\]]*\]\.includes\(s\.logoRemoval\?\.status\)/.test(waiting), 'ảnh đang xếp lại hàng chờ không được giữ khóa');
});

test('nut Dung Buoc 1-3: huy luot dang chay/cho, giu anh da tao xong', () => {
  const stop = slice("app.post('/api/projects/:id/stop'", 'function stageState');
  assert.match(stop, /bumpStopEpoch\(projectId, stage\)/, 'tang epoch de luot dang chay tu huy');
  assert.match(stop, /\['queued', 'running'\]\.includes\(r\.status\)/, 'chi dung luot dang cho / dang chay');
  assert.match(stop, /r\.status = 'stopped'/, 'danh dau rieng la da dung');
  assert.match(stop, /queue\.splice\(i, 1\)/, 'bo luot dang cho khoi hang doi');
  assert.match(src, /const canceled = \(\) => workCanceled\(job\.projectId, job\.stage, stopEpoch/, 'luot dang chay phai nhan ra lenh dung');
  assert.match(src, /function workCanceled\(projectId, stage, epoch, sceneId, sceneEpoch = 0\)/, 'epoch theo tung du an + buoc + canh, khong huy oan luot moi');
});

test('nut Dung Buoc 4: dung dung anh dang chay, khong dung anh da xong / cho bam Chon', () => {
  const stop = slice("app.post('/api/projects/:id/logo-remove/stop'", "app.post('/api/projects/:id/logo-remove/retry'");
  assert.match(stop, /\['queued', 'retrying', 'preparing', 'downloading'\]/, 'chi dung anh dang chay / dang cho');
  assert.match(stop, /cancelLogoScene\(projectId, sc\.id\)/, 'huy dung anh do');
  assert.match(stop, /lr\.status = 'stopped'/, 'trang thai rieng cho anh da dung');
  assert.match(stop, /firefly\.cancelScenes\(projectId, out\.sceneIds\)/, 'dong tab Firefly cua anh vua dung');
  assert.match(stop, /releaseLogoJob\(projectId, sid\)/, 'chi nha khoa cua dung anh vua dung');
  assert.ok(!/waiting_ok/.test(stop), 'khong dung anh da tao xong dang cho bam Chon');
  assert.match(src, /\['error', 'stopped'\]\.includes\(failed\.status\)/, 'luot da dung van bam Chay lai duoc');
});

test('nút Tiếp tục chạy Bước 1-3: chạy lại đúng việc đã dừng, gồm cả 2K và lưu ảnh', () => {
  const resume = slice("app.post('/api/projects/:id/resume'", 'function stageState');
  assert.match(resume, /if \(r\.status !== 'stopped'\) break/, 'chỉ chạy lại lượt mới nhất đang dừng');
  assert.match(resume, /r\.status = 'queued'/, 'đưa lượt đã dừng về hàng chờ');
  assert.match(resume, /delete r\.stoppedAt/, 'xóa dấu đã dừng của lượt');
  assert.match(resume, /enqueue\(job\)/, 'xếp lại lượt vào hàng đợi chạy');
  assert.match(resume, /st\.hq\?\.status === 'error' && st\.hq\.code === 'STOPPED'/, 'dừng lúc lấy 2K thì chạy lại 2K');
  assert.match(resume, /upgradeHq\(req\.params\.id, up\.stage, up\.img\)/, 'khôi phục việc lấy bản 2K');
  assert.match(resume, /st\.chosen\.code === 'STOPPED'/, 'dừng lúc lưu 2K thì nhận ra đúng trạng thái');
  assert.match(resume, /save2k\(req\.params\.id, sv\.sceneId, sv\.img\)/, 'khôi phục việc lưu ảnh 2K');
  assert.match(resume, /resumed: out\.jobs\.length \+ out\.saves\.length \+ out\.upgrades\.length/, 'báo đủ số việc đã chạy tiếp');
  assert.match(resume, /if \(paused\) return res\.status\(409\)/, 'tool đang tạm dừng thì không chạy tiếp');
});

test('nút Tiếp tục chạy Bước 4: chỉ đưa ảnh đã dừng về hàng chờ, không đụng ảnh lỗi/hết lượt', () => {
  const resume = slice("app.post('/api/projects/:id/logo-remove/resume-stopped'", "app.post('/api/projects/:id/logo-remove/retry'");
  assert.match(resume, /sc\.logoRemoval\?\.status !== 'stopped'\),? ?continue/, 'chỉ xét ảnh đã dừng');
  assert.match(resume, /status: 'queued'/, 'ảnh đã dừng quay lại hàng chờ');
  assert.match(resume, /clearLogoSceneCancel\(p\.id, sc\.id\)/, 'gỡ cờ hủy để ảnh chạy lại không bị hủy oan');
  assert.match(resume, /queueLogoRemovalForEngine\(req\.params\.id\)/, 'xếp lại hàng đợi xóa logo đúng engine');
  assert.ok(!/quota_blocked|waiting_ok/.test(resume), 'không đụng ảnh hết lượt hoặc đang chờ Chọn');
});

test('Telegram Bước 4: gửi xong toàn bộ ảnh là xóa dự án + thư mục ngay trong ngày', () => {
  const tg = slice('function maybeAutoSendTelegram(', '// ---------- Đã gửi Telegram xong');
  assert.match(tg, /telegram\.sendProjectImages\(\{/, 'gửi cả thư mục trong một lượt');
  assert.match(tg, /files,/, 'truyền đủ danh sách ảnh (album), không gửi lẻ');
  assert.ok(!/fs\.rmSync\(dir,/.test(tg), 'không xóa thư mục trước khi Telegram nhận đủ ảnh');
  const run = slice('async function runTelegramJob(', '// ---------- Đã gửi Telegram xong');
  assert.match(run, /store\.markSentProjectName\(fresh\.name\)/, 'lưu tên dự án đã gửi trong ngày trước khi xóa');
  assert.match(run, /deleteSentProjectNow\(projectId\)/, 'gửi xong là xóa dự án ngay trong ngày');
  assert.match(src, /latest\.telegramSentDay = today/, 'ghi mốc ngày đã gửi');
  assert.match(src, /telegramSending\.add\(projectId\)/, 'chặn gửi trùng khi nhiều cảnh xong cùng lúc');
  assert.match(tg, /enqueueTelegramSend/, 'mọi dự án xếp hàng gửi lần lượt, không gửi song song');
  assert.ok(!/make-ig|_anhig|_anhtik/.test(src), 'không còn phần làm ảnh IG');
});

test('chỉ dự án đã gửi Telegram mới bị xóa, dự án chưa gửi luôn được giữ', () => {
  const now = slice('async function deleteSentProjectNow(', '// Quét định kỳ');
  assert.match(now, /if \(!p \|\| !p\.telegramSentDay \|\| autoDeleteInFlight\.has\(projectId\)\) return false/, 'chưa gửi Telegram thì không xóa');
  assert.match(now, /!allLogoRemovalDone\(p\)/, 'chỉ xóa khi đã xong Bước 4');
  assert.match(now, /projectHasActiveWork\(p\)/, 'không xóa khi còn việc đang chạy');
  const sweep = slice('async function autoDeleteSentProjects()', 'function startAutoDeleteSentProjects');
  assert.match(sweep, /!!p\.telegramSentDay/, 'quét định kỳ cũng chỉ đụng dự án đã gửi');
  assert.match(sweep, /p\.telegramSentDay <= today/, 'dọn nốt dự án gửi hôm nay nếu lần xóa ngay bị kẹt file');
});

test('gửi hết ảnh Telegram xong: dọn sạch nhật ký/hồ sơ đúng trình duyệt Flow của dự án và bắt đăng nhập Gmail lại', () => {
  const wipe = slice('async function wipeFlowBrowserAfterTelegram(', '// Chạy một lượt gửi trong hàng đợi toàn cục');
  assert.match(wipe, /flow\.closeProjectTabs\(projectId\)/, 'đóng hết tab Flow của dự án trước khi dọn');
  assert.match(wipe, /flowSlots\.releaseProject\(projectId, \{ wipe: true \}\)/, 'chỉ dọn hồ sơ (cookie/cache/lịch sử) + bắt đăng nhập lại sau khi gửi Telegram xong');
  assert.match(wipe, /await purging/, 'đợi dọn xong hồ sơ');
  const run = slice('async function runTelegramJob(', '// ---------- Đã gửi Telegram xong');
  assert.match(run, /await markTelegramSent\(projectId\)[\s\S]*?await wipeFlowBrowserAfterTelegram\(projectId\)/, 'chỉ dọn trình duyệt sau khi gửi hết ảnh Telegram');
  const cancel = slice('function cancelProjectWork(', '// Xóa 1 cảnh');
  assert.ok(!/wipe/.test(cancel), 'xóa dự án thông thường không dọn hồ sơ Gmail');
  const clearQ = slice("app.post('/api/flow/clear-queue'", "app.delete('/api/projects/:id/runs/:rid'");
  assert.ok(!/releaseProject/.test(clearQ), 'hủy hàng đợi không nhả trình duyệt đã gán của dự án');
});

test('trạng thái 4 nhãn đơn giản cho từng trình duyệt Flow', () => {
  const ui = slice('function slotUiState(', "app.get('/api/flow/status'");
  assert.match(ui, /if \(s\.reserved \|\| s\.purging\) return 'preparing'/, 'đang chuẩn bị hồ sơ');
  assert.match(ui, /if \(flowSlots\.needsLogin\(s\.id\)\) return 'login'/, 'chưa đăng nhập');
  assert.match(ui, /if \(s\.ownerProjectId\) return 'running'/, 'còn dự án sở hữu trình duyệt thì luôn hiện đang chạy dự án, kể cả lúc chờ người dùng chọn');
  assert.ok(!/s\.activeTasks > 0 \|\| s\.jobs > 0/.test(ui), 'không nhảy về Đang rảnh khi tạm hết tab đang chạy');
  assert.match(ui, /return 'ready'/, 'đang rảnh đã đăng nhập');
  const app = fs.readFileSync(path.join(__dirname, 'public', 'app.js'), 'utf8');
  assert.match(app, /'Đang chuẩn bị hồ sơ…'/, 'nhãn đang chuẩn bị hồ sơ');
  assert.match(app, /'Chưa đăng nhập'/, 'nhãn chưa đăng nhập');
  assert.match(app, /`Đang chạy \$\{s\.projectName \|\| 'dự án'\}`/, 'nhãn đang chạy dự án, không hiện số tab');
  assert.match(app, /'Đang rảnh · Đã đăng nhập Gmail'/, 'nhãn đang rảnh đã đăng nhập');
  assert.match(app, /Đăng nhập Gmail<\/button>/, 'nút Đăng nhập Gmail');
  assert.ok(!/Sẵn sàng/.test(app), 'bỏ nhãn dự phòng Sẵn sàng');
});

test('đã gửi Telegram xong thì xóa dự án + thư mục output ngay, không đợi sang ngày mới', () => {
  const del = slice('async function deleteSentProject(p)', 'async function deleteSentProjectNow');
  assert.match(del, /flow\.closeProjectTabs\(p\.id\), firefly\.closeProjectTabs\(p\.id\)/, 'đóng tab trước khi xóa thư mục');
  assert.match(del, /removeProjectOutputWithRetry\(p\)/, 'xóa cả thư mục output của dự án');
  assert.match(del, /if \(left && fs\.existsSync\(left\)\) throw/, 'thư mục còn bận thì để lần sau thử lại, không mất dự án');
  assert.match(del, /store\.remove\(p\.id\)/, 'xóa dự án khỏi tool');
  assert.match(del, /broadcast\('project-delete'/, 'báo giao diện bỏ dự án vừa xóa');
  assert.match(src, /startAutoDeleteSentProjects\(\);/, 'vẫn quét định kỳ để dọn nốt dự án gửi còn sót');
});

test('không cho tạo lại tên dự án đã gửi Telegram trong ngày', () => {
  const create = slice("app.post('/api/projects'", '// Thư mục kết quả');
  assert.match(create, /store\.sentProjectNameToday\(raw\)/, 'chặn tạo mới trùng tên đã gửi hôm nay');
  assert.match(create, /gửi qua Telegram rồi/, 'báo rõ đã có dự án gửi Telegram hôm nay');
  const patch = slice("app.patch('/api/projects/:id'", "app.post('/api/projects/:id/scenes'");
  assert.match(patch, /store\.sentProjectNameToday\(raw\)/, 'đổi tên cũng không được trùng tên đã gửi hôm nay');
});

test('đổi sang ngày mới không xóa dự án đã gửi nếu người dùng tắt tự xóa', () => {
  const block = slice('async function autoDeleteSentProjects()', 'function startAutoDeleteSentProjects');
  assert.match(block, /c\.autoDeleteSentProjects === false\) return/, 'tôn trọng công tắc trong Cài đặt');
});

test('Flow báo không tăng được độ phân giải: giữ lỗi rõ, không tự thử lại khi mở app', () => {
  assert.match(src, /isFatalHqError\(run\.upgradeErrorCode\)/, 'lỗi Flow báo rõ không được tự chạy lại khi khởi động');
  assert.match(src, /function friendlySave2kError\(e\)/, 'lưu 2K lỗi phải có hàm báo lỗi (trước đây bị thiếu nên kẹt trạng thái)');
  assert.match(src, /current\.code = isFatalHqError\(e\?\.code\)/, 'giữ mã lỗi Flow khi lưu 2K lỗi');
  const up = slice("app.post('/api/projects/:id/upgrade-run'", '// mở thư mục kết quả trong Explorer');
  assert.match(up, /run\.preview2kPending\?\.length/, 'bấm Thử lại 2K chỉ tải lại các ảnh còn thiếu');
  assert.match(up, /run2\.upgradeErrorCode = fatal\.code/, 'giữ mã lỗi Flow để giao diện hiện đúng lý do');
  assert.match(up, /Bạn có thể thử lại/, 'thông báo lỗi 2K phải chỉ cách thử lại');
  const app = fs.readFileSync(path.join(__dirname, 'public', 'app.js'), 'utf8');
  assert.match(app, /data-act="retry2k"/, 'thẻ lượt phải có nút Thử lại 2K');
  assert.match(app, /\/upgrade-run/, 'nút Thử lại 2K gọi đúng API upgrade-run');
  assert.match(app, /\$\{esc\(r\.upgradeError\)\}/, 'câu lỗi 2K phải hiện thành chữ, không chỉ tooltip');
});

test('bấm Làm lại xoá logo nhiều lần liên tiếp chỉ chạy một lần, không tốn lượt free vòng lặp', () => {
  const retry = slice("app.post('/api/projects/:id/logo-remove/retry'", "app.post('/api/projects/:id/logo-remove/skip'");
  assert.match(retry, /\['preparing', 'downloading', 'queued', 'retrying'\]\.includes\(sc\.logoRemoval\?\.status\)/, 'cảnh đang xử lý thì bỏ qua lần bấm trùng');
  assert.match(retry, /ignored: true/, 'lần bấm trùng được bỏ qua êm, không huỷ tab đang chạy');
  assert.match(retry, /if \(out\.ignored\) return/, 'bỏ qua thì không xếp lại hàng đợi');
  const resume = slice("app.post('/api/projects/:id/logo-remove/resume'", "app.post('/api/projects/:id/open-logo-output'");
  assert.match(resume, /if \(allowed\.changed\) cfg\.resetFireflyDailyFree\(\)/, 'chỉ reset bộ đếm lượt khi thật sự mở lại cảnh');
});

test('mỗi trình duyệt Flow chạy tối đa 4 tab song song (3 trình duyệt = 12 tab), không giới hạn tổng toàn app', () => {
  const pump = slice('function pump() {', 'async function execute(');
  assert.ok(!/while \(active < max && queue\.length\)/.test(pump), 'bỏ giới hạn tổng maxParallelRuns toàn app');
  assert.match(pump, /flowSlots\.hasCapacity\(slot\.id\)/, 'giới hạn theo từng trình duyệt');
  assert.match(pump, /flowSlots\.reserveTask\(slot\.id\)/, 'giữ suất tab khi chạy');
  assert.match(pump, /flowSlots\.releaseTask\(slot\.id\)/, 'nhả suất tab khi xong');
  const cfgPost = slice("app.post('/api/config'", "app.get('/api/templates'");
  assert.match(cfgPost, /if \(patch\.maxParallelRuns !== undefined\) pump\(\);/, 'đổi hạn mức xong phải đánh thức hàng đợi ngay');
  assert.match(cfgPost, /patch\.maxParallelRuns = Math\.min\(4,/, 'hạn mức mỗi trình duyệt tối đa 4 tab');
});

test('tạo cảnh Bước 3 bắt buộc có ảnh thật trong dự án (không tạo cảnh trỏ file rỗng)', () => {
  const create = slice("app.post('/api/projects/:id/scenes'", "app.patch('/api/projects/:id/scenes/:sid'");
  assert.match(create, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'phải kiểm tra ảnh cảnh có thật trong dự án');
  assert.match(create, /res\.status\(out\.code\)\.json\(\{ error: out\.error/, 'trả lỗi 400 kèm câu giải thích, không trả 200 với cảnh rỗng');
  const patch = slice("app.patch('/api/projects/:id/scenes/:sid'", "app.post('/api/projects/:id/scenes/:sid/multipick'");
  assert.match(patch, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'đổi ảnh cảnh cũng phải kiểm tra file thật');
});

test('tạo cảnh Bước 3 bắt buộc có ảnh thật trong dự án (không tạo cảnh trỏ file rỗng)', () => {
  const create = slice("app.post('/api/projects/:id/scenes'", "app.patch('/api/projects/:id/scenes/:sid'");
  assert.match(create, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'phải kiểm tra ảnh cảnh có thật trong dự án');
  assert.match(create, /res\.status\(out\.code\)\.json\(\{ error: out\.error/, 'trả lỗi 400 kèm câu giải thích, không trả 200 với cảnh rỗng');
  const patch = slice("app.patch('/api/projects/:id/scenes/:sid'", "app.post('/api/projects/:id/scenes/:sid/multipick'");
  assert.match(patch, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'đổi ảnh cảnh cũng phải kiểm tra file thật');
});

test('tạo cảnh Bước 3 bắt buộc có ảnh thật trong dự án (không tạo cảnh trỏ file rỗng)', () => {
  const create = slice("app.post('/api/projects/:id/scenes'", "app.patch('/api/projects/:id/scenes/:sid'");
  assert.match(create, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'phải kiểm tra ảnh cảnh có thật trong dự án');
  assert.match(create, /res\.status\(out\.code\)\.json\(\{ error: out\.error/, 'trả lỗi 400 kèm câu giải thích, không trả 200 với cảnh rỗng');
  const patch = slice("app.patch('/api/projects/:id/scenes/:sid'", "app.post('/api/projects/:id/scenes/:sid/multipick'");
  assert.match(patch, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'đổi ảnh cảnh cũng phải kiểm tra file thật');
});

test('tạo cảnh Bước 3 bắt buộc có ảnh thật trong dự án (không tạo cảnh trỏ file rỗng)', () => {
  const create = slice("app.post('/api/projects/:id/scenes'", "app.patch('/api/projects/:id/scenes/:sid'");
  assert.match(create, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'phải kiểm tra ảnh cảnh có thật trong dự án');
  assert.match(create, /res\.status\(out\.code\)\.json\(\{ error: out\.error/, 'trả lỗi 400 kèm câu giải thích, không trả 200 với cảnh rỗng');
  const patch = slice("app.patch('/api/projects/:id/scenes/:sid'", "app.post('/api/projects/:id/scenes/:sid/multipick'");
  assert.match(patch, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'đổi ảnh cảnh cũng phải kiểm tra file thật');
});

test('tạo cảnh Bước 3 bắt buộc có ảnh thật trong dự án (không tạo cảnh trỏ file rỗng)', () => {
  const create = slice("app.post('/api/projects/:id/scenes'", "app.patch('/api/projects/:id/scenes/:sid'");
  assert.match(create, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'phải kiểm tra ảnh cảnh có thật trong dự án');
  assert.match(create, /res\.status\(out\.code\)\.json\(\{ error: out\.error/, 'trả lỗi 400 kèm câu giải thích, không trả 200 với cảnh rỗng');
  const patch = slice("app.patch('/api/projects/:id/scenes/:sid'", "app.post('/api/projects/:id/scenes/:sid/multipick'");
  assert.match(patch, /fs\.existsSync\(store\.assetPath\(p\.id, file\)\)/, 'đổi ảnh cảnh cũng phải kiểm tra file thật');
});
