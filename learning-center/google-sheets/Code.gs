/* 태광러닝센터 전용 저장소. 스프레드시트에 연결된 Apps Script V8에서 사용합니다.
 * 스크립트 속성 SPREADSHEET_ID, SHARED_SECRET(32자 이상)을 먼저 설정합니다.
 * setupSheets를 1회 실행하고 웹 앱을 '나로 실행 / 모든 사용자'로 배포합니다.
 * 웹 앱 접근은 HMAC 서명으로 제한되며 공유 시트는 비공개로 유지합니다.
 */
const SCHEMA={courses:{name:'교육과정',fields:['id','title','category','date','endDate','startTime','endTime','place','capacity','instructorId','closed','description','target','objectives','curriculum','materials','notices'],labels:['과정ID','과정명','분야','시작일','종료일','시작시간','종료시간','장소','정원','강사ID','모집마감','과정설명','교육대상','학습목표','커리큘럼','준비물','안내사항']},apps:{name:'교육신청',fields:['id','courseId','name','employeeId','company','department','email','phone','reason','status','created','courseTitle','createdTime'],labels:['신청ID','과정ID','성명','사번','회사','부서','이메일','휴대폰','신청사유','상태','신청일','과정명','신청시간']},instructors:{name:'강사정보',fields:['id','name','company','position','birthYear','education','career','history','books','specialty','contact'],labels:['강사ID','성명','현소속','직책','출생연도','학력','경력','강의이력','저서','전문분야','연락처']}};
const COURSE_ROSTER_SCHEMA={fields:['created','createdTime','courseTitle','name','employeeId','company','department','email','phone','status','reason','id','courseId'],labels:['신청일','신청시간','과정명','성명','사번','회사','부서','이메일','휴대폰','상태','신청사유','신청ID','과정ID']};
function book_(){const id=PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');if(!id)throw Error('SPREADSHEET_ID 미설정');return SpreadsheetApp.openById(id)}
function error_(message,status){const e=new Error(message);e.status=status;throw e}
function response_(value){return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON)}
function setupSheets(){const book=book_();for(const config of Object.values(SCHEMA)){let sheet=book.getSheetByName(config.name)||book.insertSheet(config.name);sheet.getRange(1,1,1,config.labels.length).setValues([config.labels]).setFontWeight('bold').setBackground('#2c2722').setFontColor('#ffffff');sheet.setFrozenRows(1);sheet.getRange(1,1,Math.max(2,sheet.getMaxRows()),config.labels.length).setNumberFormat('@')}
 let state=book.getSheetByName('_저장소');if(!state){state=book.insertSheet('_저장소');state.getRange(1,1,1,2).setValues([['1','2']]);const initial=JSON.stringify({courses:[],apps:[],instructors:[]});state.getRange(2,1,1,2).setValues([['1',initial]]);state.hideSheet()}
}
function read_(book){const sheet=book.getSheetByName('_저장소');if(!sheet)throw Error('setupSheets를 먼저 실행하세요.');const pointer=sheet.getRange(1,1,1,2).getDisplayValues()[0],row=Number(pointer[1]),width=sheet.getLastColumn();const values=sheet.getRange(row,1,1,width).getValues()[0];if(String(values[0])!==String(pointer[0]))throw Error('저장소 버전 불일치');return {revision:Number(pointer[0]),row,width,state:JSON.parse(values.slice(1).join(''))}}
function commit_(book,previous,state,oldState,compactResponse,options){
 options=options||{};if(state&&typeof state==='object'&&!Array.isArray(state)){delete state.revision;delete state._storageCapabilities}
 if(!options.surveyOnly)validateState_(state);
 const sheet=book.getSheetByName('_저장소'),pointer=options.record?[String(previous),String(options.record.row)]:sheet.getRange(1,1,1,2).getDisplayValues()[0],row=Number(pointer[1])===2?3:2,revision=previous+1,text=JSON.stringify(state),chunks=[];
 if(text.length>6000000)error_('저장소가 커졌습니다. 사진 크기와 데이터를 정리하세요.',413);
 for(let i=0;i<text.length;i+=40000)chunks.push(text.slice(i,i+40000));
 const count=1+chunks.length,width=Math.max(count,options.record?options.record.width:sheet.getLastColumn());
 if(sheet.getMaxColumns()<width)sheet.insertColumnsAfter(sheet.getMaxColumns(),width-sheet.getMaxColumns());
 // Write the inactive slot and its unused trailing cells in one call.
 // Keep both flushes: acknowledgment must follow the durable pointer switch.
 sheet.getRange(row,1,1,width).setNumberFormat('@').setValues([[String(revision)].concat(chunks,Array(width-count).fill(''))]);SpreadsheetApp.flush();
 sheet.getRange(1,1,1,2).setValues([[String(revision),String(row)]]);SpreadsheetApp.flush();
 let warning='';if(!options.surveyOnly)try{project_(book,state,oldState)}catch(e){warning='데이터 저장은 완료했지만 보기용 탭 갱신에 실패했습니다. syncViewSheets를 실행하세요.'}
 return compactResponse?{revision,warning}:{revision,courses:state.courses,apps:state.apps,instructors:state.instructors,warning};
}
function surveyPatch_(book,record,payload){
 if(!payload||Number(payload.revision)!==record.revision)error_('다른 사용자가 데이터를 변경했습니다. 새로고침 후 다시 저장하세요.',409);
 const surveys=payload.surveys;
 if(!surveys||typeof surveys!=='object'||Array.isArray(surveys))error_('설문 저장 형식을 확인하세요.',400);
 for(const key of ['configs','responses','sessions','contacts','forms'])if(surveys[key]!==undefined&&(!Array.isArray(surveys[key])||surveys[key].length>10000))error_('설문 저장 형식을 확인하세요.',400);
 const state=Object.assign({},record.state,{_surveys:surveys});
 return commit_(book,record.revision,state,record.state,true,{surveyOnly:true,record});
}
function viewValue_(value){value=value===undefined||value===null?'':String(value);return /^[=+@-]/.test(value)?"'"+value:value}
function applicationView_(a,state){const c=state.courses.find(c=>c.id===a.courseId);let time=a.createdTime||'';if(!time&&a.createdAt){const stamp=new Date(a.createdAt);if(!isNaN(stamp.getTime()))time=Utilities.formatDate(stamp,'Asia/Seoul','HH:mm:ss')}return Object.assign({},a,{courseTitle:c?c.title:'삭제된 과정',createdTime:time})}
function writeView_(sheet,config,items){const n=config.fields.length;if(sheet.getMaxColumns()<n)sheet.insertColumnsAfter(sheet.getMaxColumns(),n-sheet.getMaxColumns());const oldHeader=sheet.getRange(1,1,1,n).getDisplayValues()[0];if(JSON.stringify(oldHeader)!==JSON.stringify(config.labels))sheet.getRange(1,1,1,n).setValues([config.labels]).setFontWeight('bold').setBackground('#2c2722').setFontColor('#ffffff');const rows=items.map(item=>config.fields.map(k=>viewValue_(item[k]))),oldCount=Math.max(0,sheet.getLastRow()-1),old=oldCount?sheet.getRange(2,1,oldCount,n).getValues():[];if(JSON.stringify(old)!==JSON.stringify(rows)){if(sheet.getMaxRows()<rows.length+1)sheet.insertRowsAfter(sheet.getMaxRows(),rows.length+1-sheet.getMaxRows());if(oldCount)sheet.getRange(2,1,oldCount,n).clearContent();if(rows.length)sheet.getRange(2,1,rows.length,n).setNumberFormat('@').setValues(rows)}sheet.setFrozenRows(1)}
function courseSheetTitle_(title){return ('신청_'+String(title||'교육과정').replace(/[\[\]:*?\/\\]/g,' ').replace(/\s+/g,' ').trim()).slice(0,88)}
function project_(book,state,previous){
 const applications=state.apps.map(a=>applicationView_(a,state));for(const [key,config]of Object.entries(SCHEMA)){const items=key==='apps'?applications:state[key],oldItems=previous?(key==='apps'?previous.apps.map(a=>applicationView_(a,previous)):previous[key]):null,rows=values=>values.map(item=>config.fields.map(k=>viewValue_(item[k])));if(oldItems&&JSON.stringify(rows(items))===JSON.stringify(rows(oldItems)))continue;const sheet=book.getSheetByName(config.name);if(sheet)writeView_(sheet,config,items)}
 const rosterRows=(items)=>items.map(item=>COURSE_ROSTER_SCHEMA.fields.map(k=>viewValue_(item[k]))),oldApplications=previous?previous.apps.map(a=>applicationView_(a,previous)):null,rosterChanged=c=>!previous||!previous.courses.some(old=>old.id===c.id&&old.title===c.title)||JSON.stringify(rosterRows(applications.filter(a=>a.courseId===c.id)))!==JSON.stringify(rosterRows(oldApplications.filter(a=>a.courseId===c.id)));if(previous&&!state.courses.some(rosterChanged)&&previous.courses.every(old=>state.courses.some(c=>c.id===old.id)))return;
 const sheets=book.getSheets(),ids=new Set(state.courses.map(c=>c.id)),managed=new Map();for(const sheet of sheets){const tag=sheet.getDeveloperMetadata().find(m=>m.getKey()==='HRD_COURSE_ID');if(tag)managed.set(tag.getValue(),sheet)}
 for(const c of state.courses){if(!rosterChanged(c))continue;let sheet=managed.get(c.id),name=courseSheetTitle_(c.title),collision=book.getSheetByName(name);if(collision&&collision!==sheet)name=name.slice(0,78)+'_'+c.id.slice(-10);if(!sheet){sheet=book.insertSheet(name);sheet.addDeveloperMetadata('HRD_COURSE_ID',c.id);sheets.push(sheet);managed.set(c.id,sheet);sheet.getRange(1,1,1,13).setFontSize(11);sheet.setColumnWidths(1,13,150);sheet.setColumnWidth(3,360)}writeView_(sheet,COURSE_ROSTER_SCHEMA,applications.filter(a=>a.courseId===c.id))}
 // Deleted courses must not leave stale applicant lists in managed sheets.
 for(const [id,sheet]of managed)if(!ids.has(id))writeView_(sheet,COURSE_ROSTER_SCHEMA,[])
}
function upgradeCourseSheets(){setupSheets();syncViewSheets()}

