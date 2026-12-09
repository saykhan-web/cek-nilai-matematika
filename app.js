/**
 * MathGrade — Aplikasi Portal Nilai Matematika & E-Rapor
 * Mode Paket: SUPABASE
 * Mendukung Penyimpanan Otomatis & Sinkronisasi 2-Arah (Offline Laragon <-> Online Supabase)
 */

const APP_MODE = "supabase"; // 'supabase' atau 'laragon'
const LOCAL_STORAGE_KEY = "mathgrade_db_v3_supabase";

// State Global
let db = {
  settings: {
    schoolName: "SMA Negeri 1 Nusantara",
    teacherName: "Budi Santoso, S.Pd., M.Mat.",
    teacherNip: "19850412 201001 1 012",
    academicYear: "2026/2027",
    semester: "Ganjil",
    teacherPin: "123456",
    supabaseUrl: (typeof SUPABASE_CONFIG !== "undefined" && SUPABASE_CONFIG.url) ? SUPABASE_CONFIG.url : "",
    supabaseAnonKey: (typeof SUPABASE_CONFIG !== "undefined" && SUPABASE_CONFIG.anonKey) ? SUPABASE_CONFIG.anonKey : "",
    lastSyncAt: "",
    updated_at: new Date().toISOString()
  },
  classes: [],
  students: []
};

let currentView = "student-portal";
let isTeacherUnlocked = false;
let pendingViewAfterPin = null;
let selectedClassId = null;
let inputSubMode = "matrix"; // 'matrix' | 'single'
let selectedStudentIndex = 0;
let importStudentPreview = [];
let importGradePreview = [];

// Data Bawaan Awal (Jika database masih kosong)
function getSeedData() {
  const now = new Date().toISOString();
  return {
    settings: {
      schoolName: "SMA Negeri 1 Nusantara",
      teacherName: "Budi Santoso, S.Pd., M.Mat.",
      teacherNip: "19850412 201001 1 012",
      academicYear: "2026/2027",
      semester: "Ganjil",
      teacherPin: "123456",
      supabaseUrl: (typeof SUPABASE_CONFIG !== "undefined" && SUPABASE_CONFIG.url) ? SUPABASE_CONFIG.url : "",
      supabaseAnonKey: (typeof SUPABASE_CONFIG !== "undefined" && SUPABASE_CONFIG.anonKey) ? SUPABASE_CONFIG.anonKey : "",
      lastSyncAt: "",
      updated_at: now
    },
    classes: [
      {
        id: "cls-x-ipa-1",
        name: "X IPA 1",
        kkm: 75,
        status: "Sementara",
        assessments: [
          { id: "a1", name: "Tugas Harian", weight: 20 },
          { id: "a2", name: "Kuis Aljabar", weight: 15 },
          { id: "a3", name: "PH 1", weight: 20 },
          { id: "a4", name: "PTS", weight: 20 },
          { id: "a5", name: "PAS", weight: 25 }
        ],
        updated_at: now,
        deleted_at: null
      },
      {
        id: "cls-xi-mipa-1",
        name: "XI MIPA 1",
        kkm: 78,
        status: "Final",
        assessments: [
          { id: "b1", name: "Tugas & Portofolio", weight: 25 },
          { id: "b2", name: "Ulangan Harian", weight: 25 },
          { id: "b3", name: "PTS", weight: 20 },
          { id: "b4", name: "PAS", weight: 30 }
        ],
        updated_at: now,
        deleted_at: null
      }
    ],
    students: [
      {
        id: "std-1001",
        nis: "20261001",
        nisn: "0081234501",
        name: "Ahmad Fauzan",
        gender: "L",
        class_id: "cls-x-ipa-1",
        scores: { a1: 88, a2: 85, a3: 82, a4: 84, a5: 86 },
        note: "Sangat aktif dalam pemecahan soal matriks.",
        updated_at: now,
        deleted_at: null
      },
      {
        id: "std-1002",
        nis: "20261002",
        nisn: "0081234502",
        name: "Siti Nurhaliza",
        gender: "P",
        class_id: "cls-x-ipa-1",
        scores: { a1: 92, a2: 90, a3: 94, a4: 89, a5: 93 },
        note: "Pertahankan prestasi yang sangat baik.",
        updated_at: now,
        deleted_at: null
      },
      {
        id: "std-1003",
        nis: "20261003",
        nisn: "0081234503",
        name: "Dimas Pratama",
        gender: "L",
        class_id: "cls-x-ipa-1",
        scores: { a1: 72, a2: 68, a3: 70, a4: 74, a5: 71 },
        note: "Perlu latihan tambahan pada materi eksponen dan logaritma.",
        updated_at: now,
        deleted_at: null
      },
      {
        id: "std-2001",
        nis: "20252001",
        nisn: "0079876501",
        name: "Nabila Putri",
        gender: "P",
        class_id: "cls-xi-mipa-1",
        scores: { b1: 90, b2: 88, b3: 86, b4: 91 },
        note: "Menguasai konsep turunan dan integral dengan sangat baik.",
        updated_at: now,
        deleted_at: null
      }
    ]
  };
}

// ==============================================================================
// STORAGE ENGINE (LARAGON MYSQL API vs SUPABASE CLOUD + LOCAL CACHE)
// ==============================================================================
async function initStorage() {
  setSyncStatus("Memuat data...", "text-warning");
  if (APP_MODE === "laragon") {
    try {
      const res = await fetch("api/data.php?action=load");
      const json = await res.json();
      if (json.success && json.data) {
        db.settings = { ...db.settings, ...json.data.settings };
        db.classes = json.data.classes || [];
        db.students = json.data.students || [];
        if (db.classes.length === 0) {
          const seed = getSeedData();
          db = seed;
          await persistAllToBackend();
        }
        saveLocalCache();
        setSyncStatus("Terhubung MySQL Laragon", "text-success");
      } else {
        throw new Error(json.message || "Gagal memuat dari MySQL");
      }
    } catch (err) {
      console.warn("Fallback ke cache lokal:", err);
      loadLocalCache();
      setSyncStatus("Mode Offline Cache", "text-warning");
    }
  } else {
    // Mode Supabase
    loadLocalCache();
    if (db.classes.length === 0) {
      db = getSeedData();
      saveLocalCache();
    }
    if (hasSupabaseConfig()) {
      try {
        await syncWithSupabase("auto", true);
        setSyncStatus("Terhubung Supabase Cloud", "text-success");
      } catch (e) {
        console.warn("Supabase offline, memakai cache lokal:", e);
        setSyncStatus("Offline (Cache Lokal)", "text-warning");
      }
    } else {
      setSyncStatus("Supabase belum dikonfigurasi", "text-warning");
    }
  }

  const activeClasses = getActiveClasses();
  if (activeClasses.length > 0 && !selectedClassId) {
    selectedClassId = activeClasses[0].id;
  }
  updateTopbarInfo();
  renderCurrentView();
}

function saveLocalCache() {
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(db));
}

function loadLocalCache() {
  const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      db.settings = { ...db.settings, ...(parsed.settings || {}) };
      db.classes = parsed.classes || [];
      db.students = parsed.students || [];
    } catch (e) {
      db = getSeedData();
    }
  } else {
    db = getSeedData();
  }
}

async function persistAllToBackend() {
  saveLocalCache();
  updateTopbarInfo();
  if (APP_MODE === "laragon") {
    try {
      setSyncStatus("Menyimpan ke MySQL...", "text-info");
      const res = await fetch("api/data.php?action=save_all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(db)
      });
      const json = await res.json();
      if (json.success) {
        setSyncStatus("Tersimpan di MySQL Laragon", "text-success");
      } else {
        setSyncStatus("Gagal simpan MySQL", "text-danger");
      }
    } catch (e) {
      setSyncStatus("Tersimpan Lokal (MySQL Offline)", "text-warning");
    }
  } else {
    // Mode Supabase: auto push jika online
    if (hasSupabaseConfig() && navigator.onLine) {
      try {
        setSyncStatus("Menyimpan ke Supabase...", "text-info");
        await pushToSupabase();
        setSyncStatus("Tersimpan di Supabase", "text-success");
      } catch (e) {
        setSyncStatus("Tersimpan Lokal (Menunggu Koneksi)", "text-warning");
      }
    } else {
      setSyncStatus("Tersimpan di Cache Lokal", "text-warning");
    }
  }
}

// ==============================================================================
// SUPABASE TWO-WAY SYNC ENGINE (Dipakai oleh Paket 1 & Paket 2!)
// ==============================================================================
function hasSupabaseConfig() {
  return Boolean(db.settings.supabaseUrl && db.settings.supabaseAnonKey);
}

function getSupabaseHeaders() {
  return {
    "apikey": db.settings.supabaseAnonKey.trim(),
    "Authorization": "Bearer " + db.settings.supabaseAnonKey.trim(),
    "Content-Type": "application/json",
    "Prefer": "resolution=merge-duplicates,return=representation"
  };
}

function getSupabaseBaseUrl() {
  return db.settings.supabaseUrl.trim().replace(/\/$/, "") + "/rest/v1";
}

async function fetchFromSupabase() {
  const baseUrl = getSupabaseBaseUrl();
  const headers = getSupabaseHeaders();
  const [resSettings, resClasses, resStudents] = await Promise.all([
    fetch(`${baseUrl}/settings?select=*`, { headers }),
    fetch(`${baseUrl}/classes?select=*`, { headers }),
    fetch(`${baseUrl}/students?select=*`, { headers })
  ]);
  if (!resSettings.ok || !resClasses.ok || !resStudents.ok) {
    throw new Error("Gagal mengambil data dari Supabase. Periksa URL, Anon Key, atau tabel SQL.");
  }
  const settingsRows = await resSettings.json();
  const classesRows = await resClasses.json();
  const studentsRows = await resStudents.json();
  return { settingsRows, classesRows, studentsRows };
}

