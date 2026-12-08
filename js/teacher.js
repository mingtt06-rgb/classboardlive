// =========================================================
// 교사 대시보드 (teacher.html)
// =========================================================
import { getClient, uploadImage, randomPin } from './supabase.js';
import { BoardCanvas, BOARD_W, BOARD_H, loadImage } from './canvas-engine.js';
import { mountToolbar } from './toolbar.js';
import { toast, esc, confirmDialog, STATUS_META } from './ui.js';

const $ = (id) => document.getElementById(id);
const LS_ROOM = 'cb_teacher_room';
const LS_SIZE = 'cb_class_size';
const LS_ENTRY = 'cb_entry';
const COMMENT_CHIPS = ['계산을 다시 확인해 봐요', '풀이 과정을 더 자세히 써 볼까요?', '단위를 빠뜨렸어요', '문제를 다시 천천히 읽어 봐요', '아주 훌륭해요! 👍', '깔끔한 풀이예요!'];

let sb;
let room = null;
const students = new Map(); // id -> student
const subs = new Map(); // id -> submission (현재 문제만)
let online = new Set(); // student_id
const aiBusy = new Set(); // submission id
const cardEls = new Map(); // slotKey -> element
const cardSig = new Map();
let channel;
let renderQueued = false;
let lb = null; // { studentId, attemptIdx }
let qBoard = null, qToolbar = null;

// ================= 시작 =================
(async function init() {
  try { sb = await getClient(); } catch (e) { showSetup(); $('setupMsg').textContent = e.message; return; }
  const savedId = localStorage.getItem(LS_ROOM);
  if (savedId) {
    const { data } = await sb.from('rooms').select('*').eq('id', savedId).maybeSingle();
    if (data && data.status === 'active') {
      const b = $('resumeBtn');
      b.textContent = `이어서 하기 — 방 ${data.pin_code} (${data.current_question_no || 0}번 문제까지 진행)`;
      b.classList.remove('hidden');
      b.onclick = () => enterRoom(data);
    } else localStorage.removeItem(LS_ROOM);
  }
  showSetup();
})();

function showSetup() {
  $('dash').classList.add('hidden');
  $('setup').classList.remove('hidden');
  $('classSize').value = localStorage.getItem(LS_SIZE) || 25;
  const entry = localStorage.getItem(LS_ENTRY) || 'roster';
  document.querySelector(`input[name=entry][value=${entry}]`).checked = true;
  syncEntryUI();
}
function syncEntryUI() {
  const free = document.querySelector('input[name=entry]:checked').value === 'free';
  $('sizeRow').classList.toggle('opacity-40', free);
  $('classSize').disabled = free;
}
document.querySelectorAll('input[name=entry]').forEach((r) => r.addEventListener('change', syncEntryUI));

$('createBtn').addEventListener('click', async () => {
  const free = document.querySelector('input[name=entry]:checked').value === 'free';
  const size = Math.max(1, Math.min(40, parseInt($('classSize').value, 10) || 25));
  localStorage.setItem(LS_SIZE, size);
  localStorage.setItem(LS_ENTRY, free ? 'free' : 'roster');
  const len = parseInt($('pinLen').value, 10);
  $('createBtn').disabled = true;
  try {
    let created = null;
    for (let i = 0; i < 8 && !created; i++) {
      const { data, error } = await sb.from('rooms').insert({ pin_code: randomPin(len), class_size: free ? null : size }).select().single();
      if (!error) created = data;
      else if (error.code !== '23505') throw error; // 23505 = PIN 중복 → 다시 뽑기
    }
    if (!created) throw new Error('방 번호를 만들지 못했어요. 다시 시도해 주세요.');
    enterRoom(created);
    setTimeout(showQR, 300);
  } catch (e) {
    $('setupMsg').textContent = `방 만들기 실패: ${e.message}`;
  } finally { $('createBtn').disabled = false; }
});

// ================= 방 입장 / 데이터 =================
async function enterRoom(r) {
  room = r;
  localStorage.setItem(LS_ROOM, r.id);
  $('setup').classList.add('hidden');
  $('dash').classList.remove('hidden');
  renderTop();
  await loadAll();
  subscribe();
  new ResizeObserver(() => { layoutGrid(); }).observe($('gridWrap'));
}

async function loadAll() {
  const [{ data: st }, { data: sv }] = await Promise.all([
    sb.from('students').select('*').eq('room_id', room.id),
    sb.from('submissions').select('*').eq('room_id', room.id).eq('question_no', room.current_question_no),
  ]);
  students.clear(); (st || []).forEach((s) => students.set(s.id, s));
  subs.clear(); (sv || []).forEach((s) => subs.set(s.id, s));
  scheduleRender();
}

