/**
 * MathGrade — Portal Nilai Matematika & E-Rapor (Production Clean Version)
 * Mode Paket: SUPABASE
 * - Pemisahan otomatis nilai, nilai konversi & catatan per Tahun Ajaran & Semester
 * - Data lama (format flat) otomatis terkunci ke 2026/2027_Ganjil agar TIDAK bocor ke Semester Genap
 * - Mendengar event 'school-period-changed' dari index.html
 * - Tanpa data dummy/demo bawaan
 * - Tampilan awal khusus Portal Cek Nilai Siswa (Menu Guru tersembunyi sampai login PIN)
 * - Nama siswa otomatis diurutkan sesuai abjad (A-Z) di seluruh tampilan & ekspor
 * - Menu "Siswa & Rekap Nilai" dengan filter kelas, pencarian, tombol Edit (langsung ke Input Nilai siswa tsb), serta tombol pintas ke Import Nilai
 * - Mendukung Sub-Penilaian per Komponen Bobot (misal: Ulangan 1, Ulangan 2, Tugas 1, dst. -> Rata-rata otomatis)
 * - Mendukung Impor Rekap Kehadiran (.xls HTML / .xls Biner / .xlsx / .csv) -> Otomatis dikonversi skala 100 ke Sikap
 * - Mendukung Konversi Nilai Akhir (Katrol / Interpolasi Linear) & Perbandingan Rapor Smt 5
 * - Mendukung Sinkronisasi 2-Arah (Offline Laragon <-> Online Supabase)
 */

const APP_MODE = "supabase";
const LOCAL_STORAGE_KEY = "mathgrade_prod_v1_supabase";
// Kunci permanen periode asal data lama (agar tidak pernah bocor ke Semester Genap)
const LEGACY_DATA_PERIOD = "2026/2027_Ganjil";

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
// HELPER PERIODE AKTIF (TAHUN AJARAN + SEMESTER)
// ==============================================================================
function getCurrentPeriodKey() {
  try {
    const id = JSON.parse(localStorage.getItem("SCHOOL_IDENTITY") || "null");
    if (id && (id.academic_year || id.semester)) {
      const yr = (id.academic_year || db.settings.academicYear || "2026/2027").trim();
      const sm = (id.semester || db.settings.semester || "Ganjil").trim();
      db.settings.academicYear = yr;
      db.settings.semester = sm;
      return `${yr}_${sm}`;
    }
  } catch (_) {}
  const yr = (db.settings.academicYear || "2026/2027").trim();
  const sm = (db.settings.semester || "Ganjil").trim();
  return `${yr}_${sm}`;
}

function getStudentPeriodScoresObj(student) {
  if (!student.scores || typeof student.scores !== "object") student.scores = {};

  // Migrasi aman data lama (flat) -> PAKSA masuk ke LEGACY_DATA_PERIOD (2026/2027_Ganjil)
  if (!student.scores.by_period || typeof student.scores.by_period !== "object") {
    const legacy = {};
    Object.keys(student.scores).forEach(k => {
      if (k !== "by_period" && k !== "notes_by_period" && k !== "_history") {
        legacy[k] = student.scores[k];
        delete student.scores[k];
      }
    });
    student.scores.by_period = {};
    if (Object.keys(legacy).length > 0) {
      student.scores.by_period[LEGACY_DATA_PERIOD] = legacy;
    }
  }

  // Migrasi catatan lama jika ada
  if (!student.scores.notes_by_period || typeof student.scores.notes_by_period !== "object") {
    student.scores.notes_by_period = {};
    if (student.note && typeof student.note === "string" && student.note.trim() !== "") {
      student.scores.notes_by_period[LEGACY_DATA_PERIOD] = student.note;
    }
  }

  const pKey = getCurrentPeriodKey();
  if (!student.scores.by_period[pKey] || typeof student.scores.by_period[pKey] !== "object") {
    student.scores.by_period[pKey] = {};
  }
  return student.scores.by_period[pKey];
}

function getStudentPeriodNote(student) {
  getStudentPeriodScoresObj(student); // pastikan sudah termigrasi
  const pKey = getCurrentPeriodKey();
  return (student.scores?.notes_by_period && student.scores.notes_by_period[pKey]) || "";
}

function setStudentPeriodNote(student, note) {
  getStudentPeriodScoresObj(student);
  const pKey = getCurrentPeriodKey();
  student.scores.notes_by_period[pKey] = note;
  if (pKey === LEGACY_DATA_PERIOD) {
    student.note = note;
  }
}

// Listener otomatis saat semester diganti dari index.html (Identitas Sekolah)
window.addEventListener("school-period-changed", (e) => {
  const detail = e.detail || {};
  if (detail.academic_year) db.settings.academicYear = detail.academic_year;
  if (detail.semester) db.settings.semester = detail.semester;
  db.settings.updated_at = new Date().toISOString();
  saveLocalCache();
  updateTopbarInfo();
  renderCurrentView();
  showToast(`Seluruh data disesuaikan ke Semester ${db.settings.semester} (${db.settings.academicYear})`, "info");
});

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
    const stdObj = {
      ...s,
      id: safeId,
      nis: String(s.nis || ""),
      nisn: String(s.nisn || ""),
      scores: (s.scores && typeof s.scores === "object") ? { ...s.scores } : {}
    };

    const pScores = getStudentPeriodScoresObj(stdObj);

    if (cls && Array.isArray(cls.assessments)) {
      cls.assessments.forEach(a => {
        const val = pScores[a.id];
        if (Array.isArray(val)) {
          pScores[a.id] = val.map(v => (v === null || v === undefined || v === "") ? null : Number(v));
        } else if (val !== null && val !== undefined && val !== "") {
          pScores[a.id] = [Number(val)];
        } else {
          pScores[a.id] = [];
        }
      });
    }

    if (stdObj.scores._history && typeof stdObj.scores._history === "object") {
      stdObj.scores._history = { ...stdObj.scores._history };
    }

    studentMap.set(safeId, stdObj);
  });
  db.students = Array.from(studentMap.values());
}

