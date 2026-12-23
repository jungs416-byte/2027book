'use strict';

/**
 * 2027 밀알두레학교 집중배움(독서캠프) 수강신청 API
 * - Supabase Auth(Google OAuth)로 로그인한 @miraldure.com 계정만 허용
 * - access token은 서버에서 Supabase auth/v1/user 로 검증 (클라이언트 위조 불가)
 * - 데이터는 service_role 키로만 접근 (RLS 우회, 브라우저에 비밀키 노출 없음)
 */

const SB_URL = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_ANON = String(process.env.SUPABASE_ANON_KEY || '');
const SB_SERVICE = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '');
const TEACHER_EMAILS = String(process.env.TEACHER_EMAILS || 'jungsik.park@miraldure.com')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const ALLOWED_DOMAINS = String(process.env.ALLOWED_EMAIL_DOMAINS || 'miraldure.com')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
// 담임 반별 학생 명단: 2026중등주소록 전체의 6·7·8학년 6개 반에서 이름·반만 추려 둔 정적 파일
// (학부모·연락처·성별·주소 등 개인정보 없음)
const ROSTER = require('../data/roster.json');
const ROSTER_STUDENTS = Array.isArray(ROSTER && ROSTER.students) ? ROSTER.students : [];

/* ---------------------------------------------------------------
 * 일정 상수 (Apps Script v14 Code.gs 와 동일)
 * --------------------------------------------------------------- */
const DAY_CONFIG = [
  { date: '2027-01-25', label: '1월 25일 월요일', week: 1, periods: 4, elective: true },
  { date: '2027-01-26', label: '1월 26일 화요일', week: 1, periods: 4, elective: true },
  { date: '2027-01-27', label: '1월 27일 수요일', week: 1, periods: 0, elective: true },
  { date: '2027-01-28', label: '1월 28일 목요일', week: 1, periods: 3, elective: false },
  { date: '2027-01-29', label: '1월 29일 금요일', week: 1, periods: 4, elective: false },
  { date: '2027-02-01', label: '2월 1일 월요일', week: 2, periods: 3, elective: true },
  { date: '2027-02-02', label: '2월 2일 화요일', week: 2, periods: 4, elective: true },
  { date: '2027-02-04', label: '2월 4일 목요일', week: 2, periods: 3, elective: false }
];
const MOVIE_CAPACITY = 50;
const ELECTIVE_PERIOD_EXCEPTIONS = { '2027-02-01': 4 };
const FIXED_SCHEDULE = [
  { date: '2027-01-25', start: 1, end: 1, label: '시작예배' },
  { date: '2027-01-25', start: 2, end: 2, label: 'OT (전체모임)' },
  { date: '2027-01-25', start: 3, end: 3, label: '두레별 모임' },
  { date: '2027-01-25', start: 4, end: 4, label: '책읽기' },
  { date: '2027-01-26', start: 6, end: 6, label: '방학과제 예선' },
  { date: '2027-01-27', start: 1, end: 4, label: '책방 나들이' },
  { date: '2027-01-27', start: 6, end: 6, label: '방학과제 본선' },
  { date: '2027-01-28', start: 4, end: 4, label: '두레별 모임 2' },
  { date: '2027-01-28', start: 5, end: 6, label: '만국박람회' },
  { date: '2027-01-29', start: 5, end: 6, label: '소명 발표' },
  { date: '2027-02-01', start: 5, end: 5, label: '두레별 모임 3' },
  { date: '2027-02-02', start: 6, end: 6, label: '두레별 모임 4' },
  { date: '2027-02-03', start: 1, end: 4, label: '통합 · 미니 올림픽' },
  { date: '2027-02-03', start: 5, end: 6, label: '하교' },
  { date: '2027-02-04', start: 4, end: 4, label: '두레별 모임 5' },
  { date: '2027-02-04', start: 5, end: 6, label: '독서 골든벨' },
  { date: '2027-02-05', start: 1, end: 2, label: '돋움 예배' },
  { date: '2027-02-05', start: 3, end: 4, label: '반별 정리' }
];
// 선택수업도 2026-12-17부터 다른 수업과 같은 정원(16명)을 가진다.

/* ---------------------------------------------------------------
 * 공통 유틸
 * --------------------------------------------------------------- */
class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || null;
  }
}

function normalizeEmail(v) {
  return String(v || '').trim().toLowerCase();
}
function normalizeName(v) {
  return String(v || '').trim().replace(/\s+/g, '').toLowerCase();
}

