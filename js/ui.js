// 공용 UI 도우미: 토스트, 확인 팝업, 이스케이프
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastWrap;
export function toast(msg, kind = 'info', ms = 2600) {
  if (!toastWrap) {
    toastWrap = document.createElement('div');
    toastWrap.className = 'fixed bottom-28 left-1/2 -translate-x-1/2 z-[100] flex flex-col items-center gap-2 pointer-events-none';
    document.body.appendChild(toastWrap);
  }
  const t = document.createElement('div');
  const color = { info: 'bg-slate-800', ok: 'bg-emerald-600', warn: 'bg-amber-500', err: 'bg-rose-600' }[kind] || 'bg-slate-800';
  t.className = `${color} text-white px-5 py-3 rounded-2xl md-chip text-base font-semibold cb-pop`;
  t.textContent = msg;
  toastWrap.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 300); }, ms);
}

export function confirmDialog(title, body = '', okLabel = '확인', cancelLabel = '취소') {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'fixed inset-0 z-[90] bg-slate-900/50 flex items-center justify-center p-4';
    wrap.innerHTML = `
      <div class="md-card bg-white rounded-3xl shadow-2xl w-full max-w-sm p-6 cb-pop">
        <h3 class="text-xl font-bold text-slate-800">${esc(title)}</h3>
        ${body ? `<p class="mt-2 text-slate-500">${esc(body)}</p>` : ''}
        <div class="mt-6 flex gap-3 justify-end">
          <button data-v="0" class="md-btn px-5 py-3 rounded-xl bg-slate-100 font-semibold text-slate-600">${esc(cancelLabel)}</button>
          <button data-v="1" class="md-btn px-5 py-3 rounded-xl bg-rose-500 font-bold text-white">${esc(okLabel)}</button>
        </div>
      </div>`;
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b || e.target === wrap) { wrap.remove(); resolve(b?.dataset.v === '1'); }
    });
    document.body.appendChild(wrap);
  });
}

export function rankLabel(n) { return `${n}등`; }

export const STATUS_META = {
  none: { label: '미제출', icon: '○', cls: 'st-none' },
  submitted: { label: '제출', icon: '●', cls: 'st-submitted' },
  passed: { label: '통과', icon: 'O', cls: 'st-passed' },
  retry: { label: '재도전', icon: '△', cls: 'st-retry' },
};
