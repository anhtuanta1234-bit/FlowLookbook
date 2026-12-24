const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const social = require('./social');
// Hàm chỉ dùng Node built-in (fetch/JSON), không cần Chrome — unit test được.
const { jsonScripts, collectTikTokPosts } = social;

test('social: nhận đúng nền tảng từ link Instagram / TikTok', () => {
  assert.equal(social.platformFromUrl('https://www.instagram.com/p/CabcDEF123/'), 'instagram');
  assert.equal(social.platformFromUrl('https://instagram.com/reel/xyz/'), 'instagram');
  assert.equal(social.platformFromUrl('https://www.tiktok.com/@shop/photo/7312345678901234567'), 'tiktok');
  assert.equal(social.platformFromUrl('https://vt.tiktok.com/ZMabc/'), 'tiktok');
  assert.equal(social.platformFromUrl('https://example.com/p/abc'), '');
  assert.equal(social.platformFromUrl('khong-phai-link'), '');
});

test('social: chỉ tải ảnh từ CDN TikTok / Instagram, chặn http và host lạ', () => {
  assert.equal(social.isAllowedImageUrl('https://p16-sign-va.tiktokcdn.com/tos-maliva-p-0068/abc.jpeg'), true);
  assert.equal(social.isAllowedImageUrl('https://scontent-lax3-1.cdninstagram.com/v/t51.2885-15/abc.jpg'), true);
  assert.equal(social.isAllowedImageUrl('http://p16-sign-va.tiktokcdn.com/abc.jpeg'), false);
  assert.equal(social.isAllowedImageUrl('https://evil.example.com/abc.jpg'), false);
  assert.equal(social.isAllowedImageUrl('https://cdninstagram.com.evil.com/abc.jpg'), false);
});

test('social: lọc ảnh giao diện, avatar; giữ ảnh bài đăng', () => {
  const igPhoto = 'https://scontent-lax3-1.cdninstagram.com/v/t51.2885-15/abc.jpg?stp=dst-jpg';
  const igAvatar = 'https://scontent-lax3-1.cdninstagram.com/v/t51.2885-19/avatar.jpg';
  const ttPhoto = 'https://p16-sign-va.tiktokcdn.com/tos-maliva-p-0068/abc~tplv-obj:1080:1440.jpeg?x=1';
  const ttAvatar = 'https://p16-sign-va.tiktokcdn.com/tos-maliva-avt-0068/avatar~c5_100x100.jpeg';
  assert.equal(social.looksLikePhoto(igPhoto, 'instagram'), true);
  assert.equal(social.looksLikePhoto(igAvatar, 'instagram'), false);
  assert.equal(social.looksLikePhoto(ttPhoto, 'tiktok'), true);
  assert.equal(social.looksLikePhoto(ttAvatar, 'tiktok'), false);
  assert.equal(social.looksLikePhoto('https://scontent.cdninstagram.com/v/t51.2885-15/x.svg', 'instagram'), false);
});

test('social: đổi shortcode Instagram sang media id theo bảng 64 ký tự', () => {
  assert.equal(social.shortcodeToMediaId('A'), '0');
  assert.equal(social.shortcodeToMediaId('B'), '1');
  assert.equal(social.shortcodeToMediaId('0'), '52');
  assert.equal(social.shortcodeToMediaId('_'), '63');
  assert.equal(social.shortcodeToMediaId('BA'), '64');
  assert.equal(social.shortcodeToMediaId('BB'), '65');
  assert.equal(social.shortcodeToMediaId('abc!'), '');
  assert.equal(social.shortcodeFromUrl('https://www.instagram.com/p/CabcDEF123/?utm=1'), 'CabcDEF123');
  assert.equal(social.shortcodeFromUrl('https://www.instagram.com/reel/XyZ_1/'), 'XyZ_1');
});