function subscribe() {
  channel?.unsubscribe();
  channel = sb.channel(`room:${room.id}`, { config: { presence: { key: 'teacher' } } })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'submissions', filter: `room_id=eq.${room.id}` }, (p) => {
      const s = p.new;
      if (!s?.id || s.question_no !== room.current_question_no) return;
      const isNew = !subs.has(s.id);
      subs.set(s.id, s);
      scheduleRender();
      if (isNew && p.eventType === 'INSERT') setTimeout(() => flashStudent(s.student_id), 50);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'students', filter: `room_id=eq.${room.id}` }, (p) => {
      if (p.new?.id) { students.set(p.new.id, p.new); scheduleRender(); }
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `id=eq.${room.id}` }, (p) => {
      const qChanged = p.new.current_question_no !== room.current_question_no;
      room = p.new;
      renderTop();
      if (qChanged) loadAll(); else scheduleRender();
    })
    .on('presence', { event: 'sync' }, () => {
      const state = channel.presenceState();
      online = new Set(Object.keys(state).filter((k) => k !== 'teacher'));
      scheduleRender();
    })
    .subscribe((status) => {
      const dot = $('liveDot');
      if (status === 'SUBSCRIBED') {
        dot.textContent = '● 실시간 연결됨'; dot.className = 'text-xs font-bold text-emerald-600';
        channel.track({ role: 'teacher' });
        loadAll(); // 재연결 시 빠진 변경 보충
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        dot.textContent = '● 연결 끊김 (재시도 중)'; dot.className = 'text-xs font-bold text-rose-500';
      }
    });
}

async function updateRoom(patch) {
  const { data, error } = await sb.from('rooms').update(patch).eq('id', room.id).select().single();
  if (error) { toast(`저장 실패: ${error.message}`, 'err'); throw error; }
  const qChanged = data.current_question_no !== room.current_question_no;
  room = data;
  renderTop();
  if (qChanged) { subs.clear(); await loadAll(); } else scheduleRender();
  return data;
}

// ================= 파생 데이터 =================
function attemptsOf(studentId) {
  return [...subs.values()].filter((s) => s.student_id === studentId).sort((a, b) => a.attempt_no - b.attempt_no);
}

function buildSlots() {
  const byNo = new Map();
  for (const s of students.values()) byNo.set(s.attendance_no, s);
  const nos = new Set(byNo.keys());
  if (room.class_size) for (let n = 1; n <= room.class_size; n++) nos.add(n);
  const slots = [...nos].sort((a, b) => a - b).map((no) => {
    const student = byNo.get(no) || null;
    const atts = student ? attemptsOf(student.id) : [];
    const latest = atts[atts.length - 1] || null;
    return {
      key: `no-${no}`, no, student, atts, latest,
      firstAt: atts[0] ? new Date(atts[0].submitted_at).getTime() : Infinity,
      status: latest ? latest.status : 'none',
      online: student ? online.has(student.id) : false,
    };
  });
  // 선착순 순위 (1차 제출 시각 기준)
  const submitted = slots.filter((s) => s.latest).sort((a, b) => a.firstAt - b.firstAt);
  submitted.forEach((s, i) => { s.rank = i + 1; });
  const rest = slots.filter((s) => !s.latest);
  return { ordered: [...submitted, ...rest], byNoOrder: slots };
}

// ================= 렌더 =================
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function render() {
  if (!room) return;
  const { ordered, byNoOrder } = buildSlots();
  renderGrid(ordered);
  renderRoll(byNoOrder);
  if (lb) renderLightbox();
}

function renderTop() {
  $('pinText').textContent = room.pin_code;
  $('qNoText').textContent = room.current_question_no ? `${room.current_question_no}번 문제` : '아직 문제 없음';
  const t = $('qThumb');
  if (room.current_question_image_url) { t.src = room.current_question_image_url; t.classList.remove('hidden'); } else t.classList.add('hidden');
  document.querySelectorAll('#modeSwitch button').forEach((b) => {
    const on = b.dataset.mode === (room.mode || 'individual');
    b.className = `px-3 py-1.5 rounded-xl ${on ? 'md-btn bg-white text-violet-700' : 'text-slate-500'}`;
  });
  const gb = room.mode === 'goldenbell';
  const rv = $('revealBtn');
  rv.classList.toggle('hidden', !gb);
  rv.textContent = room.is_blind_mode ? '정답 일괄 공개' : '다시 가리기';
  rv.className = `${gb ? '' : 'hidden '}md-btn rounded-2xl px-4 py-2 font-black ${room.is_blind_mode ? 'bg-amber-400 hover:bg-amber-500 text-amber-950' : 'bg-slate-200 text-slate-700'}`;
  const bar = $('showcaseBar');
  if (room.showcase_submission_id) {
    const s = subs.get(room.showcase_submission_id);
    const st = s && students.get(s.student_id);
    $('showcaseWho').textContent = st ? `${st.attendance_no}번 ${st.nickname}` : '풀이';
    bar.classList.remove('hidden'); bar.classList.add('flex');
  } else { bar.classList.add('hidden'); bar.classList.remove('flex'); }
}

