import crypto from 'node:crypto';

export const SURVEY_VERSION = 1;
export const SURVEY_QUESTIONS = [
  '이번 교육에 전반적으로 만족한다.',
  '교육 내용은 나의 학습 목적과 기대에 부합했다.',
  '강사는 내용을 이해하기 쉽게 설명했다.',
  '실습과 예제는 도구의 사용법을 익히는 데 도움이 되었다.',
  '교육의 진행 속도는 적절했다.',
  '교육 운영시간(4시간)은 적절했다.',
  '교육을 통해 배운 기능을 스스로 활용할 자신이 생겼다.',
  '배운 내용을 실제 업무에 활용할 수 있을 것 같다.',
  '교육 장소와 실습 환경에 만족한다.'
];
export const SURVEY_TEXT_QUESTIONS = [
  '배운 내용 중 업무에 가장 먼저 활용하고 싶은 것은 무엇입니까?',
  '교육에서 개선하거나 추가했으면 하는 내용은 무엇입니까?'
];
const fail = (message, status = 400) => Object.assign(new Error(message), {status});
const defaultCourse = c => c?.date === '2026-12-12' && /주말\s*B과정/.test(c.title);
const configFor = (state, id) => state._surveys?.configs?.find(c => c.courseId === id);
const isOpen = (state, course) => configFor(state, course.id)?.open ?? defaultCourse(course);
const epochFor = (state,id) => configFor(state,id)?.epoch || 0;
const courseTeachers=(state,id)=>{const c=state.courses.find(c=>c.id===id)||state._surveys?.sessions?.find(c=>c.id===id);if(!c)return [];if(c.teachers&&!state.courses.some(x=>x.id===id))return c.teachers;return [...new Set([c.instructorId,...(Array.isArray(c.instructorIds)?c.instructorIds:[])].filter(Boolean))].map(id=>state.instructors.find(i=>i.id===id)).filter(Boolean).map(i=>({id:i.id,name:i.name}));};
const legacyTeachers=(state,id)=>{const saved=state._surveys?.sessions?.find(c=>c.id===id);return saved?.teachers||(saved?.instructorId?[{id:saved.instructorId,name:saved.instructor||state.instructors.find(i=>i.id===saved.instructorId)?.name||'미등록'}]:courseTeachers(state,id));};
const defaultForm = (courseId,state) => ({courseId,teachers:legacyTeachers(state,courseId),version:1,teacherPrompt:'내용을 이해하기 쉽게 설명했다.',title:'교육 만족도 설문',intro:'교육 개선을 위한 익명 설문입니다. 솔직한 의견을 부탁드립니다.',questions:[...SURVEY_QUESTIONS],textQuestions:[...SURVEY_TEXT_QUESTIONS],overallIndex:0,teacherIndex:2,applicabilityIndex:7});
const formsFor = (state,id) => [defaultForm(id,state),...(state._surveys?.forms || []).filter(f=>f.courseId===id)].sort((a,b)=>a.version-b.version);
const formFor = (state,id,version) => {const forms=formsFor(state,id);return version===undefined?forms.at(-1):forms.find(f=>f.version===version);};
const validateAnswers = (form,body) => {
  if(!form || body.version!==form.version)throw fail('설문이 변경되었습니다. 화면을 새로고침한 뒤 다시 응답하세요.',409);
  if(!Array.isArray(body.ratings)||body.ratings.length!==form.questions.length||body.ratings.some(r=>!Number.isInteger(r)||r<1||r>5))throw fail('모든 평가 문항에 1~5점을 선택해 주세요.');
  const teachers=form.teachers||[];
  if(body.teacherRatings===undefined&&form.version===1&&teachers.length<=1)return;
  if(!Array.isArray(body.teacherRatings)||body.teacherRatings.length!==teachers.length||new Set(body.teacherRatings.map(t=>t?.instructorId)).size!==teachers.length||body.teacherRatings.some(t=>!t||!teachers.some(i=>i.id===t.instructorId)||!Number.isInteger(t.score)||t.score<1||t.score>5))throw fail('투입 강사별 평가를 모두 선택해 주세요.');
};
const versionsFor = (state,id) => formsFor(state,id).map(f=>({version:f.version,title:f.title,count:(state._surveys?.responses||[]).filter(r=>r.courseId===id&&(r.version||1)===f.version).length}));

