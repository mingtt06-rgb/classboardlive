# 클래스 보드 Live

초등 교실용 실시간 인터랙티브 화이트보드입니다. 교사 PC/전자칠판 1대와 학생 크롬북 최대 30대가 같은 보드로 연결됩니다.
정적 HTML + Vanilla JS(ES 모듈) + Supabase + Vercel 구성이고, 빌드 과정이 따로 없습니다.

## 폴더 구조

```
index.html          첫 화면 (교사 / 학생 선택)
teacher.html        교사 대시보드
student.html        학생 화면
css/app.css         보드·툴바·카드 스타일
css/tailwind.css    미리 빌드된 Tailwind (CDN 불필요 → 크롬북이 가벼움)
js/canvas-engine.js 드로잉 엔진 (펜/필압/팜 리젝션/텍스트/지우개/Undo 10회/내보내기)
js/toolbar.js       교사·학생 공용 툴바 (+ 수학 기호 스티커)
js/teacher.js       교사 로직 (출제, 그리드, 출석판, 채점, AI, 골든벨, 방송)
js/student.js       학생 로직 (입장, 복구, 제출/재제출, 피드백 표시)
js/supabase.js      Supabase 연결 + 업로드
js/config.js        Supabase URL / anon 키 (선택)
api/ai-feedback.js  Gemini Vision 첨삭 (Vercel 서버리스, API 키 은닉)
api/config.js       Vercel 환경변수 → 브라우저로 Supabase 공개 설정 전달
supabase/schema.sql 테이블 + RLS + Realtime + Storage 버킷 한 번에 생성
```

## 설치 (약 10분)

### 1. Supabase

1. https://supabase.com 에서 새 프로젝트를 만듭니다. 지역은 Seoul(ap-northeast-2)을 고르세요.
2. **SQL Editor**에 `supabase/schema.sql` 내용을 통째로 붙여넣고 **Run**을 누릅니다. 테이블 3개, Realtime 설정, 공개 Storage 버킷 `classboard`가 한 번에 만들어집니다.
3. **Project Settings → API**에서 `Project URL`과 `anon public` 키를 복사해 둡니다.

### 2. Gemini API 키 (AI 첨삭용)

https://aistudio.google.com/apikey 에서 키를 발급받습니다.

### 3. GitHub → Vercel 배포

1. 이 폴더를 GitHub 저장소에 올립니다.
2. Vercel에서 **Add New → Project**로 저장소를 가져옵니다. Framework는 **Other**로 두고, Build Command는 비워 둡니다.
3. **Settings → Environment Variables**에 아래 값을 넣습니다.

| 이름 | 값 |
|---|---|
| `SUPABASE_URL` | Project URL (예: `https://abcd.supabase.co`) |
| `SUPABASE_ANON_KEY` | anon public 키 |
| `GEMINI_API_KEY` | Gemini 키 |
| `GEMINI_MODEL` | (선택) 기본값 `gemini-3.5-flash`. 다른 모델을 쓰려면 모델 ID를 적습니다 |

4. 배포한 뒤 `https://내주소.vercel.app/teacher.html`에 접속합니다.

> 환경변수 대신 `js/config.js`에 URL과 anon 키를 직접 적어도 됩니다. anon 키는 공개용이라 괜찮지만, **service_role 키는 절대 넣지 마세요.**

### 로컬에서 미리 보기

`js/config.js`에 Supabase 값을 적은 뒤 `npx serve .` 또는 `python -m http.server`로 실행합니다. AI 첨삭(`/api`)은 `npx vercel dev`로 실행할 때만 동작합니다.

## 수업 흐름

1. **교사**: `teacher.html` → 학급 인원(또는 자유 입장)을 정하고 **새 보드 열기**를 누르면 방 번호와 QR이 나옵니다.
2. **학생**: QR을 찍거나 `student.html`에서 방 번호를 입력한 뒤 출석번호와 이름을 넣고 입장합니다.
3. **출제**: **＋ 새 문제 출제**를 누르고 펜이나 글자로 문제를 쓰거나, 이미지를 `Ctrl+V`로 붙여넣거나 파일로 불러온 뒤 **문제 전송**을 누릅니다.
   말로 내는 문제나 그림 퀴즈는 **다음 문제로 초기화**를 누르면 모든 학생 화면이 새 종이로 바뀝니다.
