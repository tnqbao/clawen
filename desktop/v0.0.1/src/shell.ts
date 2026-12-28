import { handleComposerKey } from './composer-keyboard.js';
import { runtimeBinding, type AgentID, type AgentIdentity } from './runtime-client.js';
import { RuntimeChat } from './runtime-chat.js';
import { installProviderSettings } from './provider-settings.js';
import { installOnboarding } from './onboarding.js';
import { installRosterControls } from './roster-dialog.js';

type Panel='conversations'|'office'|'chat';
type Skin=AgentID;
interface Agent {id:Skin;name:string;role:string;model:string;mode:string;subject:string;active:boolean;request:string;response:string;steps:string[];tool:string;activity:string}
const agents:Agent[]=[
{id:'black',name:'Minh',role:'Planner',model:'Claude Sonnet',mode:'Plan',subject:'Kế hoạch workspace',active:true,request:'Minh, chia việc Phase 2 cho cả nhóm và tiếp tục làm theo bản mockup nhé.',response:'Ok, t sẽ chia việc như sau.',steps:['Phân tích và chốt bố cục','Cam triển khai workspace','Mướp kiểm thử tương tác'],tool:'Đọc cấu trúc dự án',activity:'Minh → Cam: Triển khai bố cục'},
{id:'orange',name:'Cam',role:'Developer',model:'Codex',mode:'Code',subject:'Triển khai bố cục',active:true,request:'Cam, dựng giao diện ba panel theo thiết kế đã duyệt.',response:'T đã nhận nhiệm vụ từ Minh. Đây là các bước dự kiến:',steps:['Đọc mockup và yêu cầu','Dựng workspace ba panel','Kiểm tra resize và đổi vị trí'],tool:'Chuẩn bị giao diện',activity:'Cam · Triển khai bố cục'},
{id:'cat4',name:'Mướp',role:'Reviewer',model:'Gemini',mode:'Review',subject:'Review giao diện',active:true,request:'Mướp, kiểm tra layout và các tương tác cơ bản nhé.',response:'T sẽ review theo checklist này.',steps:['Xem bố cục mặc định','Kiểm tra trạng thái hội thoại','Đánh giá trải nghiệm desktop'],tool:'Đọc checklist',activity:'Mướp · Review giao diện'},
{id:'calico',name:'Tam thể',role:'Designer',model:'OpenCode',mode:'Design',subject:'Bản thiết kế UI',active:false,request:'Giữ giao diện phẳng, trung tính, ít card.',response:'Bản thiết kế mockup đã hoàn thành.',steps:['Chọn màu xám trắng','Sắp xếp ba panel','Chuẩn bị component'],tool:'Xem bản thiết kế',activity:'Tam thể · Thiết kế UI'},
{id:'cat5',name:'Siamese',role:'Research',model:'OpenRouter',mode:'Ask',subject:'Nghiên cứu provider',active:false,request:'Tổng hợp các lựa chọn provider và agent harness.',response:'T sẽ để lại các mục nghiên cứu cho phiên sau.',steps:['So sánh provider','Tìm chuẩn ACP và MCP','Tóm tắt các lựa chọn'],tool:'Danh sách nguồn',activity:'Siamese · Nghiên cứu provider'},
{id:'cat6',name:'Trắng',role:'Assistant',model:'Local model',mode:'Ask',subject:'Hội thoại mới',active:false,request:'',response:'',steps:[],tool:'',activity:'Trắng · Đang nghỉ'}];
const byId=(id:Skin)=>agents.find(a=>a.id===id)!;
const $=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const icons={arrow:'<svg viewBox="0 0 20 20"><path d="M3 10h14m-5-5 5 5-5 5"/></svg>',terminal:'<svg viewBox="0 0 20 20"><rect x="2" y="3.5" width="16" height="13" rx="2"/><path d="m5 7 3 3-3 3m5 0h4"/></svg>'};
const esc=(s:string)=>s.replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]!));
const all:Panel[]=['conversations','office','chat'];
const names:Record<Panel,string>={conversations:'Hội thoại',office:'Văn phòng',chat:'Chat AI'};
interface Layout {order:Panel[];visible:Record<Panel,boolean>;weights:Record<Panel,number>}
const binding = runtimeBinding();
const legacyLayout = (): Layout => ({
    order: ['conversations', 'office', 'chat'],
    visible: { conversations: true, office: true, chat: true },
    weights: { conversations: 236, office: 660, chat: 540 },
});

