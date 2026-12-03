import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {createServer} from './server.mjs';
import {mergeStorageChanges} from './sheets-store.mjs';
import {surveySummary, SURVEY_QUESTIONS,prepareSurveySms} from './surveys.mjs';

const seed = () => ({revision:1, courses:[
  {id:'weekend-b', title:'[주말 B과정] Gemini Notebook', date:'2026-12-12', capacity:37, instructorId:'teacher'},
  {id:'other', title:'다른 과정', date:'2026-11-21', capacity:30}
], apps:[{id:'a1',courseId:'weekend-b',status:'승인'}], instructors:[{id:'teacher',name:'검증 강사',company:'검증 연구소'}]});

async function harness(t, initial = seed(), smsMode = 'success') {
  let state = initial, failAfterSave = false, conflict = false, saves = 0, reads = 0, heldRead = null,failSave=false;
  const smsCalls=[],uploads=[];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hrd-survey-'));
  const env = {GOOGLE_SHEETS_WEB_APP_URL:'https://script.google.com/macros/s/test/exec',
    GOOGLE_SHEETS_SHARED_SECRET:'test-only-survey-signing-secret-1234567890',
    SOLAPI_API_KEY:'mock-key',SOLAPI_API_SECRET:'mock-secret',SOLAPI_FROM:'0212345678'};
  const fetcher = async (_url, options) => {
    if(_url==='https://api.solapi.com/storage/v1/files'){
      uploads.push(JSON.parse(options.body));
      assert.match(options.headers.Authorization,/^HMAC-SHA256 /);
      if(smsMode==='uploadFail')return Response.json({error:'mock upload failure'},{status:400});
      return Response.json({fileId:'mock-qr-file'});
    }
    if(_url==='https://api.solapi.com/messages/v4/send-many/detail'){
      const request=JSON.parse(options.body);smsCalls.push(request);
      if(smsMode==='unknown')throw Error('mock disconnected after delivery request');
      const failed=smsMode==='partial'?1:0;
      return Response.json({groupInfo:{groupId:'mock-survey-group',count:{registeredSuccess:request.messages.length-failed,registeredFailed:failed}},
        failedMessageList:failed?[{to:request.messages[0].to,statusMessage:'mock failed'}]:[]});
    }
    const envelope=JSON.parse(options.body);
    const {action,payload}=JSON.parse(Buffer.from(envelope.body,'base64').toString());
    if(action==='admin'){reads++;const snapshot=structuredClone(state);if(heldRead){const gate=heldRead;heldRead=null;gate.started();await gate.waiting;}return Response.json({ok:true,data:snapshot});}
    if(action==='public')return Response.json({ok:true,data:{courses:state.courses,instructors:[],counts:{}}});
    assert.equal(action,'save');
    saves++;
    if(failSave){failSave=false;return Response.json({ok:false,status:503,error:'mock Sheets save unavailable'});}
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
  const request=(route,body,cookie,headers={})=>fetch(base+route,{method:body?'POST':'GET',
    headers:{...(body?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});
  const login=async()=>{
    let response=await request('/api/admin/setup',{password:'survey-test-password'});
    if(response.status===409)response=await request('/api/admin/login',{password:'survey-test-password'});
    return response.headers.get('set-cookie').split(';')[0];
  };
  return {request,login,state:()=>state,smsCalls,uploads,saves:()=>saves,reads:()=>reads,disconnect(){failAfterSave=true;},conflict(){conflict=true;},
    failSave(){failSave=true;},holdRead(){let release,started;const arrived=new Promise(resolve=>started=resolve),waiting=new Promise(resolve=>release=resolve);heldRead={started,waiting};return {arrived,release};},
    async restart(){await new Promise(resolve=>server.close(resolve));base=await start();}};
}
const response=(id='a'.repeat(32))=>({courseId:'weekend-b',responseId:id,version:1,
  ratings:[5,4,3,2,1,5,4,5,3],application:'보고서 작성',improvement:'실습 시간 확대'});

test('공개 설문은 문항만 제공하고 관리자 결과는 인증하며 9문항과 범위를 검증한다',async t=>{
  const h=await harness(t);
  const formResponse=await h.request('/api/surveys/form?course=weekend-b');
  assert.equal(formResponse.headers.get('Server-Timing'),'storage-mode;desc="standard"');
  const form=await formResponse.json();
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

const smsState=()=>{
 const state=seed();
 state.apps=[
  {id:'r1',courseId:'weekend-b',name:'모의1',employeeId:'T1',status:'승인',phone:'010-1234-5678'},
  {id:'r2',courseId:'weekend-b',name:'모의2',employeeId:'T2',status:'신청완료',phone:'01012345678'},
  {id:'r3',courseId:'other',name:'다른과정',employeeId:'T3',status:'승인',phone:'01087654321'},
  {id:'r4',courseId:'weekend-b',name:'취소자',employeeId:'T4',status:'취소',phone:'01011112222'},
  {id:'r5',courseId:'weekend-b',name:'번호오류',employeeId:'T5',status:'승인',phone:'123'},
  {id:'r6',courseId:'weekend-b',name:'취소신청자',employeeId:'T6',status:'승인',phone:'01011113333',cancellationRequest:{state:'pending'}},
  {id:'r7',courseId:'weekend-b',name:'추가대상',employeeId:'T7',status:'승인',phone:'01022223333'}
 ];return state;
};
const smsInput=()=>({courseId:'weekend-b',applicationIds:['r1','r2'],note:'교육 종료 후 응답해 주세요.'});
const jpeg='data:image/jpeg;base64,'+Buffer.from([255,216,255,217]).toString('base64');

test('과정별 문자 대상은 관리자만 조회하며 취소·번호 오류와 다른 과정의 선택을 서버에서 차단한다',async t=>{
 const h=await harness(t,smsState());
 assert.equal((await h.request('/api/surveys/admin/recipients?course=weekend-b')).status,401);
 assert.equal((await h.request('/api/sms/survey',smsInput(),null,{'Idempotency-Key':'survey-test-00001'})).status,401);
 const cookie=await h.login();
 const list=await (await h.request('/api/surveys/admin/recipients?course=weekend-b',null,cookie)).json();
 assert(!list.recipients.some(a=>a.id==='r3'));
 for(const id of ['r4','r5','r6'])assert.equal(list.recipients.find(a=>a.id===id).eligible,false);
 for(const id of ['r3','r4','r5','r6']){
  assert.equal((await h.request('/api/sms/survey',{...smsInput(),applicationIds:[id]},cookie,{'Idempotency-Key':'survey-invalid-00001'})).status,409);
 }
 assert.equal(h.smsCalls.length,0);
 assert.throws(()=>prepareSurveySms(smsState(),{...smsInput(),image:'https://external.invalid/picture'},'https://test.invalid'));
 assert.throws(()=>prepareSurveySms(smsState(),{...smsInput(),image:'data:image/jpeg;base64,'+Buffer.alloc(210000,255).toString('base64')},'https://test.invalid'));
});

test('선택 교육생의 QR MMS는 이미지 한 번 업로드·중복 번호 제외·동일 요청 중복 발송 방지',async t=>{
 const h=await harness(t,smsState()),cookie=await h.login(),input={...smsInput(),image:jpeg};
 const headers={'Idempotency-Key':'survey-qr-send-00001'};
 const result=await (await h.request('/api/sms/survey',input,cookie,headers)).json();
 assert.equal(result.accepted,1);assert.equal(result.failed,0);
 assert.equal(h.uploads.length,1);assert.equal(h.uploads[0].type,'MMS');
 assert.equal(h.smsCalls.length,1);
 assert.equal(h.smsCalls[0].messages.length,1);
 assert.equal(h.smsCalls[0].messages[0].imageId,'mock-qr-file');
 assert(h.smsCalls[0].messages[0].text.includes('/survey?course=weekend-b'));
 assert(h.smsCalls[0].messages[0].text.includes(input.note));
 assert.equal((await h.request('/api/sms/survey',input,cookie,headers)).status,200);
 assert.equal(h.smsCalls.length,1);assert.equal(h.uploads.length,1);
 assert.equal((await h.request('/api/sms/survey',{...input,note:'변경된 내용'},cookie,headers)).status,409);
});

test('설문 주소 문자 발송과 부분 실패 및 이미지 업로드 실패·접수 불명확 상태를 구분한다',async t=>{
 const partial=await harness(t,smsState(),'partial'),cookie=await partial.login();
 const reply=await (await partial.request('/api/sms/survey',{...smsInput(),applicationIds:['r1','r7']},cookie,{'Idempotency-Key':'survey-link-partial-001'})).json();
 assert.equal(reply.accepted,1);assert.equal(reply.failed,1);assert.equal(reply.failures.length,1);
 assert.equal(partial.uploads.length,0);assert(!partial.smsCalls[0].messages[0].imageId);
 const upload=await harness(t,smsState(),'uploadFail'),uploadCookie=await upload.login();
 const failure=await upload.request('/api/sms/survey',{...smsInput(),image:jpeg},uploadCookie,{'Idempotency-Key':'survey-upload-fail-001'});
 assert.equal(failure.status,502);assert.equal(upload.smsCalls.length,0);
 assert.equal((await failure.json()).uncertain,undefined);
 const unknown=await harness(t,smsState(),'unknown'),unknownCookie=await unknown.login(),headers={'Idempotency-Key':'survey-unknown-send-01'};
 assert.equal((await (await unknown.request('/api/sms/survey',smsInput(),unknownCookie,headers)).json()).uncertain,true);
 assert.equal((await unknown.request('/api/sms/survey',smsInput(),unknownCookie,headers)).status,409);
 assert.equal(unknown.smsCalls.length,1);
});

test('문자 선택 화면은 현재 상태의 체크 대상만 전송하고 과정 변경 시 선택을 초기화한다',async()=>{
 const nodes=new Map();
 const node=id=>{
  if(!nodes.has(id))nodes.set(id,{value:'',checked:false,disabled:false,textContent:'',dataset:{},children:[],setAttribute(name,value){this[name]=value;},
   set innerHTML(value){this.html=value;this.children=Array.from(value.matchAll(/data-survey-recipient="([^"]+)"([^>]*)>/g),m=>({dataset:{surveyRecipient:m[1]},checked:m[2].includes('checked'),disabled:m[2].includes('disabled')}));},
   get innerHTML(){return this.html||'';},querySelectorAll(selector){if(selector==='[data-delete-survey-contact]'){this.deleteButtons ||= [];const ids=Array.from((this.html||'').matchAll(/data-delete-survey-contact="([^"]+)"/g),m=>m[1]);this.deleteButtons=ids.map(id=>this.deleteButtons.find(b=>b.dataset.deleteSurveyContact===id)||{dataset:{deleteSurveyContact:id},disabled:false});return this.deleteButtons;}return this.children;}});
  return nodes.get(id);
 };
 let sent=null,resolveRead,rosterReads=0,contactFailure=false,smsUncertain=false,nextId=0;
 const sentRequests=[];
 const loaded=new Promise(resolve=>{resolveRead=resolve;});
 const metadata={open:true,message:'설문 주소',recipients:[
  {id:'one',name:'모의1',employeeId:'T1',company:'회사',department:'부서',phone:'01012345678',status:'승인',eligible:true},
  {id:'two',name:'모의2',employeeId:'T2',company:'회사',department:'부서',phone:'01087654321',status:'신청완료',eligible:true}
 ]};
 const context={document:{getElementById:node},location:{search:'?admin=1'},URLSearchParams,AbortController,TextEncoder,setTimeout,clearTimeout,confirm:()=>true,
  crypto:{randomUUID:()=> 'survey-browser-test-'+(++nextId)},fetch:async(url,options)=>{
   if(url.includes('admin/contacts/delete')){const data=JSON.parse(options.body);if(contactFailure)return Response.json({error:'모의 삭제 실패'},{status:503});metadata.recipients=metadata.recipients.filter(a=>a.id!==data.contactId);return Response.json({ok:true,deleted:true,roster:metadata});}
   if(url.includes('admin/contacts')){if(contactFailure)return Response.json({error:'모의 저장 실패'},{status:503});const data=JSON.parse(options.body);const contact={...data,id:'manual-ui-test',status:'직접추가',eligible:true};metadata.recipients.push(contact);return Response.json({ok:true,contact,roster:metadata});}
   if(url.includes('admin/recipients')){rosterReads++;resolveRead();return Response.json(metadata);}
   sent={url,options,body:JSON.parse(options.body)};sentRequests.push(sent);
   if(smsUncertain)throw new TypeError('모의 발송 통신 단절');
   return Response.json({accepted:1,failed:0,groupId:'mock-ui'});
  }};
 let source=fs.readFileSync(new URL('./survey-app.js',import.meta.url),'utf8');
 source=source.replace('(admin?dashboard():learner()).catch(error=>{','globalThis.smsUi={installSurveySms};return;(admin?dashboard():learner()).catch(error=>{');
 vm.createContext(context);vm.runInContext(source,context);
 node('surveySmsFilter').value='승인';node('surveySmsImage').checked=true;
 const select={value:'weekend-b',disabled:false};
 const reset=context.smsUi.installSurveySms(select,()=>jpeg);
 node('openSurveySms').onclick();node('surveySms').ontoggle();assert.equal(node('surveySmsPanel').hidden,false);assert.equal(node('openSurveySms')['aria-expanded'],'true');await loaded;
 await new Promise(resolve=>setTimeout(resolve,0));
 node('surveySmsSelectAll').checked=true;node('surveySmsSelectAll').onchange();
 node('surveySmsBody').value='직접 수정한 안내문\nhttps://portal.test/survey?course=weekend-b';
 node('surveySmsBody').oninput();
 assert.equal(node('surveySmsPreview').textContent,node('surveySmsBody').value);
 await node('sendSurveySms').onclick();
 assert.equal(sent.body.text,node('surveySmsBody').value);
 assert.equal(sent.url,'/api/sms/survey');
 assert.deepEqual(sent.body.applicationIds,['one']);
 assert.equal(sent.body.image,jpeg);
 assert.equal(node('sendSurveySms').disabled,true);
 assert.equal(node('manualSurveyName').disabled,false,'발송 후 바로 추가 작성할 수 있다');
 assert.equal(node('saveManualSurveyRecipient').disabled,false);
 assert.equal(node('surveySmsBody').disabled,false);
 assert.equal(node('surveySmsFilter').disabled,false);
 assert(node('surveySmsSelection').textContent.includes('선택 0명'));
 assert(node('surveySmsStatus').textContent.includes('접수 성공 1건'));
 assert.equal(node('surveySmsRows').children[0].checked,false);
 assert.equal(node('surveySmsRows').children[0].disabled,false);
 ['Name','Company','Department','Phone'].forEach((key,i)=>node('manualSurvey'+key).value=['추가 교육생','회사','부서','01055556666'][i]);
 contactFailure=true;
 await node('manualSurveyRecipientForm').onsubmit({preventDefault(){}});
 assert.equal(node('manualSurveyName').value,'추가 교육생');
 assert.equal(node('manualSurveyRecipientStatus').textContent,'모의 저장 실패');
 assert.equal(node('saveManualSurveyRecipient').disabled,false);
 contactFailure=false;
 const readsBeforeSave=rosterReads;
 await node('manualSurveyRecipientForm').onsubmit({preventDefault(){}});
 assert.equal(rosterReads,readsBeforeSave,'저장 성공 뒤 전체 명단을 재조회하지 않는다');
 assert.equal(node('surveySmsFilter').value,'직접추가');
 assert(node('surveySmsRows').innerHTML.includes('추가 교육생'));
 assert.equal(node('manualSurveyName').value,'');
 assert(node('manualSurveyRecipientStatus').textContent.includes('저장했습니다'));
 assert.equal(node('sendSurveySms').disabled,true);
 node('surveySmsSelectAll').checked=true;node('surveySmsSelectAll').onchange();
 smsUncertain=true;
 await node('sendSurveySms').onclick();
 assert.equal(node('manualSurveyName').disabled,true,'접수 불명확 시 같은 요청을 보존한다');
 assert.equal(node('sendSurveySms').disabled,false);
 const retryRequest=sentRequests.at(-1);
 smsUncertain=false;
 await node('sendSurveySms').onclick();
 assert.equal(sentRequests.at(-1).options.headers['Idempotency-Key'],retryRequest.options.headers['Idempotency-Key']);
 assert.deepEqual(sentRequests.at(-1).body.applicationIds,['manual-ui-test']);
 assert.notEqual(sentRequests.at(-1).options.headers['Idempotency-Key'],sentRequests[0].options.headers['Idempotency-Key']);
 assert.equal(node('manualSurveyName').disabled,false);
 assert.equal(node('sendSurveySms').disabled,true);
 assert(node('surveySmsSelection').textContent.includes('선택 0명'));
 const sendCount=sentRequests.length;
 await node('sendSurveySms').onclick();
 assert.equal(sentRequests.length,sendCount,'완료 후 재클릭해도 이전 대상을 자동 재발송하지 않는다');
 const deletion=node('surveySmsRows').querySelectorAll('[data-delete-survey-contact]')[0];
 assert(deletion,'직접추가 명단에만 삭제 버튼이 표시된다');
 contactFailure=true;await deletion.onclick();assert(node('surveySmsRows').innerHTML.includes('추가 교육생'));assert.equal(node('surveySmsStatus').textContent,'모의 삭제 실패');
 contactFailure=false;
 node('surveySmsSelectAll').checked=true;node('surveySmsSelectAll').onchange();
 const readsBeforeDelete=rosterReads;
 await node('surveySmsRows').querySelectorAll('[data-delete-survey-contact]')[0].onclick();
 assert(!node('surveySmsRows').innerHTML.includes('추가 교육생'));assert.equal(rosterReads,readsBeforeDelete);assert.equal(node('sendSurveySms').disabled,true);assert.equal(node('saveManualSurveyRecipient').disabled,false);
 select.value='another';reset();
 assert(node('surveySmsSelection').textContent.includes('선택 0명'));
 await new Promise(resolve=>setTimeout(resolve,0));
});

test('수정한 문자 본문은 자동 문구 추가 없이 그대로 발송되고 빈 내용·길이 초과는 차단한다',async t=>{
 const h=await harness(t,smsState()),cookie=await h.login();
 const text='[교육 설문] 직접 작성한 안내입니다.\nhttps://portal.test/survey?course=weekend-b';
 const result=await h.request('/api/sms/survey',{...smsInput(),text},cookie,{'Idempotency-Key':'survey-edit-body-0001'});
 assert.equal(result.status,200);
 assert.equal(h.smsCalls[0].messages[0].text,text);
 assert.throws(()=>prepareSurveySms(smsState(),{...smsInput(),text:'   '},'https://portal.test'));
 assert.throws(()=>prepareSurveySms(smsState(),{...smsInput(),text:'가'.repeat(700)},'https://portal.test'));
});

test('별도 발송 명단은 인증·번호 검증 후 과정별 저장되고 재시도·재시작에도 중복 없이 유지된다',async t=>{
 const h=await harness(t,smsState()),cookie=await h.login();
 const contact={courseId:'weekend-b',requestId:'manual-test-contact-0001',name:'추가 교육생',company:'모의 회사',department:'교육팀',phone:'010-5555-6666'};
 assert.equal((await h.request('/api/surveys/admin/contacts',contact)).status,401);
 assert.equal((await h.request('/api/surveys/admin/contacts',{...contact,phone:'bad'},cookie)).status,400);
 const apps=structuredClone(h.state().apps);
 h.conflict();h.disconnect();
 const first=await h.request('/api/surveys/admin/contacts',contact,cookie);
 assert.equal(first.status,200);const saved=await first.json();
 assert.equal(saved.contact.phone,'01055556666');
 assert.equal(h.state()._surveys.contacts.length,1);
 assert.deepEqual(h.state().apps.filter(a=>a.id!=='concurrent'),apps);
 for(const requestId of [contact.requestId,'manual-test-contact-0002']){
  const repeat=await h.request('/api/surveys/admin/contacts',{...contact,requestId},cookie);
  assert.equal(repeat.status,200);assert.equal((await repeat.json()).duplicate,true);
 }
 assert.equal((await h.request('/api/surveys/admin/contacts',{...contact,name:'다른 사람'},cookie)).status,409);
 assert.equal(h.state()._surveys.contacts.length,1);
 await h.restart();const nextCookie=await h.login();
 const roster=await (await h.request('/api/surveys/admin/recipients?course=weekend-b',null,nextCookie)).json();
 const person=roster.recipients.find(a=>a.id===saved.contact.id);
 assert.equal(person.status,'직접추가');assert.equal(person.eligible,true);
 const other=await (await h.request('/api/surveys/admin/recipients?course=other',null,nextCookie)).json();
 assert(!other.recipients.some(a=>a.id===person.id));
 const publicForm=await (await h.request('/api/surveys/form?course=weekend-b')).text();
 assert(!publicForm.includes(contact.name));assert(!publicForm.includes('01055556666'));
 const prepared=prepareSurveySms(h.state(),{courseId:'weekend-b',applicationIds:[person.id]},'https://portal.test');
 assert.equal(prepared.messages[0].to,'01055556666');
 assert.throws(()=>prepareSurveySms(h.state(),{courseId:'other',applicationIds:[person.id]},'https://portal.test'));
 const send=await h.request('/api/sms/survey',{courseId:'weekend-b',applicationIds:[person.id]},nextCookie,{'Idempotency-Key':'manual-contact-sms-test-001'});
 assert.equal(send.status,200);assert.equal(h.smsCalls.length,1);assert.equal(h.smsCalls[0].messages[0].to,'01055556666');
});


test('명단 저장은 추가 조회 없이 시트 쓰기 한 번으로 현재 과정의 최신 목록을 반환한다',async t=>{
 const h=await harness(t,smsState()),cookie=await h.login();
 await h.request('/api/surveys/admin/recipients?course=weekend-b',null,cookie);
 const reads=h.reads(),saves=h.saves();
 const contact={courseId:'weekend-b',requestId:'save-speed-test-0001',name:'속도 검증',company:'모의회사',department:'모의부서',phone:'01011112222'};
 const response=await h.request('/api/surveys/admin/contacts',contact,cookie);
 assert.equal(response.status,200);assert.match(response.headers.get('Server-Timing'),/^contact-save;dur=/);
 const data=await response.json();
 assert.equal(h.reads(),reads,'정상 저장 시 구글 시트를 추가 조회하지 않는다');
 assert.equal(h.saves(),saves+1);
 assert(data.roster.recipients.some(a=>a.id===data.contact.id&&a.phone==='01011112222'&&a.eligible));
 assert.equal(data.roster.course.id,contact.courseId);assert.equal(data.roster.open,true);
 assert(!data.roster.recipients.some(a=>a.id==='r3'));
 const retry=await (await h.request('/api/surveys/admin/contacts',contact,cookie)).json();
 assert.equal(retry.duplicate,true);assert.equal(h.saves(),saves+1);
 assert.equal(retry.roster.recipients.filter(a=>a.id===data.contact.id).length,1);
});


test('설문·추가명단 동시 저장을 한 번에 기록하고 직후 조회는 저장된 결과를 재사용한다',async t=>{
 const h=await harness(t,smsState()),cookie=await h.login();
 await h.request('/api/surveys/form?course=weekend-b');
 const before=h.saves(),reads=h.reads();
 const jobs=Array.from({length:4},(_,i)=>h.request('/api/surveys/submit',response((i+10).toString(16).padStart(32,'0'))));
 for(let i=0;i<2;i++)jobs.push(h.request('/api/surveys/admin/contacts',{courseId:'weekend-b',requestId:'mixed-save-test-000'+i,name:'동시 저장'+i,company:'모의회사',department:'교육팀',phone:'0101111222'+i},cookie));
 const results=await Promise.all(jobs);assert(results.every(r=>r.status===200));
 assert.equal(h.state()._surveys.responses.length,4);assert.equal(h.state()._surveys.contacts.length,2);
 assert.equal(h.saves()-before,1,'6건을 전체 저장 1회로 기록한다');
 const summary=await (await h.request('/api/surveys/admin/results?course=weekend-b',null,cookie)).json();
 const roster=await (await h.request('/api/surveys/admin/recipients?course=weekend-b',null,cookie)).json();
 assert.equal(summary.count,4);assert.equal(roster.recipients.filter(a=>a.status==='직접추가').length,2);
 assert.equal(h.reads(),reads,'저장 직후 새 화면을 위한 시트 재조회가 없다');
});

test('저장 전에 시작한 느린 조회가 저장 완료 후 최신 집계와 명단을 덮어쓰지 않는다',async t=>{
 const h=await harness(t,smsState()),cookie=await h.login();
 const gate=h.holdRead();
 const reading=h.request('/api/surveys/admin/results?course=weekend-b',null,cookie);
 await gate.arrived;
 try{assert.equal((await h.request('/api/surveys/submit',response())).status,200);}finally{gate.release();}
 const summary=await (await reading).json();assert.equal(summary.count,1);
 const latest=await (await h.request('/api/surveys/admin/results?course=weekend-b',null,cookie)).json();assert.equal(latest.count,1);
});

test('묶음 시트 저장 실패 시 설문·명단 모두 성공으로 처리하지 않으며 같은 요청으로 재시도한다',async t=>{
 const h=await harness(t,smsState()),cookie=await h.login();
 await h.request('/api/surveys/form?course=weekend-b');
 const contact={courseId:'weekend-b',requestId:'failed-batch-test-001',name:'모의',company:'회사',department:'부서',phone:'01033334444'};
 h.failSave();
 const results=await Promise.all([h.request('/api/surveys/submit',response()),h.request('/api/surveys/admin/contacts',contact,cookie)]);
 assert(results.every(r=>r.status===503));assert.equal(h.state()._surveys?.responses?.length||0,0);assert.equal(h.state()._surveys?.contacts?.length||0,0);
 const retried=await Promise.all([h.request('/api/surveys/submit',response()),h.request('/api/surveys/admin/contacts',contact,cookie)]);
 assert(retried.every(r=>r.status===200));assert.equal(h.state()._surveys.responses.length,1);assert.equal(h.state()._surveys.contacts.length,1);
});

const designedForm=()=>({title:'리더십 반응 평가',intro:'팀 운영과 코칭에 대한 의견을 부탁드립니다.',teacherPrompt:'사례를 이해하기 쉽게 설명했다.',questions:['교육에 만족한다.','강의 설명이 명확했다.','업무에 활용할 수 있다.'],textQuestions:['가장 유익한 내용은 무엇입니까?'],overallIndex:0,teacherIndex:1,applicabilityIndex:2});
const multiTeacherState=()=>{const state=smsState();state.instructors.push({id:'teacher2',name:'두번째 강사',company:'교육회사'});state.courses[0].instructorIds=['teacher','teacher2'];return state;};
const ratingsFor=(form,score=5)=>({courseId:'weekend-b',responseId:'a'.repeat(32),version:form.version,epoch:form.epoch||0,ratings:form.questions.map(()=>score),teacherRatings:(form.teachers||[]).map((t,i)=>({instructorId:t.id,score:i?3:5})),application:'적용 계획',improvement:''});

test('과정별 설문은 독립적으로 수정하고 버전별 문항·응답·강사 점수를 분리한다',async t=>{
 const h=await harness(t,multiTeacherState()),cookie=await h.login();
 const old=await (await h.request('/api/surveys/form?course=weekend-b')).json();
 assert.deepEqual(old.teachers.map(t=>t.name),['검증 강사','두번째 강사']);
 assert.equal((await h.request('/api/surveys/submit',ratingsFor(old))).status,200);
 assert.equal((await h.request('/api/surveys/admin/design',{courseId:'weekend-b',baseVersion:1,form:designedForm()})).status,401);
 const saved=await (await h.request('/api/surveys/admin/design',{courseId:'weekend-b',baseVersion:1,form:designedForm()},cookie)).json();
 assert.equal(saved.form.version,2);assert.equal(saved.form.teachers.length,2);
 const current=await (await h.request('/api/surveys/form?course=weekend-b')).json();
 assert.equal(current.title,'리더십 반응 평가');assert.equal(current.questions.length,3);
 assert.equal((await h.request('/api/surveys/submit',ratingsFor(old))).status,409);
 const wrong={...ratingsFor(current),teacherRatings:[{instructorId:'teacher',score:5}]};
 assert.equal((await h.request('/api/surveys/submit',wrong)).status,400);
 assert.equal((await h.request('/api/surveys/submit',ratingsFor(current,4))).status,200);
 const summary=await (await h.request('/api/surveys/admin/results?course=weekend-b',null,cookie)).json();
 assert.equal(summary.count,1);assert.equal(summary.overall,4);assert.equal(summary.questions.length,3);assert.equal(summary.teacherResults[1].average,3);
 const previous=await (await h.request('/api/surveys/admin/results?course=weekend-b&version=1',null,cookie)).json();
 assert.equal(previous.count,1);assert.equal(previous.questions.length,9);assert.equal(previous.overall,5);assert.equal(summary.totalCount,2);
 const other=await (await h.request('/api/surveys/form?course=other')).json();assert.equal(other.version,1);assert.equal(other.questions.length,9);
 const refs=await (await h.request('/api/surveys/admin/references',null,cookie)).json();
 assert.equal(refs.references.find(r=>r.instructorId==='teacher2').teacherScore,3);assert.equal(refs.references.find(r=>r.instructorId==='teacher2').surveyVersion,2);
 const changed=designedForm();changed.title='다른 담당자의 변경';assert.equal((await h.request('/api/surveys/admin/design',{courseId:'weekend-b',baseVersion:1,form:changed},cookie)).status,409);
 await h.restart();const nextCookie=await h.login();assert.equal((await (await h.request('/api/surveys/admin/results?course=weekend-b',null,nextCookie)).json()).teacherResults[1].average,3);
});

test('관리자 시뮬레이션은 접수 종료 중에도 반복 가능하며 실제 데이터·집계에 저장하지 않는다',async t=>{
 const h=await harness(t,multiTeacherState()),cookie=await h.login();
 await h.request('/api/surveys/admin/config',{courseId:'weekend-b',open:false},cookie);
 assert.equal((await h.request('/api/surveys/admin/preview?course=weekend-b')).status,401);
 const form=await (await h.request('/api/surveys/admin/preview?course=weekend-b',null,cookie)).json();
 assert.equal(form.simulation,true);assert.equal(form.open,true);
 const before=h.saves(),payload=ratingsFor(form);
 assert.equal((await h.request('/api/surveys/admin/simulate',payload)).status,401);
 for(let i=0;i<3;i++){const simulated=await h.request('/api/surveys/admin/simulate',payload,cookie);assert.equal(simulated.status,200);assert.equal((await simulated.json()).simulation,true);}
 assert.equal(h.saves(),before);assert.equal(h.state()._surveys.responses.length,0);
 assert.equal((await h.request('/api/surveys/submit',payload)).status,409);
});

test('응답 리셋은 선택 과정만 삭제하며 같은 기기의 재참여와 재시도 안전성을 보장한다',async t=>{
 const initial=smsState();initial._surveys={configs:[{courseId:'other',open:true}],responses:[],contacts:[{id:'manual-kept',courseId:'weekend-b',name:'보존 명단',company:'회사',department:'부서',phone:'01011112222'}]};
 const h=await harness(t,initial),cookie=await h.login();
 assert.equal((await h.request('/api/surveys/submit',response())).status,200);
 assert.equal((await h.request('/api/surveys/submit',{...response('b'.repeat(32)),courseId:'other'})).status,200);
 const beforeApps=structuredClone(h.state().apps),beforeTeachers=structuredClone(h.state().instructors);
 const input={courseId:'weekend-b',confirmTitle:initial.courses[0].title,expectedEpoch:0,expectedTotal:1,requestId:'reset-request-test-0001'};
 assert.equal((await h.request('/api/surveys/admin/reset',input)).status,401);
 assert.equal((await h.request('/api/surveys/admin/reset',{...input,expectedTotal:2},cookie)).status,409);
 h.disconnect();const reset=await h.request('/api/surveys/admin/reset',input,cookie);assert.equal(reset.status,200);assert.equal((await reset.json()).epoch,1);
 assert.equal(h.state()._surveys.responses.length,1);assert.equal(h.state()._surveys.responses[0].courseId,'other');
 assert.deepEqual(h.state().apps,beforeApps);assert.deepEqual(h.state().instructors,beforeTeachers);assert.equal(h.state()._surveys.contacts.length,1);
 assert.equal((await h.request('/api/surveys/submit',response())).status,409);
 const form=await (await h.request('/api/surveys/form?course=weekend-b')).json();assert.equal(form.epoch,1);
 assert.equal((await h.request('/api/surveys/submit',{...response(),epoch:1})).status,200);
 assert.equal((await h.request('/api/surveys/admin/reset',input,cookie)).status,200,'같은 리셋 요청의 재시도가 새 응답을 지우지 않는다');
 assert.equal(h.state()._surveys.responses.length,2);
 await h.request('/api/surveys/admin/config',{courseId:'weekend-b',open:false},cookie);
 await h.request('/api/surveys/admin/config',{courseId:'weekend-b',open:true},cookie);
 assert.equal((await (await h.request('/api/surveys/form?course=weekend-b')).json()).epoch,1);
});

test('설문 문항 수·분석 지표·투입 강사 위조 입력을 검증한다',async t=>{
 const h=await harness(t,multiTeacherState()),cookie=await h.login();
 for(const form of [{...designedForm(),questions:[]},{...designedForm(),teacherIndex:9},{...designedForm(),textQuestions:['a','b','c']}])assert.equal((await h.request('/api/surveys/admin/design',{courseId:'weekend-b',baseVersion:1,form},cookie)).status,400);
 const current=await (await h.request('/api/surveys/form?course=weekend-b')).json();
 for(const teacherRatings of [[],[{instructorId:'teacher',score:5},{instructorId:'unknown',score:4}],[{instructorId:'teacher',score:5},{instructorId:'teacher',score:4}]])assert.equal((await h.request('/api/surveys/submit',{...ratingsFor(current),teacherRatings})).status,400);
 assert.equal(h.state()._surveys?.responses?.length||0,0);
});

function learnerUi(data,search,stored=new Map()){
 const nodes=new Map(),requests=[];
 const node=id=>{if(!nodes.has(id))nodes.set(id,{innerHTML:'',textContent:'',value:'',disabled:false,setAttribute(){},removeAttribute(){},querySelectorAll(){return []},addEventListener(){},reportValidity(){return true}});return nodes.get(id);};
 const context={document:{getElementById:node},location:{search},URLSearchParams,AbortController,Uint8Array,TextEncoder,setTimeout,clearTimeout,setInterval,clearInterval,
  localStorage:{getItem:key=>stored.get(key)||null,setItem:(key,value)=>stored.set(key,value)},crypto:{getRandomValues:bytes=>bytes.fill(7)},
  FormData:function(){return [...data.questions.map((_,i)=>['q'+i,'5']),...(data.teachers||[]).map((_,i)=>['teacher'+i,i?'3':'5']),['application','검증'],['improvement','']];},
  fetch:async(url,options={})=>{requests.push({url,...options});return Response.json(options.method==='POST'?{ok:true,simulation:true}:data);}};
 let source=fs.readFileSync(new URL('./survey-app.js',import.meta.url),'utf8').replace('(admin?dashboard():learner()).catch(error=>{','globalThis.surveyUi={learner};return;(admin?dashboard():learner()).catch(error=>{');
 vm.createContext(context);vm.runInContext(source,context);return {node,requests,context,stored};
}

test('모바일 관리자 미리보기는 모든 강사 이름을 표시하고 동일 기기에서 반복하며 완료 기록을 남기지 않는다',async()=>{
 const data={...designedForm(),version:2,epoch:0,open:true,course:{title:'과정',date:'2026-12-12',instructor:'첫 강사 · 둘째 강사'},teachers:[{id:'t1',name:'첫 강사'},{id:'t2',name:'둘째 강사'}]};
 const stored=new Map([['hrd-survey-v1-weekend-b-v2-e0-done','1']]);
 const h=learnerUi(data,'?preview=1&course=weekend-b',stored);
 await h.context.surveyUi.learner();assert(h.node('surveyApp').innerHTML.includes('첫 강사'));assert(h.node('surveyApp').innerHTML.includes('둘째 강사'));
 for(let i=0;i<3;i++){
  await h.node('responseForm').onsubmit({preventDefault(){}});
  assert(h.node('surveyApp').innerHTML.includes('시뮬레이션을 완료했습니다'));
  const payload=JSON.parse(h.requests.at(-1).body);assert.equal(payload.teacherRatings.length,2);assert.equal(payload.teacherRatings[1].score,3);
  if(i<2)await h.node('repeatSimulation').onclick();
 }
 assert.equal(h.requests.filter(r=>r.url==='/api/surveys/admin/simulate').length,3);
 assert.equal(h.requests.filter(r=>r.url==='/api/surveys/submit').length,0);
 assert.equal(stored.get('hrd-survey-v1-weekend-b-v2-e0-done'),'1');
});

test('리셋 후 모바일 완료 표시는 새 응답 회차에서 해제되며 새 버전은 독립적으로 응답한다',async()=>{
 const data={...designedForm(),version:1,epoch:0,open:true,course:{title:'과정',date:'2026-12-12',instructor:'강사'},teachers:[]};
 const stored=new Map([['hrd-survey-v1-weekend-b-done','1']]);
 const before=learnerUi(data,'?course=weekend-b',stored);await before.context.surveyUi.learner();assert(before.node('surveyApp').innerHTML.includes('응답이 저장되었습니다'));
 const after=learnerUi({...data,epoch:1},'?course=weekend-b',stored);await after.context.surveyUi.learner();assert(after.node('surveyApp').innerHTML.includes('id="responseForm"'));
 const version=learnerUi({...data,version:2},'?course=weekend-b',stored);await version.context.surveyUi.learner();assert(version.node('surveyApp').innerHTML.includes('id="responseForm"'));
});

test('추가 강사 연결은 등록된 강사만 허용하고 명단과 기존 응답을 보존한다',()=>{
 const state=multiTeacherState(),old=state.courses[0];
 const next=mergeStorageChanges(state,[{collection:'courses',id:old.id,before:old,after:{id:old.id,instructorIds:['teacher','teacher2']}}]);
 assert.deepEqual(next.courses[0].instructorIds,['teacher','teacher2']);assert.deepEqual(next.apps,state.apps);
 assert.throws(()=>mergeStorageChanges(state,[{collection:'courses',id:old.id,before:old,after:{id:old.id,instructorIds:['unknown']}}]));
});

test('설문 편집 화면은 선택 과정의 제목·문항·강사 구성을 불러와 별도 버전으로 저장한다',async()=>{
 const nodes=new Map(),node=id=>{if(!nodes.has(id))nodes.set(id,{value:'',innerHTML:'',textContent:'',disabled:false,open:false});return nodes.get(id);};
 let saved,onSaved=0;
 const context={document:{getElementById:node},location:{search:'?admin=1'},URLSearchParams,AbortController,setTimeout,clearTimeout,fetch:async(url,options={})=>{
  if(options.method==='POST'){saved=JSON.parse(options.body);return Response.json({ok:true,form:{...saved.form,version:2,teachers:[{id:'teacher',name:'검증 강사'}]}});}
  return Response.json({form:{...designedForm(),version:1},assignedTeachers:[{id:'teacher',name:'검증 강사'}]});
 }};
 const source=fs.readFileSync(new URL('./survey-app.js',import.meta.url),'utf8').replace('(admin?dashboard():learner()).catch(error=>{','globalThis.editorUi={installSurveyDesigner};return;(admin?dashboard():learner()).catch(error=>{');
 vm.createContext(context);vm.runInContext(source,context);
 const select={value:'weekend-b',disabled:false};const reset=context.editorUi.installSurveyDesigner(select,async()=>{onSaved++;});
 await node('reloadSurveyDesign').onclick();assert.equal(node('surveyDesignTitle').value,designedForm().title);assert(node('surveyAssignedTeachers').textContent.includes('검증 강사'));
 node('surveyDesignTitle').value='운영 방식에 맞춘 새 설문';node('surveyDesignQuestions').value='문항1\n문항2\n문항3';
 await node('surveyDesignForm').onsubmit({preventDefault(){}});
 assert.equal(saved.courseId,'weekend-b');assert.equal(saved.baseVersion,1);assert.equal(saved.form.questions.length,3);assert.equal(onSaved,1);assert.equal(select.disabled,false);
 assert(node('surveyDesignStatus').textContent.includes('버전 2'));
 select.value='other';reset();assert.equal(node('surveyDesignTitle').value,'');assert(node('previewSurveyDesign').href.includes('course=other'));
});


test('직접추가 삭제는 관리자와 현재 과정에 한정하며 신청·설문 데이터는 보존한다',async t=>{
 const h=await harness(t,smsState()),cookie=await h.login();
 const contact={courseId:'weekend-b',requestId:'contact-delete-test-0001',name:'삭제 검증',company:'회사',department:'부서',phone:'01055556666'};
 const saved=await (await h.request('/api/surveys/admin/contacts',contact,cookie)).json();
 await h.request('/api/surveys/submit',response());
 const apps=structuredClone(h.state().apps),surveys=structuredClone(h.state()._surveys.responses);
 const payload={courseId:contact.courseId,contactId:saved.contact.id};
 assert.equal((await h.request('/api/surveys/admin/contacts/delete',payload)).status,401);
 assert.equal((await h.request('/api/surveys/admin/contacts/delete',{...payload,courseId:'other'},cookie)).status,404);
 assert.equal((await h.request('/api/surveys/admin/contacts/delete',{...payload,contactId:'r1'},cookie)).status,400);
 assert.equal(h.state()._surveys.contacts.length,1);
 h.disconnect();const deleted=await h.request('/api/surveys/admin/contacts/delete',payload,cookie);assert.equal(deleted.status,200);const data=await deleted.json();assert.equal(data.deleted,true);
 assert(!data.roster.recipients.some(a=>a.id===payload.contactId));assert.equal(h.state()._surveys.contacts.length,0);
 assert.deepEqual(h.state().apps,apps);assert.deepEqual(h.state()._surveys.responses,surveys);
 assert.throws(()=>prepareSurveySms(h.state(),{courseId:contact.courseId,applicationIds:[payload.contactId]},'https://portal.test'));
 const retry=await h.request('/api/surveys/admin/contacts/delete',payload,cookie);assert.equal(retry.status,200);assert.equal((await retry.json()).deleted,false);
 await h.restart();const nextCookie=await h.login();const roster=await (await h.request('/api/surveys/admin/recipients?course=weekend-b',null,nextCookie)).json();assert(!roster.recipients.some(a=>a.id===payload.contactId));
});


test('설문 기본 문자는 과정명·교육종료일·1분 안내와 해당 과정 URL을 표시한다',async t=>{
 const state=smsState();state.courses[0].endDate='2026-12-13';
 const h=await harness(t,state),cookie=await h.login();
 const result=await (await h.request('/api/surveys/admin/recipients?course=weekend-b',null,cookie)).json();
 const expected='[태광러닝센터 | 교육 만족도 설문]\n「'+state.courses[0].title+'」(2026/12/13)\n\n교육 개선을 위한 설문에 참여해 주세요. 약 1분 소요됩니다.\n아래 주소를 누르면 바로 응답할 수 있습니다.\n';
 assert(result.message.startsWith(expected));assert(result.message.endsWith('/survey?course=weekend-b'));
 const prepared=prepareSurveySms(state,{courseId:'weekend-b',applicationIds:['r1']},'https://portal.test');assert.equal(prepared.messages[0].text,expected+'https://portal.test/survey?course=weekend-b');
 delete state.courses[0].endDate;assert(prepareSurveySms(state,{courseId:'weekend-b',applicationIds:['r1']},'https://portal.test').messages[0].text.includes('」(2026/12/12)'));
});