4. **풀이·제출**: 학생 화면에 문제가 배경으로 깔리고, 그 위에 풀이를 써서 **제출하기**를 누릅니다. 교사 그리드에 1등, 2등… 배지가 붙은 카드로 바로 나타납니다.
5. **채점**:
   - 카드에 마우스를 올리면 나오는 **O / △ / AI** 버튼으로 빠르게 채점합니다. 전자칠판에서는 버튼이 항상 보입니다.
   - 카드를 누르면 90% 크기로 확대됩니다. 한 줄 코멘트를 고르고 **통과 O / 다시 풀기 △ / AI 수학 첨삭**을 누를 수 있습니다. 단축키는 `O`, `X`, `←`, `→`, `Esc`입니다.
   - **🤖 AI 일괄 첨삭**: '제출' 상태인 풀이를 3개씩 동시에 첨삭합니다. 틀린 풀이는 자동으로 '다시 풀기'가 되고, 학생 화면의 틀린 줄에 빨간 상자와 힌트가 뜹니다.
6. **재제출**: '다시 풀기'를 받은 학생은 풀이를 고쳐 **다시 제출 (2차)**를 누릅니다. 이전 제출물은 지워지지 않고 확대 화면의 **1차 / 2차(현재)** 탭에 남습니다.

## 기능 체크리스트 (PRD 대비)

| 단계 | 기능 | 상태 |
|---|---|---|
| 1 | 4/6자리 PIN + QR, 학급 인원 로컬 저장 / 자유 입장 | ✅ |
| 1 | 출석번호 + 닉네임 입장, sessionStorage로 새로고침 복구 (작성 중이던 풀이 포함) | ✅ |
| 1 | 펜 6색 × 3굵기, 필압, 텍스트(소·중·대, 다시 눌러 수정), 지우개(획/부분 × 2굵기) | ✅ |
| 1 | 실행 취소 10회, 전체 지우기(확인 팝업) | ✅ |
| 1 | 문제 전송(펜/글자/이미지 붙여넣기 + 선택 글 문제) → 학생 화면 실시간 동기화 | ✅ |
| 1 | 선착순 그리드(스크롤 없이 자동 열 계산, 30명 6×5), 상태 테두리, 90% 확대 | ✅ |
| 1 | 수동 통과/불통과 + 한 줄 코멘트, 재제출 | ✅ |
| 2 | 우측 출석판(Presence 접속 불빛 + 제출 상태 아이콘, 누르면 카드로 이동) | ✅ |
| 2 | 선착순 1·2·3등 배지 | ✅ |
| 2 | 골든벨 모드(공개 전까지 교사 화면 블러) ↔ 개별 풀이 모드 | ✅ |
| 2 | 펜 전용 모드(손 터치 잠금) + 기본 팜 리젝션(펜 직후 0.8초 터치 무시) | ✅ |
| 3 | Gemini Vision 첨삭 → 오류 좌표에 빨간 상자/밑줄 + 힌트 + 자동 재도전 | ✅ |
| 3 | 1차/2차… 제출 이력 탭 | ✅ |
| 제안 | 수학 기호 원클릭 스티커 (+ − × ÷ = ( ) □ < >) | ✅ |
| 제안 | 우수 풀이 방송(모든 학생 화면에 띄우기 / 끄기) | ✅ |

## 알아 두실 점

- **보안 수준**: 로그인 없는 교실용이라 RLS를 anon 전체 허용으로 열어 두었습니다. 방 번호를 아는 사람은 그 방에 들어올 수 있습니다. 학생 실명 대신 닉네임 사용을 권장하며, 학기 말에는 `rooms` 테이블을 지우면 관련 데이터가 함께 삭제됩니다(Storage 이미지는 대시보드에서 따로 지워야 합니다).
- **AI 첨삭 주소 제한**: `/api/ai-feedback`은 우리 Supabase Storage 이미지만 받습니다. 다른 서버 이미지를 가져오는 용도로 악용되지 않습니다.
- **AI 결과**: 손글씨 인식이 틀릴 수 있으므로 교사가 언제든 O/△로 덮어쓸 수 있습니다. 모델이 정답이라고 판단하면 자동으로 '통과' 처리됩니다.
- **스타일 수정**: HTML/JS에 새로운 Tailwind 클래스를 추가했다면 `npx @tailwindcss/cli -i css/tailwind.src.css -o css/tailwind.css --minify`로 CSS를 다시 만드세요.
- **용량**: 제출 이미지는 1600×1000 PNG(보통 30~150KB)입니다. 30명이 20문제를 풀면 약 50~100MB로, Supabase 무료 Storage 1GB 안에 충분히 들어갑니다.