const defaultLayout = (): Layout => binding ? {
    order: ['conversations', 'chat', 'office'],
    visible: { conversations: true, office: false, chat: true },
    weights: { conversations: 244, chat: 1, office: 300 },
} : legacyLayout();

const layoutKey = binding ? 'clawen.ui.layout.v5' : 'clawen.ui.layout.v1';

function validLayout(value: Layout | null): value is Layout {
    return !!value && Array.isArray(value.order) && value.order.length === all.length
        && all.every(key => value.order.includes(key) && typeof value.visible?.[key] === 'boolean'
            && Number.isFinite(value.weights?.[key]) && value.weights[key] > 0)
        && all.some(key => value.visible[key]);
}

function isLegacyDefault(value: Layout): boolean {
    const standard = legacyLayout();
    return value.order.join() === standard.order.join()
        && all.every(key => value.visible[key] && value.weights[key] === standard.weights[key]);
}

function loadLayout(): Layout {
    try {
        const saved = JSON.parse(localStorage.getItem(layoutKey) || 'null') as Layout | null;
        if (validLayout(saved)) return saved;

        if (binding) {
            const v4 = JSON.parse(localStorage.getItem('clawen.ui.layout.v4') || 'null') as Layout | null;
            if (validLayout(v4)) {
                if (v4.weights.conversations === 280) v4.weights.conversations = 244;
                return v4;
            }

            const v3 = JSON.parse(localStorage.getItem('clawen.ui.layout.v3') || 'null') as Layout | null;
            const v3Default = v3?.weights.conversations === 244 && v3.weights.chat === 1010 && v3.weights.office === 375;
            if (validLayout(v3) && !v3Default) return v3;

            const prior = JSON.parse(localStorage.getItem('clawen.ui.layout.v2') || 'null') as Layout | null;
            const previousDefault = prior?.order.join() === 'conversations,chat,office'
                && all.every(key => prior.visible[key])
                && prior.weights.conversations === 248 && prior.weights.chat === 770 && prior.weights.office === 392;
            if (validLayout(prior) && !previousDefault) return prior;

            const old = JSON.parse(localStorage.getItem('clawen.ui.layout.v1') || 'null') as Layout | null;
            if (validLayout(old) && !isLegacyDefault(old)) return old;
        }
    } catch {
        // Storage may be disabled; the default remains fully usable.
    }

    return defaultLayout();
}

let layout=loadLayout(),selected:Skin='black',drafts:Partial<Record<Skin,string>>={},fresh=false,teamFilter='',officeReady=false,restorable:Layout|null=null;
const panels:Record<Panel,HTMLElement>={conversations:$('panel-conversations'),office:$('panel-office'),chat:$('panel-chat')};
const splitters=[0,1].map(i=>{const d=document.createElement('div');d.className='splitter';d.setAttribute('role','separator');d.setAttribute('aria-orientation','vertical');d.setAttribute('aria-label','Đổi kích thước panel');d.tabIndex=0;d.id='splitter-'+i;$('workspace').append(d);return d});
const frame=$<HTMLIFrameElement>('officeFrame');

const narrowWindow = window.matchMedia('(max-width: 949px)');
let narrowSidebar = false;
let narrowPrimary: 'chat' | 'office' = layout.visible.chat || !layout.visible.office ? 'chat' : 'office';

function isNarrow(): boolean {
    return !!binding && narrowWindow.matches;
}

function displayedPanels(): Record<Panel, boolean> {
    if (!isNarrow()) return layout.visible;

    return { conversations: narrowSidebar, chat: narrowPrimary === 'chat', office: narrowPrimary === 'office' };
}


const liveAgents: AgentIdentity[] = [];
const liveChat = binding ? new RuntimeChat(binding, liveAgents, {
    toast,
    openDialog,
    focusAgent: focusLiveAgent,
    summon(command) {
        if (officeReady) frame.contentWindow?.postMessage(command, '*');
    },
    syncOffice(roster) {
        if (!officeReady) return;

        frame.contentWindow?.postMessage({type:'clawen-runtime-presence', agents:roster}, '*');
    },
}) : null;

