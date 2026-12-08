// Vercel Serverless Function: POST /api/ai-feedback
// 학생 제출 이미지(왼쪽 문제 축소본 + 오른쪽 풀이)와 문제 원본 이미지를 Gemini Vision 으로 검증합니다.
// 환각을 줄이기 위해 "먼저 읽은 그대로 옮겨 적기 → 그다음 판단" 순서로 JSON 을 받습니다.
// API 키는 서버에만 있습니다.
//
// 필요한 환경변수: GEMINI_API_KEY, SUPABASE_URL
// 선택 환경변수:  GEMINI_MODEL (기본 gemini-3.5-flash)
//                 GEMINI_FALLBACK_MODELS (쉼표 구분, 기본 "gemini-3.6-flash,gemini-3.5-flash-lite")
//
// Gemini 는 사용량이 몰리면 503 "high demand / overloaded" 를 돌려줍니다(일시적).
// → 같은 모델로 잠깐 기다렸다 다시 시도하고, 그래도 안 되면 다른 모델로 넘어갑니다.

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const FALLBACKS = (process.env.GEMINI_FALLBACK_MODELS ?? 'gemini-3.6-flash,gemini-3.5-flash-lite')
  .split(',').map((m) => m.trim()).filter((m) => m && m !== MODEL);
const RETRYABLE = new Set([429, 500, 503, 504]);
const TOTAL_BUDGET_MS = 50_000;  // vercel.json maxDuration(60초) 안에서 끝나도록
const CALL_TIMEOUT_MS = 25_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class OverloadedError extends Error {}

/** 여러 모델 × 재시도. 성공하면 { json, model } */
async function callGemini(key, payload) {
  const started = Date.now();
  let lastMsg = '';
  for (const model of [MODEL, ...FALLBACKS]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const left = TOTAL_BUDGET_MS - (Date.now() - started);
      if (left < 3000) throw new OverloadedError(lastMsg || 'AI 응답 시간이 초과됐어요.');
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Math.min(CALL_TIMEOUT_MS, left));
      let res, json;
      try {
        res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify(payload),
          signal: ctrl.signal,
        });
        json = await res.json().catch(() => ({}));
      } catch (e) {
        lastMsg = e.name === 'AbortError' ? `${model} 응답 시간 초과` : e.message;
        clearTimeout(timer);
        continue; // 시간 초과·네트워크 오류 → 재시도
      }
      clearTimeout(timer);
      if (res.ok) return { json, model };
      lastMsg = json?.error?.message || `Gemini 오류 (${res.status})`;
      if (res.status === 404 || res.status === 400 && /model/i.test(lastMsg)) break; // 없는 모델 → 다음 모델
      if (!RETRYABLE.has(res.status)) throw new Error(lastMsg);                   // 키 오류 등은 바로 실패
      if (attempt === 0) await sleep(1200 + Math.random() * 800);                 // 잠깐 기다렸다 같은 모델 재시도
    }
  }
  throw new OverloadedError(lastMsg);
}

const SYSTEM_PROMPT = `너는 한국 초등학교 수학 선생님을 돕는 신중한 채점 도우미야.
추측하지 말고, 이미지에 실제로 보이는 것만 근거로 판단해.

입력:
- [문제 원본] 선생님이 낸 문제 이미지(손글씨일 수 있음). 없을 수도 있음.
- [학생 제출본] 한 장의 이미지. 왼쪽 좁은 칸(회색 세로줄 왼쪽)은 문제를 작게 줄인 것이고,
  오른쪽 넓은 칸이 학생 풀이야. 왼쪽 칸이 없으면 이미지 전체가 학생 풀이야.
- 선생님이 글로 적은 문제가 있으면 함께 줌.

반드시 아래 순서로 생각하고 JSON 칸을 채워:
1. problem: 문제를 보이는 그대로 옮겨 적는다. 연산 기호(+, −, ×, ÷)와 소수점, 분수를 특히 정확히.
   세로셈이면 "33.7 × 4.8" 처럼 한 줄 식으로 적는다.
2. correct_answer: 그 문제의 정답을 직접 계산한다.
3. student_work: 오른쪽 학생 풀이 칸에 쓰인 내용을 위에서 아래로 줄마다 그대로 옮겨 적는다 (줄은 " / " 로 구분).
   아무것도 없으면 빈 문자열.
4. verdict:
   - "empty": 풀이 칸에 아무것도 없거나 의미 있는 글씨가 없음
   - "unreadable": 글씨가 있지만 읽을 수 없음
   - "correct": 최종 답이 정답과 같고 과정에 틀린 곳이 없음
   - "incorrect": 위가 아니면
5. error_step: incorrect 일 때 student_work 중 "처음으로" 틀린 줄을 그대로 적는다. 아니면 빈 문자열.
6. error_bbox: incorrect 일 때만, [학생 제출본] 이미지 전체 기준으로 error_step 글씨를 꼭 맞게 감싸는
   [ymin, xmin, ymax, xmax] (0~1000 정수). 반드시 오른쪽 풀이 칸 안, 실제 글씨가 있는 곳이어야 한다.
   위치가 확실하지 않으면 null.
7. feedback_text: 초등학생에게 하는 다정한 존댓말 힌트 1~2문장.
   - problem 과 student_work 에 실제로 있는 연산·숫자만 언급한다. 문제에 없는 연산(예: 곱셈 문제에서 '합', '더하기')을 말하지 마라.
   - 정답 숫자는 알려주지 말고, 어느 단계를 다시 보면 되는지만 알려 준다.
   - correct 면 무엇을 잘했는지 구체적으로 칭찬한다.
   - empty 면 풀이를 써 달라고, unreadable 이면 또박또박 크게 써 달라고 부탁한다.
8. confidence: 문제와 풀이를 제대로 읽었다고 확신하는 정도 0~1.`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    problem: { type: 'STRING' },
    correct_answer: { type: 'STRING' },
    student_work: { type: 'STRING' },
    verdict: { type: 'STRING', enum: ['correct', 'incorrect', 'empty', 'unreadable'] },
    error_step: { type: 'STRING' },
    error_bbox: { type: 'ARRAY', items: { type: 'INTEGER' }, nullable: true },
    feedback_text: { type: 'STRING' },
    confidence: { type: 'NUMBER' },
  },
  required: ['problem', 'correct_answer', 'student_work', 'verdict', 'feedback_text', 'confidence'],
  propertyOrdering: ['problem', 'correct_answer', 'student_work', 'verdict', 'error_step', 'error_bbox', 'feedback_text', 'confidence'],
};

