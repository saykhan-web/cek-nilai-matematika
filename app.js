/**
 * MathGrade — Portal Nilai Matematika & E-Rapor (Production Clean Version)
 * Mode Paket: SUPABASE
 * - Tanpa data dummy/demo bawaan
 * - Tampilan awal khusus Portal Cek Nilai Siswa (Menu Guru tersembunyi sampai login PIN)
 * - Nama siswa otomatis diurutkan sesuai abjad (A-Z) di seluruh tampilan & ekspor
 * - Menu "Siswa & Rekap Nilai" dengan filter kelas, pencarian, tombol Edit (langsung ke Input Nilai siswa tsb), serta tombol pintas ke Import Nilai
 * - Mendukung Sub-Penilaian per Komponen Bobot (misal: Ulangan 1, Ulangan 2, Tugas 1, dst. -> Rata-rata otomatis)
 * - Mendukung Impor Rekap Kehadiran (.xls HTML / .xls Biner / .xlsx / .csv) -> Otomatis dikonversi skala 100 ke Sikap
 * - Mendukung Sinkronisasi 2-Arah (Offline Laragon <-> Online Supabase)
 */

const APP_MODE = "supabase";
const LOCAL_STORAGE_KEY = "mathgrade_prod_v1_supabase";

let db = {
  settings: {
    schoolName: "Sekolah Menengah Atas",
    teacherName: "Guru Matematika",
    teacherNip: "-",
    academicYear: "2026/2027",
    semester: "Ganjil",
    teacherPin: "123456",
    useConvertedForErapor: false,
    showConvertedToStudent: false,
    supabaseUrl: (typeof SUPABASE_CONFIG !== "undefined" && SUPABASE_CONFIG.url && !SUPABASE_CONFIG.url.includes("GANTI-DENGAN")) ? SUPABASE_CONFIG.url : "",
    supabaseAnonKey: (typeof SUPABASE_CONFIG !== "undefined" && SUPABASE_CONFIG.anonKey && !SUPABASE_CONFIG.anonKey.includes("GANTI-DENGAN")) ? SUPABASE_CONFIG.anonKey : "",
    lastSyncAt: "",
    updated_at: new Date(0).toISOString()
  },
  classes: [],
  students: []
};

let currentView = "student-portal";
let isTeacherUnlocked = false;
let selectedClassId = null;
let recapClassFilter = "ALL";
let recapSearchQuery = "";
let inputSubMode = "matrix";
let selectedStudentIndex = 0;
let importStudentPreview = [];
let importGradePreview = [];
let importAttendancePreview = [];
let importHistoryPreview = [];
let compClassFilter = "ALL";
let compTrendFilter = "ALL"; // "ALL" | "NAIK" | "TETAP" | "TURUN"
let compBasisMode = "smt4"; // "smt4" | "portal"
let convScopeMode = "per_class"; // "per_class" | "cohort"
let convSelectedClassIds = [];
let convMinTarget = 75;
let convMaxTarget = 96;
let convPreviewList = [];

// ==============================================================================
// NORMALISASI STRUKTUR DATA (KOMPONEN BOBOT & SUB-PENILAIAN)
// ==============================================================================
function ensureAssessmentItems(assessment) {
  if (!Array.isArray(assessment.items) || assessment.items.length === 0) {
    assessment.items = [assessment.name || "Penilaian 1"];
  }
  return assessment;
}

function normalizeDatabaseStructure() {
  db.classes = (db.classes || []).map(cls => {
    const assessments = (cls.assessments || []).map(a => ensureAssessmentItems({ ...a }));
    return { ...cls, assessments };
  });

  const studentMap = new Map();
  (db.students || []).forEach((s, idx) => {
    const safeId = String(s.id || ("std-" + Date.now() + "-" + idx));
    const cls = db.classes.find(c => c.id === s.class_id);
    const normalizedScores = {};
    const rawScores = s.scores || {};

    if (cls && Array.isArray(cls.assessments)) {
      cls.assessments.forEach(a => {
        const val = rawScores[a.id];
        if (Array.isArray(val)) {
          normalizedScores[a.id] = val.map(v => (v === null || v === undefined || v === "") ? null : Number(v));
        } else if (val !== null && val !== undefined && val !== "") {
          normalizedScores[a.id] = [Number(val)];
        } else {
          normalizedScores[a.id] = [];
        }
      });
    } else {
      Object.assign(normalizedScores, rawScores);
    }
    if (rawScores._converted !== undefined && rawScores._converted !== null && rawScores._converted !== "") {
      normalizedScores._converted = Number(rawScores._converted);
    }
    if (rawScores._history && typeof rawScores._history === "object") {
      normalizedScores._history = { ...rawScores._history };
    }

    studentMap.set(safeId, {
      ...s,
      id: safeId,
      nis: String(s.nis || ""),
      nisn: String(s.nisn || ""),
      scores: normalizedScores
    });
  });
  db.students = Array.from(studentMap.values());
}

function getStudentComponentValues(student, assessment) {
  ensureAssessmentItems(assessment);
  const raw = student.scores?.[assessment.id];
  const arr = Array.isArray(raw)
    ? [...raw]
    : (raw !== null && raw !== undefined && raw !== "" ? [Number(raw)] : []);

  while (arr.length < assessment.items.length) {
    arr.push(null);
  }
  return arr.slice(0, assessment.items.length);
}

function calculateComponentAverage(student, assessment) {
  const vals = getStudentComponentValues(student, assessment)
    .filter(v => v !== null && v !== undefined && v !== "" && !isNaN(Number(v)))
    .map(Number);

  if (vals.length === 0) return 0;
  const avg = vals.reduce((sum, v) => sum + v, 0) / vals.length;
  return Math.round(avg * 100) / 100;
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
        if (json.data.settings && Object.keys(json.data.settings).length > 0) {
          db.settings = { ...db.settings, ...json.data.settings };
        }
        db.classes = json.data.classes || [];
        db.students = json.data.students || [];
        normalizeDatabaseStructure();
        saveLocalCache();
        setSyncStatus("Terhubung MySQL Laragon", "text-success");
      } else {
        throw new Error(json.message || "Gagal memuat dari MySQL");
      }
    } catch (err) {
      loadLocalCache();
      setSyncStatus("Mode Offline Cache", "text-warning");
    }
  } else {
    loadLocalCache();
    if (typeof SUPABASE_CONFIG !== "undefined") {
      if (SUPABASE_CONFIG.url && !SUPABASE_CONFIG.url.includes("GANTI-DENGAN")) {
        db.settings.supabaseUrl = SUPABASE_CONFIG.url;
      }
      if (SUPABASE_CONFIG.anonKey && !SUPABASE_CONFIG.anonKey.includes("GANTI-DENGAN")) {
        db.settings.supabaseAnonKey = SUPABASE_CONFIG.anonKey;
      }
    }

    if (hasSupabaseConfig()) {
      try {
        await syncWithSupabase(isTeacherUnlocked ? "auto" : "pull", true);
        setSyncStatus("Terhubung Supabase Cloud", "text-success");
      } catch (e) {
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
      normalizeDatabaseStructure();
    } catch (e) {}
  }
}

async function persistAllToBackend() {
  normalizeDatabaseStructure();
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
// SUPABASE TWO-WAY SYNC ENGINE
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
  normalizeDatabaseStructure();
  const baseUrl = getSupabaseBaseUrl();
  const headers = getSupabaseHeaders();

  const settingsPayload = [
    { key: "schoolName", value: db.settings.schoolName || "", updated_at: String(db.settings.updated_at || new Date().toISOString()) },
    { key: "teacherName", value: db.settings.teacherName || "", updated_at: String(db.settings.updated_at || new Date().toISOString()) },
    { key: "teacherNip", value: db.settings.teacherNip || "", updated_at: String(db.settings.updated_at || new Date().toISOString()) },
    { key: "academicYear", value: db.settings.academicYear || "", updated_at: String(db.settings.updated_at || new Date().toISOString()) },
    { key: "semester", value: db.settings.semester || "", updated_at: String(db.settings.updated_at || new Date().toISOString()) },
    { key: "teacherPin", value: db.settings.teacherPin || "123456", updated_at: String(db.settings.updated_at || new Date().toISOString()) },
    { key: "useConvertedForErapor", value: String(Boolean(db.settings.useConvertedForErapor)), updated_at: String(db.settings.updated_at || new Date().toISOString()) },
    { key: "showConvertedToStudent", value: String(Boolean(db.settings.showConvertedToStudent)), updated_at: String(db.settings.updated_at || new Date().toISOString()) }
  ];

  await fetch(`${baseUrl}/settings?on_conflict=key`, {
    method: "POST",
    headers,
    body: JSON.stringify(settingsPayload)
  });

  if (db.classes.length > 0) {
    const classPayload = db.classes.map(c => ({
      id: String(c.id),
      name: String(c.name || "Kelas"),
      kkm: Number(c.kkm || 75),
      status: String(c.status || "Sementara"),
      assessments: (c.assessments || []).map(a => ensureAssessmentItems({ ...a })),
      updated_at: String(c.updated_at || new Date().toISOString()),
      deleted_at: c.deleted_at ? String(c.deleted_at) : null
    }));
    const resC = await fetch(`${baseUrl}/classes?on_conflict=id`, {
      method: "POST",
      headers,
      body: JSON.stringify(classPayload)
    });
    if (!resC.ok) throw new Error("Gagal mengirim data kelas ke Supabase.");
  }

  if (db.students.length > 0) {
    const uniqueStudents = new Map();
    db.students.forEach((s, idx) => {
      const safeId = String(s.id || ("std-" + Date.now() + "-" + idx));
      uniqueStudents.set(safeId, {
        id: safeId,
        nis: String(s.nis || ("NIS-" + idx)),
        nisn: String(s.nisn || ""),
        name: String(s.name || "Tanpa Nama"),
        gender: String(s.gender || "L"),
        class_id: String(s.class_id || ""),
        scores: s.scores || {},
        note: String(s.note || ""),
        updated_at: String(s.updated_at || new Date().toISOString()),
        deleted_at: s.deleted_at ? String(s.deleted_at) : null
      });
    });

    const resS = await fetch(`${baseUrl}/students?on_conflict=id`, {
      method: "POST",
      headers,
      body: JSON.stringify(Array.from(uniqueStudents.values()))
    });
    if (!resS.ok) {
      const errDetail = await resS.text();
      throw new Error("Gagal mengirim data siswa ke Supabase (" + resS.status + "): " + errDetail);
    }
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

    const remoteClassesMap = new Map(remote.classesRows.map(c => [c.id, c]));
    const remoteStudentsMap = new Map(remote.studentsRows.map(s => [s.id, s]));
    const localClassesMap = new Map(db.classes.map(c => [c.id, c]));
    const localStudentsMap = new Map(db.students.map(s => [s.id, s]));

    if (direction === "pull") {
      db.classes = remote.classesRows || [];
      db.students = remote.studentsRows || [];
      remote.settingsRows.forEach(r => {
        if (r.key && r.value !== undefined) {
          if (r.key === "useConvertedForErapor" || r.key === "showConvertedToStudent") {
            db.settings[r.key] = (r.value === true || r.value === "true");
          } else {
            db.settings[r.key] = r.value;
          }
        }
      });
      normalizeDatabaseStructure();
    } else if (direction === "push") {
      await pushToSupabase();
    } else {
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

      remote.settingsRows.forEach(r => {
        const tLoc = new Date(db.settings.updated_at || 0).getTime();
        const tRem = new Date(r.updated_at || 0).getTime();
        if (tRem > tLoc && r.key && r.value !== undefined) {
          if (r.key === "useConvertedForErapor" || r.key === "showConvertedToStudent") {
            db.settings[r.key] = (r.value === true || r.value === "true");
          } else {
            db.settings[r.key] = r.value;
          }
        }
      });

      normalizeDatabaseStructure();
      await pushToSupabase();
    }

    db.settings.lastSyncAt = new Date().toLocaleString("id-ID");
    saveLocalCache();
    updateTopbarInfo();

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
// HELPER KALKULASI & PENGURUTAN ABJAD (A-Z)
// ==============================================================================
function getActiveClasses() {
  return db.classes
    .filter(c => !c.deleted_at)
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "id", { sensitivity: "base" }));
}

function getActiveStudents(classId = null) {
  return db.students
    .filter(s => !s.deleted_at && (!classId || s.class_id === classId))
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "id", { sensitivity: "base" }));
}

function calculateFinalScore(student, cls) {
  if (!cls || !cls.assessments || cls.assessments.length === 0) return 0;
  let total = 0;
  cls.assessments.forEach(a => {
    const avgComp = calculateComponentAverage(student, a);
    total += (avgComp * Number(a.weight || 0)) / 100;
  });
  return Math.round(total * 100) / 100;
}

function getStudentConvertedScore(student) {
  const val = student?.scores?._converted;
  if (val === undefined || val === null || val === "" || isNaN(Number(val))) return null;
  return Math.round(Number(val) * 100) / 100;
}

function getEffectiveEraporScore(student, cls) {
  const rawFinal = calculateFinalScore(student, cls);
  if (db.settings.useConvertedForErapor) {
    const conv = getStudentConvertedScore(student);
    if (conv !== null) return conv;
  }
  return rawFinal;
}

function getStudentHistory(student) {
  const h = student?.scores?._history;
  if (!h || typeof h !== "object") return null;
  const parseNum = (v) => (v !== undefined && v !== null && v !== "" && v !== "-" && !isNaN(Number(v))) ? Number(v) : null;
  return {
    smt1: parseNum(h.smt1),
    smt2: parseNum(h.smt2),
    smt3: parseNum(h.smt3),
    smt4: parseNum(h.smt4),
    smt5: parseNum(h.smt5),
    smt6: parseNum(h.smt6),
    portalAvg: parseNum(h.portalAvg),
    classLabel: h.classLabel || ""
  };
}

function getPredicate(score, kkm = 75) {
  if (score >= 90) return { grade: "A", label: "Sangat Baik", badge: "bg-success" };
  if (score >= 80) return { grade: "B", label: "Baik", badge: "bg-primary" };
  if (score >= kkm) return { grade: "C", label: "Cukup (Tuntas)", badge: "bg-info text-dark" };
  return { grade: "D", label: "Perlu Bimbingan", badge: "bg-danger" };
}