function notifyNative(part:'workspace'|'office'){const w=window as typeof window&{go?:{main?:{Preview?:{Ready:(p:string)=>Promise<unknown>}}}};w.go?.main?.Preview?.Ready(part)?.catch(()=>undefined)}
function saveLayout(){try{localStorage.setItem(layoutKey,JSON.stringify(layout))}catch{}}
function fitOffice(): void {
    const box = $('officeFramebox');
    if (box.clientWidth < 1 || box.clientHeight < 1) return;

    frame.style.width = box.clientWidth + 'px';
    frame.style.height = box.clientHeight + 'px';
}
new ResizeObserver(fitOffice).observe($('officeFramebox'));
function applyLayout(persist = true): void {
    const compact = isNarrow();
    const visible = displayedPanels();
    const v = layout.order.filter(key => visible[key] && !(compact && key === 'conversations'));
    elementWorkspace().classList.toggle('workspace-compact', compact);
    for (const key of all) {
        const panel = panels[key];
        panel.hidden = !visible[key];
        panel.classList.toggle('sidebar-overlay', compact && key === 'conversations');
        panel.style.order = String(v.indexOf(key) * 2);
        panel.style.flex = binding
            ? key === 'chat' || v.length === 1 ? '1 1 0'
                : v.includes('chat') ? '0 1 ' + layout.weights[key] + 'px' : layout.weights[key] + ' 1 0'
            : layout.weights[key] + ' 1 0';
        panel.classList.toggle('solo', v.length === 1);
    }

    splitters.forEach((splitter, index) => {
        splitter.hidden = compact || index >= v.length - 1;
        splitter.style.order = String(index * 2 + 1);
        if (splitter.hidden) return;
        splitter.dataset.left = v[index];
        splitter.dataset.right = v[index + 1];
        splitter.setAttribute('aria-label', names[v[index]] + ' / ' + names[v[index + 1]]);
    });

    if (persist) {
        saveLayout();
        rememberSplitLayout();
    }
    $('maximizeOffice').setAttribute('aria-label', v.length === 1 ? 'Khôi phục bố cục' : 'Mở rộng văn phòng');
    updateFocusPresets();
    renderLayoutMenu();
    if (liveChat) {
        liveChat.setChatVisibility(visible.chat && !document.body.classList.contains('settings-active'));
        if (officeReady) frame.contentWindow?.postMessage({ type: 'clawen-office-visibility', visible: visible.office && !document.body.classList.contains('settings-active') }, '*');
    }
    requestAnimationFrame(fitOffice);
}

function elementWorkspace(): HTMLElement {
    return $('workspace');
}

narrowWindow.addEventListener('change', () => {
    narrowSidebar = false;
    narrowPrimary = layout.visible.chat || !layout.visible.office ? 'chat' : 'office';
    applyLayout(false);
});
type FocusPreset = 'chat' | 'balanced' | 'office';
const splitLayoutKey = 'clawen.ui.balanced-layout';
let splitLayout: Layout | null = null;

if (binding) {
    try {
        const saved = JSON.parse(localStorage.getItem(splitLayoutKey) || 'null') as Layout | null;
        if (validLayout(saved) && all.every(panel => saved.visible[panel])) splitLayout = saved;
    } catch {}
}

function rememberSplitLayout(): void {
    if (!binding || !all.every(panel => layout.visible[panel])) return;

    splitLayout = {
        order: [...layout.order],
        visible: { ...layout.visible },
        weights: { ...layout.weights },
    };

    try { localStorage.setItem(splitLayoutKey, JSON.stringify(splitLayout)); } catch {}
}

function updateFocusPresets(): void {
    const visible = displayedPanels();
    const current = visible.chat && visible.office && visible.conversations ? 'balanced'
        : visible.chat && !visible.office ? 'chat'
        : visible.office && !visible.chat ? 'office' : '';

    $('railChat').setAttribute('aria-pressed', String(visible.chat));
    $('railOffice').setAttribute('aria-pressed', String(visible.office));
    $('sidebarToggle').setAttribute('aria-pressed', String(visible.conversations));

    document.querySelectorAll<HTMLButtonElement>('[data-focus]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.focus === current));
    });
}

