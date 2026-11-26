let state, profile, toastTimer;
const $ = (id) => document.getElementById(id);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(url, options={}) {
  const response = await fetch(url, { ...options, headers: { 'content-type':'application/json', ...(options.headers||{}) } });
  const data = await response.json(); if (!response.ok) throw new Error(data.error || 'เกิดข้อผิดพลาด'); return data;
}
function toast(text) { const el=$('toast'); el.textContent=text; el.style.display='block'; clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.style.display='none',2600); }
function setProfile(p) { profile=JSON.parse(JSON.stringify(p)); if(!state.profiles.some(saved=>saved.id===profile.id)){state.unsavedProfileIds||=[];if(!state.unsavedProfileIds.includes(profile.id))state.unsavedProfileIds.push(profile.id);} render(); checkWarnings(); }
function render() {
  $('optionsError').classList.toggle('hidden',!state.optionsError);$('optionsError').textContent=state.optionsError||'';
  const select=$('profileSelect');
  if (!state.profiles.some(p=>p.id===profile.id)) state.profiles.unshift(profile);
  select.innerHTML=state.profiles.map(p=>`<option value="${esc(p.id)}">${esc(p.name)}${state.active?.id===p.id?' · ใช้งานอยู่':''}${state.unsavedProfileIds?.includes(p.id)?' · ยังไม่บันทึก':''}</option>`).join('');
  select.value=profile.id;
  $('optionsPath').value=state.settings.optionsPath; const providers=state.options.optionsByProvider||{};
  $('coordinator').innerHTML=Object.entries(providers).map(([id,p])=>`<option value="${esc(id)}">${esc(p.label||id)}</option>`).join('');
  if(state.settings.coordinatorProvider&&!providers[state.settings.coordinatorProvider]) $('coordinator').innerHTML+=`<option value="${esc(state.settings.coordinatorProvider)}">${esc(state.settings.coordinatorProvider)} (ไม่มีในรายการ)</option>`;
  $('coordinator').value=state.settings.coordinatorProvider;
  $('departments').innerHTML=Object.entries(state.options.departments||{}).map(([key,dept])=>{
    const d=profile.departments[key] ||= {workers:[],reviewersEnabled:false,reviewers:[]};
    return `<article class="department" data-dept="${esc(key)}"><h2>${esc(dept.label||key)}</h2><div class="subhead"><h3>คนทำ</h3><button data-add="workers">เพิ่มคนทำ</button></div><div class="rows" data-list="workers">${rows(key,'workers',d.workers)}</div><div class="subhead"><h3>คนตรวจ</h3><label class="check"><input type="checkbox" data-review-toggle ${d.reviewersEnabled?'checked':''}> เปิดใช้</label></div>${d.reviewersEnabled?`<button data-add="reviewers">เพิ่มคนตรวจ</button><div class="rows" data-list="reviewers">${rows(key,'reviewers',d.reviewers)}</div>`:''}</article>`;
  }).join('');
}
function allItems(deptKey,list) { return profile.departments[deptKey][list]; }
function duplicates(deptKey,list,index,candidate) { return allItems(deptKey,list).some((other,i)=>i!==index&&other.provider===candidate.provider&&other.agent===candidate.agent&&other.model===candidate.model&&other.effort===candidate.effort); }
function optionDisabled(deptKey,list,index,item,field,value) { const candidate={...item,[field]:value}; return duplicates(deptKey,list,index,candidate)?'disabled':''; }
function rows(deptKey,list,items) { return items.map((item,index)=>`<div class="row" data-list-name="${list}" data-index="${index}"><strong>${index===0?'ตัวหลัก':`ตัวสำรอง ${index}`}</strong>
  <label>ค่าย<select data-field="provider">${providerOptions(deptKey,list,index,item)}</select></label>
  <label>Agent<select data-field="agent">${agentOptions(deptKey,list,index,item)}</select></label>
  <label>โมเดล<select data-field="model">${modelOptions(deptKey,list,index,item)}</select></label>
  <label>Effort<select data-field="effort">${effortOptions(deptKey,list,index,item)}</select></label>
  <button class="quiet" data-move="-1" ${index===0?'disabled':''}>↑</button><button class="quiet" data-move="1" ${index===items.length-1?'disabled':''}>↓</button><button class="danger quiet" data-remove>ลบ</button></div>`).join('')||'<p class="empty">ยังไม่มีรายการ</p>'; }
