// ============================================================================
// SDMR - KONFIGURASI SUPABASE (AMAN UNTUK GITHUB PAGES / VERCEL)
// ============================================================================
// AMBIL NILAI DARI: Supabase Dashboard -> Project Settings -> API
//   - SUPABASE_URL      : Project URL (https://xxxxx.supabase.co)
//   - SUPABASE_ANON_KEY : anon / public key (BUKAN service_role key!)
//
// Catatan keamanan:
// - `anon` key memang dirancang aman berada di frontend publik karena
//   seluruh akses tabel & storage dijaga oleh Row Level Security (RLS)
//   di PostgreSQL (lihat supabase/schema.sql).
// - JANGAN PERNAH menaruh `service_role` key atau password DB di file ini!
// ============================================================================

window.SDMR_CONFIG = {
  SUPABASE_URL: 'https://qotzwbzhcdjpfwuelclm.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_APPUqvdkppyh2QxKKmSHCA_LAULaoDW',

  // Jika pengguna mengetik username tanpa "@", sistem otomatis menambahkan domain ini.
  // Pastikan opsi "Confirm email" dimatikan di Supabase Auth -> Providers -> Email.
  AUTH_EMAIL_DOMAIN: 'sdmr.app',

  // Nama Storage Buckets (sesuai supabase/schema.sql)
  DOCUMENTS_BUCKET: 'sdmr-documents',
  PHOTOS_BUCKET: 'sdmr-photos',

  // Aktifkan sinkronisasi realtime antar banyak akun yang sedang login bersamaan
  ENABLE_REALTIME: true
};