function syncViewSheets(){const book=book_();project_(book,read_(book).state)}
function validId_(value){return typeof value==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(value)}
function validateState_(state){if(!state||!['courses','apps','instructors'].every(key=>Array.isArray(state[key])&&state[key].length<=10000))error_('저장 데이터 형식을 확인하세요.',400);for(const key of ['courses','apps','instructors']){const ids=new Set();for(const item of state[key]){if(!item||!validId_(item.id)||ids.has(item.id))error_('데이터 ID가 올바르지 않거나 중복됩니다.',400);ids.add(item.id)}}for(const c of state.courses){if(!c.title||!Number.isInteger(c.capacity)||c.capacity<1||c.capacity>10000||!/^\d{4}-\d{2}-\d{2}$/.test(c.date))error_('교육과정 필수값을 확인하세요.',400);if(c.instructorId&&!state.instructors.some(i=>i.id===c.instructorId))error_('등록되지 않은 강사입니다.',400)}for(const i of state.instructors){if(!i.name||!i.company)error_('강사 성명과 현소속이 필요합니다.',400);if(i.photo&&!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(i.photo))error_('강사 사진 형식을 확인하세요.',400)}for(const a of state.apps){if(!state.courses.some(c=>c.id===a.courseId)||!['신청완료','승인','반려','취소'].includes(a.status))error_('신청 과정이나 상태를 확인하세요.',400)}for(const c of state.courses){if(state.apps.filter(a=>a.courseId===c.id&&!['취소','반려'].includes(a.status)).length>c.capacity)error_('교육 정원을 초과합니다.',409)}}
function public_(record){const s=record.state,counts={};for(const c of s.courses)counts[c.id]=s.apps.filter(a=>a.courseId===c.id&&!['취소','반려'].includes(a.status)).length;return {revision:record.revision,courses:s.courses,instructors:s.instructors.map(i=>Object.fromEntries(['id','name','company','position','education','career','history','books','specialty','photo'].map(key=>[key,i[key]||'']))),counts,totalApplications:s.apps.length,approvedApplications:s.apps.filter(a=>a.status==='승인').length}}
function apply_(book,record,input){if(!input||!validId_(input.id))error_('신청 식별자가 올바르지 않습니다.',400);const old=record.state.apps.find(a=>a.id===input.id);if(old){if(['courseId','name','employeeId','phone'].some(k=>old[k]!==input[k]))error_('동일 요청 식별자의 내용이 다릅니다.',409);return {applicationId:old.id,status:old.status,duplicateRequest:true}}
 for(const key of ['courseId','name','employeeId','company','department','email','phone'])if(typeof input[key]!=='string'||!input[key].trim())error_('교육신청 필수 정보를 입력하세요.',400);if(!/^010\d{8}$/.test(input.phone)||!/^\S+@\S+\.\S+$/.test(input.email)||Object.values(input).some(value=>typeof value==='string'&&value.length>1000))error_('연락처 또는 신청 내용을 확인하세요.',400);const course=record.state.courses.find(c=>c.id===input.courseId),now=new Date(),today=Utilities.formatDate(now,'Asia/Seoul','yyyy-MM-dd');if(!course||course.closed||course.date<today)error_('신청할 수 없는 교육과정입니다.',409);const active=record.state.apps.filter(a=>a.courseId===course.id&&!['취소','반려'].includes(a.status));if(active.some(a=>a.employeeId.toLowerCase()===input.employeeId.toLowerCase()))error_('해당 사번으로 이미 신청한 과정입니다.',409);if(active.length>=course.capacity)error_('교육 정원이 마감되었습니다.',409);const application=Object.assign({},input,{status:'신청완료',created:today,createdAt:now.toISOString(),createdTime:Utilities.formatDate(now,'Asia/Seoul','HH:mm:ss')});record.state.apps.push(application);commit_(book,record.revision,record.state);return {applicationId:application.id,status:application.status,createdAt:application.createdAt,createdTime:application.createdTime}}
