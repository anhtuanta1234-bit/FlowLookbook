// Chrome thật với profile riêng + cổng điều khiển (CDP), nối Playwright vào.
// Flow và Firefly MỖI BẾN 1 process/profile/cổng riêng: đổi Gmail Firefly không đụng session Google của Flow.
// Chạy NGẦM: cửa sổ thu nhỏ, các tab mở ở nền; chỉ hiện cửa sổ khi người dùng chủ động đăng nhập/xem.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { chromium } = require('playwright-core');
const cfg = require('./config');

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
// Trình duyệt dùng để mở Flow (chọn trong Cài đặt). Đều là Chromium nên cùng cách điều khiển CDP.
const FLOW_BROWSERS = [
  {
    id: 'chrome', label: 'Google Chrome', profile: 'chrome-profile',
    candidates: CHROME_CANDIDATES,
  },
  {
    id: 'brave', label: 'Brave', profile: 'brave-profile',
    candidates: [
      path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      'C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ],
  },
  {
    id: 'coccoc', label: 'Cốc Cốc', profile: 'coccoc-profile',
    candidates: [
      'C:\\Program Files\\CocCoc\\Browser\\Application\\CocCocBrowser.exe',
      'C:\\Program Files (x86)\\CocCoc\\Browser\\Application\\CocCocBrowser.exe',
      path.join(process.env.LOCALAPPDATA || '', 'CocCoc\\Browser\\Application\\CocCocBrowser.exe'),
    ],
  },
];
const FLOW_HOME = 'https://flow.google.com/';
const FIREFLY_HOME = 'https://firefly.adobe.com/';

function findBrowserExe(type) {
  const c = cfg.get();
  const def = FLOW_BROWSERS.find((b) => b.id === type) || FLOW_BROWSERS[0];
  // Đường dẫn tuỳ chỉnh trong Cài đặt chỉ áp cho Chrome (tránh áp nhầm sang Brave/Cốc Cốc).
  if (def.id === 'chrome' && c.chromePath && fs.existsSync(c.chromePath)) return c.chromePath;
  return def.candidates.find((p) => p && fs.existsSync(p)) || null;
}

function findChrome() { return findBrowserExe('chrome'); }

function browserLabel(type) {
  const t = type || cfg.get().flowBrowser || 'chrome';
  return (FLOW_BROWSERS.find((b) => b.id === t) || FLOW_BROWSERS[0]).label;
}

function listBrowsers() {
  return FLOW_BROWSERS.map((b) => {
    const exe = findBrowserExe(b.id);
    return { id: b.id, label: b.label, installed: !!exe, path: exe || '' };
  });
}

// Thư mục tạm dùng chung cho file trình duyệt tải xuống: nằm ngay trong thư mục lưu ảnh
// (cùng ổ đĩa) để tool chuyển file vào _tam của dự án tức thì, không còn bản sao ở Downloads.
function downloadStagingDir() {
  return path.join(cfg.get().outputRoot, '_tam-tai2k');
}

// Dọn file tạm cũ trong thư mục tạm dùng chung (bản gốc trình duyệt ghi lại sau mỗi lượt tải):
// chỉ xoá file đã nằm lâu hơn ngưỡng để không đụng file của lượt tải song song đang chạy.
function sweepStagingDir(maxAgeMs = 60000) {
  const dir = downloadStagingDir();
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      try {
        if (now - fs.statSync(p).mtimeMs >= maxAgeMs) fs.rmSync(p, { force: true });
      } catch (_) {}
    }
  } catch (_) {}
}

function cleanStagingDir() {
  const dir = downloadStagingDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch (_) {}
    }
  } catch (_) {}
}

// Đặt thư mục Tải xuống mặc định của hồ sơ cho trình duyệt: file tải về thư mục tạm dùng chung
// thay vì thư mục Downloads của hệ thống. Chỉ ghi khi trình duyệt chưa chạy (lúc khởi động).
function setDownloadPrefs(profileDir) {
  const file = path.join(profileDir, 'Default', 'Preferences');
  try {
    let j;
    if (fs.existsSync(file)) {
      try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return; }
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      j = {};
    }
    j.download = { ...(j.download || {}), default_directory: downloadStagingDir(), prompt_for_download: false };
    fs.writeFileSync(file, JSON.stringify(j));
  } catch (_) {}
}