function bboxHTML(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return '';
  const [y1, x1, y2, x2] = bbox;
  return `<div class="bbox-mark" style="top:${y1 / 10}%;left:${x1 / 10}%;width:${(x2 - x1) / 10}%;height:${(y2 - y1) / 10}%"></div>`;
}

function cardHTML(s, blind) {
  const st = s.student;
  const name = st ? `${s.no}번 ${esc(st.nickname)}` : `${s.no}번 <span class="text-slate-400 font-semibold">미입장</span>`;
  const rank = s.rank ? `<span class="rank ${s.rank <= 3 ? `rank-${s.rank}` : ''}">${s.rank}등</span>` : '';
  const dot = st ? `<span class="dot ${s.online ? 'on' : ''}"></span>` : '';
  const hint = s.latest && aiRetry.has(s.latest.id) && s.latest.status === 'submitted'
    ? `<span class="ai-wait-chip" title="AI 서버가 붐벼서 자동으로 다시 시도하는 중이에요">AI 대기 ${aiRetry.get(s.latest.id).tries}/${AI_MAX_AUTO_RETRY}</span>`
    : s.latest?.feedback_by === 'ai_hint' && s.latest.status === 'submitted' ? '<span class="ai-hint-chip" title="AI가 확신하지 못했어요. 눌러서 확인해 주세요">AI 확인 필요</span>' : '';
  const att = (s.latest && s.latest.attempt_no > 1) || hint ? `<span class="ml-auto flex items-center gap-1">${hint}${s.latest.attempt_no > 1 ? `<span class="text-xs font-black text-slate-400">${s.latest.attempt_no}차</span>` : ''}</span>` : '';
  let body;
  if (!s.latest) {
    body = `<div class="card-empty">${st ? '풀이 중…' : '—'}</div>`;
  } else {
    const l = s.latest;
    const isBlind = blind && l.status === 'submitted';
    body = `<div class="thumb-inner"><img src="${esc(l.image_url)}" alt="" loading="lazy" onload="cbThumb(this)">
      ${isBlind ? '' : bboxHTML(l.status === 'retry' ? l.ai_error_bbox : null)}</div>
      ${isBlind ? '<div class="blind-label">✔ 제출 완료</div>' : ''}
      ${l.status === 'passed' ? '<div class="stamp">O</div>' : ''}
      ${l.status === 'retry' ? '<div class="stamp retry">△</div>' : ''}
      ${!blind ? `<div class="card-actions">
        <button data-act="pass" data-sub="${l.id}" class="md-btn bg-emerald-500" title="통과">O</button>
        <button data-act="retry" data-sub="${l.id}" class="md-btn bg-orange-500" title="다시 풀기">△</button>
        <button data-act="ai" data-sub="${l.id}" class="md-btn bg-violet-600" title="AI 첨삭">AI</button>
      </div>` : ''}`;
    return { head: `${rank}${dot}<span class="truncate">${name}</span>${att}`, thumbCls: isBlind ? 'blinded' : '', body, busy: aiBusy.has(l.id) };
  }
  return { head: `${dot}<span class="truncate">${name}</span>`, thumbCls: '', body, busy: false };
}

// 카드 썸네일: 합성본 왼쪽의 문제 칸은 잘라내고 학생 풀이만 크게 (확대 화면에서는 문제까지 전체 표시)
window.cbThumb = (img) => {
  const inner = img.parentElement;
  const W = img.naturalWidth;
  if (W > BOARD_W) {
    const k = W / BOARD_W;
    inner.style.width = `${k * 100}%`;
    inner.style.marginLeft = `${-(k - 1) * 100}%`;
  }
  const t = img.closest('.card-thumb');
  t?.classList.toggle('is-long', img.offsetHeight > t.clientHeight + 4);
};

function renderGrid(ordered) {
  const grid = $('grid');
  const blind = room.mode === 'goldenbell' && room.is_blind_mode;
  const seen = new Set();
  ordered.forEach((s, idx) => {
    seen.add(s.key);
    let el = cardEls.get(s.key);
    if (!el) {
      el = document.createElement('div');
      el.innerHTML = '<div class="card-head"></div><div class="card-thumb"></div>';
      cardEls.set(s.key, el);
    }
    el.dataset.student = s.student?.id || '';
    el.dataset.no = s.no;
    el.className = `sub-card ${STATUS_META[s.status].cls}${el.classList.contains('focus-ring') ? ' focus-ring' : ''}`;
    const c = cardHTML(s, blind);
    const sig = JSON.stringify([c.head, c.body, c.thumbCls, c.busy]);
    if (cardSig.get(s.key) !== sig) {
      cardSig.set(s.key, sig);
      el.children[0].innerHTML = c.head;
      const thumb = el.children[1];
      thumb.className = `card-thumb ${c.thumbCls} ${c.busy ? 'ai-busy' : ''}`;
      thumb.innerHTML = c.body; // 같은 src 이미지는 브라우저 캐시에서 즉시 다시 그려짐
    }
    if (grid.children[idx] !== el) grid.insertBefore(el, grid.children[idx] || null);
  });
  for (const [k, el] of cardEls) if (!seen.has(k)) { el.remove(); cardEls.delete(k); cardSig.delete(k); }
  layoutGrid();
}

