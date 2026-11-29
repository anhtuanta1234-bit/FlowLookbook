'use strict';

const fs = require('fs');

const HEADING = /^##\s/i;
const UNRELEASED = /^##\s*Unreleased\s*$/i;
const linesOf = (text) => String(text).split(/\r?\n/);

// Lấy phần nội dung giữa "## Unreleased" và heading kế tiếp.
// Không dùng regex \s* kiểu cũ: khi Unreleased trống, nó nuốt cả heading sau đó
// làm version.json hiện nhầm "## v1.4.2 - ..." thay vì ghi chú thật.
function locateUnreleased(text) {
  const lines = linesOf(text);
  const start = lines.findIndex((line) => UNRELEASED.test(line.trim()));
  if (start < 0) return { lines, start: -1, end: -1, notes: '' };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (HEADING.test(lines[i])) { end = i; break; }
  }
  return { lines, start, end, notes: lines.slice(start + 1, end).join('\n').trim() };
}

function readChangelog(file) {
  const text = fs.readFileSync(file, 'utf8');
  return { text, ...locateUnreleased(text) };
}

// Ghi chú của bản cũ (khi phát hành lại cùng version) — chỉ xóa đúng section đó.
function removeVersionSection(text, version) {
  const lines = linesOf(text);
  const esc = String(version).replace(/\./g, '\\.');
  const heading = new RegExp(`^##\\s*v${esc}\\s*-[^\\n]*$`, 'i');
  const start = lines.findIndex((line) => heading.test(line.trim()));
  if (start < 0) return text;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (HEADING.test(lines[i])) { end = i; break; }
  }
  lines.splice(start, end - start);
  return lines.join('\n');
}

// Thay khối Unreleased bằng khối Unreleased mới + heading bản vừa phát hành.
function withReleaseNotes(text, version, date, notes) {
  const { lines, start, end } = locateUnreleased(text);
  if (start < 0) return text;
  const block = ['## Unreleased', '', `## v${version} - ${date}`, ...String(notes).split(/\r?\n/), ''];
  lines.splice(start, end - start, ...block);
  return lines.join('\n');
}

module.exports = { locateUnreleased, readChangelog, removeVersionSection, withReleaseNotes };
