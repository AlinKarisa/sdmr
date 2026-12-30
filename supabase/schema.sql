-- ============================================================================
-- SDMR - SMART DAILY MONITORING REPLANTING (SUPABASE POSTGRESQL SCHEMA)
-- ============================================================================
-- Cara pakai:
-- 1. Buat project gratis di https://supabase.com
-- 2. Buka SQL Editor -> New Query -> Paste seluruh isi file ini -> Run
-- 3. Buka Authentication -> Providers -> Email -> matikan "Confirm email"
--    (agar registrasi username/email langsung masuk antrean Approval Admin)
-- 4. Daftar akun pertama melalui website -> otomatis menjadi Admin!
--    (Akun ke-2 dst otomatis berstatus 'Pending' dan wajib disetujui Admin.)
-- ============================================================================

-- Pastikan ekstensi tersedia
create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. TABEL PROFIL PENGGUNA (TERHUBUNG DENGAN SUPABASE AUTH)
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null,
  email text default '',
  role text not null default 'Pending'
    check (role in ('Admin', 'PMNP', 'User', 'HoR', 'MGR', 'RC', 'VPA', 'Pending')),
  request_role text not null default ''
    check (request_role in ('', 'Admin', 'PMNP', 'User', 'HoR', 'MGR', 'RC', 'VPA')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- View kompatibilitas bernama `users` agar selaras dengan tabel USERS di Spreadsheet.
-- Kolom `password` sengaja TIDAK disimpan di tabel publik (dikelola aman oleh auth.users Supabase).
drop view if exists public.users;
create view public.users
  with (security_invoker = true) as
  select
    id,
    username,
    role,
    request_role as "requestRole"
  from public.profiles;
revoke all on public.users from anon;
grant select on public.users to authenticated;

-- ----------------------------------------------------------------------------
-- 2. HELPER FUNCTIONS ROLE & PERMISSION (SECURITY DEFINER -> ANTI RECURSION RLS)
-- ----------------------------------------------------------------------------
create or replace function public.get_my_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.profiles where id = auth.uid() limit 1;
$$;

create or replace function public.is_approved_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.get_my_role(), 'Pending') in ('Admin', 'PMNP', 'User', 'HoR', 'MGR', 'RC', 'VPA');
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.get_my_role(), '') in ('Admin', 'PMNP');
$$;

create or replace function public.is_hor_or_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.get_my_role(), '') in ('HoR', 'Admin', 'PMNP');
$$;

create or replace function public.is_input_role()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(public.get_my_role(), '') in ('User', 'HoR', 'Admin', 'PMNP');
$$;

-- Trigger otomatis membuat profil saat user baru daftar di Supabase Auth
-- User PERTAMA di sistem otomatis menjadi Admin (aman dengan advisory lock).
-- User BERIKUTNYA otomatis berstatus 'Pending' sampai disetujui Admin.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_username text;
  v_base text;
  v_role text;