// 카드 수에 맞춰 스크롤 없이 가장 크게 보이는 열 수를 계산
function layoutGrid() {
  const wrap = $('gridWrap');
  const n = $('grid').children.length || 1;
  const W = wrap.clientWidth, H = wrap.clientHeight;
  const gap = 12, head = 30, border = 6;
  let best = null;
  for (let cols = 1; cols <= Math.min(n, 10); cols++) {
    const rows = Math.ceil(n / cols);
    const cw = (W - gap * (cols - 1)) / cols;
    const ch = (cw - border) * (BOARD_H / BOARD_W) + head + border;
    if (rows * ch + gap * (rows - 1) <= H && (!best || cw > best.cw)) best = { cols, cw };
  }
  const cols = best ? best.cols : Math.min(n, 6);
  $('grid').style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  if (best) {
    // 가로가 남으면 가운데 정렬되도록 폭 제한
    const maxW = best.cw * cols + gap * (cols - 1);
    $('grid').style.maxWidth = `${Math.floor(maxW)}px`;
    $('grid').style.margin = '0 auto';
  } else { $('grid').style.maxWidth = ''; }
}

function renderRoll(slots) {
  const roll = $('roll');
  roll.innerHTML = slots.map((s) => {
    const meta = STATUS_META[s.status];
    return `<div class="roll-row" data-no="${s.no}" title="${meta.label}">
      <span class="dot ${s.online ? 'on' : ''}"></span>
      <b class="w-6 text-right text-slate-500">${s.no}</b>
      <span class="truncate ${s.student ? '' : 'text-slate-300'}">${s.student ? esc(s.student.nickname) : '미입장'}</span>
      <span class="st-icon ${meta.cls}">${s.latest && s.latest.attempt_no > 1 && s.status !== 'passed' ? s.latest.attempt_no : meta.icon}</span>
    </div>`;
  }).join('');
  const joined = slots.filter((s) => s.student).length;
  const on = slots.filter((s) => s.online).length;
  const sub = slots.filter((s) => s.latest).length;
  const pass = slots.filter((s) => s.status === 'passed').length;
  const total = room.class_size || joined;
  $('rollSummary').innerHTML = `접속 <b class="text-emerald-600">${on}</b>/${total} · 제출 <b class="text-blue-600">${sub}</b> · 통과 <b class="text-green-600">${pass}</b>`;
}

function flashStudent(studentId, focus = false) {
  const el = [...cardEls.values()].find((e) => e.dataset.student === studentId);
  if (!el) return;
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  if (focus) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    cardEls.forEach((e) => e.classList.remove('focus-ring'));
    el.classList.add('focus-ring');
    setTimeout(() => el.classList.remove('focus-ring'), 2500);
  }
}

$('roll').addEventListener('click', (e) => {
  const row = e.target.closest('.roll-row');
  if (!row) return;
  const el = cardEls.get(`no-${row.dataset.no}`);
  if (el?.dataset.student) flashStudent(el.dataset.student, true);
  else if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
});

// ================= 그리드 클릭 =================
$('grid').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (btn) {
    e.stopPropagation();
    const s = subs.get(btn.dataset.sub);
    if (!s) return;
    if (btn.dataset.act === 'pass') grade(s, 'passed', null);
    if (btn.dataset.act === 'retry') grade(s, 'retry', null);
    if (btn.dataset.act === 'ai') runAI(s);
    return;
  }
  const card = e.target.closest('.sub-card');
  if (card?.dataset.student && attemptsOf(card.dataset.student).length) openLightbox(card.dataset.student);
});

// ================= 채점 =================
// by: 'teacher' | 'ai' (학생에게 바로 전달) | 'ai_hint' (AI 확신이 낮아 교사 확인 대기, 학생에게는 안 보임)
async function grade(sub, status, text, by = 'teacher', bbox, aiDetail) {
  const patch = { status, feedback_text: text || null, feedback_by: by, reviewed_at: new Date().toISOString() };
  if (by === 'ai' || by === 'ai_hint') patch.ai_error_bbox = bbox || null;
  else if (status === 'passed') patch.ai_error_bbox = null;
  if (aiDetail) patch.ai_detail = aiDetail;
  subs.set(sub.id, { ...sub, ...patch });
  scheduleRender();
  let { error } = await sb.from('submissions').update(patch).eq('id', sub.id);
  if (error && aiDetail && /ai_detail/.test(error.message || '')) {
    // 스키마 업데이트 전(ai_detail 칼럼 없음)이어도 채점은 저장되도록
    delete patch.ai_detail;
    ({ error } = await sb.from('submissions').update(patch).eq('id', sub.id));
  }
  if (error) { subs.set(sub.id, sub); scheduleRender(); toast(`채점 저장 실패: ${error.message}`, 'err'); }
}