function providerOptions(deptKey,list,index,item) { return Object.entries(state.options.optionsByProvider||{}).map(([id,p])=>`<option value="${esc(id)}" ${id===item.provider?'selected':''} ${optionDisabled(deptKey,list,index,item,'provider',id)}>${esc(p.label||id)}</option>`).join(''); }
function agentOptions(deptKey,list,index,item) { const ids=state.options.optionsByProvider?.[item.provider]?.agentIds||[]; return ids.map(id=>`<option value="${esc(id)}" ${id===item.agent?'selected':''} ${optionDisabled(deptKey,list,index,item,'agent',id)}>${esc(id)}</option>`).join(''); }
function modelOptions(deptKey,list,index,item) { return (state.options.optionsByProvider?.[item.provider]?.models||[]).map(m=>`<option value="${esc(m.id)}" ${m.id===item.model?'selected':''} ${optionDisabled(deptKey,list,index,item,'model',m.id)}>${esc(m.id)}</option>`).join(''); }
function effortOptions(deptKey,list,index,item) { const m=state.options.optionsByProvider?.[item.provider]?.models?.find(x=>x.id===item.model); const efforts=m?.efforts||[]; const listOfEfforts=efforts.length?efforts:['']; return listOfEfforts.map(e=>`<option value="${esc(e)}" ${e===item.effort?'selected':''} ${optionDisabled(deptKey,list,index,item,'effort',e)}>${esc(e||'ไม่ระบุ')}</option>`).join(''); }
async function checkWarnings() { try { const r=await api('/api/warnings',{method:'POST',body:JSON.stringify(profile)}); $('warnings').classList.toggle('hidden',!r.warnings.length); $('warnings').innerHTML=r.warnings.length?`<strong>คำเตือน</strong><ul>${r.warnings.map(w=>`<li>${esc(w)}</li>`).join('')}</ul>`:''; } catch {} }
async function load() { state=await api('/api/state'); const p=state.active||state.profiles[0]||(await api('/api/profiles/new',{method:'POST',body:JSON.stringify({name:'โปรไฟล์ใหม่'})})).profile; setProfile(p); $('app').classList.remove('hidden'); $('auth').classList.add('hidden'); $('logout').classList.remove('hidden'); }
async function authState() { try { const a=await api('/api/auth-state'); if(a.authenticated){await load();return;} $('auth').classList.remove('hidden'); $('authTitle').textContent=a.needsSetup?'ตั้งรหัสผ่าน':'เข้าสู่ระบบ'; $('authHint').textContent=a.needsSetup?'กำหนดรหัสผ่านอย่างน้อย 8 ตัวอักษรเพื่อเริ่มใช้งาน':'กรอกรหัสผ่านเพื่อเปิด Orca Console'; $('authSubmit').textContent=a.needsSetup?'ตั้งรหัสผ่าน':'เข้าสู่ระบบ'; $('authForm').dataset.mode=a.needsSetup?'setup':'login'; } catch(e){toast(e.message);} }
$('authForm').addEventListener('submit',async e=>{e.preventDefault();try{await api('/api/'+e.currentTarget.dataset.mode,{method:'POST',body:JSON.stringify({password:$('password').value})});$('password').value='';await load();}catch(err){toast(err.message);}});
$('logout').onclick=async()=>{await api('/api/logout',{method:'POST'});location.reload();};
$('profileSelect').onchange=()=>{const p=state.profiles.find(p=>p.id===$('profileSelect').value);if(p)setProfile(p);};
$('newProfile').onclick=async()=>{const name=prompt('ตั้งชื่อโปรไฟล์');if(!name?.trim())return;try{const r=await api('/api/profiles/new',{method:'POST',body:JSON.stringify({name:name.trim()})});setProfile(r.profile);}catch(e){toast(e.message);}};
$('copyProfile').onclick=async()=>{const name=prompt('ตั้งชื่อสำเนา',profile.name+' (สำเนา)');if(!name?.trim())return;try{const r=await api('/api/profiles/new',{method:'POST',body:JSON.stringify({name:name.trim()})});setProfile({...profile,id:r.profile.id,name:name.trim()});}catch(e){toast(e.message);}};
$('deleteProfile').onclick=async()=>{if(!state.profiles.some(p=>p.id===profile.id))return toast('โปรไฟล์นี้ยังไม่ได้บันทึก');if(!confirm(`ลบโปรไฟล์ “${profile.name}” หรือไม่`))return;try{await api('/api/profiles/'+profile.id,{method:'DELETE'});await load();toast('ลบโปรไฟล์แล้ว');}catch(e){toast(e.message);}};
$('activate').onclick=async()=>{try{await save();await api('/api/active',{method:'POST',body:JSON.stringify({id:profile.id})});await load();toast('ตั้งเป็นโปรไฟล์ที่ใช้งานแล้ว');}catch(e){toast(e.message);}};
async function save(){const r=await api('/api/profiles',{method:'POST',body:JSON.stringify(profile)});profile=r.profile;state.unsavedProfileIds=(state.unsavedProfileIds||[]).filter(id=>id!==profile.id);state.profiles=state.profiles.filter(p=>p.id!==profile.id);state.profiles.push(profile);render();await checkWarnings();toast('บันทึกโปรไฟล์แล้ว');}
$('save').onclick=()=>save().catch(e=>toast(e.message));
$('saveSettings').onclick=async()=>{try{await api('/api/settings',{method:'POST',body:JSON.stringify({optionsPath:$('optionsPath').value,coordinatorProvider:$('coordinator').value})});await load();toast('บันทึกการตั้งค่าแล้ว');}catch(e){toast(e.message);}};
$('departments').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;const article=b.closest('[data-dept]');if(!article)return;const key=article.dataset.dept;const list=b.dataset.add;if(list){const provider=Object.keys(state.options.optionsByProvider)[0];const model=state.options.optionsByProvider[provider]?.models?.[0];allItems(key,list).push({provider,agent:state.options.optionsByProvider[provider]?.agentIds?.[0]||'',model:model?.id||'',effort:model?.efforts?.[0]||''});render();checkWarnings();return;}const row=b.closest('.row');if(!row)return;const which=row.dataset.listName,items=allItems(key,which),index=Number(row.dataset.index);if(b.hasAttribute('data-remove'))items.splice(index,1);else if(b.dataset.move){const target=index+Number(b.dataset.move);if(target>=0&&target<items.length)[items[index],items[target]]=[items[target],items[index]];}render();});
$('departments').addEventListener('change',e=>{const article=e.target.closest('[data-dept]');if(!article)return;const key=article.dataset.dept;if(e.target.matches('[data-review-toggle]')){profile.departments[key].reviewersEnabled=e.target.checked;render();checkWarnings();return;}const row=e.target.closest('.row');if(!row)return;const item=allItems(key,row.dataset.listName)[Number(row.dataset.index)];const field=e.target.dataset.field;item[field]=e.target.value;if(field==='provider'){item.agent=state.options.optionsByProvider[item.provider]?.agentIds?.[0]||'';item.model=state.options.optionsByProvider[item.provider]?.models?.[0]?.id||'';item.effort='';render();}else if(field==='model'){item.effort='';render();}checkWarnings();});
authState();
