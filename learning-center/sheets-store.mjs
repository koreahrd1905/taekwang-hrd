import crypto from 'node:crypto';
export class SheetsStoreError extends Error{constructor(message,status=503){super(message);this.status=status}}
export function createSheetsStore(env=process.env,fetcher=fetch){
 const url=env.GOOGLE_SHEETS_WEB_APP_URL,secret=env.GOOGLE_SHEETS_SHARED_SECRET;
 const configured=Boolean(url&&secret&&secret.length>=32);
 let surveyPatchSupported=false;
 async function call(action,payload={},options={}){
  if(!configured)throw new SheetsStoreError('Google Sheets 연결 설정이 필요합니다.');
  if(!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url))throw new SheetsStoreError('Google Apps Script 웹 앱 URL 형식을 확인하세요.');
  const saving=action==='save'||action==='saveSurvey';
  let saveState=payload.state;
  if(saving&&saveState&&typeof saveState==='object'){const {revision:_internalRevision,_storageCapabilities:_capabilities,...cleanState}=saveState;saveState=cleanState}
  const safePayload=action==='saveSurvey'?{revision:payload.revision,surveys:saveState?._surveys??payload.surveys}:action==='save'?{...payload,state:saveState,compactResponse:true}:payload;
  const body=Buffer.from(JSON.stringify({action,payload:safePayload})).toString('base64');
  const timestamp=String(Date.now()),signature=crypto.createHmac('sha256',secret).update(timestamp+'.'+body).digest('hex');
  const recover=async()=>{
   if(!saving||!payload.state)return null;
   try{
    const latest=await call('admin');
    const matches=options.verifySaved?options.verifySaved(latest):action==='saveSurvey'?JSON.stringify(latest._surveys??null)===JSON.stringify(payload.state._surveys??null):['courses','apps','instructors','_adminAuth','cancellationHistory','_surveys'].every(key=>JSON.stringify(latest[key]??null)===JSON.stringify(payload.state[key]??null));
    if(matches)return {revision:latest.revision,warning:'',...(options.verifySaved?{recoveredState:latest}:{})};
   }catch{}
   return null;
  };
  let response,data;
  try{
   response=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({timestamp,body,signature}),signal:AbortSignal.timeout(90000)});
   data=await response.json();
  }catch{
   const recovered=await recover();if(recovered)return recovered;
   throw new SheetsStoreError('공용 저장소 응답을 확인하지 못했습니다. 작성 내용은 유지됩니다. 같은 화면에서 다시 저장해 주세요.');
  }
  if(action==='saveSurvey'&&[400,404,405].includes(data.status||response.status)&&/지원하지 않는 요청|unknown action|unsupported action/i.test(data.error||'')){surveyPatchSupported=false;return call('save',payload,options);}
  if(!response.ok||data.ok!==true){
   if((data.status||response.status)>=500){const recovered=await recover();if(recovered)return recovered}
   throw new SheetsStoreError(data.error||'공용 저장소 요청 실패',data.status||503);
  }
  if(action==='public'&&data.data?.counts)data.data.totalApplications=Object.values(data.data.counts).reduce((sum,value)=>sum+Number(value||0),0);
  if(action==='admin'&&data.data){surveyPatchSupported=data.data._storageCapabilities?.surveyPatch===1;const {_storageCapabilities,...state}=data.data;return state;}
  return data.data;
 }
 return {configured,call,get supportsSurveyPatch(){return surveyPatchSupported}};
}
// Apply only explicitly edited fields; unrelated submissions and administrator edits survive.
export function mergeStorageChanges(state,changes){
 const next=structuredClone({...(state._surveys?{_surveys:state._surveys}:{}),courses:state.courses,apps:state.apps,instructors:state.instructors,cancellationHistory:state.cancellationHistory||[],...(state._adminAuth?{_adminAuth:state._adminAuth}:{})});
 for(const a of state.apps.filter(a=>a.status==='취소')){if(!next.cancellationHistory.some(h=>h.id===a.id)){const c=state.courses.find(c=>c.id===a.courseId);next.cancellationHistory.push({...structuredClone(a),courseTitle:c?.title||a.courseTitle||'삭제된 과정',courseDate:c?.date||'',completedAt:a.cancelledAt||''})}}
 if(!Array.isArray(changes)||changes.length>30000)throw new SheetsStoreError('변경 항목 형식이 올바르지 않습니다.',400);
 if(changes.some(c=>c.collection==='instructors'&&c.before&&!c.after)&&changes.some(c=>['courses','apps'].includes(c.collection)&&c.before&&!c.after))throw new SheetsStoreError('교육과정·강사자료를 함께 초기화할 수 없습니다. 새로고침 후 신청현황의 신청내역 리셋을 이용하세요.',400);
 for(const change of changes){const {collection,id,before,after}=change;if(!['courses','apps','instructors'].includes(collection)||typeof id!=='string'||['__proto__','constructor','prototype'].includes(id))throw new SheetsStoreError('변경 항목을 확인하세요.',400);const list=next[collection],index=list.findIndex(x=>x.id===id),current=list[index];
  if(!before){if(current&&JSON.stringify(current)!==JSON.stringify(after))throw new SheetsStoreError('동일한 항목이 이미 등록되어 있습니다.',409);if(!current&&after&&after.id===id)list.push(structuredClone(after));continue}
  if(!current){if(!after)continue;throw new SheetsStoreError('삭제된 항목입니다. 최신 내역을 확인하세요.',409)}
  if(!after){if(JSON.stringify(current)!==JSON.stringify(before))throw new SheetsStoreError('삭제하려는 항목이 변경되었습니다. 최신 내역을 확인하세요.',409);list.splice(index,1);if(collection==='courses')next.apps=next.apps.filter(a=>a.courseId!==id);continue}
  if(collection==='apps'&&current.cancellationRequest?.state==='pending'&&after.status&&after.status!==current.status)throw new SheetsStoreError('취소신청 건은 취소신청 검토에서 처리하세요.',409);
  for(const key of Object.keys(after)){if(['id','__proto__','constructor','prototype'].includes(key))continue;const old=before[key],value=after[key];if(JSON.stringify(current[key]??null)!==JSON.stringify(old??null)&&JSON.stringify(current[key]??null)!==JSON.stringify(value??null))throw new SheetsStoreError('같은 항목을 다른 관리자가 수정했습니다. 최신 내역 확인 후 다시 저장하세요.',409);current[key]=structuredClone(value)}
 }
 for(const c of next.courses)if(c.instructorIds!==undefined&&(!Array.isArray(c.instructorIds)||c.instructorIds.length>50||new Set(c.instructorIds).size!==c.instructorIds.length||c.instructorIds.some(id=>typeof id!=='string'||!next.instructors.some(i=>i.id===id))))throw new SheetsStoreError('추가 투입강사 목록을 확인하세요.',400);
 return next;
}
export function createStorageRoutes({env,fetcher,adminAuth,reply,onApproved}){const store=createSheetsStore(env,fetcher);let cachedAdmin=null,writeQueue=Promise.resolve();const serial=task=>{const result=writeQueue.then(task,task);writeQueue=result.catch(()=>{});return result};const clientState=state=>{const {_adminAuth,_surveys,...visible}=state;return visible};const prepareApprovals=(before,state)=>{if(!onApproved)return;for(const a of state.apps){const old=before.apps.find(x=>x.id===a.id);if(a.status==='승인'&&old&&old.status!=='승인'&&!old.approvalSmsRequestedAt)a.approvalSmsRequestedAt=new Date().toISOString();else if(old?.approvalSmsRequestedAt)a.approvalSmsRequestedAt=old.approvalSmsRequestedAt}};const approvalWarnings=async(before,state)=>{if(!onApproved)return '';const approved=state.apps.filter(a=>a.status==='승인'&&before.apps.some(old=>old.id===a.id&&old.status!=='승인'&&!old.approvalSmsRequestedAt));const warnings=[];for(const a of approved){const c=state.courses.find(c=>c.id===a.courseId);if(!c)continue;try{const warning=await onApproved(a,c);if(warning)warnings.push(warning)}catch{warnings.push(a.name+'님 승인 완료 / 문자 발송 결과 확인 필요: SOLAPI 내역을 확인하세요.')}}return warnings.join('\n')};const authPersistence={read:async()=>{cachedAdmin=await store.call('admin');return cachedAdmin._adminAuth||null},write:record=>serial(async()=>{let latest=cachedAdmin||await store.call('admin');for(let attempt=0;attempt<3;attempt++){const state={...(latest._surveys?{_surveys:latest._surveys}:{}),courses:latest.courses,apps:latest.apps,instructors:latest.instructors,cancellationHistory:latest.cancellationHistory||[],_adminAuth:record};try{const saved=await store.call('save',{revision:latest.revision,state});cachedAdmin={...state,revision:saved.revision};return}catch(error){if(error.status!==409||attempt===2)throw error;latest=await store.call('admin')}}})};return {store,authPersistence,mutate:(change,verifySaved,options={})=>serial(async()=>{
 let latest=cachedAdmin||await store.call('admin');
 for(let attempt=0;attempt<4;attempt++){
  const state=structuredClone(latest);
  if(await change(state)===false)return latest;
  try{
   const patch=options.surveyOnly&&store.supportsSurveyPatch;
   if(options.surveyOnly&&['courses','apps','instructors','_adminAuth','cancellationHistory'].some(key=>JSON.stringify(state[key]??null)!==JSON.stringify(latest[key]??null)))throw new SheetsStoreError('설문 전용 저장 범위를 벗어났습니다.',400);
   const saved=await store.call(patch?'saveSurvey':'save',{revision:latest.revision,state},{verifySaved});
   cachedAdmin=saved.recoveredState||{...state,revision:saved.revision};
   return cachedAdmin;
  }catch(error){
   if(error.status!==409||attempt===3)throw error;
   latest=await store.call('admin');
  }
 }
}),readForWrite:async()=>cachedAdmin||await store.call('admin'),remember(state){if(!cachedAdmin||state.revision>=cachedAdmin.revision)cachedAdmin=state},invalidate(){cachedAdmin=null},async handle(req,res,url){
 const route=url.pathname;if(!route.startsWith('/api/data/'))return false;
 if(route==='/api/data/status'&&req.method==='GET'){reply(res,200,{configured:store.configured,mode:store.configured?'google-sheets':'browser-local'});return true}
 const isAdmin=['/api/data/admin','/api/data/save','/api/data/reset'].includes(route);
 if(isAdmin&&adminAuth.ensureReady)try{await adminAuth.ensureReady()}catch{reply(res,503,{error:'관리자 로그인 정보를 복원 중입니다. 작성 내용은 유지됩니다. 잠시 후 다시 저장하세요.'});return true}
 if(isAdmin&&!adminAuth.authenticated(req)){reply(res,401,{error:'관리자 로그인 후 이용하세요.'});return true}
 if(req.method==='GET'&&(route==='/api/data/public'||route==='/api/data/admin')){try{const data=await store.call(route.endsWith('admin')?'admin':'public');if(route.endsWith('admin')&&(!cachedAdmin||data.revision>=cachedAdmin.revision))cachedAdmin=data;reply(res,200,clientState(data))}catch(e){reply(res,e.status||503,{error:e.message})}return true}
 if(req.method!=='POST'||!['/api/data/save','/api/data/reset','/api/data/apply'].includes(route)){reply(res,404,{error:'지원하지 않는 저장소 요청입니다.'});return true}
 const origin=env.RENDER_EXTERNAL_URL?new URL(env.RENDER_EXTERNAL_URL).origin:'http://'+req.headers.host;if(req.headers.origin&&req.headers.origin!==origin){reply(res,403,{error:'같은 사이트 화면에서 요청하세요.'});return true}
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||'')){reply(res,415,{error:'JSON 요청만 허용합니다.'});return true}
 const chunks=[];let total=0;for await(const chunk of req){total+=chunk.length;if(total>8*1024*1024){reply(res,413,{error:'저장할 데이터가 너무 큽니다. 사진을 줄이거나 자료를 나눠 저장하세요.'});return true}chunks.push(chunk)}let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{reply(res,400,{error:'요청 형식이 올바르지 않습니다.'});return true}
 try{if(route==='/api/data/reset'){if(body.scope!=='applications'||typeof body.courseId!=='string'||!body.courseId)throw new SheetsStoreError('초기화할 교육과정 하나를 선택하세요. 전체 신청내역 리셋은 허용하지 않습니다.',400);const result=await serial(async()=>{const latest=await store.call('admin');if(Number(body.revision)!==Number(latest.revision))throw new SheetsStoreError('신청내역 또는 자료가 변경되었습니다. 최신 내역을 불러온 뒤 다시 확인해 주세요.',409);const target=latest.courses.find(c=>c.id===body.courseId);if(!target)throw new SheetsStoreError('해당 교육과정을 찾을 수 없습니다.',404);const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());if(target.archived===true||(target.endDate||target.date)<day)throw new SheetsStoreError('지난교육으로 이동된 과정입니다. 최신 신청현황에서 과정을 다시 선택하세요.',409);const state={...(latest._surveys?{_surveys:latest._surveys}:{}),courses:latest.courses,apps:latest.apps.filter(a=>a.courseId!==body.courseId),instructors:latest.instructors,cancellationHistory:latest.cancellationHistory||[],...(latest._adminAuth?{_adminAuth:latest._adminAuth}:{})},saved=await store.call('save',{revision:latest.revision,state});cachedAdmin={...state,revision:saved.revision};return {revision:saved.revision,warning:saved.warning||'',state:clientState(state)}});reply(res,200,result);return true}if(route==='/api/data/save'&&body.changes){const started=Date.now();const result=await serial(async()=>{let latest=cachedAdmin||await store.call('admin');for(let attempt=0;attempt<3;attempt++){const state=mergeStorageChanges(latest,body.changes);prepareApprovals(latest,state);try{const saved=await store.call('save',{revision:latest.revision,state});cachedAdmin={...state,revision:saved.revision};const smsWarning=await approvalWarnings(latest,state);return {revision:saved.revision,warning:[saved.warning,smsWarning].filter(Boolean).join('\n'),...((Number(body.revision)!==Number(latest.revision)||state.apps.some(a=>a.approvalSmsRequestedAt&&!latest.apps.find(old=>old.id===a.id)?.approvalSmsRequestedAt))?{state:clientState(state)}:{})}}catch(error){if(error.status!==409||attempt===2)throw error;latest=await store.call('admin');cachedAdmin=latest}}});res.setHeader?.('Server-Timing','sheets;dur='+(Date.now()-started));reply(res,200,result);return true}let action,payload;if(route==='/api/data/apply'){const input=body.application||{},allowed=['id','courseId','name','employeeId','company','department','jobGrade','email','phone','reason'];payload={application:Object.fromEntries(allowed.map(k=>[k,input[k]]))};if(input.jobGrade!==undefined&&(typeof input.jobGrade!=='string'||input.jobGrade.length>50))throw new SheetsStoreError('직급은 50자 이내로 입력하세요.',400);const received=new Date();payload.application.createdAt=received.toISOString();payload.application.createdTime=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(received);action='apply'}else{const latest=cachedAdmin||await store.call('admin');if(latest.instructors?.length&&body.state?.instructors?.length===0&&((latest.courses?.length&&body.state?.courses?.length===0)||(latest.apps?.length&&body.state?.apps?.length===0)))throw new SheetsStoreError('교육과정·강사자료를 함께 초기화할 수 없습니다. 새로고침 후 신청현황의 신청내역 리셋을 이용하세요.',400);payload={revision:body.revision,state:{...body.state,_surveys:latest._surveys,cancellationHistory:latest.cancellationHistory||[],...(latest._adminAuth?{_adminAuth:latest._adminAuth}:{})}};action='save'}const beforeSave=action==='save'?(cachedAdmin||await store.call('admin')):null;if(beforeSave)prepareApprovals(beforeSave,payload.state);const started=Date.now(),result=await store.call(action,payload);const smsWarning=beforeSave?await approvalWarnings(beforeSave,payload.state):'';if(typeof res.setHeader==='function')res.setHeader('Server-Timing','sheets;dur='+(Date.now()-started));if(action==='save')cachedAdmin={...payload.state,revision:result.revision};if(action==='apply')cachedAdmin=null;reply(res,200,action==='save'?{revision:result.revision,warning:[result.warning,smsWarning].filter(Boolean).join('\n'),...(onApproved&&payload.state.apps.some(a=>a.approvalSmsRequestedAt&&!beforeSave.apps.find(old=>old.id===a.id)?.approvalSmsRequestedAt)?{state:clientState(payload.state)}:{})}:result)}catch(e){reply(res,e.status||503,{error:e.message})}return true
 }};}