// AI 가 준 상자 안에 실제 글씨(어두운 픽셀)가 있는지 확인. 빈 곳을 가리키면 상자를 버림
async function bboxHasInk(imageUrl, bbox) {
  try {
    const img = await loadImage(imageUrl);
    const W = img.naturalWidth, H = img.naturalHeight;
    const qW = Math.max(0, W - BOARD_W); // 왼쪽 문제 칸
    const [y1, x1, y2, x2] = bbox;
    const sx = Math.max(qW, Math.floor((x1 / 1000) * W)), ex = Math.min(W, Math.ceil((x2 / 1000) * W));
    const sy = Math.max(0, Math.floor((y1 / 1000) * H)), ey = Math.min(H, Math.ceil((y2 / 1000) * H));
    if (ex - sx < 4 || ey - sy < 4) return false; // 문제 칸만 가리키거나 너무 작음
    const c = document.createElement('canvas');
    c.width = ex - sx; c.height = ey - sy;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, sx, sy, c.width, c.height, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let ink = 0;
    for (let i = 0; i < d.length; i += 16) if (d[i] + d[i + 1] + d[i + 2] < 540) ink++; // 4픽셀마다 표본
    return ink >= 12;
  } catch { return false; }
}

const AI_CONFIDENCE_MIN = 0.6;
// Gemini 가 붐빌 때(503) 자동 재시도: 20초 → 40초 → 60초 뒤
const aiRetry = new Map(); // submission id -> { tries, timer }
const AI_RETRY_MS = window.CB_AI_RETRY_MS || 20000;
const AI_MAX_AUTO_RETRY = 3;

function scheduleAIRetry(sub) {
  const r = aiRetry.get(sub.id) || { tries: 0 };
  if (r.tries >= AI_MAX_AUTO_RETRY) {
    aiRetry.delete(sub.id); scheduleRender();
    toast(`${students.get(sub.student_id)?.attendance_no ?? ''}번: AI 서버가 계속 붐벼요. 직접 채점하거나 잠시 뒤 다시 눌러 주세요.`, 'err', 5000);
    return;
  }
  r.tries += 1;
  clearTimeout(r.timer);
  r.timer = setTimeout(() => {
    const cur = subs.get(sub.id);
    // 그사이 선생님이 직접 채점했거나 학생이 다시 냈으면 재시도하지 않음
    if (!cur || cur.status !== 'submitted' || cur.feedback_by) { aiRetry.delete(sub.id); scheduleRender(); return; }
    runAI(cur, true);
  }, AI_RETRY_MS * r.tries);
  aiRetry.set(sub.id, r);
  scheduleRender();
}

async function runAI(sub, isAutoRetry = false) {
  if (aiBusy.has(sub.id)) return;
  if (!isAutoRetry) { clearTimeout(aiRetry.get(sub.id)?.timer); aiRetry.delete(sub.id); }
  aiBusy.add(sub.id);
  scheduleRender();
  try {
    const r = await fetch('/api/ai-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image_url: sub.image_url,
        question_image_url: room.current_question_image_url || null, // 고해상도 문제 원본 (손글씨 문제 인식 향상)
        question_text: room.current_question_text || '',
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 503 && j.code === 'overloaded') {
      const first = !aiRetry.has(sub.id);
      scheduleAIRetry(sub);
      if (first && aiRetry.has(sub.id)) toast('AI 서버가 붐벼서 잠시 뒤 자동으로 다시 시도할게요. (직접 채점해도 돼요)', 'warn', 4000);
      return;
    }
    if (!r.ok) throw new Error(j.error || `서버 오류 ${r.status}`);
    aiRetry.delete(sub.id);
    const latest = subs.get(sub.id) || sub;
    let bbox = j.error_bbox;
    if (bbox && !(await bboxHasInk(sub.image_url, bbox))) bbox = null;
    const detail = {
      verdict: j.verdict, confidence: j.confidence, problem: j.problem,
      correct_answer: j.correct_answer, student_work: j.student_work, error_step: j.error_step, model: j.model,
    };
    if (j.verdict === 'correct' && j.confidence >= AI_CONFIDENCE_MIN) {
      await grade(latest, 'passed', j.feedback_text, 'ai', null, detail);
    } else if (j.confidence < AI_CONFIDENCE_MIN) {
      // 확신이 낮으면 자동 채점하지 않고 교사 확인 대기 (카드에 'AI 확인 필요' 표시)
      await grade(latest, 'submitted', j.feedback_text, 'ai_hint', bbox, detail);
      toast(`${students.get(sub.student_id)?.attendance_no ?? ''}번: AI가 확신하지 못해 선생님 확인이 필요해요.`, 'warn', 3500);
    } else {
      await grade(latest, 'retry', j.feedback_text, 'ai', bbox, detail);
    }
    return j;
  } catch (e) {
    toast(`AI 첨삭 실패: ${e.message}`, 'err', 4000);
  } finally {
    aiBusy.delete(sub.id);
    scheduleRender();
  }
}