const courseView = (c, state) => ({id: c.id, title: c.title, date: c.date, capacity: c.capacity,
  instructor: courseTeachers(state,c.id).map(i=>i.name).join(' · ') || '미등록',teachers:courseTeachers(state,c.id)});
const surveyCourses = state => {
  const records = new Map((state._surveys?.sessions || []).map(c => [c.id, c]));
  for (const c of state.courses) if (!records.has(c.id)) records.set(c.id, c);
  return Array.from(records.values());
};
const savedCourseView = (c, state) => {
  const saved = state._surveys?.sessions?.find(s => s.id === c.id);
  return saved ? {id:saved.id,title:saved.title,date:saved.date,capacity:saved.capacity,instructor:saved.instructor} : courseView(c,state);
};

export function surveyRecipients(state, courseId) {
  const course = state.courses.find(c => c.id === courseId);
  if (!course) throw fail('교육과정을 찾을 수 없습니다.', 404);
  const applicants = state.apps.filter(a => a.courseId === courseId).map(a => {
    const phone = String(a.phone || '').replace(/[\s()-]/g,'');
    const status = a.cancellationRequest?.state === 'pending' ? '취소신청' : a.status;
    const eligible = ['승인','신청완료'].includes(status) && /^010\d{8}$/.test(phone);
    return {id:a.id,name:a.name,employeeId:a.employeeId,company:a.company || '',department:a.department || '',
      phone,status,eligible,reason:eligible ? '' : !['승인','신청완료'].includes(status) ? '현재 신청상태로는 발송할 수 없습니다.' : '휴대폰 번호를 확인하세요.'};
  });
  const contacts = (state._surveys?.contacts || []).filter(a => a.courseId === courseId).map(a => ({
    ...a,employeeId:'별도 발송 명단',status:'직접추가',eligible:/^010\d{8}$/.test(a.phone),reason:''
  }));
  return [...applicants,...contacts];
}

export function surveyInvitationText(course, origin, note = '') {
  const endDate=String(course.endDate||course.date||'').replaceAll('-','/');
  return '[태광러닝센터 | 교육 만족도 설문]\n「'+course.title+'」('+endDate+')'+
    '\n\n교육 개선을 위한 설문에 참여해 주세요. 약 1분 소요됩니다.\n아래 주소를 누르면 바로 응답할 수 있습니다.\n'+
    new URL('/survey?course='+encodeURIComponent(course.id),origin).href+(note?'\n\n'+note:'');
}

export function prepareSurveySms(state, input, origin) {
  if (!input || typeof input.courseId !== 'string' || !Array.isArray(input.applicationIds) ||
      input.applicationIds.length < 1 || input.applicationIds.length > 1000 ||
      input.applicationIds.some(id => typeof id !== 'string') ||
      typeof (input.note ?? '') !== 'string' || (input.note || '').length > 300 ||
      (input.text !== undefined && (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 1800))) throw fail('과정과 문자 발송 내용·대상을 확인하세요.');
  const course = state.courses.find(c => c.id === input.courseId);
  if (!course) throw fail('교육과정을 찾을 수 없습니다.',404);
  if (!isOpen(state,course)) throw fail('설문 접수를 연 뒤 안내 문자를 발송하세요.',409);
  const byId = new Map(surveyRecipients(state,course.id).map(a=>[a.id,a]));
  const selected = [...new Set(input.applicationIds)].map(id=>{
    const a=byId.get(id);
    if (!a || !a.eligible) throw fail('발송 대상의 과정·신청상태·연락처가 변경되었습니다. 명단을 새로고침하세요.',409);
    return a;
  });
  const text=input.text === undefined ? surveyInvitationText(course,origin,(input.note || '').trim()) : input.text;
  if (Buffer.byteLength(text,'utf8') > 2000) throw fail('문자 내용이 너무 깁니다. 내용을 줄여 주세요.');
  let image=null;
  if (input.image !== undefined && input.image !== null) {
    if (typeof input.image !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(input.image)) throw fail('QR 이미지를 다시 생성해 주세요.');
    image=Buffer.from(input.image.slice(input.image.indexOf(',')+1),'base64');
    if (image.length > 200*1024 || image.length < 4 || image[0]!==255 || image[1]!==216 || image.at(-2)!==255 || image.at(-1)!==217) throw fail('QR 이미지는 200KB 이하 JPG여야 합니다.');
  }
  return {messages:selected.map(a=>({to:a.phone,text})),image};
}