function getStudentComponentValues(student, assessment) {
  ensureAssessmentItems(assessment);
  const pScores = getStudentPeriodScoresObj(student);
  const raw = pScores[assessment.id];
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

  getCurrentPeriodKey();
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
        note: String(getStudentPeriodNote(s) || s.note || ""),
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
  const pScores = getStudentPeriodScoresObj(student);
  const val = pScores._converted;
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
    "rapor-comparison": "Perbandingan Nilai Rapor Sebelumnya vs Semester Saat Ini",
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
              <span class="badge bg-white text-primary fw-semibold mb-2">Semester ${db.settings.semester} • ${db.settings.academicYear}</span>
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
        <p class="text-muted mb-0">Guru mata pelajaran belum mengunggah data nilai untuk Semester ${db.settings.semester} (${db.settings.academicYear}).</p>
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
  const note = getStudentPeriodNote(student);

  resultArea.innerHTML = `
    <div class="card card-modern overflow-hidden mb-4">
      <div class="card-header bg-white py-3 d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div>
          <span class="badge ${cls.status === 'Final' ? 'bg-success' : 'bg-warning text-dark'} mb-1">
            Status Nilai: ${cls.status} • Semester ${db.settings.semester} (${db.settings.academicYear})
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
          <span>${note || generateCompetencyDescription(student, cls, finalScore)}</span>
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
    <div class="d-flex justify-content-between align-items-center mb-3">
      <span class="badge bg-primary-subtle text-primary border border-primary-subtle px-3 py-2">
        <i class="bi bi-calendar3 me-1"></i> Periode Aktif: Semester ${db.settings.semester} • ${db.settings.academicYear}
      </span>
    </div>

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
        <h6 class="fw-bold mb-0">Rekapitulasi Per Kelas — Semester ${db.settings.semester} (${db.settings.academicYear})</h6>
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
          <h6 class="fw-bold mb-0">Rekap Nilai Siswa (Urut Abjad A–Z) — Semester ${db.settings.semester} (${db.settings.academicYear})</h6>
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
  if (classId) selectedClassId = classId;
  const classStudents = getActiveStudents(selectedClassId);
  const idx = classStudents.findIndex(s => s.id === studentId);
  selectedStudentIndex = idx >= 0 ? idx : 0;
  inputSubMode = "single";
  navigateTo("input-grades");
}

function importClassFromRecap(classId) {
  if (classId) selectedClassId = classId;
  navigateTo("import-data");
}

function goToInputFromRecap() {
  if (recapClassFilter !== "ALL") selectedClassId = recapClassFilter;
  inputSubMode = "matrix";
  navigateTo("input-grades");
}

function goToImportFromRecap() {
  if (recapClassFilter !== "ALL") selectedClassId = recapClassFilter;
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
          <label class="form-label small fw-bold text-muted mb-1">Pilih Kelas (Smt ${db.settings.semester} • ${db.settings.academicYear}):</label>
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
          <h6 class="fw-bold mb-0">Matriks Nilai — ${cls.name} (Semester ${db.settings.semester} • ${db.settings.academicYear})</h6>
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
  const note = getStudentPeriodNote(student);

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
            <label class="form-label fw-bold small">Catatan Perkembangan Belajar Siswa (Semester ${db.settings.semester}):</label>
            <textarea class="form-control" rows="2" onchange="updateStudentNote('${student.id}', this.value)" placeholder="Opsional: catatan khusus untuk siswa...">${note}</textarea>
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

  const pScores = getStudentPeriodScoresObj(student);
  pScores[assessmentId] = arr;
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
  setStudentPeriodNote(student, note);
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
    scores: { by_period: { [getCurrentPeriodKey()]: {} }, notes_by_period: {} },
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
      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <div class="d-flex align-items-center gap-2 mb-2">
            <span class="badge bg-primary">1</span>
            <h5 class="fw-bold mb-0">Import Data Siswa (Excel / CSV)</h5>
          </div>
          <p class="text-muted small">Unggah daftar siswa baru secara massal. Kolom wajib: <code>NIS</code>, <code>NISN</code>, <code>Nama</code>, <code>JK</code>, dan opsional <code>Kelas</code>.</p>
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

      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <div class="d-flex align-items-center gap-2 mb-2">
            <span class="badge bg-success">2</span>
            <h5 class="fw-bold mb-0">Import Nilai Per Kelas (Excel / CSV)</h5>
          </div>
          <p class="text-muted small">Nilai yang diimpor otomatis disimpan ke <strong>Semester ${db.settings.semester} (${db.settings.academicYear})</strong>.</p>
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

      <div class="col-12">
        <div class="card card-modern p-4 border-start border-4 border-warning">
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
            <div class="d-flex align-items-center gap-2">
              <span class="badge bg-warning text-dark">3</span>
              <h5 class="fw-bold mb-0">Import Rekap Kehadiran → Konversi Skala 100 (Sikap / Kedisiplinan)</h5>
            </div>
            <span class="badge bg-primary-subtle text-primary">Rumus: (Hadir Siswa ÷ Hadir Terbanyak di Kelasnya) × 100</span>
          </div>
          <p class="text-muted small mb-3">Hasil konversi otomatis disimpan ke <strong>Semester ${db.settings.semester} (${db.settings.academicYear})</strong>.</p>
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

      <div class="col-12">
        <div class="card card-modern p-4 border-start border-4 border-info">
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
            <div class="d-flex align-items-center gap-2">
              <span class="badge bg-info text-dark">4</span>
              <h5 class="fw-bold mb-0">Import Riwayat Nilai Rapor Sebelumnya (Smt 1–4 / Rata-Rata Portal)</h5>
            </div>
            <span class="badge bg-info-subtle text-dark border border-info-subtle">Mendukung Multi-Sheet</span>
          </div>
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
        nis: idxNis, nama: idxNama, kelas: idxKelas, hadir: idxHadir,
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
      nis, name, className,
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
      if (!maxHadirPerKelas[item.className] || item.hadir > maxHadirPerKelas[item.className]) {
        maxHadirPerKelas[item.className] = item.hadir;
      }
    });
    importAttendancePreview = parsed.map(item => {
      const maxH = maxHadirPerKelas[item.className] || 1;
      return { ...item, maxHadirKelas: maxH, skorSkala100: Math.round(((item.hadir / maxH) * 100) * 100) / 100 };
    });
    document.getElementById("import-attendance-preview-area").innerHTML = `
      <div class="alert alert-info py-2 small mb-2">Terbaca <strong>${importAttendancePreview.length}</strong> siswa.</div>
      <button class="btn btn-warning fw-bold w-100" onclick="commitImportAttendance()">
        <i class="bi bi-check2-circle me-1"></i> Terapkan ke Semester ${db.settings.semester} (${importAttendancePreview.length} Siswa)
      </button>`;
  };
  reader.readAsArrayBuffer(file);
}

function normalizeClassKey(name) {
  return String(name || "").toLowerCase().replace(/^kelas\s+/i, "").replace(/[^a-z0-9]/g, "");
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
    if (!cls && student) cls = getActiveClasses().find(c => c.id === student.class_id);
    if (!cls) {
      cls = {
        id: "cls-" + Date.now() + "-" + Math.floor(Math.random() * 10000),
        name: "Kelas " + row.className, kkm: 75, status: "Sementara",
        assessments: [
          { id: "k_uh", name: "Ulangan", weight: 30, items: ["UH 1", "UH 2"] },
          { id: "k_tgs", name: "Tugas", weight: 30, items: ["Tugas 1", "Tugas 2"] },
          { id: "k_sum", name: "ASAS", weight: 30, items: ["ASAS"] },
          { id: "k_sikap", name: compName, weight: 10, items: [itemName] }
        ],
        updated_at: now, deleted_at: null
      };
      db.classes.push(cls);
    }
    const targetCompLower = compName.toLowerCase();
    let comp = cls.assessments.find(a => a.name.toLowerCase().trim() === targetCompLower || (targetCompLower.includes("sikap") && a.name.toLowerCase().includes("sikap")));
    if (!comp) {
      comp = { id: "cmp-" + Date.now() + "-" + Math.floor(Math.random() * 1000), name: compName, weight: 0, items: [itemName] };
      cls.assessments.push(comp);
      cls.updated_at = now;
    }
    ensureAssessmentItems(comp);
    let itemIdx = comp.items.findIndex(it => it.toLowerCase().trim() === itemName.toLowerCase());
    if (itemIdx === -1) { comp.items.push(itemName); itemIdx = comp.items.length - 1; cls.updated_at = now; }
    if (!student) {
      student = {
        id: "std-" + Date.now() + "-" + Math.floor(Math.random() * 100000),
        nis: row.nis, nisn: "", name: row.name, gender: "L", class_id: cls.id,
        scores: { by_period: { [getCurrentPeriodKey()]: {} }, notes_by_period: {} },
        note: "", updated_at: now, deleted_at: null
      };
      db.students.push(student);
    }
    const arr = getStudentComponentValues(student, comp);
    arr[itemIdx] = row.skorSkala100;
    const pScores = getStudentPeriodScoresObj(student);
    pScores[comp.id] = arr;
    student.updated_at = now;
    updatedCount++;
  });

  persistAllToBackend();
  showToast(`Berhasil mengonversi & menyimpan nilai kehadiran ${updatedCount} siswa ke Semester ${db.settings.semester}!`, "success");
  navigateTo("student-recap");
}

function downloadStudentTemplate() {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["NIS", "NISN", "Nama", "JK", "Kelas"]]), "Template_Siswa");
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
    })).filter(r => r.nis && r.name).sort((a, b) => a.name.localeCompare(b.name, "id", { sensitivity: "base" }));

    document.getElementById("import-student-preview-area").innerHTML = `
      <div class="alert alert-info py-2 small">Ditemukan <strong>${importStudentPreview.length}</strong> baris data siswa valid.</div>
      <button class="btn btn-primary w-100 mt-2" onclick="commitImportStudents()">
        <i class="bi bi-check2-all me-1"></i> Proses & Simpan Data Siswa
      </button>`;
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
          name: item.className, kkm: 75, status: "Sementara",
          assessments: [
            { id: "a1", name: "Ulangan Harian", weight: 30, items: ["UH 1", "UH 2"] },
            { id: "a2", name: "Tugas", weight: 30, items: ["Tugas 1", "Tugas 2"] },
            { id: "a3", name: "PTS / PAS", weight: 30, items: ["PTS", "PAS"] },
            { id: "a4", name: "Sikap", weight: 10, items: ["Kehadiran"] }
          ],
          updated_at: now, deleted_at: null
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
      existing.class_id = targetClassId || existing.class_id;
      existing.updated_at = now;
    } else {
      db.students.push({
        id: "std-" + Date.now() + "-" + Math.floor(Math.random()*10000),
        nis: item.nis, nisn: item.nisn, name: item.name, gender: item.gender, class_id: targetClassId,
        scores: { by_period: { [getCurrentPeriodKey()]: {} }, notes_by_period: {} },
        note: "", updated_at: now, deleted_at: null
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
  cls.assessments.forEach(a => { ensureAssessmentItems(a); a.items.forEach(itemName => itemCols.push(`${a.name} - ${itemName}`)); });
  const headers = ["NIS", "Nama Siswa", ...itemCols, "Catatan"];
  const rows = students.map(s => {
    const valCols = [];
    cls.assessments.forEach(a => {
      const vals = getStudentComponentValues(s, a);
      a.items.forEach((_, idx) => valCols.push(vals[idx] !== null && vals[idx] !== undefined ? vals[idx] : ""));
    });
    return [s.nis, s.name, ...valCols, getStudentPeriodNote(s) || ""];
  });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([headers, ...rows]), cls.name.substring(0, 30));
  XLSX.writeFile(wb, `Template_Nilai_${cls.name.replace(/\s+/g, "_")}_${db.settings.semester}.xlsx`);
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
        const newPeriodScores = { ...getStudentPeriodScoresObj(student) };
        cls.assessments.forEach(a => {
          ensureAssessmentItems(a);
          const arr = getStudentComponentValues(student, a);
          a.items.forEach((itemName, idx) => {
            const colFull = `${a.name} - ${itemName}`;
            const rawVal = r[colFull] !== undefined ? r[colFull] : r[itemName];
            if (rawVal !== undefined && rawVal !== "") arr[idx] = Math.max(0, Math.min(100, Number(rawVal) || 0));
          });
          newPeriodScores[a.id] = arr;
        });
        importGradePreview.push({
          student, newPeriodScores,
          note: r.Catatan !== undefined ? String(r.Catatan) : getStudentPeriodNote(student)
        });
      }
    });
    document.getElementById("import-grade-preview-area").innerHTML = `
      <div class="alert alert-success py-2 small">Cocok dengan <strong>${importGradePreview.length}</strong> siswa di kelas ${cls.name}.</div>
      <button class="btn btn-success w-100" onclick="commitImportGrades()">
        <i class="bi bi-cloud-upload me-1"></i> Terapkan ke Semester ${db.settings.semester}
      </button>`;
  };
  reader.readAsBinaryString(file);
}

function commitImportGrades() {
  const now = new Date().toISOString();
  const pKey = getCurrentPeriodKey();
  importGradePreview.forEach(item => {
    getStudentPeriodScoresObj(item.student);
    item.student.scores.by_period[pKey] = item.newPeriodScores;
    setStudentPeriodNote(item.student, item.note);
    item.student.updated_at = now;
  });
  persistAllToBackend();
  showToast(`Berhasil memperbarui nilai ${importGradePreview.length} siswa untuk Semester ${db.settings.semester}!`, "success");
  navigateTo("student-recap");
}

// ==============================================================================
// 5. KELOLA KELAS, SUB-PENILAIAN & BOBOT PENILAIAN (TOTAL 100%)
// ==============================================================================
function renderManageClasses(container) {
  const classes = getActiveClasses();
  container.innerHTML = `
    <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
      <p class="text-muted mb-0">Atur komponen pembobotan (total tepat <strong>100%</strong>) dan daftar sub-penilaian di dalam setiap komponen.</p>
      <button class="btn btn-primary" onclick="addNewClass()">
        <i class="bi bi-plus-circle me-1"></i> Tambah Kelas Baru
      </button>
    </div>

    ${classes.length === 0 ? `<div class="card card-modern p-5 text-center text-muted">Belum ada kelas terdaftar.</div>` : `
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
                        <input type="text" class="form-control form-control-sm fw-bold" value="${a.name}" onchange="updateAssessment('${cls.id}', ${idx}, 'name', this.value)" />
                        <div class="input-group input-group-sm" style="width:120px;">
                          <input type="number" class="form-control text-center fw-bold" value="${a.weight}" onchange="updateAssessment('${cls.id}', ${idx}, 'weight', Number(this.value))" />
                          <span class="input-group-text">%</span>
                        </div>
                        <button class="btn btn-sm btn-link text-danger p-0" onclick="removeAssessment('${cls.id}', ${idx})"><i class="bi bi-trash"></i></button>
                      </div>
                      <div class="ps-2 border-start border-2 border-primary">
                        <div class="d-flex flex-wrap gap-1 align-items-center">
                          ${a.items.map((itemName, itemIdx) => `
                            <div class="input-group input-group-sm" style="width:135px;">
                              <input type="text" class="form-control form-control-sm bg-white" value="${itemName}" onchange="updateAssessmentItemName('${cls.id}', ${idx}, ${itemIdx}, this.value)" />
                              ${a.items.length > 1 ? `<button class="btn btn-outline-danger px-1" type="button" onclick="removeAssessmentItem('${cls.id}', ${idx}, ${itemIdx})">×</button>` : ''}
                            </div>`).join("")}
                          <button class="btn btn-sm btn-outline-primary py-0 px-2" style="font-size:0.78rem;" onclick="addAssessmentItem('${cls.id}', ${idx})"><i class="bi bi-plus"></i> Penilaian</button>
                        </div>
                      </div>
                    </div>`;
                }).join("")}
              </div>
              <div class="d-flex justify-content-between align-items-center mt-auto pt-2 border-top">
                <button class="btn btn-sm btn-outline-primary" onclick="addAssessment('${cls.id}')"><i class="bi bi-plus"></i> Komponen Bobot</button>
                <div><span class="fw-bold me-2">Total Bobot:</span><span class="badge ${isValid ? 'bg-success' : 'bg-danger'} fs-6">${totalWeight}%</span></div>
              </div>
            </div>
          </div>`;
      }).join("")}
    </div>`}
  `;
}

function addNewClass() {
  db.classes.push({
    id: "cls-" + Date.now(), name: "Kelas " + (getActiveClasses().length + 1), kkm: 75, status: "Sementara",
    assessments: [
      { id: "k1", name: "Ulangan Harian", weight: 30, items: ["UH 1", "UH 2"] },
      { id: "k2", name: "Tugas", weight: 30, items: ["Tugas 1", "Tugas 2"] },
      { id: "k3", name: "PTS / PAS", weight: 30, items: ["PTS", "PAS"] },
      { id: "k4", name: "Sikap", weight: 10, items: ["Kehadiran", "Keaktifan"] }
    ],
    updated_at: new Date().toISOString(), deleted_at: null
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
  a.items.push(`${a.name} ${a.items.length + 1}`);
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
    const pScores = getStudentPeriodScoresObj(s);
    if (Array.isArray(pScores[a.id])) {
      pScores[a.id].splice(itemIdx, 1);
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
          <h5 class="fw-bold mb-1"><i class="bi bi-file-earmark-excel text-success me-2"></i>Pengaturan Ekspor E-Rapor</h5>
          <p class="small text-muted mb-3">Mengekspor khusus data <strong>Semester ${db.settings.semester} (${db.settings.academicYear})</strong>.</p>
          <div class="mb-3">
            <label class="form-label small fw-bold">Pilih Kelas yang Diekspor:</label>
            <select id="export-class-select" class="form-select">
              <option value="ALL">Semua Kelas (Multi-Sheet)</option>
              ${classes.map(c => `<option value="${c.id}" ${c.id === selectedClassId ? 'selected' : ''}>${c.name} (${c.status})</option>`).join("")}
            </select>
          </div>
          <div class="alert ${db.settings.useConvertedForErapor ? 'alert-success' : 'alert-secondary'} py-2 small mb-3">
            <div class="d-flex justify-content-between align-items-center">
              <span>Sumber Nilai: <strong>${db.settings.useConvertedForErapor ? 'Nilai Konversi (Aktif)' : 'Nilai Akhir Murni'}</strong></span>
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
        const pred = getPredicate(effectiveScore, cls.kkm);
        return {
          "No": idx + 1, "NIS": s.nis, "NISN": s.nisn || "", "Nama Siswa": s.name, "Kelas": cls.name,
          "Nilai Murni": rawFinal, "Nilai Konversi": convFinal !== null ? convFinal : "-",
          "Nilai Rapor": doRound ? Math.round(effectiveScore) : effectiveScore, "Predikat": pred.grade,
          "Status KKM": effectiveScore >= cls.kkm ? "Tuntas" : "Belum Tuntas",
          "Deskripsi Capaian Kompetensi": getStudentPeriodNote(s) || generateCompetencyDescription(s, cls, effectiveScore)
        };
      });
    } else {
      rows = students.map((s, idx) => {
        const rawFinal = calculateFinalScore(s, cls);
        const convFinal = getStudentConvertedScore(s);
        const effectiveScore = getEffectiveEraporScore(s, cls);
        const obj = { "No": idx + 1, "NIS": s.nis, "NISN": s.nisn || "", "Nama Siswa": s.name };
        cls.assessments.forEach(a => {
          ensureAssessmentItems(a);
          const vals = getStudentComponentValues(s, a);
          a.items.forEach((itemName, i) => { obj[`${a.name} - ${itemName}`] = vals[i] !== null && vals[i] !== undefined ? vals[i] : ""; });
          obj[`Rata2 ${a.name} (${a.weight}%)`] = calculateComponentAverage(s, a);
        });
        obj["Nilai Akhir Murni"] = rawFinal;
        obj["Nilai Konversi"] = convFinal !== null ? convFinal : "";
        obj["Nilai Rapor Aktif"] = doRound ? Math.round(effectiveScore) : effectiveScore;
        obj["Predikat"] = getPredicate(effectiveScore, cls.kkm).grade;
        return obj;
      });
    }
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Info: "Belum ada siswa" }]), cls.name.substring(0, 30));
  });
  const fname = type === "erapor" ? `Siap_Salin_ERapor_Smt_${db.settings.semester}.xlsx` : `Leger_Lengkap_Smt_${db.settings.semester}.xlsx`;
  XLSX.writeFile(wb, fname);
  showToast("File Excel berhasil diunduh!", "success");
}

// ==============================================================================
// 6B. KONVERSI NILAI AKHIR (INTERPOLASI LINEAR PER KELAS / SATU TINGKATAN)
// ==============================================================================
function renderGradeConversion(container) {
  const classes = getActiveClasses();
  if (classes.length === 0) {
    container.innerHTML = `<div class="alert alert-info">Belum ada kelas terdaftar.</div>`;
    return;
  }
  convSelectedClassIds = convSelectedClassIds.filter(id => classes.some(c => c.id === id));
  if (convSelectedClassIds.length === 0) convSelectedClassIds = [classes[0].id];

  const levelGroups = {};
  classes.forEach(c => {
    const clean = c.name.replace(/^kelas\s+/i, "").trim();
    const match = clean.match(/^(XII|XI|X|12|11|10)\b/i);
    const lvl = match ? match[1].toUpperCase() : "LAINNYA";
    if (!levelGroups[lvl]) levelGroups[lvl] = [];
    levelGroups[lvl].push(c.id);
  });

  container.innerHTML = `
    <div class="card card-modern p-4 mb-4 border-start border-4 border-primary">
      <div class="row g-3 align-items-center">
        <div class="col-lg-6">
          <div class="form-check form-switch p-3 border rounded-3 bg-light">
            <input class="form-check-input ms-0 me-2" type="checkbox" role="switch" id="toggle-conv-erapor"
              ${db.settings.useConvertedForErapor ? 'checked' : ''} onchange="toggleConversionPolicy('useConvertedForErapor', this.checked)" />
            <label class="form-check-label fw-bold text-dark" for="toggle-conv-erapor">Gunakan Nilai Konversi untuk Ekspor E-Rapor</label>
          </div>
        </div>
        <div class="col-lg-6">
          <div class="form-check form-switch p-3 border rounded-3 bg-light">
            <input class="form-check-input ms-0 me-2" type="checkbox" role="switch" id="toggle-conv-student"
              ${db.settings.showConvertedToStudent ? 'checked' : ''} onchange="toggleConversionPolicy('showConvertedToStudent', this.checked)" />
            <label class="form-check-label fw-bold text-dark" for="toggle-conv-student">Tampilkan Nilai Konversi di Halaman Cek Nilai Siswa</label>
          </div>
        </div>
      </div>
    </div>

    <div class="row g-4">
      <div class="col-lg-5">
        <div class="card card-modern p-4 h-100">
          <h5 class="fw-bold mb-1"><i class="bi bi-sliders2 text-primary me-2"></i>Pengaturan Konversi (Smt ${db.settings.semester})</h5>
          <div class="mb-3 mt-3">
            <div class="d-flex justify-content-between align-items-center mb-1">
              <label class="form-label small fw-bold mb-0">1. Pilih Kelas:</label>
              <div class="btn-group btn-group-xs">
                <button type="button" class="btn btn-outline-secondary py-0 px-2" style="font-size:0.72rem;" onclick="selectAllConversionClasses(true)">Pilih Semua</button>
                <button type="button" class="btn btn-outline-secondary py-0 px-2" style="font-size:0.72rem;" onclick="selectAllConversionClasses(false)">Reset</button>
              </div>
            </div>
            <div class="mb-2 d-flex flex-wrap gap-1">
              ${Object.entries(levelGroups).map(([lvl, ids]) => `
                <button type="button" class="btn btn-sm btn-outline-primary py-0 px-2" style="font-size:0.75rem;" onclick="selectConversionLevel([${ids.map(id => `'${id}'`).join(',')}])">
                  Tingkat ${lvl} (${ids.length} Kelas)
                </button>`).join("")}
            </div>
            <div class="border rounded-3 p-2.5 bg-light bg-opacity-50" style="max-height:170px; overflow-y:auto;">
              ${classes.map(c => `
                <div class="form-check mb-1">
                  <input class="form-check-input" type="checkbox" id="conv-cls-${c.id}" value="${c.id}" ${convSelectedClassIds.includes(c.id) ? 'checked' : ''} onchange="toggleConversionClass('${c.id}', this.checked)" />
                  <label class="form-check-label small fw-semibold" for="conv-cls-${c.id}">${c.name}</label>
                </div>`).join("")}
            </div>
          </div>
          <div class="mb-3">
            <div class="btn-group w-100" role="group">
              <input type="radio" class="btn-check" name="convScope" id="scope-per-class" value="per_class" ${convScopeMode === 'per_class' ? 'checked' : ''} onchange="convScopeMode='per_class'; calculateConversionPreview()">
              <label class="btn btn-outline-primary btn-sm" for="scope-per-class">Masing-Masing Kelas</label>
              <input type="radio" class="btn-check" name="convScope" id="scope-cohort" value="cohort" ${convScopeMode === 'cohort' ? 'checked' : ''} onchange="convScopeMode='cohort'; calculateConversionPreview()">
              <label class="btn btn-outline-primary btn-sm" for="scope-cohort">Gabungan Terpilih</label>
            </div>
          </div>
          <div class="row g-2 mb-3">
            <div class="col-6">
              <label class="form-label small fw-bold">Batas Bawah:</label>
              <input type="number" class="form-control text-center fw-bold text-danger" value="${convMinTarget}" oninput="convMinTarget=Number(this.value); calculateConversionPreview()" />
            </div>
            <div class="col-6">
              <label class="form-label small fw-bold">Batas Atas:</label>
              <input type="number" class="form-control text-center fw-bold text-success" value="${convMaxTarget}" oninput="convMaxTarget=Number(this.value); calculateConversionPreview()" />
            </div>
          </div>
          <div class="d-grid gap-2 mt-auto">
            <button class="btn btn-primary btn-lg fw-bold" onclick="commitGradeConversion()">Simpan Hasil Konversi (Smt ${db.settings.semester})</button>
            <button class="btn btn-outline-danger btn-sm" onclick="clearConvertedScores()">Hapus Nilai Konversi Kelas Terpilih</button>
          </div>
        </div>
      </div>
      <div class="col-lg-7">
        <div class="card card-modern p-4 h-100">
          <div class="d-flex justify-content-between align-items-center mb-3">
            <h5 class="fw-bold mb-0">Pratinjau Hasil Konversi</h5>
            <span class="badge bg-warning text-dark px-3 py-2" id="conv-preview-count">0 Siswa</span>
          </div>
          <div id="conv-stats-summary" class="mb-3"></div>
          <div class="table-responsive" style="max-height:430px;">
            <table class="table table-sm table-bordered table-hover align-middle mb-0">
              <thead class="table-light sticky-top">
                <tr>
                  <th class="text-center">#</th><th>Kelas</th><th>Nama Siswa</th>
                  <th class="text-center">Murni</th><th class="text-center bg-warning-subtle">Konversi</th><th class="text-center">Selisih</th>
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
  showToast("Kebijakan nilai konversi diperbarui!", "success");
}

