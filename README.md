# SDMR — Smart Daily Monitoring Replanting (Web Multi-User + Supabase)

Versi migrasi website responsif & multi-user dari Google Apps Script SDMR.  
Deploy gratis di **GitHub Pages** atau **Vercel** dengan backend gratis **Supabase** (PostgreSQL + Auth + Storage + Realtime + Row Level Security).

---

## Struktur Database (Sama dengan Versi Spreadsheet)

Seluruh 12 tabel sama persis dengan struktur tab Spreadsheet versi `Code.gs`:

| Tabel Spreadsheet | Tabel PostgreSQL (`public`) | Kolom |
| --- | --- | --- |
| `USERS` | `profiles` (+ view `users`) | `id`, `username`, `role`, `request_role` (`"requestRole"` di view `users`). *Hash password dikelola aman oleh `auth.users` Supabase.* |
| `MASTER_PSM` | `master_psm` | `id`, `name`, + 6 kolom audit (`created_by`, `date_created`, `modify_by`, `date_modify`, `deleted_by`, `date_delete`) |
| `MASTER_REGION` | `master_region` | `id`, `parent_id`, `name`, + 6 kolom audit |
| `MASTER_PT` | `master_pt` | `id`, `parent_id`, `name`, + 6 kolom audit |
| `MASTER_ESTATE` | `master_estate` | `id`, `parent_id`, `name`, + 6 kolom audit |
| `MASTER_DIVISI` | `master_divisi` | `id`, `parent_id`, `name`, + 6 kolom audit |
| `MASTER_JOB` | `master_job` | `id`, `name`, `satuan`, + 6 kolom audit |
| `LOGS` | `logs` | `id`, `date`, `divisi_id`, `job_id`, `target`, `h1`, `hi`, `sdhi`, `varian`, `capai`, `status`, `note`, `user_id`, `approved_by_uid`, + 6 kolom audit |
| `COMMENTS` | `comments` | `id`, `card_key`, `divisi_id`, `job_name`, `user_id`, `text`, `parent_id`, `likes`, `timestamp` |
| `TARGETS_SPK` | `targets_spk` | `id`, `divisi_id`, `job_id`, `spk_no`, `target`, + 6 kolom audit |
| `DOCUMENTS_SPK` | `documents_spk` | `id`, `title`, `spk_no`, `pt_id`, `estate_id`, `divisi_id`, `file_name`, `file_url`, `file_id`, `file_type`, `description`, `uploaded_by`, `uploaded_at`, + 6 kolom audit |
| `FIELD_PHOTOS` | `field_photos` | `id`, `date`, `divisi_id`, `job_id`, `caption`, `file_name`, `file_url`, `file_id`, `uploaded_by`, `uploaded_at`, + 6 kolom audit |

> **Keamanan Database:** Semua tabel mengaktifkan **Row Level Security (RLS)**. Pengunjung tanpa login (`anon`) atau akun `Pending` tidak bisa membaca/mengubah data apa pun.

---

## Cara Setup & Deploy (Gratis)

### 1. Setup Supabase
1. Daftar / login di [supabase.com](https://supabase.com) → **New Project** (paket Free).
2. Buka menu **SQL Editor → New Query**.
3. Copy-paste seluruh isi [`supabase/schema.sql`](supabase/schema.sql) → klik **Run**.
4. Buka **Authentication → Providers → Email** → matikan **"Confirm email"** → **Save** *(agar user bisa daftar menggunakan username singkat atau email langsung masuk antrean Approval Admin)*.
5. Buka **Project Settings → API**, salin:
   - **Project URL** (`https://xxxxx.supabase.co`)
   - **anon public key** *(JANGAN pernah pakai `service_role` key di frontend!)*

### 2. Isi Konfigurasi Frontend
Edit [`js/config.js`](js/config.js):
```js
SUPABASE_URL: 'https://xxxxx.supabase.co',
SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6...'
```

### 3. Deploy ke Vercel atau GitHub Pages
* **Vercel (Rekomendasi):**
  1. Push isi folder `sdmr-web` ke repo GitHub.
  2. Import repo di [vercel.com](https://vercel.com) → *Framework Preset:* **Other** → *Root Directory:* `sdmr-web` (atau `./` jika isi folder langsung di root repo) → **Deploy**.
* **GitHub Pages:**
  1. Push isi folder `sdmr-web` ke root repo GitHub.
  2. Buka **Settings → Pages → Source: Deploy from a branch (`main` / `/ (root)`)**.
  3. Website langsung live di `https://username.github.io/nama-repo/`.

### 4. Buat Akun Pertama (Admin) & Data Demo
1. Buka URL website yang sudah live → klik **Daftar Akun Baru**.
2. **Akun pertama** yang terdaftar otomatis menjadi **Admin** (dijaga *advisory lock* di PostgreSQL).
3. Login sebagai Admin → buka menu **Master Data** → klik **Generate Data Dummy** (opsional untuk demo lomba).
4. Akun ke-2 dst yang mendaftar otomatis aktif sebagai **`User` (Asisten Replanting)** tanpa menunggu status `Pending`.
   - Untuk pindah role (`Admin`, `PMNP`, `HoR`, `MGR`, `RC`, atau `VPA`), pengguna mengajukan lewat menu **Ganti Role Jabatan**, dan **hanya `Admin` (atau `PMNP`)** yang bisa menyetujui di menu **Approval Role User**.
   - **Role `PMNP`:** hak akses setara **Admin**, form input otomatis mode **Bulanan (Monthly)** (`YYYY-MM`), dan setiap progres yang disimpan **otomatis berstatus Approved** tanpa memerlukan persetujuan HoR, RC, maupun VPA.
5. Beberapa akun berbeda bisa login **bersamaan** di banyak perangkat/browser dan perubahan data langsung tersinkron **realtime** lewat Supabase Realtime!

> **Jika sebelumnya sudah menjalankan versi lama `schema.sql`:** jalankan ulang [`supabase/schema.sql`](supabase/schema.sql) di SQL Editor, atau perbarui constraint role dengan:
> ```sql
> alter table public.profiles drop constraint if exists profiles_role_check;
> alter table public.profiles add constraint profiles_role_check
>   check (role in ('Admin', 'PMNP', 'User', 'HoR', 'MGR', 'RC', 'VPA', 'Pending'));
> alter table public.profiles drop constraint if exists profiles_request_role_check;
> alter table public.profiles add constraint profiles_request_role_check
>   check (request_role in ('', 'Admin', 'PMNP', 'User', 'HoR', 'MGR', 'RC', 'VPA'));
> ```