function generateCompetencyDescription(student, cls, finalScore) {
  const sorted = [...cls.assessments].sort((a, b) => calculateComponentAverage(student, b) - calculateComponentAverage(student, a));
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
// MODE GURU (LOGIN PIN, SIDEBAR VISIBILITY, NAVIGATION)
// ==============================================================================
function openTeacherLogin() {
  document.getElementById("pin-input").value = "";
  document.getElementById("pin-error").classList.add("d-none");
  const modal = new bootstrap.Modal(document.getElementById("pinModal"));
  modal.show();
  setTimeout(() => document.getElementById("pin-input").focus(), 300);
}

function verifyPin() {
  const input = document.getElementById("pin-input").value.trim();
  if (input === String(db.settings.teacherPin || "123456")) {
    isTeacherUnlocked = true;
    document.body.classList.add("teacher-mode");
    document.getElementById("btn-sidebar-toggle").classList.remove("d-none");
    document.getElementById("brand-icon-public").classList.add("d-none");
    document.getElementById("btn-sync-quick").classList.remove("d-none");
    document.getElementById("btn-teacher-login").classList.add("d-none");
    bootstrap.Modal.getInstance(document.getElementById("pinModal")).hide();
    showToast("Berhasil masuk ke Panel Guru.", "success");
    navigateTo("dashboard");
  } else {
    document.getElementById("pin-error").classList.remove("d-none");
  }
}

function logoutTeacher() {
  isTeacherUnlocked = false;
  document.body.classList.remove("teacher-mode");
  document.getElementById("sidebar").classList.remove("mobile-open", "collapsed");
  document.getElementById("main-wrapper").classList.remove("expanded");
  document.getElementById("btn-sidebar-toggle").classList.add("d-none");
  document.getElementById("brand-icon-public").classList.remove("d-none");
  document.getElementById("btn-sync-quick").classList.add("d-none");
  document.getElementById("btn-teacher-login").classList.remove("d-none");
  currentView = "student-portal";
  renderCurrentView();
  showToast("Keluar dari Mode Guru.", "info");
}

function toggleSidebar() {
  if (!isTeacherUnlocked) return;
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
  if (view !== "student-portal" && !isTeacherUnlocked) {
    openTeacherLogin();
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

function setSyncStatus(text, colorClass) {
  const el = document.getElementById("sync-status-mini");
  if (el) el.innerHTML = `<i class="bi bi-circle-fill ${colorClass} me-1" style="font-size:0.55rem;"></i> ${text}`;
}

function updateTopbarInfo() {
  const school = db.settings.schoolName || "Portal Nilai Siswa";
  document.getElementById("topbar-school").textContent = school;
  document.getElementById("topbar-subtitle").textContent = `Semester ${db.settings.semester} • Tahun Ajaran ${db.settings.academicYear}`;
  const footerEl = document.getElementById("footer-school-info");
  if (footerEl) footerEl.textContent = `${school} — Mata Pelajaran Matematika (${db.settings.teacherName})`;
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
  setTimeout(() => document.getElementById(id)?.remove(), 4500);
}

// ==============================================================================
// VIEW ROUTER
// ==============================================================================
function renderCurrentView() {
  const container = document.getElementById("app-content");
  const titles = {
    "student-portal": "Portal Cek Nilai Matematika",
    "dashboard": "Dashboard & Statistik Guru",
    "student-recap": "Daftar Siswa & Rekapitulasi Nilai (A–Z)",
    "input-grades": "Input & Kelola Nilai Siswa",
    "import-data": "Import Data Siswa, Nilai & Kehadiran",
    "manage-classes": "Kelola Kelas, Sub-Penilaian & Bobot (100%)",
    "grade-conversion": "Konversi Nilai Akhir (Katrol / Interpolasi Linear)",
    "rapor-comparison": "Perbandingan Nilai Rapor Sebelumnya vs Semester 5 Saat Ini",
    "export-erapor": "Ekspor Excel Siap Salin E-Rapor",
    "sync-cloud": "Sinkronisasi 2-Arah (Offline Laragon ↔ Online Supabase)",
    "settings": "Pengaturan Akademik & Keamanan"
  };
  document.getElementById("topbar-title").textContent = titles[currentView] || "Portal Nilai Matematika";

  switch (currentView) {
    case "student-portal": renderStudentPortal(container); break;
    case "dashboard": renderDashboard(container); break;
    case "student-recap": renderStudentRecap(container); break;
    case "input-grades": renderInputGrades(container); break;
    case "import-data": renderImportData(container); break;
    case "manage-classes": renderManageClasses(container); break;
    case "grade-conversion": renderGradeConversion(container); break;
    case "rapor-comparison": renderRaporComparison(container); break;
    case "export-erapor": renderExportErapor(container); break;
    case "sync-cloud": renderSyncCloud(container); break;
    case "settings": renderSettings(container); break;
  }
}

// ==============================================================================
// 1. PORTAL CEK NILAI SISWA
// ==============================================================================
function renderStudentPortal(container) {
  container.innerHTML = `
    <div class="row justify-content-center my-2 my-md-4">
      <div class="col-lg-9">
        <div class="hero-student p-4 p-md-5 mb-4 shadow-sm no-print">
          <div class="row align-items-center">
            <div class="col-md-8">
              <span class="badge bg-white text-primary fw-semibold mb-2">Informasi Hasil Belajar</span>
              <h3 class="fw-bold mb-2">Cek Nilai Matematika Siswa</h3>
              <p class="mb-0 opacity-90">Masukkan <strong>NIS</strong> atau <strong>NISN</strong> Anda pada kolom di bawah untuk melihat rincian nilai setiap penilaian dan status ketuntasan.</p>
            </div>
            <div class="col-md-4 text-md-end mt-3 mt-md-0">
              <div class="bg-white bg-opacity-10 rounded-3 p-3 d-inline-block text-start">
                <small class="d-block opacity-75">Guru Pengampu:</small>
                <strong class="d-block">${db.settings.teacherName}</strong>
              </div>
            </div>
          </div>

          <div class="card border-0 shadow mt-4">
            <div class="card-body p-2 p-sm-3">
              <div class="input-group input-group-lg">
                <span class="input-group-text bg-white border-0"><i class="bi bi-person-badge text-primary"></i></span>
                <input type="text" id="student-search-input" class="form-control border-0" placeholder="Masukkan NIS atau NISN Anda..." onkeyup="if(event.key==='Enter') searchStudentResult()" />
                <button class="btn btn-primary px-4 fw-semibold" onclick="searchStudentResult()">
                  <i class="bi bi-search me-1"></i> Cek Nilai
                </button>
              </div>
            </div>
          </div>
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

  const allStudents = getActiveStudents();
  if (allStudents.length === 0) {
    resultArea.innerHTML = `
      <div class="card card-modern p-4 text-center">
        <i class="bi bi-info-circle fs-1 text-primary mb-2"></i>
        <h5>Data Nilai Belum Dipublikasikan</h5>
        <p class="text-muted mb-0">Guru mata pelajaran belum mengunggah data nilai untuk semester ini. Silakan periksa kembali secara berkala.</p>
      </div>`;
    return;
  }

  const student = allStudents.find(s => String(s.nis).toLowerCase() === query || String(s.nisn).toLowerCase() === query);
  if (!student) {
    resultArea.innerHTML = `
      <div class="card card-modern p-4 text-center">
        <i class="bi bi-search fs-1 text-muted mb-2"></i>
        <h5>Data Siswa Tidak Ditemukan</h5>
        <p class="text-muted mb-0">NIS/NISN <strong>${query}</strong> tidak ditemukan. Periksa kembali penulisan nomor Anda atau hubungi guru matematika.</p>
      </div>`;
    return;
  }

  const cls = getActiveClasses().find(c => c.id === student.class_id);
  if (!cls) {
    resultArea.innerHTML = `<div class="alert alert-danger">Data kelas untuk siswa ini tidak ditemukan.</div>`;
    return;
  }

  const rawFinalScore = calculateFinalScore(student, cls);
  const convScore = getStudentConvertedScore(student);
  const showConv = Boolean(db.settings.showConvertedToStudent) && convScore !== null;
  const finalScore = showConv ? convScore : rawFinalScore;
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
              <small class="d-block fw-semibold">${showConv ? 'NILAI AKHIR (KONVERSI)' : 'NILAI AKHIR'}</small>
              <div class="display-6 fw-bold my-1">${finalScore.toFixed(2)}</div>
              <small>Bulat Rapor: <strong>${Math.round(finalScore)}</strong></small>
              ${showConv ? `<div class="mt-1"><span class="badge bg-white text-primary border" style="font-size:0.7rem;">Nilai Murni: ${rawFinalScore.toFixed(2)}</span></div>` : ''}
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

        <h6 class="fw-bold mb-3"><i class="bi bi-list-check me-2 text-primary"></i>Rincian Komponen & Daftar Penilaian</h6>
        <div class="table-responsive">
          <table class="table table-bordered align-middle">
            <thead class="table-light">
              <tr>
                <th>Komponen & Daftar Penilaian</th>
                <th class="text-center">Bobot</th>
                <th class="text-center">Rata-Rata</th>
                <th class="text-center">Kontribusi Poin</th>
                <th style="width:22%;">Capaian</th>
              </tr>
            </thead>
            <tbody>
              ${cls.assessments.map(a => {
                ensureAssessmentItems(a);
                const vals = getStudentComponentValues(student, a);
                const avg = calculateComponentAverage(student, a);
                const contrib = ((avg * Number(a.weight)) / 100).toFixed(2);
                const barColor = avg >= cls.kkm ? "bg-success" : "bg-danger";
                const itemBadges = a.items.map((itemName, i) => {
                  const sc = vals[i];
                  const hasVal = sc !== null && sc !== undefined && sc !== "";
                  return `<span class="badge ${hasVal ? 'bg-light text-dark border' : 'bg-light text-muted border'} me-1 mb-1">
                    ${itemName}: <strong>${hasVal ? sc : '-'}</strong>
                  </span>`;
                }).join("");

                return `
                  <tr>
                    <td>
                      <div class="fw-bold text-dark mb-1">${a.name}</div>
                      <div>${itemBadges}</div>
                    </td>
                    <td class="text-center"><span class="badge bg-primary-subtle text-primary">${a.weight}%</span></td>
                    <td class="text-center fw-bold fs-6">${avg.toFixed(2)}</td>
                    <td class="text-center text-primary fw-semibold">+${contrib}</td>
                    <td>
                      <div class="progress" style="height: 8px;">
                        <div class="progress-bar ${barColor}" style="width: ${Math.min(100, avg)}%"></div>
                      </div>
                    </td>
                  </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>

        ${(() => {
          const hist = getStudentHistory(student);
          if (!hist) return "";
          const semItems = [
            { label: "Semester 1", val: hist.smt1 },
            { label: "Semester 2", val: hist.smt2 },
            { label: "Semester 3", val: hist.smt3 },
            { label: "Semester 4", val: hist.smt4 }
          ].filter(x => x.val !== null);

          const refScore = hist.smt4 !== null ? hist.smt4 : hist.portalAvg;
          const currentRound = Math.round(finalScore);
          const diff = refScore !== null ? (currentRound - refScore) : null;
          let trendHtml = "";
          if (diff !== null) {
            if (diff > 0) {
              trendHtml = `<span class="badge bg-success-subtle text-success border border-success-subtle"><i class="bi bi-arrow-up-right me-1"></i>Naik +${diff} poin dibanding Smt 4 (${refScore})</span>`;
            } else if (diff < 0) {
              trendHtml = `<span class="badge bg-danger-subtle text-danger border border-danger-subtle"><i class="bi bi-arrow-down-right me-1"></i>Turun ${diff} poin dibanding Smt 4 (${refScore})</span>`;
            } else {
              trendHtml = `<span class="badge bg-secondary-subtle text-dark border"><i class="bi bi-dash me-1"></i>Stabil / Sama dengan Smt 4 (${refScore})</span>`;
            }
          }

          return `
            <div class="mt-4 pt-3 border-top">
              <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
                <h6 class="fw-bold mb-0"><i class="bi bi-clock-history me-2 text-primary"></i>Riwayat Nilai Rapor Semester Sebelumnya</h6>
                ${trendHtml}
              </div>
              <div class="row g-2">
                ${semItems.map(item => `
                  <div class="col-6 col-sm-3">
                    <div class="p-2.5 rounded-3 border bg-light text-center">
                      <small class="text-muted d-block">${item.label}</small>
                      <span class="fs-5 fw-bold text-dark">${item.val}</span>
                    </div>
                  </div>
                `).join("")}
                ${hist.portalAvg !== null ? `
                  <div class="col-6 col-sm-3">
                    <div class="p-2.5 rounded-3 border border-primary-subtle bg-primary-subtle bg-opacity-25 text-center">
                      <small class="text-primary fw-semibold d-block">Rata-Rata Portal</small>
                      <span class="fs-5 fw-bold text-primary">${hist.portalAvg}</span>
                    </div>
                  </div>
                ` : ""}
              </div>
            </div>
          `;
        })()}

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
    ${classes.length === 0 ? `
      <div class="alert alert-info d-flex flex-wrap justify-content-between align-items-center gap-2 mb-4">
        <div>
          <strong><i class="bi bi-info-circle me-1"></i>Database Masih Kosong:</strong> Mulai dengan membuat kelas dan bobot penilaian, atau impor data siswa / rekap kehadiran dari Excel.
        </div>
        <div class="d-flex gap-2">
          <button class="btn btn-sm btn-primary" onclick="navigateTo('manage-classes')">1. Buat Kelas & Bobot</button>
          <button class="btn btn-sm btn-outline-primary" onclick="navigateTo('import-data')">2. Import Siswa / Absensi</button>
        </div>
      </div>` : ""}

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
        <div class="d-flex gap-2">
          <button class="btn btn-sm btn-outline-primary" onclick="navigateTo('student-recap')">
            <i class="bi bi-people-fill me-1"></i> Lihat Rekap Siswa
          </button>
          <button class="btn btn-sm btn-primary" onclick="navigateTo('input-grades')">
            <i class="bi bi-pencil-square me-1"></i> Input Nilai
          </button>
        </div>
      </div>
      <div class="table-responsive">
        <table class="table table-hover align-middle mb-0">
          <thead class="table-light">
            <tr>
              <th>Nama Kelas</th>
              <th class="text-center">Jumlah Siswa</th>
              <th>Komponen & Jumlah Penilaian</th>
              <th class="text-center">KKM</th>
              <th class="text-center">Min–Maks Murni</th>
              <th class="text-center">Min–Maks Konversi</th>
              <th class="text-center">Rata-rata</th>
              <th class="text-center">Tuntas</th>
              <th class="text-center">Status</th>
            </tr>
          </thead>
          <tbody>
            ${classes.length === 0 ? `<tr><td colspan="9" class="text-center text-muted py-4">Belum ada data kelas.</td></tr>` : classes.map(c => {
              const clsStudents = getActiveStudents(c.id);
              const rawScores = clsStudents.map(s => calculateFinalScore(s, c));
              const convScores = clsStudents.map(s => getStudentConvertedScore(s)).filter(v => v !== null);
              const rawRange = rawScores.length ? `${Math.min(...rawScores).toFixed(2)} – ${Math.max(...rawScores).toFixed(2)}` : "-";
              const convRange = convScores.length ? `${Math.min(...convScores).toFixed(2)} – ${Math.max(...convScores).toFixed(2)}` : "-";
              const avg = clsStudents.length
                ? (rawScores.reduce((acc, v) => acc + v, 0) / clsStudents.length).toFixed(2)
                : "-";
              const tuntas = clsStudents.filter(s => calculateFinalScore(s, c) >= c.kkm).length;
              return `
                <tr>
                  <td class="fw-bold">${c.name}</td>
                  <td class="text-center">${clsStudents.length} siswa</td>
                  <td>${c.assessments.map(a => {
                    ensureAssessmentItems(a);
                    return `<span class="badge bg-light text-dark border me-1">${a.name} (${a.weight}% • ${a.items.length} nilai)</span>`;
                  }).join(" ")}</td>
                  <td class="text-center fw-semibold">${c.kkm}</td>
                  <td class="text-center fw-semibold text-primary">${rawRange}</td>
                  <td class="text-center fw-semibold text-success">${convRange}</td>
                  <td class="text-center fw-bold text-dark">${avg}</td>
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
// 2B. MENU SISWA & REKAP NILAI (URUT ABJAD A-Z + PINTASAN EDIT KE INPUT / IMPORT)
// ==============================================================================
function renderStudentRecap(container) {
  const classes = getActiveClasses();
  if (recapClassFilter !== "ALL" && !classes.find(c => c.id === recapClassFilter)) {
    recapClassFilter = "ALL";
  }

  let filteredStudents = recapClassFilter === "ALL"
    ? getActiveStudents()
    : getActiveStudents(recapClassFilter);

  if (recapSearchQuery.trim()) {
    const q = recapSearchQuery.trim().toLowerCase();
    filteredStudents = filteredStudents.filter(s =>
      String(s.name || "").toLowerCase().includes(q) ||
      String(s.nis || "").toLowerCase().includes(q) ||
      String(s.nisn || "").toLowerCase().includes(q)
    );
  }

  const selectedCls = recapClassFilter !== "ALL" ? classes.find(c => c.id === recapClassFilter) : null;

  container.innerHTML = `
    <div class="card card-modern p-3 mb-3">
      <div class="row g-2 align-items-end">
        <div class="col-md-3">
          <label class="form-label small fw-bold text-muted mb-1">Filter Kelas:</label>
          <select class="form-select fw-semibold" onchange="recapClassFilter=this.value; renderCurrentView()">
            <option value="ALL" ${recapClassFilter === 'ALL' ? 'selected' : ''}>Semua Kelas (${getActiveStudents().length} Siswa)</option>
            ${classes.map(c => `<option value="${c.id}" ${recapClassFilter === c.id ? 'selected' : ''}>${c.name} (${getActiveStudents(c.id).length} Siswa)</option>`).join("")}
          </select>
        </div>
        <div class="col-md-4">
          <label class="form-label small fw-bold text-muted mb-1">Cari Nama / NIS / NISN:</label>
          <div class="input-group">
            <span class="input-group-text bg-white"><i class="bi bi-search text-muted"></i></span>
            <input type="text" class="form-control" placeholder="Ketik nama atau NIS..." value="${recapSearchQuery}" oninput="recapSearchQuery=this.value; updateRecapTableOnly()" />
          </div>
        </div>
        <div class="col-md-5 d-flex flex-wrap justify-content-md-end gap-2 mt-2 mt-md-0">
          <button class="btn btn-primary" onclick="goToInputFromRecap()">
            <i class="bi bi-pencil-square me-1"></i> Input Nilai Kelas
          </button>
          <button class="btn btn-outline-success" onclick="goToImportFromRecap()">
            <i class="bi bi-file-earmark-arrow-up me-1"></i> Import Nilai
          </button>
        </div>
      </div>
    </div>

    <div class="card card-modern">
      <div class="card-header bg-white py-3 d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div>
          <h6 class="fw-bold mb-0">Rekap Nilai Siswa (Urut Abjad A–Z)</h6>
          <small class="text-muted">Menampilkan <strong>${filteredStudents.length}</strong> siswa. Klik tombol <strong>Edit Nilai</strong> pada baris siswa untuk langsung mengubah nilainya.</small>
        </div>
        <span class="badge bg-primary-subtle text-primary px-3 py-2">Urutan: Nama A → Z</span>
      </div>
      <div class="table-responsive" id="recap-table-container">
        ${buildRecapTableHtml(filteredStudents, classes, selectedCls)}
      </div>
    </div>
  `;
}

function updateRecapTableOnly() {
  const classes = getActiveClasses();
  let filteredStudents = recapClassFilter === "ALL"
    ? getActiveStudents()
    : getActiveStudents(recapClassFilter);

  if (recapSearchQuery.trim()) {
    const q = recapSearchQuery.trim().toLowerCase();
    filteredStudents = filteredStudents.filter(s =>
      String(s.name || "").toLowerCase().includes(q) ||
      String(s.nis || "").toLowerCase().includes(q) ||
      String(s.nisn || "").toLowerCase().includes(q)
    );
  }
  const selectedCls = recapClassFilter !== "ALL" ? classes.find(c => c.id === recapClassFilter) : null;
  const tableContainer = document.getElementById("recap-table-container");
  if (tableContainer) {
    tableContainer.innerHTML = buildRecapTableHtml(filteredStudents, classes, selectedCls);
  }
}

function buildRecapTableHtml(students, classes, selectedCls) {
  if (students.length === 0) {
    return `<div class="p-5 text-center text-muted">Tidak ada data siswa yang cocok dengan filter saat ini.</div>`;
  }

  const assessmentsHeader = selectedCls
    ? selectedCls.assessments.map(a => `<th class="text-center">${a.name}<br><small class="text-muted fw-normal">(${a.weight}%)</small></th>`).join("")
    : `<th class="text-center">Rincian Rata-Rata Komponen</th>`;

  const rawList = students.map(s => {
    const c = classes.find(x => x.id === s.class_id);
    return c ? calculateFinalScore(s, c) : null;
  }).filter(v => v !== null);
  const convList = students.map(s => getStudentConvertedScore(s)).filter(v => v !== null);
  const rawMinMax = rawList.length ? `${Math.min(...rawList).toFixed(2)} – ${Math.max(...rawList).toFixed(2)}` : "-";
  const convMinMax = convList.length ? `${Math.min(...convList).toFixed(2)} – ${Math.max(...convList).toFixed(2)}` : "-";

  return `
    <div class="px-3 py-2 bg-light border-bottom d-flex flex-wrap gap-3 align-items-center small">
      <span><i class="bi bi-bar-chart-line text-primary me-1"></i><strong>Nilai Akhir (Sebelum Konversi):</strong> Terendah <span class="badge bg-primary-subtle text-primary">${rawList.length ? Math.min(...rawList).toFixed(2) : '-'}</span> • Tertinggi <span class="badge bg-primary-subtle text-primary">${rawList.length ? Math.max(...rawList).toFixed(2) : '-'}</span></span>
      <span><i class="bi bi-magic text-success me-1"></i><strong>Nilai Akhir (Sesudah Konversi):</strong> Terendah <span class="badge bg-success-subtle text-success">${convList.length ? Math.min(...convList).toFixed(2) : '-'}</span> • Tertinggi <span class="badge bg-success-subtle text-success">${convList.length ? Math.max(...convList).toFixed(2) : '-'}</span></span>
    </div>
    <table class="table table-hover table-bordered align-middle mb-0">
      <thead class="table-light">
        <tr>
          <th class="text-center" style="width:50px;">No</th>
          <th>NIS / NISN</th>
          <th>Nama Siswa (A–Z)</th>
          <th>Kelas</th>
          ${assessmentsHeader}
          <th class="text-center bg-light">Nilai Akhir</th>
          <th class="text-center bg-warning-subtle text-dark">Nilai Konversi</th>
          <th class="text-center bg-light">Predikat</th>
          <th class="text-center bg-light">Status</th>
          <th class="text-center" style="width:170px;">Aksi Edit</th>
        </tr>
      </thead>
      <tbody>
        ${students.map((s, idx) => {
          const cls = classes.find(c => c.id === s.class_id);
          const finalSc = cls ? calculateFinalScore(s, cls) : 0;
          const convSc = getStudentConvertedScore(s);
          const activeSc = (db.settings.useConvertedForErapor && convSc !== null) ? convSc : finalSc;
          const kkm = cls ? cls.kkm : 75;
          const pred = getPredicate(activeSc, kkm);
          const tuntas = activeSc >= kkm;

          let compCells = "";
          if (selectedCls) {
            compCells = selectedCls.assessments.map(a => {
              const avg = calculateComponentAverage(s, a);
              return `<td class="text-center fw-semibold">${avg.toFixed(1)}</td>`;
            }).join("");
          } else if (cls) {
            const badges = cls.assessments.map(a => {
              const avg = calculateComponentAverage(s, a);
              return `<span class="badge bg-light text-dark border me-1 mb-1">${a.name}: <strong>${avg.toFixed(1)}</strong></span>`;
            }).join("");
            compCells = `<td>${badges}</td>`;
          } else {
            compCells = `<td class="text-muted small">-</td>`;
          }

          return `
            <tr>
              <td class="text-center text-muted">${idx + 1}</td>
              <td>
                <div class="fw-semibold">${s.nis}</div>
                <small class="text-muted">${s.nisn || '-'}</small>
              </td>
              <td class="fw-bold text-dark">${s.name}</td>
              <td><span class="badge bg-secondary-subtle text-dark">${cls ? cls.name : '-'}</span></td>
              ${compCells}
              <td class="text-center fw-bold fs-6 text-primary">${finalSc.toFixed(2)}</td>
              <td class="text-center fw-bold fs-6 ${convSc !== null ? 'text-success bg-warning-subtle bg-opacity-25' : 'text-muted'}">${convSc !== null ? convSc.toFixed(2) : '-'}</td>
              <td class="text-center"><span class="badge ${pred.badge}">${pred.grade}</span></td>
              <td class="text-center">
                <span class="badge ${tuntas ? 'bg-success-subtle text-success' : 'bg-danger-subtle text-danger'}">${tuntas ? 'Tuntas' : 'Remedial'}</span>
              </td>
              <td class="text-center">
                <div class="btn-group btn-group-sm">
                  <button class="btn btn-primary" title="Edit Nilai Siswa Ini" onclick="editSingleStudentFromRecap('${s.id}', '${s.class_id}')">
                    <i class="bi bi-pencil-square me-1"></i> Edit
                  </button>
                  <button class="btn btn-outline-success" title="Import Nilai Kelas Ini" onclick="importClassFromRecap('${s.class_id}')">
                    <i class="bi bi-upload"></i>
                  </button>
                </div>
              </td>
            </tr>`;
        }).join("")}
      </tbody>
    </table>
  `;
}

function editSingleStudentFromRecap(studentId, classId) {
  if (classId) {
    selectedClassId = classId;
  }
  const classStudents = getActiveStudents(selectedClassId);
  const idx = classStudents.findIndex(s => s.id === studentId);
  selectedStudentIndex = idx >= 0 ? idx : 0;
  inputSubMode = "single";
  navigateTo("input-grades");
}

function importClassFromRecap(classId) {
  if (classId) {
    selectedClassId = classId;
  }
  navigateTo("import-data");
}

function goToInputFromRecap() {
  if (recapClassFilter !== "ALL") {
    selectedClassId = recapClassFilter;
  }
  inputSubMode = "matrix";
  navigateTo("input-grades");
}

function goToImportFromRecap() {
  if (recapClassFilter !== "ALL") {
    selectedClassId = recapClassFilter;
  }
  navigateTo("import-data");
}

// ==============================================================================
// 3. INPUT NILAI (MODE PER KELAS MATRIKS MULTI-PENILAIAN & MODE PER SISWA)
// ==============================================================================
function renderInputGrades(container) {
  const classes = getActiveClasses();
  if (classes.length === 0) {
    container.innerHTML = `<div class="alert alert-info">Belum ada kelas. Silakan buat kelas terlebih dahulu di menu <strong>Kelas & Bobot</strong>.</div>`;
    return;
  }
  if (!classes.find(c => c.id === selectedClassId)) selectedClassId = classes[0].id;
  const cls = classes.find(c => c.id === selectedClassId);
  cls.assessments.forEach(a => ensureAssessmentItems(a));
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
              <input type="text" id="new-std-nis" class="form-control" placeholder="Nomor Induk Siswa" />
            </div>
            <div class="mb-2">
              <label class="form-label small fw-bold">NISN</label>
              <input type="text" id="new-std-nisn" class="form-control" placeholder="Nomor Induk Siswa Nasional" />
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
          <h6 class="fw-bold mb-0">Matriks Nilai — ${cls.name} (Urut Abjad A–Z)</h6>
          <small class="text-muted">Setiap komponen menghitung <strong>rata-rata otomatis</strong> dari nilai yang terisi (kolom kosong tidak ikut membagi). Klik <strong>+ Nilai</strong> untuk menambah penilaian baru.</small>
        </div>
        <button class="btn btn-primary btn-sm" onclick="persistAllToBackend(); showToast('Seluruh nilai kelas tersimpan!', 'success')">
          <i class="bi bi-cloud-check me-1"></i> Simpan Semua Perubahan
        </button>
      </div>
      <div class="table-responsive">
        <table class="table table-bordered table-hover align-middle mb-0 table-matrix">
          <thead class="table-light">
            <tr>
              <th rowspan="2" class="sticky-col align-middle" style="min-width:205px;">Nama Siswa (A–Z) / NIS</th>
              ${cls.assessments.map((a, aIdx) => `
                <th colspan="${a.items.length + 1}" class="text-center border-start border-2">
                  <div class="d-flex justify-content-center align-items-center gap-1">
                    <span>${a.name}</span>
                    <span class="badge bg-primary-subtle text-primary">${a.weight}%</span>
                    <button class="btn btn-xs btn-outline-primary py-0 px-1 ms-1" style="font-size:0.72rem;" title="Tambah kolom penilaian di ${a.name}" onclick="quickAddAssessmentItem('${cls.id}', ${aIdx})">+ Nilai</button>
                  </div>
                </th>`).join("")}
              <th rowspan="2" class="text-center align-middle bg-light border-start border-2">Nilai Akhir</th>
              <th rowspan="2" class="text-center align-middle bg-light">Predikat</th>
              <th rowspan="2" class="text-center align-middle bg-light">Status</th>
              <th rowspan="2" class="text-center align-middle">Aksi</th>
            </tr>
            <tr>
              ${cls.assessments.map(a => `
                ${a.items.map(itemName => `
                  <th class="text-center small fw-semibold" style="min-width:78px;">${itemName}</th>
                `).join("")}
                <th class="text-center small fw-bold bg-primary-subtle text-primary" style="min-width:74px;">Rata²</th>
              `).join("")}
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
                    <div class="fw-bold text-dark">${idx + 1}. ${s.name}</div>
                    <small class="text-muted">NIS: ${s.nis}</small>
                  </td>
                  ${cls.assessments.map(a => {
                    const vals = getStudentComponentValues(s, a);
                    const compAvg = calculateComponentAverage(s, a);
                    return `
                      ${a.items.map((_, itemIdx) => `
                        <td class="text-center p-1">
                          <input type="number" min="0" max="100" step="0.1" placeholder="-"
                            class="form-control form-control-sm score-input mx-auto"
                            value="${vals[itemIdx] !== null && vals[itemIdx] !== undefined ? vals[itemIdx] : ''}"
                            onchange="updateStudentSubScore('${s.id}', '${a.id}', ${itemIdx}, this.value)" />
                        </td>
                      `).join("")}
                      <td class="text-center fw-bold text-primary bg-primary-subtle bg-opacity-25" id="avg-${s.id}-${a.id}">${compAvg.toFixed(1)}</td>
                    `;
                  }).join("")}
                  <td class="text-center fw-bold fs-6 text-primary border-start border-2" id="final-${s.id}">${finalSc.toFixed(2)}</td>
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
        <div class="d-flex align-items-center gap-2">
          <span class="badge bg-primary-subtle text-primary px-3 py-2">Siswa ${selectedStudentIndex + 1} dari ${students.length} (A–Z)</span>
          <button class="btn btn-sm btn-outline-secondary" onclick="navigateTo('student-recap')">
            <i class="bi bi-arrow-left me-1"></i> Kembali ke Rekap
          </button>
        </div>
      </div>

      <div class="row g-4">
        <div class="col-lg-8">
          <h6 class="fw-bold mb-3">Input Rincian Penilaian — ${student.name}</h6>
          ${cls.assessments.map((a, aIdx) => {
            ensureAssessmentItems(a);
            const vals = getStudentComponentValues(student, a);
            const avg = calculateComponentAverage(student, a);
            const contrib = ((avg * Number(a.weight)) / 100).toFixed(2);
            return `
              <div class="p-3 border rounded-3 mb-3 bg-light bg-opacity-50">
                <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3 pb-2 border-bottom">
                  <div>
                    <span class="fw-bold fs-6">${a.name}</span>
                    <span class="badge bg-secondary ms-1">Bobot ${a.weight}%</span>
                  </div>
                  <div class="d-flex align-items-center gap-2">
                    <span class="badge bg-primary-subtle text-primary" id="single-avg-${a.id}">Rata-rata: ${avg.toFixed(2)}</span>
                    <small class="text-primary fw-semibold" id="single-contrib-${a.id}">(+${contrib} poin)</small>
                    <button class="btn btn-xs btn-outline-primary py-0 px-2" style="font-size:0.75rem;" onclick="quickAddAssessmentItem('${cls.id}', ${aIdx})">+ Tambah Item</button>
                  </div>
                </div>
                <div class="row g-2">
                  ${a.items.map((itemName, itemIdx) => `
                    <div class="col-6 col-sm-4 col-md-3">
                      <label class="form-label small fw-semibold text-muted mb-1">${itemName}</label>
                      <input type="number" class="form-control fw-bold text-center" min="0" max="100" step="0.1" placeholder="-"
                        value="${vals[itemIdx] !== null && vals[itemIdx] !== undefined ? vals[itemIdx] : ''}"
                        oninput="syncSingleSubInput('${student.id}', '${a.id}', ${itemIdx}, this.value, ${a.weight})" />
                    </div>
                  `).join("")}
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

function syncSingleSubInput(studentId, assessmentId, itemIdx, val, weight) {
  updateStudentSubScore(studentId, assessmentId, itemIdx, val, false);
  const student = db.students.find(s => s.id === studentId);
  const cls = db.classes.find(c => c.id === student.class_id);
  const assessment = cls.assessments.find(a => a.id === assessmentId);
  const avg = calculateComponentAverage(student, assessment);
  const finalSc = calculateFinalScore(student, cls);
  const pred = getPredicate(finalSc, cls.kkm);

  const avgEl = document.getElementById("single-avg-" + assessmentId);
  const contribEl = document.getElementById("single-contrib-" + assessmentId);
  if (avgEl) avgEl.textContent = `Rata-rata: ${avg.toFixed(2)}`;
  if (contribEl) contribEl.textContent = `(+${((avg * weight) / 100).toFixed(2)} poin)`;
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

function updateStudentSubScore(studentId, assessmentId, itemIdx, value, updateDom = true) {
  const student = db.students.find(s => s.id === studentId);
  if (!student) return;
  const cls = db.classes.find(c => c.id === student.class_id);
  const assessment = cls?.assessments.find(a => a.id === assessmentId);
  if (!assessment) return;

  ensureAssessmentItems(assessment);
  const arr = getStudentComponentValues(student, assessment);
  if (value === "" || value === null || value === undefined) {
    arr[itemIdx] = null;
  } else {
    arr[itemIdx] = Math.max(0, Math.min(100, Number(value) || 0));
  }

  if (!student.scores) student.scores = {};
  student.scores[assessmentId] = arr;
  student.updated_at = new Date().toISOString();

  if (updateDom) {
    const compAvg = calculateComponentAverage(student, assessment);
    const finalSc = calculateFinalScore(student, cls);
    const pred = getPredicate(finalSc, cls.kkm);
    const tuntas = finalSc >= cls.kkm;

    const avgEl = document.getElementById(`avg-${student.id}-${assessment.id}`);
    const fEl = document.getElementById("final-" + student.id);
    const pEl = document.getElementById("pred-" + student.id);
    const sEl = document.getElementById("stat-" + student.id);

    if (avgEl) avgEl.textContent = compAvg.toFixed(1);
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
// 4. IMPORT DATA SISWA, IMPORT NILAI & KONVERSI KEHADIRAN KE SIKAP
// ==============================================================================
function renderImportData(container) {
  const classes = getActiveClasses();
  if (classes.length > 0 && !classes.find(c => c.id === selectedClassId)) selectedClassId = classes[0].id;

  container.innerHTML = `
    <div class="row g-4">
      <!-- KARTU 1: IMPORT DATA SISWA -->
      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <div class="d-flex align-items-center gap-2 mb-2">
            <span class="badge bg-primary">1</span>
            <h5 class="fw-bold mb-0">Import Data Siswa (Excel / CSV)</h5>
          </div>
          <p class="text-muted small">Unggah daftar siswa baru secara massal. Kolom wajib: <code>NIS</code>, <code>NISN</code>, <code>Nama</code>, <code>JK</code>, dan opsional <code>Kelas</code> (otomatis dibuatkan kelas jika belum ada).</p>

          <div class="mb-3">
            <button class="btn btn-outline-success btn-sm" onclick="downloadStudentTemplate()">
              <i class="bi bi-download me-1"></i> Unduh Template Excel Siswa (.xlsx)
            </button>
          </div>

          <div class="mb-3">
            <label class="form-label small fw-bold">Kelas Tujuan Default (jika kolom Kelas di Excel kosong):</label>
            <select id="import-student-target-class" class="form-select">
              ${classes.length === 0 ? '<option value="">-- Otomatis buat dari kolom Kelas Excel --</option>' : classes.map(c => `<option value="${c.id}" ${c.id === selectedClassId ? 'selected' : ''}>${c.name}</option>`).join("")}
            </select>
          </div>

          <div class="mb-3">
            <label class="form-label small fw-bold">Pilih File Excel (.xlsx / .xls / .csv):</label>
            <input type="file" class="form-control" accept=".xlsx,.xls,.csv" onchange="handleImportStudentsFile(event)" />
          </div>

          <div id="import-student-preview-area"></div>
        </div>
      </div>

      <!-- KARTU 2: IMPORT NILAI PER KELAS -->
      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <div class="d-flex align-items-center gap-2 mb-2">
            <span class="badge bg-success">2</span>
            <h5 class="fw-bold mb-0">Import Nilai Per Kelas (Excel / CSV)</h5>
          </div>
          <p class="text-muted small">Unduh template nilai yang sudah berisi daftar siswa urut abjad (A–Z) dan seluruh kolom sub-penilaian kelas terpilih, isi nilainya di Excel, lalu unggah kembali.</p>

          <div class="mb-3">
            <label class="form-label small fw-bold">Pilih Kelas:</label>
            <select id="import-grade-class" class="form-select" onchange="selectedClassId=this.value">
              ${classes.map(c => `<option value="${c.id}" ${c.id === selectedClassId ? 'selected' : ''}>${c.name} (${c.assessments.length} Komponen)</option>`).join("")}
            </select>
          </div>

          <div class="mb-3">
            <button class="btn btn-outline-primary btn-sm" ${classes.length === 0 ? 'disabled' : ''} onclick="downloadGradeTemplate()">
              <i class="bi bi-file-earmark-spreadsheet me-1"></i> Unduh Template Nilai Kelas Ini (.xlsx)
            </button>
          </div>

          <div class="mb-3">
            <label class="form-label small fw-bold">Unggah File Nilai Terisi (.xlsx / .xls / .csv):</label>
            <input type="file" class="form-control" ${classes.length === 0 ? 'disabled' : ''} accept=".xlsx,.xls,.csv" onchange="handleImportGradesFile(event)" />
          </div>

          <div id="import-grade-preview-area"></div>
        </div>
      </div>

      <!-- KARTU 3: IMPORT REKAP KEHADIRAN -> KONVERSI SKALA 100 KE SIKAP -->
      <div class="col-12">
        <div class="card card-modern p-4 border-start border-4 border-warning">
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
            <div class="d-flex align-items-center gap-2">
              <span class="badge bg-warning text-dark">3</span>
              <h5 class="fw-bold mb-0">Import Rekap Kehadiran → Konversi Skala 100 (Sikap / Kedisiplinan)</h5>
            </div>
            <span class="badge bg-primary-subtle text-primary">Rumus: (Hadir Siswa ÷ Hadir Terbanyak di Kelasnya) × 100</span>
          </div>
          <p class="text-muted small mb-3">
            Unggah file rekap absensi (<code>.xlsx</code> / <code>.xls</code> / <code>.csv</code>) yang memiliki kolom <code>NIS</code>, <code>Nama Siswa</code>, <code>Kelas</code>, dan <code>Hadir</code>.
            Sistem otomatis mencari jumlah hadir tertinggi di masing-masing kelas sebagai pembagi, mengonversinya ke skala 0–100, serta memasukkannya ke komponen <strong>Sikap</strong>.
          </p>

          <div class="row g-3 align-items-end mb-3">
            <div class="col-md-5">
              <label class="form-label small fw-bold">Pilih File Rekap Absensi (.xlsx / .xls / .csv):</label>
              <input type="file" class="form-control" accept=".xls,.xlsx,.csv" onchange="handleImportAttendanceFile(event)" />
            </div>
            <div class="col-md-4">
              <label class="form-label small fw-bold">Nama Komponen Tujuan:</label>
              <input type="text" id="att-target-component" class="form-control" value="Sikap" />
            </div>
            <div class="col-md-3">
              <label class="form-label small fw-bold">Nama Sub-Penilaian:</label>
              <input type="text" id="att-target-item" class="form-control" value="Kehadiran" />
            </div>
          </div>

          <div id="import-attendance-preview-area"></div>
        </div>
      </div>

      <!-- KARTU 4: IMPORT RIWAYAT NILAI RAPOR SEBELUMNYA (SMT 1 - SMT 4 / PORTAL) -->
      <div class="col-12">
        <div class="card card-modern p-4 border-start border-4 border-info">
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
            <div class="d-flex align-items-center gap-2">
              <span class="badge bg-info text-dark">4</span>
              <h5 class="fw-bold mb-0">Import Riwayat Nilai Rapor Sebelumnya (Smt 1–4 / Rata-Rata Portal)</h5>
            </div>
            <span class="badge bg-info-subtle text-dark border border-info-subtle">Mendukung Multi-Sheet (Kelas XII A s.d. XII F sekaligus)</span>
          </div>
          <p class="text-muted small mb-3">
            Unggah file rekap perkembangan nilai rapor (seperti <code>Rekap_Nilai_Rapor_XII_A_sampai_XII_F_Matematika_Umum.xlsx</code>).
            Sistem otomatis membaca seluruh sheet kelas (<code>Smt 1</code>, <code>Smt 2</code>, <code>Smt 3</code>, <code>Smt 4</code>, dan <code>Rata-Rata Portal</code>), mencocokkan berdasarkan <strong>NIS / NISN</strong>, sehingga siswa dapat mengecek riwayat rapornya dan guru dapat membandingkannya dengan nilai <strong>Semester 5</strong> saat ini.
          </p>

          <div class="row g-3 align-items-end mb-3">
            <div class="col-md-7">
              <label class="form-label small fw-bold">Pilih File Rekap Nilai Rapor (.xlsx / .xls):</label>
              <input type="file" class="form-control" accept=".xlsx,.xls" onchange="handleImportHistoryFile(event)" />
            </div>
            <div class="col-md-5">
              <div class="form-check form-switch pb-2">
                <input class="form-check-input" type="checkbox" id="hist-create-missing-students" checked />
                <label class="form-check-label small fw-semibold" for="hist-create-missing-students">
                  Otomatis daftarkan siswa & kelas jika belum ada di portal
                </label>
              </div>
            </div>
          </div>

          <div id="import-history-preview-area"></div>
        </div>
      </div>
    </div>
  `;
}

function parseMatrixToRows(matrix) {
  let headerRowIdx = -1;
  let colMap = {};

  for (let i = 0; i < Math.min(matrix.length, 30); i++) {
    const row = (matrix[i] || []).map(c => String(c ?? "").trim().toLowerCase());
    const idxNis = row.findIndex(c => c === "nis" || c === "no induk" || c === "nomor induk");
    const idxNama = row.findIndex(c => c.includes("nama"));
    const idxKelas = row.findIndex(c => c.includes("kelas") || c === "rombel");
    const idxHadir = row.findIndex(c => c === "hadir" || c === "h" || c.includes("kehadiran"));

    if (idxNis !== -1 && idxNama !== -1 && idxKelas !== -1 && idxHadir !== -1) {
      headerRowIdx = i;
      colMap = {
        nis: idxNis,
        nama: idxNama,
        kelas: idxKelas,
        hadir: idxHadir,
        sakit: row.findIndex(c => c === "sakit" || c === "s"),
        izin: row.findIndex(c => c === "izin" || c === "i"),
        alpa: row.findIndex(c => c === "alpa" || c === "alpha" || c === "a")
      };
      break;
    }
  }

  if (headerRowIdx === -1) return [];

  const result = [];
  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const row = matrix[r] || [];
    const nis = String(row[colMap.nis] ?? "").trim();
    const name = String(row[colMap.nama] ?? "").trim();
    const className = String(row[colMap.kelas] ?? "").trim();
    if (!nis || !name || !className) continue;
    if (nis.toLowerCase() === "nis" || name.toLowerCase().includes("nama siswa")) continue;

    result.push({
      nis,
      name,
      className,
      hadir: Number(row[colMap.hadir] ?? 0) || 0,
      sakit: colMap.sakit !== -1 ? (Number(row[colMap.sakit] ?? 0) || 0) : 0,
      izin: colMap.izin !== -1 ? (Number(row[colMap.izin] ?? 0) || 0) : 0,
      alpa: colMap.alpa !== -1 ? (Number(row[colMap.alpa] ?? 0) || 0) : 0
    });
  }
  return result.sort((a, b) => a.className.localeCompare(b.className, "id") || a.name.localeCompare(b.name, "id"));
}

function handleImportAttendanceFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(evt) {
    const buffer = evt.target.result;
    const bytes = new Uint8Array(buffer);
    let matrix = [];

    let textPreview = "";
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      textPreview = new TextDecoder("utf-16le").decode(buffer);
    } else if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      textPreview = new TextDecoder("utf-16be").decode(buffer);
    } else {
      textPreview = new TextDecoder("utf-8").decode(buffer);
    }

    const trimmedLower = textPreview.replace(/^﻿/, "").trim().toLowerCase();
    if (trimmedLower.startsWith("<") || trimmedLower.includes("<table")) {
      const parser = new DOMParser();
      const doc = parser.parseFromString(textPreview, "text/html");
      const trs = Array.from(doc.querySelectorAll("tr"));
      matrix = trs.map(tr => Array.from(tr.querySelectorAll("th,td")).map(td => td.textContent.trim()));
    } else {
      const wb = XLSX.read(buffer, { type: "array" });
      const ws = wb.Sheets[wb.SheetNames[0]];
      matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
    }

    const parsed = parseMatrixToRows(matrix);

    if (parsed.length === 0) {
      document.getElementById("import-attendance-preview-area").innerHTML =
        `<div class="alert alert-danger py-2 small">Tidak ditemukan kolom <code>NIS</code>, <code>Nama Siswa</code>, <code>Kelas</code>, dan <code>Hadir</code> yang valid.</div>`;
      return;
    }

    const maxHadirPerKelas = {};
    parsed.forEach(item => {
      const k = item.className;
      if (!maxHadirPerKelas[k] || item.hadir > maxHadirPerKelas[k]) {
        maxHadirPerKelas[k] = item.hadir;
      }
    });

    importAttendancePreview = parsed.map(item => {
      const maxH = maxHadirPerKelas[item.className] || 1;
      const skorSkala100 = Math.round(((item.hadir / maxH) * 100) * 100) / 100;
      return {
        ...item,
        maxHadirKelas: maxH,
        skorSkala100
      };
    });

    const summaryBadges = Object.entries(maxHadirPerKelas).map(([kls, maxVal]) =>
      `<span class="badge bg-light text-dark border me-1 mb-1">${kls}: Maks <strong>${maxVal}</strong> hadir</span>`
    ).join("");

    const area = document.getElementById("import-attendance-preview-area");
    area.innerHTML = `
      <div class="alert alert-info py-2 small mb-2">
        <div>Terbaca <strong>${importAttendancePreview.length}</strong> siswa dari <strong>${Object.keys(maxHadirPerKelas).length}</strong> kelas. Pembagi tertinggi per kelas:</div>
        <div class="mt-1">${summaryBadges}</div>
      </div>
      <div class="table-responsive mb-3" style="max-height:240px;">
        <table class="table table-sm table-bordered small align-middle mb-0">
          <thead class="table-light">
            <tr>
              <th>Kelas</th>
              <th>NIS</th>
              <th>Nama Siswa (A–Z)</th>
              <th class="text-center">Hadir / Maks</th>
              <th class="text-center">Alpa</th>
              <th class="text-center bg-warning-subtle">Nilai Skala 100</th>
            </tr>
          </thead>
          <tbody>
            ${importAttendancePreview.map(r => `
              <tr>
                <td class="fw-semibold">${r.className}</td>
                <td>${r.nis}</td>
                <td>${r.name}</td>
                <td class="text-center">${r.hadir} / ${r.maxHadirKelas}</td>
                <td class="text-center ${r.alpa > 0 ? 'text-danger fw-bold' : ''}">${r.alpa}</td>
                <td class="text-center fw-bold text-primary bg-warning-subtle bg-opacity-25">${r.skorSkala100.toFixed(2)}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <button class="btn btn-warning fw-bold w-100" onclick="commitImportAttendance()">
        <i class="bi bi-check2-circle me-1"></i> Terapkan Nilai Kehadiran ke Komponen Sikap (${importAttendancePreview.length} Siswa)
      </button>
    `;
  };
  reader.readAsArrayBuffer(file);
}

function normalizeClassKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/^kelas\s+/i, "")
    .replace(/[^a-z0-9]/g, "");
}

function normalizeNisKey(nis) {
  return String(nis || "").trim().replace(/\s+/g, "");
}

function commitImportAttendance() {
  if (importAttendancePreview.length === 0) return;
  const compName = (document.getElementById("att-target-component").value || "Sikap").trim();
  const itemName = (document.getElementById("att-target-item").value || "Kehadiran").trim();
  const now = new Date().toISOString();
  let updatedCount = 0;

  importAttendancePreview.forEach(row => {
    const rowClassKey = normalizeClassKey(row.className);
    const rowNisKey = normalizeNisKey(row.nis);

    let cls = getActiveClasses().find(c => normalizeClassKey(c.name) === rowClassKey);
    let student = getActiveStudents().find(s => normalizeNisKey(s.nis) === rowNisKey);
    if (!cls && student) {
      cls = getActiveClasses().find(c => c.id === student.class_id);
    }

    if (!cls) {
      cls = {
        id: "cls-" + Date.now() + "-" + Math.floor(Math.random() * 10000),
        name: "Kelas " + row.className,
        kkm: 75,
        status: "Sementara",
        assessments: [
          { id: "k_uh", name: "Ulangan", weight: 30, items: ["UH 1", "UH 2"] },
          { id: "k_tgs", name: "Tugas", weight: 30, items: ["Tugas 1", "Tugas 2"] },
          { id: "k_sum", name: "ASAS", weight: 30, items: ["ASAS"] },
          { id: "k_sikap", name: compName, weight: 10, items: [itemName] }
        ],
        updated_at: now,
        deleted_at: null
      };
      db.classes.push(cls);
    }

    const targetCompLower = compName.toLowerCase();
    let comp = cls.assessments.find(a => {
      const aLower = a.name.toLowerCase().trim();
      return aLower === targetCompLower ||
        (targetCompLower.includes("sikap") && aLower.includes("sikap"));
    });

    if (!comp) {
      comp = {
        id: "cmp-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
        name: compName,
        weight: 0,
        items: [itemName]
      };
      cls.assessments.push(comp);
      cls.updated_at = now;
    }

    ensureAssessmentItems(comp);
    let itemIdx = comp.items.findIndex(it => it.toLowerCase().trim() === itemName.toLowerCase());
    if (itemIdx === -1) {
      comp.items.push(itemName);
      itemIdx = comp.items.length - 1;
      cls.updated_at = now;
    }

    if (!student) {
      student = {
        id: "std-" + Date.now() + "-" + Math.floor(Math.random() * 100000),
        nis: row.nis,
        nisn: "",
        name: row.name,
        gender: "L",
        class_id: cls.id,
        scores: {},
        note: "",
        updated_at: now,
        deleted_at: null
      };
      db.students.push(student);
    }

    const arr = getStudentComponentValues(student, comp);
    arr[itemIdx] = row.skorSkala100;
    if (!student.scores) student.scores = {};
    student.scores[comp.id] = arr;
    student.updated_at = now;
    updatedCount++;
  });

  persistAllToBackend();
  showToast(`Berhasil mengonversi & menyimpan nilai kehadiran ${updatedCount} siswa ke komponen Sikap!`, "success");
  navigateTo("student-recap");
}

function downloadStudentTemplate() {
  const wsData = [["NIS", "NISN", "Nama", "JK", "Kelas"]];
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
    }))
    .filter(r => r.nis && r.name)
    .sort((a, b) => a.name.localeCompare(b.name, "id", { sensitivity: "base" }));

    const area = document.getElementById("import-student-preview-area");
    area.innerHTML = `
      <div class="alert alert-info py-2 small">Ditemukan <strong>${importStudentPreview.length}</strong> baris data siswa valid (diurutkan A–Z).</div>
      <div class="table-responsive" style="max-height:200px;">
        <table class="table table-sm table-bordered small">
          <thead><tr><th>NIS</th><th>Nama (A–Z)</th><th>Kelas</th><th>Status</th></tr></thead>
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
            { id: "a1", name: "Ulangan Harian", weight: 30, items: ["UH 1", "UH 2"] },
            { id: "a2", name: "Tugas", weight: 30, items: ["Tugas 1", "Tugas 2"] },
            { id: "a3", name: "PTS / PAS", weight: 30, items: ["PTS", "PAS"] },
            { id: "a4", name: "Sikap", weight: 10, items: ["Kehadiran"] }
          ],
          updated_at: now,
          deleted_at: null
        };
        db.classes.push(foundCls);
      }
      targetClassId = foundCls.id;
    }

    if (!targetClassId) {
      let fallbackCls = getActiveClasses()[0];
      if (!fallbackCls) {
        fallbackCls = {
          id: "cls-" + Date.now(),
          name: "Kelas Umum",
          kkm: 75,
          status: "Sementara",
          assessments: [
            { id: "a1", name: "Ulangan Harian", weight: 30, items: ["UH 1", "UH 2"] },
            { id: "a2", name: "Tugas", weight: 30, items: ["Tugas 1", "Tugas 2"] },
            { id: "a3", name: "PTS / PAS", weight: 30, items: ["PTS", "PAS"] },
            { id: "a4", name: "Sikap", weight: 10, items: ["Kehadiran"] }
          ],
          updated_at: now,
          deleted_at: null
        };
        db.classes.push(fallbackCls);
      }
      targetClassId = fallbackCls.id;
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
  navigateTo("student-recap");
}

function downloadGradeTemplate() {
  const classId = document.getElementById("import-grade-class").value;
  const cls = getActiveClasses().find(c => c.id === classId);
  const students = getActiveStudents(classId);
  if (!cls) return;

  const itemCols = [];
  cls.assessments.forEach(a => {
    ensureAssessmentItems(a);
    a.items.forEach(itemName => {
      itemCols.push(`${a.name} - ${itemName}`);
    });
  });

  const headers = ["NIS", "Nama Siswa", ...itemCols, "Catatan"];
  const rows = students.map(s => {
    const valCols = [];
    cls.assessments.forEach(a => {
      const vals = getStudentComponentValues(s, a);
      a.items.forEach((_, idx) => {
        valCols.push(vals[idx] !== null && vals[idx] !== undefined ? vals[idx] : "");
      });
    });
    return [s.nis, s.name, ...valCols, s.note || ""];
  });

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
          ensureAssessmentItems(a);
          const arr = getStudentComponentValues(student, a);
          a.items.forEach((itemName, idx) => {
            const colFull = `${a.name} - ${itemName}`;
            const rawVal = r[colFull] !== undefined ? r[colFull] : r[itemName];
            if (rawVal !== undefined && rawVal !== "") {
              arr[idx] = Math.max(0, Math.min(100, Number(rawVal) || 0));
            }
          });
          newScores[a.id] = arr;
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
  navigateTo("student-recap");
}

// ==============================================================================
// 5. KELOLA KELAS, SUB-PENILAIAN & BOBOT PENILAIAN (TOTAL 100%)
// ==============================================================================
function renderManageClasses(container) {
  const classes = getActiveClasses();
  container.innerHTML = `
    <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
      <p class="text-muted mb-0">Atur komponen pembobotan (total tepat <strong>100%</strong>) dan daftar sub-penilaian di dalam setiap komponen (misal: <em>UH 1, UH 2, Sikap: Kehadiran & Keaktifan</em> — diambil rata-ratanya).</p>
      <button class="btn btn-primary" onclick="addNewClass()">
        <i class="bi bi-plus-circle me-1"></i> Tambah Kelas Baru
      </button>
    </div>

    ${classes.length === 0 ? `<div class="card card-modern p-5 text-center text-muted">Belum ada kelas terdaftar. Klik tombol <strong>Tambah Kelas Baru</strong> di kanan atas untuk memulai.</div>` : `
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

              <div class="mb-2">
                ${cls.assessments.map((a, idx) => {
                  ensureAssessmentItems(a);
                  return `
                    <div class="border rounded-3 p-2.5 mb-2 bg-light bg-opacity-50">
                      <div class="d-flex align-items-center gap-2 mb-2">
                        <input type="text" class="form-control form-control-sm fw-bold" value="${a.name}" placeholder="Nama Komponen (misal: Ulangan / Sikap)" onchange="updateAssessment('${cls.id}', ${idx}, 'name', this.value)" />
                        <div class="input-group input-group-sm" style="width:120px;">
                          <input type="number" class="form-control text-center fw-bold" value="${a.weight}" onchange="updateAssessment('${cls.id}', ${idx}, 'weight', Number(this.value))" />
                          <span class="input-group-text">%</span>
                        </div>
                        <button class="btn btn-sm btn-link text-danger p-0" title="Hapus Komponen" onclick="removeAssessment('${cls.id}', ${idx})"><i class="bi bi-trash"></i></button>
                      </div>

                      <div class="ps-2 border-start border-2 border-primary">
                        <small class="text-muted d-block mb-1" style="font-size:0.75rem;">Daftar Penilaian (Diambil Rata-ratanya):</small>
                        <div class="d-flex flex-wrap gap-1 align-items-center">
                          ${a.items.map((itemName, itemIdx) => `
                            <div class="input-group input-group-sm" style="width:135px;">
                              <input type="text" class="form-control form-control-sm bg-white" value="${itemName}" onchange="updateAssessmentItemName('${cls.id}', ${idx}, ${itemIdx}, this.value)" />
                              ${a.items.length > 1 ? `<button class="btn btn-outline-danger px-1" type="button" onclick="removeAssessmentItem('${cls.id}', ${idx}, ${itemIdx})">×</button>` : ''}
                            </div>
                          `).join("")}
                          <button class="btn btn-sm btn-outline-primary py-0 px-2" style="font-size:0.78rem;" onclick="addAssessmentItem('${cls.id}', ${idx})">
                            <i class="bi bi-plus"></i> Penilaian
                          </button>
                        </div>
                      </div>
                    </div>`;
                }).join("")}
              </div>

              <div class="d-flex justify-content-between align-items-center mt-auto pt-2 border-top">
                <button class="btn btn-sm btn-outline-primary" onclick="addAssessment('${cls.id}')">
                  <i class="bi bi-plus"></i> Komponen Bobot
                </button>
                <div>
                  <span class="fw-bold me-2">Total Bobot:</span>
                  <span class="badge ${isValid ? 'bg-success' : 'bg-danger'} fs-6">${totalWeight}%</span>
                </div>
              </div>
            </div>
          </div>`;
      }).join("")}
    </div>`}
  `;
}

function addNewClass() {
  const now = new Date().toISOString();
  db.classes.push({
    id: "cls-" + Date.now(),
    name: "Kelas " + (getActiveClasses().length + 1),
    kkm: 75,
    status: "Sementara",
    assessments: [
      { id: "k1", name: "Ulangan Harian", weight: 30, items: ["UH 1", "UH 2"] },
      { id: "k2", name: "Tugas", weight: 30, items: ["Tugas 1", "Tugas 2"] },
      { id: "k3", name: "PTS / PAS", weight: 30, items: ["PTS", "PAS"] },
      { id: "k4", name: "Sikap", weight: 10, items: ["Kehadiran", "Keaktifan"] }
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
  cls.assessments.push({ id: "cmp-" + Date.now(), name: "Komponen Baru", weight: 0, items: ["Penilaian 1"] });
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

function addAssessmentItem(classId, assessmentIdx) {
  const cls = db.classes.find(c => c.id === classId);
  if (!cls) return;
  const a = ensureAssessmentItems(cls.assessments[assessmentIdx]);
  const nextNum = a.items.length + 1;
  a.items.push(`${a.name} ${nextNum}`);
  cls.updated_at = new Date().toISOString();
  persistAllToBackend();
  renderCurrentView();
}

function quickAddAssessmentItem(classId, assessmentIdx) {
  addAssessmentItem(classId, assessmentIdx);
  showToast("Kolom penilaian baru ditambahkan ke komponen!", "success");
}

function updateAssessmentItemName(classId, assessmentIdx, itemIdx, val) {
  const cls = db.classes.find(c => c.id === classId);
  if (!cls) return;
  const a = ensureAssessmentItems(cls.assessments[assessmentIdx]);
  a.items[itemIdx] = val.trim() || `Penilaian ${itemIdx + 1}`;
  cls.updated_at = new Date().toISOString();
  persistAllToBackend();
}

function removeAssessmentItem(classId, assessmentIdx, itemIdx) {
  const cls = db.classes.find(c => c.id === classId);
  if (!cls) return;
  const a = ensureAssessmentItems(cls.assessments[assessmentIdx]);
  if (a.items.length <= 1) return;
  a.items.splice(itemIdx, 1);

  getActiveStudents(classId).forEach(s => {
    if (Array.isArray(s.scores?.[a.id])) {
      s.scores[a.id].splice(itemIdx, 1);
      s.updated_at = new Date().toISOString();
    }
  });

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
// 6. EKSPOR EXCEL (.XLSX) SIAP SALIN E-RAPOR & LEGER LENGKAP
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
            <select id="export-class-select" class="form-select">
              <option value="ALL">Semua Kelas (Multi-Sheet)</option>
              ${classes.map(c => `<option value="${c.id}" ${c.id === selectedClassId ? 'selected' : ''}>${c.name} (${c.status})</option>`).join("")}
            </select>
          </div>
          <div class="alert ${db.settings.useConvertedForErapor ? 'alert-success' : 'alert-secondary'} py-2 small mb-3">
            <div class="d-flex justify-content-between align-items-center">
              <span>
                <i class="bi ${db.settings.useConvertedForErapor ? 'bi-check-circle-fill' : 'bi-info-circle'} me-1"></i>
                Sumber Nilai E-Rapor: <strong>${db.settings.useConvertedForErapor ? 'Nilai Konversi (Aktif)' : 'Nilai Akhir Murni'}</strong>
              </span>
              <button class="btn btn-xs btn-outline-dark py-0 px-2" style="font-size:0.75rem;" onclick="navigateTo('grade-conversion')">Ubah</button>
            </div>
          </div>
          <div class="form-check form-switch mb-3">
            <input class="form-check-input" type="checkbox" id="export-round-toggle" checked />
            <label class="form-check-label small" for="export-round-toggle">Bulatkan Nilai Akhir ke Bilangan Bulat (Standar E-Rapor)</label>
          </div>
          <div class="d-grid gap-2">
            <button class="btn btn-success btn-lg" ${classes.length === 0 ? 'disabled' : ''} onclick="downloadExcelErapor('erapor')">
              <i class="bi bi-download me-2"></i> Unduh Format Siap Salin E-Rapor (.xlsx)
            </button>
            <button class="btn btn-outline-primary" ${classes.length === 0 ? 'disabled' : ''} onclick="downloadExcelErapor('leger')">
              <i class="bi bi-table me-2"></i> Unduh Leger Lengkap Semua Penilaian (.xlsx)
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
        const convFinal = getStudentConvertedScore(s);
        const effectiveScore = getEffectiveEraporScore(s, cls);
        const nilaiRapor = doRound ? Math.round(effectiveScore) : effectiveScore;
        const pred = getPredicate(effectiveScore, cls.kkm);
        return {
          "No": idx + 1,
          "NIS": s.nis,
          "NISN": s.nisn || "",
          "Nama Siswa": s.name,
          "Kelas": cls.name,
          "Nilai Murni": rawFinal,
          "Nilai Konversi": convFinal !== null ? convFinal : "-",
          "Nilai Rapor": nilaiRapor,
          "Predikat": pred.grade,
          "Status KKM": effectiveScore >= cls.kkm ? "Tuntas" : "Belum Tuntas",
          "Deskripsi Capaian Kompetensi": s.note || generateCompetencyDescription(s, cls, effectiveScore)
        };
      });
    } else {
      rows = students.map((s, idx) => {
        const rawFinal = calculateFinalScore(s, cls);
        const convFinal = getStudentConvertedScore(s);
        const effectiveScore = getEffectiveEraporScore(s, cls);
        const obj = {
          "No": idx + 1,
          "NIS": s.nis,
          "NISN": s.nisn || "",
          "Nama Siswa": s.name
        };
        cls.assessments.forEach(a => {
          ensureAssessmentItems(a);
          const vals = getStudentComponentValues(s, a);
          a.items.forEach((itemName, i) => {
            obj[`${a.name} - ${itemName}`] = vals[i] !== null && vals[i] !== undefined ? vals[i] : "";
          });
          obj[`Rata2 ${a.name} (${a.weight}%)`] = calculateComponentAverage(s, a);
        });
        obj["Nilai Akhir Murni"] = rawFinal;
        obj["Nilai Konversi"] = convFinal !== null ? convFinal : "";
        obj["Nilai Rapor Aktif"] = doRound ? Math.round(effectiveScore) : effectiveScore;
        obj["Predikat"] = getPredicate(effectiveScore, cls.kkm).grade;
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
// 6B. KONVERSI NILAI AKHIR (INTERPOLASI LINEAR PER KELAS / SATU TINGKATAN)
// ==============================================================================
function renderGradeConversion(container) {
  const classes = getActiveClasses();
  if (classes.length === 0) {
    container.innerHTML = `<div class="alert alert-info">Belum ada kelas terdaftar. Silakan buat kelas dan isi nilai terlebih dahulu.</div>`;
    return;
  }

  // Filter valid selected class IDs
  convSelectedClassIds = convSelectedClassIds.filter(id => classes.some(c => c.id === id));
  if (convSelectedClassIds.length === 0) {
    convSelectedClassIds = [classes[0].id];
  }

  // Group classes by detected grade level prefix (e.g., X, XI, XII)
  const levelGroups = {};
  classes.forEach(c => {
    const clean = c.name.replace(/^kelas\s+/i, "").trim();
    const match = clean.match(/^(XII|XI|X|12|11|10)\b/i);
    const lvl = match ? match[1].toUpperCase() : "LAINNYA";
    if (!levelGroups[lvl]) levelGroups[lvl] = [];
    levelGroups[lvl].push(c.id);
  });

  container.innerHTML = `
    <!-- PANEL KONTROL KEBIJAKAN NILAI KONVERSI (E-RAPOR & TAMPILAN SISWA) -->
    <div class="card card-modern p-4 mb-4 border-start border-4 border-primary">
      <div class="row g-3 align-items-center">
        <div class="col-lg-6">
          <div class="form-check form-switch p-3 border rounded-3 bg-light">
            <input class="form-check-input ms-0 me-2" type="checkbox" role="switch" id="toggle-conv-erapor"
              ${db.settings.useConvertedForErapor ? 'checked' : ''}
              onchange="toggleConversionPolicy('useConvertedForErapor', this.checked)" />
            <label class="form-check-label fw-bold text-dark" for="toggle-conv-erapor">
              Gunakan Nilai Konversi untuk Ekspor E-Rapor
            </label>
            <div class="small text-muted mt-1">
              ${db.settings.useConvertedForErapor
                ? '<span class="text-success fw-semibold"><i class="bi bi-check-circle-fill me-1"></i>AKTIF:</span> Saat ekspor Excel E-Rapor, kolom <strong>Nilai Rapor</strong> otomatis mengambil dari <strong>Nilai Konversi</strong>.'
                : '<span class="text-secondary"><i class="bi bi-dash-circle me-1"></i>NONAKTIF:</span> Ekspor E-Rapor menggunakan <strong>Nilai Akhir Murni</strong>.'}
            </div>
          </div>
        </div>

        <div class="col-lg-6">
          <div class="form-check form-switch p-3 border rounded-3 bg-light">
            <input class="form-check-input ms-0 me-2" type="checkbox" role="switch" id="toggle-conv-student"
              ${db.settings.showConvertedToStudent ? 'checked' : ''}
              onchange="toggleConversionPolicy('showConvertedToStudent', this.checked)" />
            <label class="form-check-label fw-bold text-dark" for="toggle-conv-student">
              Tampilkan Nilai Konversi di Halaman Cek Nilai Siswa
            </label>
            <div class="small text-muted mt-1">
              ${db.settings.showConvertedToStudent
                ? '<span class="text-primary fw-semibold"><i class="bi bi-eye-fill me-1"></i>TAMPIL KE SISWA:</span> Siswa akan melihat <strong>Nilai Akhir (Konversi)</strong> saat mengecek nilai dengan NIS.'
                : '<span class="text-secondary"><i class="bi bi-eye-slash-fill me-1"></i>TERSEMBUNYI:</span> Siswa hanya melihat <strong>Nilai Akhir Murni</strong> (nilai konversi hanya untuk arsip guru).'}
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- PANEL PENGATURAN RUMUS & PEMILIHAN KELAS / TINGKATAN -->
    <div class="row g-4">
      <div class="col-lg-5">
        <div class="card card-modern p-4 h-100">
          <h5 class="fw-bold mb-1"><i class="bi bi-sliders2 text-primary me-2"></i>Pengaturan Konversi</h5>
          <p class="text-muted small mb-3">Rumus interpolasi linear: <code>B_min + ((Nilai - X_min) / (X_max - X_min)) × (B_max - B_min)</code></p>

          <!-- Pilihan Kelas / Tingkatan -->
          <div class="mb-3">
            <div class="d-flex justify-content-between align-items-center mb-1">
              <label class="form-label small fw-bold mb-0">1. Pilih Kelas yang Akan Dikonversi:</label>
              <div class="btn-group btn-group-xs">
                <button type="button" class="btn btn-outline-secondary py-0 px-2" style="font-size:0.72rem;" onclick="selectAllConversionClasses(true)">Pilih Semua</button>
                <button type="button" class="btn btn-outline-secondary py-0 px-2" style="font-size:0.72rem;" onclick="selectAllConversionClasses(false)">Reset</button>
              </div>
            </div>

            <!-- Tombol Pintas Pilih Satu Tingkatan -->
            <div class="mb-2 d-flex flex-wrap gap-1">
              ${Object.entries(levelGroups).map(([lvl, ids]) => `
                <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2" style="font-size:0.75rem;"
                  onclick="selectConversionLevel([${ids.map(id => `'${id}'`).join(',')}])">
                  <i class="bi bi-layers me-1"></i>Tingkat ${lvl} (${ids.length} Kelas)
                </button>
              `).join("")}
            </div>

            <div class="border rounded-3 p-2.5 bg-light bg-opacity-50" style="max-height:170px; overflow-y:auto;">
              ${classes.map(c => {
                const checked = convSelectedClassIds.includes(c.id);
                const count = getActiveStudents(c.id).length;
                return `
                  <div class="form-check mb-1">
                    <input class="form-check-input" type="checkbox" id="conv-cls-${c.id}" value="${c.id}"
                      ${checked ? 'checked' : ''} onchange="toggleConversionClass('${c.id}', this.checked)" />
                    <label class="form-check-label small fw-semibold" for="conv-cls-${c.id}">
                      ${c.name} <span class="text-muted fw-normal">(${count} siswa)</span>
                    </label>
                  </div>`;
              }).join("")}
            </div>
          </div>

          <!-- Cakupan Acuan Nilai Tertinggi & Terendah Asal -->
          <div class="mb-3">
            <label class="form-label small fw-bold">2. Basis Acuan Nilai Tertinggi & Terendah Asal:</label>
            <div class="btn-group w-100" role="group">
              <input type="radio" class="btn-check" name="convScope" id="scope-per-class" value="per_class"
                ${convScopeMode === 'per_class' ? 'checked' : ''} onchange="convScopeMode='per_class'; calculateConversionPreview()">
              <label class="btn btn-outline-primary btn-sm" for="scope-per-class">
                <i class="bi bi-building me-1"></i> Masing-Masing Kelas
              </label>

              <input type="radio" class="btn-check" name="convScope" id="scope-cohort" value="cohort"
                ${convScopeMode === 'cohort' ? 'checked' : ''} onchange="convScopeMode='cohort'; calculateConversionPreview()">
              <label class="btn btn-outline-primary btn-sm" for="scope-cohort">
                <i class="bi bi-people-fill me-1"></i> Gabungan Seluruh Terpilih
              </label>
            </div>
            <small class="text-muted d-block mt-1" style="font-size:0.75rem;">
              ${convScopeMode === 'per_class'
                ? 'Setiap kelas dihitung berdasarkan nilai terendah & tertinggi di kelasnya sendiri.'
                : 'Nilai terendah & tertinggi diambil dari gabungan semua kelas yang dicentang (satu tingkatan).'}
            </small>
          </div>

          <!-- Batas Target Terendah & Tertinggi -->
          <div class="row g-2 mb-3">
            <div class="col-6">
              <label class="form-label small fw-bold">Batas Nilai Terendah:</label>
              <input type="number" id="conv-min-input" class="form-control form-control-lg text-center fw-bold text-danger"
                min="0" max="100" step="0.1" value="${convMinTarget}"
                oninput="convMinTarget=Number(this.value); calculateConversionPreview()" />
            </div>
            <div class="col-6">
              <label class="form-label small fw-bold">Batas Nilai Tertinggi:</label>
              <input type="number" id="conv-max-input" class="form-control form-control-lg text-center fw-bold text-success"
                min="0" max="100" step="0.1" value="${convMaxTarget}"
                oninput="convMaxTarget=Number(this.value); calculateConversionPreview()" />
            </div>
          </div>

          <div class="d-grid gap-2 mt-auto">
            <button class="btn btn-primary btn-lg fw-bold" onclick="commitGradeConversion()">
              <i class="bi bi-check2-circle me-1"></i> Simpan Hasil Konversi ke Kolom Baru
            </button>
            <button class="btn btn-outline-danger btn-sm" onclick="clearConvertedScores()">
              <i class="bi bi-eraser me-1"></i> Hapus Nilai Konversi pada Kelas Terpilih
            </button>
          </div>
        </div>
      </div>

      <!-- PRATINJAU HASIL KONVERSI -->
      <div class="col-lg-7">
        <div class="card card-modern p-4 h-100">
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
            <div>
              <h5 class="fw-bold mb-0">Pratinjau Hasil Konversi (Urut Peringkat Nilai Tertinggi → Terendah)</h5>
              <small class="text-muted">Diurutkan berdasarkan peringkat nilai hasil konversi sebelum disimpan.</small>
            </div>
            <span class="badge bg-warning text-dark px-3 py-2" id="conv-preview-count">0 Siswa</span>
          </div>

          <div id="conv-stats-summary" class="mb-3"></div>

          <div class="table-responsive" style="max-height:430px;">
            <table class="table table-sm table-bordered table-hover align-middle mb-0">
              <thead class="table-light sticky-top">
                <tr>
                  <th class="text-center" style="width:70px;">Peringkat</th>
                  <th>Kelas</th>
                  <th>Nama Siswa</th>
                  <th class="text-center">Nilai Akhir Murni</th>
                  <th class="text-center bg-warning-subtle">Hasil Konversi</th>
                  <th class="text-center">Selisih</th>
                </tr>
              </thead>
              <tbody id="conv-preview-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  `;

  calculateConversionPreview();
}

function toggleConversionPolicy(key, isChecked) {
  db.settings[key] = Boolean(isChecked);
  db.settings.updated_at = new Date().toISOString();
  persistAllToBackend();
  renderCurrentView();
  showToast("Pengaturan kebijakan nilai konversi diperbarui!", "success");
}

function toggleConversionClass(classId, isChecked) {
  if (isChecked) {
    if (!convSelectedClassIds.includes(classId)) convSelectedClassIds.push(classId);
  } else {
    convSelectedClassIds = convSelectedClassIds.filter(id => id !== classId);
  }
  calculateConversionPreview();
}

function selectAllConversionClasses(selectAll) {
  const classes = getActiveClasses();
  convSelectedClassIds = selectAll ? classes.map(c => c.id) : (classes[0] ? [classes[0].id] : []);
  renderCurrentView();
}

function selectConversionLevel(classIds) {
  convSelectedClassIds = [...classIds];
  convScopeMode = "cohort";
  renderCurrentView();
}

function calculateConversionPreview() {
  const classes = getActiveClasses().filter(c => convSelectedClassIds.includes(c.id));
  const tbody = document.getElementById("conv-preview-tbody");
  const statsDiv = document.getElementById("conv-stats-summary");
  const countBadge = document.getElementById("conv-preview-count");
  if (!tbody) return;

  if (classes.length === 0) {
    convPreviewList = [];
    tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted py-4">Centang minimal satu kelas di panel sebelah kiri.</td></tr>`;
    if (statsDiv) statsDiv.innerHTML = "";
    if (countBadge) countBadge.textContent = "0 Siswa";
    return;
  }

  const targetMin = Number(convMinTarget) || 0;
  const targetMax = Number(convMaxTarget) || 100;

  // Gather students with their raw final scores
  const records = [];
  classes.forEach(cls => {
    const clsStudents = getActiveStudents(cls.id);
    clsStudents.forEach(s => {
      records.push({
        student: s,
        cls,
        rawFinal: calculateFinalScore(s, cls)
      });
    });
  });

  if (records.length === 0) {
    convPreviewList = [];
    tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted py-4">Belum ada data siswa pada kelas yang dipilih.</td></tr>`;
    if (statsDiv) statsDiv.innerHTML = "";
    if (countBadge) countBadge.textContent = "0 Siswa";
    return;
  }

  let statsBadgesHtml = "";

  if (convScopeMode === "per_class") {
    // Compute min/max separately for each class
    const classBounds = {};
    classes.forEach(cls => {
      const clsRecs = records.filter(r => r.cls.id === cls.id);
      if (clsRecs.length > 0) {
        const scores = clsRecs.map(r => r.rawFinal);
        classBounds[cls.id] = {
          min: Math.min(...scores),
          max: Math.max(...scores)
        };
      }
    });

    convPreviewList = records.map(r => {
      const b = classBounds[r.cls.id];
      let converted = targetMin;
      if (b.max > b.min) {
        converted = targetMin + ((r.rawFinal - b.min) / (b.max - b.min)) * (targetMax - targetMin);
      } else {
        converted = (targetMin + targetMax) / 2;
      }
      converted = Math.round(converted * 100) / 100;
      return { ...r, converted };
    });

    statsBadgesHtml = classes.map(cls => {
      const b = classBounds[cls.id];
      if (!b) return "";
      return `<span class="badge bg-light text-dark border me-1 mb-1">${cls.name}: Asal <strong>${b.min.toFixed(1)}–${b.max.toFixed(1)}</strong> → Target <strong>${targetMin}–${targetMax}</strong></span>`;
    }).join("");
  } else {
    // Cohort mode: single min/max across all selected classes
    const allScores = records.map(r => r.rawFinal);
    const cohortMin = Math.min(...allScores);
    const cohortMax = Math.max(...allScores);

    convPreviewList = records.map(r => {
      let converted = targetMin;
      if (cohortMax > cohortMin) {
        converted = targetMin + ((r.rawFinal - cohortMin) / (cohortMax - cohortMin)) * (targetMax - targetMin);
      } else {
        converted = (targetMin + targetMax) / 2;
      }
      converted = Math.round(converted * 100) / 100;
      return { ...r, converted };
    });

    statsBadgesHtml = `<span class="badge bg-primary-subtle text-primary border border-primary-subtle">Gabungan ${classes.length} Kelas (${records.length} Siswa): Asal <strong>${cohortMin.toFixed(2)}–${cohortMax.toFixed(2)}</strong> → Target <strong>${targetMin}–${targetMax}</strong></span>`;
  }

  // Sort by converted score descending (highest rank first), then raw score, then name A-Z
  convPreviewList.sort((a, b) =>
    (b.converted - a.converted) ||
    (b.rawFinal - a.rawFinal) ||
    a.student.name.localeCompare(b.student.name, "id", { sensitivity: "base" })
  );

  if (countBadge) countBadge.textContent = `${convPreviewList.length} Siswa`;
  if (statsDiv) statsDiv.innerHTML = statsBadgesHtml;

  tbody.innerHTML = convPreviewList.map((item, idx) => {
    const diff = item.converted - item.rawFinal;
    const diffStr = (diff >= 0 ? "+" : "") + diff.toFixed(2);
    const diffClass = diff > 0 ? "text-success" : (diff < 0 ? "text-danger" : "text-muted");
    const rankNum = idx + 1;
    const rankBadge = rankNum === 1 ? 'bg-warning text-dark' : (rankNum === 2 ? 'bg-secondary text-white' : (rankNum === 3 ? 'bg-info text-dark' : 'bg-light text-dark border'));
    return `
      <tr>
        <td class="text-center"><span class="badge ${rankBadge}">#${rankNum}</span></td>
        <td><span class="badge bg-secondary-subtle text-dark">${item.cls.name}</span></td>
        <td class="fw-semibold">${item.student.name}</td>
        <td class="text-center fw-semibold">${item.rawFinal.toFixed(2)}</td>
        <td class="text-center fw-bold text-primary bg-warning-subtle bg-opacity-25">${item.converted.toFixed(2)}</td>
        <td class="text-center small fw-semibold ${diffClass}">${diffStr}</td>
      </tr>`;
  }).join("");
}

function commitGradeConversion() {
  if (convPreviewList.length === 0) {
    showToast("Tidak ada data siswa untuk dikonversi.", "warning");
    return;
  }
  const now = new Date().toISOString();
  convPreviewList.forEach(item => {
    if (!item.student.scores) item.student.scores = {};
    item.student.scores._converted = item.converted;
    item.student.updated_at = now;
  });
  persistAllToBackend();
  showToast(`Berhasil menyimpan Nilai Konversi untuk ${convPreviewList.length} siswa ke kolom baru!`, "success");
}

function clearConvertedScores() {
  const classes = getActiveClasses().filter(c => convSelectedClassIds.includes(c.id));
  if (classes.length === 0) return;
  if (!confirm("Hapus kolom Nilai Konversi pada kelas yang dicentang?")) return;

  const now = new Date().toISOString();
  let count = 0;
  classes.forEach(cls => {
    getActiveStudents(cls.id).forEach(s => {
      if (s.scores && s.scores._converted !== undefined) {
        delete s.scores._converted;
        s.updated_at = now;
        count++;
      }
    });
  });
  persistAllToBackend();
  calculateConversionPreview();
  showToast(`Nilai konversi dihapus dari ${count} siswa.`, "info");
}


// ==============================================================================
// 4B. PARSER & IMPOR RIWAYAT NILAI RAPOR (MULTI-SHEET)
// ==============================================================================
function cleanNumericCell(val) {
  if (val === undefined || val === null) return null;
  const str = String(val).trim();
  if (!str || str === "-" || str.toLowerCase() === "nan") return null;
  const num = Number(str);
  return isNaN(num) ? null : num;
}

function cleanIdString(val) {
  if (val === undefined || val === null) return "";
  if (typeof val === "number") {
    return String(Math.round(val));
  }
  return String(val).trim().replace(/\.0$/, "");
}

function handleImportHistoryFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(evt) {
    try {
      const wb = XLSX.read(evt.target.result, { type: "array" });
      const parsedAll = [];

      wb.SheetNames.forEach(sheetName => {
        if (sheetName.toLowerCase().includes("perbandingan")) return;
        const ws = wb.Sheets[sheetName];
        const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });

        // Detect class name from top rows or sheet name
        let detectedClass = sheetName.replace(/^kelas\s+/i, "").trim();
        for (let r = 0; r < Math.min(5, matrix.length); r++) {
          const row = matrix[r] || [];
          const kIdx = row.findIndex(c => String(c).trim().toLowerCase() === "kelas");
          if (kIdx !== -1) {
            const valCell = row.slice(kIdx + 1).find(c => String(c).trim() !== "");
            if (valCell) {
              detectedClass = String(valCell).trim();
              break;
            }
          }
        }

        // Find header row containing Nama Siswa and NIS
        let headerIdx = -1;
        let colMap = {};
        for (let r = 0; r < Math.min(15, matrix.length); r++) {
          const row = (matrix[r] || []).map(c => String(c ?? "").trim().toLowerCase());
          const idxNama = row.findIndex(c => c.includes("nama siswa") || c === "nama");
          const idxNis = row.findIndex(c => c === "nis");
          if (idxNama !== -1 && idxNis !== -1) {
            headerIdx = r;
            colMap = {
              no: row.findIndex(c => c === "no"),
              nama: idxNama,
              nisn: row.findIndex(c => c === "nisn"),
              nis: idxNis,
              smt1: row.findIndex(c => c === "smt 1" || c === "semester 1"),
              smt2: row.findIndex(c => c === "smt 2" || c === "semester 2"),
              smt3: row.findIndex(c => c === "smt 3" || c === "semester 3"),
              smt4: row.findIndex(c => c === "smt 4" || c === "semester 4"),
              smt5: row.findIndex(c => c === "smt 5" || c === "semester 5"),
              smt6: row.findIndex(c => c === "smt 6" || c === "semester 6"),
              portal: row.findIndex(c => c.includes("rata-rata portal") || c.includes("portal"))
            };
            break;
          }
        }

        if (headerIdx === -1) return;

        for (let r = headerIdx + 1; r < matrix.length; r++) {
          const row = matrix[r] || [];
          const nis = cleanIdString(row[colMap.nis]);
          const name = String(row[colMap.nama] ?? "").trim();
          if (!nis || !name) continue;
          if (colMap.no !== -1 && isNaN(Number(row[colMap.no]))) continue;

          let nisn = colMap.nisn !== -1 ? cleanIdString(row[colMap.nisn]) : "";
          if (nisn && nisn.length < 10 && /^\d+$/.test(nisn)) {
            nisn = nisn.padStart(10, "0");
          }

          parsedAll.push({
            className: detectedClass,
            nis,
            nisn,
            name,
            smt1: colMap.smt1 !== -1 ? cleanNumericCell(row[colMap.smt1]) : null,
            smt2: colMap.smt2 !== -1 ? cleanNumericCell(row[colMap.smt2]) : null,
            smt3: colMap.smt3 !== -1 ? cleanNumericCell(row[colMap.smt3]) : null,
            smt4: colMap.smt4 !== -1 ? cleanNumericCell(row[colMap.smt4]) : null,
            smt5: colMap.smt5 !== -1 ? cleanNumericCell(row[colMap.smt5]) : null,
            smt6: colMap.smt6 !== -1 ? cleanNumericCell(row[colMap.smt6]) : null,
            portalAvg: colMap.portal !== -1 ? cleanNumericCell(row[colMap.portal]) : null
          });
        }
      });

      importHistoryPreview = parsedAll;
      const area = document.getElementById("import-history-preview-area");
      if (parsedAll.length === 0) {
        area.innerHTML = `<div class="alert alert-danger py-2 small">Tidak ditemukan tabel data siswa dengan kolom <code>Nama Siswa</code> dan <code>NIS</code> di dalam file Excel tersebut.</div>`;
        return;
      }

      const uniqueClasses = [...new Set(parsedAll.map(x => x.className))];
      const matchedExisting = parsedAll.filter(r =>
        getActiveStudents().some(s => normalizeNisKey(s.nis) === normalizeNisKey(r.nis))
      ).length;

      area.innerHTML = `
        <div class="alert alert-info py-2 small mb-2">
          Berhasil membaca <strong>${parsedAll.length} siswa</strong> dari <strong>${uniqueClasses.length} sheet kelas</strong> (${uniqueClasses.join(", ")}).
          Cocok dengan <strong>${matchedExisting}</strong> siswa yang sudah ada di portal.
        </div>
        <div class="table-responsive mb-3" style="max-height:240px;">
          <table class="table table-sm table-bordered small align-middle mb-0">
            <thead class="table-light sticky-top">
              <tr>
                <th>Kelas</th>
                <th>NIS</th>
                <th>Nama Siswa</th>
                <th class="text-center">Smt 3</th>
                <th class="text-center">Smt 4</th>
                <th class="text-center bg-info-subtle">Rata² Portal</th>
                <th class="text-center">Status Data</th>
              </tr>
            </thead>
            <tbody>
              ${parsedAll.slice(0, 50).map(r => {
                const exists = getActiveStudents().some(s => normalizeNisKey(s.nis) === normalizeNisKey(r.nis));
                return `
                  <tr>
                    <td><span class="badge bg-secondary-subtle text-dark">${r.className}</span></td>
                    <td>${r.nis}</td>
                    <td class="fw-semibold">${r.name}</td>
                    <td class="text-center">${r.smt3 ?? '-'}</td>
                    <td class="text-center fw-bold">${r.smt4 ?? '-'}</td>
                    <td class="text-center fw-bold text-primary bg-info-subtle bg-opacity-25">${r.portalAvg ?? '-'}</td>
                    <td class="text-center">${exists ? '<span class="badge bg-success">Cocok</span>' : '<span class="badge bg-warning text-dark">Siswa Baru</span>'}</td>
                  </tr>`;
              }).join("")}
              ${parsedAll.length > 50 ? `<tr><td colspan="7" class="text-center text-muted">... dan ${parsedAll.length - 50} siswa lainnya ...</td></tr>` : ""}
            </tbody>
          </table>
        </div>
        <button class="btn btn-info fw-bold w-100" onclick="commitImportHistory()">
          <i class="bi bi-check2-circle me-1"></i> Simpan Riwayat Nilai Rapor (${parsedAll.length} Siswa)
        </button>
      `;
    } catch (err) {
      document.getElementById("import-history-preview-area").innerHTML =
        `<div class="alert alert-danger py-2 small">Gagal membaca file Excel: ${err.message}</div>`;
    }
  };
  reader.readAsArrayBuffer(file);
}

