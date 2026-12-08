// =========================================================
// 학생 화면 (student.html)
// =========================================================
import { getClient, uploadImage, findRoomByPin } from './supabase.js';
import { BoardCanvas, BOARD_W, loadImage } from './canvas-engine.js';
import { mountToolbar } from './toolbar.js';
import { toast, esc, confirmDialog } from './ui.js';

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'cb_student';
const PEN_ONLY_KEY = 'cb_pen_only';
const FOLD_KEY = 'cb_q_folded';

let sb;
let session = null; // { roomId, pin, studentId, attendanceNo, nickname }
let room = null;
let mySub = null; // 현재 문제의 내 최신 제출
let board, toolbar, channel;
let joinRoom = null;
let submitting = false;
let qImage = null; // 현재 문제 그림 (제출 합성용)

// ---------------- 시작 ----------------
(async function init() {
  try { sb = await getClient(); } catch (e) { showJoin(); $('joinMsg').textContent = e.message; return; }

  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
  if (saved) {
    const { data: r } = await sb.from('rooms').select('*').eq('id', saved.roomId).maybeSingle();
    const { data: st } = await sb.from('students').select('id').eq('id', saved.studentId).maybeSingle();
    if (r && r.status === 'active' && st) { session = saved; room = r; return enterMain(); }
    sessionStorage.removeItem(SESSION_KEY);
  }
  showJoin();
  const urlPin = new URLSearchParams(location.search).get('pin');
  if (urlPin) { $('pinInput').value = urlPin; checkPin(); }
})();

// ---------------- 입장 ----------------
function showJoin() {
  hideAll();
  $('join').classList.remove('hidden');
  $('pinInput').focus();
}
function hideAll() { ['join', 'main', 'ended'].forEach((id) => $(id).classList.add('hidden')); }

$('pinInput').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/\D/g, '');
  if (joinRoom && e.target.value !== joinRoom.pin_code) { joinRoom = null; $('whoBox').classList.add('hidden'); $('joinBtn').textContent = '다음'; }
});

async function checkPin() {
  const pin = $('pinInput').value.trim();
  $('joinMsg').textContent = '';
  if (pin.length < 4) { $('joinMsg').textContent = '방 번호 4~6자리를 입력하세요.'; return; }
  const r = await findRoomByPin(pin).catch(() => null);
  if (!r) { $('joinMsg').textContent = '그런 방이 없어요. 번호를 다시 확인해 주세요.'; return; }
  joinRoom = r;
  const { data: taken } = await sb.from('students').select('attendance_no,nickname').eq('room_id', r.id);
  const takenMap = new Map((taken || []).map((s) => [s.attendance_no, s.nickname]));
  if (r.class_size) {
    $('noSelect').innerHTML = '<option value="">번호를 고르세요</option>' +
      Array.from({ length: r.class_size }, (_, i) => i + 1)
        .map((n) => `<option value="${n}">${n}번${takenMap.has(n) ? ` (입장: ${esc(takenMap.get(n))})` : ''}</option>`).join('');
    $('noSelect').classList.remove('hidden'); $('noInput').classList.add('hidden');
  } else {
    $('noInput').classList.remove('hidden'); $('noSelect').classList.add('hidden');
  }
  $('whoBox').classList.remove('hidden');
  $('joinBtn').textContent = '입장하기';
}

