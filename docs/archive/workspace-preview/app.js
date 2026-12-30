const paths={chat:'M4 4h16v12H9l-5 4V4Z',office:'M3 5h18v12H3z M7 20h10 M12 17v3',sidebar:'M3 4h18v16H3z M9 4v16',panel:'M3 4h18v16H3z M15 4v16',moon:'M21 13a9 9 0 1 1-10-10 7 7 0 0 0 10 10Z',gear:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M10 2h4l1 3 3 1 3 2-1 3 1 3-3 2-3 1-1 3h-4l-1-3-3-1-3-2 1-3-1-3 3-2 3-1z',search:'M11 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M16 16l5 5',plus:'M12 5v14M5 12h14',home:'M3 11l9-8 9 8v10h-6v-7H9v7H3z',folder:'M3 6h7l2 2h9v12H3z',down:'M7 9l5 5 5-5',shield:'M12 3l8 3v6c0 4-4 7-8 9-4-2-8-5-8-9V6z M9 12l2 2 4-4',cpu:'M6 6h12v12H6z M9 9h6v6H9z M9 2v4 M15 2v4 M9 18v4 M15 18v4 M2 9h4 M2 15h4 M18 9h4 M18 15h4',arrow:'M12 19V5 M5 12l7-7 7 7',laptop:'M5 4h14v13H5z M2 20h20',x:'M6 6l12 12M18 6 6 18',file:'M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 16h8',clock:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M12 7v5l3 2',copy:'M8 8h12v12H8z M4 16V4h12',more:'M5 12h.01M12 12h.01M19 12h.01',terminal:'M4 4h16v16H4z M7 8l4 4-4 4 M13 16h4',link:'M9 15l6-6 M7 17l-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0 M13 17a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6',memo:'M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h4'};
const icon=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+(paths[k]||paths.file)+'"/></svg>';
const $=q=>document.querySelector(q), esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
paths.split='M3 4h18v16H3z M12 4v16'; paths.splitv='M3 4h18v16H3z M3 12h18';paths.check='M5 12l4 4 10-10';
document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=icon(el.dataset.icon));
const ids=['black','orange','cat4','calico','cat5','cat6'];
const STORAGE='clawen.concept.v2';
const defaults=[
 ['minh','Minh','Lead developer','black','codex'],['muop','Mướp','Planner','cat4','claude'],
 ['cam','Cam','Backend developer','orange','codex'],['tamthe','Tam Thể','Researcher','calico','claude'],
 ['sim','Sim','Creative','cat5','codex'],['trang','Trắng','Reviewer','cat6','claude']
].map(([id,name,role,avatar,provider])=>({id,name,role,avatar,provider,persona:'',permission:'ask',host:'Máy tính này',status:'idle'}));
const initial={bots:defaults,providers:[{id:'codex',name:'Codex',enabled:true,installed:false,executablePath:'',source:'path'},{id:'claude',name:'Claude Code',enabled:true,installed:false,executablePath:'',source:'path'}],projects:[{id:'demo',name:'Demo Project',folder:'~/Workspace/sample-app'}],sessions:[{id:'plan',bot:'minh',project:'demo',name:'Luồng đăng nhập mới',draft:'',turns:[],example:true},{id:'db',bot:'muop',project:'demo',name:'Kế hoạch database',draft:'',turns:[]},{id:'api',bot:'cam',project:'demo',name:'Rà soát API',draft:'',turns:[]}],panes:[{id:'pane-1',tabs:['plan'],current:'plan'}],focus:'pane-1',project:'demo',bot:'minh',direction:'horizontal',dock:'home',office:'hidden',theme:'light',onboarded:false};
let state;
try{state=JSON.parse(localStorage.getItem(STORAGE))||structuredClone(initial)}catch{state=structuredClone(initial)}
for(const s of state.sessions)for(const t of s.turns)if(t.status==='running')t.status='cancelled';
let setup,officeController,editingBot=null,picked='black',assigned=new Set(state.assignedIds||[]),timers=new Map(),collapsed=new Set(),openToolGroups=new Set();
const save=()=>{try{localStorage.setItem(STORAGE,JSON.stringify(state))}catch{}};
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,7);
const getBot=id=>state.bots.find(b=>b.id===id)||state.bots[0];
const getProject=id=>state.projects.find(p=>p.id===id);
const getSession=id=>state.sessions.find(s=>s.id===id);
const focused=()=>state.panes.find(p=>p.id===state.focus)||state.panes[0];
const activeSession=()=>getSession(focused()?.current);
const provider=id=>state.providers.find(p=>p.id===id);
const providerName=id=>provider(id)?.name||id;
const available=id=>Boolean(provider(id)?.installed&&provider(id)?.enabled);
const avatar=(b,c='')=>'<img class="avatar '+c+'" src="avatars/'+b.avatar+'.png" alt="">';
const permissionLabels={ask:'Hỏi trước',readonly:'Chỉ đọc',workspace:'Trong workspace'};
const statusLabels={running:'Đang chạy',completed:'Hoàn thành',failed:'Lỗi',cancelled:'Đã dừng'};
const selectedBot=()=>getBot(state.bot);
const selectedProject=()=>getProject(state.project);
function toast(s){$('#toast').textContent=s;$('#toast').classList.add('show');clearTimeout(window.timer);window.timer=setTimeout(()=>$('#toast').classList.remove('show'),2500)}