$('aiAllBtn').addEventListener('click', async () => {
  const { ordered } = buildSlots();
  const targets = ordered.filter((s) => s.latest?.status === 'submitted' && s.latest.feedback_by !== 'ai_hint' && !aiRetry.has(s.latest.id)).map((s) => s.latest);
  if (!targets.length) { toast('AI가 첨삭할 새 제출물이 없어요.', 'info'); return; }
  if (!(await confirmDialog(`${targets.length}명의 풀이를 AI가 첨삭할까요?`, '틀린 풀이는 자동으로 "다시 풀기"가 되고 학생 화면에 빨간 표시가 나타나요.', 'AI 첨삭 시작'))) return;
  const btn = $('aiAllBtn');
  btn.disabled = true;
  let done = 0;
  const queue = [...targets];
  const worker = async () => {
    while (queue.length) {
      const s = queue.shift();
      await runAI(s);
      btn.textContent = `🤖 첨삭 중 ${++done}/${targets.length}`;
    }
  };
  await Promise.all([worker(), worker()]); // 동시 2건: 한꺼번에 몰리면 AI 서버가 더 거절함
  btn.disabled = false;
  btn.textContent = '🤖 AI 일괄 첨삭';
  toast('AI 일괄 첨삭을 마쳤어요.', 'ok');
});

// ================= 라이트박스 =================
function openLightbox(studentId) {
  const atts = attemptsOf(studentId);
  lb = { studentId, attemptIdx: atts.length - 1 };
  $('lbComment').value = '';
  $('lightbox').classList.remove('hidden');
  renderLightbox();
  requestAnimationFrame(fitLightboxImage);
}
function closeLightbox() { lb = null; $('lightbox').classList.add('hidden'); }

// 이미지 비율대로 화면에 맞추되, 길게 쓴 풀이는 가로를 넓게 쓰고 세로 스크롤
function fitLightboxImage() {
  const img = $('lbImg');
  const area = $('lbImgArea');
  const aw = area.clientWidth - 24, ah = area.clientHeight - 12;
  const ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 1.6;
  let w = Math.min(aw, ah * ratio);
  if (w < aw * 0.7) w = aw; // 세로로 긴 풀이 → 가로 꽉 채우고 스크롤
  $('lbImgBox').style.width = `${Math.floor(w)}px`;
}
$('lbImg').addEventListener('load', fitLightboxImage);
window.addEventListener('resize', () => { if (lb) fitLightboxImage(); if (qBoard) fitQBoard(); });