async function pushToSupabase() {
  const baseUrl = getSupabaseBaseUrl();
  const headers = getSupabaseHeaders();

  // 1. Settings
  const settingsPayload = [
    { key: "schoolName", value: db.settings.schoolName || "", updated_at: db.settings.updated_at || new Date().toISOString() },
    { key: "teacherName", value: db.settings.teacherName || "", updated_at: db.settings.updated_at || new Date().toISOString() },
    { key: "teacherNip", value: db.settings.teacherNip || "", updated_at: db.settings.updated_at || new Date().toISOString() },
    { key: "academicYear", value: db.settings.academicYear || "", updated_at: db.settings.updated_at || new Date().toISOString() },
    { key: "semester", value: db.settings.semester || "", updated_at: db.settings.updated_at || new Date().toISOString() },
    { key: "teacherPin", value: db.settings.teacherPin || "123456", updated_at: db.settings.updated_at || new Date().toISOString() }
  ];

  await fetch(`${baseUrl}/settings?on_conflict=key`, {
    method: "POST",
    headers,
    body: JSON.stringify(settingsPayload)
  });

  // 2. Classes
  if (db.classes.length > 0) {
    const classPayload = db.classes.map(c => ({
      id: c.id,
      name: c.name,
      kkm: Number(c.kkm || 75),
      status: c.status || "Sementara",
      assessments: c.assessments || [],
      updated_at: c.updated_at || new Date().toISOString(),
      deleted_at: c.deleted_at || null
    }));
    const resC = await fetch(`${baseUrl}/classes?on_conflict=id`, {
      method: "POST",
      headers,
      body: JSON.stringify(classPayload)
    });
    if (!resC.ok) throw new Error("Gagal mengirim data kelas ke Supabase.");
  }

  // 3. Students
  if (db.students.length > 0) {
    const studentPayload = db.students.map(s => ({
      id: s.id,
      nis: String(s.nis),
      nisn: String(s.nisn || ""),
      name: s.name,
      gender: s.gender || "L",
      class_id: s.class_id,
      scores: s.scores || {},
      note: s.note || "",
      updated_at: s.updated_at || new Date().toISOString(),
      deleted_at: s.deleted_at || null
    }));
    const resS = await fetch(`${baseUrl}/students?on_conflict=id`, {
      method: "POST",
      headers,
      body: JSON.stringify(studentPayload)
    });
    if (!resS.ok) throw new Error("Gagal mengirim data siswa ke Supabase.");
  }
}

async function syncWithSupabase(direction = "auto", silent = false) {
  if (!hasSupabaseConfig()) {
    if (!silent) showToast("Harap isi Supabase URL & Anon Key terlebih dahulu di menu Sinkronisasi.", "warning");
    return;
  }
  if (!navigator.onLine) {
    if (!silent) showToast("Perangkat sedang offline. Sambungkan internet untuk sinkronisasi.", "danger");
    return;
  }

  try {
    setSyncStatus("Menyinkronkan...", "text-info");
    const remote = await fetchFromSupabase();

    // Map remote data
    const remoteClassesMap = new Map(remote.classesRows.map(c => [c.id, c]));
    const remoteStudentsMap = new Map(remote.studentsRows.map(s => [s.id, s]));
    const localClassesMap = new Map(db.classes.map(c => [c.id, c]));
    const localStudentsMap = new Map(db.students.map(s => [s.id, s]));

    if (direction === "pull") {
      // Timpa lokal dengan data terbaru dari Supabase
      if (remote.classesRows.length > 0) db.classes = remote.classesRows;
      if (remote.studentsRows.length > 0) db.students = remote.studentsRows;
      remote.settingsRows.forEach(r => {
        if (r.key && r.value !== undefined) db.settings[r.key] = r.value;
      });
    } else if (direction === "push") {
      // Kirim paksa seluruh data lokal ke Supabase
      await pushToSupabase();
    } else {
      // AUTO 2-WAY MERGE BERDASARKAN TIMESTAMP updated_at TERBARU
      const mergedClasses = new Map();
      const allClassIds = new Set([...localClassesMap.keys(), ...remoteClassesMap.keys()]);
      allClassIds.forEach(id => {
        const loc = localClassesMap.get(id);
        const rem = remoteClassesMap.get(id);
        if (loc && !rem) mergedClasses.set(id, loc);
        else if (!loc && rem) mergedClasses.set(id, rem);
        else {
          const tLoc = new Date(loc.updated_at || 0).getTime();
          const tRem = new Date(rem.updated_at || 0).getTime();
          mergedClasses.set(id, tLoc >= tRem ? loc : rem);
        }
      });
      db.classes = Array.from(mergedClasses.values());

      const mergedStudents = new Map();
      const allStudentIds = new Set([...localStudentsMap.keys(), ...remoteStudentsMap.keys()]);
      allStudentIds.forEach(id => {
        const loc = localStudentsMap.get(id);
        const rem = remoteStudentsMap.get(id);
        if (loc && !rem) mergedStudents.set(id, loc);
        else if (!loc && rem) mergedStudents.set(id, rem);
        else {
          const tLoc = new Date(loc.updated_at || 0).getTime();
          const tRem = new Date(rem.updated_at || 0).getTime();
          mergedStudents.set(id, tLoc >= tRem ? loc : rem);
        }
      });
      db.students = Array.from(mergedStudents.values());

      // Merge settings if remote is newer
      remote.settingsRows.forEach(r => {
        const tLoc = new Date(db.settings.updated_at || 0).getTime();
        const tRem = new Date(r.updated_at || 0).getTime();
        if (tRem > tLoc && r.key && r.value !== undefined) {
          db.settings[r.key] = r.value;
        }
      });

      // Push hasil merge kembali ke Supabase agar kedua sisi identik
      await pushToSupabase();
    }

    db.settings.lastSyncAt = new Date().toLocaleString("id-ID");
    saveLocalCache();

    // Jika mode Laragon, simpan hasil merge ke MySQL lokal juga!
    if (APP_MODE === "laragon") {
      await fetch("api/data.php?action=save_all", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(db)
      });
    }

    setSyncStatus("Tersinkronisasi (" + new Date().toLocaleTimeString("id-ID", {hour:'2-digit', minute:'2-digit'}) + ")", "text-success");
    if (!silent) {
      showToast("Sinkronisasi 2-arah berhasil! Data offline dan online kini sama.", "success");
      renderCurrentView();
    }
  } catch (err) {
    console.error(err);
    setSyncStatus("Gagal Sinkronisasi", "text-danger");
    if (!silent) showToast("Error Sinkronisasi: " + err.message, "danger");
  }
}

function quickSyncAction() {
  if (hasSupabaseConfig()) {
    syncWithSupabase("auto", false);
  } else {
    navigateTo("sync-cloud");
  }
}

// ==============================================================================
// HELPER KALKULASI NILAI MATEMATIKA
// ==============================================================================
function getActiveClasses() {
  return db.classes.filter(c => !c.deleted_at);
}

function getActiveStudents(classId = null) {
  return db.students.filter(s => !s.deleted_at && (!classId || s.class_id === classId));
}

function calculateFinalScore(student, cls) {
  if (!cls || !cls.assessments || cls.assessments.length === 0) return 0;
  let total = 0;
  cls.assessments.forEach(a => {
    const raw = Number(student.scores?.[a.id] ?? 0);
    total += (raw * Number(a.weight || 0)) / 100;
  });
  return Math.round(total * 100) / 100;
}

function getPredicate(score, kkm = 75) {
  if (score >= 90) return { grade: "A", label: "Sangat Baik", badge: "bg-success" };
  if (score >= 80) return { grade: "B", label: "Baik", badge: "bg-primary" };
  if (score >= kkm) return { grade: "C", label: "Cukup (Tuntas)", badge: "bg-info text-dark" };
  return { grade: "D", label: "Perlu Bimbingan", badge: "bg-danger" };
}

function generateCompetencyDescription(student, cls, finalScore) {
  const pred = getPredicate(finalScore, cls.kkm);
  const sorted = [...cls.assessments].sort((a, b) => (student.scores?.[b.id] || 0) - (student.scores?.[a.id] || 0));
  const best = sorted[0]?.name || "materi inti";
  const lowest = sorted[sorted.length - 1]?.name || "materi lanjutan";
  if (finalScore >= 90) {
    return `Menunjukkan penguasaan sangat baik dalam mata pelajaran Matematika, khususnya pada ${best}.`;
  } else if (finalScore >= cls.kkm) {
    return `Menunjukkan penguasaan baik pada ${best}, namun perlu peningkatan konsistensi pada ${lowest}.`;
  }
  return `Memerlukan bimbingan dan latihan lebih lanjut pada kompetensi ${lowest} untuk mencapai KKM (${cls.kkm}).`;
}

// ==============================================================================
// NAVIGATION & SIDEBAR
// ==============================================================================
function toggleSidebar() {
  const sidebar = document.getElementById("sidebar");
  const wrapper = document.getElementById("main-wrapper");
  if (window.innerWidth < 992) {
    sidebar.classList.toggle("mobile-open");
  } else {
    sidebar.classList.toggle("collapsed");
    wrapper.classList.toggle("expanded");
  }
}

function navigateTo(view) {
  const protectedViews = ["dashboard", "input-grades", "import-data", "manage-classes", "export-erapor", "sync-cloud", "settings"];
  if (protectedViews.includes(view) && !isTeacherUnlocked) {
    pendingViewAfterPin = view;
    document.getElementById("pin-input").value = "";
    document.getElementById("pin-error").classList.add("d-none");
    const modal = new bootstrap.Modal(document.getElementById("pinModal"));
    modal.show();
    setTimeout(() => document.getElementById("pin-input").focus(), 300);
    return;
  }

  currentView = view;
  document.querySelectorAll(".sidebar-link").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.view === view);
  });
  if (window.innerWidth < 992) {
    document.getElementById("sidebar").classList.remove("mobile-open");
  }
  renderCurrentView();
}

