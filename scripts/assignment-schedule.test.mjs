import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import{readFileSync}from'node:fs';
const root=new URL('../',import.meta.url);
const esc=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function load(){
  const element={addEventListener(){},querySelector(){return null;},showModal(){},close(){},setAttribute(){}};
  const c=vm.createContext({Intl,Date,esc,setInterval(){},window:{addEventListener(){}},document:{addEventListener(){},querySelector(){return element;},querySelectorAll(){return [];}},state:{currentUser:{id:'me'},dashboard:{assignments:{pending:[]}}}});
  for(const file of ['assignment-ui.js','assignment-calendar.js'])vm.runInContext(readFileSync(new URL(file,root),'utf8'),c);
  return c;
}
test('work assignment schedule text shows the assigned date and time; legacy rows fall back to the creation date',()=>{
  const c=load();
  assert.equal(c.assignmentScheduleText({assignment_type:'general',assigned_date:'2026-12-01',assigned_time:'09:30:00'}),'指派日期：2026-12-01 09:30');
  assert.equal(c.assignmentScheduleText({assignment_type:'pickup',assigned_date:'2026-12-01',assigned_time:null}),'指派日期：2026-12-01');
  assert.equal(c.assignmentScheduleText({assignment_type:'general',assigned_date:null}),'');
  assert.equal(c.assignmentScheduleText({assignment_type:'appointment',assigned_date:'2026-12-01'}),'');
  // 2026-11-30T17:00Z 是台北時間 12 月 1 日。
  assert.equal(c.assignmentCreatedDate({created_at:'2026-11-30T17:00:00Z'}),'2026-12-01');
});
test('calendar day lists timed assignments first in time order and prefixes the time',()=>{
  const c=load();
  vm.runInContext(`assignmentCalendarRows=${JSON.stringify([
    {id:'a',assignment_type:'general',calendar_date:'2026-12-01',assigned_time:null,assignee:'甲',assignee_user_id:'u1'},
    {id:'b',assignment_type:'general',calendar_date:'2026-12-01',assigned_time:'14:00:00',assignee:'乙',assignee_user_id:'u2'},
    {id:'c',assignment_type:'pickup',calendar_date:'2026-12-01',assigned_time:'08:30:00',assignee:'丙',assignee_user_id:'u3'},
    {id:'d',assignment_type:'general',calendar_date:'2026-12-02',assigned_time:'07:00:00',assignee:'丁',assignee_user_id:'u4'}])};`,c);
  assert.deepEqual(JSON.parse(JSON.stringify(c.calendarDayRows('2026-12-01').map(r=>r.id))),['c','b','a']);
  assert.equal(c.calendarTimePrefix({assigned_time:'08:30:00'}),'08:30 ');assert.equal(c.calendarTimePrefix({}),'');
});