$('joinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!joinRoom) return checkPin();
  const no = parseInt(joinRoom.class_size ? $('noSelect').value : $('noInput').value, 10);
  const name = $('nameInput').value.trim();
  if (!no || no < 1) { $('joinMsg').textContent = '출석번호를 골라 주세요.'; return; }
  if (!name) { $('joinMsg').textContent = '이름을 입력해 주세요.'; return; }
  $('joinBtn').disabled = true;
  try {
    const { data: exist } = await sb.from('students').select('*').eq('room_id', joinRoom.id).eq('attendance_no', no).maybeSingle();
    let student = exist;
    if (exist) {
      if (exist.nickname !== name) {
        const ok = await confirmDialog(`${no}번은 이미 '${exist.nickname}'(으)로 들어와 있어요.`, '본인이 맞으면 이어서 들어가요. 아니면 번호를 다시 확인하세요.', '내가 맞아요', '번호 다시 고르기');
        if (!ok) return;
        await sb.from('students').update({ nickname: name }).eq('id', exist.id);
      }
    } else {
      const { data, error } = await sb.from('students').insert({ room_id: joinRoom.id, attendance_no: no, nickname: name }).select().single();
      if (error) throw error;
      student = data;
    }
    session = { roomId: joinRoom.id, pin: joinRoom.pin_code, studentId: student.id, attendanceNo: no, nickname: name };
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    room = joinRoom;
    enterMain();
  } catch (err) {
    $('joinMsg').textContent = `입장 실패: ${err.message}`;
  } finally {
    $('joinBtn').disabled = false;
  }
});

// ---------------- 수업 화면 ----------------
async function enterMain() {
  hideAll();
  $('main').classList.remove('hidden');
  $('hdrPin').textContent = session.pin;
  $('hdrMe').textContent = `${session.attendanceNo}번 ${session.nickname}`;

  board = new BoardCanvas($('board'), { onChange: saveDraft, height: initialHeight() });
  toolbar = mountToolbar($('toolbar'), board, { symbols: true });
  setPenOnly(localStorage.getItem(PEN_ONLY_KEY) === '1');

  sb.from('students').update({ is_online: true, last_seen_at: new Date().toISOString() }).eq('id', session.studentId).then(() => {});
  subscribe();
  await applyRoom(room, true);
}

// 처음 풀이 칸은 보이는 영역을 꽉 채우는 높이 (스크롤 없이 시작)
function initialHeight() {
  const el = $('boardScroll');
  const w = (el.clientWidth || 1000) - 12, h = (el.clientHeight || 600) - ($('extendBtn').offsetHeight || 56) - 36; // 아랫칸 늘리기 버튼 + 여백까지 한 화면에
  return Math.round(Math.max(600, Math.min(2000, BOARD_W * (h / w))));
}
// 한 번 늘릴 때마다 보이는 화면의 약 2/3 만큼
function extendStep() {
  const el = $('boardScroll');
  return Math.round(BOARD_W * ((el.clientHeight * 0.66) / el.clientWidth));
}

function subscribe() {
  channel = sb.channel(`room:${session.roomId}`, { config: { presence: { key: session.studentId } } })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'rooms', filter: `id=eq.${session.roomId}` },
      (p) => applyRoom(p.new, false))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'submissions', filter: `student_id=eq.${session.studentId}` },
      (p) => {
        const s = p.new;
        if (!s || s.question_no !== room.current_question_no) return;
        if (!mySub || s.attempt_no >= mySub.attempt_no) applyStatus(s, true);
      })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'students', filter: `id=eq.${session.studentId}` },
      () => { toast('선생님이 입장 정보를 지웠어요. 다시 들어와 주세요.', 'warn'); leave(); })
    .subscribe(async (status) => {
      if (status === 'SUBSCRIBED') {
        await channel.track({ student_id: session.studentId, attendance_no: session.attendanceNo, nickname: session.nickname, at: Date.now() });
      }
    });
}