test('social: gộp ảnh bỏ trùng theo đường dẫn, giữ thứ tự và bỏ ảnh rác', () => {
  const a = 'https://p16-sign-va.tiktokcdn.com/tos-maliva-p-0068/a.jpeg?sig=1';
  const a2 = 'https://p16-sign-va.tiktokcdn.com/tos-maliva-p-0068/a.jpeg?sig=2';
  const b = 'https://p16-sign-va.tiktokcdn.com/tos-maliva-p-0068/b.jpeg';
  const list = social.normalizeImages([
    { url: a, width: 1080, height: 1440 },
    { url: a2 },
    { url: b },
    { url: 'https://p16-sign-va.tiktokcdn.com/tos-maliva-avt-0068/avatar.jpeg' },
    { url: 'https://evil.example.com/x.jpeg' },
  ], 'tiktok');
  assert.equal(list.length, 2);
  assert.equal(list[0].url, a);
  assert.equal(list[0].width, 1080);
  assert.equal(list[1].url, b);
});

test('social: phiên lấy ảnh giữ URL ở server và hết hạn theo thời gian', () => {
  try {
    social._test.sessions.clear();
    const id = social.createSession('instagram', 'https://www.instagram.com/p/abc/', [
      { url: 'https://scontent.cdninstagram.com/v/t51.2885-15/a.jpg', width: 1080, height: 1350 },
    ]);
    assert.match(id, /^[a-f0-9]{24}$/);
    const s = social.getSession(id);
    assert.ok(s);
    assert.equal(s.platform, 'instagram');
    assert.equal(s.images.length, 1);
    assert.equal(social.TAM_DIRNAME, '_tamanhgoc');
    assert.equal(social.extToMime('jpg'), 'image/jpeg');
    assert.equal(social.extToMime('webp'), 'image/webp');
    s.at = Date.now() - 31 * 60 * 1000;
    assert.equal(social.getSession(id), null);
  } finally {
    social._test.sessions.clear();
  }
});

test('social: parser TikTok đọc đúng script JSON chứa ảnh bài đăng', () => {
  const apiData = JSON.stringify({
    videoDetail: { statusCode: 0, statusMessage: '', itemInfo: { itemStruct: { id: '7654653842449009941', imagePost: { images: [{ imageURL: { urlList: ['https://p16-common-sign.tiktokcdn.com/tos-a/img.jpeg?x=1'] }, imageWidth: 1024, imageHeight: 1536 }] } } } },
  });
  const html = [
    '<html><head></head><body>',
    '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">' + JSON.stringify({ __DEFAULT_SCOPE__: { webapp: { itemStruct: { imagePost: { images: [{ imageURL: { urlList: ['https://p16-common-sign.tiktokcdn.com/tos-a/img2.jpeg?x=2'] }, imageWidth: 512, imageHeight: 768 }] } } } } }) + '</script>',
    '<script id="api-data" type="application/json">' + apiData + '</script>',
    '<script id="notjson" type="application/javascript">var x = 1;</script>',
    '</body></html>',
  ].join('');
  const scripts = jsonScripts(html);
  assert.equal(scripts.length, 2);
  const posts = [];
  for (const j of scripts) collectTikTokPosts(j, posts);
  assert.equal(posts.length, 2);
  const imgs = social.normalizeImages(posts.flatMap((p) => {
    const arr = [];
    for (const im of p.images || []) arr.push({ url: im?.imageURL?.urlList?.[0] || im?.imageURL?.url_list?.[0] || im?.image, width: im.imageWidth, height: im.imageHeight });
    return arr;
  }), 'tiktok');
  assert.equal(imgs.length, 2);
  assert.equal(imgs.filter((x) => x.width === 1024).length, 1);
  assert.equal(imgs.filter((x) => x.width === 512).length, 1);
  assert.ok(imgs.some((x) => x.url.startsWith('https://p16-common-sign.tiktokcdn.com/')));
});