function focusPreset(preset: FocusPreset): void {
    if (isNarrow()) {
        narrowPrimary = preset === 'office' ? 'office' : 'chat';
        narrowSidebar = preset === 'balanced';
        applyLayout(false);
        return;
    }
    rememberSplitLayout();

    if (preset === 'balanced') layout = splitLayout ? {
        order: [...splitLayout.order],
        visible: { ...splitLayout.visible },
        weights: { ...splitLayout.weights },
    } : { ...defaultLayout(), visible: { conversations: true, chat: true, office: true } };
    else if (preset === 'chat') layout = {
        ...defaultLayout(),
        visible: { conversations: true, chat: true, office: false },
    };
    else layout = {
        ...defaultLayout(),
        visible: { conversations: false, chat: false, office: true },
    };

    restorable = null;
    applyLayout();
}

document.querySelectorAll<HTMLButtonElement>('[data-focus]').forEach(button => {
    button.addEventListener('click', () => focusPreset(button.dataset.focus as FocusPreset));
});

function renderLayoutMenu(){const visible=displayedPanels();const v=layout.order.filter(k=>visible[k]);$('layoutRows').innerHTML=layout.order.map((k,i)=>`<div class="layout-row"><label><input type="checkbox" data-show="${k}" ${visible[k]?'checked':''} ${visible[k]&&v.length===1?'disabled':''}>${names[k]}</label><button data-move="${k}" data-delta="-1" aria-label="Di chuyển ${names[k]} sang trái" ${i===0?'disabled':''}>←</button><button data-move="${k}" data-delta="1" aria-label="Di chuyển ${names[k]} sang phải" ${i===2?'disabled':''}>→</button></div>`).join('')}
function setVisible(k: Panel, value: boolean): void {
    if (isNarrow()) {
        if (k === 'conversations') narrowSidebar = value;
        else narrowPrimary = value ? k : k === 'chat' ? 'office' : 'chat';
        applyLayout(false);
        return;
    }

    if (!value && all.filter(panel => layout.visible[panel]).length === 1) return;
    layout.visible[k] = value;
    restorable = null;
    applyLayout();
}
function move(k:Panel,delta:number){const i=layout.order.indexOf(k),n=i+delta;if(n<0||n>2)return;[layout.order[i],layout.order[n]]=[layout.order[n],layout.order[i]];restorable=null;applyLayout()}
function resizePair(l:Panel,r:Panel,delta:number,w1:number,w2:number,o1:number,o2:number){
 const m1=parseFloat(getComputedStyle(panels[l]).minWidth)||176,m2=parseFloat(getComputedStyle(panels[r]).minWidth)||176;
 const max1=parseFloat(getComputedStyle(panels[l]).maxWidth)||Number.POSITIVE_INFINITY;
 const max2=parseFloat(getComputedStyle(panels[r]).maxWidth)||Number.POSITIVE_INFINITY;
 const d=Math.max(m1-w1,w2-max2,Math.min(w2-m2,max1-w1,delta));
 if (binding && layout.visible.chat) {
  if(l!=='chat'){layout.weights[l]=Math.round(w1+d);panels[l].style.flexBasis=layout.weights[l]+'px'}
  if(r!=='chat'){layout.weights[r]=Math.round(w2-d);panels[r].style.flexBasis=layout.weights[r]+'px'}
  return;
 }
 const total=o1+o2,sum=w1+w2;layout.weights[l]=Math.max(1,total*(w1+d)/sum);layout.weights[r]=Math.max(1,total*(w2-d)/sum);
 panels[l].style.flexGrow=String(layout.weights[l]);panels[r].style.flexGrow=String(layout.weights[r])
}
for(const s of splitters){
 s.addEventListener('pointerdown',e=>{
  if(e.button!==0)return;const l=s.dataset.left as Panel,r=s.dataset.right as Panel;if(!l||!r)return;
  const start=e.clientX,w1=panels[l].getBoundingClientRect().width,w2=panels[r].getBoundingClientRect().width,o1=layout.weights[l],o2=layout.weights[r];
  s.setPointerCapture(e.pointerId);$('workspace').classList.add('resizing');s.classList.add('dragging');
  const onMove=(ev:PointerEvent)=>resizePair(l,r,ev.clientX-start,w1,w2,o1,o2);
  const onEnd=()=>{s.removeEventListener('pointermove',onMove);s.removeEventListener('pointerup',onEnd);s.removeEventListener('pointercancel',onEnd);$('workspace').classList.remove('resizing');s.classList.remove('dragging');saveLayout();rememberSplitLayout();restorable=null;fitOffice()};
  s.addEventListener('pointermove',onMove);s.addEventListener('pointerup',onEnd);s.addEventListener('pointercancel',onEnd)
 });
 s.addEventListener('keydown',e=>{if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;e.preventDefault();const l=s.dataset.left as Panel,r=s.dataset.right as Panel;if(!l||!r)return;resizePair(l,r,e.key==='ArrowLeft'?-24:24,panels[l].getBoundingClientRect().width,panels[r].getBoundingClientRect().width,layout.weights[l],layout.weights[r]);saveLayout();rememberSplitLayout()})
}
function renderList(){
 const q=$<HTMLInputElement>('searchInput').value.toLocaleLowerCase().trim();

 if (liveChat) {
    liveChat.renderList(q);
    return;
 }

 const list=agents.filter(a=>(!teamFilter||(teamFilter==='development'?a.active:!a.active))&&(!q||[a.name,a.role,a.subject,a.model].join(' ').toLocaleLowerCase().includes(q)));
 $('conversationList').innerHTML=list.map(a=>`<button class="conversation ${a.id===selected&&!fresh?'selected':''}" data-agent="${a.id}" aria-current="${a.id===selected&&!fresh?'true':'false'}"><img src="avatars/${a.id}.png" alt=""><div class="conv-txt"><strong>${esc(a.name+' · '+a.role)}</strong><small>${esc(a.subject)}</small></div>${a.active?'<span class="active-dot"></span>':''}</button>`).join('')||'<p style="padding:12px;color:var(--muted)">Không tìm thấy hội thoại.</p>'
}
function renderChat(){
 if (liveChat) {
    liveChat.renderChat();
    return;
 }

 const a=byId(selected);$<HTMLImageElement>('chatAvatar').src='avatars/'+a.id+'.png';$('chatName').textContent=a.name+' · '+a.role;$('chatTitle').textContent=fresh?'Hội thoại mới':a.subject;$('modelButton').textContent=a.model;
 $('modelSelect').innerHTML=esc(a.model+' · '+a.mode)+' <svg viewBox="0 0 20 20"><path d="m6 8 4 4 4-4"/></svg>';
 const d=$<HTMLTextAreaElement>('draft');d.placeholder='Nhắn '+a.name+' · '+a.role+'…';d.value=drafts[a.id]||'';updateDraft();
 let html='<p class="today">Hôm nay</p>';
 if(!fresh&&a.request){html+=`<div class="human">${esc(a.request)}</div><p class="assistant-text">${esc(a.response)}</p><div class="steps"><b>Kế hoạch</b>${a.steps.map((s,i)=>`<div class="step ${i===a.steps.length-1&&a.active?'pending':''}"><span class="mark">${i===a.steps.length-1&&a.active?'○':'✓'}</span>${esc(s)}</div>`).join('')}</div>`;
 if(a.id==='black')html+='<div class="tool-row">'+icons.arrow+'<span><strong>Giao việc cho Cam</strong><small>Workspace: Clawen · Đã nhận</small></span></div>';
 html+='<div class="tool-row">'+icons.terminal+'<span><strong>'+esc(a.tool)+'</strong><small>Hoạt động minh họa · Không thực thi</small></span></div>';
 }else html+='<p style="text-align:center;margin-top:20%;color:var(--muted)">Bắt đầu một hội thoại mới với '+esc(a.name)+'.</p>';
 $('transcript').innerHTML=html;$('transcript').scrollTop=0;$('chatStatus').textContent=!fresh&&a.active?'Đang theo dõi tiến độ nhóm…':'Sẵn sàng · bản xem trước';$('activityText').textContent=a.activity;renderList()
}
function focusLiveAgent(id: Skin, revealChat = true): void {
    const changed = id !== selected;
    selected = id;

    if (revealChat && isNarrow() && (narrowPrimary !== 'chat' || narrowSidebar)) {
        narrowPrimary = 'chat';
        narrowSidebar = false;
        applyLayout(false);
    } else if (revealChat && !isNarrow() && !layout.visible.chat) {
        layout.visible.chat = true;
        applyLayout();
    }

    if (changed && officeReady) {
        frame.contentWindow?.postMessage({type: 'clawen-shell-select', id}, '*');
    }
}

