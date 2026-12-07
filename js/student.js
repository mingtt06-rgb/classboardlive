// =========================================================
// 학생 화면 (student.html)
// =========================================================
import { getClient, uploadImage, findRoomByPin } from './supabase.js';
import { BoardCanvas, BOARD_W, BOARD_H } from './canvas-engine.js';
import { mountToolbar } from './toolbar.js';
import { toast, esc, confirmDialog } from './ui.js';

const $ = (id) => document.getElementById(id);
const SESSION_KEY = 'cb_student';
const PEN_ONLY_KEY = 'cb_pen_only';

let sb;
let session = null; // { roomId, pin, studentId, attendanceNo, nickname }
let room = null;
let mySub = null; // 현재 문제의 내 최신 제출
let board, toolbar, channel;
let joinRoom = null;
let submitting = false;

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

  board = new BoardCanvas($('board'), { onChange: saveDraft });
  toolbar = mountToolbar($('toolbar'), board, { symbols: true });
  setPenOnly(localStorage.getItem(PEN_ONLY_KEY) === '1');
  fitBoard();
  new ResizeObserver(fitBoard).observe($('boardArea'));

  sb.from('students').update({ is_online: true, last_seen_at: new Date().toISOString() }).eq('id', session.studentId).then(() => {});
  subscribe();
  await applyRoom(room, true);
}

function fitBoard() {
  const area = $('boardArea').getBoundingClientRect();
  const w = Math.min(area.width, area.height * (BOARD_W / BOARD_H));
  $('boardFit').style.width = `${Math.floor(w)}px`;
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
    if (!first && r.current_question_no > 0) toast(`${r.current_question_no}번 문제가 도착했어요!`, 'info');
  }
  $('qLabel').textContent = r.current_question_no > 0 ? `${r.current_question_no}번 문제` : '대기 중';
  $('qText').textContent = r.current_question_text || '';
  $('qText').classList.toggle('hidden', !r.current_question_text);

  try { await board.setBackground(r.current_question_image_url || null); }
  catch { toast('문제 그림을 불러오지 못했어요. 새로고침 해 보세요.', 'err'); }

  if (r.current_question_no === 0) {
    board.setLocked(true, '선생님이 문제를 내면<br>여기에 나타나요 😊');
    setPill('대기 중', 'bg-white text-slate-500');
    $('submitBtn').disabled = true;
    return;
  }
  if (isNewNo) {
    const draft = sessionStorage.getItem(draftKey());
    if (draft) board.load(draft);
    const { data } = await sb.from('submissions').select('*')
      .eq('student_id', session.studentId).eq('question_no', r.current_question_no)
      .order('attempt_no', { ascending: false }).limit(1);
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
  el.className = `rounded-2xl px-3 py-2 font-black text-sm shadow-sm ${cls}`;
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
    board.setMarks(sub.ai_error_bbox ? [sub.ai_error_bbox] : []);
    setPill('다시 도전 △', 'bg-orange-500 text-white');
    $('submitBtn').disabled = false;
    $('submitBtn').textContent = `다시 제출 (${sub.attempt_no + 1}차)`;
    showFeedback(sub, 'retry');
    if (live && prevStatus !== 'retry') toast('선생님 피드백이 도착했어요. 고쳐서 다시 내 볼까요?', 'warn', 4000);
  }
}

function showFeedback(sub, kind) {
  const fb = $('feedback');
  const who = sub.feedback_by === 'ai' ? '🤖 AI 선생님' : '🧑‍🏫 선생님';
  const text = sub.feedback_text || (kind === 'retry' ? '한 번 더 풀어 볼까요?' : '');
  if (!text) return;
  fb.className = `rounded-2xl px-4 py-3 text-lg font-bold flex items-start gap-3 cb-pop ${kind === 'ok' ? 'bg-emerald-50 text-emerald-800 border-2 border-emerald-200' : 'bg-orange-50 text-orange-900 border-2 border-orange-200'}`;
  fb.innerHTML = `<span class="shrink-0">${who}</span><span>${esc(text)}${sub.ai_error_bbox && kind === 'retry' ? ' <span class="text-rose-600">(빨간 상자를 확인해 보세요)</span>' : ''}</span>`;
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
    const blob = await board.exportBlob();
    const path = `sub/${session.roomId}/q${qno}/${session.attendanceNo}_${session.studentId.slice(0, 8)}_a${attempt}_${Date.now()}.png`;
    const url = await uploadImage(path, blob);
    const { data, error } = await sb.from('submissions').insert({
      room_id: session.roomId, student_id: session.studentId, question_no: qno, attempt_no: attempt, image_url: url,
    }).select().single();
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

// ---------------- 펜 전용 모드 ----------------
function setPenOnly(on) {
  board.setPenOnly(on);
  localStorage.setItem(PEN_ONLY_KEY, on ? '1' : '0');
  const b = $('penOnlyBtn');
  b.textContent = on ? '🖊️ 펜 전용 켬' : '✋ 펜 전용 끔';
  b.className = `rounded-2xl px-3 py-2 font-bold text-sm shadow-sm ${on ? 'bg-violet-600 text-white' : 'bg-white'}`;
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
