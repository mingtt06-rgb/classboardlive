-- =========================================================
-- 클래스 보드 Live — Supabase 스키마
-- Supabase 대시보드 > SQL Editor 에 통째로 붙여넣고 Run 하세요.
-- (여러 번 실행해도 안전하도록 작성되어 있습니다)
-- =========================================================

-- 1. 수업 방 (Rooms)
create table if not exists rooms (
  id uuid primary key default gen_random_uuid(),
  pin_code varchar(6) not null,                    -- 진행 중(active)인 방끼리만 겹치지 않으면 됨 (아래 부분 인덱스)
  status varchar(20) default 'active',            -- active, closed
  class_size int,                                  -- null = 자유 입장
  mode varchar(20) default 'individual',           -- individual(개별 풀이) | goldenbell(골든벨)
  current_question_no int default 0,               -- 0 = 아직 문제 없음
  current_question_text text,
  current_question_image_url text,
  is_blind_mode boolean default false,             -- 골든벨 가림 모드 (true = 교사 화면에서 블러)
  showcase_submission_id uuid,                     -- 우수 풀이 방송 중인 제출물
  created_at timestamptz default now()
);

-- 2. 참여 학생 (Students)
create table if not exists students (
  id uuid primary key default gen_random_uuid(),
  room_id uuid references rooms(id) on delete cascade,
  attendance_no int not null,
  nickname varchar(30) not null,
  is_online boolean default true,
  last_seen_at timestamptz default now(),
  unique(room_id, attendance_no)
);

-- 3. 제출 내역 (Submissions — 재제출 버전 누적)
create table if not exists submissions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid references rooms(id) on delete cascade,
  student_id uuid references students(id) on delete cascade,
  question_no int not null,
  attempt_no int default 1,                        -- 1차, 2차, 3차...
  image_url text not null,                         -- Supabase Storage 공개 URL
  status varchar(20) default 'submitted',          -- submitted | passed | retry
  feedback_text text,                              -- 교사 또는 AI 피드백
  feedback_by varchar(10),                         -- teacher | ai | ai_hint(AI 확신 낮음, 교사 확인 대기)
  ai_error_bbox jsonb,                             -- [ymin, xmin, ymax, xmax] (0~1000)
  submitted_at timestamptz default now(),
  reviewed_at timestamptz,
  unique(student_id, question_no, attempt_no)
);

-- 기존 PRD 스키마로 이미 만든 경우를 위한 보강
alter table rooms add column if not exists class_size int;
alter table rooms add column if not exists mode varchar(20) default 'individual';
alter table rooms add column if not exists showcase_submission_id uuid;
alter table submissions add column if not exists feedback_by varchar(10);
alter table submissions add column if not exists reviewed_at timestamptz;
alter table submissions add column if not exists strokes jsonb;     -- 학생 필기 데이터 (다른 기기에서 재도전 시 복구)
alter table submissions add column if not exists ai_detail jsonb;   -- AI가 읽은 문제/정답/풀이/확신도 (교사 확인용)

-- PIN 은 진행 중인 방끼리만 유일하면 됨 → 끝난 수업의 번호는 재사용 가능
alter table rooms drop constraint if exists rooms_pin_code_key;
create unique index if not exists rooms_active_pin_uniq on rooms(pin_code) where status = 'active';

create index if not exists idx_submissions_room_q on submissions(room_id, question_no);
create index if not exists idx_students_room on students(room_id);

-- ---------------------------------------------------------
-- RLS: 로그인 없는 교실용이므로 anon 키에 읽기/쓰기 허용.
-- 방 PIN을 아는 사람만 해당 방 데이터를 찾을 수 있는 구조입니다.
-- ---------------------------------------------------------
alter table rooms enable row level security;
alter table students enable row level security;
alter table submissions enable row level security;

drop policy if exists "rooms_all" on rooms;
create policy "rooms_all" on rooms for all to anon, authenticated using (true) with check (true);
drop policy if exists "students_all" on students;
create policy "students_all" on students for all to anon, authenticated using (true) with check (true);
drop policy if exists "submissions_all" on submissions;
create policy "submissions_all" on submissions for all to anon, authenticated using (true) with check (true);

-- ---------------------------------------------------------
-- Realtime (Postgres Changes) 활성화
-- ---------------------------------------------------------
do $$
begin
  begin alter publication supabase_realtime add table rooms; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table students; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table submissions; exception when duplicate_object then null; end;
end $$;

-- ---------------------------------------------------------
-- Storage: 공개 버킷 'classboard' (문제 이미지 + 학생 풀이 이미지)
-- ---------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('classboard', 'classboard', true)
on conflict (id) do update set public = true;

drop policy if exists "classboard_read" on storage.objects;
create policy "classboard_read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'classboard');
drop policy if exists "classboard_insert" on storage.objects;
create policy "classboard_insert" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'classboard');
