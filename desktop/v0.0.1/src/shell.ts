import { locale, saveLocale, t, type Locale } from './i18n.js';
import { handleComposerKey } from './composer-keyboard.js';
import { dispatchShortcuts, shortcutLabel, workspaceShortcutBlocked } from './shortcuts.js';
import { runtimeBinding, type AgentID, type AgentIdentity } from './runtime-client.js';
import { RuntimeChat } from './runtime-chat.js';
import { installProviderSettings } from './provider-settings.js';
import type { LayoutSettingsController } from './layout-settings.js';
import { installOnboarding } from './onboarding.js';
import { installRosterControls } from './roster-dialog.js';
import { mountPanelDrag, placePanel } from './panel-drag.js';
import { OfficeWindowController } from './office-window-client.js';
import { installTeamWorkspace } from './team-workspace.js';
import { activeTheme, applyTheme, nextTheme, readTheme, setTheme, themeLabel, THEME_CHANGE } from './theme.js';

type Panel='conversations'|'office'|'chat';
type Skin=AgentID;
interface Agent {id:Skin;name:string;role:string;model:string;mode:string;subject:string;active:boolean;request:string;response:string;steps:string[];tool:string;activity:string}
const blackMascot = t('Black', 'Đen');

const agents:Agent[]=[
{id:'black',name:blackMascot,role:'Planner',model:'Claude Sonnet',mode:'Plan',subject:t("Workspace plan", 'Kế hoạch workspace'),active:true,request:`${blackMascot}, ${t("divide the Phase 2 work among the team and follow the mockup.", "chia việc Phase 2 cho cả nhóm và tiếp tục làm theo bản mockup nhé.")}`,response:t("Okay, I'll divide the work as follows.", 'Ok, t sẽ chia việc như sau.'),steps:[t("Analyze and finalize the layout", 'Phân tích và chốt bố cục'),t("Cam implements the workspace", 'Cam triển khai workspace'),t("Mướp tests interactions", 'Mướp kiểm thử tương tác')],tool:t("Read project structure", 'Đọc cấu trúc dự án'),activity:`${blackMascot} → Cam: ${t("Implement layout", "Triển khai bố cục")}`},
{id:'orange',name:'Cam',role:'Developer',model:'Codex',mode:'Code',subject:t("Implement layout", 'Triển khai bố cục'),active:true,request:t("Cam, build the three-panel interface based on the approved design.", 'Cam, dựng giao diện ba panel theo thiết kế đã duyệt.'),response:t(`Task received from ${blackMascot}. Here are the planned steps:`, `T đã nhận nhiệm vụ từ ${blackMascot}. Đây là các bước dự kiến:`),steps:[t("Read the mockup and requirements", 'Đọc mockup và yêu cầu'),t("Build three-panel workspace", 'Dựng workspace ba panel'),t("Check resizing and rearrangement", 'Kiểm tra resize và đổi vị trí')],tool:t("Prepare interface", 'Chuẩn bị giao diện'),activity:t("Cam · Implement layout", 'Cam · Triển khai bố cục')},
{id:'cat4',name:'Mướp',role:'Reviewer',model:'Gemini',mode:'Review',subject:t("Review interface", 'Review giao diện'),active:true,request:t("Mướp, check the layout and basic interactions.", 'Mướp, kiểm tra layout và các tương tác cơ bản nhé.'),response:t("I'll review using this checklist.", 'T sẽ review theo checklist này.'),steps:[t("Review default layout", 'Xem bố cục mặc định'),t("Check conversation state", 'Kiểm tra trạng thái hội thoại'),t("Evaluate desktop experience", 'Đánh giá trải nghiệm desktop')],tool:t("Read checklist", 'Đọc checklist'),activity:t("Mướp · Review interface", 'Mướp · Review giao diện')},
{id:'calico',name:'Tam thể',role:'Designer',model:'OpenCode',mode:'Design',subject:t("UI design", 'Bản thiết kế UI'),active:false,request:t("Keep the interface flat, neutral, with fewer cards.", 'Giữ giao diện phẳng, trung tính, ít card.'),response:t("The mockup design is complete.", 'Bản thiết kế mockup đã hoàn thành.'),steps:[t("Choose neutral gray and white", 'Chọn màu xám trắng'),t("Arrange three panels", 'Sắp xếp ba panel'),t("Prepare components", 'Chuẩn bị component')],tool:t("View design", 'Xem bản thiết kế'),activity:t("Tam thể · UI design", 'Tam thể · Thiết kế UI')},
{id:'cat5',name:'Siamese',role:'Research',model:'OpenRouter',mode:'Ask',subject:t("Provider research", 'Nghiên cứu provider'),active:false,request:t("Summarize provider and agent harness options.", 'Tổng hợp các lựa chọn provider và agent harness.'),response:t("I'll leave research notes for the next session.", 'T sẽ để lại các mục nghiên cứu cho phiên sau.'),steps:[t("Compare providers", 'So sánh provider'),t("Review ACP and MCP", 'Tìm chuẩn ACP và MCP'),t("Summarize options", 'Tóm tắt các lựa chọn')],tool:t("Source list", 'Danh sách nguồn'),activity:t("Siamese · Provider research", 'Siamese · Nghiên cứu provider')},
{id:'cat6',name:'Trắng',role:'Assistant',model:'Local model',mode:'Ask',subject:t("New chat", 'Hội thoại mới'),active:false,request:'',response:'',steps:[],tool:'',activity:t("Trắng · Resting", 'Trắng · Đang nghỉ')}];
const byId=(id:Skin)=>agents.find(a=>a.id===id)!;
const $=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const icons={arrow:'<svg viewBox="0 0 20 20"><path d="M3 10h14m-5-5 5 5-5 5"/></svg>',terminal:'<svg viewBox="0 0 20 20"><rect x="2" y="3.5" width="16" height="13" rx="2"/><path d="m5 7 3 3-3 3m5 0h4"/></svg>'};
const esc=(s:string)=>s.replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]!));
const all:Panel[]=['conversations','office','chat'];
const names:Record<Panel,string>={conversations:t("Conversations", 'Hội thoại'),office:t("Office", 'Văn phòng'),chat:'Chat AI'};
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
const splitters=[0,1].map(i=>{const d=document.createElement('div');d.className='splitter';d.setAttribute('role','separator');d.setAttribute('aria-orientation','vertical');d.setAttribute('aria-label',t("Resize panel", 'Đổi kích thước panel'));d.tabIndex=0;d.id='splitter-'+i;$('workspace').append(d);return d});
const frame=$<HTMLIFrameElement>('officeFrame');
const officeWindow = new OfficeWindowController(frame, {
    change(detached) {
        if (!detached) {
            if (isNarrow()) narrowPrimary = 'office';
            else layout.visible.office = true;
        }

        applyLayout(false);
        liveChat?.syncOffice();
        liveChat?.officeAvailable();
    },
    select: id => selectAgent(id, true),
    arrived: (id, token) => liveChat?.officeAgentReady(id, token),
    notice: toast,
});