function officeBots(){
 const opened=new Set(state.panes.flatMap(p=>p.tabs));
 return state.bots.map(b=>{
  const own=state.sessions.filter(s=>s.bot===b.id),running=own.some(s=>s.turns.some(t=>t.status==='running'));
  return {...b,openChats:own.filter(s=>opened.has(s.id)).length,assigned:assigned.has(b.id),status:running?'running':assigned.has(b.id)?'waiting':'idle'};
 });
}
function syncOffice(){if(officeController)officeController.setAgents(officeBots())}
function focus(paneId){state.focus=paneId;const s=activeSession();if(s){state.bot=s.bot;state.project=s.project}save();document.querySelectorAll('.pane').forEach(node=>node.classList.toggle('focused',node.dataset.pane===paneId));renderSidebar();renderDock();renderHeader()}
function openSession(id,pane=focused()){
 const s=getSession(id);if(!s)return;
 if(!pane.tabs.includes(id))pane.tabs.push(id);
 pane.current=id;state.focus=pane.id;state.bot=s.bot;state.project=s.project;
 if(state.office==='full')state.office='hidden';
 render();
}
function createChat(botId=state.bot,projectId=state.project,pane=focused()){
 if(!projectId||!getProject(projectId)){openProjectModal();return}
 const s={id:uid(),bot:botId,project:projectId,name:'Hội thoại mới',draft:'',turns:[]};
 state.sessions.unshift(s);openSession(s.id,pane);
 document.querySelector('.pane.focused textarea')?.focus();
}
function selectBot(botId){
 state.bot=botId;
 const s=state.sessions.find(s=>s.bot===botId&&s.project===state.project);
 if(s){openSession(s.id);return}
 createChat(botId);
}
function selectProject(id){
 state.project=id;
 const s=state.sessions.find(s=>s.project===id);
 const pane=focused();
 if(s){openSession(s.id);return}
 pane.current=null;state.office='hidden';render();
}
function closeTab(pane,id){
 pane.tabs=pane.tabs.filter(t=>t!==id);
 if(pane.current===id)pane.current=pane.tabs.at(-1)||null;
 focus(pane.id);render();
}
function split(direction){
 state.direction=direction;
 if(state.panes.length>=3){render();return}
 const used=new Set(state.panes.flatMap(p=>p.tabs));
 const s=state.sessions.find(s=>s.project===state.project&&!used.has(s.id));
 const pane={id:uid(),tabs:s?[s.id]:[],current:s?.id||null};state.panes.push(pane);
 state.focus=pane.id;if(s){state.bot=s.bot;state.project=s.project}if(window.innerWidth<1100)$('#app').classList.add('no-dock');render();
}
function closePane(id){
 if(state.panes.length===1){const p=focused();p.tabs=[];p.current=null;render();return}
 state.panes=state.panes.filter(p=>p.id!==id);state.focus=state.panes[0].id;focus(state.focus);render();
}
function renderSidebar(){
 const q=$('#search').value.toLowerCase();
 $('#bots').innerHTML=officeBots().filter(b=>(b.name+' '+b.role).toLowerCase().includes(q)).map(b=>'<button class="bot '+(state.bot===b.id?'active':'')+'" data-bot="'+b.id+'">'+avatar(b)+'<span class="detail"><b>'+esc(b.name)+'</b><small>'+esc(b.status==='running'?'Đang chạy · concept':b.assigned?'Được giao việc · demo':b.role||'Đồng đội')+'</small></span><span class="status '+(b.status==='running'||b.assigned?'working':'')+'"></span></button>').join('');
 $('#projects').innerHTML=state.projects.map(p=>{
  const sessions=state.sessions.filter(s=>s.project===p.id&&s.name.toLowerCase().includes(q));
  if(q&&!p.name.toLowerCase().includes(q)&&!sessions.length)return '';
  const visible=state.panes.flatMap(p=>p.tabs),active=activeSession()?.id;
  return '<div class="project-heading '+(p.id===state.project?'current':'')+'"><button class="tool" data-collapse-project="'+p.id+'" title="Thu gọn">'+icon('down')+'</button><button class="project" data-project="'+p.id+'">'+icon('folder')+'<span>'+esc(p.name)+'</span></button><button class="add-session" data-new-project="'+p.id+'" title="Hội thoại mới">'+icon('plus')+'</button></div>'+(collapsed.has(p.id)?'':sessions.map(s=>'<button class="row '+(active===s.id?'active':'')+'" data-session="'+s.id+'">'+icon('chat')+'<span>'+esc(s.name)+'</span>'+(s.turns.some(t=>t.status==='running')?'<span class="fake-run running"></span>':visible.includes(s.id)?'<span class="tab-dot"></span>':'')+'</button>').join(''));
 }).join('');
}
function renderHeader(){
 const p=selectedProject();
 $('#workspaceLabel').innerHTML=icon('folder')+'<span>'+esc(p?.name||'Workspace của tôi')+'</span><span class="tag">CONCEPT V2.1</span>';
 $('#chatRail').classList.toggle('active',state.office!=='full');$('#officeRail').classList.toggle('active',state.office!=='hidden');
}
function setOffice(mode){
 state.office=mode;render();
}
function renderOffice(){
 const dock=$('#officeDock'),show=state.office!=='hidden';
 dock.hidden=!show;dock.classList.toggle('docked',state.office==='docked');$('#paneWorkspace').hidden=state.office==='full';
 if(show&&!officeController&&window.ConceptOffice){
  officeController=window.ConceptOffice.mount(dock,officeBots(),{onSelect:selectBot,onUndock:()=>setOffice(state.office==='docked'?'full':'docked')});
 }
 syncOffice();
}
function sampleReply(b){return '<div class="date">Hôm nay</div><div class="user"><div class="bubble">Minh, xem lại luồng đăng nhập và đề xuất những phần cần sửa trước khi triển khai.</div><div class="stamp">10:38 · minh họa</div></div><div class="reply">'+avatar(b,'round')+'<div><h4>'+esc(b.name)+' <span>10:42</span></h4><p>Mình sẽ tách phần kiểm tra thành ba bước để dễ review và hạn chế ảnh hưởng đến các tính năng hiện tại.</p><p><strong>Đề xuất triển khai</strong></p><ul><li><strong>Phiên đăng nhập:</strong> chuẩn hóa xử lý token hết hạn và chuyển hướng.</li><li><strong>Phân quyền:</strong> kiểm tra quyền truy cập trước khi tải dữ liệu.</li><li><strong>Kiểm thử:</strong> bổ sung trường hợp hết phiên, mất kết nối và đăng xuất.</li></ul><div class="workcard"><span class="glyph">'+icon('file')+'</span><div><strong>login-flow.md</strong><div class="sub">Tài liệu minh họa · 3 mục</div></div><span class="fill"></span>'+icon('down')+'</div><p>Mình sẽ bắt đầu với luồng phiên đăng nhập trước; những phần còn lại có thể được giao cho Mướp và Cam để review độc lập.</p><div class="actions"><button data-demo="Sao chép">'+icon('copy')+' Sao chép</button><button data-demo="Lưu ghi chú">'+icon('memo')+' Ghi chú</button></div></div></div><div class="note">Nội dung minh họa giao diện — không phải phản hồi AI thật.</div>'}
function turnView(t,b){
 const status=t.status,phase=t.phase||0;
 const body=phase>1?'<p>Đã mô phỏng việc phân tích yêu cầu và tạo kế hoạch kiểm tra.</p>':'<p class="sub">Đang mô phỏng quy trình làm việc…</p>';
 const tool=phase>0?'<details class="tool-activity" data-tool="'+t.id+'" '+(openToolGroups.has(t.id)?'open':'')+'><summary>'+icon('terminal')+' Hoạt động công cụ · demo <span class="fill"></span>'+icon('down')+'</summary><div>✓ Đọc cấu trúc workspace minh họa\n'+(phase>1?'✓ Kiểm tra yêu cầu\n':'')+(phase>2?'✓ Chuẩn bị kết quả minh họa':'')+'</div></details>':'';
 const result=status==='failed'?'<div class="failure"><strong>Lỗi mô phỏng</strong><div>Provider không phản hồi trong kịch bản thử nghiệm.</div><button data-retry="'+t.id+'">Thử lại</button></div>':status==='completed'?'<p><strong>Hoàn thành bản demo.</strong> Kế hoạch đã sẵn sàng để review. Không có file hoặc provider thật nào được gọi.</p>':status==='cancelled'?'<p class="sub">Đã dừng tác vụ minh họa.</p>':'';
 return '<div class="user"><div class="bubble">'+esc(t.prompt)+'</div><div class="stamp">Bạn · concept</div></div><div class="reply">'+avatar(b,'round')+'<div><h4>'+esc(b.name)+' <span class="fake-run '+(status==='failed'?'error':status)+'">'+statusLabels[status]+'</span></h4>'+body+tool+result+'</div></div>';
}
function renderPane(pane){
 const s=getSession(pane.current),b=s?getBot(s.bot):selectedBot(),project=s?getProject(s.project):selectedProject(),running=s?.turns.some(t=>t.status==='running');
 const tabs=pane.tabs.map(id=>{const s=getSession(id);if(!s)return '';return '<button class="tab '+(pane.current===id?'active':'')+'" data-session="'+id+'">'+icon('chat')+'<span class="tab-label">'+esc(s.name)+'</span><span class="x" data-close-tab="'+id+'">×</span></button>'}).join('');
 let transcript;
 if(!s)transcript='<div class="empty">'+avatar(b)+'<h2>'+esc(project?.name||'Workspace của tôi')+'</h2><p>Chọn đồng đội và bắt đầu phiên làm việc mới.</p><div class="empty-actions"><button class="primary" data-new>Hội thoại mới</button><button class="secondary" data-project-modal>Mở workspace</button></div></div>';
 else if(!s.example&&!s.turns.length)transcript='<div class="empty">'+avatar(b)+'<h2>Nhắn '+esc(b.name)+'</h2><p>'+esc(b.role||'Đồng đội')+' · '+esc(providerName(b.provider))+'</p><p class="sub">Gửi một yêu cầu để xem quy trình minh họa.</p></div>';
 else transcript='<div class="transcript">'+(s.example?sampleReply(b):'')+s.turns.map(t=>turnView(t,b)).join('')+'</div>';
 const missing=!available(b.provider);
 const composer=s?'<div class="composer-wrap">'+(missing?'<div class="provider-note">CLI chưa được phát hiện (concept) <button data-provider-setup="'+b.provider+'">Thiết lập</button></div>':'')+'<div class="composer"><textarea data-draft="'+s.id+'" '+(running?'disabled':'')+' placeholder="Nhắn '+esc(b.name)+'…">'+esc(s.draft||'')+'</textarea><div class="controls"><button title="Đính kèm" data-demo="Đính kèm">'+icon('plus')+'</button><button class="permission" data-edit-bot="'+b.id+'">'+icon('shield')+' '+esc(permissionLabels[b.permission]||'Hỏi trước')+'</button><span class="fill"></span><button class="provider-button" data-provider-setup="'+b.provider+'">'+icon('cpu')+' '+esc(providerName(b.provider))+'</button><button title="Mô phỏng lỗi" aria-label="Mô phỏng lỗi" data-run-error="'+s.id+'" '+(running||missing?'disabled':'')+'>'+icon('more')+'</button>'+(running?'<button class="stop" data-stop="'+s.id+'">Dừng</button>':'<button class="send" data-send="'+s.id+'" '+(missing?'disabled':'')+' title="Gửi demo">'+icon('arrow')+'</button>')+'</div></div><footer>'+icon('laptop')+' Local host · '+icon('folder')+' <span class="footer-path">'+esc(project?.folder||'Chưa chọn thư mục')+'</span><span class="fill"></span> Concept</footer></div>':'';
 return '<div class="tabs">'+tabs+'<button class="tool" data-new title="Hội thoại mới">'+icon('plus')+'</button><span class="fill"></span>'+(state.panes.length>1?'<button class="tool" data-close-pane="'+pane.id+'" title="Đóng khung">'+icon('x')+'</button>':'')+'</div><div class="main-head">'+avatar(b,'round')+'<div class="detail"><b>'+esc(s?.name||'Workspace')+'</b><div class="sub">'+esc(b.name)+' · '+esc(providerName(b.provider))+' · '+esc(project?.name||'Chưa chọn thư mục')+'</div></div><button class="ghost" title="Chỉnh sửa bot" data-edit-bot="'+b.id+'">'+icon('gear')+'</button></div><div class="content">'+transcript+'</div>'+composer;
}
function renderPanes(){
 const workspace=$('#paneWorkspace');const size=['','one','two','three'][state.panes.length];workspace.className=size+' '+state.direction;
 workspace.innerHTML=state.panes.map(p=>'<section class="pane '+(p.id===state.focus?'focused':'')+'" data-pane="'+p.id+'">'+renderPane(p)+'</section>').join('');
 document.querySelectorAll('.pane').forEach(p=>{const c=p.querySelector('.content');c.scrollTop=c.scrollHeight});
}
function refreshSession(id){
 for(const p of state.panes.filter(p=>p.current===id)){
  const el=document.querySelector('[data-pane="'+p.id+'"]');if(!el)continue;
  el.innerHTML=renderPane(p);const c=el.querySelector('.content');c.scrollTop=c.scrollHeight;
 }
 renderSidebar();renderDock();syncOffice();save();
}
function render(){renderSidebar();renderHeader();renderPanes();renderDock();renderOffice();document.body.classList.toggle('dark',state.theme==='dark');save()}
function run(s,forceError=false,promptOverride=''){
 if(!s||s.turns.some(t=>t.status==='running'))return;
 const b=getBot(s.bot);
 if(!available(b.provider)){setup?.showMissingProvider(b.provider);return}
 const prompt=promptOverride||s.draft.trim();
 if(!prompt){toast('Nhập yêu cầu trước khi gửi demo');return}
 const turn={id:uid(),prompt,status:'running',phase:0};s.turns.push(turn);s.draft='';
 if(s.name==='Hội thoại mới')s.name=prompt.slice(0,40);
 refreshSession(s.id);
 const handle=setInterval(()=>{
  if(turn.status!=='running'){clearInterval(handle);timers.delete(turn.id);return}
  turn.phase++;
  if(turn.phase>=4){turn.status=forceError?'failed':'completed';clearInterval(handle);timers.delete(turn.id)}
  refreshSession(s.id);
 },1000);timers.set(turn.id,handle);
}
function stop(id){
 const s=getSession(id);const t=s?.turns.find(t=>t.status==='running');if(!t)return;
 clearInterval(timers.get(t.id));timers.delete(t.id);t.status='cancelled';refreshSession(id);
}
function retry(turnId){
 const s=state.sessions.find(s=>s.turns.some(t=>t.id===turnId));const t=s?.turns.find(t=>t.id===turnId);if(!t)return;
 run(s,false,t.prompt);
}
function assign(botID){
 const b=getBot(botID);
 if(assigned.has(botID)){assigned.delete(botID);toast('Đã kết thúc nhiệm vụ minh họa của '+b.name)}
 else {assigned.add(botID);toast('Đã giao nhiệm vụ minh họa cho '+b.name)}
 state.assignedIds=[...assigned];save();renderSidebar();renderDock();syncOffice();
}
function item(i,t,sub){return '<div class="dock-item"><span class="glyph">'+icon(i)+'</span><div class="detail"><b>'+esc(t)+'</b><div class="sub">'+esc(sub)+'</div></div></div>'}
function renderDock(){
 const b=selectedBot(),life=officeBots().find(v=>v.id===b.id),status=life.status==='running'?'Đang chạy':life.assigned?'Được giao việc':life.openChats?'Rảnh trong văn phòng':'Ngoài văn phòng';
 document.querySelectorAll('[data-dock]').forEach(x=>x.classList.toggle('active',x.dataset.dock===state.dock));let h='';
 if(state.dock==='home'){
  h='<div class="profile">'+avatar(b)+'<div><h3>'+esc(b.name)+'</h3><div class="sub">'+esc(b.role||'Đồng đội')+'</div><span class="pill">'+esc(status)+' · demo</span></div></div><div class="dock-title">Danh tính <button data-edit-bot="'+b.id+'">Chỉnh sửa</button></div><p class="note persona-note">'+esc(b.persona||'Chưa cấu hình danh tính.')+'</p><div class="dock-title">Workspace</div>'+item('laptop','Host',b.host)+item('cpu',providerName(b.provider),available(b.provider)?'CLI được phát hiện · mô phỏng':'CLI chưa phát hiện')+item('shield','Quyền mặc định',permissionLabels[b.permission])+item('folder',selectedProject()?.name||'Chưa có workspace',selectedProject()?.folder||'')+'<div class="dock-title">Nhiệm vụ <button data-assign="'+b.id+'">'+(assigned.has(b.id)?'Kết thúc demo':'+ Giao việc demo')+'</button></div>'+item('clock',assigned.has(b.id)?'Được giao nhiệm vụ minh họa':'Chưa có nhiệm vụ',life.openChats+' hội thoại đang mở')+'<div class="note">Trạng thái mô phỏng, không phải tác vụ AI thật.</div>';
 }else if(state.dock==='connectors'){
  h='<div class="dock-title">Kết nối <button data-demo="Thêm connector">+ Thêm</button></div>'+item('terminal','Local tools','Chưa kết nối')+item('link','GitHub','Chưa kết nối')+item('link','Slack','Chưa kết nối')+item('link','MCP server','Chưa kết nối')+'<p class="note">Không có tài khoản hoặc thông tin đăng nhập được truy cập trong bản concept.</p>';
 }else if(state.dock==='chats'){
  h='<div class="dock-title">Hội thoại <button data-new>+ Mới</button></div>'+state.sessions.filter(s=>s.bot===b.id).map(s=>'<button class="bot" data-session="'+s.id+'">'+icon('chat')+'<span class="detail"><b>'+esc(s.name)+'</b><small>'+esc(getProject(s.project)?.name||'Workspace')+'</small></span></button>').join('');
 }else{
  h='<div class="dock-title">Tài liệu của bot <button data-demo="Thêm tệp">+ Thêm</button></div>'+item('file','SOUL.md','Danh tính và phong cách')+item('file','MEMORY.md','Ghi nhớ')+item('file','AGENTS.md','Quy tắc làm việc')+item('folder','skills','Kỹ năng minh họa')+'<p class="note">Cấu trúc ví dụ. Không truy cập filesystem thật.</p>';
 }
 $('#dockContent').innerHTML=h;
}
function closeModal(id){document.getElementById(id)?.classList.remove('open')}
function openBotModal(botID=null){
 editingBot=botID;const b=botID?getBot(botID):null;
 picked=b?.avatar||'black';$('#botForm').reset();$('#botModalTitle').textContent=b?'Chỉnh sửa bot':'Thêm đồng đội';$('#saveBot').textContent=b?'Lưu thay đổi':'Tạo bot';
 $('#botProvider').innerHTML=state.providers.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('');
 if(b){for(const field of ['name','role','persona','provider','permission','host'])$('#botForm').elements[field].value=b[field]||''}
 $('#avatarGrid').innerHTML=ids.map(id=>'<button type="button" class="pick '+(picked===id?'active':'')+'" data-pick="'+id+'"><img src="avatars/'+id+'.png" alt="'+id+'"></button>').join('');
 $('#botModal').classList.add('open');$('#botForm').elements.name.focus();
}
function openProjectModal(){
 $('#projectForm').reset();
 $('#folderChoices').innerHTML=['~/Workspace/clawen','~/Workspace/sample-app','~/Workspace/example-project','~/Workspace/research'].map(f=>'<button type="button" class="folder-choice" data-folder="'+esc(f)+'">'+icon('folder')+'<span>'+esc(f)+'</span>'+icon('down')+'</button>').join('');
 $('#projectModal').classList.add('open');$('#projectForm').elements.name.focus();
}
$('#botForm').onsubmit=e=>{
 e.preventDefault();const f=new FormData(e.target);
 const b={id:editingBot||uid(),name:String(f.get('name')).trim(),role:String(f.get('role')).trim(),persona:String(f.get('persona')).trim(),avatar:picked,provider:f.get('provider'),permission:f.get('permission'),host:f.get('host'),status:'idle'};
 if(!b.name)return;
 if(editingBot){state.bots=state.bots.map(x=>x.id===editingBot?b:x);state.bot=b.id;closeModal('botModal');render()}
 else {state.bots.push(b);state.bot=b.id;closeModal('botModal');createChat(b.id)}
};
$('#projectForm').onsubmit=e=>{
 e.preventDefault();const f=new FormData(e.target),name=String(f.get('name')).trim(),folder=String(f.get('folder')).trim();
 if(!name||!folder){toast('Chọn một thư mục minh họa');return}
 const existing=state.projects.find(p=>p.folder===folder);
 const p=existing||{id:uid(),name,folder};if(!existing)state.projects.push(p);
 closeModal('projectModal');selectProject(p.id);
};