function httpJson(port, p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: p, timeout: 1500 }, (res) => {
      let d = ''; res.on('data', (x) => (d += x));
      res.on('end', () => { try { resolve(res.statusCode === 200 ? JSON.parse(d) : null); } catch (_) { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}
const pingCdp = async (port) => !!(await httpJson(port, '/json/version'));

function killTree(pid) {
  return new Promise((resolve) => {
    execFile('taskkill', ['/T', '/F', '/PID', String(pid)], () => resolve());
  });
}

// Lần đầu tách Firefly: kế thừa đăng nhập từ profile cũ (Chrome đang đóng mới copy được).
// Copies chứa cookie Adobe đã đăng nhập; sau đó 2 profile phát triển riêng, đổi Gmail Firefly
// không đụng session Google của Flow.
function seedProfile(dir, seedFrom) {
  if (!seedFrom || fs.existsSync(dir)) return;
  const src = path.join(cfg.dataDir, seedFrom);
  if (!fs.existsSync(src)) return;
  try { fs.cpSync(src, dir, { recursive: true }); } catch (_) {}
}

// Chrome mới có bản vẫn hiện bong bóng Google Dịch dù đã có cờ --disable-translate.
// Ghi thẳng vào profile (lúc Chrome chưa chạy) để trang tiếng Anh không bị hỏi dịch.
function disableTranslatePrefs(dir) {
  const file = path.join(dir, 'Default', 'Preferences');
  try {
    let j;
    if (fs.existsSync(file)) {
      j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!j || typeof j !== 'object') return; // file lạ: không ghi đè
    } else {
      // Profile mới chưa có Preferences: tạo tối thiểu để Chrome đọc lúc khởi động.
      fs.mkdirSync(path.dirname(file), { recursive: true });
      j = {};
    }
    const t = j.translate && typeof j.translate === 'object' ? j.translate : (j.translate = {});
    if (t.enabled === false) return;
    t.enabled = false;
    fs.writeFileSync(file, JSON.stringify(j));
  } catch (_) {}
}

// Tạo một bộ Chrome độc lập. Flow và Firefly truyền cổng/profile/trang mở đầu khác nhau.
function createChrome({ getPort, profileName, startUrl, seedFrom, minWindow, maximized, muteTranslate, findExe, stagingDownload }) {
  let browser = null;
  let starting = null;
  let chromePid = null; // PID của process Chrome mà bộ này đã spawn

  const port = () => Math.max(1, Number(getPort()) || 9333);
  const profile = () => path.join(cfg.dataDir, typeof profileName === 'function' ? profileName() : profileName);

  // visible=true chỉ khi người dùng chủ động mở để đăng nhập. Bộ Firefly (maximized) dùng cửa sổ lớn:
  // chạy ngầm thì mở NGAY ngoài màn hình, chỉ maximize khi người dùng bấm “Kết nối Firefly”.
  function ensureBrowser({ visible = false } = {}) {
    if (browser && browser.isConnected()) return Promise.resolve(browser);
    if (starting) return starting;
    starting = (async () => {
      const p = port();
      if (!(await pingCdp(p))) {
        const exe = (findExe ? findExe() : findChrome());
        if (!exe) throw new Error('Không tìm thấy trình duyệt đã chọn trên máy này. Hãy cài trình duyệt đó, hoặc chọn lại trong Cài đặt > Trình duyệt mở Flow.');
        const dir = profile();
        seedProfile(dir, seedFrom); // copy profile cũ trước khi Chrome khởi động
        fs.mkdirSync(dir, { recursive: true });
        if (stagingDownload) { cleanStagingDir(); setDownloadPrefs(dir); }
        if (muteTranslate) disableTranslatePrefs(dir); // không hiện thanh/bong bóng Google Dịch
        const args = [
          `--remote-debugging-port=${p}`,
          `--user-data-dir=${dir}`,
          '--no-first-run', '--no-default-browser-check', '--disable-fre', '--disable-search-engine-choice-screen',
          // Firefly chạy ngầm: mở NGAY ngoài màn hình với cửa sổ đủ lớn (canvas không co) thay vì
          // --start-maximized rồi mới dời đi — trước đây cửa sổ Chrome ló lên vài giây mỗi lần khởi động.
          // Chỉ mở full màn hình khi người dùng chủ động bấm “Kết nối Firefly”.
          ...(maximized
            ? (visible ? ['--start-maximized'] : ['--window-position=-32000,-32000', '--window-size=1600,1000'])
            : ['--window-position=60,60', '--window-size=1000,700']),
          // giữ trang chạy bình thường khi cửa sổ bị che khuất (nếu không Chrome sẽ làm chậm trang ẩn)
          '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
          // Chạy như app: không hiện bong bóng Google Dịch, không hiện bubble/shelf tải xuống của Chrome.
          '--disable-translate', '--disable-download-notification',
          '--disable-features=CalculateNativeWinOcclusion,Translate,TranslateUI,DownloadBubble,DownloadBubbleV2',
        ];
        // Chạy ngầm = không đẩy cửa sổ lên, KHÔNG thu nhỏ (thu nhỏ làm canvas Firefly co lại).
        if (!visible && !maximized) args.push('--start-minimized');
        args.push(startUrl);
        const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
        chromePid = child.pid;
        child.unref();
        for (let i = 0; i < 40; i++) { if (await pingCdp(p)) break; await new Promise((r) => setTimeout(r, 500)); }
        if (!(await pingCdp(p))) throw new Error('Chrome không mở được cổng điều khiển.');
      }
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${p}`);
      browser.on('disconnected', () => { browser = null; openPages = 0; });
      if (stagingDownload) {
        // Ra lệnh qua CDP: mọi file tải xuống đều vào thư mục tạm dùng chung trong thư mục lưu ảnh.
        try {
          const s = await browser.newBrowserCDPSession();
          try { await s.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadStagingDir(), eventsEnabled: true }); }
          finally { await s.detach().catch(() => {}); }
        } catch (_) {}
      }
      // Firefly khởi động trong automation thì đẩy ra ngoài màn hình NGAY, không để ló lên dù 1 giây.
      if (maximized && !visible) await setOffscreen(browser).catch(() => {});
      return browser;
    })();
    const done = () => { starting = null; };
    starting.then(done, done);
    return starting;
  }

  async function getContext() {
    const b = await ensureBrowser();
    return b.contexts()[0] || (await b.newContext());
  }

  // ---------- ẩn / hiện cửa sổ (chỉ của bộ này) ----------
  async function setWindowState(state) {
    const b = await ensureBrowser();
    const targets = ((await httpJson(port(), '/json/list')) || []).filter((t) => t.type === 'page');
    const s = await b.newBrowserCDPSession();
    try {
      const ids = new Set();
      for (const t of targets) { try { ids.add((await s.send('Browser.getWindowForTarget', { targetId: t.id })).windowId); } catch (_) {} }
      for (const windowId of ids) await s.send('Browser.setWindowBounds', { windowId, bounds: { windowState: state } });
      return ids.size;
    } finally { await s.detach().catch(() => {}); }
  }
  // Firefly: đưa mọi cửa sổ về MAXIMIZED (khi người dùng chủ động mở/kiểm tra).
  // Chỉ gửi lệnh khi cửa sổ chưa full màn hình để không xáo trộn z-order lúc automation đang chạy.
  async function setMaximized() {
    const b = await ensureBrowser();
    const targets = ((await httpJson(port(), '/json/list')) || []).filter((t) => t.type === 'page');
    const s = await b.newBrowserCDPSession();
    try {
      const ids = new Set();
      for (const t of targets) { try { ids.add((await s.send('Browser.getWindowForTarget', { targetId: t.id })).windowId); } catch (_) {} }
      for (const windowId of ids) {
        try {
          const cur = (await s.send('Browser.getWindowBounds', { windowId })).bounds || {};
          if (cur.windowState !== 'maximized') await s.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
        } catch (_) {}
      }
      return ids.size;
    } finally { await s.detach().catch(() => {}); }
  }
  // Khi chạy automation: DỜI cửa sổ Firefly RA NGOÀI màn hình, không thu nhỏ.
  // Vẫn cấp đúng kích thước màn hình nên canvas không co, chấm logo không lệch; người dùng chỉ thấy app.
  // Nhận browser có sẵn để gọi ngay lúc khởi động, không gọi lại ensureBrowser() (tránh chờ chính nó).
  async function setOffscreen(b = null) {
    b = b || await ensureBrowser();
    const ctx = b.contexts()[0] || (await b.newContext());
    let sw = 1920, sh = 1080;
    try {
      const pg = ctx.pages()[0];
      if (pg) {
        const dim = await pg.evaluate(() => ({ w: screen.width || 1920, h: screen.height || 1080 }));
        sw = dim.w || sw; sh = dim.h || sh;
      }
    } catch (_) {}
    const targets = ((await httpJson(port(), '/json/list')) || []).filter((t) => t.type === 'page');
    const s = await b.newBrowserCDPSession();
    try {
      const ids = new Set();
      for (const t of targets) { try { ids.add((await s.send('Browser.getWindowForTarget', { targetId: t.id })).windowId); } catch (_) {} }
      for (const windowId of ids) {
        try {
          const cur = (await s.send('Browser.getWindowBounds', { windowId })).bounds || {};
          // Đã ở ngoài màn hình VÀ đủ cỡ màn hình (canvas không co) thì thôi.
          if (cur.windowState === 'normal' && (cur.left || 0) <= -sw
            && (cur.width || 0) >= sw && (cur.height || 0) >= sh) continue;
          const width = Math.max(cur.width || 0, sw);
          const height = Math.max(cur.height || 0, sh);
          await s.send('Browser.setWindowBounds', {
            windowId,
            bounds: { windowState: 'normal', left: -width - 40, top: -height - 40, width, height },
          });
        } catch (_) {}
      }
      return ids.size;
    } finally { await s.detach().catch(() => {}); }
  }
  // “Ẩn” với Firefly = dời ra ngoài màn hình (vẫn full size); Flow thì thu nhỏ như cũ.
  const hideWindow = () => (maximized ? setOffscreen() : setWindowState('minimized'));
  async function showWindow({ maximize = false, focus = true } = {}) {
    if (maximized) await setMaximized();
    else if (maximize) {
      // Flow: đưa về full màn hình kể cả khi đang thu nhỏ.
      await setWindowState('normal');
      await setMaximized();
    } else await setWindowState('normal');
    // Firefly cần cửa sổ đủ lớn: bị thu nhỏ thì canvas mask co lại, dễ chấm nhầm canvas nền.
    if (minWindow && !maximized) {
      try {
        const b = await ensureBrowser();
        const targets = ((await httpJson(port(), '/json/list')) || []).filter((t) => t.type === 'page');
        const s = await b.newBrowserCDPSession();
        try {
          const ids = new Set();
          for (const t of targets) {
            try { ids.add((await s.send('Browser.getWindowForTarget', { targetId: t.id })).windowId); } catch (_) {}
          }
          for (const windowId of ids) {
            try {
              const cur = (await s.send('Browser.getWindowBounds', { windowId })).bounds || {};
              if ((cur.width || 0) < minWindow.width || (cur.height || 0) < minWindow.height) {
                await s.send('Browser.setWindowBounds', {
                  windowId,
                  bounds: {
                    left: minWindow.left ?? cur.left,
                    top: minWindow.top ?? cur.top,
                    width: Math.max(cur.width || 0, minWindow.width),
                    height: Math.max(cur.height || 0, minWindow.height),
                  },
                });
              }
            } catch (_) {}
          }
        } finally { await s.detach().catch(() => {}); }
      } catch (_) {}
    }
    const ctx = await getContext();
    if (!focus) return; // đăng nhập Flow: full màn hình nhưng để Chrome nằm dưới app
    const pg = ctx.pages()[0]; if (pg) await pg.bringToFront().catch(() => {});
  }

  // ---------- tab mới ở NỀN (không bật cửa sổ lên) ----------
  let createChain = Promise.resolve();
  let openPages = 0;
  const maxTabs = () => cfg.get().maxChromeTabs || 12;
  function newBackgroundPage() {
    const run = async () => {
      const b = await ensureBrowser();
      const ctx = b.contexts()[0] || (await b.newContext());
      // Chờ nếu đã mở đủ số tab tối đa để tránh hết RAM — đếm theo số tab THẬT và chỉ chờ tối đa 30 giây
      // (bộ đếm cũ có thể lệch khi tab đóng bất thường/đổi trình duyệt, chờ vô hạn sẽ treo mọi lượt tải).
      const waitStart = Date.now();
      while (ctx.pages().length >= maxTabs() && Date.now() - waitStart < 30000) {
        await new Promise((r) => setTimeout(r, 500));
      }
      openPages = ctx.pages().length;
      // Chỉ mở tab Ở NỀN. Tuyệt đối không dùng ctx.newPage() làm phương án dự phòng vì nó
      // kéo cửa sổ Chrome lên che app. Nếu CDP lỗi, thử lại; cuối cùng mới mở tab rồi ẩn ngay.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const s = await b.newBrowserCDPSession();
          try {
            const waiter = ctx.waitForEvent('page', { timeout: 10000 });
            await s.send('Target.createTarget', { url: 'about:blank', background: true });
            const page = await waiter;
            // Đảm bảo cửa sổ Chrome không bật lên che tool (đặc biệt khi lấy link IG).
            try { await hideWindow(); } catch (_) {}
            return page;
          } finally { await s.detach().catch(() => {}); }
        } catch (_) { await new Promise((r) => setTimeout(r, 200)); }
      }
      // Phương án cuối: mở tab rồi giấu cửa sổ ngay, không để Chrome nằm trên app.
      const page = await ctx.newPage();
      try { await hideWindow(); } catch (_) {}
      return page;
    };
    // tạo từng tab một để hai tab song song không nhận nhầm của nhau
    const r = createChain.then(run, run);
    createChain = r.catch(() => {});
    // Theo dõi số tab đang mở: giảm khi tab bị đóng.
    r.then((page) => {
      page.on('close', () => { openPages = Math.max(0, openPages - 1); });
    }).catch(() => { openPages = Math.max(0, openPages - 1); });
    return r;
  }

  const isRunning = () => pingCdp(port());

  // Tìm process Chrome CỦA BỘ NÀY (theo cổng hoặc profile riêng) — không đụng Chrome của bộ kia.
  function findToolChromePids() {
    return new Promise((resolve) => {
      const p = port();
      const dir = profile().replace(/'/g, "''");
      const ps = `Get-CimInstance Win32_Process -Filter "name='chrome.exe'" | Where-Object { $_.CommandLine -like '*--remote-debugging-port=${p}*' -or $_.CommandLine -like '*${dir}*' } | Select-Object -ExpandProperty ProcessId`;
      execFile('powershell.exe', ['-NoProfile', '-Command', ps], (err, stdout) => {
        if (err) return resolve([]);
        const ids = String(stdout).split(/\s+/).map((s) => parseInt(s.trim(), 10)).filter((n) => n > 0);
        resolve([...new Set(ids)]);
      });
    });
  }

  // Đóng toàn bộ cửa sổ Chrome của bộ này (tab dự án, tab Firefly, tiến trình CDP).
  async function close() {
    if (browser) {
      try {
        for (const ctx of browser.contexts()) {
          for (const pg of ctx.pages()) { await pg.close().catch(() => {}); }
        }
      } catch (_) {}
      try { await browser.close(); } catch (_) {}
      browser = null;
    }
    starting = null;
    openPages = 0;
    const killed = new Set();
    if (chromePid) { await killTree(chromePid); killed.add(chromePid); chromePid = null; }
    const leftovers = await findToolChromePids();
    for (const pid of leftovers) {
      if (!killed.has(pid)) { await killTree(pid); killed.add(pid); }
    }
  }

  return { ensureBrowser, getContext, findChrome, hideWindow, showWindow, newBackgroundPage, isRunning, findToolChromePids, close };
}

const flowProfileName = () => {
  const t = (cfg.get().flowBrowser || 'chrome');
  return (FLOW_BROWSERS.find((b) => b.id === t) || FLOW_BROWSERS[0]).profile;
};

const flowChrome = createChrome({
  getPort: () => cfg.get().cdpPort,
  profileName: flowProfileName,
  startUrl: FLOW_HOME,
  stagingDownload: true,
  // Trình duyệt Flow do người dùng chọn trong Cài đặt (Chrome mặc định).
  findExe: () => findBrowserExe(cfg.get().flowBrowser || 'chrome'),
});

const fireflyChrome = createChrome({
  getPort: () => {
    const c = cfg.get();
    const flow = Number(c.cdpPort) || 9333;
    const ff = Number(c.fireflyCdpPort) || flow + 1;
    return ff === flow ? flow + 1 : ff; // lỡ cấu hình trùng cổng thì tự lệch đi 1
  },
  profileName: 'chrome-firefly-profile',
  startUrl: FIREFLY_HOME,
  seedFrom: 'chrome-profile', // giữ đăng nhập Firefly sau khi tách Chrome
  // Canvas mask cần cửa sổ lớn để chấm logo đúng chỗ. Khi chạy ngầm, cửa sổ mở ngay ngoài
  // màn hình (rồi nới đủ cỡ màn hình); chỉ maximize khi người dùng chủ động kết nối.
  maximized: true,
  muteTranslate: true, // Firefly là trang tiếng Anh: chặn hẳn Google Dịch
});

module.exports = {
  ...flowChrome,
  createChrome,
  listBrowsers, findBrowserExe, browserLabel, FLOW_BROWSERS, downloadStagingDir, cleanStagingDir, sweepStagingDir, setDownloadPrefs,
  flow: flowChrome,
  firefly: fireflyChrome,
  closeAll: async () => { await Promise.allSettled([flowChrome.close(), fireflyChrome.close()]); },
};