const syncPanelDrag = mountPanelDrag(elementWorkspace(), {
    panels,
    labels: names,
    order: () => layout.order,
    move(source, slot) {
        layout.order = placePanel(layout.order, source, slot);
        restorable = null;
        applyLayout();
    },
});

const narrowWindow = window.matchMedia('(max-width: 949px)');
let narrowSidebar = false;
let narrowPrimary: 'chat' | 'office' = layout.visible.chat || !layout.visible.office ? 'chat' : 'office';

function isNarrow(): boolean {
    return !!binding && narrowWindow.matches;
}

function displayedPanels(): Record<Panel, boolean> {
    const visible = isNarrow()
        ? { conversations: narrowSidebar, chat: narrowPrimary === 'chat', office: narrowPrimary === 'office' }
        : layout.visible;

    return officeWindow.detached ? { ...visible, office: false, chat: visible.chat || visible.office } : visible;
}


const liveAgents: AgentIdentity[] = [];
const liveChat = binding ? new RuntimeChat(binding, liveAgents, {
    toast,
    openDialog,
    focusAgent: focusLiveAgent,
    summon(command) {
        officeWindow.summon(command);
    },
    syncOffice(roster) {
        officeWindow.roster(roster);
    },
}) : null;
const teamTasks = liveChat ? installTeamWorkspace({
    reveal() {
        if (isNarrow()) {
            narrowPrimary = 'chat';
            narrowSidebar = false;
            applyLayout(false);
        } else {
            layout.visible.chat = true;
            applyLayout();
        }
    },
    layoutChanged: () => applyLayout(false),
    openSession: id => void liveChat.openPersistedSession(id),
}) : undefined;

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

    syncPanelDrag();
    if (persist) saveLayout();
    const expandOffice = $<HTMLButtonElement>('maximizeOffice');
    const expanded = v.length === 1 && visible.office;
    const expandLabel = expanded ? t('Restore layout', 'Khôi phục bố cục') : t('Expand office', 'Mở rộng văn phòng');
    expandOffice.title = expandLabel;
    expandOffice.setAttribute('aria-label', expandLabel);
    expandOffice.setAttribute('aria-pressed', String(expanded));
    expandOffice.querySelector('path')?.setAttribute('d', expanded
        ? 'M3 7h4V3m10 4h-4V3M3 13h4v4m10-4h-4v4'
        : 'M7 3H3v4m10-4h4v4M3 13v4h4m10-4v4h-4');
    updatePanelControls();
    if (liveChat) {
        liveChat.setChatVisibility(visible.chat && !teamTasks?.active && !document.body.classList.contains('settings-active'));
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
function updatePanelControls(): void {
    const visible = displayedPanels();
    const workspaceActive = !document.body.classList.contains('settings-active');
    $('railChat').setAttribute('aria-pressed', String(workspaceActive && visible.chat && !teamTasks?.active));
    teamTasks?.updateControls(workspaceActive && visible.chat);
    $('railOffice').setAttribute('aria-pressed', String(workspaceActive && (visible.office || officeWindow.detached)));
    $('sidebarToggle').setAttribute('aria-pressed', String(workspaceActive && visible.conversations));
}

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
function movePanel(panel: Panel, delta: -1 | 1): void {
    const index = layout.order.indexOf(panel);
    const next = index + delta;
    if (next < 0 || next >= layout.order.length) return;

    [layout.order[index], layout.order[next]] = [layout.order[next], layout.order[index]];
    restorable = null;
    applyLayout();
}

function resetLayout(): void {
    layout = defaultLayout();
    narrowPrimary = 'chat';
    narrowSidebar = false;
    restorable = null;
    applyLayout();
}

const layoutSettings: LayoutSettingsController = {
    snapshot: () => ({ order: [...layout.order], visible: { ...layout.visible } }),
    setVisible(panel, visible) {
        // Appearance edits the saved desktop layout, not the temporary narrow-window overlay.
        if (!visible && all.filter(key => layout.visible[key]).length === 1) return;
        layout.visible[panel] = visible;
        restorable = null;
        applyLayout();
    },
    move: movePanel,
    reset: resetLayout,
};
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
  const onEnd=()=>{s.removeEventListener('pointermove',onMove);s.removeEventListener('pointerup',onEnd);s.removeEventListener('pointercancel',onEnd);$('workspace').classList.remove('resizing');s.classList.remove('dragging');saveLayout();restorable=null;fitOffice()};
  s.addEventListener('pointermove',onMove);s.addEventListener('pointerup',onEnd);s.addEventListener('pointercancel',onEnd)
 });
 s.addEventListener('keydown',e=>{if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;e.preventDefault();const l=s.dataset.left as Panel,r=s.dataset.right as Panel;if(!l||!r)return;resizePair(l,r,e.key==='ArrowLeft'?-24:24,panels[l].getBoundingClientRect().width,panels[r].getBoundingClientRect().width,layout.weights[l],layout.weights[r]);saveLayout()})
}
function renderList(){
 const q=$<HTMLInputElement>('searchInput').value.toLocaleLowerCase().trim();

 if (liveChat) {
    liveChat.renderList(q);
    return;
 }

 const list=agents.filter(a=>(!teamFilter||(teamFilter==='development'?a.active:!a.active))&&(!q||[a.name,a.role,a.subject,a.model].join(' ').toLocaleLowerCase().includes(q)));
 $('conversationList').innerHTML=list.map(a=>`<button class="conversation ${a.id===selected&&!fresh?'selected':''}" data-agent="${a.id}" aria-current="${a.id===selected&&!fresh?'true':'false'}"><img src="avatars/${a.id}.png" alt=""><div class="conv-txt"><strong>${esc(a.name+' · '+a.role)}</strong><small>${esc(a.subject)}</small></div>${a.active?'<span class="active-dot"></span>':''}</button>`).join('')||'<p style="padding:12px;color:var(--muted)">'+esc(t('No conversations found.', 'Không tìm thấy hội thoại.'))+'</p>'
}
function renderChat(){
 if (liveChat) {
    liveChat.renderChat();
    return;
 }

 const a=byId(selected);$<HTMLImageElement>('chatAvatar').src='avatars/'+a.id+'.png';$('chatName').textContent=a.name+' · '+a.role;$('chatTitle').textContent=fresh?t("New chat", 'Hội thoại mới'):a.subject;$('modelButton').textContent=a.model;
 $('modelSelect').innerHTML=esc(a.model+' · '+a.mode)+' <svg viewBox="0 0 20 20"><path d="m6 8 4 4 4-4"/></svg>';
 const d=$<HTMLTextAreaElement>('draft');d.placeholder=t("Message ", 'Nhắn ')+a.name+' · '+a.role+'…';d.value=drafts[a.id]||'';updateDraft();
 let html='<p class="today">'+esc(t('Today', 'Hôm nay'))+'</p>';
 if(!fresh&&a.request){html+=`<div class="human">${esc(a.request)}</div><p class="assistant-text">${esc(a.response)}</p><div class="steps"><b>${esc(t('Plan', 'Kế hoạch'))}</b>${a.steps.map((s,i)=>`<div class="step ${i===a.steps.length-1&&a.active?'pending':''}"><span class="mark">${i===a.steps.length-1&&a.active?'○':'✓'}</span>${esc(s)}</div>`).join('')}</div>`;
 if(a.id==='black')html+='<div class="tool-row">'+icons.arrow+'<span><strong>'+esc(t('Assign task to Cam', 'Giao việc cho Cam'))+'</strong><small>'+esc(t('Workspace: Clawen · Accepted', 'Workspace: Clawen · Đã nhận'))+'</small></span></div>';
 html+='<div class="tool-row">'+icons.terminal+'<span><strong>'+esc(a.tool)+'</strong><small>'+esc(t('Demo activity · Not executed', 'Hoạt động minh họa · Không thực thi'))+'</small></span></div>';
 }else html+='<p style="text-align:center;margin-top:20%;color:var(--muted)">'+esc(t('Start a new conversation with ', 'Bắt đầu một hội thoại mới với '))+esc(a.name)+'.</p>';
 $('transcript').innerHTML=html;$('transcript').scrollTop=0;$('chatStatus').textContent=!fresh&&a.active?t("Following team progress…", 'Đang theo dõi tiến độ nhóm…'):t("Ready · preview", 'Sẵn sàng · bản xem trước');$('activityText').textContent=a.activity;renderList()
}
function focusLiveAgent(id: Skin, revealChat = true): void {
    if (revealChat) teamTasks?.close();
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

    if (changed) officeWindow.select(id);
}

