// 교사·학생 공용 툴바 (펜 / 텍스트 / 지우개 / 수학 기호 / 실행 취소 / 전체 지우기)
import { COLORS, PEN_WIDTHS, TEXT_SIZES, ERASER_SIZES } from './canvas-engine.js';
import { confirmDialog } from './ui.js';

const SYMBOLS = ['+', '−', '×', '÷', '=', '(', ')', '□', '<', '>'];

const ICON = {
  pen: '<svg viewBox="0 0 24 24" class="w-5 h-5"><path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zm17.71-10.21a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>',
  text: '<span class="font-black text-lg leading-none">T</span>',
  eraser: '<svg viewBox="0 0 24 24" class="w-5 h-5"><path fill="currentColor" d="M16.24 3.56l4.95 4.94a1.5 1.5 0 0 1 0 2.12L12.4 19.4H20v2H8.83l-5.02-5.02a1.5 1.5 0 0 1 0-2.12L14.12 3.56a1.5 1.5 0 0 1 2.12 0zM5.93 15.33l3.54 3.54.01.01h.07l4.24-4.24-3.54-3.54-4.32 4.23z"/></svg>',
  undo: '<svg viewBox="0 0 24 24" class="w-5 h-5"><path fill="currentColor" d="M12.5 8c-2.65 0-5.05 1-6.9 2.6L2 7v9h9l-3.62-3.62A7.95 7.95 0 0 1 12.5 10.5c3.54 0 6.55 2.31 7.6 5.5l2.37-.78A10.5 10.5 0 0 0 12.5 8z"/></svg>',
  clear: '<svg viewBox="0 0 24 24" class="w-5 h-5"><path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
};

/**
 * @param {HTMLElement} el
 * @param {import('./canvas-engine.js').BoardCanvas} board
 * @param {{symbols?:boolean, compact?:boolean}} opts
 */
export function mountToolbar(el, board, opts = {}) {
  const { symbols = true } = opts;
  el.classList.add('cb-toolbar');
  el.innerHTML = `
    <div class="tb-group">
      <button class="tb-btn" data-tool="pen" title="펜">${ICON.pen}<span>펜</span></button>
      <button class="tb-btn" data-tool="text" title="글자">${ICON.text}<span>글자</span></button>
      <button class="tb-btn" data-tool="eraser" title="지우개">${ICON.eraser}<span>지우개</span></button>
    </div>
    <div class="tb-group" data-sub="color">
      ${Object.entries(COLORS).map(([k, v]) => `<button class="tb-swatch" data-color="${v}" title="${k}" style="--c:${v}"></button>`).join('')}
    </div>
    <div class="tb-group" data-sub="pen">
      ${Object.entries(PEN_WIDTHS).map(([k, v]) => `<button class="tb-size" data-width="${v}" title="${k}"><i style="width:${v + 4}px;height:${v + 4}px"></i></button>`).join('')}
    </div>
    <div class="tb-group hidden" data-sub="text">
      ${Object.entries(TEXT_SIZES).map(([k, v]) => `<button class="tb-chip" data-tsize="${v}">${{ sm: '소', md: '중', lg: '대' }[k]}</button>`).join('')}
    </div>
    <div class="tb-group hidden" data-sub="eraser">
      <button class="tb-chip" data-emode="stroke">획</button>
      <button class="tb-chip" data-emode="pixel">부분</button>
      <span class="tb-sep"></span>
      <button class="tb-size" data-esize="${ERASER_SIZES.small}" title="작게"><i style="width:10px;height:10px;background:#cbd5e1"></i></button>
      <button class="tb-size" data-esize="${ERASER_SIZES.large}" title="크게"><i style="width:20px;height:20px;background:#cbd5e1"></i></button>
    </div>
    ${symbols ? `<div class="tb-group" data-sub="symbols">
      ${SYMBOLS.map((s) => `<button class="tb-sym" data-sym="${s}" title="눌러서 넣을 위치를 터치">${s}</button>`).join('')}
    </div>` : ''}
    <div class="tb-group ml-auto">
      <button class="tb-btn" data-act="undo" title="실행 취소 (최대 10회)">${ICON.undo}<span>취소</span></button>
      <button class="tb-btn tb-danger" data-act="clear" title="전체 지우기">${ICON.clear}<span>전체</span></button>
    </div>`;

  const $ = (s) => el.querySelector(s);
  const $$ = (s) => [...el.querySelectorAll(s)];

  function refresh() {
    const tool = board.tool;
    $$('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    $$('[data-color]').forEach((b) => b.classList.toggle('active', b.dataset.color === board.color));
    $$('[data-width]').forEach((b) => b.classList.toggle('active', +b.dataset.width === board.penWidth));
    $$('[data-tsize]').forEach((b) => b.classList.toggle('active', +b.dataset.tsize === board.textSize));
    $$('[data-emode]').forEach((b) => b.classList.toggle('active', b.dataset.emode === board.eraserMode));
    $$('[data-esize]').forEach((b) => b.classList.toggle('active', +b.dataset.esize === board.eraserSize));
    $$('[data-sym]').forEach((b) => b.classList.toggle('active', tool === 'stamp' && b.dataset.sym === board.stampText));
    $('[data-sub="color"]').classList.toggle('hidden', tool === 'eraser');
    $('[data-sub="pen"]').classList.toggle('hidden', tool !== 'pen');
    $('[data-sub="text"]').classList.toggle('hidden', tool !== 'text');
    $('[data-sub="eraser"]').classList.toggle('hidden', tool !== 'eraser');
    const undoBtn = $('[data-act="undo"]');
    undoBtn.disabled = !board.canUndo();
  }

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.tool) board.setTool(d.tool);
    if (d.color) { board.setColor(d.color); if (board.tool === 'eraser') board.setTool('pen'); }
    if (d.width) board.setPenWidth(+d.width);
    if (d.tsize) board.setTextSize(+d.tsize);
    if (d.emode) board.setEraser(d.emode);
    if (d.esize) board.setEraser(null, +d.esize);
    if (d.sym) board.setStamp(d.sym);
    if (d.act === 'undo') board.undo();
    if (d.act === 'clear' && !board.isEmpty()) {
      if (await confirmDialog('정말 전부 지울까요?', '지운 뒤에도 [취소] 버튼으로 되돌릴 수 있어요.', '전부 지우기')) board.clear();
    }
    refresh();
  });

  const prevOnChange = board.onChange;
  board.onChange = () => { prevOnChange(); refresh(); };
  refresh();
  return { refresh };
}