function doPost(e){
 let lock=null,lockAcquired=false;
 try{
  const envelope=JSON.parse(e.postData.contents),properties=PropertiesService.getScriptProperties(),secret=properties.getProperty('SHARED_SECRET');
  if(!secret||secret.length<32)error_('저장소 인증 설정이 필요합니다.',503);
  if(Math.abs(Date.now()-Number(envelope.timestamp))>300000)error_('요청 유효시간 초과',403);
  const expected=Utilities.computeHmacSha256Signature(envelope.timestamp+'.'+envelope.body,secret).map(b=>('0'+((b+256)%256).toString(16)).slice(-2)).join('');
  if(expected!==envelope.signature)error_('저장소 인증 실패',403);
  const request=JSON.parse(Utilities.newBlob(Utilities.base64Decode(envelope.body)).getDataAsString('UTF-8'));
  const action=request.action,mutating=['apply','save','saveSurvey','reset'].includes(action);
  if(!mutating&&!['public','admin'].includes(action))error_('지원하지 않는 요청',400);
  // _저장소는 두 행을 번갈아 기록하고 포인터를 마지막에 전환합니다.
  // 따라서 public/admin 조회는 쓰기 잠금을 기다리지 않아도 완성된 버전을 읽습니다.
  if(mutating){
   lock=LockService.getScriptLock();
   lockAcquired=lock.tryLock(5000);
   if(!lockAcquired)error_('다른 저장 작업이 진행 중입니다. 잠시 후 다시 시도하세요.',503);
  }
  const book=book_(),record=read_(book);let data;
  if(action==='public')data=public_(record);
  else if(action==='admin')data=Object.assign({},record.state,{revision:record.revision,_storageCapabilities:{surveyPatch:1}});
  else if(action==='saveSurvey')data=surveyPatch_(book,record,request.payload);
  else if(action==='apply')data=apply_(book,record,request.payload.application);
  else if(action==='save'||action==='reset'){
   if(Number(request.payload.revision)!==record.revision)error_('다른 사용자가 데이터를 변경했습니다. 새로고침 후 다시 저장하세요.',409);
   data=commit_(book,record.revision,action==='reset'?{courses:[],apps:[],instructors:[]}:request.payload.state,record.state,request.payload.compactResponse);
  }
  return response_({ok:true,data});
 }catch(error){return response_({ok:false,status:error.status||503,error:error.message||'저장소 오류'})}
 finally{if(lockAcquired)lock.releaseLock()}
}