function selectAgent(id:Skin,fromOffice=false){
    if(!(liveChat ? liveAgents : agents).some(a=>a.id===id))return;

    if (liveChat) {
        if (fromOffice) {
            selected = id;
            officeWindow.select(id, false);
        }
        focusLiveAgent(id);
        liveChat.selectAgent(id);
        return;
    }

    if(id===selected&&!fresh)return;
    selected=id;
    fresh=false;
    renderChat();

    if(!layout.visible.chat){layout.visible.chat=true;applyLayout()}
    officeWindow.select(id, !fromOffice);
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

    toast(t("UI preview: AI is not connected. Your draft is preserved.", 'UI preview: chưa có kết nối AI. Bản nháp vẫn được giữ.'));
}

$('sendButton').addEventListener('click', sendPrompt);
$('draft').addEventListener('keydown', event => handleComposerKey(event as KeyboardEvent, sendPrompt));
$('attachButton').addEventListener('click',()=>toast(t("Attachments are planned for a later version.", 'Tệp đính kèm sẽ có ở phiên bản sau.')));
function openProviders(): void {
    window.dispatchEvent(new CustomEvent('clawen:open-settings', { detail: { section: 'providers' } }));
}
$('modelButton').addEventListener('click',openProviders);
$('modelSelect').addEventListener('click',openProviders);

