// =========================================================
// 클래스 보드 Live — 캔버스 드로잉 엔진
//  - 논리 좌표 1600×1000 (16:10, 크롬북 화면비) 고정, 화면 크기에 맞춰 자동 확대/축소
//  - 벡터(획) 기반 저장 → 획 지우개, 직렬화(새로고침 복구), 내보내기가 쉬움
//  - 레이어: 배경(흰 바탕 + 교사 문제 이미지) / 잉크(필기) / 오버레이(AI 오류 표시)
// =========================================================

export const BOARD_W = 1600;
export const BOARD_H = 1000;
export const MAX_UNDO = 10;

export const COLORS = {
  black: '#111827',
  red: '#e11d48',
  blue: '#2563eb',
  green: '#16a34a',
  yellow: '#facc15',
  orange: '#f97316',
};
export const PEN_WIDTHS = { thin: 2, normal: 5, thick: 10 };
export const TEXT_SIZES = { sm: 30, md: 46, lg: 68 };
export const ERASER_SIZES = { small: 18, large: 48 };

const FONT = '"Pretendard Variable", Pretendard, "Noto Sans KR", system-ui, sans-serif';
const LINE_HEIGHT = 1.25;

const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

function distToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + t * dx, y = a[1] + t * dy;
  return Math.hypot(p[0] - x, p[1] - y);
}

function widthAt(stroke, pressure) {
  // 펜 필압: 0.4 ~ 1.6배. 마우스/터치는 pressure=0.5 → 1배
  return stroke.erase ? stroke.width : stroke.width * (0.4 + pressure * 1.2);
}

function textMetrics(ctx, obj) {
  ctx.font = `600 ${obj.size}px ${FONT}`;
  const lines = String(obj.text).split('\n');
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width), obj.size * 0.5);
  return { lines, w, h: lines.length * obj.size * LINE_HEIGHT };
}

export function drawObject(ctx, obj) {
  if (obj.type === 'stroke') {
    const pts = obj.points;
    ctx.save();
    ctx.globalCompositeOperation = obj.erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = obj.erase ? '#000' : obj.color;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0][0], pts[0][1], widthAt(obj, pts[0][2]) / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      for (let i = 1; i < pts.length; i++) drawPiece(ctx, obj, i, i === pts.length - 1);
    }
    ctx.restore();
  } else if (obj.type === 'text') {
    ctx.save();
    const { lines } = textMetrics(ctx, obj);
    ctx.fillStyle = obj.color;
    ctx.textBaseline = 'top';
    lines.forEach((line, i) => ctx.fillText(line, obj.x, obj.y + i * obj.size * LINE_HEIGHT));
    ctx.restore();
  }
}

// i번째 점이 추가됐을 때 그릴 조각 (중점 기반 2차 곡선 스무딩)
function drawPiece(ctx, s, i, isLast) {
  const p = s.points;
  ctx.beginPath();
  if (i === 1) {
    const end = p.length === 2 || isLast ? p[1] : mid(p[0], p[1]);
    ctx.moveTo(p[0][0], p[0][1]);
    ctx.lineTo(end[0], end[1]);
    ctx.lineWidth = widthAt(s, p[0][2]);
  } else {
    const start = mid(p[i - 2], p[i - 1]);
    const end = isLast ? p[i] : mid(p[i - 1], p[i]);
    ctx.moveTo(start[0], start[1]);
    ctx.quadraticCurveTo(p[i - 1][0], p[i - 1][1], end[0], end[1]);
    ctx.lineWidth = widthAt(s, p[i - 1][2]);
  }
  ctx.stroke();
}

export class BoardCanvas {
  /**
   * @param {HTMLElement} container  보드를 넣을 요소 (가로폭 기준 16:10으로 맞춰짐)
   * @param {{onChange?:Function, readOnly?:boolean}} opts
   */
  constructor(container, opts = {}) {
    this.container = container;
    this.onChange = opts.onChange || (() => {});
    this.objects = [];
    this.history = [];
    this.tool = 'pen';
    this.color = COLORS.black;
    this.penWidth = PEN_WIDTHS.normal;
    this.textSize = TEXT_SIZES.md;
    this.eraserMode = 'stroke';
    this.eraserSize = ERASER_SIZES.small;
    this.stampText = '+';
    this.penOnly = false;
    this.locked = !!opts.readOnly;
    this.bgImage = null;
    this.marks = [];
    this.current = null;
    this.activePointer = null;
    this.lastPenAt = 0;
    this.erasedThisGesture = false;

    container.classList.add('cb-board');
    container.innerHTML = '';
    this.bg = this._layer('cb-bg');
    this.ink = this._layer('cb-ink');
    this.overlay = this._layer('cb-overlay');
    this.ink.style.touchAction = 'none';
    this.overlay.style.pointerEvents = 'none';
    this.bgCtx = this.bg.getContext('2d');
    this.inkCtx = this.ink.getContext('2d');
    this.ovCtx = this.overlay.getContext('2d');

    this.lockVeil = document.createElement('div');
    this.lockVeil.className = 'cb-lock hidden';
    container.appendChild(this.lockVeil);

    this._bindPointer();
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(container);
    this.resize();
  }

