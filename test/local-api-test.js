'use strict';
/**
 * 로컬 API 점검 스크립트
 *  - Supabase의 auth/v1/user 호출만 가짜 사용자로 바꾸고,
 *    나머지 REST/RPC 호출은 실제 Supabase로 나갑니다.
 *  - 규칙 위반 케이스는 쓰기가 일어나지 않습니다. 저장이 성공하는 케이스 1건만
 *    임시 계정(rule-check@miraldure.com)으로 넣었다가 끝나면 삭제합니다.
 *
 * 실행: SUPABASE_SERVICE_ROLE_KEY=... node test/local-api-test.js
 */
const path = require('path');

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://gpuqtqdzdwqgdtsspvij.supabase.co';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'dummy-anon-key';
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('SUPABASE_SERVICE_ROLE_KEY 환경변수가 필요합니다.');
  process.exit(1);
}

const realFetch = global.fetch;
const TEACHER = { id: 'test-user', email: 'jungsik.park@miraldure.com', user_metadata: { full_name: '박정식' } };
const TEST_EMAIL = 'rule-check@miraldure.com';
let fakeUser = TEACHER;

global.fetch = async (url, init) => {
  const u = String(url);
  if (u.endsWith('/auth/v1/user')) {
    if (!init || !init.headers || !String(init.headers.Authorization || '').startsWith('Bearer ')) {
      return new Response(JSON.stringify({ message: 'no token' }), { status: 401 });
    }
    return new Response(JSON.stringify(fakeUser), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, init);
};

const handler = require(path.join(__dirname, '..', 'api', 'camp.js'));

const sbHeaders = {
  apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  Authorization: 'Bearer ' + process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Content-Type': 'application/json'
};

async function sbDeleteRegistrations(email) {
  const res = await realFetch(
    process.env.SUPABASE_URL + '/rest/v1/camp_registrations?email=eq.' + encodeURIComponent(email),
    { method: 'DELETE', headers: sbHeaders }
  );
  return res.status;
}

async function sbInsertRegistrations(rows) {
  const res = await realFetch(process.env.SUPABASE_URL + '/rest/v1/camp_registrations', {
    method: 'POST',
    headers: sbHeaders,
    body: JSON.stringify(rows)
  });
  return res.status;
}

async function sbDeleteRegistrationsLike(prefix) {
  const res = await realFetch(
    process.env.SUPABASE_URL + '/rest/v1/camp_registrations?email=like.' + encodeURIComponent(prefix) + '*',
    { method: 'DELETE', headers: sbHeaders }
  );
  return res.status;
}

async function sbCountRegistrationsLike(prefix) {
  const res = await realFetch(
    process.env.SUPABASE_URL +
      '/rest/v1/camp_registrations?select=email&email=like.' +
      encodeURIComponent(prefix) +
      '*',
    { headers: sbHeaders }
  );
  const rows = res.ok ? await res.json() : null;
  return Array.isArray(rows) ? rows.length : -1;
}

async function sbCountRegistrations(email) {
  const res = await realFetch(
    process.env.SUPABASE_URL +
      '/rest/v1/camp_registrations?select=email&email=eq.' +
      encodeURIComponent(email),
    { headers: sbHeaders }
  );
  const rows = res.ok ? await res.json() : null;
  return Array.isArray(rows) ? rows.length : -1;
}

function call(method, body, opts) {
  const options = opts || {};
  return new Promise((resolve) => {
    const req = {
      method,
      headers: Object.assign({ authorization: options.noAuth ? '' : 'Bearer fake-token' }, options.headers || {}),
      body
    };
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v;
      },
      status(c) {
        this.statusCode = c;
        return this;
      },
      json(payload) {
        resolve({ status: this.statusCode, body: payload });
      },
      end() {
        resolve({ status: this.statusCode, body: null });
      }
    };
    handler(req, res);
  });
}

