/* Trang cửa sổ Chrome riêng của Xóa logo Local: chỉ hiển thị tiến trình sống. */
const qs = new URLSearchParams(location.search);
const projectId = qs.get('projectId') || '';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS = {
  retrying: ['đang làm lại', 'warn'],
  queued: ['xếp hàng', ''],
  preparing: ['AI đang xóa logo', 'warn'],
  downloading: ['đang lưu', 'warn'],
  waiting_ok: ['đã xóa · chờ Chọn', 'ok'],
  approved: ['đã chọn', 'ok'],
  skipped: ['đã bỏ qua', ''],
  stopped: ['đã dừng', ''],
  error: ['lỗi', 'err'],
  quota_blocked: ['hết lượt', 'err'],
};
let sig = '';

async function poll() {
  if (!projectId) { $('cProject').textContent = 'Thiếu mã dự án'; return; }
  let st;
  try {
    const r = await fetch(`/api/local-logo/state?projectId=${encodeURIComponent(projectId)}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('not found');
    st = await r.json();
  } catch (_) {
    $('cProject').textContent = 'Không tìm thấy dự án (có thể đã xong và tự xóa)';
    $('cModel').textContent = 'AI cục bộ'; $('cModel').className = 'chip';
    $('cQueue').textContent = '—'; $('cQueue').className = 'chip';
    return;
  }
  const p = st.project || {};
  $('cProject').textContent = p.name || projectId;
  const m = st.model || {};
  const cm = $('cModel');
  if (m.downloading) { cm.className = 'chip warn'; cm.innerHTML = `Tải mô hình AI lần đầu <span class="bar"><i style="width:${Math.round((m.ratio || 0) * 100)}%"></i></span> ${Math.round((m.ratio || 0) * 100)}%`; }
  else if (m.error) { cm.className = 'chip err'; cm.textContent = 'Lỗi mô hình: ' + m.error; cm.title = m.error; }
  else if (m.installed) { cm.className = 'chip ok'; cm.textContent = 'AI cục bộ đã sẵn sàng'; cm.title = ''; }
  else { cm.className = 'chip'; cm.textContent = 'AI cục bộ (tải lần đầu khi chạy)'; }
  const cq = $('cQueue');
  const active = st.active?.length || 0, queued = st.queued || 0;
  cq.className = 'chip' + (active ? ' warn' : '');
  cq.textContent = active || queued ? `Đang chạy ${active} · chờ ${queued}` : 'Không có việc đang chạy';

  const scenes = st.scenes || [];
  const nextSig = JSON.stringify([p.name, m.installed, m.downloading, m.ratio, m.error, active, queued, scenes.map((s) => [s.id, s.status, s.note, s.preview, s.clean, s.updatedAt])]);
  if (nextSig === sig) return;
  sig = nextSig;
  $('grid').innerHTML = scenes.map((s) => {
    const info = STATUS[s.status] || ['chưa chạy', ''];
    const activeNow = s.status === 'preparing' || s.status === 'downloading';
    const img = s.clean || s.preview || s.src;
    const cls = ['card', activeNow ? 'active' : '', s.status === 'waiting_ok' ? 'done' : '', s.status === 'approved' ? 'chosen' : ''].join(' ');
    let tag = '';
    if (s.status === 'waiting_ok') tag = '<span class="tag warn">xem trước · chờ Chọn</span>';
    else if (s.status === 'approved') tag = '<span class="tag">Đã chọn</span>';
    const veil = activeNow
      ? `<div class="veil"><span class="spinner"></span><span>${esc(s.note || 'AI cục bộ đang xóa logo…')}</span></div>`
      : s.status === 'queued' || s.status === 'retrying'
        ? '<div class="veil" style="background:rgba(6,10,18,.28)"><span>Đang xếp hàng · tối đa 4 ảnh chạy song song</span></div>' : '';
    return `<div class="${cls}" data-sid="${esc(s.id)}">
      <div class="meta"><span class="no">${String(s.no).padStart(2, '0')}</span><b>${esc(s.label)}</b><span class="grow"></span><span class="badge ${info[1]}">${info[0]}</span></div>
      <div class="shot">${img ? `<img src="${esc(img)}" alt="Ảnh ${esc(s.label)}" onerror="this.style.opacity=.25">` : '<div class="empty">Chưa có ảnh</div>'}${tag}${veil}</div>
      <div class="note">${esc(s.note || (s.status ? '' : 'Chưa bắt đầu xóa logo.'))}</div>
    </div>`;
  }).join('');
}
poll();
setInterval(poll, 600);