function verifyPin() {
  const input = document.getElementById("pin-input").value.trim();
  if (input === String(db.settings.teacherPin || "123456")) {
    isTeacherUnlocked = true;
    document.getElementById("lock-badge").className = "badge bg-success";
    document.getElementById("lock-badge").textContent = "Terbuka";
    document.getElementById("btn-logout-teacher").classList.remove("d-none");
    bootstrap.Modal.getInstance(document.getElementById("pinModal")).hide();
    showToast("Akses Portal Guru dibuka.", "success");
    if (pendingViewAfterPin) {
      navigateTo(pendingViewAfterPin);
      pendingViewAfterPin = null;
    }
  } else {
    document.getElementById("pin-error").classList.remove("d-none");
  }
}

function logoutTeacher() {
  isTeacherUnlocked = false;
  document.getElementById("lock-badge").className = "badge bg-warning text-dark";
  document.getElementById("lock-badge").textContent = "Terkunci";
  document.getElementById("btn-logout-teacher").classList.add("d-none");
  navigateTo("student-portal");
  showToast("Menu guru dikunci kembali.", "info");
}

function setSyncStatus(text, colorClass) {
  const el = document.getElementById("sync-status-mini");
  if (el) el.innerHTML = `<i class="bi bi-circle-fill ${colorClass} me-1" style="font-size:0.55rem;"></i> ${text}`;
}

function updateTopbarInfo() {
  document.getElementById("topbar-school").textContent = db.settings.schoolName || "Sekolah";
  document.getElementById("topbar-subtitle").textContent = `Semester ${db.settings.semester} • Tahun Ajaran ${db.settings.academicYear}`;
}

function showToast(msg, type = "primary") {
  const container = document.getElementById("toast-container");
  const id = "toast-" + Date.now();
  const html = `
    <div id="${id}" class="toast align-items-center text-bg-${type} border-0 show" role="alert">
      <div class="d-flex">
        <div class="toast-body">${msg}</div>
        <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button>
      </div>
    </div>`;
  container.insertAdjacentHTML("beforeend", html);
  setTimeout(() => document.getElementById(id)?.remove(), 4000);
}

// ==============================================================================
// VIEW ROUTER
// ==============================================================================
function renderCurrentView() {
  const container = document.getElementById("app-content");
  const titles = {
    "student-portal": "Portal Cek Nilai Matematika Siswa",
    "dashboard": "Dashboard & Statistik Guru",
    "input-grades": "Input & Kelola Nilai Siswa",
    "import-data": "Import Data Siswa & Nilai Excel/CSV",
    "manage-classes": "Kelola Kelas & Bobot Penilaian (Total 100%)",
    "export-erapor": "Ekspor Excel Siap Salin E-Rapor",
    "sync-cloud": "Sinkronisasi 2-Arah (Offline Laragon ↔ Online Supabase)",
    "settings": "Pengaturan Akademik & Keamanan"
  };
  document.getElementById("topbar-title").textContent = titles[currentView] || "MathGrade";

  switch (currentView) {
    case "student-portal": renderStudentPortal(container); break;
    case "dashboard": renderDashboard(container); break;
    case "input-grades": renderInputGrades(container); break;
    case "import-data": renderImportData(container); break;
    case "manage-classes": renderManageClasses(container); break;
    case "export-erapor": renderExportErapor(container); break;
    case "sync-cloud": renderSyncCloud(container); break;
    case "settings": renderSettings(container); break;
  }
}

// ==============================================================================
// 1. PORTAL CEK NILAI SISWA
// ==============================================================================
function renderStudentPortal(container) {
  const sampleStudents = getActiveStudents().slice(0, 3);
  container.innerHTML = `
    <div class="row justify-content-center">
      <div class="col-lg-9">
        <div class="hero-student p-4 p-md-5 mb-4 shadow-sm no-print">
          <div class="row align-items-center">
            <div class="col-md-8">
              <span class="badge bg-white text-primary fw-semibold mb-2">Transparansi Nilai Matematika</span>
              <h3 class="fw-bold mb-2">Cek Hasil Belajar Matematika Anda</h3>
              <p class="mb-0 opacity-90">Masukkan <strong>NIS</strong> atau <strong>NISN</strong> untuk melihat rincian perolehan nilai setiap penilaian, bobot persentase, serta status ketuntasan KKM.</p>
            </div>
            <div class="col-md-4 text-md-end mt-3 mt-md-0">
              <div class="bg-white bg-opacity-10 rounded-3 p-3 d-inline-block text-start">
                <small class="d-block opacity-75">Guru Pengampu:</small>
                <strong class="d-block">${db.settings.teacherName}</strong>
              </div>
            </div>
          </div>

          <div class="card border-0 shadow mt-4">
            <div class="card-body p-3">
              <div class="input-group input-group-lg">
                <span class="input-group-text bg-white border-0"><i class="bi bi-person-badge text-primary"></i></span>
                <input type="text" id="student-search-input" class="form-control border-0" placeholder="Ketik NIS atau NISN (Contoh: 20261001)..." onkeyup="if(event.key==='Enter') searchStudentResult()" />
                <button class="btn btn-primary px-4 fw-semibold" onclick="searchStudentResult()">
                  <i class="bi bi-search me-1"></i> Cek Nilai
                </button>
              </div>
            </div>
          </div>

          ${sampleStudents.length > 0 ? `
          <div class="mt-3 d-flex flex-wrap align-items-center gap-2">
            <small class="opacity-75">Uji Cepat NIS:</small>
            ${sampleStudents.map(s => `<button class="btn btn-sm btn-outline-light rounded-pill" onclick="document.getElementById('student-search-input').value='${s.nis}';searchStudentResult()">${s.nis} (${s.name.split(' ')[0]})</button>`).join("")}
          </div>` : ""}
        </div>

        <div id="student-result-area"></div>
      </div>
    </div>
  `;
}