async function applyRoom(r, first) {
  const prev = room;
  room = r;
  if (r.status === 'closed') { sessionStorage.removeItem(SESSION_KEY); channel?.unsubscribe(); hideAll(); $('ended').classList.remove('hidden'); return; }

  // 우수 풀이 방송
  if (first || prev.showcase_submission_id !== r.showcase_submission_id) showcase(r.showcase_submission_id);

  const questionChanged = first || prev.current_question_no !== r.current_question_no ||
    prev.current_question_image_url !== r.current_question_image_url || prev.current_question_text !== r.current_question_text;
  if (!questionChanged) return;

  const isNewNo = first || prev.current_question_no !== r.current_question_no;
  if (isNewNo) {
    board.reset();
    mySub = null;
    $('boardScroll').scrollTop = 0;
    if (!first && r.current_question_no > 0) toast(`${r.current_question_no}번 문제가 도착했어요!`, 'info');
  }
  $('qLabel').textContent = r.current_question_no > 0 ? `${r.current_question_no}번 문제` : '대기 중';
  $('qText').textContent = r.current_question_text || '';
  $('qText').classList.toggle('hidden', !r.current_question_text);

  await showQuestionImage(r.current_question_image_url);

  if (r.current_question_no === 0) {
    board.setLocked(true, '선생님이 문제를 내면<br>여기에 나타나요 😊');
    setPill('대기 중', 'bg-white text-slate-500');
    $('submitBtn').disabled = true;
    return;
  }
  if (isNewNo) {
    const draft = sessionStorage.getItem(draftKey());
    board.setHeight(initialHeight());
    if (draft) board.load(draft);
    const { data } = await sb.from('submissions').select('*')
      .eq('student_id', session.studentId).eq('question_no', r.current_question_no)
      .order('attempt_no', { ascending: false }).limit(1);
    // 이 탭에 작성 중이던 풀이가 없으면(다른 기기·탭에서 다시 입장) 마지막 제출 풀이를 불러와 이어서 고치기
    if (!draft && data?.[0]?.strokes) { board.load(data[0].strokes); saveDraft(); }
    applyStatus(data?.[0] || null, false);
  }
  toolbar.refresh();
}

function draftKey() { return `cb_draft_${session.roomId}_${room.current_question_no}`; }
function saveDraft() {
  if (!room || room.current_question_no === 0) return;
  try { sessionStorage.setItem(draftKey(), board.serialize()); } catch { /* 용량 초과 무시 */ }
}

function setPill(text, cls) {
  const el = $('statusPill');
  el.className = `md-chip rounded-2xl px-3 py-2 font-black text-sm ${cls}`;
  el.textContent = text;
}

function applyStatus(sub, live) {
  const prevStatus = mySub?.status;
  mySub = sub;
  const fb = $('feedback');
  fb.classList.add('hidden');
  board.setMarks([]);

  if (!sub) {
    board.setLocked(false);
    setPill('푸는 중 ✏️', 'bg-white text-sky-700');
    $('submitBtn').disabled = false;
    $('submitBtn').textContent = '제출하기';
    return;
  }
  if (sub.status === 'submitted') {
    board.setLocked(true, `${sub.attempt_no > 1 ? `${sub.attempt_no}차 ` : ''}제출 완료! 📮<br><span style="font-size:17px;color:#64748b">선생님이 확인하고 있어요</span>`);
    setPill(`제출 완료 (${sub.attempt_no}차)`, 'bg-blue-500 text-white');
    $('submitBtn').disabled = true;
    $('submitBtn').textContent = '제출함';
  } else if (sub.status === 'passed') {
    board.setLocked(true, '통과! 🎉');
    setPill('통과 O', 'bg-emerald-500 text-white');
    $('submitBtn').disabled = true;
    $('submitBtn').textContent = '통과';
    if (sub.feedback_text) showFeedback(sub, 'ok');
    if (live && prevStatus !== 'passed') toast('통과했어요! 🎉', 'ok', 3500);
  } else if (sub.status === 'retry') {
    board.setLocked(false);
    showFeedback(sub, 'retry', false);
    showMarks(sub).then((shown) => { if (shown) showFeedback(sub, 'retry', true); });
    setPill('다시 도전 △', 'bg-orange-500 text-white');
    $('submitBtn').disabled = false;
    $('submitBtn').textContent = `다시 제출 (${sub.attempt_no + 1}차)`;
    if (live && prevStatus !== 'retry') toast('선생님 피드백이 도착했어요. 고쳐서 다시 내 볼까요?', 'warn', 4000);
  }
}