test('social: chỉ tải video từ CDN TikTok / Instagram, chặn http và host lạ', () => {
  assert.equal(social.isAllowedVideoUrl('https://v16-webapp-prime.tiktok.com/video/tos/abc.mp4'), true);
  assert.equal(social.isAllowedVideoUrl('https://v16-webapp.tiktokcdn.com/abc.mp4'), true);
  assert.equal(social.isAllowedVideoUrl('https://scontent-lax3-1.cdninstagram.com/o1/v/abc.mp4'), true);
  assert.equal(social.isAllowedVideoUrl('https://video.xx.fbcdn.net/v/abc.mp4'), true);
  assert.equal(social.isAllowedVideoUrl('http://v16-webapp.tiktok.com/abc.mp4'), false);
  assert.equal(social.isAllowedVideoUrl('https://tiktok.com.evil.com/abc.mp4'), false);
  assert.equal(social.isAllowedVideoUrl('https://evil.example.com/abc.mp4'), false);
});

test('social: gom link video TikTok, bỏ trùng/link lạ và chọn bản nét nhất', () => {
  const list = social.normalizeVideoCandidates([
    { url: 'https://v16-webapp.tiktok.com/video/tos/a.mp4?x=1', width: 720, height: 1280 },
    { url: 'https://v16-webapp.tiktok.com/video/tos/a.mp4?x=2', width: 1080, height: 1920 },
    { url: 'https://evil.example.com/video.mp4', width: 4000, height: 4000 },
    { url: 'https://v16-webapp.tiktok.com/video/tos/b.mp4', width: 1080, height: 1920, bitrate: 5000 },
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].url, 'https://v16-webapp.tiktok.com/video/tos/b.mp4');
  assert.equal(list[1].url, 'https://v16-webapp.tiktok.com/video/tos/a.mp4?x=1');
  assert.equal(list[1].height, 1920);

  const tiktok = social.tiktokVideoCandidates({
    video: {
      width: 720,
      height: 1280,
      playAddr: 'https://v16-webapp.tiktok.com/video/tos/play.mp4',
      downloadAddr: 'https://v16-webapp.tiktok.com/video/tos/download.mp4',
      bitrateInfo: [
        { PlayAddr: { UrlList: ['https://v16-webapp.tiktok.com/video/tos/hd.mp4'] }, Width: 1080, Height: 1920, Bitrate: 3000 },
      ],
    },
  });
  assert.equal(tiktok.length, 3);
  assert.equal(tiktok[0].url, 'https://v16-webapp.tiktok.com/video/tos/hd.mp4');
  assert.equal(tiktok[0].height, 1920);
});

test('social: chọn đúng link video bắt được từ tab Chrome (ưu tiên video bài đăng)', () => {
  const list = social.pickCapturedVideos([
    { url: 'https://v16-webapp.tiktok.com/video/tos/b.mp4?x=2', size: 1000 },
    { url: 'https://v16-webapp.tiktok.com/video/tos/a.mp4?x=1', size: 3000 },
    { url: 'https://v16-webapp.tiktok.com/video/tos/a.mp4?x=9', size: 9000 }, // trùng path → giữ bản đầy đủ hơn
    { url: 'https://evil.example.com/video/tos/x.mp4', size: 9999 },
    { url: 'https://v16-webapp.tiktok.com/obj/other.mp4', size: 50000 },
  ]);
  assert.deepEqual(list.map((x) => x.url), [
    'https://v16-webapp.tiktok.com/video/tos/a.mp4?x=9', // /video/tos/ xếp trước, cùng nhóm thì file lớn hơn
    'https://v16-webapp.tiktok.com/video/tos/b.mp4?x=2',
    'https://v16-webapp.tiktok.com/obj/other.mp4',
  ]);
  assert.deepEqual(social.pickCapturedVideos(null), []);
});