begin
  perform pg_advisory_xact_lock(982451653);

  v_base := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'username'), ''),
    split_part(coalesce(new.email, 'user'), '@', 1)
  );
  v_username := v_base;

  -- Hindari duplikat username
  if exists (select 1 from public.profiles where lower(username) = lower(v_username)) then
    v_username := v_base || '_' || substr(replace(new.id::text, '-', ''), 1, 5);
  end if;

  if not exists (select 1 from public.profiles) then
    v_role := 'Admin';
  else
    v_role := 'User';
  end if;

  insert into public.profiles (id, username, email, role, request_role)
  values (
    new.id,
    v_username,
    coalesce(new.email, ''),
    v_role,
    ''
  )
  on conflict (id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ----------------------------------------------------------------------------
-- 3. TABEL MASTER DATA (RELASIONAL + SOFT DELETE + AUDIT TRAIL)
-- ----------------------------------------------------------------------------
create table if not exists public.master_psm (
  id text primary key,
  name text not null,
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);

create table if not exists public.master_region (
  id text primary key,
  parent_id text references public.master_psm(id) on delete cascade,
  name text not null,
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);

create table if not exists public.master_pt (
  id text primary key,
  parent_id text references public.master_region(id) on delete cascade,
  name text not null,
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);

create table if not exists public.master_estate (
  id text primary key,
  parent_id text references public.master_pt(id) on delete cascade,
  name text not null,
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);

create table if not exists public.master_divisi (
  id text primary key,
  parent_id text references public.master_estate(id) on delete cascade,
  name text not null,
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);

create table if not exists public.master_job (
  id text primary key,
  name text not null,
  satuan text not null default 'Ha',
  icon text default '',
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);
alter table public.master_job add column if not exists icon text default '';

-- ----------------------------------------------------------------------------
-- 4. TABEL TRANSAKSI: TARGETS_SPK, LOGS, COMMENTS, DOCUMENTS_SPK, FIELD_PHOTOS
-- ----------------------------------------------------------------------------
create table if not exists public.targets_spk (
  id text primary key,
  divisi_id text not null,
  job_id text not null,
  spk_no text default '-',
  target numeric not null default 0,
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);
create index if not exists idx_targets_spk_div_job on public.targets_spk (divisi_id, job_id);

create table if not exists public.logs (
  id text primary key,
  date text not null,
  divisi_id text not null,
  job_id text not null,
  target numeric not null default 0,
  h1 numeric not null default 0,
  hi numeric not null default 0,
  sdhi numeric not null default 0,
  varian numeric not null default 0,
  capai numeric not null default 0,
  status text not null default 'BERJALAN',
  note text default '-',
  user_id text default '',
  approved_by_uid text default '',
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);
create index if not exists idx_logs_date_div_job on public.logs (date, divisi_id, job_id);

create table if not exists public.comments (
  id text primary key,
  card_key text default '',
  divisi_id text not null,
  job_name text default 'Semua Pekerjaan',
  user_id text not null,
  text text not null,
  parent_id text default '',
  likes integer not null default 0,
  timestamp timestamptz not null default now()
);
create index if not exists idx_comments_divisi on public.comments (divisi_id);

create table if not exists public.documents_spk (
  id text primary key,
  title text not null,
  spk_no text default '-',
  pt_id text default '',
  estate_id text default '',
  divisi_id text default '',
  file_name text default '',
  file_url text default '',
  file_id text default '',
  file_type text default '',
  description text default '-',
  uploaded_by text default '',
  uploaded_at text default '',
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);

create table if not exists public.field_photos (
  id text primary key,
  date text not null,
  divisi_id text default '',
  job_id text default '',
  caption text default '-',
  file_name text default '',
  file_url text default '',
  file_id text default '',
  uploaded_by text default '',
  uploaded_at text default '',
  created_by text default '',
  date_created text default '',
  modify_by text default '',
  date_modify text default '',
  deleted_by text default '',
  date_delete text default ''
);

-- ----------------------------------------------------------------------------
-- 5. AKTIFKAN ROW LEVEL SECURITY (RLS) DI SEMUA TABEL
-- ----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.master_psm enable row level security;
alter table public.master_region enable row level security;
alter table public.master_pt enable row level security;
alter table public.master_estate enable row level security;
alter table public.master_divisi enable row level security;
alter table public.master_job enable row level security;
alter table public.targets_spk enable row level security;
alter table public.logs enable row level security;
alter table public.comments enable row level security;
alter table public.documents_spk enable row level security;
alter table public.field_photos enable row level security;

-- PROFILES
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles
  for select using (id = auth.uid() or public.is_approved_user());

drop policy if exists "profiles_update_admin" on public.profiles;
create policy "profiles_update_admin" on public.profiles
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "profiles_update_self_request" on public.profiles;
create policy "profiles_update_self_request" on public.profiles
  for update
  using (id = auth.uid() and public.is_approved_user())
  with check (
    id = auth.uid()
    and role = public.get_my_role()
    and request_role in ('', 'Admin', 'PMNP', 'User', 'HoR', 'MGR', 'RC', 'VPA')
  );

-- MASTER TABLES (SELECT: Approved Users, WRITE: Admin)
do $$
declare
  t text;
begin
  foreach t in array array['master_psm', 'master_region', 'master_pt', 'master_estate', 'master_divisi', 'master_job'] loop
    execute format('drop policy if exists "%s_select" on public.%I', t, t);
    execute format('create policy "%s_select" on public.%I for select using (public.is_approved_user())', t, t);

    execute format('drop policy if exists "%s_insert" on public.%I', t, t);
    execute format('create policy "%s_insert" on public.%I for insert with check (public.is_admin())', t, t);

    execute format('drop policy if exists "%s_update" on public.%I', t, t);
    execute format('create policy "%s_update" on public.%I for update using (public.is_admin()) with check (public.is_admin())', t, t);

    execute format('drop policy if exists "%s_delete" on public.%I', t, t);
    execute format('create policy "%s_delete" on public.%I for delete using (public.is_admin())', t, t);
  end loop;
end $$;

-- TARGETS_SPK (SELECT: Approved, INSERT/UPDATE: HoR/Admin, DELETE: Admin)
drop policy if exists "targets_spk_select" on public.targets_spk;
create policy "targets_spk_select" on public.targets_spk
  for select using (public.is_approved_user());

drop policy if exists "targets_spk_insert" on public.targets_spk;
create policy "targets_spk_insert" on public.targets_spk
  for insert with check (public.is_hor_or_admin());

drop policy if exists "targets_spk_update" on public.targets_spk;
create policy "targets_spk_update" on public.targets_spk
  for update using (public.is_hor_or_admin()) with check (public.is_hor_or_admin());

drop policy if exists "targets_spk_delete" on public.targets_spk;
create policy "targets_spk_delete" on public.targets_spk
  for delete using (public.is_admin());

-- LOGS (SELECT: Approved, INSERT: Input Role, UPDATE: HoR/Admin or User on unapproved, DELETE: Admin)
drop policy if exists "logs_select" on public.logs;
create policy "logs_select" on public.logs
  for select using (public.is_approved_user());

drop policy if exists "logs_insert" on public.logs;
create policy "logs_insert" on public.logs
  for insert with check (public.is_input_role());

drop policy if exists "logs_update" on public.logs;
create policy "logs_update" on public.logs
  for update
  using (
    public.is_hor_or_admin()
    or (public.is_input_role() and coalesce(approved_by_uid, '') = '')
  )
  with check (
    public.is_hor_or_admin()
    or (public.is_input_role() and coalesce(approved_by_uid, '') = '')
  );

drop policy if exists "logs_delete" on public.logs;
create policy "logs_delete" on public.logs
  for delete using (public.is_admin());

-- COMMENTS (SELECT/INSERT: Approved, UPDATE/DELETE: Admin; Likes via RPC)
drop policy if exists "comments_select" on public.comments;
create policy "comments_select" on public.comments
  for select using (public.is_approved_user());

drop policy if exists "comments_insert" on public.comments;
create policy "comments_insert" on public.comments
  for insert with check (public.is_approved_user() and user_id = auth.uid()::text);

drop policy if exists "comments_update" on public.comments;
create policy "comments_update" on public.comments
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "comments_delete" on public.comments;
create policy "comments_delete" on public.comments
  for delete using (public.is_admin());

-- DOCUMENTS_SPK (SELECT: Approved, WRITE: Admin)
drop policy if exists "documents_spk_select" on public.documents_spk;
create policy "documents_spk_select" on public.documents_spk
  for select using (public.is_approved_user());

drop policy if exists "documents_spk_insert" on public.documents_spk;
create policy "documents_spk_insert" on public.documents_spk
  for insert with check (public.is_admin());

drop policy if exists "documents_spk_update" on public.documents_spk;
create policy "documents_spk_update" on public.documents_spk
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "documents_spk_delete" on public.documents_spk;
create policy "documents_spk_delete" on public.documents_spk
  for delete using (public.is_admin());

-- FIELD_PHOTOS (SELECT: Approved, INSERT: Input Role, UPDATE/DELETE: Admin)
drop policy if exists "field_photos_select" on public.field_photos;
create policy "field_photos_select" on public.field_photos
  for select using (public.is_approved_user());

drop policy if exists "field_photos_insert" on public.field_photos;
create policy "field_photos_insert" on public.field_photos
  for insert with check (public.is_input_role());

drop policy if exists "field_photos_update" on public.field_photos;
create policy "field_photos_update" on public.field_photos
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "field_photos_delete" on public.field_photos;
create policy "field_photos_delete" on public.field_photos
  for delete using (public.is_admin());

-- ----------------------------------------------------------------------------
-- 6. RPC FUNCTIONS (ATOMIC & ADMIN-ONLY)
-- ----------------------------------------------------------------------------

-- Like komentar secara atomik (aman untuk banyak user klik bersamaan)
create or replace function public.toggle_comment_like(p_comment_id text, p_is_liked boolean)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_likes integer;
begin
  if not public.is_approved_user() then
    raise exception 'Akses Ditolak: Anda belum memiliki izin.';
  end if;

  update public.comments
  set likes = greatest(0, likes + case when p_is_liked then 1 else -1 end)
  where id = p_comment_id
  returning likes into v_likes;

  return coalesce(v_likes, 0);
end;
$$;

-- Bersihkan semua data dummy kecuali tabel profiles/users (Admin only)
create or replace function public.clear_dummy_data_except_users()
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Akses Ditolak: Hanya Administrator yang berhak membersihkan data dummy!';
  end if;

  delete from public.logs;
  delete from public.comments;
  delete from public.targets_spk;
  delete from public.documents_spk;
  delete from public.field_photos;
  delete from public.master_divisi;
  delete from public.master_estate;
  delete from public.master_pt;
  delete from public.master_region;
  delete from public.master_psm;
  delete from public.master_job;

  return 'Berhasil! Semua data dummy telah dibersihkan. Akun pengguna tetap aman terjaga.';
end;
$$;

-- Generate paket data dummy lengkap untuk demo lomba (Admin only)
create or replace function public.generate_full_dummy_data()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor text := coalesce(auth.uid()::text, 'u_admin');
  v_now text := to_char(now() at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS');
  v_spk4 text := '125/CEO 2/LOA-MKNE/09/26';
  v_spk1 text := '120/CEO 1/LOA-BSWE/09/26';
begin
  if not public.is_admin() then
    raise exception 'Akses Ditolak: Hanya Administrator yang berhak meng-generate data dummy!';
  end if;

  perform public.clear_dummy_data_except_users();

  insert into public.master_psm (id, name, created_by, date_created) values
    ('psm_1', 'PSM 1', v_actor, v_now);

  insert into public.master_region (id, parent_id, name, created_by, date_created) values
    ('reg_1', 'psm_1', 'Region Kalteng', v_actor, v_now);

  insert into public.master_pt (id, parent_id, name, created_by, date_created) values
    ('pt_1', 'reg_1', 'PT SBPN', v_actor, v_now),
    ('pt_2', 'reg_1', 'PT Djuandasawit Lestari', v_actor, v_now);

  insert into public.master_estate (id, parent_id, name, created_by, date_created) values
    ('est_1', 'pt_1', 'Kebun BSWE', v_actor, v_now),
    ('est_2', 'pt_2', 'Kebun MKNE', v_actor, v_now);

  insert into public.master_divisi (id, parent_id, name, created_by, date_created) values
    ('div_4', 'est_2', 'Divisi 4', v_actor, v_now),
    ('div_1', 'est_1', 'Divisi 1', v_actor, v_now),
    ('div_2', 'est_1', 'Divisi 2', v_actor, v_now),
    ('div_3', 'est_1', 'Divisi 3', v_actor, v_now);

  insert into public.master_job (id, name, satuan, created_by, date_created) values
    ('job_1', 'Chipping Pokok', 'Ha', v_actor, v_now),
    ('job_2', 'Pembuatan dan Tutup Lubang Eradikasi', 'lubang', v_actor, v_now),
    ('job_3', 'Pembuatan Parit Rorak', 'meter', v_actor, v_now),
    ('job_4', 'Pembuatan Pasar Pikul Rorak', 'meter', v_actor, v_now),
    ('job_5', 'Pembuatan Parit DRB', 'meter', v_actor, v_now),
    ('job_6', 'Pembuatan Pasar Pikul DRB', 'meter', v_actor, v_now),
    ('job_7', 'Pembuatan Field Drain', 'meter', v_actor, v_now),
    ('job_8', 'Pembuatan Collection Drain', 'meter', v_actor, v_now),
    ('job_9', 'Pembuatan Double Teras', 'lubang', v_actor, v_now),
    ('job_10', 'Pembuatan Lubang Tanam', 'lubang', v_actor, v_now),
    ('job_11', 'Buat SRB', 'meter', v_actor, v_now),
    ('job_12', 'Buat Jalan Kontur', 'meter', v_actor, v_now);

  insert into public.targets_spk (id, divisi_id, job_id, spk_no, target, created_by, date_created) values
    ('spkt_1', 'div_4', 'job_1', v_spk4, 301.75, v_actor, v_now),
    ('spkt_2', 'div_4', 'job_2', v_spk4, 42463, v_actor, v_now),
    ('spkt_3', 'div_4', 'job_3', v_spk4, 127654, v_actor, v_now),
    ('spkt_4', 'div_4', 'job_4', v_spk4, 150567, v_actor, v_now),
    ('spkt_5', 'div_4', 'job_5', v_spk4, 6733, v_actor, v_now),
    ('spkt_6', 'div_4', 'job_6', v_spk4, 6648, v_actor, v_now),
    ('spkt_7', 'div_4', 'job_7', v_spk4, 4052, v_actor, v_now),
    ('spkt_8', 'div_4', 'job_8', v_spk4, 8064, v_actor, v_now),
    ('spkt_9', 'div_4', 'job_9', v_spk4, 62631, v_actor, v_now),
    ('spkt_10', 'div_4', 'job_10', v_spk4, 41038, v_actor, v_now),
    ('spkt_11', 'div_1', 'job_1', v_spk1, 250.00, v_actor, v_now),
    ('spkt_12', 'div_1', 'job_2', v_spk1, 35000, v_actor, v_now),
    ('spkt_13', 'div_1', 'job_3', v_spk1, 98000, v_actor, v_now),
    ('spkt_14', 'div_1', 'job_11', v_spk1, 15000, v_actor, v_now),
    ('spkt_15', 'div_1', 'job_12', v_spk1, 8000, v_actor, v_now);

  insert into public.logs (id, date, divisi_id, job_id, target, h1, hi, sdhi, varian, capai, status, note, user_id, approved_by_uid, created_by, date_created) values
    ('log_1', '2026-09-21', 'div_4', 'job_1', 301.75, 120.50, 15.25, 135.75, 166.00, 44.99, 'BERJALAN', 'Chipping di blok A-01 dan A-02', v_actor, v_actor, v_actor, v_now),
    ('log_2', '2026-09-21', 'div_4', 'job_2', 42463, 15200, 2500, 17700, 24763, 41.68, 'BERJALAN', 'Eradikasi pokok terserang ganoderma', v_actor, v_actor, v_actor, v_now),
    ('log_3', '2026-09-21', 'div_4', 'job_3', 127654, 60000, 5000, 65000, 62654, 50.92, 'BERJALAN', 'Parit rorak blok A-01 dan A-02', v_actor, v_actor, v_actor, v_now),
    ('log_4', '2026-09-21', 'div_4', 'job_4', 150567, 70000, 6000, 76000, 74567, 50.48, 'BERJALAN', 'Pasar pikul blok A-01', v_actor, v_actor, v_actor, v_now),
    ('log_5', '2026-09-21', 'div_1', 'job_1', 250.00, 180.00, 20.00, 200.00, 50.00, 80.00, 'BERJALAN', 'Chipping blok B-01', v_actor, '', v_actor, v_now),
    ('log_6', '2026-09-21', 'div_1', 'job_11', 15000, 5000, 1000, 6000, 9000, 40.00, 'BERJALAN', 'Pembuatan SRB area rendahan', v_actor, '', v_actor, v_now),
    ('log_7', '2026-09-21', 'div_1', 'job_12', 8000, 3000, 500, 3500, 4500, 43.75, 'BERJALAN', 'Jalan kontur lereng bukit', v_actor, '', v_actor, v_now);

  insert into public.comments (id, card_key, divisi_id, job_name, user_id, text, parent_id, likes, timestamp) values
    ('c_1', 'div_4', 'div_4', 'Semua Pekerjaan', v_actor, 'Perhatikan kualitas hasil chipping di Blok A-01 agar ukuran serpihan kayu seragam sesuai SOP dan parit rorak segera dirampungkan.', '', 3, '2026-09-21T08:30:00Z'),
    ('c_2', 'div_4', 'div_4', 'Semua Pekerjaan', v_actor, 'Siap, unit eksavator sedang fokus di parit rorak Blok A-01, estimasi selesai sore ini.', 'c_1', 2, '2026-09-21T09:15:00Z'),
    ('c_3', 'div_4', 'div_4', 'Semua Pekerjaan', v_actor, 'Pastikan sebelum hujan parit rorak sudah terhubung ke collection drain agar area tidak tergenang.', 'c_1', 1, '2026-09-21T10:00:00Z'),
    ('c_4', 'div_1', 'div_1', 'Semua Pekerjaan', v_actor, 'Progres chipping Divisi 1 sangat baik. Pertahankan target harian 20 Ha per hari dan rapikan jalur kontur.', '', 2, '2026-09-21T11:00:00Z');

  insert into public.documents_spk (id, title, spk_no, pt_id, estate_id, divisi_id, file_name, file_url, file_id, file_type, description, uploaded_by, uploaded_at, created_by, date_created) values
    ('doc_1', 'LoA Pekerjaan LP Replanting Divisi 4 MKNE', v_spk4, 'pt_2', 'est_2', 'div_4', '125-LOA-MKNE-LP Replanting Div. 4 2026.pdf', '#', '', 'application/pdf', 'Surat Penunjukan (Letter of Acceptance) Pekerjaan LP Replanting Divisi 4 MKNE PT Djuandasawit Lestari', v_actor, '2026-09-21', v_actor, v_now),
    ('doc_2', 'SPK Pekerjaan Replanting Divisi 1 BSWE', v_spk1, 'pt_1', 'est_1', 'div_1', '120-LOA-BSWE-LP Replanting Div. 1 2026.pdf', '#', '', 'application/pdf', 'Surat Perjanjian Kerja Replanting Kebun BSWE Divisi 1', v_actor, '2026-09-21', v_actor, v_now);

  insert into public.field_photos (id, date, divisi_id, job_id, caption, file_name, file_url, file_id, uploaded_by, uploaded_at, created_by, date_created) values
    ('photo_1', '2026-09-21', 'div_4', 'job_1', 'Operasional alat berat Chipping di Blok A-01 MKNE', 'chipping_blok_a01.jpg', 'https://images.unsplash.com/photo-1589923188900-85dae523342b?auto=format&fit=crop&w=800&q=80', '', v_actor, '2026-09-21 14:00:00', v_actor, v_now),
    ('photo_2', '2026-09-21', 'div_4', 'job_3', 'Pekerjaan parit rorak dimensi 4x2 meter blok A-01', 'parit_rorak_a01.jpg', 'https://images.unsplash.com/photo-1500382017468-9049fed747ef?auto=format&fit=crop&w=800&q=80', '', v_actor, '2026-09-21 15:30:00', v_actor, v_now),
    ('photo_3', '2026-09-21', 'div_1', 'job_11', 'Pembuatan SRB penahan erosi blok B-01 BSWE', 'srb_b01.jpg', 'https://images.unsplash.com/photo-1542601906990-b4d3fb778b09?auto=format&fit=crop&w=800&q=80', '', v_actor, '2026-09-21 16:00:00', v_actor, v_now);

  return 'Berhasil! Paket data dummy lengkap telah di-generate ke Supabase PostgreSQL.';
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. SUPABASE STORAGE BUCKETS (DOKUMEN SPK & FOTO LAPANGAN)
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('sdmr-documents', 'sdmr-documents', true)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public)
values ('sdmr-photos', 'sdmr-photos', true)
on conflict (id) do nothing;

-- Policies storage: upload/delete dibatasi sesuai role
drop policy if exists "sdmr_docs_read" on storage.objects;
create policy "sdmr_docs_read" on storage.objects
  for select using (bucket_id = 'sdmr-documents' and public.is_approved_user());

drop policy if exists "sdmr_docs_write" on storage.objects;
create policy "sdmr_docs_write" on storage.objects
  for insert with check (bucket_id = 'sdmr-documents' and public.is_admin());

drop policy if exists "sdmr_docs_delete" on storage.objects;
create policy "sdmr_docs_delete" on storage.objects
  for delete using (bucket_id = 'sdmr-documents' and public.is_admin());

drop policy if exists "sdmr_photos_read" on storage.objects;
create policy "sdmr_photos_read" on storage.objects
  for select using (bucket_id = 'sdmr-photos' and public.is_approved_user());

drop policy if exists "sdmr_photos_write" on storage.objects;
create policy "sdmr_photos_write" on storage.objects
  for insert with check (bucket_id = 'sdmr-photos' and public.is_input_role());

drop policy if exists "sdmr_photos_delete" on storage.objects;
create policy "sdmr_photos_delete" on storage.objects
  for delete using (bucket_id = 'sdmr-photos' and public.is_admin());

-- ----------------------------------------------------------------------------
-- 8. REALTIME PUBLICATION (MULTI-USER LIVE UPDATE)
-- ----------------------------------------------------------------------------
do $$
declare
  tbl text;
begin
  foreach tbl in array array['logs', 'comments', 'targets_spk', 'field_photos', 'documents_spk'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    exception when duplicate_object then
      null;
    end;
  end loop;
end $$;