export function surveySummary(state, courseId, version) {
  const course = surveyCourses(state).find(c => c.id === courseId);
  if (!course) throw fail('교육과정을 찾을 수 없습니다.', 404);
  const form=formFor(state,courseId,version);
  if(!form)throw fail('설문 버전을 찾을 수 없습니다.',404);
  const responses = (state._surveys?.responses || []).filter(r => r.courseId === courseId && (r.version||1)===form.version);
  const questions = form.questions.map((text, index) => {
    const counts = [0, 0, 0, 0, 0];
    for (const response of responses) counts[response.ratings[index] - 1]++;
    const total = counts.reduce((sum, count) => sum + count, 0);
    const label=index===form.teacherIndex&&(form.teachers||[]).length===1?form.teachers[0].name+' 강사 · '+form.teacherPrompt:text;
    return {text:label, counts, average: total ? counts.reduce((sum, count, i) => sum + count * (i + 1), 0) / total : null,
      positive: total ? (counts[3] + counts[4]) / total * 100 : null};
  });
  const teacherResults=(form.teachers||[]).map(teacher=>{const scores=responses.map(r=>r.teacherRatings?.find(t=>t.instructorId===teacher.id)?.score??((form.teachers||[]).length===1?r.ratings[form.teacherIndex]:undefined)).filter(n=>Number.isFinite(n));return {...teacher,count:scores.length,average:scores.length?scores.reduce((a,b)=>a+b,0)/scores.length:null};});
  const approved = state.apps.filter(a => a.courseId === courseId && a.status === '승인' &&
    a.cancellationRequest?.state !== 'completed').length;
  return {course: {...savedCourseView(course,state),...((form.teachers||[]).length?{instructor:form.teachers.map(t=>t.name).join(' · ')}:{})}, open: state.courses.some(c=>c.id===courseId) && isOpen(state, course), count: responses.length, approved,
    form,teacherResults,epoch:epochFor(state,courseId),versions:versionsFor(state,courseId),totalCount:(state._surveys?.responses||[]).filter(r=>r.courseId===courseId).length,
    questions, textQuestions: form.textQuestions,
    overall: questions[form.overallIndex]?.average ?? null, applicability: questions[form.applicabilityIndex]?.average ?? null,teacherScore:questions[form.teacherIndex]?.average ?? null,
    comments: responses.map(r => ({submittedAt: r.submittedAt, application: r.application, improvement: r.improvement})),
    responses: responses.map(({submittedAt, ratings, application, improvement,teacherRatings}) => ({submittedAt, ratings, application, improvement,teacherRatings})),
    updatedAt: new Date().toISOString()};
}