function renderLightbox() {
  const st = students.get(lb.studentId);
  const atts = attemptsOf(lb.studentId);
  if (!st || !atts.length) { closeLightbox(); return; }
  if (lb.attemptIdx >= atts.length || lb.attemptIdx < 0) lb.attemptIdx = atts.length - 1;
  const cur = atts[lb.attemptIdx];
  const latest = atts[atts.length - 1];
  const isLatest = cur.id === latest.id;

  $('lbName').textContent = `${st.attendance_no}번 ${st.nickname}`;
  $('lbTabs').innerHTML = atts.map((a, i) => `<button data-i="${i}" class="md-btn px-3 py-1.5 rounded-xl font-bold text-sm ${i === lb.attemptIdx ? 'bg-slate-900 text-white' : 'bg-white text-slate-600'}">
      ${a.attempt_no}차${a.id === latest.id ? ' (현재)' : ''} <span class="${a.status === 'passed' ? 'text-green-500' : a.status === 'retry' ? 'text-orange-500' : 'text-blue-500'}">${STATUS_META[a.status].icon}</span></button>`).join('');
  if ($('lbImg').getAttribute('src') !== cur.image_url) { $('lbImg').src = cur.image_url; $('lbImgArea').scrollTop = 0; }
  $('lbMarks').innerHTML = bboxHTML(cur.ai_error_bbox);
  const meta = STATUS_META[cur.status];
  const pill = { submitted: 'bg-blue-100 text-blue-700', passed: 'bg-green-100 text-green-700', retry: 'bg-orange-100 text-orange-700' }[cur.status];
  $('lbStatus').className = `md-chip rounded-xl px-3 py-1 font-black ${pill}`;
  $('lbStatus').textContent = `${meta.label}${aiBusy.has(cur.id) ? ' · AI 분석 중…' : ''}`;
  const when = new Date(cur.submitted_at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const d = cur.ai_detail;
  const VERDICT = { correct: '정답', incorrect: '오답', empty: '풀이 없음', unreadable: '읽기 어려움' };
  const aiBox = d && (cur.feedback_by === 'ai' || cur.feedback_by === 'ai_hint') ? `
    <div class="ai-read mt-2">
      <div class="font-bold text-slate-600 mb-1">AI가 읽은 내용 <span class="text-slate-400 font-normal">· ${VERDICT[d.verdict] || ''} · 확신 ${Math.round((d.confidence || 0) * 100)}%</span></div>
      <div><span class="k">문제</span>${esc(d.problem || '-')}</div>
      <div><span class="k">정답</span>${esc(d.correct_answer || '-')}</div>
      <div><span class="k">풀이</span>${esc(d.student_work || '(없음)')}</div>
      ${d.error_step ? `<div><span class="k">틀린 곳</span>${esc(d.error_step)}</div>` : ''}
      <div class="text-[11px] text-slate-400 mt-1">AI가 문제를 잘못 읽었다면 직접 채점해 주세요.</div>
    </div>` : '';
  const who = cur.feedback_by === 'ai_hint' ? '🤖 (학생에게 아직 안 보냄) ' : cur.feedback_by === 'ai' ? '🤖 ' : '🧑‍🏫 ';
  $('lbFeedback').innerHTML = `<div class="text-xs text-slate-400 mb-1">${when} 제출${isLatest ? '' : ' · 이전 제출 (보기 전용)'}</div>` +
    (cur.feedback_text ? `<div>${who}${esc(cur.feedback_text)}</div>` : '<div class="text-slate-400">아직 피드백이 없어요</div>') + aiBox;
  // AI 확인 대기 중이면 AI 힌트를 코멘트 칸에 미리 넣어 두기 (교사가 [다시 풀기]만 누르면 전달)
  if (cur.feedback_by === 'ai_hint' && isLatest && !$('lbComment').value) $('lbComment').value = cur.feedback_text || '';
  ['lbPass', 'lbRetry', 'lbAI'].forEach((id) => { $(id).disabled = !isLatest || aiBusy.has(cur.id); $(id).classList.toggle('opacity-40', $(id).disabled); });
  const showing = room.showcase_submission_id === cur.id;
  $('lbShowcase').textContent = showing ? '📺 방송 끄기' : '📺 학급 전체에 이 풀이 보여주기';
}

$('lbChips').innerHTML = COMMENT_CHIPS.map((c) => `<button class="md-btn px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-sm font-semibold">${esc(c)}</button>`).join('');
$('lbChips').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) $('lbComment').value = b.textContent; });
$('lbTabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { lb.attemptIdx = +b.dataset.i; renderLightbox(); } });
$('lbClose').addEventListener('click', closeLightbox);
$('lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') closeLightbox(); });

function lbLatest() { const a = attemptsOf(lb.studentId); return a[a.length - 1]; }
$('lbPass').addEventListener('click', () => { grade(lbLatest(), 'passed', $('lbComment').value.trim()); $('lbComment').value = ''; });
$('lbRetry').addEventListener('click', () => {
  const l = lbLatest();
  // AI 확인 대기 건을 교사가 승인하면 AI 표시 상자도 함께 학생에게 전달
  if (l.feedback_by === 'ai_hint') grade(l, 'retry', $('lbComment').value.trim(), 'ai', l.ai_error_bbox, l.ai_detail);
  else grade(l, 'retry', $('lbComment').value.trim());
  $('lbComment').value = '';
});
$('lbAI').addEventListener('click', () => runAI(lbLatest()));
$('lbShowcase').addEventListener('click', async () => {
  const atts = attemptsOf(lb.studentId);
  const cur = atts[lb.attemptIdx];
  await updateRoom({ showcase_submission_id: room.showcase_submission_id === cur.id ? null : cur.id });
  if (room.showcase_submission_id) toast('모든 학생 화면에 이 풀이를 띄웠어요.', 'ok');
});
$('stopShowcaseBtn').addEventListener('click', () => updateRoom({ showcase_submission_id: null }));

function moveLightbox(dir) {
  const { ordered } = buildSlots();
  const list = ordered.filter((s) => s.latest);
  const i = list.findIndex((s) => s.student.id === lb.studentId);
  const next = list[(i + dir + list.length) % list.length];
  if (next) openLightbox(next.student.id);
}
$('lbPrev').addEventListener('click', () => moveLightbox(-1));
$('lbNext').addEventListener('click', () => moveLightbox(1));