function selectAgent(id:Skin,fromOffice=false){
    if(!(liveChat ? liveAgents : agents).some(a=>a.id===id))return;

    if (liveChat) {
        if (fromOffice) selected = id;
        focusLiveAgent(id);
        liveChat.selectAgent(id);
        return;
    }

    if(id===selected&&!fresh)return;
    selected=id;
    fresh=false;
    renderChat();

    if(!layout.visible.chat){layout.visible.chat=true;applyLayout()}
    if(!fromOffice&&officeReady){frame.contentWindow?.postMessage({type:'clawen-shell-select',id},'*')}
}
function updateDraft(){
    if (liveChat) return;

    const d=$<HTMLTextAreaElement>('draft');
    drafts[selected]=d.value;
    $('sendButton').classList.toggle('ready',Boolean(d.value.trim()));
}
let toastTimer=0;
function toast(msg:string){$('toast').textContent=msg;$('toast').hidden=false;window.clearTimeout(toastTimer);toastTimer=window.setTimeout(()=>$('toast').hidden=true,2800)}
function openDialog(title:string,html:string){$('dialogTitle').textContent=title;$('dialogBody').innerHTML=html;const d=$<HTMLDialogElement>('settingsDialog');if(!d.open)d.showModal()}
function openSettings() {
    window.dispatchEvent(new CustomEvent('clawen:open-settings'));
}
$('conversationList').addEventListener('click', event => {
    if (liveChat) return;

    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-agent]');
    if (button?.dataset.agent) selectAgent(button.dataset.agent);
});
$('searchInput').addEventListener('input',renderList);
document.querySelectorAll<HTMLButtonElement>('.team').forEach(button=>button.addEventListener('click',()=>{
    teamFilter=teamFilter===button.dataset.team?'':button.dataset.team||'';
    document.querySelectorAll<HTMLButtonElement>('.team').forEach(item=>{
        item.dataset.teamActive=String(item.dataset.team===teamFilter);
    });
    renderList();
}));
$('newChat').addEventListener('click',()=>{
    if (liveChat) {
        void liveChat.openNewSession();
        return;
    }

    fresh=true;
    renderChat();
    $<HTMLTextAreaElement>('draft').focus();
});
$('draft').addEventListener('input',updateDraft);
function sendPrompt() {
    if (liveChat) {
        void liveChat.send();
        return;
    }

    toast('UI preview: chưa có kết nối AI. Bản nháp vẫn được giữ.');
}