function commitImportHistory() {
  if (importHistoryPreview.length === 0) return;
  const createMissing = document.getElementById("hist-create-missing-students")?.checked ?? true;
  const now = new Date().toISOString();
  let savedCount = 0;

  importHistoryPreview.forEach(row => {
    const rowNisKey = normalizeNisKey(row.nis);
    const rowClassKey = normalizeClassKey(row.className);

    let student = getActiveStudents().find(s => normalizeNisKey(s.nis) === rowNisKey);
    if (!student && row.nisn) {
      student = getActiveStudents().find(s => normalizeNisKey(s.nisn) === normalizeNisKey(row.nisn));
    }

    if (!student) {
      if (!createMissing) return;
      let cls = getActiveClasses().find(c => normalizeClassKey(c.name) === rowClassKey);
      if (!cls) {
        cls = {
          id: "cls-" + Date.now() + "-" + Math.floor(Math.random() * 10000),
          name: "Kelas " + row.className,
          kkm: 75,
          status: "Sementara",
          assessments: [
            { id: "k_uh", name: "Ulangan", weight: 30, items: ["UH 1", "UH 2"] },
            { id: "k_tgs", name: "Tugas", weight: 30, items: ["Tugas 1", "Tugas 2"] },
            { id: "k_sum", name: "ASAS", weight: 30, items: ["ASAS"] },
            { id: "k_sikap", name: "Sikap", weight: 10, items: ["Kehadiran", "Keaktifan"] }
          ],
          updated_at: now,
          deleted_at: null
        };
        db.classes.push(cls);
      }

      student = {
        id: "std-" + Date.now() + "-" + Math.floor(Math.random() * 100000),
        nis: row.nis,
        nisn: row.nisn || "",
        name: row.name,
        gender: "L",
        class_id: cls.id,
        scores: {},
        note: "",
        updated_at: now,
        deleted_at: null
      };
      db.students.push(student);
    } else if (!student.nisn && row.nisn) {
      student.nisn = row.nisn;
    }

    if (!student.scores) student.scores = {};
    student.scores._history = {
      smt1: row.smt1,
      smt2: row.smt2,
      smt3: row.smt3,
      smt4: row.smt4,
      smt5: row.smt5,
      smt6: row.smt6,
      portalAvg: row.portalAvg,
      classLabel: row.className
    };
    student.updated_at = now;
    savedCount++;
  });

  persistAllToBackend();
  showToast(`Berhasil menyimpan riwayat nilai rapor untuk ${savedCount} siswa!`, "success");
  navigateTo("rapor-comparison");
}

