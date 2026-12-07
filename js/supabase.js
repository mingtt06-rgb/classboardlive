// Supabase 클라이언트 + 공용 데이터 함수
// 설정 우선순위: js/config.js 의 window.CLASSBOARD_CONFIG → Vercel 환경변수(/api/config)
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

export const BUCKET = 'classboard';
let client;

export async function getClient() {
  if (client) return client;
  if (window.__CB_CLIENT__) return (client = window.__CB_CLIENT__); // 테스트용 주입
  let cfg = window.CLASSBOARD_CONFIG || {};
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
    try {
      const r = await fetch('/api/config');
      if (r.ok) cfg = await r.json();
    } catch { /* 로컬 정적 서버에서는 /api 가 없음 */ }
  }
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
    throw new Error('Supabase 설정이 없습니다. js/config.js 또는 Vercel 환경변수를 확인하세요.');
  }
  client = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    realtime: { params: { eventsPerSecond: 20 } },
  });
  return client;
}

/** PNG Blob 업로드 → 공개 URL 반환 */
export async function uploadImage(path, blob) {
  const sb = await getClient();
  const { error } = await sb.storage.from(BUCKET).upload(path, blob, {
    contentType: blob.type || 'image/png',
    cacheControl: '31536000',
    upsert: false,
  });
  if (error) throw error;
  return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

export function randomPin(len = 4) {
  const min = 10 ** (len - 1);
  return String(Math.floor(min + Math.random() * 9 * min));
}

export async function findRoomByPin(pin) {
  const sb = await getClient();
  const { data, error } = await sb.from('rooms').select('*').eq('pin_code', pin).eq('status', 'active').maybeSingle();
  if (error) throw error;
  return data;
}