document.addEventListener('click',e=>{
 const close=e.target.closest('[data-close-tab]');
 if(close){const p=state.panes.find(p=>p.id===close.closest('.pane').dataset.pane);closeTab(p,close.dataset.closeTab);return}
 const el=e.target.closest('button');
 if(!el)return;
 const paneEl=el.closest('.pane'),pane=paneEl?state.panes.find(p=>p.id===paneEl.dataset.pane):focused();
 if(paneEl&&state.focus!==pane.id)focus(pane.id);
 if(el.dataset.close)return closeModal(el.dataset.close);
 if(el.dataset.closePane)return closePane(el.dataset.closePane);
 if(el.dataset.bot)return selectBot(el.dataset.bot);
 if(el.dataset.session)return openSession(el.dataset.session,pane);
 if(el.dataset.project)return selectProject(el.dataset.project);
 if(el.dataset.collapseProject){const id=el.dataset.collapseProject;collapsed.has(id)?collapsed.delete(id):collapsed.add(id);renderSidebar();return}
 if(el.dataset.newProject)return createChat(state.bot,el.dataset.newProject,pane);
 if(el.dataset.dock){state.dock=el.dataset.dock;renderDock();save();return}
 if(el.hasAttribute('data-new'))return createChat(state.bot,state.project,pane);
 if(el.hasAttribute('data-project-modal'))return openProjectModal();
 if(el.dataset.editBot)return openBotModal(el.dataset.editBot);
 if(el.dataset.providerSetup)return setup?.showMissingProvider(el.dataset.providerSetup);
 if(el.dataset.send)return run(getSession(el.dataset.send));
 if(el.dataset.runError)return run(getSession(el.dataset.runError),true);
 if(el.dataset.stop)return stop(el.dataset.stop);
 if(el.dataset.retry)return retry(el.dataset.retry);
 if(el.dataset.assign)return assign(el.dataset.assign);
 if(el.dataset.pick){picked=el.dataset.pick;document.querySelectorAll('[data-pick]').forEach(x=>x.classList.toggle('active',x.dataset.pick===picked));return}
 if(el.dataset.folder){$('#projectForm').elements.folder.value=el.dataset.folder;document.querySelectorAll('[data-folder]').forEach(x=>x.classList.toggle('active',x===el));if(!$('#projectForm').elements.name.value)$('#projectForm').elements.name.value=el.dataset.folder.split('/').at(-1);return}
 if(el.dataset.demo)toast(el.dataset.demo+' · chỉ minh họa');
});
document.addEventListener('input',e=>{if(e.target.dataset.draft){const s=getSession(e.target.dataset.draft);if(s){s.draft=e.target.value;save()}}});
document.addEventListener('focusin',e=>{const p=e.target.closest('.pane');if(p&&state.focus!==p.dataset.pane)focus(p.dataset.pane)});
document.addEventListener('toggle',e=>{if(e.target.dataset.tool){if(e.target.open)openToolGroups.add(e.target.dataset.tool);else openToolGroups.delete(e.target.dataset.tool)}},true);
document.querySelectorAll('.modal-back').forEach(m=>m.onclick=e=>{if(e.target===m)closeModal(m.id)});
$('#newBot').onclick=$('#newTop').onclick=()=>openBotModal();$('#newProject').onclick=$('#workspaceProject').onclick=openProjectModal;
$('#homeProject').onclick=()=>{focused().current=null;state.office='hidden';render()};
$('#search').oninput=renderSidebar;$('#newChat').onclick=()=>createChat();
$('#splitChat').onclick=()=>split('horizontal');$('#splitVertical').onclick=()=>split('vertical');
$('#officeRail').onclick=()=>setOffice(state.office==='full'?'hidden':'full');$('#chatRail').onclick=()=>setOffice('hidden');$('#toggleOffice').onclick=()=>setOffice(state.office==='docked'?'hidden':'docked');
$('#sidebarRail').onclick=()=>$('#app').classList.toggle('no-side');$('#inspectorRail').onclick=$('#hideDock').onclick=()=>$('#app').classList.toggle('no-dock');$('#themeRail').onclick=()=>{state.theme=state.theme==='light'?'dark':'light';render()};
$('#settingsRail').onclick=()=>setup?.showSettings();$('#terminalRail').onclick=()=>setup?.toggleTerminal();
document.addEventListener('keydown',e=>{
 if(e.key==='Escape')document.querySelectorAll('.modal-back.open').forEach(m=>closeModal(m.id));
 if((e.ctrlKey||e.metaKey)&&e.key==='k'){e.preventDefault();$('#search').focus()}
 if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&e.target.dataset.draft){e.preventDefault();run(getSession(e.target.dataset.draft))}
});
const setupOptions={
 getProviders:()=>state.providers,
 setProviders:updated=>{state.providers=updated;render()},
 getWorkspace:()=>selectedProject()?.folder||'~/Workspace/example-project',
 setTheme:theme=>{state.theme=theme;render()},
 openChat:()=>{state.onboarded=true;save();createChat()},
 onDone:()=>{state.onboarded=true;save();render()}
};
if(window.ConceptSetup)setup=window.ConceptSetup.install(setupOptions);
render();
if(setup&&!state.onboarded)setup.showOnboarding();