test('social: phiên video giữ file tạm ở server và hết hạn theo thời gian', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-video-'));
  try {
    social._test.sessions.clear();
    const file = path.join(dir, 'video-test.mp4');
    fs.writeFileSync(file, Buffer.alloc(32 * 1024, 1));
    const id = social.createVideoSession('tiktok', 'https://www.tiktok.com/@shop/video/7312345678901234567', {
      file, ext: 'mp4', size: fs.statSync(file).size,
    }, { width: 1080, height: 1920 });
    assert.match(id, /^[a-f0-9]{24}$/);
    const s = social.getVideoSession(id);
    assert.ok(s);
    assert.equal(s.kind, 'video');
    assert.equal(s.file, file);
    assert.equal(social.videoMime('mp4'), 'video/mp4');
    assert.equal(social.videoMime('webm'), 'video/webm');
    s.at = Date.now() - 31 * 60 * 1000;
    assert.equal(social.getVideoSession(id), null);
  } finally {
    social._test.sessions.clear();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('social: ảnh chụp phải là JPEG/PNG/WebP hợp lệ, không nhận dữ liệu lạ', () => {
  // PNG 20×20 hợp lệ.
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAIAAAAC64paAAAAGElEQVR4nGOYQAFgGNU8qnlU86jmgdUMAMj8ox+5+Ln6AAAAAElFTkSuQmCC';
  const got = social._test.decodeImageDataUrl('data:image/png;base64,' + pngB64);
  assert.equal(got.ext, 'png');
  assert.equal(got.width, 20);
  assert.equal(got.height, 20);

  assert.throws(() => social._test.decodeImageDataUrl('data:text/plain;base64,aGVsbG8='), /không hợp lệ/i);
  assert.throws(() => social._test.decodeImageDataUrl('data:image/png;base64,'), /không hợp lệ|bị rỗng/i);
  assert.throws(() => social._test.decodeImageDataUrl('data:image/png;base64,aGVsbG8='), /JPEG|PNG|WebP/i);
});

test('social: kết quả ảnh của dự án được giữ trên đĩa, không hết hạn, chỉ bỏ khi lấy link mới', async () => {
  const store = require('./store');
  const origOut = store.outputDirFor;
  const origFetch = global.fetch;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-social-'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAIAAAAC64paAAAAGElEQVR4nGOYQAFgGNU8qnlU86jmgdUMAMj8ox+5+Ln6AAAAAElFTkSuQmCC', 'base64');
  store.outputDirFor = (p) => { const d = path.join(tmp, p.id); fs.mkdirSync(d, { recursive: true }); return d; };
  global.fetch = () => new Promise(() => {}); // không gọi mạng; test đọc ảnh từ cache đã ghi
  const project = { id: 'p_test' };
  try {
    social._test.sessions.clear();
    const images = [{ url: 'https://scontent.cdninstagram.com/a.jpg', width: 1080, height: 1350 }];
    const id = social.createSession('instagram', 'https://www.instagram.com/p/abc/', images, { project });
    const sessionDir = path.join(tmp, project.id, social.TAM_DIRNAME);
    assert.ok(fs.existsSync(path.join(sessionDir, 'session.json')), 'phải lưu phiên ảnh xuống đĩa');

    // Giả lập khởi động lại server: mất Map trong RAM nhưng vẫn khôi phục được kết quả đã lấy.
    social._test.sessions.clear();
    assert.equal(social.getSession(id), null);
    const back = social.loadProjectImageSession(project);
    assert.ok(back, 'phải khôi phục được phiên ảnh từ đĩa');
    assert.equal(back.id, id);
    assert.equal(back.images.length, 1);
    assert.equal(social.getSession(id), back);

    // Ghi ảnh đã cache vào đĩa (luồng cache sau khi lấy xong) rồi đọc lại không cần gọi mạng.
    const cacheDir = path.join(sessionDir, 'cache', id);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, '0.png'), png);
    const cached = await social.readImage(id, 0);
    assert.equal(cached.ext, 'png');
    assert.ok(cached.buffer.length > 0);

    // Phiên của dự án không bị hết hạn theo 30 phút.
    back.at = Date.now() - 31 * 60 * 1000;
    assert.equal(social.getSession(id), back);

    // Dán link mới bấm lấy -> bỏ hẳn kết quả cũ.
    social.clearImageResult(project);
    assert.equal(social.getSession(id), null);
    assert.equal(fs.existsSync(sessionDir), false);
    assert.equal(social.loadProjectImageSession(project), null);
  } finally {
    global.fetch = origFetch;
    store.outputDirFor = origOut;
    social._test.sessions.clear();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('social: video đã lấy của dự án được giữ trên đĩa, không hết hạn, chỉ bỏ khi lấy video mới', () => {
  const store = require('./store');
  const origOut = store.outputDirFor;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-video-p-'));
  store.outputDirFor = (p) => { const d = path.join(tmp, p.id); fs.mkdirSync(d, { recursive: true }); return d; };
  const project = { id: 'p_video' };
  try {
    social._test.sessions.clear();
    const dir = path.join(tmp, project.id, social.VIDEO_DIRNAME);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'video-test.mp4');
    fs.writeFileSync(file, Buffer.alloc(32 * 1024, 1));
    const id = social.createVideoSession('tiktok', 'https://www.tiktok.com/@shop/video/7312345678901234567', {
      file, ext: 'mp4', size: fs.statSync(file).size,
    }, { width: 1080, height: 1920 }, { project });
    assert.ok(fs.existsSync(path.join(dir, 'session.json')), 'phải lưu phiên video xuống đĩa');

    social._test.sessions.clear();
    assert.equal(social.getVideoSession(id), null);
    const back = social.loadProjectVideoSession(project);
    assert.ok(back, 'phải khôi phục được phiên video từ đĩa');
    assert.equal(back.id, id);
    assert.equal(back.file, file);
    back.at = Date.now() - 31 * 60 * 1000;
    assert.equal(social.getVideoSession(id), back, 'video của dự án không hết hạn khi chưa lấy video mới');

    social.clearVideoResult(project);
    assert.equal(social.getVideoSession(id), null);
    assert.equal(fs.existsSync(dir), false);
    assert.equal(social.loadProjectVideoSession(project), null);
  } finally {
    store.outputDirFor = origOut;
    social._test.sessions.clear();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('social: ảnh cảnh đang chọn lưu vào _tamcanh và chỉ bỏ khi lấy link mới', () => {
  const store = require('./store');
  const origOut = store.outputDirFor;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flb-canh-'));
  store.outputDirFor = (p) => { const d = path.join(tmp, p.id); fs.mkdirSync(d, { recursive: true }); return d; };
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAABQAAAAUCAIAAAAC64paAAAAGElEQVR4nGOYQAFgGNU8qnlU86jmgdUMAMj8ox+5+Ln6AAAAAElFTkSuQmCC';
  const project = { id: 'p_canh' };
  try {
    assert.equal(social.CANH_DIRNAME, '_tamcanh');
    const cap = social.saveCapture(project, 'data:image/png;base64,' + pngB64);
    assert.equal(social.listCaptures(project).length, 1, 'ảnh chụp được liệt kê để khôi phục khi mở lại dự án');
    const out = social.saveSceneCaptures(project, [cap.name]);
    assert.equal(out.count, 1);
    const canhDir = path.join(tmp, project.id, social.CANH_DIRNAME);
    const names = fs.readdirSync(canhDir);
    assert.equal(names.length, 1);
    assert.match(names[0], /^canh-01-[a-f0-9]{8}\.png$/);
    // Gửi bộ ảnh cảnh mới thì thay bộ cũ.
    const out2 = social.saveSceneCaptures(project, [cap.name]);
    assert.equal(out2.count, 1);
    assert.equal(fs.readdirSync(canhDir).length, 1);
    // Dán link mới lấy lại thì bỏ ảnh cảnh cũ.
    social.clearVideoResult(project);
    assert.equal(fs.existsSync(canhDir), false);
  } finally {
    store.outputDirFor = origOut;
    social._test.sessions.clear();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