$('settingsButton').addEventListener('click',openSettings);
$('settingsBottom').addEventListener('click',openSettings);
$('settingsBottom').title += ' (' + shortcutLabel('settings') + ')';
$('railTerminal').title += ' (' + shortcutLabel('terminal') + ')';
$('railChat').addEventListener('click', () => {
    teamTasks?.close();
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
    if (officeWindow.detached) {
        void officeWindow.dock();
        return;
    }

    const wasSettings = document.body.classList.contains('settings-active');
    window.dispatchEvent(new Event('clawen:close-settings'));
    setVisible('office', wasSettings || !displayedPanels().office);
});
$('scheduledButton').addEventListener('click',()=>openDialog(t("Scheduled tasks", 'Tác vụ định kỳ'),'<p>'+esc(t('No tasks. Scheduled tasks are planned for a later version.', 'Chưa có tác vụ. Đây là khu vực thiết kế trước cho phiên bản sau.'))+'</p>'));
$('chatOptions').addEventListener('click',()=>{
    if (liveChat) {
        void liveChat.openNewSession();
        return;
    }

    openDialog(t("Conversations", 'Hội thoại'),'<p>'+esc(t('Chat management is planned for a later version.', 'Quản lý hội thoại sẽ được kết nối với dữ liệu thực ở phiên bản sau.'))+'</p>');
});
$('closeDialog').addEventListener('click',()=>$<HTMLDialogElement>('settingsDialog').close());
function syncTheme(): void {
    const mode = activeTheme();
    const next = themeLabel(nextTheme(mode));
    const label = t(`Switch to ${next} theme`, `Đổi chủ đề: ${next}`);
    const button = $('themeButton');
    button.title = label;
    button.setAttribute('aria-label', label);
    frame.contentWindow?.postMessage({ type: 'clawen-shell-theme', dark: mode !== 'light', mode }, '*');
}

