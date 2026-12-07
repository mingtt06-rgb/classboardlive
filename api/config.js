// GET /api/config — 브라우저에 공개해도 되는 Supabase URL/anon 키만 전달
// (Vercel 환경변수 SUPABASE_URL, SUPABASE_ANON_KEY 를 사용. js/config.js 를 비워 둔 채 배포할 때 쓰임)
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.status(200).json({
    SUPABASE_URL: process.env.SUPABASE_URL || '',
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY || '',
  });
}
