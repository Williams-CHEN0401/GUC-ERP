// Management uses work_assignments; the Dashboard remains the assignee's inbox.
let assignmentManagementRows=[],assignmentManagementLoading=false,assignmentManagementGeneration=0,assignmentManagementUser='';
function canAssignmentManage(action='VIEW'){return canModule('appointments')&&canModule('projects')&&canModule('projects',action);}
function assignmentManagementGroups(rows,status,search,customerMatches=()=>true){
 return groupPendingAssignments(rows).filter(group=>(group.assignment_members||[group]).some(row=>
  (!status||(status==='active'?['pending','in_progress'].includes(row.status):row.status===status))
  &&customerMatches(row)&&matches([row.project,row.project_code,row.customer,row.assignee,row.creator,row.instructions],search)));
}
function assignmentCustomerMatches(row){
 const project=byId(state.projects,row.project_id);
 return customerFilterMatches('assignmentFilter',row.customer_id||project?.customerId||'',row.department_id||project?.departmentId||'');
}
function assignmentManagementRow(group){
 const members=group.assignment_members||[group],label=row=>APPOINTMENT_STATUSES.find(([key])=>key===row.status)?.[1]||row.status;
 const same=key=>members.every(row=>row[key]===group[key]);
 const counts=[...new Set(members.map(row=>row.status))].map(status=>`${label({status})} ${members.filter(row=>row.status===status).length} 人`).join('、');
 const actions=row=>['pending','in_progress'].includes(row.status)?`${canAssignmentManage('UPDATE')?`<button type="button" data-assignment-edit="${esc(row.id)}" aria-label="修改 ${esc(row.assignee)} 的指派">修改</button>`:''}${canAssignmentManage('DELETE')?`<button type="button" data-assignment-cancel="${esc(row.id)}" aria-label="取消 ${esc(row.assignee)} 的指派">刪除／取消指派</button>`:''}`:'歷史紀錄保留';
 const open=members.filter(row=>['pending','in_progress'].includes(row.status));
 const groupEdit=members.length>1&&open.length>1&&canAssignmentManage('UPDATE')?`<button type="button" data-assignment-group-edit="${esc(open[0].id)}" aria-label="整批修改 ${esc(open.map(row=>row.assignee).join('、'))} 的指派（${open.length} 人）">整批修改</button>`:'';
 const memberDetails=members.map(row=>`<div class="assignment-member"><strong>${esc(row.assignee)} · ${esc(label(row))}</strong>${row.completed_at?`<small>${esc(formatDateTime(row.completed_at))}</small>`:''}${!same('project_id')?`<p>${esc(row.project_code)}｜${esc(row.project)} · ${esc(row.customer)}</p>`:''}${!same('instructions')?`<p>${esc(row.instructions)}</p>`:''}${!same('assigned_date')||!same('assigned_time')?`<p>${esc(assignmentScheduleText(row)||'未指定指派日期')}</p>`:''}${!same('construction_plan_id')||!same('construction_item_id')?assignmentPlanningSummary(row):''}<div class="actions">${actions(row)}</div></div>`).join('');
 return `<tr data-assignment-group="${esc(group.assignment_request_id||group.id)}"><td><strong>${same('project_id')?esc(group.project_code)+'｜'+esc(group.project):'同次指派（含個別調整）'}</strong><small>${same('project_id')?esc(group.customer):'展開查看各負責人的工作內容'}</small></td><td><strong>${esc(members.map(row=>row.assignee).join('、'))}</strong><small>指派人：${esc(group.creator)}</small></td><td>${group.assignment_type==='pickup'?'取貨工作':'一般工作'}<small>${same('instructions')?esc(group.instructions):'工作說明已個別調整，請展開查看。'}</small>${same('assigned_date')&&same('assigned_time')?`<small class="assignment-schedule">${esc(assignmentScheduleText(group)||'未指定指派日期（以建立日期 '+assignmentCreatedDate(group)+' 排入行事曆）')}</small>`:''}${same('construction_plan_id')&&same('construction_item_id')?assignmentPlanningSummary(group):''}</td><td>${esc(counts)}</td><td>${groupEdit}${members.length>1?`<details><summary>負責人明細／操作（${members.length} 人）</summary>${memberDetails}</details>`:memberDetails}</td></tr>`;
}
function renderAssignmentManagement(){
 const host=document.querySelector('#assignmentManagementTable');if(!host)return;
 if(assignmentManagementUser!==(state.currentUser?.id||'')){assignmentManagementUser=state.currentUser?.id||'';assignmentManagementRows=[];assignmentManagementGeneration++;assignmentManagementLoading=false;}
 if(!canAssignmentManage())assignmentManagementRows=[];
 document.querySelector('#assignmentManagementPane [data-open="workAssignmentModal"]').hidden=!canAssignmentManage('CREATE');
 const status=document.querySelector('#assignmentManagementStatus').value,search=document.querySelector('#assignmentManagementSearch').value;
 syncCustomerFilterGroup('assignmentFilter');
 const rows=assignmentManagementGroups(assignmentManagementRows,status,search,assignmentCustomerMatches);
 host.innerHTML=rows.map(assignmentManagementRow).join('')||emptyRow(5,assignmentManagementLoading?'載入中…':canAssignmentManage()?'沒有符合條件的工作指派':'沒有工作指派查看權限');
}
async function loadAssignmentManagement(){
 renderAssignmentManagement();const generation=++assignmentManagementGeneration;assignmentManagementRows=[];assignmentManagementLoading=true;renderAssignmentManagement();
 const notice=document.querySelector('#assignmentManagementNotice');notice.textContent='';
 try{
  if(!canAssignmentManage())return;
  const data=PREVIEW_MODE?{records:(state.dashboard.assignments?.pending||[]).filter(row=>['general','pickup'].includes(row.assignment_type))}:await apiRequest({method:'GET',scope:'assignment_management'});
  if(generation!==assignmentManagementGeneration)return;
  assignmentManagementRows=data.records||[];
 }catch(error){if(generation===assignmentManagementGeneration)notice.textContent=error.message;}
 finally{if(generation===assignmentManagementGeneration){assignmentManagementLoading=false;renderAssignmentManagement();}}
}
// 整批修改以「group:<任一成員指派編號>」開啟同一個指派視窗；成員為同次指派中尚未完成的人員。
const ASSIGNMENT_GROUP_EDIT='group:';
function assignmentGroupMembers(memberId){
 const group=groupPendingAssignments(assignmentManagementRows).find(row=>(row.assignment_members||[row]).some(member=>member.id===memberId));
 return (group?.assignment_members||[]).filter(row=>['pending','in_progress'].includes(row.status));
}
function populateAssignmentEdit(id){
 const group=String(id).startsWith(ASSIGNMENT_GROUP_EDIT),anchor=group?String(id).slice(ASSIGNMENT_GROUP_EDIT.length):id,members=group?assignmentGroupMembers(anchor):[];
 const row=group?members.find(member=>member.id===anchor)||members[0]:byId(assignmentManagementRows,id),form=document.querySelector('#modalForm');if(!row||!['pending','in_progress'].includes(row.status)||group&&members.length<2)throw Error('此指派已變更，請重新整理。');
 form.dataset.assignmentGroup=group?JSON.stringify(members.map(member=>({id:member.id,row_version:member.row_version}))):'';
 form.elements.assignmentProjectMode.value='existing';form.elements.assignmentProjectMode.disabled=true;
 form.elements.customerId.value='';form.elements.customerCategory.value='';syncWorkAssignmentFields();
 form.elements.assignmentProjectId.value=row.project_id;syncAssignmentPlanningFields();
 form.elements.assignmentPlanId.value=row.construction_plan_id||'';syncAssignmentPlanningFields();form.elements.assignmentPlanItemId.value=row.construction_item_id||'';
 form.querySelectorAll('[name="assigneeUserIds"]').forEach(input=>{input.checked=group?members.some(member=>member.assignee_user_id===input.value):input.value===row.assignee_user_id;});
 form.elements.instructions.value=row.instructions;form.elements.assignmentType.value=row.assignment_type;form.elements.assignmentType.disabled=true;
 // 舊指派沒有指派日期時以建立日期（台北時間）帶入，儲存後行事曆位置不變。
 form.elements.assignmentDate.value=row.assigned_date||assignmentCreatedDate(row);form.elements.assignmentTime.value=String(row.assigned_time||'').slice(0,5);
 if(row.assignment_type==='pickup'){form.elements.pickupCategoryId.value=byId(state.inventory,row.inventory_item_id)?.categoryId||'';syncWorkAssignmentFields();form.elements.inventoryItemId.value=row.inventory_item_id;form.elements.pickupQuantity.value=row.pickup_quantity;}
 form.querySelector('#workAssignmentPickupFields').disabled=true;
 form.querySelector('[type="submit"]').textContent='儲存修改';
 const mixedStatus=group&&members.some(member=>member.status!==row.status);
 form.querySelector('.form-submit').insertAdjacentHTML('beforebegin',selectField('assignmentStatus','工作狀態',[...(mixedStatus?[['keep','維持各人目前狀態']]:[]),['pending','待處理'],['in_progress','處理中']],mixedStatus?'keep':row.status));
 // 整批修改鎖定整個人員區塊（重新整理人員清單只會重設個別勾選框）。
 const picker=form.querySelector('[name="assigneeUserIds"]')?.closest('fieldset');if(picker){picker.disabled=group;const hint=picker.querySelector('p');if(hint)hint.textContent=group?`整批修改會套用到已勾選的 ${members.length} 位尚未完成人員，責任人不變；要增減人員請用各人的「修改」或「刪除／取消指派」。`:'修改此筆指派請選擇一位責任人；其他人的指派與完成歷史不變。';}
 if(group){
  document.querySelector('#modalTitle').textContent=`整批修改工作指派（${members.length} 人）`;
  const differs=['project_id','construction_plan_id','construction_item_id','instructions','assigned_time'].some(key=>members.some(member=>(member[key]||'')!==(row[key]||'')))||members.some(member=>(member.assigned_date||assignmentCreatedDate(member))!==(row.assigned_date||assignmentCreatedDate(row)));
  if(differs)form.querySelector('.form-submit').insertAdjacentHTML('beforebegin','<p class="span-2 form-sync-hint" data-assignment-group-note>各人目前的工作內容、說明或日期不完全相同；儲存後會統一為此表單內容。</p>');
 }
}
async function saveAssignmentEdit(id,form){
 if(!canAssignmentManage('UPDATE'))throw Error('沒有修改工作指派權限。');
 if(String(id).startsWith(ASSIGNMENT_GROUP_EDIT)){
  const members=JSON.parse(form.dataset.assignmentGroup||'[]'),status=form.elements.assignmentStatus.value;if(members.length<2)throw Error('此同次指派已變更，請重新整理。');
  const payload={assignments:members,project_id:form.elements.assignmentProjectId.value,instructions:form.elements.instructions.value.trim(),status:status==='keep'?null:status,construction_plan_id:form.elements.assignmentPlanId.value||null,construction_item_id:form.elements.assignmentPlanItemId.value||null,assigned_date:form.elements.assignmentDate.value,assigned_time:form.elements.assignmentTime.value||null};
  if(!payload.assigned_date)throw Error('請選擇指派日期。');
  if(PREVIEW_MODE)throw Error('此功能請使用隔離資料庫測試網站。');
  await apiRequest({operation:'update_work_assignment_group',payload});loadedScopes.clear();await loadAssignmentManagement();showToast(`已整批修改 ${members.length} 位人員的工作指派`);return;
 }
 const row=byId(assignmentManagementRows,id),users=[...new FormData(form).getAll('assigneeUserIds')];if(!row||users.length!==1)throw Error('請選擇一位責任人。');
 const payload={id,row_version:row.row_version,project_id:form.elements.assignmentProjectId.value,assignee_user_id:users[0],instructions:form.elements.instructions.value.trim(),status:form.elements.assignmentStatus.value,construction_plan_id:form.elements.assignmentPlanId.value||null,construction_item_id:form.elements.assignmentPlanItemId.value||null,assigned_date:form.elements.assignmentDate.value,assigned_time:form.elements.assignmentTime.value||null};
 if(!payload.assigned_date)throw Error('請選擇指派日期。');
 if(PREVIEW_MODE)throw Error('此功能請使用隔離資料庫測試網站。');
 await apiRequest({operation:'update_work_assignment',payload});loadedScopes.clear();await loadAssignmentManagement();showToast('工作指派已修改');
}
document.addEventListener('click',async event=>{
 const tab=event.target.closest('[data-appointment-tab]');if(tab){const assignments=tab.dataset.appointmentTab==='assignments';document.querySelector('#appointmentListPane').hidden=assignments;document.querySelector('#assignmentManagementPane').hidden=!assignments;document.querySelectorAll('[data-appointment-tab]').forEach(button=>button.classList.toggle('active',button===tab));if(assignments)await loadAssignmentManagement();return;}
 const edit=event.target.closest('[data-assignment-edit]');if(edit){await openWorkAssignmentModal(edit.dataset.assignmentEdit);return;}
 const groupEdit=event.target.closest('[data-assignment-group-edit]');if(groupEdit){await openWorkAssignmentModal(ASSIGNMENT_GROUP_EDIT+groupEdit.dataset.assignmentGroupEdit);return;}
 const cancel=event.target.closest('[data-assignment-cancel]');if(!cancel||!canAssignmentManage('DELETE')||cancel.disabled)return;
 const row=byId(assignmentManagementRows,cancel.dataset.assignmentCancel);if(!row||!confirm('確定刪除／取消這筆工作指派？只取消指派關係，工作內容、客戶、工作日誌、施工規劃及取貨紀錄都會保留。'))return;
 cancel.disabled=true;
 try{if(PREVIEW_MODE)throw Error('此功能請使用隔離資料庫測試網站。');await apiRequest({operation:'cancel_work_assignment',payload:{id:row.id,row_version:row.row_version}});loadedScopes.clear();await loadAssignmentManagement();showToast('工作指派已取消，原工作資料保留');}catch(error){showToast(error.message,'取消失敗');}finally{cancel.disabled=false;}
});
document.querySelector('#assignmentManagementReload').addEventListener('click',loadAssignmentManagement);
document.querySelector('#assignmentManagementStatus').addEventListener('change',renderAssignmentManagement);
document.querySelector('#assignmentManagementSearch').addEventListener('input',renderAssignmentManagement);
