const test = require('node:test');
const assert = require('node:assert/strict');
const flow = require('./flow');

const { projectNotFound, backToProjects, reopenFlowProject, waitProjectLocator } = flow._test;

const resolveNow = () => Promise.resolve();
const never = () => new Promise(() => {});
const rejectSoon = () => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5));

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
