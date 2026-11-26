import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from './server';
import { defaultProfile, duplicateChoice, passwordRecord, Store, verifyPassword, warnings, type Profile } from './app';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
async function tempStore() { const dir=await mkdtemp(path.join(os.tmpdir(),'orca-console-'));dirs.push(dir);const store=new Store(dir);await store.init();return store; }
const choices={optionsByProvider:{claude:{label:'Claude',agentIds:['claude'],models:[{id:'opus',efforts:['high']}]},codex:{agentIds:['codex'],models:[{id:'gpt',efforts:['low']}]}}};
function profile(): Profile { return {id:'2b0671eb-e285-4af6-8e91-497fb87fcbd6',name:'ทดสอบ',departments:{dev:{workers:[],reviewersEnabled:false,reviewers:[]}}}; }

test('ห้ามตัวเลือกซ้ำในรายการเดียวกัน', () => {
  const item={provider:'claude',agent:'claude',model:'opus',effort:'high'};
  assert.equal(duplicateChoice([item,item]),true);
  assert.equal(duplicateChoice([item,{...item,effort:'low'}]),false);
});

test('ปฏิเสธการบันทึกตัวเลือกซ้ำในโปรไฟล์เดียวกัน', async () => {
  const store=await tempStore();const p=profile();const choice={provider:'claude',agent:'claude',model:'opus',effort:'high'};
  p.departments.dev.workers=[choice,choice];
  await assert.rejects(store.saveProfile(p),/เลือกตัวเลือกซ้ำ/);
});

test('บันทึก โหลด ทำสำเนา ลบ และตั้งโปรไฟล์ใช้งาน', async () => {
  const store=await tempStore(); const saved=await store.saveProfile(profile());
  assert.equal((await store.listProfiles())[0].name,'ทดสอบ');
  const copy=await store.saveProfile({...saved,id:'e42671eb-597d-4842-b913-7abe28f3a8f9',name:'สำเนา'});
  assert.equal((await store.listProfiles()).length,2);
  await store.setActive(copy);assert.equal((await store.activeProfile())?.name,'สำเนา');
  await store.deleteProfile(copy.id);assert.equal(await store.activeProfile(),null);
  await store.deleteProfile(saved.id);assert.equal((await store.listProfiles()).length,0);
});

test('เตือนผู้ประสาน, ค่ายผู้ตรวจซ้ำกับคนทำ, และรุ่นโมเดลหรือ effort ที่หมดรายการ', () => {
  const p=profile();p.departments.dev={workers:[{provider:'claude',agent:'claude',model:'opus',effort:'high'}],reviewersEnabled:true,reviewers:[{provider:'claude',agent:'claude',model:'opus',effort:'old'}]};
  const result=warnings(p,{optionsPath:'',coordinatorProvider:'claude'},choices,{});
  assert.equal(result.some(x=>x.includes('ผู้ประสาน')),true);
  assert.equal(result.some(x=>x.includes('คนตรวจ')),true);
  assert.equal(result.some(x=>x.includes('ไม่มีในรายการ')),true);
});

test('การยืนยันตัวตนต้องมีรหัสผ่าน และรหัสผ่านถูกเก็บเป็น hash', () => {
  const empty={optionsPath:'',coordinatorProvider:'claude'};
  assert.equal(verifyPassword('anything',empty),false);
  const record=passwordRecord('secure-password');
  assert.notEqual(record.passwordHash,'secure-password');
  assert.equal(verifyPassword('secure-password',{...empty,...record}),true);
  assert.equal(verifyPassword('wrong',{...empty,...record}),false);
});

test('API ที่ต้องยืนยันตัวตนเข้าไม่ได้หากยังไม่มีรหัส และตั้งรหัสผ่านครั้งแรกได้', async (t) => {
  const store=await tempStore();const server=createAppServer(store);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
  const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`;
  assert.equal((await fetch(base+'/api/state')).status,401);
  assert.equal((await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'wrong'})})).status,401);
  const setup=await fetch(base+'/api/setup',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({password:'secure-password'})});
  assert.equal(setup.status,200);const cookie=setup.headers.get('set-cookie');assert.ok(cookie);
  assert.equal((await fetch(base+'/api/auth-state',{headers:{cookie:cookie.split(';')[0]}})).status,200);
});