function formatKst(value) {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(d);
  return parts.replace('T', ' ').slice(0, 16);
}

async function sbFetch(path, options) {
  const opts = options || {};
  const headers = Object.assign(
    {
      apikey: SB_SERVICE,
      Authorization: 'Bearer ' + SB_SERVICE,
      'Content-Type': 'application/json'
    },
    opts.headers || {}
  );
  const init = { method: opts.method || 'GET', headers };
  if (opts.body !== undefined && opts.body !== null) init.body = JSON.stringify(opts.body);
  const res = await fetch(SB_URL + '/rest/v1/' + path, init);
  const text = await res.text();
  if (!res.ok) {
    throw new ApiError(502, 'Supabase 오류 (' + res.status + '): ' + text.slice(0, 300), 'SUPABASE');
  }
  return text ? JSON.parse(text) : null;
}

/* ---------------------------------------------------------------
 * 인증: Supabase access token 검증 + 학교 도메인 확인
 * --------------------------------------------------------------- */
async function authenticate(req) {
  if (!SB_URL || !SB_ANON || !SB_SERVICE) {
    throw new ApiError(500, '서버 환경변수(SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY)가 설정되지 않았습니다.', 'CONFIG');
  }
  const raw = String(req.headers.authorization || '');
  const token = raw.replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new ApiError(401, '로그인이 필요합니다. 학교 Google 계정으로 로그인해 주세요.', 'NO_TOKEN');

  const res = await fetch(SB_URL + '/auth/v1/user', {
    headers: { apikey: SB_ANON, Authorization: 'Bearer ' + token }
  });
  if (!res.ok) {
    throw new ApiError(401, '로그인 정보가 만료되었습니다. 다시 로그인해 주세요.', 'BAD_TOKEN');
  }
  const u = await res.json();
  const email = normalizeEmail(u && u.email);
  if (!email) throw new ApiError(403, '이메일을 확인할 수 없는 계정입니다. 학교 계정으로 로그인해 주세요.', 'NO_EMAIL');

  const domain = email.split('@')[1] || '';
  if (!ALLOWED_DOMAINS.includes(domain)) {
    throw new ApiError(
      403,
      '밀알두레학교 계정(@' + ALLOWED_DOMAINS.join(', @') + ')으로만 로그인할 수 있습니다. 현재 로그인한 계정: ' + email,
      'DOMAIN'
    );
  }

  const meta = (u && u.user_metadata) || {};
  let name = String(meta.full_name || meta.name || '').trim();
  if (!name) name = email.split('@')[0];
  const role = TEACHER_EMAILS.includes(email) ? 'teacher' : 'student';
  return {
    id: u.id,
    email,
    name,
    role,
    roleLabel: role === 'teacher' ? '교사' : '학생',
    avatar: String(meta.avatar_url || meta.picture || '')
  };
}

/* ---------------------------------------------------------------
 * Supabase 데이터 읽기
 * --------------------------------------------------------------- */
async function getClassRows() {
  const rows = await sbFetch('camp_classes_with_seats?select=*&order=camp_date.asc,period.asc,id.asc');
  return rows || [];
}

function offeringFromRow(r) {
  const capacity = r.capacity === null || r.capacity === undefined ? null : Number(r.capacity);
  const instructorRaw = r.instructor ? String(r.instructor).trim() : '';
  const roomRaw = r.room ? String(r.room).trim() : '';
  // 시트 '수업목록' 동기화 결과에서 선택수업의 강사 열이 '1'로 들어가 있어,
  // 숫자만 있는 값은 실제 강사명이 들어 있는 교실 열로 대신한다. (화면·인쇄용)
  const instructor = /^\d+$/.test(instructorRaw) ? roomRaw : instructorRaw;
  return {
    id: String(r.id),
    date: String(r.camp_date).slice(0, 10),
    period: Number(r.period),
    kind: String(r.category),
    course_key: String(r.subject_key),
    course_label: String(r.title),
    instructor,
    room: roomRaw,
    capacity: capacity,
    span_periods: Number(r.span_periods || 1),
    enrolled: Number(r.enrolled || 0),
    remaining: Number(r.remaining || 0)
  };
}

function buildSeatInfo(offerings) {
  const result = {};
  offerings.forEach((o) => {
    if (o.capacity === null || o.capacity === undefined) return;
    result[o.id] = {
      capacity: o.capacity,
      current_count: o.enrolled || 0,
      remaining:
        o.remaining === undefined || o.remaining === null
          ? Math.max(o.capacity - (o.enrolled || 0), 0)
          : o.remaining
    };
  });
  return result;
}