async function fetchImagePart(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`이미지를 불러오지 못했습니다 (${r.status})`);
  const mime = r.headers.get('content-type') || 'image/png';
  return { inline_data: { mime_type: mime, data: Buffer.from(await r.arrayBuffer()).toString('base64') } };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'GEMINI_API_KEY 환경변수가 없습니다.' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const { image_url, question_image_url, question_text } = body || {};
  if (!image_url) return res.status(400).json({ error: 'image_url 이 필요합니다.' });

  // 남의 서버 이미지를 대신 가져오는 프록시로 악용되지 않도록 우리 Supabase 주소만 허용
  const allowed = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const ok = (u) => !!allowed && typeof u === 'string' && u.startsWith(`${allowed}/storage/v1/object/public/`);
  if (!ok(image_url) || (question_image_url && !ok(question_image_url))) {
    return res.status(400).json({ error: '허용되지 않은 이미지 주소입니다.' });
  }

  try {
    const parts = [];
    if (question_image_url) {
      parts.push({ text: '[문제 원본] (고해상도):' }, await fetchImagePart(question_image_url));
    }
    if (question_text) parts.push({ text: `선생님이 글로 적은 문제: "${String(question_text).slice(0, 500)}"` });
    parts.push({ text: '[학생 제출본] (error_bbox 는 이 이미지 기준):' }, await fetchImagePart(image_url));
    parts.push({ text: '순서대로 옮겨 적은 뒤 판단해서 JSON 으로 답해 줘.' });

    const { json: gJson, model: usedModel } = await callGemini(key, {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
      },
    });

    const text = gJson?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '{}';
    const p = JSON.parse(text);
    const verdict = ['correct', 'incorrect', 'empty', 'unreadable'].includes(p.verdict) ? p.verdict : 'unreadable';

    let bbox = Array.isArray(p.error_bbox) && p.error_bbox.length === 4
      ? p.error_bbox.map((n) => Math.max(0, Math.min(1000, Math.round(Number(n) || 0))))
      : null;
    if (bbox && (bbox[2] <= bbox[0] || bbox[3] <= bbox[1])) bbox = null;
    if (verdict !== 'incorrect' || !String(p.error_step || '').trim()) bbox = null; // 틀린 줄을 못 짚었으면 상자도 없음

    const fallback = { correct: '잘했어요!', incorrect: '풀이를 한 단계씩 다시 확인해 볼까요?', empty: '풀이 과정을 써서 다시 내 볼까요?', unreadable: '글씨를 조금 더 크고 또박또박 써 줄래요?' };
    return res.status(200).json({
      verdict,
      is_correct: verdict === 'correct',
      error_bbox: bbox,
      feedback_text: String(p.feedback_text || '').slice(0, 300) || fallback[verdict],
      confidence: Math.max(0, Math.min(1, Number(p.confidence) || 0)),
      problem: String(p.problem || '').slice(0, 200),
      correct_answer: String(p.correct_answer || '').slice(0, 100),
      student_work: String(p.student_work || '').slice(0, 400),
      error_step: String(p.error_step || '').slice(0, 120),
      model: usedModel,
    });
  } catch (err) {
    if (err instanceof OverloadedError) {
      return res.status(503).json({ code: 'overloaded', error: 'AI 서버가 지금 붐벼요. 잠시 후 자동으로 다시 시도할게요.', detail: err.message });
    }
    return res.status(502).json({ error: err.message || 'AI 첨삭 실패' });
  }
}