$('sendButton').addEventListener('click', sendPrompt);
$('draft').addEventListener('keydown', event => handleComposerKey(event as KeyboardEvent, sendPrompt));
$('attachButton').addEventListener('click',()=>toast('Tệp đính kèm sẽ có ở phiên bản sau.'));
function openProviders(): void {
    window.dispatchEvent(new CustomEvent('clawen:open-settings', { detail: { section: 'providers' } }));
}
$('modelButton').addEventListener('click',openProviders);
$('modelSelect').addEventListener('click',openProviders);

$('settingsButton').addEventListener('click',openSettings);
$('settingsBottom').addEventListener('click',openSettings);
$('railChat').addEventListener('click', () => {
    window.dispatchEvent(new Event('clawen:close-settings'));
    if (isNarrow()) {
        narrowPrimary = 'chat';
        narrowSidebar = false;
        applyLayout(false);
        return;
    }
    layout.visible.chat = true;
    layout.visible.office = false;
    applyLayout();
});
$('railOffice').addEventListener('click', () => {
    const wasSettings = document.body.classList.contains('settings-active');
    window.dispatchEvent(new Event('clawen:close-settings'));
    setVisible('office', wasSettings || !displayedPanels().office);
});
$('scheduledButton').addEventListener('click',()=>openDialog('Tác vụ định kỳ','<p>Chưa có tác vụ. Đây là khu vực thiết kế trước cho phiên bản sau.</p>'));
$('chatOptions').addEventListener('click',()=>{
    if (liveChat) {
        void liveChat.openNewSession();
        return;
    }

    openDialog('Hội thoại','<p>Quản lý hội thoại sẽ được kết nối với dữ liệu thực ở phiên bản sau.</p>');
});
$('closeDialog').addEventListener('click',()=>$<HTMLDialogElement>('settingsDialog').close());
function toggleTheme() {
    const dark = document.body.classList.toggle('dark');
    if (binding) {
        try { localStorage.setItem('clawen.ui.theme', dark ? 'dark' : 'light'); } catch {}
    }

    frame.contentWindow?.postMessage({type:'clawen-shell-theme',dark},'*');
}

