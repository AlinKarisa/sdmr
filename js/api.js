// ============================================================================
// SDMR - SUPABASE BACKEND ADAPTER (DROP-IN REPLACEMENT UNTUK GOOGLE APPS SCRIPT)
// Mendukung: Multi-user Auth, PostgreSQL + RLS, Storage, RPC Atomik, & Realtime
// ============================================================================

(function () {
  const ALLOWED_MASTER_TYPES = ['psm', 'region', 'pt', 'estate', 'divisi', 'job'];
  const ALLOWED_ROLES = ['Admin', 'PMNP', 'User', 'HoR', 'MGR', 'RC', 'VPA'];

  let _sb = null;
  let _realtimeChannel = null;

  function getConfig() {
    return window.SDMR_CONFIG || {};
  }

  function isConfigured() {
    const cfg = getConfig();
    const url = String(cfg.SUPABASE_URL || '').trim();
    const key = String(cfg.SUPABASE_ANON_KEY || '').trim();
    return (
      url !== '' &&
      key !== '' &&
      !url.includes('YOUR_PROJECT_ID') &&
      !key.includes('YOUR_SUPABASE_ANON')
    );
  }

  function getClient() {
    if (_sb) return _sb;
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      throw new Error('Library Supabase JS belum dimuat. Periksa koneksi internet Anda.');
    }
    if (!isConfigured()) {
      throw new Error('Konfigurasi Supabase belum diisi. Edit file js/config.js dengan SUPABASE_URL dan SUPABASE_ANON_KEY project Anda.');
    }
    const cfg = getConfig();
    _sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false
      }
    });
    return _sb;
  }

  // Konversi username <-> email agar pengguna bisa login pakai username singkat ATAU email penuh
  function toAuthEmail(usernameOrEmail) {
    const raw = String(usernameOrEmail || '').trim().toLowerCase();
    if (!raw) return '';
    if (raw.includes('@')) return raw;
    const domain = String(getConfig().AUTH_EMAIL_DOMAIN || 'sdmr.app').trim();
    const clean = raw.replace(/[^a-z0-9._-]/g, '');
    return clean ? `${clean}@${domain}` : '';
  }

  function nowTimestamp() {
    const d = new Date();
    const pad = (n) => (n < 10 ? '0' + n : '' + n);
    return (
      d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
    );
  }

  function cleanDate(val) {
    if (!val) return '';
    const s = String(val).trim();
    if (s.length >= 10 && s.indexOf('-') === 4) return s.substring(0, 10);
    return s;
  }

  function isNotDeleted(row) {
    const db = String(row.deleted_by || '').trim();
    const dd = String(row.date_delete || '').trim();
    return db === '' && dd === '';
  }

  function canonicalRole(roleStr) {
    if (!roleStr) return 'User';
    const r = String(roleStr).trim().toLowerCase();
    if (r === 'admin' || r === 'administrator') return 'Admin';
    if (r === 'pmnp') return 'PMNP';
    if (r === 'user' || r === 'asisten replanting' || r === 'asisten') return 'User';
    if (r === 'hor' || r === 'head of replanting' || r === 'head') return 'HoR';
    if (r === 'mgr' || r === 'manager') return 'MGR';
    if (r === 'rc') return 'RC';
    if (r === 'vpa') return 'VPA';
    return roleStr;
  }

  function isAdminRole(r) {
    return r === 'Admin' || r === 'PMNP';
  }

  function isHoRRole(r) {
    return r === 'HoR' || isAdminRole(r);
  }

  function isInputRole(r) {
    return r === 'User' || isHoRRole(r);
  }

  function normalizeMonthlyDate(raw) {
    const s = String(raw || '').trim();
    if (/^\d{4}-\d{2}$/.test(s)) return s + '-01';
    return cleanDate(s);
  }

  function mapProfileRow(p) {
    if (!p) return null;
    return {
      id: String(p.id),
      username: String(p.username || ''),
      email: String(p.email || ''),
      role: String(p.role || 'Pending'),
      requestRole: String(p.request_role || '')
    };
  }

  function normalizeRows(rows) {
    return (rows || []).filter(isNotDeleted).map((row) => {
      const out = {};
      Object.keys(row).forEach((k) => {
        const v = row[k];
        if (k === 'date') {
          out[k] = cleanDate(v);
        } else if (v === null || v === undefined) {
          out[k] = '';
        } else {
          out[k] = String(v);
        }
      });
      return out;
    });
  }

  async function getCurrentProfile() {
    const sb = getClient();
    const { data: userData, error: userErr } = await sb.auth.getUser();
    if (userErr || !userData || !userData.user) return null;

    const { data: profile, error: profErr } = await sb
      .from('profiles')
      .select('id, username, email, role, request_role')
      .eq('id', userData.user.id)
      .single();

    if (profErr || !profile) return null;
    return mapProfileRow(profile);
  }

  function assertRole(profile, checkFn, msg) {
    if (!profile) throw new Error('Sesi berakhir. Silakan login kembali.');
    if (!checkFn(canonicalRole(profile.role))) {
      return { allowed: false, message: msg };
    }
    return { allowed: true };
  }

  function base64ToBlob(base64Str, fallbackMime) {
    const parts = String(base64Str || '').split(',');
    const header = parts.length > 1 ? parts[0] : '';
    const data = parts.length > 1 ? parts[1] : parts[0];
    const mimeMatch = header.match(/:(.*?);/);
    const mime = (mimeMatch && mimeMatch[1]) || fallbackMime || 'application/octet-stream';
    const binary = atob(data);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }

  function sanitizeFileName(name) {
    return String(name || 'file')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .substring(0, 120);
  }

  async function uploadToStorage(bucket, fileName, base64Data, mimeType) {
    const sb = getClient();
    const path = `${Date.now()}_${Math.floor(Math.random() * 10000)}_${sanitizeFileName(fileName)}`;
    const blob = base64ToBlob(base64Data, mimeType);
    const { error } = await sb.storage.from(bucket).upload(path, blob, {
      contentType: mimeType || blob.type || 'application/octet-stream',
      upsert: false
    });
    if (error) throw new Error('Gagal mengunggah berkas ke Storage: ' + error.message);
    const { data: pub } = sb.storage.from(bucket).getPublicUrl(path);
    return { path, url: pub ? pub.publicUrl : '' };
  }

  async function syncBaselineTarget(divisiId, jobId, newTarget, actorId, now) {
    const sb = getClient();
    const { data: existingLogs } = await sb
      .from('logs')
      .select('id, sdhi, deleted_by, date_delete')
      .eq('divisi_id', String(divisiId))
      .eq('job_id', String(jobId));

    const active = (existingLogs || []).filter(isNotDeleted);
    for (const row of active) {
      const sdhi = parseFloat(row.sdhi) || 0;
      const varian = Math.round((newTarget - sdhi) * 100) / 100;
      const capai = newTarget > 0 ? Number(((sdhi / newTarget) * 100).toFixed(2)) : 0;
      await sb
        .from('logs')
        .update({
          target: newTarget,
          varian,
          capai,
          modify_by: actorId,
          date_modify: now
        })
        .eq('id', row.id);
    }
  }

  async function upsertSpkTarget(divisiId, jobId, spkNo, targetVal, actorId, now) {
    const sb = getClient();
    const { data: existing } = await sb
      .from('targets_spk')
      .select('id, deleted_by, date_delete')
      .eq('divisi_id', String(divisiId))
      .eq('job_id', String(jobId));

    const active = (existing || []).find(isNotDeleted);
    if (active) {
      const patch = { target: targetVal, modify_by: actorId, date_modify: now };
      if (spkNo && spkNo !== '-') patch.spk_no = spkNo;
      const { error } = await sb.from('targets_spk').update(patch).eq('id', active.id);
      if (error) throw new Error(error.message);
    } else {
      const { error } = await sb.from('targets_spk').insert({
        id: 'spkt_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
        divisi_id: String(divisiId),
        job_id: String(jobId),
        spk_no: spkNo || '-',
        target: targetVal,
        created_by: actorId,
        date_created: now
      });
      if (error) throw new Error(error.message);
    }
    await syncBaselineTarget(divisiId, jobId, targetVal, actorId, now);
  }

  // --------------------------------------------------------------------------
  // IMPLEMENTASI SEMUA AKSI SDMR
  // --------------------------------------------------------------------------
  const handlers = {
    async loginUser(usernameOrEmail, password) {
      const sb = getClient();
      const email = toAuthEmail(usernameOrEmail);
      if (!email || !password) {
        return { success: false, message: 'Username/email dan password wajib diisi.' };
      }

      const { data, error } = await sb.auth.signInWithPassword({ email, password: String(password) });
      if (error) {
        if (error.message && error.message.toLowerCase().includes('email not confirmed')) {
          return { success: false, message: 'Email belum terverifikasi. Matikan "Confirm email" di Supabase Auth atau konfirmasi email Anda.' };
        }
        return { success: false, message: 'Username/email atau password salah!' };
      }

      const { data: profile, error: profErr } = await sb
        .from('profiles')
        .select('id, username, email, role, request_role')
        .eq('id', data.user.id)
        .single();

      if (profErr || !profile) {
        await sb.auth.signOut();
        return { success: false, message: 'Profil pengguna belum ditemukan. Pastikan schema.sql sudah dijalankan.' };
      }

      if (canonicalRole(profile.role) === 'Pending') {
        await sb.auth.signOut();
        return {
          success: false,
          message: 'Akun Anda masih menunggu persetujuan Administrator sebelum dapat mengakses database.'
        };
      }

      return {
        success: true,
        token: data.session ? data.session.access_token : '',
        user: mapProfileRow(profile)
      };
    },

    async registerUser(usernameOrEmail, password) {
      const sb = getClient();
      const rawInput = String(usernameOrEmail || '').trim();
      const cleanPass = String(password || '');
      if (rawInput.length < 3) {
        return { success: false, message: 'Username minimal 3 karakter.' };
      }
      if (cleanPass.length < 6) {
        return { success: false, message: 'Password minimal 6 karakter.' };
      }

      const email = toAuthEmail(rawInput);
      const displayUsername = rawInput.includes('@') ? rawInput.split('@')[0] : rawInput;

      const { data, error } = await sb.auth.signUp({
        email,
        password: cleanPass,
        options: {
          data: { username: displayUsername }
        }
      });

      if (error) {
        return { success: false, message: 'Gagal mendaftar: ' + error.message };
      }

      // Cek role yang diberikan trigger DB (akun pertama = Admin, akun lainnya = User)
      let assignedRole = 'User';
      if (data && data.session && data.user) {
        const { data: prof } = await sb
          .from('profiles')
          .select('role')
          .eq('id', data.user.id)
          .single();
        if (prof && prof.role) assignedRole = prof.role;
      }

      if (assignedRole === 'Admin') {
        await sb.auth.signOut();
        return {
          success: true,
          pending: true,
          message: 'Akun Administrator pertama berhasil dibuat! Silakan login sekarang.'
        };
      }

      await sb.auth.signOut();
      return {
        success: true,
        pending: true,
        message: 'Pendaftaran berhasil! Akun Anda aktif sebagai User. Silakan login sekarang.'
      };
    },

    async logoutUser() {
      if (_realtimeChannel && _sb) {
        try { await _sb.removeChannel(_realtimeChannel); } catch (e) {}
        _realtimeChannel = null;
      }
      if (_sb) {
        await _sb.auth.signOut();
      }
      return { success: true };
    },

    async changeOwnPassword(newPassword) {
      const sb = getClient();
      const clean = String(newPassword || '');
      if (clean.length < 6) {
        return { success: false, message: 'Password baru minimal 6 karakter.' };
      }
      const { error } = await sb.auth.updateUser({ password: clean });
      if (error) return { success: false, message: 'Gagal mengganti password: ' + error.message };
      return { success: true, message: 'Password akun Anda berhasil diperbarui!' };
    },

    async getAppInitialData() {
      const sb = getClient();
      const profile = await getCurrentProfile();
      if (!profile || canonicalRole(profile.role) === 'Pending') {
        const err = new Error('Sesi tidak valid atau akun menunggu persetujuan Admin.');
        err.code = 'UNAUTHORIZED';
        throw err;
      }

      const [
        psmRes, regRes, ptRes, estRes, divRes, jobRes,
        logsRes, commentsRes, spkRes, docsRes, photosRes, usersRes
      ] = await Promise.all([
        sb.from('master_psm').select('*').order('id'),
        sb.from('master_region').select('*').order('id'),
        sb.from('master_pt').select('*').order('id'),
        sb.from('master_estate').select('*').order('id'),
        sb.from('master_divisi').select('*').order('id'),
        sb.from('master_job').select('*').order('id'),
        sb.from('logs').select('*').order('date', { ascending: false }),
        sb.from('comments').select('*').order('timestamp', { ascending: true }),
        sb.from('targets_spk').select('*').order('id'),
        sb.from('documents_spk').select('*').order('uploaded_at', { ascending: false }),
        sb.from('field_photos').select('*').order('uploaded_at', { ascending: false }),
        sb.from('profiles').select('id, username, email, role, request_role').order('created_at', { ascending: true })
      ]);

      const firstErr = [
        psmRes, regRes, ptRes, estRes, divRes, jobRes,
        logsRes, commentsRes, spkRes, docsRes, photosRes, usersRes
      ].find((r) => r.error);
      if (firstErr) throw new Error(firstErr.error.message);

      const usersMap = (usersRes.data || []).map(mapProfileRow);

      return {
        master: {
          psm: normalizeRows(psmRes.data),
          region: normalizeRows(regRes.data),
          pt: normalizeRows(ptRes.data),
          estate: normalizeRows(estRes.data),
          divisi: normalizeRows(divRes.data),
          job: normalizeRows(jobRes.data)
        },
        logs: normalizeRows(logsRes.data),
        comments: (commentsRes.data || []).map((c) => ({
          id: String(c.id),
          card_key: String(c.card_key || ''),
          divisi_id: String(c.divisi_id || ''),
          job_name: String(c.job_name || 'Semua Pekerjaan'),
          user_id: String(c.user_id || ''),
          text: String(c.text || ''),
          parent_id: String(c.parent_id || ''),
          likes: Number(c.likes) || 0,
          timestamp: c.timestamp ? new Date(c.timestamp).toISOString() : new Date().toISOString()
        })),
        spkTargets: normalizeRows(spkRes.data),
        documentsSpk: normalizeRows(docsRes.data),
        fieldPhotos: normalizeRows(photosRes.data),
        usersMap,
        allUsers: usersMap
      };
    },

    async saveMasterData(type, obj) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isAdminRole, 'Akses Ditolak: Hanya Admin / PMNP yang berhak menambah master data!');
      if (!check.allowed) return { success: false, message: check.message };

      const safeType = String(type || '').trim().toLowerCase();
      if (!ALLOWED_MASTER_TYPES.includes(safeType)) {
        return { success: false, message: 'Tipe master data tidak valid.' };
      }

      const row = {
        id: obj.id || `${safeType}_${Date.now()}`,
        name: String(obj.name || '').trim(),
        created_by: profile.id,
        date_created: nowTimestamp()
      };
      if (['region', 'pt', 'estate', 'divisi'].includes(safeType)) {
        row.parent_id = obj.parent_id || null;
      }
      if (safeType === 'job') {
        row.satuan = obj.satuan || 'Ha';
        if (obj.icon !== undefined) row.icon = String(obj.icon || '').trim();
      }

      let { error } = await sb.from('master_' + safeType).insert(row);
      if (error && safeType === 'job' && String(error.message || '').toLowerCase().includes('icon')) {
        delete row.icon;
        const retry = await sb.from('master_' + safeType).insert(row);
        error = retry.error;
        if (!error) {
          return { success: true, message: 'Data JOB tersimpan, namun kolom icon belum ada di DB (jalankan ALTER TABLE master_job ADD COLUMN icon text).' };
        }
      }
      if (error) return { success: false, message: 'Gagal menyimpan: ' + error.message };
      return { success: true, message: 'Data ' + safeType.toUpperCase() + ' berhasil disimpan!' };
    },

    async updateMasterData(type, id, obj) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isAdminRole, 'Akses Ditolak: Hanya Admin / PMNP yang berhak mengubah master data!');
      if (!check.allowed) return { success: false, message: check.message };

      const safeType = String(type || '').trim().toLowerCase();
      if (!ALLOWED_MASTER_TYPES.includes(safeType)) {
        return { success: false, message: 'Tipe master data tidak valid.' };
      }

      const patch = {
        name: String(obj.name || '').trim(),
        modify_by: profile.id,
        date_modify: nowTimestamp()
      };
      if (['region', 'pt', 'estate', 'divisi'].includes(safeType) && obj.parent_id !== undefined) {
        patch.parent_id = obj.parent_id || null;
      }
      if (safeType === 'job') {
        patch.satuan = obj.satuan || 'Ha';
        if (obj.icon !== undefined) patch.icon = String(obj.icon || '').trim();
      }

      let { error } = await sb.from('master_' + safeType).update(patch).eq('id', String(id));
      if (error && safeType === 'job' && String(error.message || '').toLowerCase().includes('icon')) {
        delete patch.icon;
        const retry = await sb.from('master_' + safeType).update(patch).eq('id', String(id));
        error = retry.error;
        if (!error) {
          return { success: true, message: 'Data JOB diperbarui, namun kolom icon belum ada di DB (jalankan ALTER TABLE master_job ADD COLUMN icon text).' };
        }
      }
      if (error) return { success: false, message: 'Gagal memperbarui: ' + error.message };
      return { success: true, message: 'Data ' + safeType.toUpperCase() + ' berhasil diperbarui!' };
    },

    async deleteMasterData(type, id) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isAdminRole, 'Akses Ditolak: Fitur hapus hanya tersedia untuk Admin / PMNP!');
      if (!check.allowed) return { success: false, message: check.message };

      const safeType = String(type || '').trim().toLowerCase();
      if (!ALLOWED_MASTER_TYPES.includes(safeType)) {
        return { success: false, message: 'Tipe master data tidak valid.' };
      }

      const { error } = await sb
        .from('master_' + safeType)
        .update({ deleted_by: profile.id, date_delete: nowTimestamp() })
        .eq('id', String(id));
      if (error) return { success: false, message: error.message };
      return { success: true, message: 'Data master berhasil dihapus oleh Admin.' };
    },

    async saveSpkTargets(payload) {
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isHoRRole, 'Akses Ditolak: Hanya HoR, PMNP, atau Admin yang berhak menginput target SPK/LoA!');
      if (!check.allowed) return { success: false, message: check.message };

      const now = nowTimestamp();
      const divisiId = String(payload.divisi_id);
      const spkNo = String(payload.spk_no || '-');
      const items = payload.targets || [];

      for (const t of items) {
        await upsertSpkTarget(divisiId, String(t.job_id), spkNo, parseFloat(t.target) || 0, profile.id, now);
      }
      return { success: true, message: 'Target pekerjaan SPK/LoA berhasil disimpan!' };
    },

    async saveProgress(payload) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isInputRole, 'Akses Ditolak: Role Anda tidak memiliki izin input progres!');
      if (!check.allowed) return { success: false, message: check.message };

      if (!payload || !payload.divisi_id || !payload.job_id) {
        return { success: false, message: 'Pilih Divisi dan Jenis Pekerjaan terlebih dahulu.' };
      }

      const now = nowTimestamp();
      const actorRole = canonicalRole(profile.role);
      const isPmnp = actorRole === 'PMNP';
      const targetDate = (isPmnp || payload.input_mode === 'monthly')
        ? (normalizeMonthlyDate(payload.date) || (now.substring(0, 7) + '-01'))
        : (cleanDate(payload.date) || now.substring(0, 10));

      // Cek target baseline SPK yang terkunci
      const { data: spkRows } = await sb
        .from('targets_spk')
        .select('target, deleted_by, date_delete')
        .eq('divisi_id', String(payload.divisi_id))
        .eq('job_id', String(payload.job_id));
      const spkMatch = (spkRows || []).find(isNotDeleted);

      let finalTarget = spkMatch && parseFloat(spkMatch.target) > 0 ? parseFloat(spkMatch.target) : 0;
      if (isHoRRole(actorRole)) {
        if (payload.target !== undefined && payload.target !== null && !isNaN(parseFloat(payload.target))) {
          finalTarget = parseFloat(payload.target);
          if (finalTarget > 0) {
            await upsertSpkTarget(payload.divisi_id, payload.job_id, '-', finalTarget, profile.id, now);
          }
        }
      }

      const hi = parseFloat(payload.hi) || 0;
      const sdhi = parseFloat(payload.sdhi) || 0;
      const h1 = parseFloat(payload.h1 !== undefined ? payload.h1 : sdhi - hi) || 0;
      const varian = parseFloat(payload.varian !== undefined ? payload.varian : finalTarget - sdhi) || 0;
      const capai = finalTarget > 0 ? Number(((sdhi / finalTarget) * 100).toFixed(2)) : 0;
      const status = payload.status || (capai >= 100 ? 'SELESAI' : 'BERJALAN');
      const noteText = payload.note && String(payload.note).trim() !== '' ? String(payload.note).trim() : '-';
      // PMNP otomatis approved tanpa perlu persetujuan HoR, RC, maupun VPA
      const autoApprovedBy = isPmnp ? profile.id : '';

      const { data: existingLogs } = await sb
        .from('logs')
        .select('id, approved_by_uid, deleted_by, date_delete')
        .eq('divisi_id', String(payload.divisi_id))
        .eq('job_id', String(payload.job_id))
        .eq('date', targetDate);
      const existing = (existingLogs || []).find(isNotDeleted);

      if (existing) {
        if (existing.approved_by_uid && actorRole === 'User') {
          return { success: false, message: 'Data tanggal ini sudah disetujui (Approved) dan hanya dapat diubah oleh Admin, PMNP, atau HoR.' };
        }
        const { error } = await sb
          .from('logs')
          .update({
            target: finalTarget, h1, hi, sdhi, varian, capai, status,
            note: noteText,
            approved_by_uid: autoApprovedBy,
            modify_by: profile.id,
            date_modify: now
          })
          .eq('id', existing.id);
        if (error) return { success: false, message: error.message };
      } else {
        const { error } = await sb.from('logs').insert({
          id: 'log_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
          date: targetDate,
          divisi_id: String(payload.divisi_id),
          job_id: String(payload.job_id),
          target: finalTarget, h1, hi, sdhi, varian, capai, status,
          note: noteText,
          user_id: profile.id,
          approved_by_uid: autoApprovedBy,
          created_by: profile.id,
          date_created: now
        });
        if (error) return { success: false, message: error.message };
      }

      return {
        success: true,
        message: isPmnp
          ? 'Progres bulanan PMNP berhasil disimpan & otomatis Approved!'
          : 'Progres harian divisi berhasil disimpan!'
      };
    },

    async editJobProgress(payload) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isInputRole, 'Akses Ditolak: Role Anda tidak memiliki izin mengedit progres!');
      if (!check.allowed) return { success: false, message: check.message };

      const { data: row, error: fetchErr } = await sb
        .from('logs')
        .select('*')
        .eq('id', String(payload.log_id))
        .single();
      if (fetchErr || !row) return { success: false, message: 'Data pekerjaan tidak ditemukan.' };

      const actorRole = canonicalRole(profile.role);
      const isPmnp = actorRole === 'PMNP';
      const isApproved = Boolean(row.approved_by_uid);
      if (isApproved && !isHoRRole(actorRole)) {
        return { success: false, message: 'Akses Ditolak: Data sudah disetujui dan hanya dapat diubah oleh Admin, PMNP, atau HoR.' };
      }

      const now = nowTimestamp();
      let target = parseFloat(row.target) || 0;
      if (isHoRRole(actorRole)) {
        if (payload.target !== undefined && payload.target !== null && !isNaN(parseFloat(payload.target))) {
          target = parseFloat(payload.target);
          await upsertSpkTarget(row.divisi_id, row.job_id, '-', target, profile.id, now);
        }
      }

      const hi = parseFloat(payload.hi) || 0;
      const sdhi = parseFloat(payload.sdhi) || 0;
      const h1 = parseFloat(payload.h1 !== undefined ? payload.h1 : sdhi - hi) || 0;
      const varian = parseFloat(payload.varian !== undefined ? payload.varian : target - sdhi) || 0;
      const capai = target > 0 ? Number(((sdhi / target) * 100).toFixed(2)) : 0;
      const status = payload.status || (capai >= 100 ? 'SELESAI' : 'BERJALAN');

      const { error } = await sb
        .from('logs')
        .update({
          target, h1, hi, sdhi, varian, capai, status,
          note: payload.note || '-',
          approved_by_uid: (isPmnp || (isApproved && isHoRRole(actorRole))) ? profile.id : '',
          modify_by: profile.id,
          date_modify: now
        })
        .eq('id', row.id);
      if (error) return { success: false, message: error.message };
      return { success: true, message: 'Data progres pekerjaan berhasil diperbarui!' };
    },

    async deleteJobEntry(logId) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isAdminRole, 'Akses Ditolak: Fitur hapus pekerjaan hanya tersedia untuk Admin / PMNP!');
      if (!check.allowed) return { success: false, message: check.message };

      const { error } = await sb
        .from('logs')
        .update({ deleted_by: profile.id, date_delete: nowTimestamp() })
        .eq('id', String(logId));
      if (error) return { success: false, message: error.message };
      return { success: true, message: 'Pekerjaan berhasil dihapus oleh Admin.' };
    },

    async approveDivisi(divisiId, _userId, targetDate) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isHoRRole, 'Akses Ditolak: Hanya HoR, PMNP, atau Admin yang berhak menyetujui divisi!');
      if (!check.allowed) return { success: false, message: check.message };

      let query = sb
        .from('logs')
        .update({ approved_by_uid: profile.id, modify_by: profile.id, date_modify: nowTimestamp() })
        .eq('divisi_id', String(divisiId))
        .or('deleted_by.is.null,deleted_by.eq.');

      const cleanTarget = targetDate ? cleanDate(targetDate) : '';
      if (cleanTarget) {
        query = query.eq('date', cleanTarget);
      }

      const { data, error } = await query.select('id');
      if (error) return { success: false, message: error.message };
      const count = data ? data.length : 0;
      const msgDate = cleanTarget ? ` untuk tanggal ${cleanTarget}` : '';
      return { success: true, message: `${count} pekerjaan pada Divisi${msgDate} telah disetujui (Approved).` };
    },

    async uploadDocumentSPK(payload) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isAdminRole, 'Akses Ditolak: Fitur upload dokumen SPK/LoA hanya tersedia untuk Admin / PMNP!');
      if (!check.allowed) return { success: false, message: check.message };

      let fileUrl = payload.fileUrl || '';
      let fileId = '';
      if (payload.base64 && payload.fileName) {
        const uploaded = await uploadToStorage(
          getConfig().DOCUMENTS_BUCKET || 'sdmr-documents',
          payload.fileName,
          payload.base64,
          payload.mimeType || 'application/pdf'
        );
        fileUrl = uploaded.url;
        fileId = uploaded.path;
      }

      const now = nowTimestamp();
      const { error } = await sb.from('documents_spk').insert({
        id: 'spkdoc_' + Date.now(),
        title: payload.title || payload.fileName || 'Dokumen SPK',
        spk_no: payload.spk_no || '-',
        pt_id: payload.pt_id || '',
        estate_id: payload.estate_id || '',
        divisi_id: payload.divisi_id || '',
        file_name: payload.fileName || '',
        file_url: fileUrl,
        file_id: fileId,
        file_type: payload.mimeType || '',
        description: payload.description || '-',
        uploaded_by: profile.id,
        uploaded_at: now,
        created_by: profile.id,
        date_created: now
      });
      if (error) return { success: false, message: error.message };
      return { success: true, message: 'Dokumen SPK/LoA berhasil diunggah oleh Admin!' };
    },

    async deleteDocumentSPK(docId) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isAdminRole, 'Akses Ditolak: Hanya Admin / PMNP yang berhak menghapus dokumen SPK/LoA!');
      if (!check.allowed) return { success: false, message: check.message };

      const { error } = await sb
        .from('documents_spk')
        .update({ deleted_by: profile.id, date_delete: nowTimestamp() })
        .eq('id', String(docId));
      if (error) return { success: false, message: error.message };
      return { success: true, message: 'Dokumen SPK berhasil dihapus.' };
    },

    async uploadFieldPhoto(payload) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isInputRole, 'Akses Ditolak: Role Anda tidak memiliki izin unggah foto!');
      if (!check.allowed) return { success: false, message: check.message };

      let fileUrl = '';
      let fileId = '';
      if (payload.base64 && payload.fileName) {
        const uploaded = await uploadToStorage(
          getConfig().PHOTOS_BUCKET || 'sdmr-photos',
          payload.fileName,
          payload.base64,
          payload.mimeType || 'image/jpeg'
        );
        fileUrl = uploaded.url;
        fileId = uploaded.path;
      }

      const now = nowTimestamp();
      const { error } = await sb.from('field_photos').insert({
        id: 'photo_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
        date: cleanDate(payload.date) || now.substring(0, 10),
        divisi_id: payload.divisi_id || '',
        job_id: payload.job_id || '',
        caption: payload.caption || '-',
        file_name: payload.fileName || '',
        file_url: fileUrl,
        file_id: fileId,
        uploaded_by: profile.id,
        uploaded_at: now,
        created_by: profile.id,
        date_created: now
      });
      if (error) return { success: false, message: error.message };
      return { success: true, message: 'Foto lapangan berhasil diunggah!' };
    },

    async deleteFieldPhoto(photoId) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isAdminRole, 'Akses Ditolak: Hanya Admin / PMNP yang berhak menghapus foto lapangan!');
      if (!check.allowed) return { success: false, message: check.message };

      const { error } = await sb
        .from('field_photos')
        .update({ deleted_by: profile.id, date_delete: nowTimestamp() })
        .eq('id', String(photoId));
      if (error) return { success: false, message: error.message };
      return { success: true, message: 'Foto lapangan berhasil dihapus.' };
    },

    async requestRoleChange(_userId, reqRole) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      if (!profile) return { success: false, message: 'Sesi tidak valid.' };

      const canonical = canonicalRole(reqRole);
      if (!ALLOWED_ROLES.includes(canonical)) {
        return { success: false, message: 'Role tidak valid.' };
      }
      const { error } = await sb
        .from('profiles')
        .update({ request_role: canonical, updated_at: new Date().toISOString() })
        .eq('id', profile.id);
      if (error) return { success: false, message: error.message };
      return { success: true, message: 'Permintaan role berhasil diajukan ke Admin!' };
    },

    async approveUserRole(userId) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      const check = assertRole(profile, isAdminRole, 'Akses Ditolak: Hanya Admin / PMNP yang berhak menyetujui perubahan role!');
      if (!check.allowed) return { success: false, message: check.message };

      const { data: target } = await sb
        .from('profiles')
        .select('id, request_role')
        .eq('id', String(userId))
        .single();
      if (!target || !target.request_role) {
        return { success: false, message: 'Tidak ada permintaan role aktif.' };
      }

      const newRole = canonicalRole(target.request_role);
      const { error } = await sb
        .from('profiles')
        .update({ role: newRole, request_role: '', updated_at: new Date().toISOString() })
        .eq('id', target.id);
      if (error) return { success: false, message: error.message };
      return { success: true, message: 'Role user berhasil disetujui menjadi ' + newRole + '!' };
    },

    async adminResetPassword() {
      return {
        success: false,
        message: 'Demi keamanan tanpa service_role key di frontend, reset password akun lain dilakukan dari Supabase Dashboard → Authentication → Users. Pengguna bisa mengganti password sendiri lewat menu Manajemen User.'
      };
    },

    async getAllUsers() {
      const sb = getClient();
      const { data, error } = await sb
        .from('profiles')
        .select('id, username, email, role, request_role')
        .order('created_at', { ascending: true });
      if (error) throw new Error(error.message);
      return (data || []).map(mapProfileRow);
    },

    async addJobComment(payload) {
      const sb = getClient();
      const profile = await getCurrentProfile();
      if (!profile) return { success: false, message: 'Sesi tidak valid.' };

      const newId = 'c_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
      const { error } = await sb.from('comments').insert({
        id: newId,
        card_key: payload.card_key || '',
        divisi_id: String(payload.divisi_id || ''),
        job_name: payload.job_name || 'Semua Pekerjaan',
        user_id: profile.id,
        text: String(payload.text || '').trim(),
        parent_id: payload.parent_id || '',
        likes: 0,
        timestamp: new Date().toISOString()
      });
      if (error) return { success: false, message: error.message };
      return { success: true, id: newId, message: 'Komentar / review berhasil dikirim!' };
    },

    async toggleCommentLike(payload) {
      const sb = getClient();
      const { data, error } = await sb.rpc('toggle_comment_like', {
        p_comment_id: String(payload.commentId),
        p_is_liked: Boolean(payload.isLiked)
      });
      if (error) return { success: false, message: error.message };
      return { success: true, likes: Number(data) || 0 };
    },

    async clearDummyDataExceptUsers() {
      const sb = getClient();
      const { data, error } = await sb.rpc('clear_dummy_data_except_users');
      if (error) return { success: false, message: error.message };
      return { success: true, message: data || 'Data dummy berhasil dibersihkan!' };
    },

    async generateFullDummyData() {
      const sb = getClient();
      const { data, error } = await sb.rpc('generate_full_dummy_data');
      if (error) return { success: false, message: error.message };
      return { success: true, message: data || 'Data dummy lengkap berhasil di-generate!' };
    }
  };

  window.SDMR_API = {
    isConfigured,
    getClient,
    getCurrentProfile,
    async call(action, ...args) {
      const fn = handlers[action];
      if (!fn) throw new Error('Aksi API tidak dikenali: ' + action);
      return await fn(...args);
    },
    async getActiveSessionUser() {
      if (!isConfigured()) return null;
      const sb = getClient();
      const { data } = await sb.auth.getSession();
      if (!data || !data.session) return null;
      const profile = await getCurrentProfile();
      if (!profile || canonicalRole(profile.role) === 'Pending') {
        await sb.auth.signOut();
        return null;
      }
      return { token: data.session.access_token, user: profile };
    },
    async fetchTables(tableNames) {
      const sb = getClient();
      const allowed = [
        'master_psm', 'master_region', 'master_pt', 'master_estate', 'master_divisi', 'master_job',
        'logs', 'comments', 'targets_spk', 'documents_spk', 'field_photos', 'profiles'
      ];
      const unique = [...new Set((tableNames || []).filter((t) => allowed.includes(t)))];
      if (unique.length === 0) return {};

      const queryFor = (tbl) => {
        if (tbl === 'logs') return sb.from('logs').select('*').order('date', { ascending: false });
        if (tbl === 'comments') return sb.from('comments').select('*').order('timestamp', { ascending: true });
        if (tbl === 'documents_spk') return sb.from('documents_spk').select('*').order('uploaded_at', { ascending: false });
        if (tbl === 'field_photos') return sb.from('field_photos').select('*').order('uploaded_at', { ascending: false });
        if (tbl === 'profiles') return sb.from('profiles').select('id, username, email, role, request_role').order('created_at', { ascending: true });
        return sb.from(tbl).select('*').order('id');
      };

      const responses = await Promise.all(unique.map((t) => queryFor(t)));
      const out = {};
      unique.forEach((tbl, idx) => {
        const res = responses[idx];
        if (res.error) throw new Error(res.error.message);
        if (tbl === 'comments') {
          out[tbl] = (res.data || []).map((c) => ({
            id: String(c.id),
            card_key: String(c.card_key || ''),
            divisi_id: String(c.divisi_id || ''),
            job_name: String(c.job_name || 'Semua Pekerjaan'),
            user_id: String(c.user_id || ''),
            text: String(c.text || ''),
            parent_id: String(c.parent_id || ''),
            likes: Number(c.likes) || 0,
            timestamp: c.timestamp ? new Date(c.timestamp).toISOString() : new Date().toISOString()
          }));
        } else if (tbl === 'profiles') {
          out[tbl] = (res.data || []).map(mapProfileRow);
        } else {
          out[tbl] = normalizeRows(res.data);
        }
      });
      return out;
    },

    subscribeRealtime(onTablesChanged) {
      if (!getConfig().ENABLE_REALTIME || !isConfigured()) return;
      const sb = getClient();
      if (_realtimeChannel) {
        try { sb.removeChannel(_realtimeChannel); } catch (e) {}
      }
      let timer = null;
      const pendingTables = new Set();
      const notifyFor = (tableName) => {
        pendingTables.add(tableName);
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          const changed = Array.from(pendingTables);
          pendingTables.clear();
          if (typeof onTablesChanged === 'function' && changed.length > 0) {
            onTablesChanged(changed);
          }
        }, 800);
      };
      _realtimeChannel = sb
        .channel('sdmr-live-updates')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'logs' }, () => notifyFor('logs'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'comments' }, () => notifyFor('comments'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'targets_spk' }, () => notifyFor('targets_spk'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'field_photos' }, () => notifyFor('field_photos'))
        .on('postgres_changes', { event: '*', schema: 'public', table: 'documents_spk' }, () => notifyFor('documents_spk'))
        .subscribe();
    }
  };
})();
