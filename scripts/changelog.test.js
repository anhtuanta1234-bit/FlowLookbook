const test = require('node:test');
const assert = require('node:assert/strict');
const { locateUnreleased, removeVersionSection, withReleaseNotes } = require('./changelog');

test('Unreleased trống thì không nuốt heading bản kế tiếp làm ghi chú', () => {
  const text = '# Lịch sử\n\n## Unreleased\n\n## v1.4.2 - 2026-11-27\n- Ghi chú cũ\n';
  assert.equal(locateUnreleased(text).notes, '');
});

test('đọc đúng các dòng trong Unreleased, dừng ở heading kế tiếp', () => {
  const text = '## Unreleased\n- Sửa A\n- Sửa B\n\n## v1.4.2 - 2026-11-27\n- Cũ\n';
  assert.equal(locateUnreleased(text).notes, '- Sửa A\n- Sửa B');
});

test('ghi chú bản mới nằm dưới heading bản mới, các bản cũ giữ nguyên', () => {
  const text = '## Unreleased\n- Sửa crop\n\n## v1.4.3 - 2026-11-29\n- Cũ\n';
  const out = withReleaseNotes(text, '1.4.4', '2026-11-29', '- Sửa crop\n- Sửa thông báo');
  assert.match(out, /## Unreleased\n\n## v1\.4\.4 - 2026-11-29\n- Sửa crop\n- Sửa thông báo\n\n## v1\.4\.3 - 2026-11-29\n- Cũ/);
  assert.equal(locateUnreleased(out).notes, '');
});

test('phát hành lại cùng version thì thay section cũ, không nhân bản heading', () => {
  const text = '## Unreleased\n- Mới\n\n## v1.4.4 - 2026-11-29\n- Cũ\n\n## v1.4.3 - 2026-11-29\n- Cũ hơn\n';
  const out = withReleaseNotes(removeVersionSection(text, '1.4.4'), '1.4.4', '2026-11-29', '- Mới');
  assert.equal((out.match(/## v1\.4\.4/g) || []).length, 1);
  assert.match(out, /## v1\.4\.4 - 2026-11-29\n- Mới\n\n## v1\.4\.3/);
});

test('CHANGELOG hiện tại không để Unreleased nuốt heading bản kế tiếp', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const text = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
  assert.doesNotMatch(locateUnreleased(text).notes, /^## v/m);
  assert.doesNotMatch(locateUnreleased(text).notes, /^# /m);
});