export function createSurveyRoutes({storage, adminAuth, reply, origin}) {
  let cached = null, cachedAt = 0, pendingRead = null;
  let submissions = [], saving = false, flushTimer = null;
  const remember = state => {
    storage.remember(state);
    if (!cached || state.revision >= cached.revision) {cached=state;cachedAt=Date.now();}
    return cached;
  };
  const read = async () => {
    if (cached && Date.now() - cachedAt < 8000) return cached;
    if (!pendingRead) pendingRead = storage.store.call('admin').then(state => {
      // A read started before a completed save must not restore older data.
      return remember(state);
    }).finally(() => { pendingRead = null; });
    return pendingRead;
  };
  // Mobile participants often finish together. Commit a burst in one revision
  // instead of making each participant wait for all earlier Sheets round trips.
  async function flushSubmissions() {
    if (saving || !submissions.length) return;
    saving = true;
    const batch = submissions.splice(0, 100);
    let outcomes = [], checks = [];
    try {
      const savedState=await storage.mutate(async state => {
        outcomes = []; checks = [];
        state._surveys ||= {configs: [], responses: []};
        state._surveys.responses ||= [];
        let changed = false;
        for (const item of batch) {
          const entry = item.entry;
          try {
            if(item.change){
              const updated=item.change(state);
              outcomes.push({});checks.push(item.verifySaved);
              changed=updated!==false || changed;continue;
            }
            const course = state.courses.find(c => c.id === entry.courseId);
            if (!course) throw fail('교육과정을 찾을 수 없습니다.', 404);
            const activeForm=formFor(state,entry.courseId);
            validateAnswers(activeForm,entry);
            if((entry.epoch||0)!==epochFor(state,entry.courseId))throw fail('설문이 리셋되었습니다. 화면을 새로고침한 뒤 다시 응답하세요.',409);
            const existing = state._surveys.responses.find(r => r.id === entry.id);
            if (existing) {
              if (JSON.stringify(existing.ratings) !== JSON.stringify(entry.ratings) ||
                  existing.application !== entry.application || existing.improvement !== entry.improvement || JSON.stringify(existing.teacherRatings||[])!==JSON.stringify(entry.teacherRatings||[])) {
                throw fail('이 브라우저에서 이미 응답했습니다.', 409);
              }
              outcomes.push({duplicate: true}); checks.push(latest=>latest._surveys?.responses?.some(r=>r.id===entry.id)); continue;
            }
            if (!isOpen(state, course)) throw fail('현재 설문 접수가 종료되어 있습니다.', 409);
            if (state._surveys.responses.length >= 3000) throw fail('저장 한도에 도달했습니다. 교육 담당자에게 문의해 주세요.', 409);
            state._surveys.sessions ||= [];
            if (!state._surveys.sessions.some(c => c.id === course.id)) {
              state._surveys.sessions.push({...courseView(course,state),instructorId:course.instructorId || '',instructorIds:courseTeachers(state,course.id).map(i=>i.id)});
            }
            state._surveys.responses.push(entry);
            outcomes.push({duplicate: false}); checks.push(latest=>latest._surveys?.responses?.some(r=>r.id===entry.id)); changed = true;
          } catch (error) { outcomes.push({error}); }
        }
        return changed;
      }, latest => checks.every(check=>check(latest)),{surveyOnly:true});
      remember(savedState);
      batch.forEach((item, i) => outcomes[i].error ? item.reject(outcomes[i].error) : item.resolve({...outcomes[i],state:savedState}));
    } catch (error) { batch.forEach(item => item.reject(error)); }
    finally {
      saving = false;
      if (submissions.length) flushSubmissions();
    }
  }
  function scheduleFlush() {
    if (!flushTimer) flushTimer = setTimeout(() => {
      flushTimer = null; flushSubmissions();
    }, 25);
  }
  const enqueueJob = job => new Promise((resolve, reject) => {
    if (submissions.length >= 200) { reject(fail('응답이 몰리고 있습니다. 잠시 후 다시 제출해 주세요.', 503)); return; }
    submissions.push({...job, resolve, reject});
    if (!saving) scheduleFlush();
  });
  const enqueue = entry => enqueueJob({entry});
  // Contacts and anonymous responses share one committed revision when they
  // arrive together, rather than waiting for independent full-state writes.
  const enqueueChange = (change,verifySaved) => enqueueJob({change,verifySaved});
  return {async handle(req, res, url) {
    if (!url.pathname.startsWith('/api/surveys/')) return false;
    try {
      if (!storage.store.configured) throw fail('설문 저장소 연결을 확인해 주세요.', 503);
      const admin = url.pathname.startsWith('/api/surveys/admin');
      if (admin) {
        await adminAuth.ensureReady();
        if (!adminAuth.authenticated(req)) throw fail('관리자 로그인 후 이용하세요.', 401);
      }
      const id = url.searchParams.get('course') || '';
      if (req.method === 'GET') {
        const state = await read();
        if (url.pathname === '/api/surveys/admin/courses') {
          reply(res, 200, {courses: surveyCourses(state).map(c => ({...savedCourseView(c, state), open: isOpen(state, c)}))});
          return true;
        }
        if (url.pathname === '/api/surveys/admin/recipients') {
          const course=state.courses.find(c=>c.id===id);
          if (!course) throw fail('교육과정을 찾을 수 없습니다.',404);
          reply(res,200,{course:courseView(course,state),open:isOpen(state,course),
            message:surveyInvitationText(course,origin || url.origin),recipients:surveyRecipients(state,id)});
          return true;
        }
        if (url.pathname === '/api/surveys/admin/references') {
          const today = new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Seoul'});
          const references=[];
          for(const c of surveyCourses(state)){
            const records=new Map();
            for(const f of formsFor(state,c.id)){
              const summary=surveySummary(state,c.id,f.version);
              for(const teacher of summary.teacherResults){const previous=records.get(teacher.id);if(previous?.count&&!teacher.count)continue;records.set(teacher.id,{courseId:c.id,instructorId:teacher.id,title:summary.course.title,date:summary.course.date,surveyVersion:f.version,count:teacher.count,overall:summary.overall,teacherScore:teacher.average,phase:(c.endDate||c.date)<today?'완료':c.date===today?'교육 당일':'예정'});}
            }
            references.push(...records.values());
          }
          reply(res,200,{references});
          return true;
        }
        if (url.pathname === '/api/surveys/admin/results') {
          reply(res,200,surveySummary(state,id,url.searchParams.has('version')?Number(url.searchParams.get('version')):undefined));
          return true;
        }
        const course = state.courses.find(c => c.id === id);
        if (!course) throw fail('교육과정을 찾을 수 없습니다.', 404);
        const form=formFor(state,id);
        if(url.pathname==='/api/surveys/admin/design'){
          reply(res,200,{course:courseView(course,state),form,assignedTeachers:courseTeachers(state,id),epoch:epochFor(state,id),versions:versionsFor(state,id)});return true;
        }
        res.setHeader('Server-Timing','storage-mode;desc="'+(storage.store.supportsSurveyPatch?'survey-only':'standard')+'"');
        if (['/api/surveys/form','/api/surveys/admin/preview'].includes(url.pathname)) reply(res, 200, {
          course: courseView(course, state), open: url.pathname.endsWith('/preview') || isOpen(state, course),
          ...form,epoch:epochFor(state,id),simulation:url.pathname.endsWith('/preview')
        });
        else throw fail('요청 경로를 찾을 수 없습니다.', 404);
        return true;
      }
      if (req.method !== 'POST') throw fail('지원하지 않는 요청입니다.', 405);
      if (req.headers.origin && req.headers.origin !== (origin || url.origin)) throw fail('같은 사이트에서 응답해 주세요.', 403);
      if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw fail('JSON 요청만 허용합니다.', 415);
      const chunks = []; let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (admin?40000:12000)) throw fail('응답 내용이 너무 깁니다.', 413);
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { throw fail('응답 형식을 확인해 주세요.'); }
      if (!body || typeof body !== 'object') throw fail('응답 형식을 확인해 주세요.');
      const courseId = body.courseId;
      if (typeof courseId !== 'string' || courseId.length > 100) throw fail('교육과정을 확인해 주세요.');
      if(url.pathname==='/api/surveys/admin/design'){
        const input=body.form;
        if(!input||typeof input.title!=='string'||!input.title.trim()||input.title.length>160||typeof input.intro!=='string'||input.intro.length>1500||typeof input.teacherPrompt!=='string'||!input.teacherPrompt.trim()||input.teacherPrompt.length>300||!Array.isArray(input.questions)||input.questions.length<1||input.questions.length>20||!Array.isArray(input.textQuestions)||input.textQuestions.length>2||[...input.questions,...input.textQuestions].some(q=>typeof q!=='string'||!q.trim()||q.length>300))throw fail('설문 제목·안내문과 문항을 확인하세요. 평가는 1~20개, 서술형은 0~2개입니다.');
        for(const key of ['overallIndex','teacherIndex','applicabilityIndex'])if(!Number.isInteger(input[key])||input[key]<(key==='overallIndex'?0:-1)||input[key]>=input.questions.length)throw fail('분석 지표에 연결할 문항을 확인하세요.');
        const fields={title:input.title.trim(),intro:input.intro.trim(),teacherPrompt:input.teacherPrompt.trim(),questions:input.questions.map(q=>q.trim()),textQuestions:input.textQuestions.map(q=>q.trim()),overallIndex:input.overallIndex,teacherIndex:input.teacherIndex,applicabilityIndex:input.applicabilityIndex};
        let version;
        const state=await storage.mutate(latest=>{
          if(!latest.courses.some(c=>c.id===courseId))throw fail('교육과정을 찾을 수 없습니다.',404);
          const current=formFor(latest,courseId);
          fields.teachers=courseTeachers(latest,courseId);
          if(Object.keys(fields).every(key=>JSON.stringify(current[key])===JSON.stringify(fields[key]))){version=current.version;return false;}
          if(body.baseVersion!==current.version)throw fail('다른 담당자가 설문을 수정했습니다. 최신 설문을 다시 불러오세요.',409);
          latest._surveys ||= {configs:[],responses:[]};latest._surveys.forms ||= [];
          if(latest._surveys.forms.length>=500)throw fail('설문 버전 저장 한도에 도달했습니다.',409);
          version=current.version+1;latest._surveys.forms.push({courseId,version,...fields,createdAt:new Date().toISOString()});
        },latest=>{const saved=formFor(latest,courseId,version);return saved&&Object.keys(fields).every(key=>JSON.stringify(saved[key])===JSON.stringify(fields[key]));},{surveyOnly:true});
        remember(state);reply(res,200,{ok:true,form:formFor(state,courseId,version)});return true;
      }
      if(url.pathname==='/api/surveys/admin/reset'){
        if(typeof body.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(body.requestId))throw fail('리셋 요청을 확인하세요.');
        let deleted=0;
        const state=await storage.mutate(latest=>{
          const course=surveyCourses(latest).find(c=>c.id===courseId);if(!course)throw fail('교육과정을 찾을 수 없습니다.',404);
          const current=configFor(latest,courseId)||{courseId};
          if(current.resetRequestId===body.requestId)return false;
          const count=(latest._surveys?.responses||[]).filter(r=>r.courseId===courseId).length;
          if(body.confirmTitle!==course.title||body.expectedEpoch!==epochFor(latest,courseId)||body.expectedTotal!==count)throw fail('과정 또는 응답 수가 변경되었습니다. 새로고침 후 다시 확인하세요.',409);
          latest._surveys ||= {configs:[],responses:[]};deleted=count;
          latest._surveys.responses=(latest._surveys.responses||[]).filter(r=>r.courseId!==courseId);
          latest._surveys.configs=(latest._surveys.configs||[]).filter(c=>c.courseId!==courseId);
          latest._surveys.configs.push({...current,courseId,epoch:(current.epoch||0)+1,resetRequestId:body.requestId,resetAt:new Date().toISOString()});
        },latest=>configFor(latest,courseId)?.resetRequestId===body.requestId,{surveyOnly:true});
        remember(state);reply(res,200,{ok:true,deleted,epoch:epochFor(state,courseId)});return true;
      }
      if(url.pathname==='/api/surveys/admin/simulate'){
        const state=await read();if(!state.courses.some(c=>c.id===courseId))throw fail('교육과정을 찾을 수 없습니다.',404);
        const form=formFor(state,courseId);validateAnswers(form,body);
        if((body.epoch||0)!==epochFor(state,courseId))throw fail('설문이 변경되었습니다. 미리보기를 새로 열어 주세요.',409);
        for(const key of ['application','improvement'])if(body[key]!==undefined&&(typeof body[key]!=='string'||body[key].length>1000))throw fail('서술형 응답은 1,000자 이내로 입력하세요.');
        reply(res,200,{ok:true,simulation:true,average:body.ratings.reduce((a,b)=>a+b,0)/body.ratings.length});return true;
      }
      if(url.pathname==='/api/surveys/admin/contacts/delete'){
        if(typeof body.contactId!=='string'||!/^manual-[a-zA-Z0-9-]{16,80}$/.test(body.contactId))throw fail('삭제할 직접추가 명단을 확인하세요.');
        let deleted=false;
        const {state:savedState}=await enqueueChange(state=>{
          if(!state.courses.some(c=>c.id===courseId))throw fail('교육과정을 찾을 수 없습니다.',404);
          const contact=state._surveys?.contacts?.find(a=>a.id===body.contactId);
          if(!contact){deleted=false;return false;}
          if(contact.courseId!==courseId)throw fail('현재 과정의 직접추가 명단만 삭제할 수 있습니다.',404);
          state._surveys.contacts=state._surveys.contacts.filter(a=>a.id!==body.contactId);deleted=true;
        },latest=>!latest._surveys?.contacts?.some(a=>a.id===body.contactId&&a.courseId===courseId));
        const course=savedState.courses.find(c=>c.id===courseId);
        const roster={course:courseView(course,savedState),open:isOpen(savedState,course),message:surveyInvitationText(course,origin||url.origin),recipients:surveyRecipients(savedState,courseId)};
        reply(res,200,{ok:true,deleted,roster});return true;
      }
      if (url.pathname === '/api/surveys/admin/contacts') {
        const fields = {};
        for (const key of ['name','company','department','phone']) {
          if (typeof body[key] !== 'string' || body[key].length > (key === 'phone' ? 30 : 100)) throw fail('이름·회사·부서·휴대폰 번호를 확인하세요.');
          fields[key] = body[key].trim();
        }
        fields.phone = fields.phone.replace(/[\s()-]/g,'');
        if (!fields.name || !fields.company || !fields.department || !/^010\d{8}$/.test(fields.phone)) throw fail('이름·회사·부서를 입력하고 010으로 시작하는 휴대폰 번호 11자리를 확인하세요.');
        if (typeof body.requestId !== 'string' || !/^[a-zA-Z0-9-]{16,80}$/.test(body.requestId)) throw fail('저장 요청을 다시 작성하세요.');
        const contact = {id:'manual-'+body.requestId,courseId,...fields,createdAt:new Date().toISOString()};
        let savedContact,duplicate;
        const started=performance.now();
        const {state:savedState}=await enqueueChange(state => {
          if (!state.courses.some(c => c.id === courseId)) throw fail('교육과정을 찾을 수 없습니다.',404);
          state._surveys ||= {configs:[],responses:[]};
          state._surveys.contacts ||= [];
          const existing = state._surveys.contacts.find(a => a.id === contact.id || (a.courseId === courseId && a.phone === fields.phone));
          if (existing) {
            if (existing.courseId !== courseId || Object.keys(fields).some(key => existing[key] !== fields[key])) throw fail('이미 저장된 번호 또는 요청입니다. 명단을 확인해 주세요.',409);
            savedContact=existing;duplicate=true;return false;
          }
          if (state._surveys.contacts.length >= 3000) throw fail('별도 명단 저장 한도에 도달했습니다.',409);
          state._surveys.contacts.push(contact);savedContact=contact;duplicate=false;
        }, latest => latest._surveys?.contacts?.some(a => a.id === savedContact?.id && a.courseId === courseId && Object.keys(fields).every(key => a[key] === fields[key])));
        const course=savedState.courses.find(c=>c.id===courseId);
        const roster={course:courseView(course,savedState),open:isOpen(savedState,course),
          message:surveyInvitationText(course,origin || url.origin),recipients:surveyRecipients(savedState,courseId)};
        // Return the committed roster directly. A second Sheets read delays the
        // save confirmation without providing a stronger durability guarantee.
        res.setHeader('Server-Timing','contact-save;dur='+(performance.now()-started).toFixed(1));
        reply(res,200,{ok:true,duplicate,contact:savedContact,roster});return true;
      }
      if (url.pathname === '/api/surveys/admin/config') {
        if (typeof body.open !== 'boolean') throw fail('접수 상태를 확인해 주세요.');
        const savedState=await storage.mutate(async state => {
          if (!state.courses.some(c => c.id === courseId)) throw fail('교육과정을 찾을 수 없습니다.', 404);
          state._surveys ||= {configs: [], responses: []};
          const current=configFor(state,courseId);
          state._surveys.configs = (state._surveys.configs || []).filter(c => c.courseId !== courseId);
          state._surveys.configs.push({...current,courseId, open: body.open});
        },undefined,{surveyOnly:true});
        remember(savedState); reply(res, 200, {ok: true}); return true;
      }
      if (url.pathname !== '/api/surveys/submit') throw fail('요청 경로를 찾을 수 없습니다.', 404);
      if (body.teacherRatings!==undefined&&(!Array.isArray(body.teacherRatings)||body.teacherRatings.length>50))throw fail('강사 평가 형식을 확인하세요.');
      if (!Number.isInteger(body.version) || body.version<1 || !Number.isInteger(body.epoch??0) || (body.epoch??0)<0 || !Array.isArray(body.ratings) ||
          body.ratings.length<1 || body.ratings.length>20 ||
          body.ratings.some(r => !Number.isInteger(r) || r < 1 || r > 5)) throw fail('모든 평가 문항에 1~5점을 선택해 주세요.');
      if (typeof body.responseId !== 'string' || !/^[a-f0-9]{32}$/.test(body.responseId)) throw fail('응답 식별자를 확인해 주세요.');
      const text = key => {
        const value = body[key] ?? '';
        if (typeof value !== 'string' || value.length > 1000) throw fail('서술형 응답은 1,000자 이내로 입력해 주세요.');
        return value.trim();
      };
      const epoch=body.epoch||0;
      const key=body.version===1&&epoch===0?courseId:courseId+':v'+body.version+':e'+epoch;
      const entry = {id: crypto.createHash('sha256').update(key + ':' + body.responseId).digest('hex'),
        courseId, version:body.version,epoch, ratings: body.ratings,...(body.teacherRatings===undefined?{}:{teacherRatings:body.teacherRatings.map(t=>({instructorId:t?.instructorId,score:t?.score}))}),
        application: text('application'), improvement: text('improvement'), submittedAt: new Date().toISOString()};
      const started = performance.now();
      const result = await enqueue(entry);
      res.setHeader('Server-Timing', 'survey;dur=' + (performance.now() - started).toFixed(1));
      reply(res, 200, {ok: true, duplicate: result.duplicate}); return true;
    } catch (error) {
      reply(res, error.status || 503, {error: error.message || '설문 처리 중 오류가 발생했습니다.'});
      return true;
    }
  }};
}