// ==============================================================================
// 6C. PERBANDINGAN NILAI RAPOR SEBELUMNYA VS SEMESTER 5 SAAT INI (UNTUK GURU)
// ==============================================================================
function renderRaporComparison(container) {
  const classes = getActiveClasses();
  if (compClassFilter !== "ALL" && !classes.some(c => c.id === compClassFilter)) {
    compClassFilter = "ALL";
  }

  const allStudents = compClassFilter === "ALL" ? getActiveStudents() : getActiveStudents(compClassFilter);
  const rows = [];

  allStudents.forEach(s => {
    const cls = classes.find(c => c.id === s.class_id);
    if (!cls) return;
    const hist = getStudentHistory(s);
    const rawSmt5 = calculateFinalScore(s, cls);
    const convSmt5 = getStudentConvertedScore(s);
    const activeSmt5 = getEffectiveEraporScore(s, cls);
    const roundSmt5 = Math.round(activeSmt5);

    const prevRef = hist
      ? (compBasisMode === "smt4" ? (hist.smt4 ?? hist.portalAvg) : (hist.portalAvg ?? hist.smt4))
      : null;

    const diff = prevRef !== null ? Math.round((roundSmt5 - prevRef) * 100) / 100 : null;
    let trend = "NO_HIST";
    if (diff !== null) {
      if (diff > 0) trend = "NAIK";
      else if (diff < 0) trend = "TURUN";
      else trend = "TETAP";
    }

    rows.push({
      student: s,
      cls,
      hist,
      prevRef,
      rawSmt5,
      convSmt5,
      activeSmt5,
      roundSmt5,
      diff,
      trend
    });
  });

  const withHist = rows.filter(r => r.prevRef !== null);
  const countNaik = withHist.filter(r => r.trend === "NAIK").length;
  const countTetap = withHist.filter(r => r.trend === "TETAP").length;
  const countTurun = withHist.filter(r => r.trend === "TURUN").length;
  const avgPrev = withHist.length ? (withHist.reduce((a, b) => a + b.prevRef, 0) / withHist.length).toFixed(2) : "-";
  const avgSmt5 = rows.length ? (rows.reduce((a, b) => a + b.roundSmt5, 0) / rows.length).toFixed(2) : "-";

  const filteredRows = rows.filter(r => {
    if (compTrendFilter === "ALL") return true;
    return r.trend === compTrendFilter;
  });

  container.innerHTML = `
    ${withHist.length === 0 ? `
      <div class="alert alert-warning d-flex flex-wrap justify-content-between align-items-center gap-2 mb-4">
        <div>
          <strong><i class="bi bi-exclamation-triangle me-1"></i>Belum Ada Data Nilai Rapor Sebelumnya:</strong> Unggah file rekap rapor (Smt 3 / Smt 4) terlebih dahulu agar perbandingan dengan Semester 5 muncul otomatis.
        </div>
        <button class="btn btn-sm btn-warning fw-bold" onclick="navigateTo('import-data')">
          <i class="bi bi-upload me-1"></i> Unggah Rekap Nilai Rapor
        </button>
      </div>
    ` : ""}

    <!-- RINGKASAN STATISTIK PERBANDINGAN -->
    <div class="row g-3 mb-4">
      <div class="col-6 col-xl-3">
        <div class="card card-modern p-3 h-100">
          <small class="text-muted fw-semibold">RATA-RATA ${compBasisMode === 'smt4' ? 'RAPOR SMT 4' : 'PORTAL SEBELUMNYA'}</small>
          <div class="d-flex align-items-center justify-content-between mt-2">
            <h2 class="fw-bold mb-0 text-secondary">${avgPrev}</h2>
            <span class="bg-secondary-subtle text-secondary p-2 rounded-3"><i class="bi bi-journal-bookmark fs-4"></i></span>
          </div>
        </div>
      </div>
      <div class="col-6 col-xl-3">
        <div class="card card-modern p-3 h-100">
          <small class="text-muted fw-semibold">RATA-RATA RAPOR SMT 5 (${db.settings.useConvertedForErapor ? 'KONVERSI' : 'MURNI'})</small>
          <div class="d-flex align-items-center justify-content-between mt-2">
            <h2 class="fw-bold mb-0 text-primary">${avgSmt5}</h2>
            <span class="bg-primary-subtle text-primary p-2 rounded-3"><i class="bi bi-award fs-4"></i></span>
          </div>
        </div>
      </div>
      <div class="col-6 col-xl-3">
        <div class="card card-modern p-3 h-100">
          <small class="text-muted fw-semibold">SISWA NAIK / STABIL</small>
          <div class="d-flex align-items-center justify-content-between mt-2">
            <h2 class="fw-bold mb-0 text-success">${countNaik} <span class="fs-6 text-muted fw-normal">/ ${countTetap} tetap</span></h2>
            <span class="bg-success-subtle text-success p-2 rounded-3"><i class="bi bi-graph-up-arrow fs-4"></i></span>
          </div>
        </div>
      </div>
      <div class="col-6 col-xl-3">
        <div class="card card-modern p-3 h-100">
          <small class="text-muted fw-semibold">PERLU PERHATIAN (TURUN)</small>
          <div class="d-flex align-items-center justify-content-between mt-2">
            <h2 class="fw-bold mb-0 text-danger">${countTurun} <span class="fs-6 text-muted fw-normal">siswa</span></h2>
            <span class="bg-danger-subtle text-danger p-2 rounded-3"><i class="bi bi-graph-down-arrow fs-4"></i></span>
          </div>
        </div>
      </div>
    </div>

    <!-- FILTER & AKSI -->
    <div class="card card-modern p-3 mb-3">
      <div class="row g-2 align-items-end">
        <div class="col-md-3">
          <label class="form-label small fw-bold text-muted mb-1">Filter Kelas:</label>
          <select class="form-select fw-semibold" onchange="compClassFilter=this.value; renderCurrentView()">
            <option value="ALL" ${compClassFilter === 'ALL' ? 'selected' : ''}>Semua Kelas (${rows.length} Siswa)</option>
            ${classes.map(c => `<option value="${c.id}" ${compClassFilter === c.id ? 'selected' : ''}>${c.name}</option>`).join("")}
          </select>
        </div>
        <div class="col-md-3">
          <label class="form-label small fw-bold text-muted mb-1">Pembanding Rapor Sebelumnya:</label>
          <select class="form-select" onchange="compBasisMode=this.value; renderCurrentView()">
            <option value="smt4" ${compBasisMode === 'smt4' ? 'selected' : ''}>Nilai Rapor Semester 4</option>
            <option value="portal" ${compBasisMode === 'portal' ? 'selected' : ''}>Rata-Rata Portal (Smt 3 & 4)</option>
          </select>
        </div>
        <div class="col-md-3">
          <label class="form-label small fw-bold text-muted mb-1">Filter Tren Perkembangan:</label>
          <select class="form-select" onchange="compTrendFilter=this.value; renderCurrentView()">
            <option value="ALL" ${compTrendFilter === 'ALL' ? 'selected' : ''}>Semua Tren (${rows.length})</option>
            <option value="NAIK" ${compTrendFilter === 'NAIK' ? 'selected' : ''}>Naik (${countNaik})</option>
            <option value="TETAP" ${compTrendFilter === 'TETAP' ? 'selected' : ''}>Tetap / Stabil (${countTetap})</option>
            <option value="TURUN" ${compTrendFilter === 'TURUN' ? 'selected' : ''}>Turun (${countTurun})</option>
          </select>
        </div>
        <div class="col-md-3 d-flex justify-content-md-end">
          <button class="btn btn-success w-100" ${rows.length === 0 ? 'disabled' : ''} onclick="downloadComparisonExcel()">
            <i class="bi bi-file-earmark-excel me-1"></i> Ekspor Perbandingan (.xlsx)
          </button>
        </div>
      </div>
    </div>

    <!-- TABEL PERBANDINGAN -->
    <div class="card card-modern">
      <div class="card-header bg-white py-3 d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div>
          <h6 class="fw-bold mb-0">Tabel Perbandingan Nilai Sebelumnya vs Semester 5 Saat Ini</h6>
          <small class="text-muted">
            Sumber Nilai Rapor Smt 5 aktif: <strong>${db.settings.useConvertedForErapor ? 'Nilai Konversi' : 'Nilai Akhir Murni'}</strong>
            (<a href="#" onclick="navigateTo('grade-conversion'); return false;">ubah kebijakan di menu Konversi Nilai</a>)
          </small>
        </div>
        <span class="badge bg-primary-subtle text-primary px-3 py-2">${filteredRows.length} Siswa</span>
      </div>
      <div class="table-responsive">
        <table class="table table-bordered table-hover align-middle mb-0">
          <thead class="table-light">
            <tr>
              <th class="text-center" style="width:45px;">No</th>
              <th>Kelas</th>
              <th>NIS</th>
              <th>Nama Siswa (A–Z)</th>
              <th class="text-center">Smt 3</th>
              <th class="text-center">Smt 4</th>
              <th class="text-center">Rata² Portal</th>
              <th class="text-center">Smt 5 (Murni)</th>
              <th class="text-center">Smt 5 (Konversi)</th>
              <th class="text-center bg-primary-subtle text-primary">Rapor Smt 5 (Bulat)</th>
              <th class="text-center">Selisih vs ${compBasisMode === 'smt4' ? 'Smt 4' : 'Portal'}</th>
              <th class="text-center">Status Tren</th>
            </tr>
          </thead>
          <tbody>
            ${filteredRows.length === 0 ? `<tr><td colspan="12" class="text-center text-muted py-4">Tidak ada data siswa untuk ditampilkan.</td></tr>` : filteredRows.map((r, idx) => {
              let diffStr = "-";
              let trendBadge = `<span class="badge bg-light text-muted border">Belum Ada Riwayat</span>`;
              if (r.diff !== null) {
                diffStr = (r.diff > 0 ? "+" : "") + r.diff;
                if (r.trend === "NAIK") {
                  trendBadge = `<span class="badge bg-success-subtle text-success border border-success-subtle"><i class="bi bi-arrow-up-short"></i>Naik</span>`;
                } else if (r.trend === "TURUN") {
                  trendBadge = `<span class="badge bg-danger-subtle text-danger border border-danger-subtle"><i class="bi bi-arrow-down-short"></i>Turun</span>`;
                } else {
                  trendBadge = `<span class="badge bg-secondary-subtle text-dark border">Tetap</span>`;
                }
              }

              return `
                <tr>
                  <td class="text-center text-muted">${idx + 1}</td>
                  <td><span class="badge bg-secondary-subtle text-dark">${r.cls.name}</span></td>
                  <td class="small">${r.student.nis}</td>
                  <td class="fw-bold">${r.student.name}</td>
                  <td class="text-center">${r.hist?.smt3 ?? '-'}</td>
                  <td class="text-center fw-semibold">${r.hist?.smt4 ?? '-'}</td>
                  <td class="text-center text-muted">${r.hist?.portalAvg ?? '-'}</td>
                  <td class="text-center">${r.rawSmt5.toFixed(2)}</td>
                  <td class="text-center text-success fw-semibold">${r.convSmt5 !== null ? r.convSmt5.toFixed(2) : '-'}</td>
                  <td class="text-center fw-bold fs-6 text-primary bg-primary-subtle bg-opacity-25">${r.roundSmt5}</td>
                  <td class="text-center fw-bold ${r.diff > 0 ? 'text-success' : (r.diff < 0 ? 'text-danger' : 'text-muted')}">${diffStr}</td>
                  <td class="text-center">${trendBadge}</td>
                </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function downloadComparisonExcel() {
  const classes = getActiveClasses();
  const targetClasses = compClassFilter === "ALL" ? classes : classes.filter(c => c.id === compClassFilter);
  const wb = XLSX.utils.book_new();

  targetClasses.forEach(cls => {
    const students = getActiveStudents(cls.id);
    const sheetRows = students.map((s, idx) => {
      const hist = getStudentHistory(s);
      const rawSmt5 = calculateFinalScore(s, cls);
      const convSmt5 = getStudentConvertedScore(s);
      const activeSmt5 = getEffectiveEraporScore(s, cls);
      const roundSmt5 = Math.round(activeSmt5);
      const prevRef = hist ? (compBasisMode === "smt4" ? (hist.smt4 ?? hist.portalAvg) : (hist.portalAvg ?? hist.smt4)) : null;
      const diff = prevRef !== null ? (roundSmt5 - prevRef) : null;
      const status = diff === null ? "Belum Ada Riwayat" : (diff > 0 ? "Naik" : (diff < 0 ? "Turun" : "Tetap"));

      return {
        "No": idx + 1,
        "NIS": s.nis,
        "NISN": s.nisn || "",
        "Nama Siswa": s.name,
        "Kelas": cls.name,
        "Smt 1": hist?.smt1 ?? "-",
        "Smt 2": hist?.smt2 ?? "-",
        "Smt 3": hist?.smt3 ?? "-",
        "Smt 4": hist?.smt4 ?? "-",
        "Rata-Rata Portal": hist?.portalAvg ?? "-",
        "Smt 5 (Nilai Murni)": rawSmt5,
        "Smt 5 (Nilai Konversi)": convSmt5 !== null ? convSmt5 : "-",
        "Rapor Smt 5 (Bulat)": roundSmt5,
        "Selisih": diff !== null ? diff : "-",
        "Keterangan Tren": status
      };
    });

    const ws = XLSX.utils.json_to_sheet(sheetRows.length ? sheetRows : [{ Info: "Belum ada siswa" }]);
    XLSX.utils.book_append_sheet(wb, ws, cls.name.substring(0, 30));
  });

  XLSX.writeFile(wb, "Perbandingan_Rapor_Sebelumnya_vs_Smt5.xlsx");
  showToast("File Excel Perbandingan Rapor berhasil diunduh!", "success");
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

window.addEventListener("DOMContentLoaded", initStorage);
