// Vercel Serverless Function: POST /api/ai-feedback
// 학생 풀이 이미지(문제 + 풀이 합성본)를 Gemini Vision 으로 검증하고
// { is_correct, error_bbox, feedback_text } 를 돌려줍니다. API 키는 서버에만 있습니다.
//
// 필요한 환경변수: GEMINI_API_KEY, SUPABASE_URL
// 선택 환경변수:  GEMINI_MODEL (기본 gemini-3.5-flash)

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';

const SYSTEM_PROMPT = `너는 한국 초등학교 수학 선생님을 돕는 채점 도우미야.
이미지 한 장에 두 칸이 있어. 왼쪽 좁은 칸(회색 세로줄 왼쪽)은 선생님이 낸 문제이고,
오른쪽 넓은 칸은 학생이 펜이나 키보드로 쓴 풀이야. 풀이는 위에서 아래로 길게 이어질 수 있어.
(왼쪽 문제 칸이 없으면 이미지 전체가 학생 풀이이고, 문제는 아래 글로 주어져.)

할 일:
1. 문제를 정확히 읽고 스스로 정답을 구한다.
2. 학생의 풀이를 위에서 아래로 한 줄씩 따라가며 검증한다 (계산 실수, 받아올림/받아내림, 단위, 부호, 식 세우기 오류 등).
3. 최종 답이 맞고 풀이 과정에도 틀린 곳이 없으면 is_correct=true, error_bbox=null.
4. 틀렸다면 is_correct=false 로 하고, "처음으로" 잘못된 수식/줄을 감싸는 상자를 error_bbox 로 준다.
   상자는 반드시 오른쪽 학생 풀이 칸 안에서 골라야 한다 (왼쪽 문제 칸을 가리키지 말 것).
   좌표는 이미지 전체 기준 [ymin, xmin, ymax, xmax], 0~1000 정수로 정규화한다.
   학생이 아무것도 쓰지 않았거나 답만 없으면 답을 써야 할 빈 곳 근처를 가리켜도 된다.
5. feedback_text 는 초등학생 눈높이의 다정한 존댓말 힌트 1~2문장. 정답 숫자를 직접 알려주지 말고,
   어디를 다시 보면 되는지만 알려 준다. 예) "두 번째 줄에서 받아올림한 1을 더하는 것을 깜빡했어요! 다시 계산해 볼까요?"
   정답이면 구체적으로 칭찬한다. 예) "받아올림까지 꼼꼼하게 잘 계산했어요! 👍"
6. 글씨를 도저히 읽을 수 없으면 is_correct=false, error_bbox=null, feedback_text 에 또박또박 다시 써 달라고 부탁한다.`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    is_correct: { type: 'BOOLEAN' },
    error_bbox: { type: 'ARRAY', items: { type: 'INTEGER' }, nullable: true },
    feedback_text: { type: 'STRING' },
  },
  required: ['is_correct', 'feedback_text'],
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'GEMINI_API_KEY 환경변수가 없습니다.' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const { image_url, question_text } = body || {};
  if (!image_url) return res.status(400).json({ error: 'image_url 이 필요합니다.' });

  // 남의 서버 이미지를 대신 가져오는 프록시로 악용되지 않도록 우리 Supabase 주소만 허용
  const allowed = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  if (!allowed || !image_url.startsWith(`${allowed}/storage/v1/object/public/`)) {
    return res.status(400).json({ error: '허용되지 않은 이미지 주소입니다.' });
  }

  try {
    const imgRes = await fetch(image_url);
    if (!imgRes.ok) throw new Error(`이미지를 불러오지 못했습니다 (${imgRes.status})`);
    const mime = imgRes.headers.get('content-type') || 'image/png';
    const b64 = Buffer.from(await imgRes.arrayBuffer()).toString('base64');

    const userText = question_text
      ? `선생님이 글로 덧붙인 문제: "${String(question_text).slice(0, 500)}"\n이미지 속 학생 풀이를 검증해 줘.`
      : '이미지 속 문제와 학생 풀이를 검증해 줘.';

    const gRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mime, data: b64 } }, { text: userText }] }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
            responseSchema: RESPONSE_SCHEMA,
          },
        }),
      },
    );
    const gJson = await gRes.json();
    if (!gRes.ok) throw new Error(gJson?.error?.message || `Gemini 오류 (${gRes.status})`);

    const text = gJson?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '{}';
    const parsed = JSON.parse(text);

    let bbox = Array.isArray(parsed.error_bbox) && parsed.error_bbox.length === 4
      ? parsed.error_bbox.map((n) => Math.max(0, Math.min(1000, Math.round(Number(n) || 0))))
      : null;
    if (bbox && (bbox[2] <= bbox[0] || bbox[3] <= bbox[1])) bbox = null;
    if (parsed.is_correct) bbox = null;

    return res.status(200).json({
      is_correct: !!parsed.is_correct,
      error_bbox: bbox,
      feedback_text: String(parsed.feedback_text || '').slice(0, 300) || (parsed.is_correct ? '잘했어요!' : '풀이를 다시 확인해 볼까요?'),
      model: MODEL,
    });
  } catch (err) {
    return res.status(502).json({ error: err.message || 'AI 첨삭 실패' });
  }
}