// AI 오류 좌표(제출 합성본 기준 0~1000) → 내 풀이 칸 좌표로 변환해 빨간 상자 표시
// 표시했으면 true. 상자 안에 내 글씨가 없으면(빈 곳) 표시하지 않음
async function showMarks(sub) {
  if (!sub?.ai_error_bbox) return false;
  try {
    const img = await loadImage(sub.image_url);
    const [ymin, xmin, ymax, xmax] = sub.ai_error_bbox.map(Number);
    const W = img.naturalWidth, H = img.naturalHeight;
    const qW = Math.max(0, W - BOARD_W); // 합성본 왼쪽 문제 칸 너비 (문제 그림이 없으면 0)
    let x1 = (xmin / 1000) * W - qW, x2 = (xmax / 1000) * W - qW;
    const y1 = (ymin / 1000) * H, y2 = (ymax / 1000) * H;
    if (x2 <= 0) return false; // 문제 쪽을 가리킨 경우는 표시하지 않음
    x1 = Math.max(0, x1);
    if (mySub?.id !== sub.id) return false;
    const rect = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    if (!inkInRect(rect)) return false;
    board.setMarks([rect]);
    // 빨간 상자가 화면 밖(늘린 아랫칸)에 있으면 그 위치로 스크롤
    const sc = $('boardScroll');
    const k = $('board').clientWidth / BOARD_W;
    const top = y1 * k - 80, bottom = y2 * k + 40;
    if (top < sc.scrollTop || bottom > sc.scrollTop + sc.clientHeight) sc.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    return true;
  } catch { return false; /* 표시 실패 시 글 피드백만 */ }
}

function inkInRect(r, pad = 12) {
  const inR = (x, y) => x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad;
  return board.objects.some((o) => (o.type === 'stroke' && !o.erase && o.points.some((p) => inR(p[0], p[1])))
    || (o.type === 'text' && inR(o.x, o.y)));
}

function showFeedback(sub, kind, withMark = false) {
  const fb = $('feedback');
  const who = sub.feedback_by === 'ai' ? '🤖 AI 선생님' : '🧑‍🏫 선생님';
  const text = sub.feedback_text || (kind === 'retry' ? '한 번 더 풀어 볼까요?' : '');
  if (!text) return;
  fb.className = `rounded-2xl px-4 py-3 text-lg font-bold flex items-start gap-3 cb-pop ${kind === 'ok' ? 'md-chip bg-emerald-50 text-emerald-800' : 'md-chip bg-orange-50 text-orange-900'}`;
  fb.innerHTML = `<span class="shrink-0">${who}</span><span>${esc(text)}${withMark && kind === 'retry' ? ' <span class="text-rose-600">(빨간 상자를 확인해 보세요)</span>' : ''}</span>`;
}

