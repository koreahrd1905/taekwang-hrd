import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createServer} from './server.mjs';
import {mergeStorageChanges} from './sheets-store.mjs';
import {surveySummary, SURVEY_QUESTIONS} from './surveys.mjs';

const seed = () => ({revision:1, courses:[
  {id:'weekend-b', title:'[주말 B과정] Gemini Notebook', date:'2026-12-12', capacity:37, instructorId:'teacher'},
  {id:'other', title:'다른 과정', date:'2026-11-21', capacity:30}
], apps:[{id:'a1',courseId:'weekend-b',status:'승인'}], instructors:[{id:'teacher',name:'검증 강사',company:'검증 연구소'}]});

async function harness(t, initial = seed()) {
  let state = initial, failAfterSave = false, conflict = false, saves = 0, reads = 0;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hrd-survey-'));
  const env = {GOOGLE_SHEETS_WEB_APP_URL:'https://script.google.com/macros/s/test/exec',
    GOOGLE_SHEETS_SHARED_SECRET:'test-only-survey-signing-secret-1234567890'};
  const fetcher = async (_url, options) => {
    const envelope=JSON.parse(options.body);
    const {action,payload}=JSON.parse(Buffer.from(envelope.body,'base64').toString());
    if(action==='admin'){reads++;return Response.json({ok:true,data:structuredClone(state)});}
    if(action==='public')return Response.json({ok:true,data:{courses:state.courses,instructors:[],counts:{}}});
    assert.equal(action,'save');
    saves++;
    if(conflict){conflict=false;state={...state,revision:state.revision+1,apps:[...state.apps,{id:'concurrent',courseId:'weekend-b',status:'승인'}]};}
    if(payload.revision!==state.revision)return Response.json({ok:false,status:409,error:'revision conflict'});
    state={...structuredClone(payload.state),revision:state.revision+1};
    if(failAfterSave){failAfterSave=false;throw Error('network disconnected after commit');}
    return Response.json({ok:true,data:{revision:state.revision}});
  };
  let server;
  async function start() {
    server=createServer({env,fetcher,root});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    env.HOST_HEADER='127.0.0.1:'+server.address().port;
    return 'http://'+env.HOST_HEADER;
  }
  let base=await start();
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
  const request=(route,body,cookie)=>fetch(base+route,{method:body?'POST':'GET',
    headers:{...(body?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},...(body?{body:JSON.stringify(body)}:{})});
  const login=async()=>{
    let response=await request('/api/admin/setup',{password:'survey-test-password'});
    if(response.status===409)response=await request('/api/admin/login',{password:'survey-test-password'});
    return response.headers.get('set-cookie').split(';')[0];
  };
  return {request,login,state:()=>state,saves:()=>saves,reads:()=>reads,disconnect(){failAfterSave=true;},conflict(){conflict=true;},
    async restart(){await new Promise(resolve=>server.close(resolve));base=await start();}};
}
const response=(id='a'.repeat(32))=>({courseId:'weekend-b',responseId:id,version:1,
  ratings:[5,4,3,2,1,5,4,5,3],application:'보고서 작성',improvement:'실습 시간 확대'});

test('공개 설문은 문항만 제공하고 관리자 결과는 인증하며 9문항과 범위를 검증한다',async t=>{
  const h=await harness(t);
  const form=await (await h.request('/api/surveys/form?course=weekend-b')).json();
  assert.equal(form.questions.length,9);assert(form.questions.includes('교육 운영시간(4시간)은 적절했다.'));
  assert.equal(form.course.instructor,'검증 강사');assert.equal(form.course.date,'2026-12-12');
  assert.equal(form.open,true);assert(!JSON.stringify(form).includes('a1'));
  assert.equal((await h.request('/api/surveys/admin/results?course=weekend-b')).status,401);
  assert.equal((await h.request('/api/surveys/submit',{...response(),ratings:[5]})).status,400);
  assert.equal((await h.request('/api/surveys/submit',{...response(),ratings:Array(9).fill(6)})).status,400);
  assert.equal((await h.request('/api/surveys/submit',{...response(),improvement:'a'.repeat(1001)})).status,400);
  assert.equal((await h.request('/api/surveys/submit',{...response(),courseId:'missing'})).status,404);
});

test('중복 재시도·통신 단절·동시 응답·서버 재시작에도 응답과 신청 데이터를 보존한다',async t=>{
  const h=await harness(t);
  h.disconnect();h.conflict();
  assert.equal((await h.request('/api/surveys/submit',response())).status,200);
  assert.equal((await (await h.request('/api/surveys/submit',response())).json()).duplicate,true);
  assert.equal((await h.request('/api/surveys/submit',{...response(),ratings:Array(9).fill(1)})).status,409);
  const submitted=await Promise.all(['b','c','d'].map(c=>h.request('/api/surveys/submit',response(c.repeat(32)))));
  assert(submitted.every(r=>r.status===200));
  assert.equal(h.state()._surveys.responses.length,4);
  assert(h.state().apps.some(a=>a.id==='concurrent'));
  const cookie=await h.login();
  assert.equal(h.state()._surveys.responses.length,4,'password persistence must preserve surveys');
  const result=await (await h.request('/api/surveys/admin/results?course=weekend-b',null,cookie)).json();
  assert.equal(result.count,4);assert.equal(result.overall,5);assert.equal(result.applicability,5);
  assert.deepEqual(result.questions[0].counts,[0,0,0,0,4]);
  assert(!JSON.stringify(result).includes('"responseId"'));assert(!JSON.stringify(result).includes('"id":"a1"'));
  const admin=await (await h.request('/api/data/admin',null,cookie)).json();
  assert(!('_surveys' in admin));
  const publicState=await (await h.request('/api/data/public')).json();
  assert(!('_surveys' in publicState));
  await h.restart();
  const restarted=await h.login();
  assert.equal((await (await h.request('/api/surveys/admin/results?course=weekend-b',null,restarted)).json()).count,4);
});

test('설문 종료와 재개 및 다른 과정의 집계 분리',async t=>{
  const h=await harness(t),cookie=await h.login();
  assert.equal((await h.request('/api/surveys/submit',response())).status,200);
  assert.equal((await h.request('/api/surveys/admin/config',{courseId:'weekend-b',open:false},cookie)).status,200);
  assert.equal((await h.request('/api/surveys/submit',response('b'.repeat(32)))).status,409);
  assert.equal((await h.request('/api/surveys/submit',response())).status,200,'confirmed retry is safe after close');
  assert.equal((await h.request('/api/surveys/admin/config',{courseId:'weekend-b',open:true},cookie)).status,200);
  assert.equal((await h.request('/api/surveys/submit',response('b'.repeat(32)))).status,200);
  const other=await (await h.request('/api/surveys/admin/results?course=other',null,cookie)).json();
  assert.equal(other.count,0);assert.equal(other.overall,null);assert.equal(other.open,false);
  assert.equal((await h.request('/api/surveys/submit',{...response(),courseId:'other'})).status,409);
  const merged=mergeStorageChanges(h.state(),[{collection:'courses',id:'other',before:h.state().courses[1],after:{...h.state().courses[1],capacity:31}}]);
  assert.deepEqual(merged._surveys,h.state()._surveys);
});

test('집계는 응답이 없을 때 평균을 생성하지 않고 점수 분포와 긍정률을 계산한다',()=>{
  const state=seed();assert.equal(surveySummary(state,'weekend-b').overall,null);
  state._surveys={responses:[{...response(),ratings:Array(9).fill(5)},{...response(),ratings:Array(9).fill(1)}]};
  const summary=surveySummary(state,'weekend-b');
  assert.equal(summary.overall,3);assert.equal(summary.questions[0].positive,50);
  assert.equal(SURVEY_QUESTIONS.length,9);
});

test('40명의 동시 제출을 묶어서 저장하고 모든 응답을 보존한다',async t=>{
  const h=await harness(t);
  const before=h.saves();
  const outcomes=await Promise.all(Array.from({length:40},(_,i)=>h.request('/api/surveys/submit',response(i.toString(16).padStart(32,'0')))));
  assert(outcomes.every(r=>r.status===200));
  assert.equal(h.state()._surveys.responses.length,40);
  assert(h.saves()-before<=2,'simultaneous responses should be batched');
});

test('강사 레퍼런스는 회차별 평가와 연결되고 당시 강사·과정정보를 보존한다',async t=>{
  const h=await harness(t);
  assert.equal((await h.request('/api/surveys/admin/references')).status,401);
  assert.equal((await h.request('/api/surveys/submit',response())).status,200);
  h.state().courses[0].instructorId='replacement';
  h.state().courses[0].title='수정된 과정명';
  await h.restart();
  let cookie=await h.login();
  let data=await (await h.request('/api/surveys/admin/references',null,cookie)).json();
  const row=data.references.find(r=>r.courseId==='weekend-b');
  assert.equal(row.instructorId,'teacher');
  assert.equal(row.title,'[주말 B과정] Gemini Notebook');
  assert.equal(row.overall,5);assert.equal(row.teacherScore,3);assert.equal(row.count,1);
  h.state().courses=h.state().courses.filter(c=>c.id!=='weekend-b');
  h.state().apps=[];
  await h.restart();cookie=await h.login();
  data=await (await h.request('/api/surveys/admin/results?course=weekend-b',null,cookie)).json();
  assert.equal(data.course.instructor,'검증 강사');
  assert.equal(data.count,1);
  assert.equal(data.open,false);
});

test('설문을 연 뒤 저장할 때 재조회 없이 저장하고 버전 충돌일 때만 최신 자료를 조회한다',async t=>{
  const h=await harness(t);
  await h.request('/api/surveys/form?course=weekend-b');
  const reads=h.reads(),saves=h.saves();
  const first=await h.request('/api/surveys/submit',response());
  assert.equal(first.status,200);
  assert.match(first.headers.get('server-timing'),/^survey;dur=\d/);
  assert.equal(h.reads(),reads,'reuse the state fetched when opening the survey');
  assert.equal(h.saves(),saves+1);
  await h.request('/api/surveys/submit',response());
  assert.equal(h.reads(),reads);
  assert.equal(h.saves(),saves+1,'confirmed duplicate does not need another save');
  h.conflict();
  const second=await h.request('/api/surveys/submit',response('f'.repeat(32)));
  assert.equal(second.status,200);
  assert.equal(h.reads(),reads+1,'reload on an optimistic revision conflict');
  assert.equal(h.state()._surveys.responses.length,2);
  assert(h.state().apps.some(a=>a.id==='concurrent'));
});