// Visible, read-only projection. Never runs in the response-saving request.
const SURVEY_VIEW_DEFAULT_QUESTIONS=['이번 교육에 전반적으로 만족한다.','교육 내용은 나의 학습 목적과 기대에 부합했다.','강사는 내용을 이해하기 쉽게 설명했다.','실습과 예제는 도구의 사용법을 익히는 데 도움이 되었다.','교육의 진행 속도는 적절했다.','교육 운영시간(4시간)은 적절했다.','교육을 통해 배운 기능을 스스로 활용할 자신이 생겼다.','배운 내용을 실제 업무에 활용할 수 있을 것 같다.','교육 장소와 실습 환경에 만족한다.'];
const SURVEY_VIEW_DEFAULT_TEXT=['배운 내용 중 업무에 가장 먼저 활용하고 싶은 것은 무엇입니까?','교육에서 개선하거나 추가했으면 하는 내용은 무엇입니까?'];
const SURVEY_VIEW_HEADERS=['교육과정','교육종료일','설문제목','설문버전','응답번호(익명)','응답일시(한국시간)'];
function surveyViewTable_(state){
 const surveys=state._surveys||{},courses=new Map((surveys.sessions||[]).map(c=>[c.id,c]));
 for(const c of state.courses||[])courses.set(c.id,c);
 const scoreColumns=new Map(),textColumns=new Map(),entries=[];
 const defaultForm={title:'교육 만족도 설문',questions:SURVEY_VIEW_DEFAULT_QUESTIONS,textQuestions:SURVEY_VIEW_DEFAULT_TEXT,teacherIndex:2,teacherPrompt:'내용을 이해하기 쉽게 설명했다.'};
 function cellsFor(form,teachers,r){
  const cells=[];
  (form.questions||[]).forEach((q,i)=>{
   const single=i===form.teacherIndex&&teachers.length===1;
   const label=(i+1)+'. '+q+(single?' ['+teachers[0].name+']':'');
   const key=JSON.stringify(['score',i,q,single?teachers[0].id:'']);
   scoreColumns.set(key,label);cells.push([key,Number.isFinite(r?.ratings?.[i])?r.ratings[i]:'']);
  });
  if(teachers.length>1||form.teacherIndex<0)teachers.forEach((teacher,i)=>{
   const key=JSON.stringify(['teacher',teacher.id,form.teacherPrompt||'내용을 이해하기 쉽게 설명했다.']);
   scoreColumns.set(key,'강사평가 '+(i+1)+'. '+teacher.name+' — '+(form.teacherPrompt||'내용을 이해하기 쉽게 설명했다.'));
   const score=r?.teacherRatings?.find(t=>t.instructorId===teacher.id)?.score;cells.push([key,Number.isFinite(score)?score:'']);
  });
  (form.textQuestions||[]).forEach((q,i)=>{
   const key=JSON.stringify(['text',i,q]);textColumns.set(key,'서술형 '+(i+1)+'. '+q);cells.push([key,i?r?.improvement||'':r?.application||'']);
  });
  return cells;
 }
 for(const r of surveys.responses||[]){
  const course=courses.get(r.courseId)||{id:r.courseId,title:'삭제된 교육과정'},session=(surveys.sessions||[]).find(c=>c.id===r.courseId);
  const form=(surveys.forms||[]).find(f=>f.courseId===r.courseId&&f.version===(r.version||1))||defaultForm;
  const teachers=form.teachers||session?.teachers||(session?.instructorId?[{id:session.instructorId,name:session.instructor||''}]:[...new Set([course.instructorId,...(course.instructorIds||[])].filter(Boolean))].map(id=>(state.instructors||[]).find(i=>i.id===id)).filter(Boolean).map(i=>({id:i.id,name:i.name})));
  const stamp=new Date(r.submittedAt),date=!isNaN(stamp.getTime())?Utilities.formatDate(stamp,'Asia/Seoul','yyyy/MM/dd HH:mm:ss'):'';
  const base=[course.title,String(course.endDate||course.date||'').replace(/-/g,'/'),form.title,r.version||1,'R-'+String(r.id||'').slice(0,12),date];
  entries.push({base,cells:new Map(cellsFor(form,teachers,r))});
 }
 if(!entries.length){const forms=surveys.forms?.length?surveys.forms:[defaultForm];forms.forEach(form=>cellsFor(form,form.teachers||[],null));}
 const columns=[...scoreColumns,...textColumns],headers=SURVEY_VIEW_HEADERS.concat(columns.map(c=>c[1]));
 return {headers,scoreCount:scoreColumns.size,rows:entries.map(e=>e.base.concat(columns.map(c=>e.cells.get(c[0])??'')))};
}
function surveyViewSheet_(book){
 const existing=book.getSheets().find(s=>s.getDeveloperMetadata().some(m=>m.getKey()==='HRD_SURVEY_VIEW'&&m.getValue()==='responses'));
 if(existing)return existing;
 let name='설문응답',suffix=1;
 while(book.getSheetByName(name))name='설문응답_자동'+(suffix++===1?'':suffix-1);
 const sheet=book.insertSheet(name);sheet.addDeveloperMetadata('HRD_SURVEY_VIEW','responses');return sheet;
}
function syncSurveyResponseView_(force){
 const lock=LockService.getUserLock();if(!lock.tryLock(1))return {skipped:true};
 try{
  const book=book_(),properties=PropertiesService.getScriptProperties(),source=book.getSheetByName('_저장소');
  const revision=String(source.getRange(1,1).getDisplayValues()[0][0])+'-wide-v2';
  if(!force&&properties.getProperty('SURVEY_VIEW_REVISION')===revision)return {skipped:true};
  const record=read_(book),table=surveyViewTable_(record.state),rows=table.rows,sheet=surveyViewSheet_(book),width=table.headers.length;
  const previousRows=sheet.getLastRow(),previousColumns=sheet.getLastColumn();
  if(sheet.getMaxColumns()<width)sheet.insertColumnsAfter(sheet.getMaxColumns(),width-sheet.getMaxColumns());
  if(sheet.getMaxRows()<rows.length+1)sheet.insertRowsAfter(sheet.getMaxRows(),rows.length+1-sheet.getMaxRows());
  const values=[table.headers].concat(rows.map(row=>row.map((value,i)=>i>=6&&i<6+table.scoreCount&&typeof value==='number'?value:viewValue_(value))));
  sheet.getRange(1,1,values.length,width).setNumberFormat('@').setValues(values);
  if(previousColumns>width)sheet.getRange(1,width+1,Math.max(previousRows,values.length),previousColumns-width).clearContent();
  if(previousRows>values.length)sheet.getRange(values.length+1,1,previousRows-values.length,width).clearContent();
  sheet.getRange(1,1,1,width).setFontWeight('bold').setBackground('#2d0f64').setFontColor('#ffffff');sheet.setFrozenRows(1);
  sheet.setColumnWidth(1,300);sheet.setColumnWidths(2,5,145);sheet.setColumnWidths(7,width-6,240);
  if(sheet.setFrozenColumns)sheet.setFrozenColumns(1);
  if(sheet.setRowHeight)sheet.setRowHeight(1,110);
  const area=sheet.getRange(1,1,values.length,width);if(area.setWrap)area.setWrap(true);if(area.setVerticalAlignment)area.setVerticalAlignment('top');
  if(rows.length&&table.scoreCount)sheet.getRange(2,7,rows.length,table.scoreCount).setNumberFormat('0');
  if(sheet.getRange(1,1).setNote)sheet.getRange(1,1).setNote('응답 1건이 한 행입니다. 가로 문항별 열에 점수와 서술 답변을 표시합니다. 원본 수정·삭제는 웹 관리자 화면에서 진행하세요. 매분 자동 갱신합니다.');
  if(sheet.getFilter){const filter=sheet.getFilter();if(filter)filter.remove();const area=sheet.getRange(1,1,sheet.getMaxRows(),width);if(area.createFilter)area.createFilter();}
  if(sheet.showSheet)sheet.showSheet();
  SpreadsheetApp.flush();properties.setProperty('SURVEY_VIEW_REVISION',String(record.revision)+'-wide-v2');
  return {sheetName:sheet.getName(),responses:(record.state._surveys?.responses||[]).length,rows:rows.length,spreadsheetUrl:book.getUrl?book.getUrl()+'#gid='+sheet.getSheetId():''};
 }finally{lock.releaseLock()}
}
function syncSurveyResponseView(){return syncSurveyResponseView_(false)}
function refreshSurveyResponseView(){const result=syncSurveyResponseView_(true);console.log(JSON.stringify(result));return result}
function installSurveyResponseView(){return refreshSurveyResponseView()}