// ---------------- 제출 ----------------
$('submitBtn').addEventListener('click', async () => {
  if (submitting || !room || room.current_question_no === 0) return;
  board._commitText?.();
  if (board.isEmpty()) { toast('풀이를 먼저 써 주세요!', 'warn'); return; }
  submitting = true;
  const btn = $('submitBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  const qno = room.current_question_no;
  const attempt = (mySub?.attempt_no || 0) + 1;
  try {
    const blob = await board.exportComposite(qImage);
    const path = `sub/${session.roomId}/q${qno}/${session.attendanceNo}_${session.studentId.slice(0, 8)}_a${attempt}_${Date.now()}.png`;
    const url = await uploadImage(path, blob);
    const row = { room_id: session.roomId, student_id: session.studentId, question_no: qno, attempt_no: attempt, image_url: url };
    // 획 데이터도 함께 저장 → 다른 기기·탭에서 다시 들어와도 풀이를 이어서 고칠 수 있음
    let { data, error } = await sb.from('submissions').insert({ ...row, strokes: JSON.parse(board.serialize()) }).select().single();
    if (error && /strokes/.test(error.message || '')) ({ data, error } = await sb.from('submissions').insert(row).select().single()); // 스키마 업데이트 전
    if (error) throw error;
    applyStatus(data, false);
    toast('제출했어요! 📮', 'ok');
  } catch (err) {
    toast(`제출 실패: ${err.message}`, 'err', 4000);
    btn.disabled = false;
    btn.textContent = attempt > 1 ? `다시 제출 (${attempt}차)` : '제출하기';
  } finally {
    submitting = false;
  }
});

// ---------------- 왼쪽 문제 칸 ----------------
async function showQuestionImage(url) {
  qImage = null;
  const has = !!url;
  $('qImg').src = url || '';
  if (has) {
    try { qImage = await loadImage(url); }
    catch { toast('문제 그림을 불러오지 못했어요. 새로고침 해 보세요.', 'err'); }
  }
  applyFold(has);
}
function applyFold(has = !!$('qImg').getAttribute('src')) {
  const folded = localStorage.getItem(FOLD_KEY) === '1';
  $('qPanel').classList.toggle('hidden', !has || folded);
  $('qUnfoldBtn').classList.toggle('hidden', !has || !folded);
}
$('qFoldBtn').addEventListener('click', () => { localStorage.setItem(FOLD_KEY, '1'); applyFold(); });
$('qUnfoldBtn').addEventListener('click', () => { localStorage.setItem(FOLD_KEY, '0'); applyFold(); });
const openZoom = () => { $('qZoomImg').src = $('qImg').src; $('qZoom').classList.remove('hidden'); };
$('qZoomBtn').addEventListener('click', openZoom);
$('qImg').addEventListener('click', openZoom);
$('qZoom').addEventListener('click', () => $('qZoom').classList.add('hidden'));

// ---------------- 아랫칸 늘리기 ----------------
$('extendBtn').addEventListener('click', () => {
  if (board.locked) { toast('지금은 고칠 수 없어요.', 'warn'); return; }
  const sc = $('boardScroll');
  const before = sc.scrollHeight;
  if (!board.extend(extendStep())) { toast('더 이상 늘릴 수 없어요. 이제 정리해서 제출해 볼까요?', 'warn'); return; }
  requestAnimationFrame(() => sc.scrollTo({ top: sc.scrollTop + (sc.scrollHeight - before), behavior: 'smooth' }));
});

// ---------------- 펜 전용 모드 ----------------
function setPenOnly(on) {
  board.setPenOnly(on);
  localStorage.setItem(PEN_ONLY_KEY, on ? '1' : '0');
  const b = $('penOnlyBtn');
  b.textContent = on ? '🖊️ 펜 전용 켬' : '✋ 펜 전용 끔';
  b.className = `md-btn rounded-2xl px-3 py-2 font-bold text-sm ${on ? 'bg-violet-600 text-white' : 'bg-white'}`;
}
$('penOnlyBtn').addEventListener('click', () => setPenOnly(!board.penOnly));

// ---------------- 우수 풀이 방송 ----------------
async function showcase(subId) {
  const el = $('showcase');
  if (!subId) { el.classList.add('hidden'); return; }
  const { data: s } = await sb.from('submissions').select('image_url, student_id').eq('id', subId).maybeSingle();
  if (!s) return;
  const { data: st } = await sb.from('students').select('attendance_no,nickname').eq('id', s.student_id).maybeSingle();
  $('showcaseImg').src = s.image_url;
  $('showcaseName').textContent = st ? `${st.attendance_no}번 ${st.nickname}` : '친구';
  el.classList.remove('hidden');
}

// ---------------- 나가기 ----------------
async function leave() {
  sessionStorage.removeItem(SESSION_KEY);
  try { await channel?.untrack(); await channel?.unsubscribe(); } catch { /* 무시 */ }
  location.href = 'student.html';
}
$('leaveBtn').addEventListener('click', async () => {
  if (await confirmDialog('방에서 나갈까요?', '같은 번호·이름으로 다시 들어오면 이어서 할 수 있어요.', '나가기')) leave();
});

window.addEventListener('pagehide', () => {
  if (session) sb?.from('students').update({ is_online: false, last_seen_at: new Date().toISOString() }).eq('id', session.studentId).then(() => {});
});