async function getRegistration(email) {
  const rows = await sbFetch('camp_registrations?select=*&email=eq.' + encodeURIComponent(email) + '&limit=1');
  return rows && rows.length ? rows[0] : null;
}

async function getApplications() {
  const rows =
    (await sbFetch(
      'camp_registrations?select=email,name,role,class_ids,status,submitted_at,updated_at&order=updated_at.asc'
    )) || [];
  return rows.map((r) => ({
    email: normalizeEmail(r.email),
    name: String(r.name || ''),
    role: String(r.role || ''),
    offeringIds: Array.isArray(r.class_ids) ? r.class_ids.map(String) : [],
    isFinal: String(r.status || '') === '최종 접수',
    submittedAt: r.submitted_at ? new Date(r.submitted_at) : null
  }));
}

async function submitRegistration(user, ids, isFinal) {
  const res = await sbFetch('rpc/submit_camp_registration', {
    method: 'POST',
    body: {
      p_email: user.email,
      p_name: user.name,
      p_role: user.role,
      p_class_ids: ids,
      p_status: isFinal ? '최종 접수' : '작성 중'
    }
  });
  return res;
}

/* ---------------------------------------------------------------
 * 신청 규칙 (Apps Script v14 validateSchedule_ / isOfferingAllowed_ 이식)
 * --------------------------------------------------------------- */
function isOfferingAllowed(o) {
  if (
    FIXED_SCHEDULE.some(
      (e) => e.date === o.date && o.period <= e.end && o.period + (o.span_periods || 1) - 1 >= e.start
    )
  ) {
    return false;
  }
  if (o.date === '2027-01-25' && (o.period < 4 || (o.period === 4 && !['reading', 'bible'].includes(o.kind)))) {
    return false;
  }
  const day = DAY_CONFIG.find((d) => d.date === o.date);
  if (day && o.kind !== 'elective' && o.period > day.periods) return false;
  return true;
}

function validateSchedule(ids, byId, email, strict) {
  if (new Set(ids).size !== ids.length) throw new ApiError(400, '같은 수업이 중복 선택되었습니다.');
  const rows = ids.map((id) => byId.get(id));
  if (rows.some((o) => !o)) throw new ApiError(400, '시간표에 없는 수업이 포함되어 있습니다. 새로고침 후 다시 선택해 주세요.');
  if (rows.some((o) => !isOfferingAllowed(o))) {
    throw new ApiError(400, '고정 일정이거나 신청할 수 없는 교시가 포함되어 있습니다.');
  }

  const occupied = [];
  rows.forEach((o) => {
    for (let i = 0; i < (o.span_periods || 1); i++) occupied.push(o.date + '|' + (o.period + i));
  });
  if (new Set(occupied).size !== occupied.length) throw new ApiError(400, '같은 교시에 두 수업을 신청할 수 없습니다.');

  // 책읽기(reading) + 성경읽기(bible, 9윤주반) + 시읽기(bible, 9광이반)을 모두 독서 시간으로 합산한다.
  const reading = rows.filter((o) => o.kind === 'reading' || o.kind === 'bible');
  const byDay = {};
  DAY_CONFIG.forEach((d) => (byDay[d.date] = 0));
  byDay['2027-01-25'] = 1;
  reading.forEach((o) => (byDay[o.date] = (byDay[o.date] || 0) + 1));
  const readingHours = reading.length + 1;

  if (strict && readingHours < 13) {
    throw new ApiError(400, '책읽기는 2주 동안 13시간 이상 필요합니다. 현재 ' + readingHours + '시간입니다.');
  }
  if (strict && DAY_CONFIG.some((d) => d.date !== '2027-01-27' && (byDay[d.date] || 0) < 1)) {
    throw new ApiError(400, '신청일마다 책읽기를 1시간 이상 선택해야 합니다.');
  }
  if (reading.filter((o) => o.course_key === 'soyoung').length > 7) {
    throw new ApiError(400, '8소영승현반은 최대 7시간까지만 신청할 수 있습니다.');
  }
  const spReading = rows.filter((o) => o.course_key === 'bible_gwang');
  if (new Set(spReading.map((o) => o.date)).size !== spReading.length) {
    throw new ApiError(400, '시읽기는 하루에 1번만 신청할 수 있습니다.');
  }
  if (spReading.length > 4) throw new ApiError(400, '9광이반 시읽기는 최대 4회까지만 선택할 수 있습니다.');

  const movies = rows.filter((o) => o.kind === 'movie');
  if (new Set(movies.map((o) => o.date)).size !== movies.length) {
    throw new ApiError(400, '영화는 하루 1회까지입니다.');
  }
  if (movies.length > 2) {
    throw new ApiError(400, '영화는 최대 2회까지만 신청할 수 있습니다.');
  }

  const manes = rows.filter((o) => o.kind === 'mane');
  if (new Set(manes.map((o) => o.date)).size !== manes.length) {
    throw new ApiError(400, '마네는 하루에 1회만 신청할 수 있습니다.');
  }
  if (manes.length > 4) throw new ApiError(400, '마네는 2주 동안 최대 4회입니다.');

  const electives = rows.filter((o) => o.kind === 'elective');
  const expectedElectives = DAY_CONFIG.filter((d) => d.elective).length;
  if (
    (strict && electives.length !== expectedElectives) ||
    new Set(electives.map((o) => o.course_key)).size !== electives.length
  ) {
    throw new ApiError(400, '서로 다른 선택수업 ' + expectedElectives + '개를 골라야 합니다.');
  }
  if (new Set(electives.map((o) => o.date)).size !== electives.length) {
    throw new ApiError(400, '각 선택수업 날짜에 하나씩 골라야 합니다.');
  }
}