(async () => {
  let fail = 0;
  const ok = (cond, label, extra) => {
    console.log((cond ? '  OK  ' : ' FAIL ') + label + (extra ? ' — ' + extra : ''));
    if (!cond) fail++;
  };

  console.log('\n[1] GET /api/camp (공개 설정)');
  const cfg = await call('GET');
  ok(cfg.status === 200 && cfg.body.ok === true, 'config 응답', 'status ' + cfg.status);
  ok(!!cfg.body.config.supabaseUrl && !!cfg.body.config.supabaseAnonKey, 'supabase url/anon key 포함');
  console.log('     days:', cfg.body.config.days.length, '/ allowed:', cfg.body.config.allowedDomains.join(','));

  console.log('\n[2] me (로그인 사용자 신청 현황)');
  const me = await call('POST', { action: 'me' });
  ok(me.status === 200 && me.body.ok, 'me 성공', 'status ' + me.status);
  let off = [];
  if (me.body.ok) {
    const d = me.body.data;
    off = d.offerings;
    console.log('     user:', d.user.name, d.user.email, d.user.role);
    console.log('     offerings:', d.offerings.length, '/ selected:', d.selectedIds.length, '/ seats:', Object.keys(d.seatInfo).length, '/ isFinal:', d.isFinal);
    ok(d.offerings.length === 163, '수업 목록 로드(163건 기대: 184−과학실 21)', d.offerings.length + '건');
    ok(!d.offerings.some((o) => o.course_key === 'room_hyunseung' || o.room === '과학실'), '과학실(6 현승반) 수업 없음');
    const soyoungAll = d.offerings.filter((o) => o.course_key === 'soyoung');
    ok(
      soyoungAll.length === 21 && soyoungAll.every((o) => o.capacity === 20 && o.course_label === '8소영승현반' && o.room === '8소영승현반'),
      '8소영승현반 21개·정원 20·이름 반영',
      soyoungAll.length + '개 / ' + (soyoungAll[0] && soyoungAll[0].course_label)
    );
    // 2026-12-23 정원 축소: 정원 14였던 5개 과목 105행 중 신청 12명 이하 → 12, 13명(1/28 2교시 6 현주반) → 13, 14명 찬 19행 → 14 유지
    const readingKeys = ['room_hyunju', 'room_somin', 'room_eunhye', 'bible_yunju', 'bible_gwang'];
    const readingRows = d.offerings.filter((o) => readingKeys.includes(o.course_key));
    const readingCapCount = (c) => readingRows.filter((o) => o.capacity === c).length;
    ok(
      readingRows.length === 105 &&
        readingRows.every(
          (o) =>
            [12, 13, 14].includes(o.capacity) &&
            d.seatInfo[o.id] &&
            d.seatInfo[o.id].capacity === o.capacity &&
            d.seatInfo[o.id].remaining === Math.max(o.capacity - d.seatInfo[o.id].current_count, 0)
        ),
      '책읽기·성경읽기·시읽기 105개 정원 12/13/14 (남은 자리 = 정원 − 신청 인원)',
      readingRows.length + '개 / ' + [...new Set(readingRows.map((o) => o.capacity))].sort().join(',')
    );
    ok(
      readingCapCount(12) === 85 && readingCapCount(13) === 1 && readingCapCount(14) === 19,
      '정원 12 · 85개, 정원 13 · 1개, 정원 14 · 19개',
      '12:' + readingCapCount(12) + ' / 13:' + readingCapCount(13) + ' / 14:' + readingCapCount(14)
    );
    const cap13 = readingRows.filter((o) => o.capacity === 13);
    ok(
      cap13.length === 1 && cap13[0].id === '2027-01-28|2|reading|room_hyunju' && cap13[0].course_key === 'room_hyunju',
      '정원 13으로 마감한 반 = 1/28 2교시 6 현주반',
      cap13.map((o) => o.id).join(',')
    );
    ok(
      readingRows.every((o) => d.seatInfo[o.id].current_count <= o.capacity),
      '정원보다 신청 인원이 많은 반 없음(remaining < 0 없음)',
      readingRows.filter((o) => d.seatInfo[o.id].current_count > o.capacity).map((o) => o.id).join(',') || '이상 없음'
    );
    const manes = d.offerings.filter((o) => o.kind === 'mane');
    ok(
      manes.length === 9 &&
        manes.every(
          (o) =>
            o.capacity === 20 &&
            d.seatInfo[o.id] &&
            d.seatInfo[o.id].capacity === 20 &&
            d.seatInfo[o.id].remaining === Math.max(20 - d.seatInfo[o.id].current_count, 0)
        ),
      '마리오네뜨(마네) 9개 정원 20 (남은 자리 = 20 − 신청 인원)',
      manes.length + '개 / ' + [...new Set(manes.map((o) => o.capacity))].join(',') + ' / 남은 자리 ' + manes.map((o) => d.seatInfo[o.id] && d.seatInfo[o.id].remaining).join(',')
    );
    const sample = d.offerings.find((o) => o.kind === 'elective');
    ok(sample && sample.capacity === 16, '선택수업 정원 16 매핑', sample && String(sample.capacity));
    const electives = d.offerings.filter((o) => o.kind === 'elective');
    ok(electives.length === 25 && electives.every((o) => o.capacity === 16), '선택수업 25개 모두 정원 16', electives.length + '개');
    const elSeat = sample && d.seatInfo[sample.id];
    ok(
      elSeat &&
        elSeat.capacity === 16 &&
        typeof elSeat.current_count === 'number' &&
        typeof elSeat.remaining === 'number' &&
        elSeat.remaining === Math.max(16 - elSeat.current_count, 0),
      '선택수업 seatInfo(capacity/current_count/remaining)',
      JSON.stringify(elSeat)
    );
    ok(
      d.offerings.every((o) => d.seatInfo[o.id] && d.seatInfo[o.id].capacity === o.capacity),
      '모든 수업에 seatInfo 포함(선택수업 포함)',
      Object.keys(d.seatInfo).length + '/' + d.offerings.length
    );
    const seat = d.offerings.find((o) => o.kind === 'reading');
    ok(!!d.seatInfo[seat.id], '좌석 정보 매핑', seat.id + ' remaining ' + d.seatInfo[seat.id].remaining);
    // 4번 과목명 변경 확인 (Supabase camp_classes.title)
    const seungjae = d.offerings.find((o) => o.course_key === 'seungjae_tbd');
    const yunju = d.offerings.find((o) => o.course_key === 'yunju_tbd');
    const gwang = d.offerings.find((o) => o.course_key === 'bible_gwang');
    ok(seungjae && seungjae.course_label === '상식파괴-너의 생각을 바꿔 줄 과학도서', '이승재 선택수업 과목명', seungjae && seungjae.course_label);
    ok(yunju && yunju.course_label === '중학생이 되어 다시 보는 그림책', '이윤주 선택수업 과목명', yunju && yunju.course_label);
    ok(gwang && gwang.course_label === '9광이반 시읽기' && gwang.room === '9광이반' && gwang.capacity === 12, '9광이반 과목명·교실·정원', gwang && gwang.course_label + ' / ' + gwang.room + ' / ' + gwang.capacity);
  }

  const idOf = (date, period, key) => {
    const o = off.find((x) => x.date === date && x.period === period && x.course_key === key);
    return o ? o.id : null;
  };
  const pick = (list) => list.map((a) => idOf(a[0], a[1], a[2]));
  const missing = (ids) => ids.filter((i) => !i).length;

  console.log('\n[3] seats (잔여석 새로고침)');
  const seats = await call('POST', { action: 'seats' });
  ok(seats.status === 200 && seats.body.ok, 'seats 성공', 'status ' + seats.status);

  console.log('\n[4] 인증 실패/도메인 차단');
  const noAuth = await call('POST', { action: 'me' }, { noAuth: true });
  ok(noAuth.status === 401, '토큰 없음 → 401', 'status ' + noAuth.status);
  fakeUser = { id: 'x', email: 'someone@gmail.com', user_metadata: { full_name: '외부인' } };
  const badDomain = await call('POST', { action: 'me' });
  ok(badDomain.status === 403 && badDomain.body.code === 'DOMAIN', 'gmail 계정 → 403 DOMAIN', badDomain.status + ' ' + badDomain.body.error);
  fakeUser = TEACHER;

  console.log('\n[5] 규칙 검증 (DB 쓰기 없음)');
  const dup = await call('POST', {
    action: 'save',
    offeringIds: ['2027-01-26|1|reading|room_hyunju', '2027-01-26|1|reading|room_hyunju'],
    isFinal: false
  });
  ok(dup.status === 400 && /중복/.test(dup.body.error), '중복 선택 → 400', dup.body.error);

  const unknown = await call('POST', {
    action: 'save',
    offeringIds: ['2027-01-26|1|reading|nope'],
    isFinal: true
  });
  ok(unknown.status === 400 && /시간표에 없는/.test(unknown.body.error), '없는 수업 → 400', unknown.body.error);

  const strictShort = await call('POST', {
    action: 'save',
    offeringIds: ['2027-01-26|1|reading|room_hyunju'],
    isFinal: true
  });
  ok(strictShort.status === 400 && /책읽기는 2주 동안 13시간/.test(strictShort.body.error), '최종 제출 13시간 미달 → 400', strictShort.body.error);

  const teacherOnly = await call('POST', { action: 'attendance', date: '2027-01-26', period: 1 });
  ok(teacherOnly.status === 200 && teacherOnly.body.ok, '교사 출석부 조회', 'classes ' + (teacherOnly.body.data ? teacherOnly.body.data.classes.length : '-'));
  if (teacherOnly.body.ok) {
    const gwangCls = teacherOnly.body.data.classes.find((c) => /bible_gwang/.test(String(c.id)));
    ok(!gwangCls || gwangCls.courseLabel === '9광이반 시읽기', '출석부 9광이반 반 이름', gwangCls && gwangCls.courseLabel);
    const soyoungCls = teacherOnly.body.data.classes.find((c) => /soyoung/.test(String(c.id)));
    ok(!soyoungCls || (soyoungCls.courseLabel === '8소영승현반' && soyoungCls.room === '8소영승현반' && soyoungCls.capacity === 20), '출석부 8소영승현반 이름·교실·정원', soyoungCls && soyoungCls.courseLabel + ' / ' + soyoungCls.room + ' / ' + soyoungCls.capacity);
  }

  console.log('\n[5-2] 담임 반별 학생 보기 (homeroomStudents)');
  const hs = await call('POST', { action: 'homeroomStudents' });
  ok(hs.status === 200 && hs.body.ok, 'homeroomStudents 성공', 'status ' + hs.status);
  if (hs.body.ok) {
    const list = hs.body.data.students || [];
    const counts = {};
    list.forEach((s) => {
      if (s.homeroom !== '미분류') counts[s.homeroom] = (counts[s.homeroom] || 0) + 1;
    });
    ok(
      counts['6현승반'] === 11 && counts['6현주반'] === 11 && counts['7소민반'] === 15 && counts['7은혜반'] === 14 && counts['8소영반'] === 15 && counts['8승현반'] === 14,
      '반별 명단 인원(11·11·15·14·15·14 = 80명)',
      JSON.stringify(counts)
    );
    ok(!list.some((s) => /^9/.test(String(s.homeroom))), '9학년 반 없음');
    ok(list.every((s) => ['최종 접수', '작성 중', '미신청'].includes(s.status)), '상태 값이 최종 접수/작성 중/미신청 중 하나');
    const allowedKeys = ['name', 'grade', 'homeroom', 'teacher', 'status', 'submittedAt', 'email', 'offeringIds'];
    ok(list.every((s) => Object.keys(s).every((k) => allowedKeys.includes(k))), '응답에 이름·반·상태 외 개인정보 필드 없음');
    const applied = list.filter((s) => s.status !== '미신청');
    ok(
      applied.length >= 1 && applied.every((s) => s.email && Array.isArray(s.offeringIds)),
      '신청한 학생은 이메일·수업 ID 포함',
      applied.length + '명 신청'
    );
    ok(
      list.filter((s) => s.status === '최종 접수').every((s) => !!s.submittedAt),
      '최종 접수 학생은 제출 시각 포함',
      list.filter((s) => s.status === '최종 접수' && s.submittedAt).length + '명'
    );
    console.log(
      '     전체',
      list.length,
      '명 / 최종 접수',
      list.filter((s) => s.status === '최종 접수').length,
      '/ 작성 중',
      list.filter((s) => s.status === '작성 중').length,
      '/ 미신청',
      list.filter((s) => s.status === '미신청').length,
      '/ 미분류',
      list.filter((s) => s.homeroom === '미분류').length
    );
  }

  fakeUser = { id: 'y', email: 'student@miraldure.com', user_metadata: { full_name: '학생' } };
  const studentDenied = await call('POST', { action: 'attendance', date: '2027-01-26', period: 1 });
  ok(studentDenied.status === 403, '학생 계정 출석부 → 403', studentDenied.status + ' ' + studentDenied.body.error);
  const hsDenied = await call('POST', { action: 'homeroomStudents' });
  ok(hsDenied.status === 403, '학생 계정 담임 반별 명단 → 403', hsDenied.status + ' ' + hsDenied.body.error);
  fakeUser = TEACHER;

  console.log('\n[6] 독서 13시간 = 책읽기 + 성경읽기 + 시읽기');
  // 책읽기 7 + 성경읽기/시읽기 5 = 12시간 + 고정 책읽기 1시간 = 13시간
  const thirteen = pick([
    ['2027-01-26', 1, 'room_hyunju'],
    ['2027-01-26', 2, 'bible_gwang'],
    ['2027-01-28', 1, 'room_hyunju'],
    ['2027-01-28', 2, 'bible_yunju'],
    ['2027-01-29', 1, 'room_eunhye'],
    ['2027-01-29', 2, 'bible_yunju'],
    ['2027-02-01', 1, 'room_somin'],
    ['2027-02-01', 2, 'bible_gwang'],
    ['2027-02-02', 1, 'room_hyunju'],
    ['2027-02-02', 2, 'soyoung'],
    ['2027-02-04', 1, 'room_hyunju'],
    ['2027-02-04', 2, 'bible_yunju']
  ]);
  ok(missing(thirteen) === 0, '13시간 구성용 수업 ID 확보', missing(thirteen) + '건 누락');
  const thirteenRes = await call('POST', { action: 'save', offeringIds: thirteen, isFinal: true });
  ok(
    thirteenRes.status === 400 && /선택수업 5개를 골라야/.test(thirteenRes.body.error || ''),
    '성경읽기·시읽기를 포함해 13시간 채우면 독서 시간 검증 통과(다음 규칙에서 걸림)',
    thirteenRes.status + ' ' + thirteenRes.body.error
  );

  const twelve = pick([
    ['2027-01-26', 1, 'room_hyunju'],
    ['2027-01-26', 2, 'bible_gwang'],
    ['2027-01-28', 1, 'room_hyunju'],
    ['2027-01-28', 2, 'bible_yunju'],
    ['2027-01-29', 1, 'room_eunhye'],
    ['2027-01-29', 2, 'bible_yunju'],
    ['2027-02-01', 1, 'room_somin'],
    ['2027-02-01', 2, 'bible_gwang'],
    ['2027-02-02', 1, 'room_hyunju'],
    ['2027-02-02', 2, 'soyoung'],
    ['2027-02-04', 1, 'room_hyunju']
  ]);
  const twelveRes = await call('POST', { action: 'save', offeringIds: twelve, isFinal: true });
  ok(
    twelveRes.status === 400 && /책읽기는 2주 동안 13시간/.test(twelveRes.body.error || ''),
    '12시간(성경읽기 1건 제외) → 400 (13시간 미달)',
    twelveRes.status + ' ' + twelveRes.body.error
  );

  console.log('\n[7] 8소영승현반 7시간 상한');
  const soyoung8 = pick([
    ['2027-01-26', 1, 'soyoung'],
    ['2027-01-26', 2, 'soyoung'],
    ['2027-01-26', 3, 'soyoung'],
    ['2027-01-26', 4, 'soyoung'],
    ['2027-01-28', 1, 'soyoung'],
    ['2027-01-28', 2, 'soyoung'],
    ['2027-01-28', 3, 'soyoung'],
    ['2027-01-29', 1, 'soyoung']
  ]);
  ok(missing(soyoung8) === 0, '8소영승현반 수업 ID 8개 확보', missing(soyoung8) + '건 누락');
  const overCap = await call('POST', { action: 'save', offeringIds: soyoung8, isFinal: false });
  ok(
    overCap.status === 400 && /8소영승현반은 최대 7시간까지만/.test(overCap.body.error || ''),
    '8소영승현반 8시간 → 400',
    overCap.status + ' ' + overCap.body.error
  );

  const soyoung7 = soyoung8.slice(0, 7);
  const cap7 = await call('POST', {
    action: 'save',
    offeringIds: soyoung7.concat([idOf('2027-01-25', 5, 'sentence'), idOf('2027-01-26', 5, 'sentence')]),
    isFinal: false
  });
  ok(
    cap7.status === 400 && !/8소영승현반/.test(cap7.body.error || '') && /선택수업/.test(cap7.body.error || ''),
    '8소영승현반 7시간은 통과(선택수업 규칙에서 걸림)',
    cap7.status + ' ' + cap7.body.error
  );

  console.log('\n[8] 시읽기 규칙 문구');
  const gwangTwice = pick([
    ['2027-01-26', 1, 'bible_gwang'],
    ['2027-01-26', 2, 'bible_gwang']
  ]);
  const gwangTwiceRes = await call('POST', { action: 'save', offeringIds: gwangTwice, isFinal: false });
  ok(
    gwangTwiceRes.status === 400 && /시읽기는 하루에 1번만/.test(gwangTwiceRes.body.error || ''),
    '시읽기 하루 2회 → 400',
    gwangTwiceRes.status + ' ' + gwangTwiceRes.body.error
  );

  const gwangFive = pick([
    ['2027-01-26', 1, 'bible_gwang'],
    ['2027-01-28', 1, 'bible_gwang'],
    ['2027-01-29', 1, 'bible_gwang'],
    ['2027-02-01', 1, 'bible_gwang'],
    ['2027-02-02', 1, 'bible_gwang']
  ]);
  const gwangFiveRes = await call('POST', { action: 'save', offeringIds: gwangFive, isFinal: false });
  ok(
    gwangFiveRes.status === 400 && /9광이반 시읽기는 최대 4회/.test(gwangFiveRes.body.error || ''),
    '시읽기 5회 → 400',
    gwangFiveRes.status + ' ' + gwangFiveRes.body.error
  );

  console.log('\n[8-2] 영화 최대 2회 제한');
  const moviePair = pick([
    ['2027-01-26', 3, 'movie_3_4'],
    ['2027-01-29', 3, 'movie_3_4']
  ]);
  const moviePairCrossWeek = pick([
    ['2027-01-26', 3, 'movie_3_4'],
    ['2027-02-02', 3, 'movie_3_4']
  ]);
  const movieTriple = pick([
    ['2027-01-26', 3, 'movie_3_4'],
    ['2027-01-29', 3, 'movie_3_4'],
    ['2027-02-02', 3, 'movie_3_4']
  ]);
  ok(missing(moviePair) === 0 && missing(moviePairCrossWeek) === 0 && missing(movieTriple) === 0, '영화 수업 ID 3개 확보', missing(movieTriple) + '건 누락');
  // 영화 검증 다음에 오는 선택수업 규칙(같은 과목 중복)에서 걸리도록 해, 영화 2회는 통과하고 저장까지 가지 않게 한다.
  const dupElective = pick([
    ['2027-01-25', 5, 'sentence'],
    ['2027-01-26', 5, 'sentence']
  ]);
  ok(missing(dupElective) === 0, '중복 선택수업 ID 2개 확보', missing(dupElective) + '건 누락');
  const movieTwoRes = await call('POST', { action: 'save', offeringIds: moviePair.concat(dupElective), isFinal: false });
  ok(
    movieTwoRes.status === 400 && !/영화/.test(movieTwoRes.body.error || '') && /선택수업/.test(movieTwoRes.body.error || ''),
    '영화 2회(같은 주) → 영화 규칙 통과(선택수업 규칙에서 걸림)',
    movieTwoRes.status + ' ' + movieTwoRes.body.error
  );
  const movieTwoCrossRes = await call('POST', { action: 'save', offeringIds: moviePairCrossWeek.concat(dupElective), isFinal: false });
  ok(
    movieTwoCrossRes.status === 400 && !/영화/.test(movieTwoCrossRes.body.error || '') && /선택수업/.test(movieTwoCrossRes.body.error || ''),
    '영화 2회(주 넘어 1+1) → 영화 규칙 통과(선택수업 규칙에서 걸림)',
    movieTwoCrossRes.status + ' ' + movieTwoCrossRes.body.error
  );
  const movieThreeRes = await call('POST', { action: 'save', offeringIds: movieTriple, isFinal: false });
  ok(
    movieThreeRes.status === 400 && /영화는 최대 2회까지만 신청할 수 있습니다/.test(movieThreeRes.body.error || ''),
    '영화 3회(1/26·1/29·2/2) → 400',
    movieThreeRes.status + ' ' + movieThreeRes.body.error
  );
  const afterMovie = await call('POST', { action: 'me' });
  ok(afterMovie.status === 200 && afterMovie.body.data.selectedIds.length === 0, '영화 규칙 점검 후 교사 신청 내역 무변동', afterMovie.body.data ? afterMovie.body.data.selectedIds.length + '건' : '-');

  console.log('\n[9] 임시 계정으로 저장 경로 확인 (끝나면 삭제)');
  try {
    await sbDeleteRegistrations(TEST_EMAIL);
    fakeUser = { id: 'rule-check', email: TEST_EMAIL, user_metadata: { full_name: '규칙점검' } };
    const saved7 = await call('POST', { action: 'save', offeringIds: soyoung7, isFinal: false });
    ok(saved7.status === 200 && saved7.body.ok, '8소영승현반 7시간 임시 저장 → 200', saved7.status + ' ' + (saved7.body.error || ''));
  } finally {
    const delStatus = await sbDeleteRegistrations(TEST_EMAIL);
    const left = await sbCountRegistrations(TEST_EMAIL);
    ok(delStatus < 300 && left === 0, '임시 계정 신청 삭제', 'delete ' + delStatus + ', 남은 행 ' + left);
  }
  fakeUser = TEACHER;

  console.log('\n[10] 선택수업 정원 16명·마감 차단');
  // 2026-12-23부터 학생 신청이 실제로 들어오고 있어, 이미 정원이 찬 선택수업이 있으면
  // 임시 신청 행을 넣지 않고 그 수업으로 마감 상태를 확인한다.
  const capSeats = await call('POST', { action: 'seats' });
  const capSeatInfo = (capSeats.body.ok && capSeats.body.data.seatInfo) || {};
  const realFull = off.find(
    (o) => o.kind === 'elective' && o.capacity === 16 && capSeatInfo[o.id] && capSeatInfo[o.id].remaining === 0
  );
  const injected = !realFull;
  const capOffer = realFull || off.find((o) => o.id === '2027-01-26|5|elective|acting');
  ok(capOffer && capOffer.capacity === 16, '대상 선택수업 정원 16', capOffer && capOffer.id + ' ' + capOffer.capacity);
  try {
    if (injected) {
      await sbDeleteRegistrationsLike('cap-check-');
      const fill = [];
      for (let i = 1; i <= 16; i++) {
        fill.push({
          email: 'cap-check-' + String(i).padStart(2, '0') + '@miraldure.com',
          name: '정원점검' + i,
          role: 'student',
          class_ids: [capOffer.id],
          status: '최종 접수',
          submitted_at: new Date().toISOString()
        });
      }
      const ins = await sbInsertRegistrations(fill);
      ok(ins < 300, '임시 최종 접수 16건 입력(정원 채움)', 'status ' + ins);
    } else {
      console.log('     이미 정원이 찬 선택수업으로 확인(임시 행 입력 없음):', capOffer.id);
    }

    const seatsFull = await call('POST', { action: 'seats' });
    const sf = seatsFull.body.ok && seatsFull.body.data.seatInfo[capOffer.id];
    ok(sf && sf.capacity === 16 && sf.current_count >= 16 && sf.remaining === 0, '정원이 차면 seatInfo remaining 0', JSON.stringify(sf));

    fakeUser = { id: 'cap-check', email: TEST_EMAIL, user_metadata: { full_name: '정원점검' } };
    const electiveDates = [
      ['2027-01-25', 5],
      ['2027-01-26', 5],
      ['2027-01-27', 5],
      ['2027-02-01', 4],
      ['2027-02-02', 5]
    ];
    const otherDates = electiveDates.filter((d) => d[0] !== capOffer.date);
    const otherKeys = ['sentence', 'bookcover', 'acting', 'yunju_tbd', 'seungjae_tbd']
      .filter((k) => k !== capOffer.course_key)
      .slice(0, 4);
    const fullElectives = [[capOffer.date, capOffer.period, capOffer.course_key]].concat(
      otherDates.map((d, i) => [d[0], d[1], otherKeys[i]])
    );
    const fullSchedule = thirteen.concat(pick(fullElectives));
    ok(missing(fullSchedule) === 0, '마감 테스트용 전체 시간표 ID 확보', missing(fullSchedule) + '건 누락');
    const blocked = await call('POST', { action: 'save', offeringIds: fullSchedule, isFinal: true });
    const blockedError = String(blocked.body.error || '');
    ok(
      blocked.status === 409 &&
        blocked.body.code === 'CAPACITY' &&
        /정원이 마감되었습니다/.test(blockedError) &&
        blockedError.includes(capOffer.course_label),
      '선택수업 정원 초과 최종 제출 → 409 CAPACITY',
      blocked.status + ' ' + blocked.body.code + ' ' + blockedError
    );
  } finally {
    // 예상과 달리 저장까지 성공한 경우에도 임시 점검 계정 행은 남기지 않는다.
    await sbDeleteRegistrations(TEST_EMAIL);
    const del = await sbDeleteRegistrationsLike('cap-check-');
    const left = await sbCountRegistrationsLike('cap-check-');
    ok(del < 300 && left === 0, '정원점검 임시 행 삭제', 'delete ' + del + ', 남은 행 ' + left);
  }
  fakeUser = TEACHER;

  console.log('\n' + (fail ? '실패 ' + fail + '건' : '모든 점검 통과'));
  process.exit(fail ? 1 : 0);
})();