applyTheme(readTheme());
$('themeButton').addEventListener('click', () => setTheme(nextTheme(activeTheme())));
window.addEventListener(THEME_CHANGE, syncTheme);
syncTheme();

$('sidebarToggle').addEventListener('click',()=>setVisible('conversations',!displayedPanels().conversations));
$('maximizeOffice').addEventListener('click',()=>{
 if (isNarrow()) { narrowPrimary = 'chat'; applyLayout(false); return; }
 if(restorable){layout=restorable;restorable=null;applyLayout();return}
 if(all.filter(k=>layout.visible[k]).length===1){layout=defaultLayout();applyLayout();return}
 restorable=JSON.parse(JSON.stringify(layout));layout.visible={conversations:false,office:true,chat:false};applyLayout(false)
});
document.addEventListener('keydown', event => {
    if (!workspaceShortcutBlocked(event)) {
        dispatchShortcuts(event, 'workspace', {
            settings: openSettings,
            terminal: () => $('railTerminal').click(),
        });
    }

    if (event.key === 'Escape' && !document.body.classList.contains('settings-active') && isNarrow() && narrowSidebar) {
        narrowSidebar = false;
        applyLayout(false);
        $('sidebarToggle').focus();
    }
});
window.addEventListener('message',e=>{
 if(e.source!==frame.contentWindow||!e.data||typeof e.data!=='object')return;
 if(e.data.type==='clawen-office-raster'){
 const q=e.data;if(Array.isArray(q.css)&&Array.isArray(q.backing)&&q.css.every(Number.isFinite)&&q.backing.every(Number.isFinite)){const w=window as unknown as {go?:{main?:{Preview?:{Raster:(cssW:number,cssH:number,w:number,h:number,dpr:number)=>Promise<unknown>}}}};w.go?.main?.Preview?.Raster(q.css[0],q.css[1],q.backing[0],q.backing[1],Number(q.dpr)||1)?.catch(()=>undefined)}
 }
 if(e.data.type==='clawen-office-ready'){
    officeReady=true;
    syncTheme();
    if (liveChat) {
        liveChat.syncOffice();
        frame.contentWindow?.postMessage({type:'clawen-office-visibility',visible:displayedPanels().office && !document.body.classList.contains('settings-active')},'*');
        liveChat.officeAvailable();
    }
    else {
        // The disconnected mock is explicitly simulated; native rosters always
        // come from actual persistent agent records, never from these fixtures.
        $('officeStatus').textContent = t("Simulated", 'Mô phỏng');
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
 if(officeWindow.docked && e.data.type==='clawen-agent-ready' && typeof e.data.id === 'string' && Number.isSafeInteger(e.data.token)) {
    liveChat?.officeAgentReady(e.data.id, e.data.token);
 }
 if(officeWindow.docked && e.data.type==='clawen-office-select' && (liveChat ? liveAgents : agents).some(a=>a.id===e.data.id)){selectAgent(e.data.id,true)}
});
if (binding) installRosterControls(binding);
const providerSettings = installProviderSettings(layoutSettings);
window.addEventListener('clawen:settings-visibility', () => applyLayout(false));
installOnboarding(providerSettings, agents);

const LANGUAGE_SETTINGS_RETURN = 'clawen.ui.language-return.v1';
const MOCK_DRAFT_RETURN = 'clawen.ui.mock-draft-return.v1';

function restoreAfterLanguageChange(): void {
    try {
        if (sessionStorage.getItem(LANGUAGE_SETTINGS_RETURN) !== 'general') return;

        sessionStorage.removeItem(LANGUAGE_SETTINGS_RETURN);
        providerSettings.open('general');
    } catch {
        // Language still applies if session storage is unavailable.
    }
}

function rejectLanguageChange(message: string): void {
    window.dispatchEvent(new CustomEvent('clawen:language-change-blocked', { detail: message }));
}

window.addEventListener('clawen:request-language', event => {
    const value = (event as CustomEvent<Locale>).detail;
    if ((value !== 'en' && value !== 'vi') || value === locale()) return;

    if (liveChat && !liveChat.canChangeLanguage()) {
        rejectLanguageChange(t('Wait for active chat requests to finish before switching language.', 'Chờ các yêu cầu đang chạy hoàn tất trước khi đổi ngôn ngữ.'));
        return;
    }

    const terminalBody = $<HTMLIFrameElement>('terminalFrame').contentDocument?.body;
    if (document.body.dataset.terminalActive === 'true' || document.body.dataset.terminalBusy === 'true' ||
        terminalBody?.dataset.terminalActive === 'true' || terminalBody?.dataset.terminalBusy === 'true') {
        rejectLanguageChange(t('Close the active terminal session before switching language.', 'Đóng phiên terminal đang hoạt động trước khi đổi ngôn ngữ.'));
        return;
    }

    if (!saveLocale(value)) {
        rejectLanguageChange(t('Could not save language preference.', 'Không lưu được tùy chọn ngôn ngữ.'));
        return;
    }

    try {
        sessionStorage.setItem(LANGUAGE_SETTINGS_RETURN, 'general');
        if (!liveChat) sessionStorage.setItem(MOCK_DRAFT_RETURN, JSON.stringify({ selected, drafts, fresh }));
    } catch {}
    // Reload the UI only (not the native process) once it is idle, so all labels
    // and embedded views use the same locale without interrupting live work.
    window.location.reload();
});

applyLayout();
if (liveChat) void liveChat.start().finally(restoreAfterLanguageChange);
else {
    try {
        const saved = JSON.parse(sessionStorage.getItem(MOCK_DRAFT_RETURN) || 'null');
        sessionStorage.removeItem(MOCK_DRAFT_RETURN);
        if (saved && agents.some(agent => agent.id === saved.selected)) {
            selected = saved.selected;
            drafts = saved.drafts || {};
            fresh = !!saved.fresh;
        }
    } catch {}
    renderChat();
    restoreAfterLanguageChange();
}

notifyNative('workspace');