/* ---------------------------------------------------------------
 * 액션 처리
 * --------------------------------------------------------------- */
async function actionMe(user) {
  const [rows, reg] = await Promise.all([getClassRows(), getRegistration(user.email)]);
  const offerings = rows.map(offeringFromRow);
  return {
    user: { name: user.name, email: user.email, role: user.role, roleLabel: user.roleLabel, avatar: user.avatar },
    offerings,
    selectedIds: reg && Array.isArray(reg.class_ids) ? reg.class_ids.map(String) : [],
    isFinal: reg ? String(reg.status) === '최종 접수' : false,
    seatInfo: buildSeatInfo(offerings),
    days: DAY_CONFIG
  };
}

async function actionSeats() {
  const rows = await getClassRows();
  return { seatInfo: buildSeatInfo(rows.map(offeringFromRow)) };
}

async function actionSave(user, body) {
  const ids = Array.isArray(body.offeringIds) ? body.offeringIds.map(String) : [];
  const isFinal = body.isFinal === true;

  const rows = await getClassRows();
  const offerings = rows.map(offeringFromRow);
  const byId = new Map(offerings.map((o) => [o.id, o]));
  validateSchedule(ids, byId, user.email, isFinal);

  const res = await submitRegistration(user, ids, isFinal);
  if (!res || res.ok !== true) {
    const full = (res && res.full_classes) || [];
    if (full.length) throw new ApiError(409, '정원이 마감되었습니다: ' + full.join(', '), 'CAPACITY');
    throw new ApiError(400, (res && res.error) || '신청을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
  return {
    isFinal,
    message: isFinal
      ? '수강신청을 최종 접수했습니다. 이후에도 다시 열어 수정할 수 있습니다.'
      : '신청 내용을 임시 저장했습니다.'
  };
}

function requireTeacher(user) {
  if (user.role !== 'teacher') throw new ApiError(403, '교사 계정만 관리자 기능을 사용할 수 있습니다.', 'TEACHER_ONLY');
}

async function actionStudentSchedules(user, body) {
  requireTeacher(user);
  const target = normalizeName(body.name);
  if (!target) throw new ApiError(400, '조회할 학생 이름을 입력해 주세요.');
  const [rows, apps] = await Promise.all([getClassRows(), getApplications()]);
  const offerings = rows.map(offeringFromRow);
  const byId = new Map(offerings.map((o) => [o.id, o]));
  return {
    matches: apps
      .filter((a) => a.isFinal && a.role === 'student' && normalizeName(a.name) === target)
      .map((a) => ({
        name: a.name,
        email: a.email,
        submittedAt: a.submittedAt ? formatKst(a.submittedAt) : '',
        offeringIds: a.offeringIds.filter((id) => byId.has(id))
      }))
  };
}

async function actionHomeroomStudents(user) {
  requireTeacher(user);
  const [rows, allApps] = await Promise.all([getClassRows(), getApplications()]);
  const validIds = new Set(rows.map((r) => String(r.id)));
  const studentApps = allApps.filter((a) => a.role === 'student');

  const byName = new Map();
  studentApps.forEach((a) => {
    const key = normalizeName(a.name);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(a);
  });
  const used = new Set();
  // 같은 이름이 여러 행(예: 7소민반 '이은율' 두 명)일 수 있어, 아직 쓰지 않은 신청 행을 하나씩 짝지어 준다.
  const takeApp = (key) => {
    const list = (byName.get(key) || []).filter((a) => !used.has(a));
    if (!list.length) return null;
    const app = list.filter((a) => a.isFinal).pop() || list[list.length - 1];
    used.add(app);
    return app;
  };
  const toItem = (name, grade, homeroom, teacher, app) => ({
    name,
    grade,
    homeroom,
    teacher,
    status: app ? (app.isFinal ? '최종 접수' : '작성 중') : '미신청',
    submittedAt: app && app.submittedAt ? formatKst(app.submittedAt) : '',
    email: app ? app.email : '',
    offeringIds: app ? app.offeringIds.filter((id) => validIds.has(id)) : []
  });

  const students = ROSTER_STUDENTS.map((r) =>
    toItem(r.name, String(r.grade || ''), r.homeroom, r.teacher || '', takeApp(normalizeName(r.name)))
  );
  // 명단에 없는 학생 신청(전학·오타 등)도 미분류로 남겨 아무도 숨지 않게 한다.
  studentApps.forEach((a) => {
    if (used.has(a)) return;
    used.add(a);
    students.push(toItem(a.name, '', '미분류', '', a));
  });
  return { students };
}

async function actionAttendance(user, body) {
  requireTeacher(user);
  const date = String(body.date || '');
  const p = Number(body.period);
  const day = DAY_CONFIG.find((d) => d.date === date);
  const fixedOnly = ['2027-02-03', '2027-02-05'].includes(date);
  if (!/^2027-\d{2}-\d{2}$/.test(date) || !Number.isInteger(p) || p < 1 || p > 6) {
    throw new ApiError(400, '날짜와 교시를 확인해 주세요.');
  }
  const [rows, allApps] = await Promise.all([getClassRows(), getApplications()]);
  const offerings = rows.map(offeringFromRow).filter((o) => isOfferingAllowed(o));
  const applications = allApps.filter((a) => a.isFinal && a.role === 'student');

  const classes = offerings
    .filter((o) => o.date === date && o.period <= p && o.period + (o.span_periods || 1) - 1 >= p)
    .map((o) => {
      const students = applications
        .filter((a) => a.offeringIds.includes(o.id))
        .map((a) => ({ name: a.name, email: a.email }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
      return {
        id: o.id,
        kind: o.kind,
        courseLabel: o.course_label,
        room: o.room,
        capacity: o.capacity,
        spanPeriods: o.span_periods,
        startPeriod: o.period,
        students
      };
    });

  const fixedDateLabels = { '2027-02-03': '2월 3일 수요일', '2027-02-05': '2월 5일 금요일' };
  return {
    date,
    dayLabel: day ? day.label : fixedDateLabels[date] || date,
    period: p,
    classes,
    fixedOnly
  };
}

/* ---------------------------------------------------------------
 * HTTP 핸들러
 * --------------------------------------------------------------- */
function publicConfig() {
  return {
    supabaseUrl: SB_URL,
    supabaseAnonKey: SB_ANON,
    allowedDomains: ALLOWED_DOMAINS,
    days: DAY_CONFIG,
    title: '밀알두레학교 · 집중배움 수강신청'
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  try {
    if (req.method === 'GET') {
      res.status(200).json({ ok: true, config: publicConfig() });
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, error: '지원하지 않는 요청 방식입니다.' });
      return;
    }

    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body || '{}');
      } catch (e) {
        body = {};
      }
    }
    body = body || {};

    const user = await authenticate(req);
    const action = String(body.action || 'me');

    let data;
    switch (action) {
      case 'me':
        data = await actionMe(user);
        break;
      case 'seats':
        data = await actionSeats();
        break;
      case 'save':
        data = await actionSave(user, body);
        break;
      case 'studentSchedules':
        data = await actionStudentSchedules(user, body);
        break;
      case 'attendance':
        data = await actionAttendance(user, body);
        break;
      case 'homeroomStudents':
        data = await actionHomeroomStudents(user);
        break;
      default:
        throw new ApiError(400, '알 수 없는 요청입니다.');
    }

    res.status(200).json({ ok: true, data });
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 500;
    const message = (err && err.message) || '요청을 처리하지 못했습니다.';
    if (status >= 500) console.error('[camp]', message);
    res.status(status).json({ ok: false, error: message, code: (err && err.code) || null });
  }
};