function toggleConversionClass(classId, isChecked) {
  if (isChecked) { if (!convSelectedClassIds.includes(classId)) convSelectedClassIds.push(classId); }
  else { convSelectedClassIds = convSelectedClassIds.filter(id => id !== classId); }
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
    tbody.innerHTML = `<tr><td colspan="6" class="text-center text-muted py-4">Centang minimal satu kelas.</td></tr>`;
    return;
  }
  const targetMin = Number(convMinTarget) || 0;
  const targetMax = Number(convMaxTarget) || 100;
  const records = [];
  classes.forEach(cls => {
    getActiveStudents(cls.id).forEach(s => records.push({ student: s, cls, rawFinal: calculateFinalScore(s, cls) }));
  });
  if (records.length === 0) { convPreviewList = []; tbody.innerHTML = ""; return; }

  if (convScopeMode === "per_class") {
    const classBounds = {};
    classes.forEach(cls => {
      const clsRecs = records.filter(r => r.cls.id === cls.id);
      if (clsRecs.length > 0) {
        const scores = clsRecs.map(r => r.rawFinal);
        classBounds[cls.id] = { min: Math.min(...scores), max: Math.max(...scores) };
      }
    });
    convPreviewList = records.map(r => {
      const b = classBounds[r.cls.id];
      const converted = b.max > b.min ? targetMin + ((r.rawFinal - b.min) / (b.max - b.min)) * (targetMax - targetMin) : (targetMin + targetMax) / 2;
      return { ...r, converted: Math.round(converted * 100) / 100 };
    });
  } else {
    const allScores = records.map(r => r.rawFinal);
    const cMin = Math.min(...allScores);
    const cMax = Math.max(...allScores);
    convPreviewList = records.map(r => {
      const converted = cMax > cMin ? targetMin + ((r.rawFinal - cMin) / (cMax - cMin)) * (targetMax - targetMin) : (targetMin + targetMax) / 2;
      return { ...r, converted: Math.round(converted * 100) / 100 };
    });
  }
  convPreviewList.sort((a, b) => (b.converted - a.converted) || (b.rawFinal - a.rawFinal));
  if (countBadge) countBadge.textContent = `${convPreviewList.length} Siswa`;
  if (statsDiv) statsDiv.innerHTML = "";
  tbody.innerHTML = convPreviewList.map((item, idx) => {
    const diff = item.converted - item.rawFinal;
    return `
      <tr>
        <td class="text-center">#${idx + 1}</td>
        <td><span class="badge bg-secondary-subtle text-dark">${item.cls.name}</span></td>
        <td class="fw-semibold">${item.student.name}</td>
        <td class="text-center">${item.rawFinal.toFixed(2)}</td>
        <td class="text-center fw-bold text-primary bg-warning-subtle bg-opacity-25">${item.converted.toFixed(2)}</td>
        <td class="text-center small ${diff >= 0 ? 'text-success' : 'text-danger'}">${diff >= 0 ? '+' : ''}${diff.toFixed(2)}</td>
      </tr>`;
  }).join("");
}

