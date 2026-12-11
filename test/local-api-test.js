'use strict';
/**
 * 로컬 API 점검 스크립트
 *  - Supabase의 auth/v1/user 호출만 가짜 사용자로 바꾸고,
 *    나머지 REST/RPC 호출은 실제 Supabase로 나갑니다.
 *  - 쓰기가 일어나는 요청(action:'save')은 규칙 위반 케이스만 검사합니다.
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
let fakeUser = { id: 'test-user', email: 'jungsik.park@miraldure.com', user_metadata: { full_name: '박정식' } };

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
  if (me.body.ok) {
    const d = me.body.data;
    console.log('     user:', d.user.name, d.user.email, d.user.role);
    console.log('     offerings:', d.offerings.length, '/ selected:', d.selectedIds.length, '/ seats:', Object.keys(d.seatInfo).length, '/ isFinal:', d.isFinal);
    ok(d.offerings.length > 100, '수업 목록 로드(184건 기대)', d.offerings.length + '건');
    const sample = d.offerings.find((o) => o.kind === 'elective');
    ok(sample && sample.capacity === null, '선택수업 정원 무제한(999→null) 매핑', sample && String(sample.capacity));
    const seat = d.offerings.find((o) => o.kind === 'reading');
    ok(!!d.seatInfo[seat.id], '좌석 정보 매핑', seat.id + ' remaining ' + d.seatInfo[seat.id].remaining);
  }

  console.log('\n[3] seats (잔여석 새로고침)');
  const seats = await call('POST', { action: 'seats' });
  ok(seats.status === 200 && seats.body.ok, 'seats 성공', 'status ' + seats.status);

  console.log('\n[4] 인증 실패/도메인 차단');
  const noAuth = await call('POST', { action: 'me' }, { noAuth: true });
  ok(noAuth.status === 401, '토큰 없음 → 401', 'status ' + noAuth.status);
  fakeUser = { id: 'x', email: 'someone@gmail.com', user_metadata: { full_name: '외부인' } };
  const badDomain = await call('POST', { action: 'me' });
  ok(badDomain.status === 403 && badDomain.body.code === 'DOMAIN', 'gmail 계정 → 403 DOMAIN', badDomain.status + ' ' + badDomain.body.error);
  fakeUser = { id: 'test-user', email: 'jungsik.park@miraldure.com', user_metadata: { full_name: '박정식' } };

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
  ok(strictShort.status === 400 && /책읽기는 2주 동안 14시간/.test(strictShort.body.error), '최종 제출 14시간 미달 → 400', strictShort.body.error);

  const teacherOnly = await call('POST', { action: 'attendance', date: '2027-01-26', period: 1 });
  ok(teacherOnly.status === 200 && teacherOnly.body.ok, '교사 출석부 조회', 'classes ' + (teacherOnly.body.data ? teacherOnly.body.data.classes.length : '-'));

  fakeUser = { id: 'y', email: 'student@miraldure.com', user_metadata: { full_name: '학생' } };
  const studentDenied = await call('POST', { action: 'attendance', date: '2027-01-26', period: 1 });
  ok(studentDenied.status === 403, '학생 계정 출석부 → 403', studentDenied.status + ' ' + studentDenied.body.error);
  fakeUser = { id: 'test-user', email: 'jungsik.park@miraldure.com', user_metadata: { full_name: '박정식' } };

  console.log('\n' + (fail ? '실패 ' + fail + '건' : '모든 점검 통과'));
  process.exit(fail ? 1 : 0);
})();