function searchStudentResult() {
  const query = document.getElementById("student-search-input").value.trim().toLowerCase();
  const resultArea = document.getElementById("student-result-area");
  if (!query) {
    resultArea.innerHTML = `<div class="alert alert-warning">Silakan masukkan NIS atau NISN terlebih dahulu.</div>`;
    return;
  }

  const student = getActiveStudents().find(s => String(s.nis).toLowerCase() === query || String(s.nisn).toLowerCase() === query);
  if (!student) {
    resultArea.innerHTML = `
      <div class="card card-modern p-4 text-center">
        <i class="bi bi-emoji-frown fs-1 text-muted mb-2"></i>
        <h5>Data Siswa Tidak Ditemukan</h5>
        <p class="text-muted mb-0">NIS/NISN <strong>${query}</strong> tidak terdaftar. Pastikan nomor yang dimasukkan benar atau hubungi guru matematika.</p>
      </div>`;
    return;
  }

  const cls = getActiveClasses().find(c => c.id === student.class_id);
  if (!cls) {
    resultArea.innerHTML = `<div class="alert alert-danger">Data kelas untuk siswa ini tidak ditemukan.</div>`;
    return;
  }

  const finalScore = calculateFinalScore(student, cls);
  const pred = getPredicate(finalScore, cls.kkm);
  const isPass = finalScore >= cls.kkm;

  resultArea.innerHTML = `
    <div class="card card-modern overflow-hidden mb-4">
      <div class="card-header bg-white py-3 d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div>
          <span class="badge ${cls.status === 'Final' ? 'bg-success' : 'bg-warning text-dark'} mb-1">
            Status Nilai: ${cls.status}
          </span>
          <h5 class="mb-0 fw-bold">${student.name}</h5>
          <small class="text-muted">NIS: ${student.nis} | NISN: ${student.nisn || '-'} | Kelas: <strong>${cls.name}</strong></small>
        </div>
        <button class="btn btn-outline-secondary btn-sm no-print" onclick="window.print()">
          <i class="bi bi-printer me-1"></i> Cetak Slip Nilai
        </button>
      </div>
      <div class="card-body p-4">
        <div class="row g-3 mb-4">
          <div class="col-6 col-md-3">
            <div class="p-3 rounded-3 bg-primary-subtle text-primary text-center h-100">
              <small class="d-block fw-semibold">NILAI AKHIR</small>
              <div class="display-6 fw-bold my-1">${finalScore.toFixed(2)}</div>
              <small>Bulat Rapor: <strong>${Math.round(finalScore)}</strong></small>
            </div>
          </div>
          <div class="col-6 col-md-3">
            <div class="p-3 rounded-3 bg-light text-center h-100 border">
              <small class="d-block text-muted fw-semibold">PREDIKAT</small>
              <div class="display-6 fw-bold my-1">${pred.grade}</div>
              <span class="badge ${pred.badge}">${pred.label}</span>
            </div>
          </div>
          <div class="col-6 col-md-3">
            <div class="p-3 rounded-3 bg-light text-center h-100 border">
              <small class="d-block text-muted fw-semibold">KKM KELAS</small>
              <div class="display-6 fw-bold my-1">${cls.kkm}</div>
              <small class="text-muted">Standar Ketuntasan</small>
            </div>
          </div>
          <div class="col-6 col-md-3">
            <div class="p-3 rounded-3 ${isPass ? 'bg-success-subtle text-success' : 'bg-danger-subtle text-danger'} text-center h-100">
              <small class="d-block fw-semibold">KETERANGAN</small>
              <div class="fs-4 fw-bold my-2">${isPass ? 'TUNTAS' : 'REMEDIAL'}</div>
              <small>${isPass ? 'Memenuhi KKM' : 'Belum Mencapai KKM'}</small>
            </div>
          </div>
        </div>

        <h6 class="fw-bold mb-3"><i class="bi bi-list-check me-2 text-primary"></i>Rincian Komponen Penilaian</h6>
        <div class="table-responsive">
          <table class="table table-bordered align-middle">
            <thead class="table-light">
              <tr>
                <th>Komponen Penilaian</th>
                <th class="text-center">Bobot</th>
                <th class="text-center">Nilai Diperoleh</th>
                <th class="text-center">Kontribusi Poin</th>
                <th style="width:28%;">Capaian</th>
              </tr>
            </thead>
            <tbody>
              ${cls.assessments.map(a => {
                const val = Number(student.scores?.[a.id] ?? 0);
                const contrib = ((val * Number(a.weight)) / 100).toFixed(2);
                const barColor = val >= cls.kkm ? "bg-success" : "bg-danger";
                return `
                  <tr>
                    <td class="fw-semibold">${a.name}</td>
                    <td class="text-center"><span class="badge bg-secondary-subtle text-dark">${a.weight}%</span></td>
                    <td class="text-center fw-bold fs-6">${val}</td>
                    <td class="text-center text-primary fw-semibold">+${contrib}</td>
                    <td>
                      <div class="progress" style="height: 8px;">
                        <div class="progress-bar ${barColor}" style="width: ${Math.min(100, val)}%"></div>
                      </div>
                    </td>
                  </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>

        <div class="alert alert-light border mt-3 mb-0">
          <strong><i class="bi bi-chat-left-text me-1 text-primary"></i>Catatan Guru Matematika:</strong><br/>
          <span>${student.note || generateCompetencyDescription(student, cls, finalScore)}</span>
        </div>
      </div>
    </div>
  `;
}

// ==============================================================================
// 2. DASHBOARD GURU
// ==============================================================================
function renderDashboard(container) {
  const classes = getActiveClasses();
  const students = getActiveStudents();
  let totalScore = 0;
  let passCount = 0;

  students.forEach(s => {
    const cls = classes.find(c => c.id === s.class_id);
    if (cls) {
      const sc = calculateFinalScore(s, cls);
      totalScore += sc;
      if (sc >= cls.kkm) passCount++;
    }
  });

  const avgAll = students.length ? (totalScore / students.length).toFixed(2) : "0.00";
  const passPct = students.length ? Math.round((passCount / students.length) * 100) : 0;

  container.innerHTML = `
    <div class="row g-3 mb-4">
      <div class="col-6 col-xl-3">
        <div class="card card-modern p-3 h-100">
          <small class="text-muted fw-semibold">TOTAL KELAS DIAJAR</small>
          <div class="d-flex align-items-center justify-content-between mt-2">
            <h2 class="fw-bold mb-0">${classes.length}</h2>
            <span class="bg-primary-subtle text-primary p-2 rounded-3"><i class="bi bi-easel2 fs-4"></i></span>
          </div>
        </div>
      </div>
      <div class="col-6 col-xl-3">
        <div class="card card-modern p-3 h-100">
          <small class="text-muted fw-semibold">TOTAL SISWA AKTIF</small>
          <div class="d-flex align-items-center justify-content-between mt-2">
            <h2 class="fw-bold mb-0">${students.length}</h2>
            <span class="bg-info-subtle text-info p-2 rounded-3"><i class="bi bi-people fs-4"></i></span>
          </div>
        </div>
      </div>
      <div class="col-6 col-xl-3">
        <div class="card card-modern p-3 h-100">
          <small class="text-muted fw-semibold">RATA-RATA NILAI</small>
          <div class="d-flex align-items-center justify-content-between mt-2">
            <h2 class="fw-bold mb-0">${avgAll}</h2>
            <span class="bg-warning-subtle text-warning p-2 rounded-3"><i class="bi bi-graph-up-arrow fs-4"></i></span>
          </div>
        </div>
      </div>
      <div class="col-6 col-xl-3">
        <div class="card card-modern p-3 h-100">
          <small class="text-muted fw-semibold">KETUNTASAN KKM</small>
          <div class="d-flex align-items-center justify-content-between mt-2">
            <h2 class="fw-bold mb-0">${passPct}%</h2>
            <span class="bg-success-subtle text-success p-2 rounded-3"><i class="bi bi-check2-circle fs-4"></i></span>
          </div>
        </div>
      </div>
    </div>

    <div class="card card-modern">
      <div class="card-header bg-white py-3 d-flex justify-content-between align-items-center">
        <h6 class="fw-bold mb-0">Rekapitulasi Per Kelas</h6>
        <button class="btn btn-sm btn-primary" onclick="navigateTo('input-grades')">
          <i class="bi bi-pencil-square me-1"></i> Mulai Input Nilai
        </button>
      </div>
      <div class="table-responsive">
        <table class="table table-hover align-middle mb-0">
          <thead class="table-light">
            <tr>
              <th>Nama Kelas</th>
              <th class="text-center">Jumlah Siswa</th>
              <th class="text-center">Komponen Penilaian</th>
              <th class="text-center">KKM</th>
              <th class="text-center">Rata-rata</th>
              <th class="text-center">Tuntas</th>
              <th class="text-center">Status</th>
            </tr>
          </thead>
          <tbody>
            ${classes.map(c => {
              const clsStudents = getActiveStudents(c.id);
              const avg = clsStudents.length
                ? (clsStudents.reduce((acc, s) => acc + calculateFinalScore(s, c), 0) / clsStudents.length).toFixed(2)
                : "-";
              const tuntas = clsStudents.filter(s => calculateFinalScore(s, c) >= c.kkm).length;
              return `
                <tr>
                  <td class="fw-bold">${c.name}</td>
                  <td class="text-center">${clsStudents.length} siswa</td>
                  <td class="text-center">${c.assessments.map(a => `${a.name} (${a.weight}%)`).join(", ")}</td>
                  <td class="text-center fw-semibold">${c.kkm}</td>
                  <td class="text-center fw-bold text-primary">${avg}</td>
                  <td class="text-center">${tuntas} / ${clsStudents.length}</td>
                  <td class="text-center">
                    <span class="badge ${c.status === 'Final' ? 'bg-success' : 'bg-warning text-dark'}">${c.status}</span>
                  </td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// ==============================================================================
// 3. INPUT NILAI (MODE PER KELAS MATRIKS & MODE PER SISWA)
// ==============================================================================
function renderInputGrades(container) {
  const classes = getActiveClasses();
  if (classes.length === 0) {
    container.innerHTML = `<div class="alert alert-info">Belum ada kelas. Silakan buat kelas terlebih dahulu di menu <strong>Kelas & Bobot</strong>.</div>`;
    return;
  }
  if (!classes.find(c => c.id === selectedClassId)) selectedClassId = classes[0].id;
  const cls = classes.find(c => c.id === selectedClassId);
  const students = getActiveStudents(cls.id);

  container.innerHTML = `
    <div class="card card-modern p-3 mb-3">
      <div class="row g-2 align-items-center">
        <div class="col-md-4">
          <label class="form-label small fw-bold text-muted mb-1">Pilih Kelas:</label>
          <select class="form-select fw-semibold" onchange="selectedClassId=this.value; selectedStudentIndex=0; renderCurrentView()">
            ${classes.map(c => `<option value="${c.id}" ${c.id === cls.id ? 'selected' : ''}>${c.name} (KKM: ${c.kkm} • ${c.status})</option>`).join("")}
          </select>
        </div>
        <div class="col-md-5">
          <label class="form-label small fw-bold text-muted mb-1">Mode Penginputan:</label>
          <div class="btn-group w-100" role="group">
            <button type="button" class="btn ${inputSubMode === 'matrix' ? 'btn-primary' : 'btn-outline-primary'}" onclick="inputSubMode='matrix'; renderCurrentView()">
              <i class="bi bi-table me-1"></i> Per Kelas (Matriks)
            </button>
            <button type="button" class="btn ${inputSubMode === 'single' ? 'btn-primary' : 'btn-outline-primary'}" onclick="inputSubMode='single'; renderCurrentView()">
              <i class="bi bi-person-check me-1"></i> Per Siswa (Fokus)
            </button>
          </div>
        </div>
        <div class="col-md-3 text-md-end mt-3 mt-md-4">
          <button class="btn btn-success w-100" onclick="openAddStudentModal()">
            <i class="bi bi-person-plus me-1"></i> Tambah Siswa
          </button>
        </div>
      </div>
    </div>

    <div id="input-subview-area"></div>

    <!-- Modal Tambah Siswa Cepat -->
    <div class="modal fade" id="addStudentModal" tabindex="-1">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h6 class="modal-title fw-bold">Tambah Siswa ke ${cls.name}</h6>
            <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
          </div>
          <div class="modal-body">
            <div class="mb-2">
              <label class="form-label small fw-bold">NIS *</label>
              <input type="text" id="new-std-nis" class="form-control" placeholder="Contoh: 20261099" />
            </div>
            <div class="mb-2">
              <label class="form-label small fw-bold">NISN</label>
              <input type="text" id="new-std-nisn" class="form-control" placeholder="Contoh: 0081234599" />
            </div>
            <div class="mb-2">
              <label class="form-label small fw-bold">Nama Lengkap *</label>
              <input type="text" id="new-std-name" class="form-control" placeholder="Nama lengkap siswa" />
            </div>
            <div class="mb-2">
              <label class="form-label small fw-bold">Jenis Kelamin</label>
              <select id="new-std-gender" class="form-select">
                <option value="L">Laki-laki (L)</option>
                <option value="P">Perempuan (P)</option>
              </select>
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" data-bs-dismiss="modal">Batal</button>
            <button class="btn btn-primary" onclick="saveNewStudent()">Simpan Siswa</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const subArea = document.getElementById("input-subview-area");
  if (students.length === 0) {
    subArea.innerHTML = `<div class="card card-modern p-5 text-center text-muted">Belum ada siswa di kelas <strong>${cls.name}</strong>. Klik <strong>Tambah Siswa</strong> atau gunakan menu <strong>Import Siswa & Nilai</strong>.</div>`;
    return;
  }

  if (inputSubMode === "matrix") {
    renderMatrixMode(subArea, cls, students);
  } else {
    renderSingleStudentMode(subArea, cls, students);
  }
}

function renderMatrixMode(container, cls, students) {
  container.innerHTML = `
    <div class="card card-modern">
      <div class="card-header bg-white py-3 d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div>
          <h6 class="fw-bold mb-0">Matriks Nilai — ${cls.name}</h6>
          <small class="text-muted">Perubahan nilai otomatis tersimpan dan dihitung sesuai bobot kelas.</small>
        </div>
        <button class="btn btn-primary btn-sm" onclick="persistAllToBackend(); showToast('Seluruh nilai kelas tersimpan!', 'success')">
          <i class="bi bi-cloud-check me-1"></i> Simpan Semua Perubahan
        </button>
      </div>
      <div class="table-responsive">
        <table class="table table-bordered table-hover align-middle mb-0 table-matrix">
          <thead class="table-light">
            <tr>
              <th class="sticky-col" style="min-width:190px;">Nama Siswa / NIS</th>
              ${cls.assessments.map(a => `
                <th class="text-center" style="min-width:95px;">
                  <div>${a.name}</div>
                  <span class="badge bg-primary-subtle text-primary">${a.weight}%</span>
                </th>`).join("")}
              <th class="text-center bg-light">Nilai Akhir</th>
              <th class="text-center bg-light">Predikat</th>
              <th class="text-center bg-light">Status</th>
              <th class="text-center">Aksi</th>
            </tr>
          </thead>
          <tbody>
            ${students.map((s, idx) => {
              const finalSc = calculateFinalScore(s, cls);
              const pred = getPredicate(finalSc, cls.kkm);
              const tuntas = finalSc >= cls.kkm;
              return `
                <tr>
                  <td class="sticky-col">
                    <div class="fw-bold text-dark">${s.name}</div>
                    <small class="text-muted">NIS: ${s.nis}</small>
                  </td>
                  ${cls.assessments.map(a => `
                    <td class="text-center">
                      <input type="number" min="0" max="100" step="0.1"
                        class="form-control form-control-sm score-input mx-auto"
                        value="${s.scores?.[a.id] ?? 0}"
                        onchange="updateStudentScore('${s.id}', '${a.id}', this.value)" />
                    </td>`).join("")}
                  <td class="text-center fw-bold fs-6 text-primary" id="final-${s.id}">${finalSc.toFixed(2)}</td>
                  <td class="text-center" id="pred-${s.id}"><span class="badge ${pred.badge}">${pred.grade}</span></td>
                  <td class="text-center" id="stat-${s.id}">
                    <span class="badge ${tuntas ? 'bg-success-subtle text-success' : 'bg-danger-subtle text-danger'}">${tuntas ? 'Tuntas' : 'Remedial'}</span>
                  </td>
                  <td class="text-center">
                    <button class="btn btn-sm btn-outline-primary me-1" title="Mode Fokus Siswa" onclick="selectedStudentIndex=${idx}; inputSubMode='single'; renderCurrentView()">
                      <i class="bi bi-sliders"></i>
                    </button>
                    <button class="btn btn-sm btn-outline-danger" title="Hapus Siswa" onclick="deleteStudent('${s.id}')">
                      <i class="bi bi-trash"></i>
                    </button>
                  </td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderSingleStudentMode(container, cls, students) {
  if (selectedStudentIndex >= students.length) selectedStudentIndex = 0;
  const student = students[selectedStudentIndex];
  const finalSc = calculateFinalScore(student, cls);
  const pred = getPredicate(finalSc, cls.kkm);

  container.innerHTML = `
    <div class="card card-modern p-4">
      <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 pb-3 mb-3 border-bottom">
        <div class="d-flex align-items-center gap-2">
          <button class="btn btn-outline-secondary btn-sm" ${selectedStudentIndex === 0 ? 'disabled' : ''} onclick="selectedStudentIndex--; renderCurrentView()">
            <i class="bi bi-chevron-left"></i> Sebelumnya
          </button>
          <select class="form-select form-select-sm fw-bold" style="min-width:220px;" onchange="selectedStudentIndex=Number(this.value); renderCurrentView()">
            ${students.map((s, i) => `<option value="${i}" ${i === selectedStudentIndex ? 'selected' : ''}>${i + 1}. ${s.name} (${s.nis})</option>`).join("")}
          </select>
          <button class="btn btn-outline-secondary btn-sm" ${selectedStudentIndex >= students.length - 1 ? 'disabled' : ''} onclick="selectedStudentIndex++; renderCurrentView()">
            Berikutnya <i class="bi bi-chevron-right"></i>
          </button>
        </div>
        <span class="badge bg-primary-subtle text-primary px-3 py-2">Siswa ${selectedStudentIndex + 1} dari ${students.length}</span>
      </div>

      <div class="row g-4">
        <div class="col-lg-8">
          <h6 class="fw-bold mb-3">Input Komponen Nilai — ${student.name}</h6>
          ${cls.assessments.map(a => {
            const val = Number(student.scores?.[a.id] ?? 0);
            const contrib = ((val * Number(a.weight)) / 100).toFixed(2);
            return `
              <div class="p-3 border rounded-3 mb-3 bg-light bg-opacity-50">
                <div class="d-flex justify-content-between align-items-center mb-2">
                  <div>
                    <span class="fw-bold">${a.name}</span>
                    <span class="badge bg-secondary ms-1">Bobot ${a.weight}%</span>
                  </div>
                  <small class="text-primary fw-semibold" id="single-contrib-${a.id}">Kontribusi: +${contrib} poin</small>
                </div>
                <div class="d-flex align-items-center gap-3">
                  <input type="range" class="form-range flex-grow-1" min="0" max="100" step="1"
                    id="range-${a.id}" value="${val}"
                    oninput="syncSingleInput('${student.id}', '${a.id}', this.value, ${a.weight})" />
                  <input type="number" class="form-control fw-bold text-center" style="width:90px;" min="0" max="100" step="0.1"
                    id="num-${a.id}" value="${val}"
                    oninput="syncSingleInput('${student.id}', '${a.id}', this.value, ${a.weight})" />
                </div>
              </div>`;
          }).join("")}

          <div class="mb-3">
            <label class="form-label fw-bold small">Catatan Perkembangan Belajar Siswa:</label>
            <textarea class="form-control" rows="2" onchange="updateStudentNote('${student.id}', this.value)" placeholder="Opsional: catatan khusus untuk siswa...">${student.note || ""}</textarea>
          </div>
        </div>

        <div class="col-lg-4">
          <div class="card bg-primary text-white border-0 p-4 rounded-4 h-100 d-flex flex-column justify-content-between">
            <div>
              <small class="text-uppercase opacity-75 fw-semibold">Pratinjau Nilai Akhir</small>
              <div class="display-3 fw-bold my-2" id="single-final-score">${finalSc.toFixed(2)}</div>
              <div class="mb-3">
                <span class="badge bg-white text-primary fs-6" id="single-pred">Predikat ${pred.grade} (${pred.label})</span>
              </div>
              <p class="small opacity-90">KKM Kelas ${cls.name}: <strong>${cls.kkm}</strong></p>
            </div>
            <div class="d-grid gap-2 mt-4">
              <button class="btn btn-light fw-bold text-primary" onclick="saveAndNextStudent(${students.length})">
                <i class="bi bi-check-circle-fill me-1"></i> Simpan & Lanjut Siswa Berikutnya
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function syncSingleInput(studentId, assessmentId, val, weight) {
  const num = Math.max(0, Math.min(100, Number(val) || 0));
  document.getElementById("range-" + assessmentId).value = num;
  document.getElementById("num-" + assessmentId).value = num;
  document.getElementById("single-contrib-" + assessmentId).textContent = `Kontribusi: +${((num * weight) / 100).toFixed(2)} poin`;
  updateStudentScore(studentId, assessmentId, num, false);
  const student = db.students.find(s => s.id === studentId);
  const cls = db.classes.find(c => c.id === student.class_id);
  const finalSc = calculateFinalScore(student, cls);
  const pred = getPredicate(finalSc, cls.kkm);
  document.getElementById("single-final-score").textContent = finalSc.toFixed(2);
  document.getElementById("single-pred").textContent = `Predikat ${pred.grade} (${pred.label})`;
}

function saveAndNextStudent(totalStudents) {
  persistAllToBackend();
  if (selectedStudentIndex < totalStudents - 1) {
    selectedStudentIndex++;
    renderCurrentView();
    showToast("Nilai tersimpan! Melanjutkan ke siswa berikutnya.", "success");
  } else {
    showToast("Semua siswa di kelas ini telah selesai dinilai!", "success");
  }
}

function updateStudentScore(studentId, assessmentId, value, updateDom = true) {
  const student = db.students.find(s => s.id === studentId);
  if (!student) return;
  if (!student.scores) student.scores = {};
  student.scores[assessmentId] = Math.max(0, Math.min(100, Number(value) || 0));
  student.updated_at = new Date().toISOString();

  if (updateDom) {
    const cls = db.classes.find(c => c.id === student.class_id);
    const finalSc = calculateFinalScore(student, cls);
    const pred = getPredicate(finalSc, cls.kkm);
    const tuntas = finalSc >= cls.kkm;
    const fEl = document.getElementById("final-" + student.id);
    const pEl = document.getElementById("pred-" + student.id);
    const sEl = document.getElementById("stat-" + student.id);
    if (fEl) fEl.textContent = finalSc.toFixed(2);
    if (pEl) pEl.innerHTML = `<span class="badge ${pred.badge}">${pred.grade}</span>`;
    if (sEl) sEl.innerHTML = `<span class="badge ${tuntas ? 'bg-success-subtle text-success' : 'bg-danger-subtle text-danger'}">${tuntas ? 'Tuntas' : 'Remedial'}</span>`;
  }
  persistAllToBackend();
}

function updateStudentNote(studentId, note) {
  const student = db.students.find(s => s.id === studentId);
  if (!student) return;
  student.note = note;
  student.updated_at = new Date().toISOString();
  persistAllToBackend();
}

function openAddStudentModal() {
  new bootstrap.Modal(document.getElementById("addStudentModal")).show();
}

function saveNewStudent() {
  const nis = document.getElementById("new-std-nis").value.trim();
  const nisn = document.getElementById("new-std-nisn").value.trim();
  const name = document.getElementById("new-std-name").value.trim();
  const gender = document.getElementById("new-std-gender").value;
  if (!nis || !name) {
    showToast("NIS dan Nama Siswa wajib diisi!", "warning");
    return;
  }
  if (getActiveStudents().some(s => String(s.nis) === nis)) {
    showToast("NIS sudah terdaftar pada siswa lain!", "danger");
    return;
  }
  db.students.push({
    id: "std-" + Date.now(),
    nis,
    nisn,
    name,
    gender,
    class_id: selectedClassId,
    scores: {},
    note: "",
    updated_at: new Date().toISOString(),
    deleted_at: null
  });
  persistAllToBackend();
  bootstrap.Modal.getInstance(document.getElementById("addStudentModal")).hide();
  renderCurrentView();
  showToast("Siswa baru berhasil ditambahkan.", "success");
}

function deleteStudent(studentId) {
  if (!confirm("Hapus siswa ini dari daftar?")) return;
  const student = db.students.find(s => s.id === studentId);
  if (student) {
    student.deleted_at = new Date().toISOString();
    student.updated_at = new Date().toISOString();
    persistAllToBackend();
    renderCurrentView();
    showToast("Siswa dihapus.", "info");
  }
}

// ==============================================================================
// 4. IMPORT DATA SISWA & IMPORT NILAI EXCEL/CSV
// ==============================================================================
function renderImportData(container) {
  const classes = getActiveClasses();
  if (classes.length > 0 && !classes.find(c => c.id === selectedClassId)) selectedClassId = classes[0].id;

  container.innerHTML = `
    <div class="row g-4">
      <!-- IMPORT DATA SISWA -->
      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <div class="d-flex align-items-center gap-2 mb-2">
            <span class="badge bg-primary">1</span>
            <h5 class="fw-bold mb-0">Import Data Siswa (Excel / CSV)</h5>
          </div>
          <p class="text-muted small">Unggah daftar siswa baru secara massal. Kolom wajib: <code>NIS</code>, <code>NISN</code>, <code>Nama</code>, <code>JK</code>, dan opsional <code>Kelas</code>.</p>

          <div class="mb-3">
            <button class="btn btn-outline-success btn-sm" onclick="downloadStudentTemplate()">
              <i class="bi bi-download me-1"></i> Unduh Template Data Siswa (.xlsx)
            </button>
          </div>

          <div class="mb-3">
            <label class="form-label small fw-bold">Kelas Tujuan Default (jika kolom Kelas di Excel kosong):</label>
            <select id="import-student-target-class" class="form-select">
              ${classes.map(c => `<option value="${c.id}" ${c.id === selectedClassId ? 'selected' : ''}>${c.name}</option>`).join("")}
            </select>
          </div>

          <div class="mb-3">
            <label class="form-label small fw-bold">Pilih File Excel (.xlsx / .xls / .csv):</label>
            <input type="file" class="form-control" accept=".xlsx,.xls,.csv" onchange="handleImportStudentsFile(event)" />
          </div>

          <div id="import-student-preview-area"></div>
        </div>
      </div>

      <!-- IMPORT NILAI PER KELAS -->
      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <div class="d-flex align-items-center gap-2 mb-2">
            <span class="badge bg-success">2</span>
            <h5 class="fw-bold mb-0">Import Nilai Per Kelas (Excel / CSV)</h5>
          </div>
          <p class="text-muted small">Unduh template nilai yang sudah berisi daftar siswa dan kolom penilaian kelas terpilih, isi nilainya di Excel, lalu unggah kembali.</p>

          <div class="mb-3">
            <label class="form-label small fw-bold">Pilih Kelas:</label>
            <select id="import-grade-class" class="form-select" onchange="selectedClassId=this.value">
              ${classes.map(c => `<option value="${c.id}" ${c.id === selectedClassId ? 'selected' : ''}>${c.name} (${c.assessments.length} Komponen)</option>`).join("")}
            </select>
          </div>

          <div class="mb-3">
            <button class="btn btn-outline-primary btn-sm" onclick="downloadGradeTemplate()">
              <i class="bi bi-file-earmark-spreadsheet me-1"></i> Unduh Template Nilai Kelas Ini (.xlsx)
            </button>
          </div>

          <div class="mb-3">
            <label class="form-label small fw-bold">Unggah File Nilai Terisi (.xlsx / .xls / .csv):</label>
            <input type="file" class="form-control" accept=".xlsx,.xls,.csv" onchange="handleImportGradesFile(event)" />
          </div>

          <div id="import-grade-preview-area"></div>
        </div>
      </div>
    </div>
  `;
}

function downloadStudentTemplate() {
  const wsData = [
    ["NIS", "NISN", "Nama", "JK", "Kelas"],
    ["20261010", "0081234510", "Rizky Ramadhan", "L", "X IPA 1"],
    ["20261011", "0081234511", "Aulia Zahra", "P", "X IPA 1"]
  ];
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(wsData);
  XLSX.utils.book_append_sheet(wb, ws, "Template_Siswa");
  XLSX.writeFile(wb, "Template_Import_Data_Siswa.xlsx");
}

function handleImportStudentsFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(evt) {
    const wb = XLSX.read(evt.target.result, { type: "binary" });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
    importStudentPreview = rows.map(r => ({
      nis: String(r.NIS || r.nis || "").trim(),
      nisn: String(r.NISN || r.nisn || "").trim(),
      name: String(r.Nama || r.NAMA || r.name || "").trim(),
      gender: String(r.JK || r.jk || "L").trim().toUpperCase().startsWith("P") ? "P" : "L",
      className: String(r.Kelas || r.KELAS || r.class || "").trim()
    })).filter(r => r.nis && r.name);

    const area = document.getElementById("import-student-preview-area");
    area.innerHTML = `
      <div class="alert alert-info py-2 small">Ditemukan <strong>${importStudentPreview.length}</strong> baris data siswa valid.</div>
      <div class="table-responsive" style="max-height:200px;">
        <table class="table table-sm table-bordered small">
          <thead><tr><th>NIS</th><th>Nama</th><th>Kelas</th><th>Status</th></tr></thead>
          <tbody>
            ${importStudentPreview.map(r => {
              const exists = getActiveStudents().some(s => String(s.nis) === r.nis);
              return `<tr><td>${r.nis}</td><td>${r.name}</td><td>${r.className || 'Default'}</td><td>${exists ? '<span class="badge bg-warning text-dark">Update</span>' : '<span class="badge bg-success">Baru</span>'}</td></tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
      <button class="btn btn-primary w-100 mt-2" onclick="commitImportStudents()">
        <i class="bi bi-check2-all me-1"></i> Proses & Simpan Data Siswa
      </button>
    `;
  };
  reader.readAsBinaryString(file);
}

function commitImportStudents() {
  const defaultClassId = document.getElementById("import-student-target-class").value;
  const now = new Date().toISOString();
  let count = 0;

  importStudentPreview.forEach(item => {
    let targetClassId = defaultClassId;
    if (item.className) {
      let foundCls = getActiveClasses().find(c => c.name.toLowerCase() === item.className.toLowerCase());
      if (!foundCls) {
        foundCls = {
          id: "cls-" + Date.now() + "-" + Math.floor(Math.random()*1000),
          name: item.className,
          kkm: 75,
          status: "Sementara",
          assessments: [
            { id: "a1", name: "Tugas", weight: 30 },
            { id: "a2", name: "PTS", weight: 30 },
            { id: "a3", name: "PAS", weight: 40 }
          ],
          updated_at: now,
          deleted_at: null
        };
        db.classes.push(foundCls);
      }
      targetClassId = foundCls.id;
    }

    const existing = getActiveStudents().find(s => String(s.nis) === item.nis);
    if (existing) {
      existing.name = item.name;
      existing.nisn = item.nisn || existing.nisn;
      existing.gender = item.gender;
      existing.class_id = targetClassId;
      existing.updated_at = now;
    } else {
      db.students.push({
        id: "std-" + Date.now() + "-" + Math.floor(Math.random()*10000),
        nis: item.nis,
        nisn: item.nisn,
        name: item.name,
        gender: item.gender,
        class_id: targetClassId,
        scores: {},
        note: "",
        updated_at: now,
        deleted_at: null
      });
    }
    count++;
  });

  persistAllToBackend();
  showToast(`Berhasil mengimpor ${count} data siswa!`, "success");
  renderCurrentView();
}

function downloadGradeTemplate() {
  const classId = document.getElementById("import-grade-class").value;
  const cls = getActiveClasses().find(c => c.id === classId);
  const students = getActiveStudents(classId);
  if (!cls) return;

  const headers = ["NIS", "Nama Siswa", ...cls.assessments.map(a => a.name), "Catatan"];
  const rows = students.map(s => [
    s.nis,
    s.name,
    ...cls.assessments.map(a => s.scores?.[a.id] ?? 0),
    s.note || ""
  ]);

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  XLSX.utils.book_append_sheet(wb, ws, cls.name.substring(0, 30));
  XLSX.writeFile(wb, `Template_Nilai_${cls.name.replace(/\s+/g, "_")}.xlsx`);
}

function handleImportGradesFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  const classId = document.getElementById("import-grade-class").value;
  const cls = getActiveClasses().find(c => c.id === classId);
  if (!cls) return;

  const reader = new FileReader();
  reader.onload = function(evt) {
    const wb = XLSX.read(evt.target.result, { type: "binary" });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
    importGradePreview = [];

    rows.forEach(r => {
      const nis = String(r.NIS || r.nis || "").trim();
      const student = getActiveStudents(classId).find(s => String(s.nis) === nis);
      if (student) {
        const newScores = { ...(student.scores || {}) };
        cls.assessments.forEach(a => {
          if (r[a.name] !== undefined && r[a.name] !== "") {
            newScores[a.id] = Math.max(0, Math.min(100, Number(r[a.name]) || 0));
          }
        });
        importGradePreview.push({
          student,
          newScores,
          note: r.Catatan !== undefined ? String(r.Catatan) : student.note
        });
      }
    });

    const area = document.getElementById("import-grade-preview-area");
    area.innerHTML = `
      <div class="alert alert-success py-2 small">Cocok dengan <strong>${importGradePreview.length}</strong> siswa di kelas ${cls.name}.</div>
      <button class="btn btn-success w-100" onclick="commitImportGrades()">
        <i class="bi bi-cloud-upload me-1"></i> Terapkan Nilai Hasil Import
      </button>
    `;
  };
  reader.readAsBinaryString(file);
}

function commitImportGrades() {
  const now = new Date().toISOString();
  importGradePreview.forEach(item => {
    item.student.scores = item.newScores;
    item.student.note = item.note;
    item.student.updated_at = now;
  });
  persistAllToBackend();
  showToast(`Berhasil memperbarui nilai ${importGradePreview.length} siswa!`, "success");
  navigateTo("input-grades");
}

// ==============================================================================
// 5. KELOLA KELAS & BOBOT PENILAIAN (TOTAL 100%)
// ==============================================================================
function renderManageClasses(container) {
  const classes = getActiveClasses();
  container.innerHTML = `
    <div class="d-flex justify-content-between align-items-center mb-3">
      <p class="text-muted mb-0">Atur komponen penilaian tiap kelas. Pastikan total bobot setiap kelas tepat <strong>100%</strong>.</p>
      <button class="btn btn-primary" onclick="addNewClass()">
        <i class="bi bi-plus-circle me-1"></i> Tambah Kelas Baru
      </button>
    </div>

    <div class="row g-4">
      ${classes.map(cls => {
        const totalWeight = cls.assessments.reduce((sum, a) => sum + Number(a.weight || 0), 0);
        const isValid = totalWeight === 100;
        return `
          <div class="col-lg-6">
            <div class="card card-modern p-4 h-100">
              <div class="d-flex justify-content-between align-items-start gap-2 mb-3">
                <div class="flex-grow-1">
                  <input type="text" class="form-control fw-bold fs-5 mb-2" value="${cls.name}" onchange="updateClassProp('${cls.id}', 'name', this.value)" />
                  <div class="d-flex flex-wrap gap-2">
                    <div class="input-group input-group-sm" style="width:140px;">
                      <span class="input-group-text">KKM</span>
                      <input type="number" class="form-control" value="${cls.kkm}" onchange="updateClassProp('${cls.id}', 'kkm', Number(this.value))" />
                    </div>
                    <select class="form-select form-select-sm" style="width:150px;" onchange="updateClassProp('${cls.id}', 'status', this.value)">
                      <option value="Sementara" ${cls.status === 'Sementara' ? 'selected' : ''}>Status: Sementara</option>
                      <option value="Final" ${cls.status === 'Final' ? 'selected' : ''}>Status: Final</option>
                    </select>
                  </div>
                </div>
                <button class="btn btn-sm btn-outline-danger" onclick="deleteClass('${cls.id}')"><i class="bi bi-trash"></i></button>
              </div>

              <div class="table-responsive mb-2">
                <table class="table table-sm align-middle">
                  <thead><tr><th>Nama Penilaian</th><th style="width:110px;">Bobot (%)</th><th style="width:45px;"></th></tr></thead>
                  <tbody>
                    ${cls.assessments.map((a, idx) => `
                      <tr>
                        <td><input type="text" class="form-control form-control-sm" value="${a.name}" onchange="updateAssessment('${cls.id}', ${idx}, 'name', this.value)" /></td>
                        <td><input type="number" class="form-control form-control-sm text-center fw-bold" value="${a.weight}" onchange="updateAssessment('${cls.id}', ${idx}, 'weight', Number(this.value))" /></td>
                        <td><button class="btn btn-sm btn-link text-danger p-0" onclick="removeAssessment('${cls.id}', ${idx})"><i class="bi bi-x-circle"></i></button></td>
                      </tr>`).join("")}
                  </tbody>
                </table>
              </div>

              <div class="d-flex justify-content-between align-items-center mt-auto pt-2 border-top">
                <button class="btn btn-sm btn-outline-primary" onclick="addAssessment('${cls.id}')">
                  <i class="bi bi-plus"></i> Komponen
                </button>
                <div>
                  <span class="fw-bold me-2">Total Bobot:</span>
                  <span class="badge ${isValid ? 'bg-success' : 'bg-danger'} fs-6">${totalWeight}%</span>
                </div>
              </div>
            </div>
          </div>`;
      }).join("")}
    </div>
  `;
}

function addNewClass() {
  const now = new Date().toISOString();
  db.classes.push({
    id: "cls-" + Date.now(),
    name: "Kelas Baru " + (getActiveClasses().length + 1),
    kkm: 75,
    status: "Sementara",
    assessments: [
      { id: "k1", name: "Tugas", weight: 30 },
      { id: "k2", name: "PTS", weight: 30 },
      { id: "k3", name: "PAS", weight: 40 }
    ],
    updated_at: now,
    deleted_at: null
  });
  persistAllToBackend();
  renderCurrentView();
}

function updateClassProp(classId, prop, val) {
  const cls = db.classes.find(c => c.id === classId);
  if (!cls) return;
  cls[prop] = val;
  cls.updated_at = new Date().toISOString();
  persistAllToBackend();
}

function updateAssessment(classId, idx, field, val) {
  const cls = db.classes.find(c => c.id === classId);
  if (!cls) return;
  cls.assessments[idx][field] = val;
  cls.updated_at = new Date().toISOString();
  persistAllToBackend();
  renderCurrentView();
}

function addAssessment(classId) {
  const cls = db.classes.find(c => c.id === classId);
  if (!cls) return;
  cls.assessments.push({ id: "cmp-" + Date.now(), name: "Penilaian Baru", weight: 0 });
  cls.updated_at = new Date().toISOString();
  persistAllToBackend();
  renderCurrentView();
}

function removeAssessment(classId, idx) {
  const cls = db.classes.find(c => c.id === classId);
  if (!cls || cls.assessments.length <= 1) return;
  cls.assessments.splice(idx, 1);
  cls.updated_at = new Date().toISOString();
  persistAllToBackend();
  renderCurrentView();
}

function deleteClass(classId) {
  if (!confirm("Hapus kelas ini beserta seluruh nilai siswanya?")) return;
  const cls = db.classes.find(c => c.id === classId);
  if (cls) {
    cls.deleted_at = new Date().toISOString();
    cls.updated_at = new Date().toISOString();
    persistAllToBackend();
    renderCurrentView();
  }
}

// ==============================================================================
// 6. EKSPOR EXCEL (.XLSX) SIAP SALIN E-RAPOR
// ==============================================================================
function renderExportErapor(container) {
  const classes = getActiveClasses();
  container.innerHTML = `
    <div class="row g-4">
      <div class="col-lg-5">
        <div class="card card-modern p-4">
          <h5 class="fw-bold mb-3"><i class="bi bi-file-earmark-excel text-success me-2"></i>Pengaturan Ekspor E-Rapor</h5>
          <div class="mb-3">
            <label class="form-label small fw-bold">Pilih Kelas yang Diekspor:</label>
            <select id="export-class-select" class="form-select" onchange="renderCurrentView()">
              <option value="ALL">Semua Kelas (Multi-Sheet)</option>
              ${classes.map(c => `<option value="${c.id}" ${c.id === selectedClassId ? 'selected' : ''}>${c.name} (${c.status})</option>`).join("")}
            </select>
          </div>
          <div class="form-check form-switch mb-3">
            <input class="form-check-input" type="checkbox" id="export-round-toggle" checked />
            <label class="form-check-label small" for="export-round-toggle">Bulatkan Nilai Akhir ke Bilangan Bulat (Standar E-Rapor Kemendikbud)</label>
          </div>
          <div class="d-grid gap-2">
            <button class="btn btn-success btn-lg" onclick="downloadExcelErapor('erapor')">
              <i class="bi bi-download me-2"></i> Unduh Format Siap Salin E-Rapor (.xlsx)
            </button>
            <button class="btn btn-outline-primary" onclick="downloadExcelErapor('leger')">
              <i class="bi bi-table me-2"></i> Unduh Leger Lengkap Semua Komponen (.xlsx)
            </button>
          </div>
        </div>
      </div>

      <div class="col-lg-7">
        <div class="card card-modern p-4">
          <h6 class="fw-bold mb-2">Petunjuk Penyalinan ke Aplikasi E-Rapor</h6>
          <ol class="small text-muted mb-0">
            <li class="mb-2">Pastikan status kelas sudah diubah menjadi <strong>Final</strong> di menu <em>Kelas & Bobot</em>.</li>
            <li class="mb-2">Klik tombol <strong>Unduh Format Siap Salin E-Rapor (.xlsx)</strong>.</li>
            <li class="mb-2">Buka file Excel hasil unduhan, lalu blok kolom <strong>Nilai Rapor</strong> dan <strong>Deskripsi Capaian Kompetensi</strong>.</li>
            <li>Tempel (<em>Copy-Paste</em>) langsung ke template impor nilai aplikasi E-Rapor sekolah Anda.</li>
          </ol>
        </div>
      </div>
    </div>
  `;
}

function downloadExcelErapor(type) {
  const target = document.getElementById("export-class-select").value;
  const doRound = document.getElementById("export-round-toggle").checked;
  const targetClasses = target === "ALL" ? getActiveClasses() : getActiveClasses().filter(c => c.id === target);

  const wb = XLSX.utils.book_new();
  targetClasses.forEach(cls => {
    const students = getActiveStudents(cls.id);
    let rows = [];
    if (type === "erapor") {
      rows = students.map((s, idx) => {
        const rawFinal = calculateFinalScore(s, cls);
        const nilaiRapor = doRound ? Math.round(rawFinal) : rawFinal;
        const pred = getPredicate(rawFinal, cls.kkm);
        return {
          "No": idx + 1,
          "NIS": s.nis,
          "NISN": s.nisn || "",
          "Nama Siswa": s.name,
          "Kelas": cls.name,
          "Nilai Rapor": nilaiRapor,
          "Predikat": pred.grade,
          "Status KKM": rawFinal >= cls.kkm ? "Tuntas" : "Belum Tuntas",
          "Deskripsi Capaian Kompetensi": s.note || generateCompetencyDescription(s, cls, rawFinal)
        };
      });
    } else {
      rows = students.map((s, idx) => {
        const rawFinal = calculateFinalScore(s, cls);
        const obj = {
          "No": idx + 1,
          "NIS": s.nis,
          "NISN": s.nisn || "",
          "Nama Siswa": s.name
        };
        cls.assessments.forEach(a => {
          obj[`${a.name} (${a.weight}%)`] = s.scores?.[a.id] ?? 0;
        });
        obj["Nilai Akhir"] = rawFinal;
        obj["Nilai Bulat"] = Math.round(rawFinal);
        obj["Predikat"] = getPredicate(rawFinal, cls.kkm).grade;
        return obj;
      });
    }
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Info: "Belum ada siswa di kelas ini" }]);
    XLSX.utils.book_append_sheet(wb, ws, cls.name.substring(0, 30));
  });

  const fname = type === "erapor" ? `Siap_Salin_ERapor_Matematika.xlsx` : `Leger_Lengkap_Matematika.xlsx`;
  XLSX.writeFile(wb, fname);
  showToast("File Excel berhasil diunduh!", "success");
}

// ==============================================================================
// 7. SINKRONISASI 2-ARAH (OFFLINE LARAGON <-> ONLINE SUPABASE)
// ==============================================================================
function renderSyncCloud(container) {
  container.innerHTML = `
    <div class="row g-4">
      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <h5 class="fw-bold mb-1"><i class="bi bi-cloud-check text-primary me-2"></i>Koneksi Supabase Cloud</h5>
          <p class="text-muted small mb-3">Hubungkan aplikasi ini dengan database Supabase Anda agar input offline di Laragon bisa dikirim ke online, dan input online bisa ditarik ke Laragon.</p>

          <div class="mb-3">
            <label class="form-label small fw-bold">Supabase Project URL:</label>
            <input type="text" id="sync-sb-url" class="form-control" placeholder="https://xxxxxxxxxxxx.supabase.co" value="${db.settings.supabaseUrl || ''}" />
          </div>
          <div class="mb-3">
            <label class="form-label small fw-bold">Supabase Anon Public Key:</label>
            <input type="password" id="sync-sb-key" class="form-control" placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..." value="${db.settings.supabaseAnonKey || ''}" />
          </div>
          <button class="btn btn-dark w-100" onclick="saveSupabaseCredentials()">
            <i class="bi bi-save me-1"></i> Simpan Konfigurasi Supabase
          </button>
        </div>
      </div>

      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <h5 class="fw-bold mb-1"><i class="bi bi-arrow-left-right text-success me-2"></i>Panel Sinkronisasi Data</h5>
          <p class="text-muted small mb-3">Sinkronisasi terakhir: <strong>${db.settings.lastSyncAt || 'Belum pernah'}</strong></p>

          <div class="d-grid gap-2 mb-4">
            <button class="btn btn-primary btn-lg" onclick="syncWithSupabase('auto', false)">
              <i class="bi bi-arrow-repeat me-2"></i> Sinkronisasi 2-Arah Otomatis (Disarankan)
            </button>
            <div class="row g-2">
              <div class="col-6">
                <button class="btn btn-outline-success w-100" onclick="syncWithSupabase('push', false)">
                  <i class="bi bi-cloud-arrow-up me-1"></i> Kirim Lokal → Online
                </button>
              </div>
              <div class="col-6">
                <button class="btn btn-outline-info w-100" onclick="syncWithSupabase('pull', false)">
                  <i class="bi bi-cloud-arrow-down me-1"></i> Tarik Online → Lokal
                </button>
              </div>
            </div>
          </div>

          <hr />
          <h6 class="fw-bold small text-uppercase text-muted">Alternatif Sinkronisasi Manual (Tanpa Internet)</h6>
          <div class="d-flex gap-2 mt-2">
            <button class="btn btn-sm btn-outline-secondary flex-grow-1" onclick="exportJsonSnapshot()">
              <i class="bi bi-download me-1"></i> Ekspor Paket .JSON
            </button>
            <label class="btn btn-sm btn-outline-secondary flex-grow-1 mb-0">
              <i class="bi bi-upload me-1"></i> Impor Paket .JSON
              <input type="file" accept=".json" hidden onchange="importJsonSnapshot(event)" />
            </label>
          </div>
        </div>
      </div>
    </div>
  `;
}

function saveSupabaseCredentials() {
  db.settings.supabaseUrl = document.getElementById("sync-sb-url").value.trim();
  db.settings.supabaseAnonKey = document.getElementById("sync-sb-key").value.trim();
  db.settings.updated_at = new Date().toISOString();
  persistAllToBackend();
  showToast("Konfigurasi Supabase disimpan!", "success");
}

function exportJsonSnapshot() {
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `MathGrade_Sync_${new Date().toISOString().slice(0,10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

function importJsonSnapshot(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(evt) {
    try {
      const parsed = JSON.parse(evt.target.result);
      if (parsed.classes && parsed.students) {
        db.classes = parsed.classes;
        db.students = parsed.students;
        if (parsed.settings) {
          db.settings.schoolName = parsed.settings.schoolName || db.settings.schoolName;
          db.settings.teacherName = parsed.settings.teacherName || db.settings.teacherName;
          db.settings.academicYear = parsed.settings.academicYear || db.settings.academicYear;
          db.settings.semester = parsed.settings.semester || db.settings.semester;
        }
        persistAllToBackend();
        showToast("Paket sinkronisasi JSON berhasil dimuat!", "success");
        renderCurrentView();
      }
    } catch (err) {
      showToast("File JSON tidak valid.", "danger");
    }
  };
  reader.readAsText(file);
}

// ==============================================================================
// 8. PENGATURAN AKADEMIK & KEAMANAN
// ==============================================================================
function renderSettings(container) {
  container.innerHTML = `
    <div class="row justify-content-center">
      <div class="col-lg-7">
        <div class="card card-modern p-4">
          <h5 class="fw-bold mb-3">Identitas Sekolah, Guru & PIN Akses</h5>
          <div class="mb-3">
            <label class="form-label small fw-bold">Nama Sekolah</label>
            <input type="text" id="set-school" class="form-control" value="${db.settings.schoolName}" />
          </div>
          <div class="row g-3 mb-3">
            <div class="col-md-7">
              <label class="form-label small fw-bold">Nama Guru Matematika</label>
              <input type="text" id="set-teacher" class="form-control" value="${db.settings.teacherName}" />
            </div>
            <div class="col-md-5">
              <label class="form-label small fw-bold">NIP</label>
              <input type="text" id="set-nip" class="form-control" value="${db.settings.teacherNip}" />
            </div>
          </div>
          <div class="row g-3 mb-3">
            <div class="col-md-4">
              <label class="form-label small fw-bold">Tahun Ajaran</label>
              <input type="text" id="set-year" class="form-control" value="${db.settings.academicYear}" />
            </div>
            <div class="col-md-4">
              <label class="form-label small fw-bold">Semester</label>
              <select id="set-sem" class="form-select">
                <option value="Ganjil" ${db.settings.semester === 'Ganjil' ? 'selected' : ''}>Ganjil</option>
                <option value="Genap" ${db.settings.semester === 'Genap' ? 'selected' : ''}>Genap</option>
              </select>
            </div>
            <div class="col-md-4">
              <label class="form-label small fw-bold">PIN Portal Guru</label>
              <input type="text" id="set-pin" class="form-control fw-bold" value="${db.settings.teacherPin}" />
            </div>
          </div>
          <button class="btn btn-primary w-100" onclick="saveSettings()">
            <i class="bi bi-check-circle me-1"></i> Simpan Pengaturan
          </button>
        </div>
      </div>
    </div>
  `;
}

function saveSettings() {
  db.settings.schoolName = document.getElementById("set-school").value.trim();
  db.settings.teacherName = document.getElementById("set-teacher").value.trim();
  db.settings.teacherNip = document.getElementById("set-nip").value.trim();
  db.settings.academicYear = document.getElementById("set-year").value.trim();
  db.settings.semester = document.getElementById("set-sem").value;
  db.settings.teacherPin = document.getElementById("set-pin").value.trim() || "123456";
  db.settings.updated_at = new Date().toISOString();
  persistAllToBackend();
  showToast("Pengaturan berhasil diperbarui!", "success");
}

// Inisialisasi saat halaman dimuat
window.addEventListener("DOMContentLoaded", initStorage);