document.addEventListener('keydown', (e) => {
  if (!lb || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
  if (e.key === 'Escape') closeLightbox();
  if (e.key === 'ArrowLeft') moveLightbox(-1);
  if (e.key === 'ArrowRight') moveLightbox(1);
  if (e.key === 'o' || e.key === 'O') $('lbPass').click();
  if (e.key === 'x' || e.key === 'X') $('lbRetry').click();
});

// ================= 문제 출제 =================
function fitQBoard() {
  const maxH = window.innerHeight * 0.92 - 230;
  const w = Math.min($('qBoardFit').parentElement.clientWidth - 32, maxH * (BOARD_W / BOARD_H));
  $('qBoardFit').style.width = `${Math.floor(w)}px`;
}

$('newQBtn').addEventListener('click', () => {
  $('qModalNo').textContent = room.current_question_no + 1;
  $('qModal').classList.remove('hidden');
  fitQBoard();
  if (!qBoard) {
    qBoard = new BoardCanvas($('qBoard'));
    qToolbar = mountToolbar($('qToolbar'), qBoard, { symbols: true });
  }
  qBoard.resize();
});
$('qCancelBtn').addEventListener('click', () => $('qModal').classList.add('hidden'));

async function setQuestionImage(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const url = URL.createObjectURL(file);
  try { await qBoard.setBackground(await loadImage(url)); toast('이미지를 배경으로 넣었어요. 그 위에 펜으로 더 쓸 수 있어요.', 'ok'); }
  catch { toast('이미지를 열 수 없어요.', 'err'); }
}
$('qImageFile').addEventListener('change', (e) => { setQuestionImage(e.target.files[0]); e.target.value = ''; });
$('qBgClearBtn').addEventListener('click', () => qBoard.setBackground(null));
document.addEventListener('paste', (e) => {
  if ($('qModal').classList.contains('hidden')) return;
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
  if (item) { e.preventDefault(); setQuestionImage(item.getAsFile()); }
});

$('qSendBtn').addEventListener('click', async () => {
  qBoard._commitText();
  const text = $('qTextInput').value.trim();
  if (qBoard.isEmpty() && !qBoard.bgImage && !text) { toast('문제를 쓰거나 이미지를 넣어 주세요.', 'warn'); return; }
  const btn = $('qSendBtn');
  btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> 전송 중';
  try {
    const no = room.current_question_no + 1;
    let url = null;
    if (!qBoard.isEmpty() || qBoard.bgImage) {
      const blob = await qBoard.exportBlob();
      url = await uploadImage(`q/${room.id}/q${no}_${Date.now()}.png`, blob);
    }
    await updateRoom({
      current_question_no: no,
      current_question_image_url: url,
      current_question_text: text || null,
      is_blind_mode: room.mode === 'goldenbell',
      showcase_submission_id: null,
    });
    $('qModal').classList.add('hidden');
    qBoard.reset(); await qBoard.setBackground(null); $('qTextInput').value = ''; qToolbar.refresh();
    toast(`${no}번 문제를 보냈어요!`, 'ok');
  } catch (e) {
    toast(`문제 전송 실패: ${e.message}`, 'err', 4000);
  } finally {
    btn.disabled = false; btn.textContent = '문제 전송 ▶';
  }
});

$('resetQBtn').addEventListener('click', async () => {
  const no = room.current_question_no + 1;
  if (!(await confirmDialog(`빈 화면으로 ${no}번 문제를 시작할까요?`, '모든 학생 화면이 깨끗한 새 종이로 바뀌어요. (말로 내는 문제·그림 퀴즈용)', '초기화'))) return;
  await updateRoom({ current_question_no: no, current_question_image_url: null, current_question_text: null, is_blind_mode: room.mode === 'goldenbell', showcase_submission_id: null });
  toast(`${no}번 문제 시작!`, 'ok');
});

// ================= 모드 / 공개 =================
$('modeSwitch').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b || b.dataset.mode === room.mode) return;
  const gb = b.dataset.mode === 'goldenbell';
  updateRoom({ mode: b.dataset.mode, is_blind_mode: gb });
  toast(gb ? '골든벨 모드: [정답 일괄 공개] 전까지 풀이가 가려져요.' : '개별 풀이 모드: 제출 즉시 화면에 보여요.', 'info');
});
$('revealBtn').addEventListener('click', () => updateRoom({ is_blind_mode: !room.is_blind_mode }));

// ================= QR / 종료 =================
function showQR() {
  const url = new URL(`student.html?pin=${room.pin_code}`, location.href).href;
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(url); qr.make();
    $('qrBox').innerHTML = qr.createSvgTag({ cellSize: 8, margin: 2 });
  } catch { $('qrBox').textContent = 'QR 라이브러리를 불러오지 못했어요.'; }
  $('qrPin').textContent = room.pin_code;
  $('qrUrl').textContent = url;
  $('qrModal').classList.remove('hidden');
}
$('pinBtn').addEventListener('click', showQR);

$('closeRoomBtn').addEventListener('click', async () => {
  if (!(await confirmDialog('수업을 끝낼까요?', '학생 화면에 "수업 종료"가 표시되고 이 방 번호로 더는 들어올 수 없어요. 제출 기록은 남아요.', '수업 끝내기'))) return;
  await updateRoom({ status: 'closed', showcase_submission_id: null });
  channel?.unsubscribe();
  localStorage.removeItem(LS_ROOM);
  location.reload();
});
