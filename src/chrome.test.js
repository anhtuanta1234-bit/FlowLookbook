const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, 'chrome.js'), 'utf8');

test('Flow và Firefly dùng 2 cổng CDP + 2 profile Chrome riêng biệt', () => {
  assert.match(src, /function createChrome\(\{ getPort, profileName, startUrl, seedFrom, minWindow, maximized, muteTranslate, findExe, stagingDownload \}\)/, 'phải tạo được các bộ Chrome độc lập');
  assert.match(src, /stagingDownload/, 'bộ Flow bật cơ chế thư mục tải theo dự án');
  assert.match(src, /delete j\.download\.default_directory/, 'hồ sơ không còn trỏ thư mục tải dùng chung ở gốc output (đặt theo từng dự án khi tải)');
  assert.match(src, /'_tam-tai2k'/, 'thư mục tạm nằm trong thư mục lưu ảnh');
  assert.match(src, /ctx\.pages\(\)\.length >= maxTabs\(\)/, 'chờ mở tab mới theo số tab thật, không theo bộ đếm dễ lệch');
  assert.match(src, /Date\.now\(\) - waitStart < 30000/, 'chờ tab tối đa 30 giây rồi vẫn tiến hành, không treo vô hạn');
  assert.match(src, /const created = await s\.send\('Target\.createTarget'/, 'mở tab nền qua CDP');
  assert.match(src, /if \(!ok && targetId\) await s\.send\('Target\.closeTarget'/, 'không nhận được tab thì đóng target, không để lại tab about:blank rỗng');
  assert.match(src, /function sweepStagingDir/, 'dọn file tạm cũ để không chất đầy bản sao');
  assert.match(src, /profile: 'chrome-profile'/, 'Flow giữ profile cũ');
  assert.match(src, /profile: 'brave-profile'/, 'Brave có profile riêng');
  assert.match(src, /profile: 'coccoc-profile'/, 'Cốc Cốc có profile riêng');
  assert.match(src, /profileName: flowProfileName/, 'Flow chọn profile theo trình duyệt đã chọn');
  assert.match(src, /profileName: 'chrome-firefly-profile'/, 'Firefly có profile riêng');
  assert.match(src, /startUrl: FLOW_HOME/);
  assert.match(src, /startUrl: FIREFLY_HOME/);
  assert.match(src, /fireflyCdpPort/, 'Firefly có cổng CDP riêng');
  assert.match(src, /ff === flow \? flow \+ 1 : ff/, 'cổng Firefly tự lệch nếu lỡ trùng cổng Flow');
  assert.match(src, /closeAll: async \(\) => \{ await Promise\.allSettled\(\[flowChrome\.close\(\), fireflyChrome\.close\(\)\]\); \}/);
});

test('lần đầu tách Firefly kế thừa đăng nhập từ profile cũ', () => {
  assert.match(src, /function seedProfile\(dir, seedFrom\)/);
  assert.match(src, /if \(!seedFrom \|\| fs\.existsSync\(dir\)\) return;/);
  assert.match(src, /fs\.cpSync\(src, dir, \{ recursive: true \}\)/);
  assert.match(src, /profileName: 'chrome-firefly-profile',[\s\S]*?seedFrom: 'chrome-profile'/, 'profile Firefly mới copy từ profile đang đăng nhập');
  assert.match(src, /seedProfile\(dir, seedFrom\); \/\/ copy profile cũ trước khi Chrome khởi động/);
});

test('Firefly chạy automation thì dời ra ngoài màn hình, vẫn full size; Flow giữ cỡ cũ', () => {
  assert.match(src, /profileName: 'chrome-firefly-profile',[\s\S]*?maximized: true,/, 'Firefly bật chế độ full màn hình');
  assert.match(src, /visible \? \['--start-maximized'\] : \['--window-position=-32000,-32000', '--window-size=1600,1000'\]/, 'chạy ngầm thì mở NGAY ngoài màn hình, không maximize rồi mới dời');
  assert.match(src, /: \['--window-position=60,60', '--window-size=1000,700'\]/, 'Flow vẫn cỡ cũ');
  assert.match(src, /if \(!visible && !maximized\) args\.push\('--start-minimized'\)/, 'bộ maximized không bao giờ nhận --start-minimized');
  assert.match(src, /async function setOffscreen\(b = null\)/, 'có hàm dời cửa sổ ra ngoài màn hình');
  assert.match(src, /screen\.width \|\| 1920, h: screen\.height \|\| 1080/, 'lấy đúng kích thước màn hình để canvas không co');
  assert.match(src, /left: -width - 40, top: -height - 40, width, height/, 'dời ra ngoài nhưng giữ nguyên kích thước full màn hình');
  assert.match(src, /if \(cur\.windowState === 'normal' && \(cur\.left \|\| 0\) <= -sw\s*&& \(cur\.width \|\| 0\) >= sw && \(cur\.height \|\| 0\) >= sh\) continue/, 'đã ở ngoài và đủ cỡ màn hình thì không gửi lệnh thừa');
  assert.match(src, /if \(maximized && !visible\) await setOffscreen\(browser\)\.catch\(\(\) => \{\}\)/, 'khởi động automation là đẩy ra ngoài ngay, không ló lên');
  assert.match(src, /const hideWindow = \(\) => \(maximized \? setOffscreen\(\) : setWindowState\('minimized'\)\)/, 'chạy ngầm không thu nhỏ Firefly mà dời ra ngoài');
  assert.match(src, /async function showWindow\(\{ maximize = false, focus = true \} = \{\}\)/, 'có chế độ mở full màn hình nhưng không cướp focus');
  assert.match(src, /else if \(maximize\) \{[\s\S]*?await setWindowState\('normal'\);[\s\S]*?await setMaximized\(\);/, 'Flow mở full màn hình kể cả khi đang thu nhỏ');
  assert.match(src, /if \(!focus\) return; \/\/ đăng nhập Flow: full màn hình nhưng để Chrome nằm dưới app/, 'không bringToFront khi mở Chrome ở dưới app');
  assert.ok(!/minWindow: \{ left: 60, top: 60, width: 1000, height: 700 \}/.test(src), 'bỏ cỡ 1000x700 cũ');
  assert.match(src, /'--disable-fre', '--disable-search-engine-choice-screen'/, 'không hiện màn hình chào lần đầu');
  assert.match(src, /function disableTranslatePrefs\(dir\)[\s\S]*?t\.enabled = false/, 'tắt Google Dịch cả ở mức profile');
  assert.match(src, /if \(muteTranslate\) disableTranslatePrefs\(dir\)/, 'chỉ bộ Firefly mới ghi đè Google Dịch');
  assert.match(src, /muteTranslate: true, \/\/ Firefly là trang tiếng Anh: chặn hẳn Google Dịch/, 'Firefly chặn hẳn Google Dịch');
});

test('Chrome chạy như app: tắt Google Dịch và bubble tải xuống', () => {
  assert.match(src, /'--disable-translate'/, 'tắt bong bóng Google Dịch');
  assert.match(src, /'--disable-download-notification'/, 'tắt thông báo tải xuống');
  assert.match(src, /Translate,TranslateUI,DownloadBubble,DownloadBubbleV2/, 'tắt tính năng dịch và bubble tải xuống của Chromium');
});

test('mỗi bộ Chrome chỉ tự đóng process của chính nó', () => {
  assert.match(src, /const port = \(\) => Math\.max\(1, Number\(runtimePort \|\| getPort\(\)\) \|\| 9333\)/);
  assert.match(src, /\$_\.CommandLine -like '\*\$\{dir\}\*'/);
  assert.doesNotMatch(src, /CommandLine -like '\*--remote-debugging-port=/, 'không đóng tiến trình theo cổng (có thể là của tool khác)');
});

test('Cốc Cốc cài trên máy dùng tên file browser.exe nên phải nằm trong danh sách tìm', () => {
  assert.match(src, /CocCoc.*browser\.exe/, 'tìm thấy Cốc Cốc thật trên máy');
  assert.match(src, /'browser\.exe'/, 'nhận diện tiến trình Cốc Cốc theo tên file thật khi đóng đúng hồ sơ');
});

test('mỗi trình duyệt mở Flow có cổng điều khiển riêng', () => {
  assert.match(src, /FLOW_BROWSER_PORTS = \{ chrome: 9333, brave: 19334, coccoc: 19335 \}/);
  assert.match(src, /getPort: \(\) => FLOW_BROWSER_PORTS\[cfg\.get\(\)\.flowBrowser \|\| 'chrome'\]/);
});