  _layer(cls) {
    const c = document.createElement('canvas');
    c.className = `cb-layer ${cls}`;
    this.container.appendChild(c);
    return c;
  }

  // ---------- 크기/렌더 ----------
  resize() {
    const rect = this.container.getBoundingClientRect();
    if (!rect.width) return;
    this.cssW = rect.width;
    this.cssH = rect.width * (BOARD_H / BOARD_W);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.scale = (this.cssW / BOARD_W) * dpr;
    for (const c of [this.bg, this.ink, this.overlay]) {
      c.width = Math.round(this.cssW * dpr);
      c.height = Math.round(this.cssH * dpr);
    }
    this.renderAll();
  }

  _prep(ctx) {
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
  }

  renderAll() {
    this.renderBg();
    this.renderInk();
    this.renderMarks();
  }

  renderBg(ctx = this.bgCtx, transform = true) {
    if (transform) this._prep(ctx);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, BOARD_W, BOARD_H);
    if (this.bgImage) {
      const img = this.bgImage;
      const r = Math.min(BOARD_W / img.width, BOARD_H / img.height);
      const w = img.width * r, h = img.height * r;
      ctx.drawImage(img, (BOARD_W - w) / 2, (BOARD_H - h) / 2, w, h);
    }
  }

  renderInk(ctx = this.inkCtx, transform = true) {
    if (transform) this._prep(ctx);
    ctx.clearRect(0, 0, BOARD_W, BOARD_H);
    for (const o of this.objects) drawObject(ctx, o);
    if (this.current) drawObject(ctx, this.current);
  }

  renderMarks() {
    const ctx = this.ovCtx;
    this._prep(ctx);
    ctx.clearRect(0, 0, BOARD_W, BOARD_H);
    for (const bbox of this.marks) drawErrorMark(ctx, bbox, BOARD_W, BOARD_H);
  }

  // ---------- 공개 API ----------
  setTool(tool) {
    this._commitText();
    this.tool = tool;
    this.ink.style.cursor = tool === 'text' ? 'text' : tool === 'eraser' ? 'cell' : 'crosshair';
  }
  setColor(c) { this.color = c; if (this.textEditor) this.textEditor.style.color = c; }
  setPenWidth(w) { this.penWidth = w; }
  setTextSize(s) { this.textSize = s; }
  setEraser(mode, size) { if (mode) this.eraserMode = mode; if (size) this.eraserSize = size; }
  setStamp(text) { this.stampText = text; this.setTool('stamp'); }
  setPenOnly(on) { this.penOnly = !!on; }

  setLocked(on, message = '') {
    this._commitText();
    this.locked = !!on;
    this.lockVeil.classList.toggle('hidden', !on || !message);
    this.lockVeil.innerHTML = message ? `<div>${message}</div>` : '';
  }

  async setBackground(src) {
    if (!src) { this.bgImage = null; this.renderBg(); return; }
    const img = typeof src === 'string' ? await loadImage(src) : src;
    this.bgImage = img;
    this.renderBg();
  }

  setMarks(bboxes) { this.marks = (bboxes || []).filter(Boolean); this.renderMarks(); }

  isEmpty() { return this.objects.length === 0; }

  pushHistory() {
    this.history.push(this.objects.slice());
    if (this.history.length > MAX_UNDO) this.history.shift();
  }

  canUndo() { return this.history.length > 0; }

  undo() {
    this._commitText();
    if (!this.history.length) return;
    this.objects = this.history.pop();
    this.renderInk();
    this.onChange();
  }

  clear() {
    this._commitText();
    if (!this.objects.length) return;
    this.pushHistory();
    this.objects = [];
    this.renderInk();
    this.onChange();
  }

  /** 새 문제용 완전 초기화 (실행 취소 기록까지 비움) */
  reset() {
    this._cancelText();
    this.objects = [];
    this.history = [];
    this.current = null;
    this.marks = [];
    this.renderAll();
  }

  serialize() { return JSON.stringify(this.objects); }

  load(json) {
    try {
      const arr = typeof json === 'string' ? JSON.parse(json) : json;
      if (Array.isArray(arr)) { this.objects = arr; this.history = []; this.renderInk(); }
    } catch { /* 손상된 데이터 무시 */ }
  }

  /** 배경(문제) + 필기 합성본을 1600×1000 PNG Blob 으로 */
  async exportBlob(type = 'image/png', quality = 0.92) {
    const out = document.createElement('canvas');
    out.width = BOARD_W; out.height = BOARD_H;
    const octx = out.getContext('2d');
    this.renderBg(octx, false);
    const inkLayer = document.createElement('canvas');
    inkLayer.width = BOARD_W; inkLayer.height = BOARD_H;
    const ictx = inkLayer.getContext('2d');
    for (const o of this.objects) drawObject(ictx, o);
    octx.drawImage(inkLayer, 0, 0);
    return new Promise((res) => out.toBlob(res, type, quality));
  }

  destroy() { this._ro.disconnect(); this.container.innerHTML = ''; }

  // ---------- 입력 처리 ----------
  _toLogical(e) {
    const r = this.ink.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * BOARD_W;
    const y = ((e.clientY - r.top) / r.height) * BOARD_H;
    const pressure = e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(pressure * 100) / 100];
  }

  _acceptPointer(e) {
    if (this.locked) return false;
    if (e.pointerType === 'pen') this.lastPenAt = Date.now();
    if (e.pointerType === 'touch') {
      if (this.penOnly) return false; // 펜 전용 모드: 손 터치 무시
      if (Date.now() - this.lastPenAt < 800) return false; // 펜 직후 손바닥 닿음 무시
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return false;
    return true;
  }

  _bindPointer() {
    const el = this.ink;
    el.addEventListener('pointerdown', (e) => {
      if (this.activePointer !== null) {
        // 펜이 들어오면 진행 중인 손 터치 획을 취소 (팜 리젝션)
        if (e.pointerType === 'pen' && this.currentPointerType === 'touch') {
          this.current = null; this.activePointer = null; this.renderInk();
        } else return;
      }
      if (!this._acceptPointer(e)) return;
      e.preventDefault();
      const p = this._toLogical(e);

      if (this.tool === 'text') { this._openTextAt(p); return; }
      if (this.tool === 'stamp') { this._stamp(p); return; }

      this.activePointer = e.pointerId;
      this.currentPointerType = e.pointerType;
      el.setPointerCapture?.(e.pointerId);

      if (this.tool === 'eraser' && this.eraserMode === 'stroke') {
        this.erasedThisGesture = false;
        this._eraseAt(p);
        return;
      }
      this.current = this.tool === 'eraser'
        ? { type: 'stroke', erase: true, width: this.eraserSize * 2, points: [p] }
        : { type: 'stroke', color: this.color, width: this.penWidth, points: [p] };
      this._prep(this.inkCtx);
      drawObject(this.inkCtx, this.current);
    });

    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.activePointer) return;
      e.preventDefault();
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of (events.length ? events : [e])) {
        const p = this._toLogical(ev);
        if (this.tool === 'eraser' && this.eraserMode === 'stroke') { this._eraseAt(p); continue; }
        if (!this.current) continue;
        const pts = this.current.points;
        const last = pts[pts.length - 1];
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.2) continue;
        pts.push(p);
        this._prep(this.inkCtx);
        const ctx = this.inkCtx;
        ctx.save();
        ctx.globalCompositeOperation = this.current.erase ? 'destination-out' : 'source-over';
        ctx.strokeStyle = this.current.erase ? '#000' : this.current.color;
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        drawPiece(ctx, this.current, pts.length - 1, false);
        ctx.restore();
      }
    });

    const end = (e) => {
      if (e.pointerId !== this.activePointer) return;
      this.activePointer = null;
      if (this.current) {
        this.pushHistory();
        this.objects.push(this.current);
        this.current = null;
        this.renderInk();
        this.onChange();
      } else if (this.erasedThisGesture) {
        this.onChange();
      }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _eraseAt(p) {
    const r = this.eraserSize;
    const ctx = this.inkCtx;
    for (let i = this.objects.length - 1; i >= 0; i--) {
      const o = this.objects[i];
      let hit = false;
      if (o.type === 'stroke' && !o.erase) {
        const pts = o.points;
        if (pts.length === 1) hit = Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) < r + o.width;
        else for (let k = 1; k < pts.length && !hit; k++) hit = distToSegment(p, pts[k - 1], pts[k]) < r + o.width / 2;
      } else if (o.type === 'text') {
        const m = textMetrics(ctx, o);
        hit = p[0] >= o.x - r && p[0] <= o.x + m.w + r && p[1] >= o.y - r && p[1] <= o.y + m.h + r;
      }
      if (hit) {
        if (!this.erasedThisGesture) { this.pushHistory(); this.erasedThisGesture = true; }
        this.objects.splice(i, 1);
        this.renderInk();
      }
    }
  }

  _stamp(p) {
    this.pushHistory();
    const size = TEXT_SIZES.md;
    this.objects.push({ type: 'text', x: p[0] - size * 0.3, y: p[1] - size * 0.6, text: this.stampText, size, color: this.color });
    this.renderInk();
    this.onChange();
  }

  _hitText(p) {
    for (let i = this.objects.length - 1; i >= 0; i--) {
      const o = this.objects[i];
      if (o.type !== 'text') continue;
      const m = textMetrics(this.inkCtx, o);
      if (p[0] >= o.x && p[0] <= o.x + m.w && p[1] >= o.y && p[1] <= o.y + m.h) return i;
    }
    return -1;
  }

  _openTextAt(p) {
    this._commitText();
    let x = p[0], y = p[1], text = '', size = this.textSize, color = this.color;
    const idx = this._hitText(p);
    if (idx >= 0) {
      // 기존 글자 상자를 다시 눌러 수정
      const o = this.objects[idx];
      this.pushHistory();
      this.objects.splice(idx, 1);
      this.renderInk();
      ({ x, y, text, size, color } = o);
      this._editingExisting = true;
    } else {
      y = y - size * 0.6;
      this._editingExisting = false;
    }
    const k = this.cssW / BOARD_W;
    const ta = document.createElement('textarea');
    ta.className = 'cb-text-editor';
    ta.value = text;
    ta.rows = 1;
    Object.assign(ta.style, {
      left: `${x * k}px`, top: `${y * k}px`,
      fontSize: `${size * k}px`, lineHeight: LINE_HEIGHT, color,
      fontFamily: FONT, fontWeight: 600,
    });
    ta.dataset.x = x; ta.dataset.y = y; ta.dataset.size = size;
    const autosize = () => {
      ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight}px`;
      ta.style.width = 'auto'; ta.style.width = `${Math.max(ta.scrollWidth + 8, 60)}px`;
    };
    ta.addEventListener('input', autosize);
    ta.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); this._commitText(); }
      if (ev.key === 'Escape') { ev.preventDefault(); this._cancelText(); }
    });
    ta.addEventListener('blur', () => setTimeout(() => this._commitText(), 0));
    this.container.appendChild(ta);
    this.textEditor = ta;
    autosize();
    ta.focus(); // 바로 포커스해야 첫 글자가 사라지지 않음
    requestAnimationFrame(() => { if (this.textEditor === ta && document.activeElement !== ta) ta.focus(); });
  }

  _commitText() {
    const ta = this.textEditor;
    if (!ta) return;
    this.textEditor = null;
    const text = ta.value.replace(/\s+$/, '');
    if (text) {
      if (!this._editingExisting) this.pushHistory();
      this.objects.push({ type: 'text', x: +ta.dataset.x, y: +ta.dataset.y, text, size: +ta.dataset.size, color: ta.style.color || this.color });
    }
    ta.remove();
    this.renderInk();
    this.onChange();
  }

  _cancelText() {
    if (!this.textEditor) return;
    this.textEditor.remove();
    this.textEditor = null;
    if (this._editingExisting) this.undo();
  }
}

// AI 오류 표시: 빨간 하이라이트 박스 + 밑줄
export function drawErrorMark(ctx, bbox, w, h) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return;
  const [ymin, xmin, ymax, xmax] = bbox.map(Number);
  const x = (xmin / 1000) * w, y = (ymin / 1000) * h;
  const bw = ((xmax - xmin) / 1000) * w, bh = ((ymax - ymin) / 1000) * h;
  const pad = w * 0.006;
  ctx.save();
  ctx.fillStyle = 'rgba(239, 68, 68, 0.12)';
  ctx.strokeStyle = 'rgba(220, 38, 38, 0.95)';
  ctx.lineWidth = Math.max(2, w * 0.003);
  ctx.setLineDash([w * 0.008, w * 0.005]);
  roundRect(ctx, x - pad, y - pad, bw + pad * 2, bh + pad * 2, w * 0.008);
  ctx.fill();
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineWidth = Math.max(3, w * 0.004);
  ctx.beginPath();
  ctx.moveTo(x - pad, y + bh + pad * 1.8);
  ctx.lineTo(x + bw + pad, y + bh + pad * 1.8);
  ctx.stroke();
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}
