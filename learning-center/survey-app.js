(() => {
  'use strict';
  const app = document.getElementById('surveyApp');
  const params = new URLSearchParams(location.search);
  const admin = params.get('admin') === '1';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const date = value => value ? new Date(value).toLocaleString('ko-KR', {timeZone:'Asia/Seoul'}) : '';
  const score = value => value === null ? '—' : Number(value).toFixed(2);
  const labels = ['전혀 그렇지 않다','그렇지 않다','보통이다','그렇다','매우 그렇다'];
  const readLocal = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const writeLocal = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
  async function api(path, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 110000);
    try {
      const response = await fetch('/api/surveys/' + path, {...options, signal:controller.signal, cache:'no-store'});
      const data = await response.json();
      if (!response.ok) throw Object.assign(Error(data.error || '요청을 처리하지 못했습니다.'), {status:response.status});
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw Error('연결이 지연되고 있습니다. 입력 내용은 유지됩니다. 다시 시도해 주세요.');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  const post = (path, data) => api(path, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  function download(blob, filename) {
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = filename; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async function learner() {
    const courseId = params.get('course');
    if (!courseId) throw Error('교육 담당자가 안내한 과정별 설문 링크 또는 QR로 접속해 주세요.');
    const simulation=params.get('preview')==='1';
    const data = await api((simulation?'admin/preview':'form')+'?course=' + encodeURIComponent(courseId));
    document.title = data.title+' | ' + data.course.title;
    const prefix = 'hrd-survey-v1-' + courseId+((data.version===1&&!data.epoch)?'':'-v'+data.version+'-e'+data.epoch);
    let responseId = readLocal(prefix + '-id');
    if (!/^[a-f0-9]{32}$/.test(responseId || '')) {
      responseId = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('');
      writeLocal(prefix + '-id', responseId);
    }
    const heading = '<div class="surface"><p class="brand">태광러닝센터</p><h1>'+esc(data.title)+'</h1>'+(simulation?'<p class="notice"><strong>관리자 시뮬레이션</strong> · 실제 응답과 분석 결과에는 저장되지 않습니다. 같은 기기에서 반복할 수 있습니다.</p>':'')+'<p><strong>' +
      esc(data.course.title) + '</strong></p><p class="muted">교육일 ' + esc(data.course.date) + ' · 강사 ' + esc(data.course.instructor) + ' · 응답 약 3분</p></div>';
    const complete = () => {
      if(simulation){app.innerHTML=heading+'<section class="surface" role="status"><h2>시뮬레이션을 완료했습니다.</h2><p>실제 설문 응답과 집계에는 반영되지 않았습니다.</p><button id="repeatSimulation" class="primary">다시 시뮬레이션</button></section>';document.getElementById('repeatSimulation').onclick=()=>learner().catch(error=>{app.textContent=error.message;});return;}
      app.innerHTML = heading + '<section class="surface" role="status"><h2>응답이 저장되었습니다.</h2><p>참여해 주셔서 감사합니다. 의견은 앞으로의 교육 개선에 활용하겠습니다.</p><a class="button" href="/">교육 과정 목록</a></section>';
    };
    if (!simulation && readLocal(prefix + '-done') === '1') { complete(); return; }
    if (!data.open) {
      app.innerHTML = heading + '<section class="surface"><h2>현재 설문 접수가 종료되어 있습니다.</h2><p>교육 담당자의 안내를 확인해 주세요.</p></section>';
      return;
    }
    app.innerHTML = heading + '<p class="notice survey-intro">'+esc(data.intro)+'</p><form class="surface" id="responseForm"><p class="notice">익명으로 응답합니다. 이름·사번·이메일·휴대폰 번호를 입력하지 마세요. 서술 의견에도 개인을 식별할 수 있는 내용은 적지 말아 주세요.</p><p class="muted">평가 문항은 필수이며, 서술형은 선택입니다. 1점 전혀 그렇지 않다 ~ 5점 매우 그렇다</p>' +
      data.questions.map((q, i) => '<fieldset><legend>' + esc(i===data.teacherIndex&&data.teachers?.length?(data.teachers.length===1?data.teachers[0].name+' 강사 · '+data.teacherPrompt:'강사진 전반 · '+q):q) + ' <span class="required">필수</span></legend><div class="rating">' +
        labels.map((label,j) => '<label><input type="radio" name="q' + i + '" value="' + (j+1) + '" required><span><b>' + (j+1) + '</b>' + label + '</span></label>').join('') + '</div></fieldset>').join('') +
      ((data.teachers||[]).length>1||data.teacherIndex<0?(data.teachers||[]).map((teacher,i)=>'<fieldset><legend>'+esc(teacher.name)+' 강사 · '+esc(data.teacherPrompt)+' <span class="required">필수 · 강사별 평가</span></legend><div class="rating">'+labels.map((label,j)=>'<label><input type="radio" name="teacher'+i+'" value="'+(j+1)+'" required><span><b>'+(j+1)+'</b>'+label+'</span></label>').join('')+'</div></fieldset>').join(''):'')+
      data.textQuestions.map((q,i) => '<label class="text-question" for="comment' + i + '">' + esc(q) + ' <span class="muted">선택</span></label><textarea id="comment' + i + '" name="' + (i ? 'improvement' : 'application') + '" maxlength="1000" placeholder="1,000자 이내"></textarea>').join('') +
      '<div class="submit-row"><p id="submitStatus" role="status" aria-live="polite"></p><button class="primary" id="submitResponse">응답 제출</button></div></form>';
    const form = document.getElementById('responseForm'), status = document.getElementById('submitStatus');
    let draft = {};
    try { if(!simulation)draft = JSON.parse(readLocal(prefix + '-draft') || '{}'); } catch {}
    for (const input of form.querySelectorAll('input,textarea')) {
      if (input.type === 'radio') input.checked = draft[input.name] === input.value;
      else input.value = draft[input.name] || '';
    }
    const snapshot = () => Object.fromEntries(new FormData(form));
    form.addEventListener('input', () => {if(!simulation)writeLocal(prefix + '-draft', JSON.stringify(snapshot()));});
    let submitting = false;
    form.onsubmit = async event => {
      event.preventDefault();
      if (submitting || !form.reportValidity()) return;
      submitting = true;
      const button = document.getElementById('submitResponse');
      button.disabled = true; button.setAttribute('aria-busy','true');
      button.innerHTML = '<span class="save-spinner" aria-hidden="true"></span> 응답 저장 중…';
      status.className = '';
      status.textContent = '저장이 완료될 때까지 잠시 기다려 주세요.';
      const started = Date.now();
      const progress = setInterval(() => {
        status.textContent = '응답 저장 중 · ' + Math.floor((Date.now()-started)/1000) + '초';
      }, 1000);
      const values = snapshot();
      try {
        await post(simulation?'admin/simulate':'submit', {courseId, responseId, version:data.version,epoch:data.epoch,
          ratings:data.questions.map((_,i) => Number(values['q'+i])),teacherRatings:(data.teachers||[]).map((teacher,i)=>({instructorId:teacher.id,score:Number(values[(data.teachers.length===1&&data.teacherIndex>=0)?'q'+data.teacherIndex:'teacher'+i])})), application:values.application, improvement:values.improvement});
        if(!simulation){writeLocal(prefix + '-done', '1'); writeLocal(prefix + '-draft', '{}');} complete();
      } catch (error) {
        status.className = 'error'; status.textContent = error.message;
        button.disabled = false; button.textContent = '응답 제출'; submitting = false;
      } finally { clearInterval(progress); button.removeAttribute('aria-busy'); }
    };
  }
  function metrics(data) {
    return '<div class="metrics">' + [
      ['응답 수',data.count,'건'],['전체 만족도',score(data.overall),'/ 5점'],
      ['업무 활용 가능성',score(data.applicability),'/ 5점'],
      ['응답률',data.approved ? (data.count/data.approved*100).toFixed(1) : '—','%']
    ].map(([label,value,unit]) => '<div class="metric"><span>'+label+'</span><strong>'+value+' <small>'+unit+'</small></strong></div>').join('') +
      '</div><p class="muted">응답률은 현재 승인 인원 '+data.approved+'명 기준입니다. 익명 응답이므로 개인별 참여 여부는 확인하지 않습니다.</p>';
  }
  function results(data, report = false) {
    const teachers=data.teacherResults?.length?'<section class="surface"><h2>투입 강사별 반응 평가</h2><div class="table-scroll"><table><thead><tr><th>강사명</th><th>평가 응답</th><th>평균</th></tr></thead><tbody>'+data.teacherResults.map(t=>'<tr><td>'+esc(t.name)+'</td><td>'+t.count+'건</td><td>'+score(t.average)+' / 5점</td></tr>').join('')+'</tbody></table></div></section>':'';
    return metrics(data) + teachers+'<section class="surface"><h2>문항별 평가</h2>' +
      (!data.count ? '<p class="notice">아직 응답이 없습니다. 접수된 응답부터 집계합니다.</p>' : '') +
      '<div class="table-scroll"><table><thead><tr><th>평가 문항</th><th>평균 / 5점</th><th>긍정 응답률</th></tr></thead><tbody>' +
      data.questions.map(q => '<tr><td>'+esc(q.text)+'</td><td>'+score(q.average)+'</td><td>'+(q.positive===null?'—':q.positive.toFixed(1)+'%')+'</td></tr>').join('') +
      '</tbody></table></div><p class="muted">긍정 응답률은 4점·5점 응답의 비율입니다. 전체 만족도는 첫 번째 문항의 평균입니다.</p></section>' +
      '<section class="surface '+(report?'print-break':'')+'"><h2>점수별 응답 분포</h2><div class="results-grid">' +
      data.questions.map(q => '<article class="question-chart"><h3>'+esc(q.text)+'</h3><div class="chart-meta">평균 '+score(q.average)+' / 5점</div>' +
        q.counts.map((n,i) => '<div class="bar-row"><span>'+(i+1)+'점</span><div class="bar-track" aria-hidden="true"><div class="bar score-'+(i+1)+'" style="width:'+(data.count?n/data.count*100:0)+'%"></div></div><span>'+n+'명 · '+(data.count?Math.round(n/data.count*100):0)+'%</span></div>').join('') + '</article>').join('') +
      '</div></section><section class="surface '+(report?'print-break':'')+'"><h2>서술 의견</h2>' +
      data.textQuestions.map((question,i) => '<h3>'+esc(question)+'</h3>' +
        (data.comments.filter(c => i?c.improvement:c.application).map(c => '<div class="comment-item">'+esc(i?c.improvement:c.application)+'</div>').join('') || '<p class="muted">등록된 의견이 없습니다.</p>')).join('') +
      '<p class="muted">서술 의견은 응답 원문입니다. 보고자료를 배포하기 전 개인정보 포함 여부를 검토해 주세요.</p></section>';
  }
  function csv(data) {
    const safe = value => '"' + String(value ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""') + '"';
    const rows = [['응답일시(KST)',...data.questions.map(q=>q.text),...(data.teacherResults||[]).map(t=>t.name+' 강사 평가'),...data.textQuestions],
      ...data.responses.map(r => [date(r.submittedAt),...r.ratings,...(data.teacherResults||[]).map(t=>r.teacherRatings?.find(x=>x.instructorId===t.id)?.score??(data.teacherResults.length===1?r.ratings[data.form.teacherIndex]:'')),...data.textQuestions.map((_,i)=>i?r.improvement:r.application)])];
    download(new Blob(['\uFEFF'+rows.map(row=>row.map(safe).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}), '교육만족도_응답데이터.csv');
  }
  let qrLoader;
  function loadQr() {
    return qrLoader ||= new Promise((resolve,reject) => {
      if (window.qrcode) { resolve(window.qrcode); return; }
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
      script.onload = () => resolve(window.qrcode);
      script.onerror = () => { qrLoader = null; reject(Error('QR 생성 파일을 불러오지 못했습니다. 접속 주소를 이용하거나 새로고침해 주세요.')); };
      document.head.append(script);
    });
  }
  async function drawQr(canvas, url) {
    const factory = await loadQr(), qr = factory(0,'M'); qr.addData(url); qr.make();
    const count = qr.getModuleCount(), unit = 16, size = (count+8)*unit;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d'); ctx.fillStyle='#fff'; ctx.fillRect(0,0,size,size); ctx.fillStyle='#000';
    for(let row=0;row<count;row++) for(let col=0;col<count;col++) if(qr.isDark(row,col)) ctx.fillRect((col+4)*unit,(row+4)*unit,unit,unit);
  }
  function surveyEditorMarkup(){
    return '<section class="surface no-print"><details id="surveyDesigner"><summary>과정별 설문 만들기·수정</summary><p class="muted">선택한 과정에만 적용됩니다. 저장하면 새 설문 버전이 생성되며 이전 응답은 버전별로 보관됩니다. 5점 척도 문항은 1~20개, 서술형은 0~2개를 입력할 수 있습니다.</p><form id="surveyDesignForm"><label class="text-question" for="surveyDesignTitle">설문 제목</label><input class="design-input" id="surveyDesignTitle" maxlength="160" required><label class="text-question" for="surveyDesignIntro">설문 안내문</label><textarea id="surveyDesignIntro" maxlength="1500" rows="3"></textarea><label class="text-question" for="surveyDesignQuestions">평가 문항 · 한 줄에 한 문항</label><textarea id="surveyDesignQuestions" rows="10" required></textarea><label class="text-question" for="surveyDesignTextQuestions">서술형 문항 · 한 줄에 한 문항</label><textarea id="surveyDesignTextQuestions" rows="3"></textarea><label class="text-question" for="surveyTeacherPrompt">강사별 평가 문구 · 이름은 자동 표시</label><input class="design-input" id="surveyTeacherPrompt" maxlength="300" required><div class="design-role-grid"><label>전체 만족도 지표<select id="surveyOverallIndex"></select></label><label>강사 평가 지표<select id="surveyTeacherIndex"></select></label><label>업무 활용 지표<select id="surveyApplicabilityIndex"></select></label></div><div class="toolbar"><button id="saveSurveyDesign" class="primary" type="submit">설문 저장·새 버전 만들기</button><button id="reloadSurveyDesign" type="button">저장된 문항 불러오기</button><a id="previewSurveyDesign" class="button" target="_blank" rel="noopener">미리보기·반복 시뮬레이션</a></div><p id="surveyAssignedTeachers" class="notice"></p><p class="muted">시뮬레이션은 저장된 최신 문항으로 진행하며 실제 집계에는 포함되지 않습니다.</p><p id="surveyDesignStatus" role="status" aria-live="polite"></p></form></details></section>';
  }
  function installSurveyDesigner(select,onSaved){
    const node=id=>document.getElementById(id),details=node('surveyDesigner'),status=node('surveyDesignStatus');
    const title=node('surveyDesignTitle'),intro=node('surveyDesignIntro'),teacherPrompt=node('surveyTeacherPrompt'),questions=node('surveyDesignQuestions'),textQuestions=node('surveyDesignTextQuestions');
    const roles=['overallIndex','teacherIndex','applicabilityIndex'],roleNodes=['surveyOverallIndex','surveyTeacherIndex','surveyApplicabilityIndex'].map(node);
    const lines=value=>value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    let loaded=null,sequence=0,saving=false;
    const redrawRoles=values=>roleNodes.forEach((control,i)=>{const chosen=values?values[roles[i]]:Number(control.value);control.innerHTML=(i?'<option value="-1">미사용</option>':'')+lines(questions.value).map((q,j)=>'<option value="'+j+'">'+(j+1)+'. '+esc(q)+'</option>').join('');control.value=String(chosen);if(control.value==='')control.value=i?'-1':'0';});
    const load=async()=>{
      if(saving)return;const id=select.value,request=++sequence;loaded=null;node('saveSurveyDesign').disabled=true;status.textContent='과정별 설문을 불러오고 있습니다.';
      node('previewSurveyDesign').href='/survey?preview=1&course='+encodeURIComponent(id);
      try{const result=await api('admin/design?course='+encodeURIComponent(id));if(request!==sequence||id!==select.value)return;loaded=result;node('surveyAssignedTeachers').textContent='현재 과정 투입강사: '+(result.assignedTeachers.map(t=>t.name).join(' · ')||'미지정')+' · 설문 저장 시 강사별 이름 평가가 자동 반영됩니다.';title.value=result.form.title;intro.value=result.form.intro;teacherPrompt.value=result.form.teacherPrompt;questions.value=result.form.questions.join('\n');textQuestions.value=result.form.textQuestions.join('\n');redrawRoles(result.form);status.textContent='현재 버전 '+result.form.version+' · 문항 수정 후 저장하세요.';node('saveSurveyDesign').disabled=false;}
      catch(error){if(request===sequence)status.textContent=error.message;}
    };
    questions.oninput=()=>redrawRoles();details.ontoggle=()=>{if(details.open&&!loaded)load();};node('reloadSurveyDesign').onclick=load;
    node('surveyDesignForm').onsubmit=async event=>{
      event.preventDefault();if(saving||!loaded||select.disabled)return;
      const form={title:title.value.trim(),intro:intro.value.trim(),teacherPrompt:teacherPrompt.value.trim(),questions:lines(questions.value),textQuestions:lines(textQuestions.value)};roles.forEach((key,i)=>form[key]=Number(roleNodes[i].value));
      if(!form.title||form.questions.length<1||form.questions.length>20||form.textQuestions.length>2||[...form.questions,...form.textQuestions].some(q=>q.length>300)){status.textContent='제목과 문항을 확인하세요. 평가 1~20개, 서술형 0~2개, 문항당 300자 이내입니다.';return;}
      const id=select.value;const controls=[select,title,intro,teacherPrompt,questions,textQuestions,...roleNodes,node('saveSurveyDesign'),node('reloadSurveyDesign')];saving=true;controls.forEach(c=>c.disabled=true);status.textContent='설문을 저장하고 있습니다.';
      try{const result=await post('admin/design',{courseId:id,baseVersion:loaded.form.version,form});loaded.form=result.form;status.textContent='저장 완료 · 버전 '+result.form.version+' · 미리보기에서 반복 시뮬레이션할 수 있습니다.';await onSaved();}
      catch(error){status.textContent=error.message;}
      finally{saving=false;controls.forEach(c=>c.disabled=false);}
    };
    return ()=>{sequence++;loaded=null;title.value='';intro.value='';teacherPrompt.value='';questions.value='';textQuestions.value='';node('saveSurveyDesign').disabled=true;node('previewSurveyDesign').href='/survey?preview=1&course='+encodeURIComponent(select.value);if(details.open)load();};
  }
  function installSurveySms(select, qrImage) {
    const section=document.getElementById('surveySms');
    const rows=document.getElementById('surveySmsRows'),status=document.getElementById('surveySmsStatus');
    const send=document.getElementById('sendSurveySms'),body=document.getElementById('surveySmsBody');
    const panel=document.getElementById('surveySmsPanel'),launch=document.getElementById('openSurveySms');
    const search=document.getElementById('surveySmsSearch'),filter=document.getElementById('surveySmsFilter');
    const selectAll=document.getElementById('surveySmsSelectAll'),attach=document.getElementById('surveySmsImage');
    const contactForm=document.getElementById('manualSurveyRecipientForm'),contactStatus=document.getElementById('manualSurveyRecipientStatus');
    const contactFields=['Name','Company','Department','Phone'].map(key=>document.getElementById('manualSurvey'+key));
    const contactSave=document.getElementById('saveManualSurveyRecipient');
    const selected=new Set();
    let metadata=null,sequence=0,campaign=null,sending=false,messageCourse=null,savingContact=false,contactRequest=null;
    const visible=()=>metadata?.recipients.filter(a=>(!filter.value||a.status===filter.value)&&
      [a.name,a.employeeId,a.company,a.department,a.phone].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()))||[];
    const chosen=()=>metadata?.recipients.filter(a=>selected.has(a.id)&&a.eligible)||[];
    const preview=()=>{
      const people=chosen(),numbers=new Set(people.map(a=>a.phone));
      document.getElementById('surveySmsSelection').textContent='선택 '+people.length+'명 · 중복 번호 제외 '+numbers.size+'건';
      document.getElementById('surveySmsPreview').textContent=body.value;
      const bytes=new TextEncoder().encode(body.value).length;
      document.getElementById('surveySmsLength').textContent=bytes+' / 2,000바이트';
      const eligible=visible().filter(a=>a.eligible);
      selectAll.checked=eligible.length>0&&eligible.every(a=>selected.has(a.id));
      selectAll.indeterminate=eligible.some(a=>selected.has(a.id))&&!selectAll.checked;
      send.disabled=sending||savingContact||!metadata?.open||!people.length||!body.value.trim()||bytes>2000||campaign?.complete===true;
    };
    const renderRows=()=>{
      const items=visible();
      rows.innerHTML=items.length?items.map(a=>'<tr><td><input type="checkbox" data-survey-recipient="'+esc(a.id)+'" aria-label="'+esc(a.name)+' 문자 발송 대상 선택" '+(selected.has(a.id)?'checked ':'')+(!a.eligible||campaign?'disabled ':'')+'></td><td>'+esc(a.name)+'<br><span class="muted">'+esc(a.employeeId)+'</span></td><td>'+esc(a.company)+' / '+esc(a.department)+'</td><td>'+esc(a.phone)+'<br><span class="muted">'+esc(a.reason)+'</span></td><td>'+esc(a.status)+'</td><td>'+(a.status==='직접추가'?'<button type="button" class="danger-button" data-delete-survey-contact="'+esc(a.id)+'" aria-label="'+esc(a.name)+' 직접추가 명단 삭제" '+(sending||savingContact||campaign?'disabled':'')+'>삭제</button>':'')+'</td></tr>').join(''):'<tr><td colspan="6">표시할 교육생이 없습니다.</td></tr>';
      rows.querySelectorAll('[data-survey-recipient]').forEach(box=>box.onchange=()=>{
        box.checked?selected.add(box.dataset.surveyRecipient):selected.delete(box.dataset.surveyRecipient);preview();
      });
      rows.querySelectorAll('[data-delete-survey-contact]').forEach(button=>button.onclick=()=>removeContact(button.dataset.deleteSurveyContact));
      preview();
    };
    const lock=value=>{
      for(const control of [select,search,filter,selectAll,body,attach,document.getElementById('resetSurveySmsBody'),document.getElementById('refreshSmsRecipients'),contactSave,...contactFields])control.disabled=value;
      rows.querySelectorAll('input').forEach(box=>box.disabled=value||!metadata?.recipients.find(a=>a.id===box.dataset.surveyRecipient)?.eligible);
      rows.querySelectorAll('[data-delete-survey-contact]').forEach(button=>button.disabled=value||Boolean(campaign));
    };
    async function removeContact(contactId){
      if(sending||savingContact||campaign)return;
      const person=metadata?.recipients.find(a=>a.id===contactId&&a.status==='직접추가');
      if(!person||!confirm(person.name+'님의 직접추가 명단을 현재 과정에서 삭제하시겠습니까?'))return;
      savingContact=true;lock(true);preview();status.textContent='직접추가 명단을 삭제하고 있습니다.';
      try{
        const result=await post('admin/contacts/delete',{courseId:select.value,contactId});
        sequence++;metadata=result.roster;
        const remaining=new Set(metadata.recipients.filter(a=>a.eligible).map(a=>a.id));
        for(const id of selected)if(!remaining.has(id))selected.delete(id);
        renderRows();status.textContent=result.deleted?'직접추가 명단을 삭제했습니다.':'이미 삭제된 명단입니다. 최신 목록을 반영했습니다.';
      }catch(error){status.textContent=error.message;}
      finally{savingContact=false;lock(false);preview();}
    }
    const load=async()=>{
      if(sending||savingContact||campaign)return;
      const id=select.value,request=++sequence;
      selected.clear();metadata=null;renderRows();status.textContent='교육생 명단을 불러오고 있습니다.';
      try{
        const result=await api('admin/recipients?course='+encodeURIComponent(id));
        if(request!==sequence||id!==select.value)return;
        metadata=result;
        if(messageCourse!==id){body.value=result.message;messageCourse=id;}
        renderRows();status.textContent=result.open?'발송할 교육생을 선택해 주세요.':'현재 설문 접수가 종료되어 있습니다. 설문 접수를 연 뒤 명단을 새로고침하세요.';
      }catch(error){if(request===sequence)status.textContent=error.message;}
    };
    const reset=()=>{
      if(sending||savingContact)return;
      if(campaign&&!confirm('접수 내역을 확인하셨습니까? 같은 대상에게 다시 보내면 중복 문자가 발송될 수 있습니다. 새 발송을 작성하시겠습니까?'))return;
      campaign=null;selected.clear();lock(false);send.textContent='선택 교육생에게 발송';status.textContent='';renderRows();load();
    };
    contactFields.forEach(field=>field.oninput=()=>{contactRequest=null;});
    contactForm.onsubmit=async event=>{
      event.preventDefault();
      if(sending||savingContact||campaign)return;
      const courseId=select.value;
      contactRequest ||= crypto.randomUUID();
      const payload={courseId,requestId:contactRequest};
      ['name','company','department','phone'].forEach((key,i)=>payload[key]=contactFields[i].value.trim());
      savingContact=true;lock(true);preview();contactSave.textContent='저장 중…';contactStatus.textContent='명단을 저장하고 있습니다.';
      try{
        const result=await post('admin/contacts',payload);
        contactFields.forEach(field=>field.value='');contactRequest=null;
        // The server returns the roster only after the Sheets save succeeds.
        // Apply it immediately instead of waiting for a second full read.
        sequence++;metadata=result.roster;selected.clear();
        if(messageCourse!==courseId){body.value=metadata.message;messageCourse=courseId;}
        filter.value='직접추가';search.value='';renderRows();
        status.textContent=metadata.open?'발송할 교육생을 선택해 주세요.':'현재 설문 접수가 종료되어 있습니다. 설문 접수를 연 뒤 명단을 새로고침하세요.';
        contactStatus.textContent=result.duplicate?'이미 저장된 명단입니다. 아래 직접추가 목록에서 확인하세요.':'저장했습니다. 아래 직접추가 목록에서 체크한 뒤 발송해 주세요.';
      }catch(error){contactStatus.textContent=error.message;}
      finally{savingContact=false;lock(false);contactSave.textContent='명단 저장';preview();}
    };
    selectAll.onchange=()=>{for(const a of visible().filter(a=>a.eligible))selectAll.checked?selected.add(a.id):selected.delete(a.id);renderRows();};
    search.oninput=filter.onchange=()=>{selected.clear();renderRows();};
    body.oninput=preview;attach.onchange=preview;
    document.getElementById('resetSurveySmsBody').onclick=()=>{
      if(metadata){body.value=metadata.message;preview();}
    };
    document.getElementById('refreshSmsRecipients').onclick=load;
    document.getElementById('newSurveySms').onclick=reset;
    section.ontoggle=()=>{
      panel.hidden=!section.open;launch.setAttribute('aria-expanded',String(section.open));
      if(section.open&&!metadata)load();
    };
    launch.onclick=()=>{
      section.open=!section.open;panel.hidden=!section.open;
      launch.setAttribute('aria-expanded',String(section.open));
      if(section.open)panel.scrollIntoView?.({behavior:'smooth',block:'nearest'});
    };
    send.onclick=async()=>{
      if(sending||savingContact)return;
      if(!campaign){
        const people=chosen();if(!people.length||!metadata?.open)return;
        if(!body.value.trim()||new TextEncoder().encode(body.value).length>2000){status.textContent='문자 내용을 2,000바이트 이내로 입력하세요.';return;}
        let image=null;
        try{if(attach.checked)image=qrImage();}
        catch(error){status.textContent=error.message;return;}
        if(!confirm('선택 '+people.length+'명 중 중복 번호를 제외한 '+new Set(people.map(a=>a.phone)).size+'건에 '+(image?'QR 이미지와 설문 주소를 MMS로':'설문 주소를 문자로')+' 발송하시겠습니까? SOLAPI 발송 요금이 발생합니다.'))return;
        campaign={id:crypto.randomUUID(),payload:{courseId:select.value,applicationIds:people.map(a=>a.id).sort(),text:body.value,image}};
      }
      sending=true;lock(true);send.disabled=true;send.textContent='문자 발송 접수 중…';
      document.getElementById('newSurveySms').disabled=true;
      status.textContent='접수 결과를 확인하고 있습니다. 화면을 유지해 주세요.';
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),90000);
      try{
        const response=await fetch('/api/sms/survey',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','Idempotency-Key':campaign.id},body:JSON.stringify(campaign.payload),signal:controller.signal});
        const result=await response.json();
        if(!response.ok)throw Object.assign(Error(result.error||'문자 발송 접수를 확인하지 못했습니다.'),{uncertain:result.uncertain===true});
        campaign.complete=true;send.textContent='발송 접수 완료';
        status.textContent='접수 성공 '+result.accepted+'건 · 실패 '+result.failed+'건\n그룹 ID: '+(result.groupId||'-')+
          '\n최종 수신 결과는 SOLAPI 발송 내역에서 확인하세요.'+(result.failures?.length?'\n'+result.failures.map(f=>f.to+': '+f.reason).join('\n'):'');
      }catch(error){
        const uncertain=error.uncertain||error.name==='AbortError'||error.name==='TypeError'||error.name==='SyntaxError';
        status.textContent=error.message+(uncertain?'\n접수 여부가 불명확합니다. SOLAPI 내역을 먼저 확인하세요. 아래 버튼은 같은 요청 식별자로만 재시도합니다.':'');
        send.textContent='동일 요청 확인·재시도';
      }finally{
        clearTimeout(timeout);sending=false;document.getElementById('newSurveySms').disabled=false;
        if(campaign?.complete){
          // A confirmed submission is finished. Clear its selection before
          // unlocking the editor so another recipient can be added immediately.
          campaign=null;selected.clear();lock(false);renderRows();
          send.textContent='선택 교육생에게 발송';
          status.textContent+='\n새 명단을 추가하거나 다음 발송 대상을 선택할 수 있습니다.';
        }else{
          // Keep unresolved requests frozen for retries with the same key.
          select.disabled=false;preview();
        }
      }
    };
    return ()=>{
      contactFields.forEach(field=>field.value='');contactRequest=null;contactStatus.textContent='';
      sequence++;metadata=null;selected.clear();campaign=null;messageCourse=null;body.value='';lock(false);
      send.textContent='선택 교육생에게 발송';status.textContent='';renderRows();
      if(section.open)load();
    };
  }
  async function dashboard() {
    document.body.classList.add('admin');
    document.title = '반응 평가 결과 | 태광러닝센터';
    const list = await api('admin/courses');
    if (!list.courses.length) throw Error('등록된 교육과정이 없습니다.');
    const selected = params.get('course') || list.courses.find(c => c.date==='2026-12-12' && /주말\s*B과정/.test(c.title))?.id || list.courses[0].id;
    app.innerHTML = '<section class="surface no-print"><p class="brand">태광러닝센터 · 관리자</p><h1>반응 평가</h1><label for="surveyCourse">교육과정 선택</label><select id="surveyCourse">' +
      list.courses.map(c=>'<option value="'+esc(c.id)+'" '+(c.id===selected?'selected':'')+'>'+esc(c.title)+' · '+esc(c.date)+'</option>').join('') +
      '</select><div class="toolbar"><button id="refreshResults">새로고침</button><button id="toggleSurvey">접수 상태 확인 중</button><button id="reportPrint">브리핑 PDF·인쇄</button><button id="reportDownload">브리핑 다운로드</button><button id="dataDownload">응답 데이터 CSV</button><button id="openSurveySms" class="survey-sms-launch" aria-expanded="false" aria-controls="surveySmsPanel">설문QR발송</button><button id="resetSurveyResponses" class="danger-button">현재 과정 응답 리셋</button></div><div class="toolbar"><label for="surveyResultVersion">분석할 설문 버전</label><select id="surveyResultVersion" style="width:auto"><option value="">최신 버전</option></select></div><p class="status-line" id="resultsStatus" role="status"></p>' +
      '<div class="share-grid"><canvas id="surveyQr" role="img" aria-label="모바일 설문 접속 QR"></canvas><div><strong>모바일 설문 접속</strong><a id="surveyLink" class="share-link" target="_blank" rel="noopener"></a><div class="toolbar"><button id="copySurveyLink">주소 복사</button><button id="downloadQr">QR 다운로드</button></div><p id="qrStatus" class="muted"></p></div></div></section>'+
      surveyEditorMarkup()+
      '<section id="surveySmsPanel" class="surface no-print sms-panel" hidden><details id="surveySms"><summary>설문QR발송</summary><p class="muted">현재 과정의 교육생을 선택해 발송합니다. 취소·반려·취소신청 및 연락처 오류 건은 선택할 수 없습니다. 익명 설문이므로 개인별 응답 여부에 따른 선별은 제공하지 않습니다.</p>'+
      '<form id="manualSurveyRecipientForm" class="manual-recipient-form"><h3>발송 명단 직접 추가</h3><p class="muted">선택한 교육과정의 별도 발송 명단으로 저장합니다. 저장 후 아래 목록에서 체크해 발송하세요.</p><div class="manual-recipient-fields"><label>이름<input id="manualSurveyName" type="text" maxlength="100" required autocomplete="off"></label><label>회사<input id="manualSurveyCompany" type="text" maxlength="100" required autocomplete="off"></label><label>부서<input id="manualSurveyDepartment" type="text" maxlength="100" required autocomplete="off"></label><label>휴대폰 번호<input id="manualSurveyPhone" type="tel" inputmode="tel" maxlength="30" placeholder="010-1234-5678" required autocomplete="off"></label><button id="saveManualSurveyRecipient" type="submit" class="primary">명단 저장</button></div><p id="manualSurveyRecipientStatus" class="status-line" role="status" aria-live="polite"></p></form>'+
      '<div class="toolbar"><label for="surveySmsFilter">신청 상태</label><select id="surveySmsFilter" style="width:auto"><option value="승인">승인</option><option value="신청완료">신청완료</option><option value="직접추가">직접추가</option><option value="">전체 상태</option></select><input id="surveySmsSearch" type="search" placeholder="성명·사번·회사·연락처 검색" aria-label="문자 대상 검색"><button id="refreshSmsRecipients">명단 새로고침</button><span id="surveySmsSelection"></span></div>'+
      '<div class="table-scroll recipient-table"><table><thead><tr><th><input type="checkbox" id="surveySmsSelectAll" aria-label="현재 목록 발송 가능 교육생 전체 선택"></th><th>성명 / 사번</th><th>회사 / 부서</th><th>휴대폰</th><th>상태</th><th>관리</th></tr></thead><tbody id="surveySmsRows"><tr><td colspan="6">명단을 불러오고 있습니다.</td></tr></tbody></table></div>'+
      '<label class="text-question" for="surveySmsBody">문자 내용 수정</label><textarea id="surveySmsBody" rows="9" maxlength="1800" placeholder="발송할 문자 내용을 입력하세요."></textarea><div class="toolbar"><button id="resetSurveySmsBody">기본 문구로 복원</button><span id="surveySmsLength" class="muted"></span></div><p class="muted">문자 본문 전체를 수정할 수 있습니다. 교육생이 바로 응답할 수 있도록 설문 접속 주소를 포함해 주세요.</p>'+
      '<p><label><input id="surveySmsImage" type="checkbox" checked> QR 이미지와 설문 주소 함께 보내기 · MMS</label></p><p class="muted">체크를 해제하면 설문 주소를 문자로 보냅니다. 발송 시 SOLAPI 요금이 발생합니다.</p><h3>문자 내용 미리보기</h3><pre id="surveySmsPreview" class="sms-preview"></pre>'+
      '<div class="toolbar"><button class="primary" id="sendSurveySms" disabled>선택 교육생에게 발송</button><button id="newSurveySms">새 발송 작성</button></div><p id="surveySmsStatus" class="sms-preview" role="status" aria-live="polite"></p></details></section><div id="surveyResults"></div>';
    const select = document.getElementById('surveyCourse'), status = document.getElementById('resultsStatus');
    let data = null, sequence = 0, busy = false, active = true, qrReady = false,mutation=false,pendingReset=null;
    const resultVersion=document.getElementById('surveyResultVersion');
    if(/^\d+$/.test(params.get('version')||'')){const version=params.get('version');resultVersion.innerHTML+='<option value="'+version+'" selected>버전 '+version+'</option>';}
    const reportButtons = ['reportPrint','reportDownload','dataDownload'];
    const enabled = value => reportButtons.forEach(id=>document.getElementById(id).disabled=!value);
    const share = async () => {
      qrReady = false;
      const id = select.value, url = location.origin+'/survey?course='+encodeURIComponent(id);
      const link = document.getElementById('surveyLink'); link.href=url; link.textContent=url;
      const canvas=document.getElementById('surveyQr'); canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
      document.getElementById('downloadQr').disabled=true;
      try { await drawQr(canvas,url); if(id!==select.value)return; qrReady=true; document.getElementById('downloadQr').disabled=false; document.getElementById('qrStatus').textContent='갤럭시·아이폰 기본 카메라로 스캔해 주세요.'; }
      catch(error){document.getElementById('qrStatus').textContent=error.message;}
    };
    const refresh = async () => {
      const id=select.value, request=++sequence;
      busy=true;
      status.textContent='결과를 불러오고 있습니다.';
      try {
        const result=await api('admin/results?course='+encodeURIComponent(id)+(resultVersion.value?'&version='+encodeURIComponent(resultVersion.value):''));
        if(request!==sequence || id!==select.value)return;
        data=result;
        const selectedVersion=resultVersion.value;resultVersion.innerHTML='<option value="">최신 버전</option>'+data.versions.map(v=>'<option value="'+v.version+'">버전 '+v.version+' · '+esc(v.title)+' · '+v.count+'건</option>').join('');resultVersion.value=selectedVersion;
        document.getElementById('surveyResults').innerHTML='<section class="surface"><h2>'+esc(data.course.title)+'</h2><p class="muted">교육일 '+esc(data.course.date)+' · 강사 '+esc(data.course.instructor)+'</p></section>'+results(data);
        document.getElementById('toggleSurvey').textContent=data.open?'설문 접수 종료':'설문 접수 열기';
        status.textContent='집계 '+date(data.updatedAt)+' · 10초 간격 갱신 · '+(data.open?'접수 중':'접수 종료');
        enabled(true);
      } catch(error) {
        if(request!==sequence)return;
        status.textContent=error.message+' 최근 성공한 집계가 표시될 수 있습니다.';
        if(error.status===401){data=null;document.getElementById('surveyResults').innerHTML='';enabled(false);active=false;}
      } finally { if(request===sequence)busy=false; }
    };
    const resetSms=installSurveySms(select,()=>{
      if(!qrReady)throw Error('현재 과정의 QR 생성이 완료된 뒤 다시 시도해 주세요.');
      const canvas=document.getElementById('surveyQr');
      const image=canvas.toDataURL('image/jpeg',0.9);
      if(image.length>273000)throw Error('QR 이미지 크기가 큽니다. 주소만 보내기를 이용해 주세요.');
      return image;
    });
    const resetDesigner=installSurveyDesigner(select,async()=>{resultVersion.value='';await refresh();});
    resultVersion.onchange=refresh;
    select.onchange=()=>{data=null;pendingReset=null;resultVersion.value='';enabled(false);document.getElementById('surveyResults').innerHTML='';resetSms();resetDesigner();share();refresh();};
    document.getElementById('refreshResults').onclick=refresh;
    document.getElementById('toggleSurvey').onclick=async()=>{
      if(!data || busy)return;
      if(!confirm(data.open?'현재 과정의 설문 접수를 종료하시겠습니까?':'현재 과정의 설문 접수를 시작하시겠습니까?'))return;
      const button=document.getElementById('toggleSurvey');button.disabled=true;
      try { await post('admin/config',{courseId:select.value,open:!data.open}); await refresh(); }
      catch(error){status.textContent=error.message;}
      finally{button.disabled=false;}
    };
    document.getElementById('resetSurveyResponses').onclick=async()=>{
      if(!data||busy||mutation||select.disabled)return;
      if(!pendingReset){
        if(!confirm('「'+data.course.title+'」의 모든 버전 응답 '+data.totalCount+'건을 삭제합니다. 설문 문항·교육신청·발송 명단은 유지됩니다. 삭제 후 복구할 수 없습니다. 계속하시겠습니까?'))return;
        if(prompt('응답을 삭제하려면 리셋 을 입력하세요.','')!=='리셋')return;
        pendingReset={courseId:select.value,expectedEpoch:data.epoch,expectedTotal:data.totalCount,confirmTitle:data.course.title,requestId:crypto.randomUUID()};
      }
      const button=document.getElementById('resetSurveyResponses');mutation=true;button.disabled=true;select.disabled=true;resultVersion.disabled=true;status.textContent='현재 과정의 응답을 리셋하고 있습니다.';
      try{await post('admin/reset',pendingReset);pendingReset=null;resultVersion.value='';await refresh();status.textContent='응답 리셋 완료 · 이전 응답 기기에서도 새로고침 후 다시 참여할 수 있습니다.';}
      catch(error){status.textContent=error.message;if(error.status===409||error.status===400)pendingReset=null;}
      finally{mutation=false;button.disabled=false;select.disabled=false;resultVersion.disabled=false;}
    };
    document.getElementById('copySurveyLink').onclick=async()=>{
      try{await navigator.clipboard.writeText(document.getElementById('surveyLink').href);document.getElementById('qrStatus').textContent='주소를 복사했습니다.';}
      catch{document.getElementById('qrStatus').textContent='위 접속 주소를 길게 누르거나 선택해서 복사해 주세요.';}
    };
    document.getElementById('downloadQr').onclick=()=>{
      if(qrReady)document.getElementById('surveyQr').toBlob(blob=>{if(blob)download(blob,'교육만족도_설문QR.png');},'image/png');
    };
    const report = async print => {
      if(!data)return;
      const snapshot=data, popup=print?window.open('','_blank'):null;
      if(print&&!popup){status.textContent='브라우저에서 팝업을 허용해 주세요.';return;}
      try {
        const response=await fetch('/survey.css');if(!response.ok)throw Error('보고서 스타일을 불러오지 못했습니다.');
        const css=await response.text();
        const html='<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>교육 만족도 결과 브리핑</title><style>'+css+'</style><body><main class="survey-shell"><div class="no-print toolbar"><button onclick="window.print()">PDF 저장·인쇄</button></div><section class="surface"><p class="brand">태광러닝센터 · 교육 결과 브리핑</p><h1>'+esc(snapshot.course.title)+'</h1><p>교육일 '+esc(snapshot.course.date)+' · 강사 '+esc(snapshot.course.instructor)+' · 정원 '+esc(snapshot.course.capacity)+'명</p><p>집계 기준 '+esc(date(snapshot.updatedAt))+' · 버전 '+snapshot.form.version+' · 5점 척도 '+snapshot.questions.length+'문항 · 투입 강사 '+snapshot.teacherResults.length+'명 · 서술형 '+snapshot.textQuestions.length+'문항</p></section>'+results(snapshot,true)+'</main></body></html>';
        if(print){popup.document.write(html);popup.document.close();popup.focus();setTimeout(()=>popup.print(),300);}
        else download(new Blob([html],{type:'text/html;charset=utf-8'}),'교육만족도_결과브리핑.html');
      }catch(error){if(popup)popup.close();status.textContent=error.message;}
    };
    document.getElementById('reportPrint').onclick=()=>report(true);
    document.getElementById('reportDownload').onclick=()=>report(false);
    document.getElementById('dataDownload').onclick=()=>{if(data)csv(data);};
    window.addEventListener('message',event=>{
      if(event.origin===location.origin&&event.source===parent&&event.data?.type==='survey-active')active=event.data.active===true;
    });
    enabled(false); await share(); await refresh();
    setInterval(()=>{if(active&&!busy&&!mutation&&!select.disabled&&!document.hidden&&!document.getElementById('saveManualSurveyRecipient').disabled)refresh();},10000);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden&&active&&!busy)refresh();});
  }
  (admin?dashboard():learner()).catch(error=>{
    app.innerHTML='<section class="surface"><p class="brand">태광러닝센터</p><h1>안내</h1><p class="error">'+esc(error.message)+'</p><button onclick="location.reload()">다시 불러오기</button> <a class="button" href="/">태광러닝센터</a></section>';
  });
})();