$('themeButton').addEventListener('click', toggleTheme);
if (binding) {
    try { document.body.classList.toggle('dark', localStorage.getItem('clawen.ui.theme') === 'dark'); } catch {}
}
$('layoutButton').addEventListener('click',()=>{const m=$('layoutMenu');m.hidden=!m.hidden;$('layoutButton').setAttribute('aria-expanded',String(!m.hidden))});
$('layoutRows').addEventListener('click',e=>{const b=(e.target as HTMLElement).closest<HTMLButtonElement>('button[data-move]');if(b)move(b.dataset.move as Panel,Number(b.dataset.delta))});
$('layoutRows').addEventListener('change',e=>{const t=e.target as HTMLInputElement;if(t.dataset.show)setVisible(t.dataset.show as Panel,t.checked)});
$('resetLayout').addEventListener('click',()=>{layout=defaultLayout();narrowPrimary='chat';narrowSidebar=false;restorable=null;applyLayout()});
$('sidebarToggle').addEventListener('click',()=>setVisible('conversations',!displayedPanels().conversations));
$('maximizeOffice').addEventListener('click',()=>{
 if (isNarrow()) { narrowPrimary = 'chat'; applyLayout(false); return; }
 if(restorable){layout=restorable;restorable=null;applyLayout();return}
 if(all.filter(k=>layout.visible[k]).length===1){layout=defaultLayout();applyLayout();return}
 restorable=JSON.parse(JSON.stringify(layout));layout.visible={conversations:false,office:true,chat:false};applyLayout(false)
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !document.body.classList.contains('settings-active') && isNarrow() && narrowSidebar) {
        narrowSidebar = false;
        applyLayout(false);
        $('sidebarToggle').focus();
    }
});
document.addEventListener('pointerdown',e=>{if(!$('layoutMenu').contains(e.target as Node)&&!$('layoutButton').contains(e.target as Node)){$('layoutMenu').hidden=true;$('layoutButton').setAttribute('aria-expanded','false')}});
window.addEventListener('message',e=>{
 if(e.source!==frame.contentWindow||!e.data||typeof e.data!=='object')return;
 if(e.data.type==='clawen-office-raster'){
 const q=e.data;if(Array.isArray(q.css)&&Array.isArray(q.backing)&&q.css.every(Number.isFinite)&&q.backing.every(Number.isFinite)){const w=window as unknown as {go?:{main?:{Preview?:{Raster:(cssW:number,cssH:number,w:number,h:number,dpr:number)=>Promise<unknown>}}}};w.go?.main?.Preview?.Raster(q.css[0],q.css[1],q.backing[0],q.backing[1],Number(q.dpr)||1)?.catch(()=>undefined)}
 }
 if(e.data.type==='clawen-office-ready'){
    officeReady=true;
    if (liveChat) {
        liveChat.syncOffice();
        frame.contentWindow?.postMessage({type:'clawen-office-visibility',visible:displayedPanels().office && !document.body.classList.contains('settings-active')},'*');
        liveChat.officeAvailable();
        frame.contentWindow?.postMessage({type:'clawen-shell-theme',dark:document.body.classList.contains('dark')},'*');
    }
    else {
        // The disconnected mock is explicitly simulated; native rosters always
        // come from actual persistent agent records, never from these fixtures.
        $('officeStatus').textContent = 'Mô phỏng';
        frame.contentWindow?.postMessage({
            type: 'clawen-runtime-presence',
            agents: agents.map(agent => ({
                id: agent.id, name: agent.name, avatar: agent.id,
                openChats: 1, status: agent.active ? 'running' : 'idle',
                activityLabel: agent.activity,
            })),
        }, '*');
    }

    $('officeDot').classList.add('ready');
    notifyNative('office');

    if(selected!=='black')frame.contentWindow?.postMessage({type:'clawen-shell-select',id:selected},'*');
 }
 if(e.data.type==='clawen-agent-ready' && typeof e.data.id === 'string' && Number.isSafeInteger(e.data.token)) {
    liveChat?.officeAgentReady(e.data.id, e.data.token);
 }
 if(e.data.type==='clawen-office-select'&&(liveChat ? liveAgents : agents).some(a=>a.id===e.data.id)){selectAgent(e.data.id,true)}
});
if (binding) installRosterControls(binding);
const providerSettings = installProviderSettings();
window.addEventListener('clawen:settings-visibility', () => applyLayout(false));
installOnboarding(providerSettings, agents);

applyLayout();
if (liveChat) void liveChat.start();
else renderChat();

notifyNative('workspace');