function commitGradeConversion() {
  if (convPreviewList.length === 0) return;
  const now = new Date().toISOString();
  convPreviewList.forEach(item => {
    const pScores = getStudentPeriodScoresObj(item.student);
    pScores._converted = item.converted;
    item.student.updated_at = now;
  });
  persistAllToBackend();
  showToast(`Nilai Konversi berhasil disimpan untuk Semester ${db.settings.semester}!`, "success");
}

function clearConvertedScores() {
  const classes = getActiveClasses().filter(c => convSelectedClassIds.includes(c.id));
  if (classes.length === 0 || !confirm("Hapus Nilai Konversi pada kelas yang dicentang?")) return;
  const now = new Date().toISOString();
  classes.forEach(cls => {
    getActiveStudents(cls.id).forEach(s => {
      const pScores = getStudentPeriodScoresObj(s);
      if (pScores._converted !== undefined) {
        delete pScores._converted;
        s.updated_at = now;
      }
    });
  });
  persistAllToBackend();
  calculateConversionPreview();
  showToast("Nilai konversi dihapus.", "info");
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
  if (typeof val === "number") return String(Math.round(val));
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
        const matrix = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: "" });
        let detectedClass = sheetName.replace(/^kelas\s+/i, "").trim();
        let headerIdx = -1;
        let colMap = {};
        for (let r = 0; r < Math.min(15, matrix.length); r++) {
          const row = (matrix[r] || []).map(c => String(c ?? "").trim().toLowerCase());
          const idxNama = row.findIndex(c => c.includes("nama siswa") || c === "nama");
          const idxNis = row.findIndex(c => c === "nis");
          if (idxNama !== -1 && idxNis !== -1) {
            headerIdx = r;
            colMap = {
              no: row.findIndex(c => c === "no"), nama: idxNama, nisn: row.findIndex(c => c === "nisn"), nis: idxNis,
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
          parsedAll.push({
            className: detectedClass, nis, nisn: colMap.nisn !== -1 ? cleanIdString(row[colMap.nisn]) : "", name,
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
      document.getElementById("import-history-preview-area").innerHTML = parsedAll.length
        ? `<div class="alert alert-info py-2 small mb-2">Terbaca <strong>${parsedAll.length} siswa</strong>.</div>
           <button class="btn btn-info fw-bold w-100" onclick="commitImportHistory()">Simpan Riwayat Nilai Rapor</button>`
        : `<div class="alert alert-danger py-2 small">Format tidak dikenali.</div>`;
    } catch (err) {
      document.getElementById("import-history-preview-area").innerHTML = `<div class="alert alert-danger py-2 small">Error: ${err.message}</div>`;
    }
  };
  reader.readAsArrayBuffer(file);
}

function commitImportHistory() {
  if (importHistoryPreview.length === 0) return;
  const createMissing = document.getElementById("hist-create-missing-students")?.checked ?? true;
  const now = new Date().toISOString();
  importHistoryPreview.forEach(row => {
    let student = getActiveStudents().find(s => normalizeNisKey(s.nis) === normalizeNisKey(row.nis));
    if (!student && createMissing) {
      let cls = getActiveClasses().find(c => normalizeClassKey(c.name) === normalizeClassKey(row.className));
      if (!cls) {
        cls = { id: "cls-" + Date.now() + Math.floor(Math.random()*1000), name: "Kelas " + row.className, kkm: 75, status: "Sementara", assessments: [{ id: "k_uh", name: "Ulangan", weight: 30, items: ["UH 1"] }, { id: "k_tgs", name: "Tugas", weight: 30, items: ["Tugas 1"] }, { id: "k_sum", name: "ASAS", weight: 30, items: ["ASAS"] }, { id: "k_sikap", name: "Sikap", weight: 10, items: ["Kehadiran"] }], updated_at: now, deleted_at: null };
        db.classes.push(cls);
      }
      student = { id: "std-" + Date.now() + Math.floor(Math.random()*10000), nis: row.nis, nisn: row.nisn || "", name: row.name, gender: "L", class_id: cls.id, scores: { by_period: {}, notes_by_period: {} }, note: "", updated_at: now, deleted_at: null };
      db.students.push(student);
    }
    if (student) {
      if (!student.scores) student.scores = {};
      student.scores._history = { smt1: row.smt1, smt2: row.smt2, smt3: row.smt3, smt4: row.smt4, smt5: row.smt5, smt6: row.smt6, portalAvg: row.portalAvg, classLabel: row.className };
      student.updated_at = now;
    }
  });
  persistAllToBackend();
  showToast("Riwayat nilai rapor berhasil disimpan!", "success");
  navigateTo("rapor-comparison");
}

// ==============================================================================
// 6C. PERBANDINGAN NILAI RAPOR SEBELUMNYA VS SEMESTER SAAT INI
// ==============================================================================
function renderRaporComparison(container) {
  const classes = getActiveClasses();
  if (compClassFilter !== "ALL" && !classes.some(c => c.id === compClassFilter)) compClassFilter = "ALL";
  const allStudents = compClassFilter === "ALL" ? getActiveStudents() : getActiveStudents(compClassFilter);
  const rows = [];
  allStudents.forEach(s => {
    const cls = classes.find(c => c.id === s.class_id);
    if (!cls) return;
    const hist = getStudentHistory(s);
    const rawSmt5 = calculateFinalScore(s, cls);
    const convSmt5 = getStudentConvertedScore(s);
    const roundSmt5 = Math.round(getEffectiveEraporScore(s, cls));
    const prevRef = hist ? (compBasisMode === "smt4" ? (hist.smt4 ?? hist.portalAvg) : (hist.portalAvg ?? hist.smt4)) : null;
    const diff = prevRef !== null ? Math.round((roundSmt5 - prevRef) * 100) / 100 : null;
    const trend = diff === null ? "NO_HIST" : (diff > 0 ? "NAIK" : (diff < 0 ? "TURUN" : "TETAP"));
    rows.push({ student: s, cls, hist, prevRef, rawSmt5, convSmt5, roundSmt5, diff, trend });
  });
  const filteredRows = rows.filter(r => compTrendFilter === "ALL" || r.trend === compTrendFilter);

  container.innerHTML = `
    <div class="card card-modern p-3 mb-3">
      <div class="row g-2 align-items-end">
        <div class="col-md-3">
          <select class="form-select fw-semibold" onchange="compClassFilter=this.value; renderCurrentView()">
            <option value="ALL">Semua Kelas (${rows.length})</option>
            ${classes.map(c => `<option value="${c.id}" ${compClassFilter === c.id ? 'selected' : ''}>${c.name}</option>`).join("")}
          </select>
        </div>
        <div class="col-md-3">
          <select class="form-select" onchange="compBasisMode=this.value; renderCurrentView()">
            <option value="smt4" ${compBasisMode === 'smt4' ? 'selected' : ''}>Pembanding: Rapor Smt 4</option>
            <option value="portal" ${compBasisMode === 'portal' ? 'selected' : ''}>Pembanding: Rata-Rata Portal</option>
          </select>
        </div>
        <div class="col-md-3">
          <select class="form-select" onchange="compTrendFilter=this.value; renderCurrentView()">
            <option value="ALL">Semua Tren</option>
            <option value="NAIK" ${compTrendFilter === 'NAIK' ? 'selected' : ''}>Naik</option>
            <option value="TETAP" ${compTrendFilter === 'TETAP' ? 'selected' : ''}>Tetap</option>
            <option value="TURUN" ${compTrendFilter === 'TURUN' ? 'selected' : ''}>Turun</option>
          </select>
        </div>
        <div class="col-md-3">
          <button class="btn btn-success w-100" onclick="downloadComparisonExcel()">Ekspor (.xlsx)</button>
        </div>
      </div>
    </div>
    <div class="card card-modern">
      <div class="table-responsive">
        <table class="table table-bordered table-hover align-middle mb-0">
          <thead class="table-light">
            <tr>
              <th>No</th><th>Kelas</th><th>Nama Siswa</th><th class="text-center">Smt 3</th><th class="text-center">Smt 4</th>
              <th class="text-center">Murni</th><th class="text-center">Konversi</th><th class="text-center bg-primary-subtle">Rapor</th><th class="text-center">Selisih</th>
            </tr>
          </thead>
          <tbody>
            ${filteredRows.map((r, i) => `
              <tr>
                <td>${i+1}</td><td>${r.cls.name}</td><td class="fw-bold">${r.student.name}</td>
                <td class="text-center">${r.hist?.smt3 ?? '-'}</td><td class="text-center">${r.hist?.smt4 ?? '-'}</td>
                <td class="text-center">${r.rawSmt5.toFixed(2)}</td><td class="text-center text-success">${r.convSmt5 !== null ? r.convSmt5.toFixed(2) : '-'}</td>
                <td class="text-center fw-bold text-primary bg-primary-subtle bg-opacity-25">${r.roundSmt5}</td>
                <td class="text-center fw-bold">${r.diff !== null ? (r.diff > 0 ? '+' : '') + r.diff : '-'}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function downloadComparisonExcel() {
  const wb = XLSX.utils.book_new();
  const targetClasses = compClassFilter === "ALL" ? getActiveClasses() : getActiveClasses().filter(c => c.id === compClassFilter);
  targetClasses.forEach(cls => {
    const rows = getActiveStudents(cls.id).map((s, i) => {
      const h = getStudentHistory(s);
      return { No: i + 1, NIS: s.nis, Nama: s.name, Kelas: cls.name, "Smt 3": h?.smt3 ?? "-", "Smt 4": h?.smt4 ?? "-", "Murni": calculateFinalScore(s, cls), "Konversi": getStudentConvertedScore(s) ?? "-" };
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Info: "Kosong" }]), cls.name.substring(0, 30));
  });
  XLSX.writeFile(wb, `Perbandingan_Rapor_Smt_${db.settings.semester}.xlsx`);
}

// ==============================================================================
// 7. SINKRONISASI 2-ARAH
// ==============================================================================
function renderSyncCloud(container) {
  container.innerHTML = `
    <div class="row g-4">
      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <h5 class="fw-bold mb-1"><i class="bi bi-cloud-check text-primary me-2"></i>Koneksi Supabase Cloud</h5>
          <div class="mb-3">
            <label class="form-label small fw-bold">Supabase Project URL:</label>
            <input type="text" id="sync-sb-url" class="form-control" value="${db.settings.supabaseUrl || ''}" />
          </div>
          <div class="mb-3">
            <label class="form-label small fw-bold">Supabase Anon Public Key:</label>
            <input type="password" id="sync-sb-key" class="form-control" value="${db.settings.supabaseAnonKey || ''}" />
          </div>
          <button class="btn btn-dark w-100" onclick="saveSupabaseCredentials()">Simpan Konfigurasi Supabase</button>
        </div>
      </div>
      <div class="col-lg-6">
        <div class="card card-modern p-4 h-100">
          <h5 class="fw-bold mb-1"><i class="bi bi-arrow-left-right text-success me-2"></i>Panel Sinkronisasi Data</h5>
          <p class="text-muted small mb-3">Sinkronisasi terakhir: <strong>${db.settings.lastSyncAt || 'Belum pernah'}</strong></p>
          <div class="d-grid gap-2 mb-4">
            <button class="btn btn-primary btn-lg" onclick="syncWithSupabase('auto', false)">Sinkronisasi 2-Arah Otomatis</button>
            <div class="row g-2">
              <div class="col-6"><button class="btn btn-outline-success w-100" onclick="syncWithSupabase('push', false)">Kirim Lokal → Online</button></div>
              <div class="col-6"><button class="btn btn-outline-info w-100" onclick="syncWithSupabase('pull', false)">Tarik Online → Lokal</button></div>
            </div>
          </div>
          <hr />
          <div class="d-flex gap-2 mt-2">
            <button class="btn btn-sm btn-outline-secondary flex-grow-1" onclick="exportJsonSnapshot()">Ekspor .JSON</button>
            <label class="btn btn-sm btn-outline-secondary flex-grow-1 mb-0">Impor .JSON<input type="file" accept=".json" hidden onchange="importJsonSnapshot(event)" /></label>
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
        if (parsed.settings) Object.assign(db.settings, parsed.settings);
        persistAllToBackend();
        showToast("Paket JSON berhasil dimuat!", "success");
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

  try {
    const id = JSON.parse(localStorage.getItem("SCHOOL_IDENTITY") || "{}");
    id.school_name = db.settings.schoolName;
    id.academic_year = db.settings.academicYear;
    id.semester = db.settings.semester;
    localStorage.setItem("SCHOOL_IDENTITY", JSON.stringify(id));
  } catch (_) {}

  persistAllToBackend();
  window.dispatchEvent(new CustomEvent("school-period-changed", {
    detail: { academic_year: db.settings.academicYear, semester: db.settings.semester }
  }));
  showToast(`Pengaturan disimpan! Beralih ke Semester ${db.settings.semester} (${db.settings.academicYear}).`, "success");
}

window.addEventListener("DOMContentLoaded", initStorage);
