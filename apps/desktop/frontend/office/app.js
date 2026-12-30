import { locale, translate } from '../i18n.js';
import { PRESENCE, desiredPresence, normalizeRoster, reservedDesk, entertainmentScreen, isEntertainmentKey, leisurePlacement } from './runtime-presence.js';
import { OfficeTeamProjection, officeCoordinationLabel } from '../team-office-state.js';
import { contactShadow, drawDarkZoneMaterial } from './zone-materials.js';

const $=id=>document.getElementById(id);
const W=1100,BASE_HEIGHT=950,D=96,ROW_PITCH=303;
let H=BASE_HEIGHT;
const ROOT={x:96,y:184};
const BASE_BED_FLOOR={x:300,y:646},BASE_SLEEP_ROOT={x:175,y:623};
const BASE_TOILET_GATE={x:210,y:876},BASE_TOILET_ROOT={x:170.8,y:840.6};
const BED_FLOOR={...BASE_BED_FLOOR},SLEEP_ROOT={...BASE_SLEEP_ROOT};
const TOILET_GATE={...BASE_TOILET_GATE},TOILET_ROOT={...BASE_TOILET_ROOT};
const BED_SETTLE_MS=780,BED_WAKE_MS=500;
let GATE_X=1068,GATE_Y=900;const gateBusy=a=>!!(a?.exitRequested||['leaving','returning','offstage'].includes(a?.mode));
const SC=D/192;
// Active calls take precedence over leisure. Playback and root displacement
// use the same rate, so the faster run still tracks the authored footsteps.
const CALL_SPRINT_RATE=4.0,CALL_ACCESS_RATE=2.65,CALL_TRANSITION_RATE=2.35,RUNTIME_TRAVEL_RATE=1.65;
const KEY_Y_OFFSET=(184-102)*SC;
const PROP_W=196;
// Protected side stance clears the widest chair and the largest walking pose.
const CHAIR_SIDE=82, CHAIR_APPROACH_Y=120;
const chairBehind=(mode,frame)=>mode==='standingUp'?frame<10:frame>=18;
const chairRear=(mode,frame)=>mode==='standingUp'?frame<8:frame>=16;
const workstationPropNames=[
 'desk','desk_boss','chair','chair_boss','ergonomic_chair',
 'shadow','shadow_boss','screen','pc','pc_boss','pc_compact'
];
const propNames=[...workstationPropNames,'water_bar','treadmill','toilet'];
const ORIGINAL_STATION_PROPS=new Set(workstationPropNames);
const ORIGINAL_STATION_VERSION='clawen-photo-v4';
const room=$('office');let ctx=room.getContext('2d'),backdrop=null,lastPortrait=null,cafeMugAvailable=true;
let hoverCat=null,hoverPoint=null,darkTheme=false,sceneView='office';
const extraProps={};
const extraNames=propNames.map(name=>name+'_dark');
let previewFrames=0, centerManifest=null,petManifest=null,altHover=null;const centerSheets={},petSheets={};
const PET_SIZE=76,PET_PATH=[{x:660,y:242},{x:520,y:242},{x:330,y:242},{x:330,y:545},{x:660,y:545},{x:660,y:848},{x:870,y:848},{x:975,y:848},{x:975,y:545},{x:975,y:242},{x:660,y:242}];
let petPath=PET_PATH;
let pet={x:660,y:242,next:1,t:0,wait:0,facing:'left',clip:'petWalk',visible:true};
// Native Clawen workstation model anchor coordinates in each final runtime sprite.
// The key plane aligns the existing seated animation; independent hardware bases
// sit on their own projected tabletop anchors. No legacy tile/object geometry.
const STATION_LAYOUT=Object.freeze({
 desk:{"size":[610,352],"keyboard":[292,62],"monitor":[305,39],"pc":[511,63]},
 desk_boss:{"size":[610,426],"keyboard":[295,137],"monitor":[305,113],"pc":[511,137]},
 monitor:{"size":[239,168],"foot":[119.5,159],"display":[5,5,229,121],"worldWidth":90},
 pc:{"size":[160,245],"foot":[79.5,233],"worldWidth":36},
 pc_boss:{"size":[160,245],"foot":[79.5,233],"worldWidth":36},
 chairs:{
  chair:{"size":[208,309],"width":65,"yOffset":9},
  chair_boss:{"size":[253,312],"width":79,"yOffset":9},
  ergonomic_chair:{"size":[257,311],"width":78,"yOffset":9},
 },
 pc_compact:{"size":[160,245],"foot":[79.5,233],"worldWidth":36},
});
// Independent default work modes, matching Marvis' six roles and five native screen clips.
const theme=[{id:'black',label:translate("native_office_black"),initial:0,work:'work-main',phase:0},{id:'orange',label:'Cam',initial:1,work:'work-app',phase:.12},{id:'calico',label:'Tam thể',initial:2,work:'work-windows',phase:.24},{id:'cat4',label:'Mướp',initial:3,work:'work-browser',phase:.05},{id:'cat5',label:'Siamese',initial:4,work:'work-file',phase:.4},{id:'cat6',label:'Trắng',initial:5,work:'work-browser',phase:.55}];
const deskTemplates=[
 {id:0,x:480,y:102,desk:'desk_boss',chair:'chair_boss',screen:'screen',pc:'pc_boss'},
 {id:1,x:840,y:102,desk:'desk',chair:'ergonomic_chair',screen:'screen',pc:'pc'},
 {id:2,x:480,y:405,desk:'desk',chair:'chair_boss',screen:'screen',pc:'pc_compact'},
 {id:3,x:840,y:405,desk:'desk_boss',chair:'chair',screen:'screen',pc:'pc'},
 {id:4,x:480,y:708,desk:'desk',chair:'chair',screen:'screen',pc:'pc_boss'},
 {id:5,x:840,y:708,desk:'desk',chair:'ergonomic_chair',screen:'screen',pc:'pc_compact'}
];
const desks=deskTemplates.map(d=>({...d}));
let props={},sheets={},manifest=null,actors=[],selected='black',speed=1,auto=false,paused=false,simTime=0,lastTime=0,lastAuto=0,ready=false;
const imgs=[];let lastUI=0;
const ACTIVITY_TRANSLATION_KEYS={
  "Liệt kê thư mục": "native_office_activity_listing_directory",
  "Đọc tệp": "native_office_activity_reading_file",
  "Tìm mã nguồn": "native_office_activity_searching_code",
  "Kiểm tra Git": "native_office_activity_checking_git",
  "Xem thay đổi": "native_office_activity_reviewing_changes",
  "Xem lịch sử Git": "native_office_activity_viewing_git_history",
  "Chạy kiểm thử": "native_office_activity_running_tests",
  "Build dự án": "native_office_activity_building_project",
  "Chạy lệnh": "native_office_activity_running_command",
  "Chờ": "native_office_activity_waiting",
  "Sửa tệp": "native_office_activity_editing_file",
  "Tìm trên web": "native_office_activity_searching_the_web",
  "Duyệt web": "native_office_activity_browsing_web",
  "Dùng ứng dụng": "native_office_activity_using_application",
  "Công cụ MCP": "native_office_activity_mcp_tool",
  "Làm việc với tệp": "native_office_activity_working_with_files",
  "Tìm kiếm": "native_office_activity_searching",
  "Công cụ": "native_office_activity_tool",
  "Công cụ khác": "native_office_activity_other_tool",
  "Đang xử lý yêu cầu": "native_office_activity_processing_request"
};
function activityText(label){return Object.hasOwn(ACTIVITY_TRANSLATION_KEYS,label)?translate(ACTIVITY_TRANSLATION_KEYS[label]):'';}
const SCREEN_LABELS={'team-progress':translate("native_office_task_progress"),'work-main':translate("native_office_work_screen"),'work-file':translate("native_office_working_with_files"),'work-browser':translate("native_office_browser_search"),'work-windows':'Windows','work-app':translate("native_office_applications"),'work-code':translate("native_office_coding"),'work-terminal':translate("native_office_terminal")};
let screenCatalog={};const screenPlayers=new Map(),pendingScreenPlayers=new Map();
const isGameKey=k=>typeof k==='string'&&/^game-(0[1-9]|1[0-6])$/.test(k);
const gameKey=i=>'game-'+String(i).padStart(2,'0');
function screenKeyFor(a){
 if(runtimeControlled){
  if(a.desired===PRESENCE.coordinating)return 'team-progress';
  if(a.desk!==a.home)return null;
  if((a.mode==='typing'||a.mode==='receiveDocumentSeated')&&runtimeStatus(a)==='running')return a.record.screenKey||'work-main';
  if(a.desired!==PRESENCE.leisure)return null;
  if(a.mode==='game')return isEntertainmentKey(a.screenKey)?a.screenKey:'game-01';
  if(a.mode==='seatPeek'&&isEntertainmentKey(a.peekFromScreen))return a.peekFromScreen;
  return null;
 }
 if(a.mode==='seatPeek'||a.mode==='receiveDocumentSeated'||(seated(a)&&transferBusy(a)))return a.screenKey||a.workKey||'work-main'; // Keep previous content during glance.
 if(a.mode==='game')return isGameKey(a.screenKey)?a.screenKey:'game-01';
 if(a.mode==='typing')return String(a.screenKey||'').startsWith('work-')?a.screenKey:(a.workKey||'work-main');
 return null;
}
function standbyScreenFor(a){
 // Presence owns the monitor's power; the mascot's current pose/location
 // only determines whether a real task (or explicit leisure game) is playing.
 return runtimeControlled&&a.desired!==PRESENCE.absent&&!screenKeyFor(a);
}
// Wails' local asset handler does not reliably provide media byte ranges to
// WebKit. Fetch each small approved clip once, then use its local Blob URL.
const screenMedia=new Map();
const screenURLs=new Set();
let screenMediaActive=true;

function screenSource(file){
 if(screenMedia.has(file))return screenMedia.get(file);
 const task=fetch(new URL('screens/'+file,document.baseURI)).then(async response=>{
   if(!response.ok)throw new Error('Screen media '+response.status);
   const blob=new Blob([await response.arrayBuffer()],{type:'video/mp4'});
   if(!screenMediaActive)throw new Error('Screen media closed');
   const url=URL.createObjectURL(blob);screenURLs.add(url);
   return url;
 }).catch(error=>{screenMedia.delete(file);throw error;});
 screenMedia.set(file,task);
 return task;
}

function newVideo(a,key,item){
 const v=document.createElement('video');
 v.muted=true;v.loop=true;v.playsInline=true;v.preload='auto';
 v.setAttribute('muted','');v.setAttribute('playsinline','');
 v.dataset.screenFor=a.id;v.dataset.screenKey=key;v.hidden=true;
 v.addEventListener('loadedmetadata',()=>{
   if(Number.isFinite(v.duration)&&v.duration>0&&a.screenPhase)try{
     v.currentTime=Math.min(v.duration-.015,v.duration*a.screenPhase);
   }catch{}
 },{once:true});
 document.body?.append(v);

 const player={key,video:v,wanted:false,nextRetry:0,disposed:false,loading:false};
 attachScreenSource(player,item);
 return player;
}

function attachScreenSource(player,item){
 if(player.disposed||player.loading||player.video.hasAttribute('src'))return;
 player.loading=true;
 screenSource(item.file).then(url=>{
   if(!player.disposed)player.video.src=url;
 }).catch(()=>{player.nextRetry=simTime+1000;}).finally(()=>{player.loading=false;});
}

function releaseVideo(player){
 if(!player)return;
 player.disposed=true;player.wanted=false;
 player.video.pause();player.video.removeAttribute('src');
 player.video.load();player.video.remove();
}

function disposeScreenPlayer(id){
 releaseVideo(screenPlayers.get(id));
 screenPlayers.delete(id);
}

function clearPendingVideo(id){
 releaseVideo(pendingScreenPlayers.get(id));
 pendingScreenPlayers.delete(id);
}

window.addEventListener('pagehide',()=>{
 screenMediaActive=false;
 for(const id of screenPlayers.keys())disposeScreenPlayer(id);
 for(const id of pendingScreenPlayers.keys())clearPendingVideo(id);
 for(const url of screenURLs)URL.revokeObjectURL(url);
 screenURLs.clear();screenMedia.clear();
});
window.addEventListener('pageshow',()=>{screenMediaActive=true;});
function preloadScreen(a,key){
 const item=screenCatalog[key];if(!item)return;
 if(pendingScreenPlayers.get(a.id)?.key===key)return;
 clearPendingVideo(a.id);pendingScreenPlayers.set(a.id,newVideo(a,key,item));
}
function playerFor(a){
 const key=screenKeyFor(a), item=screenCatalog[key];let player=screenPlayers.get(a.id);
 if(!item||a.desk==null){
   if(player)disposeScreenPlayer(a.id);
   return null;
 }
 if(!player||player.key!==key){
   if(player)releaseVideo(player);
   const prefetched=pendingScreenPlayers.get(a.id);
   if(prefetched?.key===key){player=prefetched;pendingScreenPlayers.delete(a.id);}
   else{if(prefetched&&!a.screenNext)clearPendingVideo(a.id);player=newVideo(a,key,item);}
   screenPlayers.set(a.id,player);
 }
 const v=player.video;v.playbackRate=Math.max(.75,Math.min(2,speed));
 if(paused){if(player.wanted){v.pause();player.wanted=false;}}
 else if(simTime>=player.nextRetry){
   if(!v.hasAttribute('src'))attachScreenSource(player,item);
   else if(!player.wanted){player.wanted=true;v.play()?.catch(()=>{player.wanted=false;player.nextRetry=simTime+1000;});}
 }
 return player;
}
// Work clips are small approved illustrations, not captures of the user's
// files or command output. Center the task-specific window and use a quiet
// category stripe so the difference is legible even at dock scale.
const WORK_SCREEN_VISUALS={
 'work-main':{accent:'#547f76',focus:1.22,background:'#28343c'},
 'work-file':{accent:'#b18d58',focus:1.37,background:'#e2e8eb'},
 'work-browser':{accent:'#6687ae',focus:1.30,background:'#dce6ed'},
 'work-app':{accent:'#887da5',focus:1.12,background:'#dfe3e9'},
 'work-windows':{accent:'#568e99',focus:1.24,background:'#dce9ea'},
 'work-code':{accent:'#718cb4',focus:1.12,background:'#28303d'},
 'work-terminal':{accent:'#70988c',focus:1.12,background:'#20292c'},
};
function normalizedMonitor(r,paint){
 ctx.save();ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();
 ctx.translate(r.x,r.y);ctx.scale(r.w/100,r.h/52);paint();ctx.restore();
}
function monitorRect(fill,x,y,w,h){
 ctx.fillStyle=fill;ctx.fillRect(x,y,w,h);
}
function monitorLines(color,x,y,widths,spacing=4){
 widths.forEach((w,i)=>monitorRect(color,x,y+i*spacing,w,1.35));
}
function paintStandby(r){
 normalizedMonitor(r,()=>{
  const gradient=ctx.createLinearGradient(0,0,100,52);
  gradient.addColorStop(0,'#c7d4d8');gradient.addColorStop(1,'#829ba6');
  ctx.fillStyle=gradient;ctx.fillRect(0,0,100,52);
  monitorRect('#dfebee',7,7,9,6);monitorRect('#8ba4ae',9,9,5,2);
  monitorRect('#445b66',0,46,100,6);
  ['#e1e9ea','#9fbcc2','#e0d4bb'].forEach((color,i)=>monitorRect(color,43+i*6,48,3,2));
 });
}
function paintTaskPlaceholder(r,key){
 const profile=WORK_SCREEN_VISUALS[key];
 if(!profile){paintStandby(r);return;}
 normalizedMonitor(r,()=>{
  monitorRect(profile.background,0,0,100,52);
  if(key==='work-main'){
   monitorRect('#172229',5,5,90,39);monitorRect('#42555b',5,5,90,5);
   monitorLines('#abc5bd',11,15,[24,38,21,48,34,28],4);
   monitorLines('#718f88',68,15,[17,13,20,15],5);
  }else if(key==='work-code'){
   monitorRect('#151b24',5,5,90,40);monitorRect('#343e50',5,5,90,5);
   monitorRect('#283340',5,10,20,35);monitorLines('#92a5b5',9,15,[11,8,12,10,8],5);
   for(let i=0;i<7;i++){const indent=30+(i%3)*4;monitorRect('#8ca5c7',indent,13+i*4,9,1.4);monitorRect('#b7c4ce',indent+12,13+i*4,20+(i%4)*4,1.4);}
  }else if(key==='work-terminal'){
   monitorRect('#11201d',5,5,90,40);monitorRect('#36524a',5,5,90,5);
   for(let i=0;i<6;i++){monitorRect('#93bda4',10,14+i*5,5,1.5);monitorRect('#aac5bb',19,14+i*5,19+(i%4)*10,1.4);}
  }else if(key==='work-file'){
   monitorRect('#fafafb',6,5,88,40);monitorRect('#d6e0e4',6,5,22,40);
   for(let i=0;i<5;i++){
    monitorRect('#c2a36d',33,12+i*6,6,4);
    monitorRect('#89989e',43,13+i*6,25+(i%3)*7,1.5);
   }
  }else if(key==='work-browser'){
   monitorRect('#fdfdfd',6,5,88,40);monitorRect('#bccbd4',6,5,88,7);
   monitorRect('#ffffff',19,7,62,3);
   monitorRect('#d5e3ed',24,18,52,5);
   monitorLines('#94a6b7',21,29,[54,43,50,33],4);
  }else if(key==='work-app'){
   monitorRect('#f9f9fa',5,5,90,41);monitorRect('#c9c8d6',5,5,20,41);
   for(let row=0;row<2;row++)for(let col=0;col<3;col++){
    monitorRect(['#a8b2c5','#bfa9bf','#afd0ca'][col],30+col*20,12+row*15,16,9);
    monitorRect('#bac1c8',30+col*20,23+row*15,12,1.4);
   }
  }else{
   monitorRect('#fbfbfc',7,5,86,40);monitorRect('#cee0e3',7,5,86,6);
   monitorRect('#e1e9ea',7,11,23,34);
   monitorLines('#99adb3',13,16,[11,12,9,10,13],5);
   monitorLines('#8d9ca2',36,16,[42,37,47,31,44,38],4);
  }
  monitorRect(profile.accent,0,48,100,4);
 });
}
function paintTeamProgress(r,progress){
 normalizedMonitor(r,()=>{
  monitorRect('#e9eef2',0,0,100,52);
  monitorRect('#ffffff',5,5,90,42);
  monitorRect('#d9e4ee',5,5,90,11);
  ctx.fillStyle='#364b60';ctx.font='600 7px system-ui';ctx.textBaseline='middle';ctx.textAlign='left';
  ctx.fillText(translate("native_office_team"),10,10.5);
  ctx.textAlign='right';ctx.fillText((progress.completed+progress.failed)+'/'+progress.total,90,10.5);
  ctx.textAlign='left';ctx.fillText(translate("native_office_active")+' '+progress.running,10,23);
  monitorRect('#e3e9ef',10,31,80,7);
  const parts=[[progress.completed,'#668f83'],[progress.failed,'#b36c6c'],
   [progress.running,'#718cb4'],[progress.waiting,'#c6a672'],[progress.pending,'#b9c5cf']];
  let x=10;
  for(const [count,color] of parts){
   const width=80*count/progress.total;
   if(width>0)monitorRect(color,x,31,width,7);
   x+=width;
  }
 });
}
function paintMonitor(cat,r){
 const key=screenKeyFor(cat);
 if(!key){if(standbyScreenFor(cat))paintStandby(r);return;}
 if(key==='team-progress'){
  const progress=officeTeam.agent(cat.id).coordination;
  if(progress)paintTeamProgress(r,progress);
  return;
 }
 const player=playerFor(cat),v=player?.video;
 const profile=runtimeControlled?WORK_SCREEN_VISUALS[key]:null;
 if(!v||v.readyState<2||!v.videoWidth){
  if(runtimeControlled){paintTaskPlaceholder(r,key);return;}
  ctx.save();ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();
  monitorRect('#208be1',r.x,r.y,r.w,r.h);
  monitorRect('rgba(255,255,255,.82)',r.x+3,r.y+3,r.w-6,4);
  for(let i=0;i<3;i++)monitorRect('rgba(255,255,255,.42)',r.x+5,r.y+11+i*5,r.w*(.5+i*.08),2);
  if(!screenCatalog[key]&&cat.mode==='game'){
   monitorRect('#475561',r.x+r.w*.24,r.y,r.w*.52,r.h);
   monitorRect('#ffdf64',r.x+r.w*.42,r.y+r.h*.63,7,8);
  }
  ctx.restore();return;
 }
 ctx.save();ctx.beginPath();ctx.rect(r.x,r.y,r.w,r.h);ctx.clip();
 const scale=Math.max(r.w/v.videoWidth,r.h/v.videoHeight)*(profile?.focus||1);
 const w=v.videoWidth*scale,h=v.videoHeight*scale;
 ctx.drawImage(v,r.x+(r.w-w)/2,r.y+(r.h-h)/2,w,h);
 if(profile)monitorRect(profile.accent,r.x,r.y+r.h*.94,r.w,r.h*.06);
 ctx.restore();
}
function stopScreenPlayers(){
 for(const [id,p] of screenPlayers){
  const a=actor(id),key=a&&screenKeyFor(a);
  if(!a||a.desk==null||!key||key!==p.key){
   if(runtimeControlled)disposeScreenPlayer(id);
   else if(p.wanted){p.video.pause();p.wanted=false;}
   continue;
  }
  const d=desks[a.desk],display=d&&stationLayout(d).display;
  if(runtimeControlled&&display&&!cameraVisible(display.x,display.y,display.w,display.h,8)){
   if(!p.video.paused)p.video.pause();
   p.wanted=false;
  }
 }
}
const loadImage=url=>new Promise((resolve,reject)=>{const im=new Image();im.onload=()=>resolve(im);im.onerror=()=>reject(new Error(translate("native_office_asset_load_failed", { url: url })));im.src=url;});
const seatRoot=d=>({x:d.x,y:d.y+KEY_Y_OFFSET});
const aisle=660,leftAisle=330,rightAisle=975;
const AISLES=[leftAisle,aisle,rightAisle];
let LANES=[...new Set([...desks.map(d=>d.y+140),GATE_Y])];
const near=(a,b)=>Math.abs(a-b)<.01;
const zoneTemplates=[
 {id:'coffee',label:translate("native_office_coffee_bar"),x:184,y:204,tagX:161,tagY:35,prop:'water_bar',px:20,py:48,pw:278},
 {id:'run',label:translate("native_office_treadmill"),x:184,y:376,tagX:161,tagY:260,prop:'treadmill',px:20,py:268,pw:278},
 {id:'rest',label:translate("native_office_bed"),x:SLEEP_ROOT.x,y:SLEEP_ROOT.y,tagX:161,tagY:528},
 {id:'toilet',label:translate("native_office_restroom"),x:TOILET_ROOT.x,y:TOILET_ROOT.y,tagX:161,tagY:713,prop:'toilet',px:20,py:716,pw:278}
];
const zones=zoneTemplates.map(z=>({...z,dx:0,dy:0}));
const zoneMap=Object.fromEntries(zones.map(z=>[z.id,z]));
function placeAnchor(anchor,base,zone){
 anchor.x=base.x+zone.dx;anchor.y=base.y+zone.dy;
}
function arrangeLeisure(count){
 const offsets=leisurePlacement(count,aisle-leftAisle,rightAisle-leftAisle);
 const previous=new Map(zones.map(z=>[z.id,{dx:z.dx,dy:z.dy}]));
 let changed=false;
 for(const [i,z] of zones.entries()){
  const base=zoneTemplates[i],[dx,dy]=offsets[z.id];
  if(z.dx===dx&&z.dy===dy)continue;
  changed=true;
  Object.assign(z,{dx,dy,x:base.x+dx,y:base.y+dy,tagX:base.tagX+dx,tagY:base.tagY+dy});
  if(base.prop)Object.assign(z,{px:base.px+dx,py:base.py+dy});
  const tag=$('zone-'+z.id);if(tag){tag.dataset.worldX=z.tagX;tag.dataset.worldY=z.tagY;}
 }
 placeAnchor(BED_FLOOR,BASE_BED_FLOOR,zoneMap.rest);placeAnchor(SLEEP_ROOT,BASE_SLEEP_ROOT,zoneMap.rest);
 placeAnchor(TOILET_GATE,BASE_TOILET_GATE,zoneMap.toilet);placeAnchor(TOILET_ROOT,BASE_TOILET_ROOT,zoneMap.toilet);
 if(changed){
  // Keep the decorative pet on the clear top cross-lane in a sparse room.
  petPath=count<=4?[{x:aisle,y:242},{x:leftAisle,y:242},{x:rightAisle,y:242}]:PET_PATH;
  pet={...pet,x:petPath[0].x,y:petPath[0].y,next:1,t:0,wait:0,avoid:null};
 }
 return changed?previous:null;
}
const zoneOccupancy=id=>actors.find(a=>a.zone===id||a.targetZone===id);
const SEATED=['receiveDocumentSeated','typing','game','seatPeek','seatedIdle','chairSleep','coffeeSeated','talkSeated'];
const SOLO_EMOTES=['ticket','salute','peek','sigh','sorry','highPress','fallDown','cheerMain'];
const CHEER_ROLES=['cheerMain','cheerSub1','cheerSub2'];
const FLOOR_MODES=['transferReady','talkStanding',...SOLO_EMOTES,...CHEER_ROLES,'groupReady'];
let groupState=null,groupSeq=0;
// Shared authored choreography cues (ms), not three asynchronous solo loops.
// Clips start together only after every cat reaches its assigned clear-floor spot.
const GROUP_CHEER_BEATS={duration:2400,leadJump:[400,830],response:[250,800],sub1Pumps:[[940,1280],[1510,1820]],sub2Join:[1190,1590],sharedAccent:[1510,1590],recovery:2200};
const seated=a=>SEATED.includes(a.mode);
const chairPhase=a=>['standingUp','sittingDown'].includes(a.mode);
const toiletPhase=a=>['toiletSit','toilet','toiletRise'].includes(a.mode);
const zoneClip=id=>id==='rest'?'sleep':id;
const hasClip=clip=>Boolean(manifest?.clips?.[clip]&&theme.every(c=>sheets[c.id]?.[clip]));
const clipDuration=key=>{const m=manifest.clips[key];return m.playbackDurationMs||m.frameCount*1000/m.fps;};
const enabledClip=id=>hasClip(zoneClip(id))&&(id!=='rest'||(hasClip('climb')&&hasClip('descend')))&&(id!=='toilet'||(hasClip('toiletSit')&&hasClip('toiletRise')));
const bedPhase=a=>['climbing','bedwalk','settling','rest','waking','bedwalkOut','descending'].includes(a.mode);
const sleepPose=a=>['settling','rest','waking'].includes(a.mode);
const actor=id=>actors.find(a=>a.id===id);
const occupancy=id=>actors.find(a=>a.desk===id||a.targetDesk===id||a.departureDesk===id||a.coffeePlan?.desk===id);
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const MODE_TRANSLATION_KEYS={
 transferReady:"native_office_waiting_to_hand_over",
 giveDocument:"native_office_handing_over_documents",
 giveDocumentSeated:"native_office_handing_over_by_the_chair",
 receiveDocumentSeated:"native_office_receiving_by_the_chair",
 receiveDocument:"native_office_receiving_document",
 leaving:"native_office_leaving_office",
 returning:"native_office_returning",
 offstage:"native_office_out_of_office",
 ticket:"native_office_receiving_task",
 seatPeek:"native_office_looking_around",
 talkSeated:"native_office_chatting_at_desk",
 talkStanding:"native_office_chatting",
 salute:"native_office_greeting",
 peek:"native_office_look_around",
 sigh:"native_office_sigh",
 sorry:"native_office_apologize",
 highPress:"native_office_stressed",
 fallDown:"native_office_collapse",
 fallen:"native_office_slumped",
 recover:"native_office_stand_up",
 cheerMain:"native_office_celebrate",
 cheerSub1:"native_office_group_celebration",
 cheerSub2:"native_office_group_celebration",
 groupReady:"native_office_waiting_for_the_group",
 typing:"native_office_typing",
 seatedIdle:"native_office_seated_idle",
 chairSleep:"native_office_napping_at_desk",
 coffeeSeated:"native_office_coffee_at_desk",
 standingUp:"native_office_leaving_chair",
 sittingDown:"native_office_sitting_down",
 toilet:"native_office_use_restroom",
 toiletSit:"native_office_sitting_down",
 toiletRise:"native_office_standing_up",
 pickCoffee:"native_office_picking_up_coffee",
 putCoffee:"native_office_setting_cup_down",
 walking:"native_office_walking",
 idle:"native_office_standing_idle",
 coffee:"native_office_drinking_coffee",
 run:"native_office_running_exercise",
 rest:"native_office_sleeping",
 climbing:"native_office_climbing_up",
 bedwalk:"native_office_getting_into_bed",
 settling:"native_office_pulling_up_blanket",
 waking:"native_office_waking_up",
 bedwalkOut:"native_office_moving_to_bed_edge",
 descending:"native_office_climbing_down",
 game:"native_office_playing_a_game"
};

const modeText=mode=>Object.hasOwn(MODE_TRANSLATION_KEYS,mode)?translate(MODE_TRANSLATION_KEYS[mode]):mode;
function assignedDeskLabel(a){
 if(!runtimeControlled||!atAssignedPC(a))return '';
 if(a.desired===PRESENCE.coordinating){
  const progress=officeTeam.agent(a.id).coordination;
  if(progress)return officeCoordinationLabel(progress,locale());
 }
 if(a.desired===PRESENCE.ready)return teamWaitLabel(a)||translate("native_office_ready");
 return '';
}
const actorMode=a=>assignedDeskLabel(a)||(runtimeControlled&&a.mode==='typing'?(runtimeStatus(a)==='running'?(activityText(a.record.activityLabel)||SCREEN_LABELS[screenKeyFor(a)]||translate("native_office_working")):translate("native_office_waiting_for_a_task")):a.mode==='walking'?(a.documentCarry?(transferState?.kind==='report'?translate("native_office_carrying_report"):translate("native_office_carrying_task")):a.carrying?translate("native_office_carrying_coffee"):a.running?translate("native_office_running"):translate("native_office_walking")):
 groupState?.type==='cheer'&&a.groupToken===groupState.id&&CHEER_ROLES.includes(a.mode)?
 ({cheerMain:translate("native_office_leading_celebration"),cheerSub1:translate("native_office_celebration_partner1"),cheerSub2:translate("native_office_celebration_partner2")}[a.mode]):!runtimeControlled&&a.mode==='typing'&&a.screenKey&&a.screenKey!=='work-main'?(SCREEN_LABELS[a.screenKey]||modeText(a.mode)):modeText(a.mode));
const num=n=>String(n+1).padStart(2,'0');
// A compact dock is a viewport into the actual world, not a scaled bitmap.
// In portrait mode the automatically framed view omits unused floor; the
// user can always pan, zoom, or switch to a complete 100% overview.
let camera={zoom:1,x:W/2,y:H/2},cameraRaster=1,prevRasterBucket=0,zoomSuppressUntil=0;
let cameraAuto=true,compactDock=false,lastCompactTarget=null;
const CAMERA_MAX=4,PIXEL_CAP=1500000,MAX_DIM=3072,MAX_RASTER_SCALE=1.5;
const COMPACT_RATIO=.78,COMPACT_WORLD_WIDTH=616,COMPACT_MARGIN=76;

const compactFooter=(width,height)=>compactDock?Math.min(height*.10,width*.15):0;

function viewportGeometry(width,height,zoom=camera.zoom){
 // Keep live scene content above the dock's status.
 const footer=compactFooter(width,height);
 const usableHeight=height-footer;
 const scale=Math.min(width/W,usableHeight/H)*zoom;
 const worldWidth=Math.min(W,width/scale),worldHeight=Math.min(H,usableHeight/scale);
 return {scale,worldWidth,worldHeight,x:(width-worldWidth*scale)/2,y:(usableHeight-worldHeight*scale)*(compactDock?.30:.5)};
}
const cameraLeft=()=>camera.x-viewportGeometry(room.width,room.height).worldWidth/2;
const cameraTop=()=>camera.y-viewportGeometry(room.width,room.height).worldHeight/2;

function clampedCamera(zoom,x,y,width=room.width,height=room.height){
 const view=viewportGeometry(width,height,zoom);
 const hw=view.worldWidth/2,hh=view.worldHeight/2;
 return {zoom,x:clamp(x,hw,W-hw),y:clamp(y,hh,H-hh)};
}

function storeCamera(next){
 if(Math.abs(next.zoom-camera.zoom)<.0001&&Math.abs(next.x-camera.x)<.005&&Math.abs(next.y-camera.y)<.005)return false;
 camera=next;backdrop=null;hoverPoint=null;hoverCat=null;
 return true;
}

function followAxis(center,focus,span,padding){
 if(!Number.isFinite(focus))return center;
 const half=span/2,margin=Math.min(padding,half*.8);
 if(focus<center-half+margin)return focus+half-margin;
 if(focus>center+half-margin)return focus-half+margin;
 return center;
}

function automaticFrame(width,height,force=false){
 const isCompact=runtimeControlled&&width/height<COMPACT_RATIO;
 if(isCompact!==compactDock){
  compactDock=isCompact;lastCompactTarget=null;
  document.body.classList.toggle('compact-office',compactDock);
 }

 if(!cameraAuto){
  storeCamera(clampedCamera(camera.zoom,camera.x,camera.y,width,height));
  return;
 }
 if(!compactDock){storeCamera(clampedCamera(1,W/2,H/2,width,height));return;}

 const widthLimit=desks.length?COMPACT_WORLD_WIDTH:390;
 const baseScale=viewportGeometry(width,height,1).scale;
 const contentZoom=width/widthLimit/baseScale;
 const usableHeight=height-compactFooter(width,height);
 const picked=actor(selected);
 const target=picked&&picked.mode!=='offstage'?picked:actors.find(a=>a.mode!=='offstage')||picked||actors[0];
 const zoom=clamp(desks.length?contentZoom:Math.min(contentZoom,usableHeight/(H*baseScale)),1,CAMERA_MAX);
 const view=viewportGeometry(width,height,zoom);
 const focus=target?.mode!=='offstage'?target:desks[target?.home];
 const keep=lastCompactTarget===target?.id&&!force;
 let centerX=keep?camera.x:view.worldWidth/2,centerY=keep?camera.y:H/2;
 if(focus){
  // Keep the complete workstation visible for a seated agent; follow only
  // once a travelling agent approaches an edge, not on every animation frame.
  const pad=target&&seated(target)?132:COMPACT_MARGIN;
  centerX=followAxis(centerX,focus.x,view.worldWidth,pad);
  centerY=followAxis(centerY,focus.y-35,view.worldHeight,pad);
 }
 lastCompactTarget=target?.id??null;
 storeCamera(clampedCamera(zoom,centerX,centerY,width,height));
}

function applyCamera(c=ctx){
 const view=viewportGeometry(room.width,room.height);
 c.setTransform(view.scale,0,0,view.scale,view.x-cameraLeft()*view.scale,view.y-cameraTop()*view.scale);
 c.imageSmoothingEnabled=true;c.imageSmoothingQuality='medium';
}
function cameraVisible(x,y,w,h,pad=0){
 const view=viewportGeometry(room.width,room.height),left=cameraLeft(),top=cameraTop();
 return x+w+pad>=left&&x-pad<=left+view.worldWidth&&y+h+pad>=top&&y-pad<=top+view.worldHeight;
}
function clipCamera(c=ctx){
 const view=viewportGeometry(room.width,room.height);
 c.beginPath();c.rect(cameraLeft(),cameraTop(),view.worldWidth,view.worldHeight);c.clip();
}
function syncCameraOverlay(){
 $('officeStage').dataset.zoomed=String(camera.zoom>1.001);
 for(const el of document.querySelectorAll('#stationOverlay .station-tag')){
  const x=Number(el.dataset.worldX),y=Number(el.dataset.worldY);
  if(!Number.isFinite(x+y))continue;
  const view=viewportGeometry(room.width,room.height);
  const vx=(view.x+(x-cameraLeft())*view.scale)/room.width,vy=(view.y+(y-cameraTop())*view.scale)/room.height;
  el.style.left=(vx*100)+'%';el.style.top=(vy*100)+'%';el.style.visibility=(vx<.01||vx>.99||vy<.01||vy>.99)?'hidden':'';
 }
}
function setCamera(z,x=camera.x,y=camera.y){
 cameraAuto=false;
 const zoom=clamp(z,1,CAMERA_MAX);
 if(!storeCamera(clampedCamera(zoom,x,y)))return;
 fitCanvas();
 if(zoom<=1.01){for(const j of hdQueue)hdPending.delete(j.key);hdQueue=[];}
}
function zoomAt(z,world,fx=.5,fy=.5){
 const zoom=clamp(z,1,CAMERA_MAX),view=viewportGeometry(room.width,room.height,zoom);
 setCamera(zoom,world.x+(.5-fx)*view.worldWidth,world.y+(.5-fy)*view.worldHeight);
}
function fitCompact(){
 cameraAuto=true;lastCompactTarget=null;
 automaticFrame(room.width,room.height,true);fitCanvas();
}
function rasterScale(){
 // Match the display without the old 2x supersampling tax. Keep a modest
 // high-DPI allowance and a hard pixel budget for expanded/compact views.
 const r=room.getBoundingClientRect();
 const desired=clamp((window.devicePixelRatio||1)*(window.visualViewport?.scale||1),1,MAX_RASTER_SCALE);
 return Math.min(desired,Math.sqrt(PIXEL_CAP/Math.max(1,r.width*r.height)),MAX_DIM/Math.max(1,r.width,r.height));
}
function fitCanvas(){
 if(sceneView!=='office')return;
 const rect=room.getBoundingClientRect();if(rect.width<1||rect.height<1)return;
 const dpr=rasterScale(),w=Math.max(1,Math.ceil(rect.width*dpr)),h=Math.max(1,Math.ceil(rect.height*dpr));
 if(room.width!==w||room.height!==h){room.width=w;room.height=h;backdrop=null;}
 automaticFrame(room.width,room.height);
 cameraRaster=viewportGeometry(room.width,room.height).scale;
 const bucket=Math.ceil(cameraRaster*2)/2;
 if(bucket!==prevRasterBucket){scaledProps.clear();prevRasterBucket=bucket;}
 applyCamera();syncCameraOverlay();
}
const hdCache=new Map(),hdPending=new Map(),hdFailedAt=new Map(),hdClipDraws={};let hdManifest=null,hdManifestPromise=null,hdQueue=[],hdWorkers=0,hdBytes=0,hdLoaded=0,hdFailures=0,hdDraws=0;
const HD_LIMIT=112*1024*1024,HD_CONCURRENCY=3;
function ensureHdManifest(){
 if(!hdManifestPromise)hdManifestPromise=fetch('hd/manifest.json').then(r=>{if(!r.ok)throw Error('HD manifest');return r.json()}).then(m=>{if(m.schema!=='claven.hd-pages/1'||m.factor!==2)throw Error('HD format');hdManifest=m;return m;}).catch(()=>null);
 return hdManifestPromise;
}
function evictHd(){for(const [key,v] of hdCache){if(hdBytes<=HD_LIMIT)break;hdBytes-=v.bytes;hdCache.delete(key);}}
function pumpHd(){
 while(hdWorkers<HD_CONCURRENCY&&hdQueue.length){
  const j=hdQueue.shift();hdWorkers++;
  loadImage('hd/'+j.item.file+'?v='+j.item.sha256).then(async im=>{
   try{if(im.decode)await im.decode()}catch{}
   const bytes=im.width*im.height*4;hdCache.set(j.key,{im,bytes});hdBytes+=bytes;hdLoaded++;evictHd();
  }).catch(()=>{hdFailures++;hdFailedAt.set(j.key,performance.now()+5000);}).finally(()=>{hdWorkers--;hdPending.delete(j.key);pumpHd();});
 }
}
function requestHdPage(skin,clip,i,urgent=false){
 const item=hdManifest?.skins?.[skin]?.[clip]?.[i];if(!item)return null;
 const key=item.file,hit=hdCache.get(key);
 if(hit){hdCache.delete(key);hdCache.set(key,hit);return hit.im;}
 if(!hdPending.has(key)&&performance.now()>(hdFailedAt.get(key)||-1)){const j={key,item};hdPending.set(key,j);urgent?hdQueue.unshift(j):hdQueue.push(j);pumpHd();}
 return null;
}
function hdFrame(skin,clip,index,opts,x,y,w){
 if(cameraRaster<1.60||!cameraVisible(x-w,y-w*1.15,w*2,w*1.3))return null; // prefer native 2x clip pages when desktop sampling requires them
 if(!hdManifest){ensureHdManifest();return null;}
 const meta=hdManifest.clips[clip],pages=hdManifest.skins?.[skin]?.[clip];if(!meta||!pages)return null;
 const count=hdManifest.framesPerPage,i=Math.floor(index/count),page=pages[i];if(!page)return null;
 const im=requestHdPage(skin,clip,i,true);
 if(pages.length>1&&(!opts.once||i+1<pages.length)){const next=i+1<pages.length?i+1:0;requestHdPage(skin,clip,next,false);}
 if(!im)return null;
 const j=index-page.first,pad=hdManifest.padding,col=hdManifest.columns;
 return {im,x:pad+(j%col)*(meta.w+pad),y:pad+Math.floor(j/col)*(meta.h+pad),w:meta.w,h:meta.h};
}
function paint(im,x,y,w,h,alpha=1){if(!im)return;ctx.globalAlpha=alpha;ctx.drawImage(im,x,y,w,h??w*im.height/im.width);ctx.globalAlpha=1;}
const sceneContext=ctx,scaledProps=new Map(),PROP_CACHE_LIMIT=64;
let backdropBuffer=null,backdropContext=null;
function scaledProp(name,im,w,h){
 const width=Math.max(1,Math.ceil(w*cameraRaster)),height=Math.max(1,Math.ceil(h*cameraRaster));
 const key=name+':'+width+'x'+height;
 let cached=scaledProps.get(key);
 if(cached)return cached;

 cached=document.createElement('canvas');
 cached.width=width;cached.height=height;
 const g=cached.getContext('2d');
 g.imageSmoothingQuality='high';
 g.drawImage(im,0,0,width,height);
 if(scaledProps.size>=PROP_CACHE_LIMIT)scaledProps.clear();
 scaledProps.set(key,cached);
 return cached;
}
function drawProp(name,x,y,w,h,alpha=1){
 const im=(darkTheme&&extraProps[name+'_dark'])||props[name];if(!im)return;h=h??w*im.height/im.width;
 if(ctx!==sceneContext&&ctx!==backdropContext){paint(im,x,y,w,h,alpha);return;}
 if(!cameraVisible(x,y,w,h,10))return;

 // Furniture does not animate. Resample it only when the raster size or
 // theme changes, not once per frame for every desk, PC and chair.
 paint(scaledProp(name,im,w,h),x,y,w,h,alpha);
}
function drawFrame(c,skin,clip,pass,opts={}){
 let m=manifest.clips[clip], im=sheets[skin]?.[clip];if(!m||!im)return;
 let index=Math.floor(Math.max(0,pass)*m.fps/1000);index=opts.once?Math.min(index,m.frameCount-1):index%m.frameCount;if(opts.reverse)index=m.frameCount-1-index;
 let frame=opts.still&&m.staticIdle?m.staticIdle.frame:(m.frames[index]||m.frames[0]);
 const w=opts.size??D, x=opts.x??0,y=opts.y??0, scale=w/192, root=m.root||ROOT;
 c.save();c.translate(x,y);if(opts.flip)c.scale(-1,1);
 const srcW=frame.w??192,srcH=frame.h??192;
 const hd=c===sceneContext?hdFrame(skin,clip,opts.still&&m.staticIdle?m.frameCount:index,opts,x,y,w):null;
 if(hd){hdDraws++;hdClipDraws[clip]=(hdClipDraws[clip]||0)+1;c.drawImage(hd.im,hd.x,hd.y,hd.w,hd.h,-root.x*scale,-root.y*scale,srcW*scale,srcH*scale);}
 else c.drawImage(im,frame.x,frame.y,srcW,srcH,-root.x*scale,-root.y*scale,srcW*scale,srcH*scale);c.restore();
}
function drawTakeawayCup(x,y){
 ctx.fillStyle='#b88a58';ctx.beginPath();ctx.roundRect(x-5.5,y-14,11,14,2);ctx.fill();
 ctx.fillStyle='#81512c';ctx.fillRect(x-5,y-8,10,5);
 ctx.fillStyle='#f0e4d3';ctx.beginPath();ctx.roundRect(x-6.5,y-16,13,3.5,1.5);ctx.fill();
}
function drawCafePickupTable(){
 // A low white pedestal beside the coffee bar: the native parked mug's base
 // meets its actual surface at world (162,182).
 if(darkTheme)contactShadow(ctx,162,211,20,7,.34);
 else{ctx.save();ctx.fillStyle='rgba(63,65,65,.09)';ctx.filter='blur(3px)';ctx.beginPath();ctx.ellipse(162,211,17,5,0,0,Math.PI*2);ctx.fill();ctx.restore();}
 ctx.fillStyle=darkTheme?'#555959':'#d8dada';ctx.beginPath();ctx.ellipse(162,207,11,4,0,0,Math.PI*2);ctx.fill();
 const stem=ctx.createLinearGradient(157,0,167,0);stem.addColorStop(0,darkTheme?'#4d5050':'#e0e1e1');stem.addColorStop(.5,darkTheme?'#888b89':'#f9faf9');stem.addColorStop(1,darkTheme?'#515654':'#cfd2d2');
 ctx.fillStyle=stem;ctx.fillRect(158,182,8,25);
 ctx.fillStyle=darkTheme?'#565c5b':'#e0e2e2';ctx.beginPath();ctx.ellipse(162,184,16,6,0,0,Math.PI*2);ctx.fill();
 ctx.fillStyle=darkTheme?'#949795':'#fff';ctx.beginPath();ctx.ellipse(162,181,16,6,0,0,Math.PI*2);ctx.fill();
}
const stationLayouts=new WeakMap();

function mountWorkstationProp(meta,anchor){
 const scale=meta.worldWidth/meta.size[0];
 return {
  x:anchor.x-meta.foot[0]*scale,
  y:anchor.y-meta.foot[1]*scale,
  w:meta.size[0]*scale,
  h:meta.size[1]*scale,
  scale
 };
}

function stationLayout(d){
 const cached=stationLayouts.get(d);
 if(cached)return cached;

 const template=STATION_LAYOUT[d.desk];
 const monitor=STATION_LAYOUT.monitor;
 const pcName=d.pc||(d.desk==='desk_boss'?'pc_boss':'pc');
 const pcMeta=STATION_LAYOUT[pcName];
 const scale=PROP_W/template.size[0];
 const desk={
  x:d.x-PROP_W/2,
  y:d.y-template.keyboard[1]*scale,
  w:PROP_W,
  h:template.size[1]*scale
 };
 const anchor=key=>({
  x:desk.x+template[key][0]*scale,
  y:desk.y+template[key][1]*scale
 });
 const monitorFoot=anchor('monitor');
 const pcFoot=anchor('pc');
 const mon=mountWorkstationProp(monitor,monitorFoot);
 const pc=mountWorkstationProp(pcMeta,pcFoot);
 const display={
  x:mon.x+monitor.display[0]*mon.scale,
  y:mon.y+monitor.display[1]*mon.scale,
  w:monitor.display[2]*mon.scale,
  h:monitor.display[3]*mon.scale
 };
 const chairMeta=STATION_LAYOUT.chairs[d.chair];
 const chair={
  x:d.x-chairMeta.width/2,
  y:d.y+chairMeta.yOffset,
  w:chairMeta.width,
  h:chairMeta.width*chairMeta.size[1]/chairMeta.size[0]
 };
 const layout={desk,mon,pc,pcName,display,chair,keyboard:anchor('keyboard'),monitorFoot,pcFoot};
 stationLayouts.set(d,layout);
 return layout;
}

function stationProps(d,cat,hasCup=false){
 const g=stationLayout(d);
 drawProp(d.desk,g.desk.x,g.desk.y,g.desk.w,g.desk.h);
 drawProp('screen',g.mon.x,g.mon.y,g.mon.w,g.mon.h);
 drawProp(g.pcName,g.pc.x,g.pc.y,g.pc.w,g.pc.h);
 if(hasCup)drawTakeawayCup(d.x+29,d.y+9.5);
 if(cat&&(screenKeyFor(cat)||standbyScreenFor(cat))&&
  (!runtimeControlled||cameraVisible(g.display.x,g.display.y,g.display.w,g.display.h,8)))paintMonitor(cat,g.display);
 return g.display;
}

function stationPreviewScreen(actual,display,index){
 if(actual?.desk!=null&&screenKeyFor(actual)){
  paintMonitor(actual,display);
  return;
 }
 const previewColors=['#348ed3','#495b7f','#607c70'];
 ctx.save();
 ctx.fillStyle=previewColors[index%previewColors.length];
 ctx.fillRect(display.x,display.y,display.w,display.h);
 ctx.fillStyle='#ffffff9a';
 for(let line=0;line<3;line++)ctx.fillRect(display.x+5,display.y+5+line*6,display.w*(.5+line*.1),2);
 ctx.restore();
}

function stationShadow(d){
 ctx.save();
 ctx.globalCompositeOperation='source-over';
 drawProp(d.desk==='desk_boss'?'shadow_boss':'shadow',d.x-148,d.y-9,267,165);
 ctx.restore();
}

function stationChair(d){
 const {chair}=stationLayout(d);
 drawProp(d.chair,chair.x,chair.y,chair.w,chair.h);
}

function drawZone(z,staticOnly=false){
 ctx.save();ctx.translate(z.dx,z.dy);
 if(z.prop){
   // The legacy light-mode composite is unchanged. In dark mode, isolate
   // furniture from its baked room panel and cast a shared floor shadow.
   const darkMaterial=darkTheme&&drawDarkZoneMaterial(ctx,z.prop,extraProps[z.prop+'_dark'],z.px-z.dx,z.py-z.dy,z.pw);
   if(!darkMaterial){
     ctx.save();ctx.globalCompositeOperation='multiply';ctx.filter='brightness(1.03239)';drawProp(z.prop,z.px-z.dx,z.py-z.dy,z.pw);ctx.restore();
   }
   if(z.id==='coffee')drawCafePickupTable();
 }else{
   // White low-profile upholstered daybed; top and frame are distinct surfaces.
   if(darkTheme)contactShadow(ctx,163,670,115,28,.37);
   else{ctx.save();ctx.fillStyle='rgba(44,44,46,.12)';ctx.filter='blur(7px)';
    ctx.beginPath();ctx.ellipse(163,670,104,15,-.06,0,Math.PI*2);ctx.fill();ctx.restore();}
   const base=ctx.createLinearGradient(0,610,0,674);base.addColorStop(0,darkTheme?'#53585b':'#dedfdf');base.addColorStop(.65,darkTheme?'#62686b':'#e8e9e9');base.addColorStop(1,darkTheme?'#353a3c':'#d3d5d6');
   ctx.fillStyle=base;ctx.beginPath();ctx.roundRect(65,592,200,83,13);ctx.fill();
   const side=ctx.createLinearGradient(65,0,265,0);side.addColorStop(0,darkTheme?'#43484b':'#bcbfc0');side.addColorStop(.1,darkTheme?'#646a6b':'#e0e2e2');side.addColorStop(1,darkTheme?'#858b8c':'#f0f0f0');
   ctx.fillStyle=side;ctx.beginPath();ctx.roundRect(65,577,21,95,8);ctx.fill();
   const mattress=ctx.createLinearGradient(0,554,0,653);mattress.addColorStop(0,darkTheme?'#868a89':'#fff');mattress.addColorStop(.8,darkTheme?'#696f70':'#f6f7f7');mattress.addColorStop(1,darkTheme?'#51595c':'#e8e9e9');
   ctx.fillStyle=mattress;ctx.beginPath();ctx.roundRect(78,553,184,100,15);ctx.fill();
   ctx.strokeStyle=darkTheme?'#777d7d':'#e6e7e7';ctx.lineWidth=1;ctx.stroke();
   // Pillow under the head and subtle seam at the foot of the mattress.
   ctx.save();ctx.shadowColor='rgba(43,47,49,.13)';ctx.shadowBlur=5;ctx.shadowOffsetY=3;
   const pillow=ctx.createLinearGradient(0,559,0,647);pillow.addColorStop(0,darkTheme?'#a4a8a6':'#fff');pillow.addColorStop(1,darkTheme?'#858b89':'#f0f1f1');
   ctx.fillStyle=pillow;ctx.beginPath();ctx.roundRect(105,559,58,88,13);ctx.fill();ctx.restore();ctx.strokeStyle=darkTheme?'#939895':'#e6e9e9';ctx.lineWidth=.8;ctx.beginPath();ctx.roundRect(105,559,58,88,13);ctx.stroke();

 }
 ctx.restore();
 if(!staticOnly)drawZoneOverlay(z);
}
function drawZoneOverlay(z){
 if(z.id==='coffee'&&cafeMugAvailable&&!actors.some(a=>a.zone==='coffee'))drawTakeawayCup(162+z.dx,182+z.dy);
 if(z.id==='rest'&&!actors.some(a=>a.zone==='rest'&&sleepPose(a)))drawBedCover(null,0);
 if(z.id==='run'&&actors.some(a=>a.zone==='run'&&a.mode==='run')){
   ctx.save();ctx.translate(z.dx,z.dy);ctx.beginPath();ctx.moveTo(135,352);ctx.lineTo(218,352);ctx.lineTo(224,373);ctx.lineTo(126,373);ctx.closePath();ctx.clip();
   ctx.strokeStyle='rgba(255,255,255,.10)';ctx.lineWidth=1.25;
   for(let x=112;x<234;x+=17){const p=x+(simTime*.0673214)%17;ctx.beginPath();ctx.moveTo(p,350);ctx.lineTo(p-5,376);ctx.stroke();}
   ctx.restore();
 }
}
function drawBedCover(a,amount){
 // One full-sized duvet remains spread across the mattress even when the bed
 // is vacant. On tuck-in, its head-side hem is lifted and laid across the
 // body, rather than expanding a rolled strip from the end of the bed.
 const anchor=manifest?.clips?.sleep?.blanketEdge||{x:116};
 const {dx,dy}=zoneMap.rest;
 ctx.save();ctx.translate(dx,dy);
 const chest=(a?a.x-dx:BASE_SLEEP_ROOT.x)+(Number(anchor.x??anchor)-ROOT.x)*SC;
 const p=clamp(amount,0,1),ease=p*p*(3-2*p);
 const left=a?chest+9*(1-ease):chest-15,right=258;
 const lift=a&&a.mode!=='rest'?7*(1-ease):0;
 const breath=a?.mode==='rest'?Math.sin(a.t/3200*Math.PI*2)*.65:0;
 const top=557+breath,bottom=648+breath,w=right-left,h=bottom-top,r=12;
 function shape(){
   ctx.beginPath();
   ctx.moveTo(left+r,top-lift);
   ctx.quadraticCurveTo(left,top-lift,left,top+r-lift);
   ctx.quadraticCurveTo(left-1,top+h*.48-lift*.6,left,bottom-r);
   ctx.quadraticCurveTo(left,bottom,left+r,bottom);
   ctx.lineTo(right-r,bottom);
   ctx.quadraticCurveTo(right,bottom,right,bottom-r);
   ctx.lineTo(right,top+r);
   ctx.quadraticCurveTo(right,top,right-r,top);
   ctx.quadraticCurveTo(left+w*.55,top,left+r,top-lift);
   ctx.closePath();
 }
 // Lower drape at the foot/near edge conveys the thickness of spread bedding.
 ctx.save();ctx.shadowColor='rgba(54,68,75,.16)';ctx.shadowBlur=4+lift*.45;ctx.shadowOffsetY=2+lift*.5;
 ctx.fillStyle=darkTheme?'#4e5c63':'#cddadd';ctx.beginPath();ctx.roundRect(left+3,top+8,w-2,h-4,11);ctx.fill();ctx.restore();
 const duvet=ctx.createLinearGradient(left,top,right,bottom);
 duvet.addColorStop(0,darkTheme?'#737f85':'#f1f5f5');duvet.addColorStop(.25,darkTheme?'#55636b':'#e0eaec');duvet.addColorStop(.7,darkTheme?'#66747c':'#e4edef');duvet.addColorStop(1,darkTheme?'#4d5c64':'#ccd9dd');
 ctx.save();ctx.shadowColor='rgba(62,75,83,.13)';ctx.shadowBlur=3;ctx.shadowOffsetY=1.5;ctx.fillStyle=duvet;shape();ctx.fill();ctx.restore();
 ctx.save();shape();ctx.clip();
 const bulge=ctx.createRadialGradient(left+w*.39,598+breath,5,left+w*.45,600+breath,48);
 bulge.addColorStop(0,darkTheme?(a?'rgba(184,202,207,.17)':'rgba(184,202,207,.09)'):(a?'rgba(255,255,255,.66)':'rgba(255,255,255,.34)'));bulge.addColorStop(.67,darkTheme?'rgba(184,202,207,.04)':'rgba(255,255,255,.11)');bulge.addColorStop(1,'rgba(255,255,255,0)');
 ctx.fillStyle=bulge;ctx.fillRect(left,top-lift,w,h+lift);
 // The soft stitched upper hem is held up briefly as the cat tucks underneath.
 ctx.strokeStyle=darkTheme?'#89969b':'#f7f9f9';ctx.lineWidth=3.8;ctx.beginPath();ctx.moveTo(left+6,top+11-lift);ctx.quadraticCurveTo(left+9,top+h*.48-lift*.6,left+6,bottom-10);ctx.stroke();
 ctx.strokeStyle='rgba(153,174,181,.26)';ctx.lineWidth=.9;
 ctx.beginPath();ctx.moveTo(left+12,top+13-lift*.8);ctx.quadraticCurveTo(left+15,top+h*.52-lift*.45,left+11,bottom-11);ctx.stroke();
 // Barely visible seam near the lower edge rather than a rolled/folded band.
 ctx.strokeStyle='rgba(153,174,181,.21)';ctx.beginPath();ctx.moveTo(left+15,bottom-7);ctx.quadraticCurveTo(left+w*.55,bottom-5,right-11,bottom-7);ctx.stroke();ctx.restore();
 ctx.strokeStyle=darkTheme?'#64737b':'#d4dfe1';ctx.lineWidth=.8;shape();ctx.stroke();
 ctx.restore();
}
function drawSleepZ(a,key='sleep'){
 const clip=manifest.clips[key],root=clip?.root||ROOT;
 const anchor=clip?.zzzAnchor||(key==='chairSleep'?{x:158,y:20}:{x:45,y:82});
 const zx=a.x+(anchor.x-root.x)*SC, zy=a.y+(anchor.y-root.y)*SC+6;
 ctx.save();ctx.textAlign='center';ctx.textBaseline='middle';
 for(let i=0;i<3;i++){
   const p=((a.t/1400+i*.30)%1),alpha=Math.sin(Math.PI*p)*.94;
   ctx.globalAlpha=alpha;ctx.fillStyle='#6a7e90';ctx.font='700 '+(12+7*p)+'px system-ui';
   ctx.fillText('Z',key==='chairSleep'?zx+10+16*p:zx-10-17*p,zy-22*p);
 }
 ctx.restore();
}
function drawSpeechBubble(a){
 const group=groupState?.type==='talk'&&a.groupToken===groupState.id&&groupState.started!=null;
 const role=groupState?.members?.findIndex(m=>m.id===a.id)??0;
 // A conversation uses alternating speaking turns; never invent chat text.
 const active=!group||Math.floor((simTime-groupState.started)/1400)%2===Math.max(0,role);
 if(!active)return;
 const x=a.x+(seated(a)?45:(a.facing==='right'?35:-35)),y=a.y-(seated(a)?65:86);
 ctx.save();ctx.shadowColor='rgba(30,42,45,.10)';ctx.shadowBlur=3;ctx.fillStyle='rgba(255,255,255,.96)';
 ctx.beginPath();ctx.roundRect(x-14,y-8,28,16,7);ctx.fill();
 ctx.beginPath();ctx.moveTo(x-5,y+6);ctx.lineTo(x-3,y+12);ctx.lineTo(x+3,y+6);ctx.fill();ctx.restore();
 for(let i=0;i<3;i++){const alpha=.35+.6*(.5+.5*Math.sin(a.t/180-i*1.15));ctx.globalAlpha=alpha;ctx.fillStyle='#73858a';ctx.beginPath();ctx.arc(x-7+i*7,y,1.7,0,Math.PI*2);ctx.fill();}
 ctx.globalAlpha=1;
}
function drawCheerSparkles(a){
 const dur=clipDuration(a.mode),group=groupState?.type==='cheer'&&a.groupToken===groupState.id&&groupState.started!=null;
 const time=group?simTime-groupState.started:a.t;
 const windows=a.mode==='cheerMain'?[GROUP_CHEER_BEATS.leadJump]:a.mode==='cheerSub1'?GROUP_CHEER_BEATS.sub1Pumps:[GROUP_CHEER_BEATS.sub2Join];
 const cue=[...windows,...(group?[GROUP_CHEER_BEATS.sharedAccent]:[])].find(([lo,hi])=>time>=lo-80&&time<=hi+180);
 if(!cue||time>dur)return;
 const phase=clamp((time-cue[0]+80)/(cue[1]-cue[0]+260),0,1),colors=['#ebad56','#84baa7','#a2bde1','#e38c7d'];
 ctx.save();
 for(let i=0;i<5;i++){
   const angle=-Math.PI*.98+i*Math.PI*.43,spread=14+phase*28;
   const x=a.x+Math.cos(angle)*spread,y=a.y-74+Math.sin(angle)*spread+phase*phase*16;
   ctx.save();ctx.globalAlpha=Math.sin(Math.PI*phase)*.68;ctx.fillStyle=colors[i%colors.length];ctx.translate(x,y);ctx.rotate(phase*2+i);
   ctx.fillRect(-1.6,-2.2,3.2,4.4);ctx.restore();
 }
 ctx.restore();
}
/* The visual event adapter is intentionally independent of the AI backend.
 * A task/document exchange always has one sender, one receiver, one paper owner.
 */
let transferState=null,transferSeq=0,lastTransfer=null,transferMeta=null,transferPaper=null,autoReport=null;
const assignments=new Map(),deskDocuments=new Map();
const transferBusy=a=>Boolean(transferState&&a?.transferToken===transferState.id);
const canTransfer=()=>Boolean(transferMeta&&transferPaper&&['giveDocumentSeated','receiveDocumentSeated','carryDocument','carryDocumentUp','carryDocumentDown'].every(hasClip));
function transferLabel(s){
 if(!s)return translate("native_office_document_handoff_demo_between_two_cats");
 const from=actor(s.source)?.label||s.source,to=actor(s.receiver)?.label||s.receiver;
 if(s.phase==='seating')return translate("native_office_returning_for_document", { name: to });
 if(s.phase==='approach')return s.kind==='dispatch'?translate("native_office_handoff_task_approach", { from, to }):translate("native_office_handoff_report_approach", { from, to });
 if(s.phase==='exchange')return s.paperOwner===s.receiver?translate("native_office_reviewing_document", { name: to }):translate("native_office_handoff_by_chair", { name: from });
 if(s.phase==='review')return s.kind==='dispatch'?translate("native_office_reads_task", { name: to }):translate("native_office_reviews_report", { name: to });
 if(s.phase==='ack')return translate("native_office_acknowledged_result", { name: to });
 if(s.phase==='cancelled')return translate("native_office_handoff_stopped");
 if(s.kind==='dispatch')return actor(s.receiver)?.mode==='typing'?translate("native_office_simulated_task_in_progress", { name: to }):translate("native_office_returning_after_task", { name: to });
 return translate("native_office_reviewed_report", { from, to });
}
let transferTargetOwner=null;
function renderTransferUI(){
 const a=actor(selected);if(!a)return;
 $('transferSender').textContent=a.label;
 const picker=$('transferTarget');
 if(transferTargetOwner!==a.id){
  transferTargetOwner=a.id;picker.replaceChildren();
  const preferred=assignments.get(a.id)?.source;
  for(const c of theme.filter(c=>c.id!==a.id)){const o=document.createElement('option');o.value=c.id;o.textContent=c.label;picker.append(o);}
  if(preferred&&preferred!==a.id)picker.value=preferred;
 }
 for(const o of picker.options)o.disabled=gateBusy(actor(o.value))||transferBusy(actor(o.value));
 const chosen=actor(picker.value);
 const locked=Boolean(transferState||autoReport||groupState||gateBusy(a)||!canTransfer()||!chosen||gateBusy(chosen));
 picker.disabled=Boolean(transferState||autoReport||gateBusy(a));$('dispatchBtn').disabled=locked;$('reportBtn').disabled=locked;$('cycleBtn').disabled=locked;
 $('cancelTransferBtn').hidden=!(transferState||autoReport);$('transferStatus').textContent=autoReport&&!transferState?translate("native_office_simulated_task_notice"):transferLabel(transferState||lastTransfer);
 document.querySelector('.transfer-card').dataset.busy=String(Boolean(transferState));
 const back=lastTransfer?.kind==='dispatch'&&lastTransfer?.phase==='complete'?assignments.get(lastTransfer.receiver):null;
 $('reportBackBtn').hidden=!(back&&back.status==='assigned'&&!transferState&&!autoReport);
 if(back){const worker=actor(back.receiver),lead=actor(back.source);$('reportBackBtn').textContent=translate("native_office_reports_back", { name: (worker?.label||back.receiver) });$('reportBackBtn').disabled=Boolean(groupState||!canTransfer()||!worker||!lead||gateBusy(worker)||gateBusy(lead)||worker.mode!=='typing');}
}
function transferDesk(b){
 if(b.desk!=null&&seated(b))return desks[b.desk];
 const preferred=desks[b.targetDesk??b.desk??b.home];if(preferred&&(!occupancy(preferred.id)||occupancy(preferred.id)?.id===b.id))return preferred;
 return desks.find(d=>!occupancy(d.id))||null;
}
function transferSpots(a,b,d){
 const home=seatRoot(d),o=transferMeta.sourceOffsetWorld||{x:-79,y:55};
 // Bảo's marked position: next to the left armrest, in front of the
 // desk-leg baseline. The receiver never moves the chair or torso.
 const sender={kind:'side',x:home.x+o.x,y:home.y+o.y},m=manifest.clips.giveDocumentSeated,
 anchor=transferMeta.anchors.giveDocumentSeated[Math.round(transferMeta.handoffMs*m.fps/1000)];
 const paper={x:sender.x-(anchor.x-m.root.x)*SC,y:sender.y+(anchor.y-m.root.y)*SC};
 return {desk:d.id,sender,receiver:{kind:'seat',...home},home,paper,senderFacing:'right',receiverFacing:'left'};
}
function sideGeometry(s){
 const d=desks[s.desk],p=s.spots.sender,left=d.x<600?leftAisle:aisle,lane=d.y+140;
 // Use the left-side corridor; never step across the computer or tabletop.
 const gait=manifest.clips.carryDocument,stride=Math.abs(gait.movement.texturePxPerSecond)*SC*gait.frameCount/gait.fps;
 const sideX=Math.max(left,d.x-Math.max(120,d.x-p.x+stride));
 return {d,p,left,lane,sideX};
}
function transferRoute(a,s,isSender=true){
 if(!isSender)return planRoute(a,{kind:'desk',id:s.desk});
 const {d,p,left,lane,sideX}=sideGeometry(s),access={kind:'desk',id:d.id,side:-1};
 const path=planRoute(a,{kind:'floor',x:left,y:lane});
 return [...path,{x:sideX,y:lane,local:true,access},{x:sideX,y:p.y,local:true,access},{x:p.x,y:p.y,local:true,access}];
}
function startSenderApproach(a,s){
 s.phase='approach';s.started=simTime;s.receiverStarted=true;a.documentCarry=true;
 a.coffeePlan=null;a.carrying=false;cancelGroupMember(a);begin(a,transferRoute(a,s,true),null,null,'transferReady');
}
function startTransfer(kind='dispatch',sourceId=selected,receiverId=$('transferTarget').value,cue=null){
 if(runtimeControlled&&!cue)return false;
 if(!['dispatch','report'].includes(kind)||transferState||groupState||!canTransfer())return false;
 const a=actor(sourceId),b=actor(receiverId);if(!a||!b||a===b||gateBusy(a)||gateBusy(b))return false;
 const d=transferDesk(b);if(!d)return false;if(paused)paused=false;
 const spots=transferSpots(a,b,d),id=++transferSeq;deskDocuments.delete(d.id);if(kind==='report'&&a.desk!=null)deskDocuments.delete(a.desk);
 transferState={id,kind,source:a.id,receiver:b.id,desk:d.id,phase:'seating',spots,receiverStarted:false,started:simTime,paperOwner:a.id,cue,cueStarted:simTime};
 a.transferToken=id;b.transferToken=id;a.documentCarry=false;b.documentCarry=false;
 if(b.desk===d.id&&seated(b)){startSenderApproach(a,transferState);}
 else{b.coffeePlan=null;b.carrying=false;cancelGroupMember(b);begin(b,planRoute(b,{kind:'desk',id:d.id}),d.id,null,runtimeControlled&&runtimeStatus(b)!=='running'?'seatedIdle':'typing');}
 renderUI();return true;
}
function restoreWorkAtDesk(b,mode='typing'){
 const r=seatRoot(desks[b.desk]);b.x=r.x;b.y=r.y;b.mode=mode;b.t=0;b.actionStart=simTime;b.targetDesk=null;b.targetZone=null;b.route=[];b.access=null;
 if(!String(b.screenKey||'').startsWith('work-'))b.screenKey=b.workKey||'work-main';
}
function transferHome(a,s,isSender){
 if(!a)return;
 a.documentCarry=false;a.transferToken=null;a.petYield=false;
 if(gateBusy(a))return;
 const mode=runtimeControlled&&runtimeStatus(a)!=='running'?'seatedIdle':'typing';
 if(!isSender&&a.desk===s.desk&&seated(a)){restoreWorkAtDesk(a,mode);return;}
 if(!isSender){goHome(a,mode);return;}
 const {d,p,left,lane,sideX}=sideGeometry(s),nearSide=a.desk==null&&!a.zone&&!chairPhase(a)&&a.y<=lane+2&&a.y>=p.y-6&&a.x<=d.x-42&&a.x>=left-2;
 if(['transferReady','giveDocument','giveDocumentSeated','salute'].includes(a.mode)){a.mode='idle';a.t=0;a.route=[];a.arrivalMode=null;a.access=null;}
 if(!nearSide){goHome(a,mode);return;}
 const home=desks[a.home]&&(!occupancy(a.home)||occupancy(a.home)?.id===a.id)?desks[a.home]:desks.find(z=>!occupancy(z.id));
 const access={kind:'desk',id:d.id,side:-1};
 const atContact=dist(a,p)<1&&lane-a.y>10;
 const out=atContact?[{x:Math.max(left,a.x-8),y:lane,local:true,access},{x:left,y:lane,local:true,access:null}]:
 [{x:sideX,y:a.y,local:true,access},{x:sideX,y:lane,local:true,access},{x:left,y:lane,local:true,access:null}];
 if(!home){begin(a,out,null);return;}
 const from={...a,x:left,y:lane,desk:null,zone:null,access:null,departureDesk:null};
 begin(a,[...out,...planRoute(from,{kind:'desk',id:home.id})],home.id,null,mode);
}
function cancelTransfer(){
 if(autoReport)autoReport=null;if(!transferState){renderUI();return;}
 const s=transferState;transferState=null;lastTransfer={...s,phase:'cancelled'};
 transferHome(actor(s.source),s,true);transferHome(actor(s.receiver),s,false);renderUI();
}
function finishTransfer(){
 const s=transferState;if(!s)return;
 if(s.paperOwner===s.receiver)deskDocuments.set(s.desk,{...s.spots.paper});
 if(!runtimeControlled){
  if(s.kind==='dispatch')assignments.set(s.receiver,{source:s.source,receiver:s.receiver,status:'assigned',time:simTime});
  else{const prev=assignments.get(s.source);if(prev&&prev.source===s.receiver)assignments.set(s.source,{...prev,status:'reported',completedAt:simTime});}
 }
 lastTransfer={...s,phase:'complete',finished:simTime};transferState=null;if(autoReport&&s.kind==='report')autoReport=null;
 transferHome(actor(s.source),s,true);transferHome(actor(s.receiver),s,false);renderUI();
}
function stepTransfer(){
 if(!transferState)return;
 const s=transferState,a=actor(s.source),b=actor(s.receiver);if(!a||!b){cancelTransfer();return;}
 if(s.phase==='seating'){
  if(b.desk===s.desk&&seated(b))startSenderApproach(a,s);
  return;
 }
 if(s.phase==='approach'){
  // Prime the first pages of the two exact handoff clips when the user is
  // zoomed into the destination, before the gesture starts. No overview HD.
  if(!s.hdPrimed&&hdManifest&&camera.zoom>1.01&&cameraRaster>2.02&&cameraVisible(b.x-70,b.y-100,150,140)&&dist(a,s.spots.sender)<180){
   s.hdPrimed=true;requestHdPage(a.id,'giveDocumentSeated',0,true);requestHdPage(b.id,'receiveDocumentSeated',0,true);requestHdPage(a.id,'giveDocumentSeated',1);requestHdPage(b.id,'receiveDocumentSeated',1);
  }
  if(a.mode==='transferReady'){a.facing='right';a.t=0;}
  if(a.mode==='transferReady'&&b.desk===s.desk&&seated(b)){
   s.phase='exchange';s.started=simTime;s.paperOwner=a.id;
   a.mode='giveDocumentSeated';b.mode='receiveDocumentSeated';a.documentCarry=false;
   a.t=0;b.t=0;a.actionStart=simTime;b.actionStart=simTime;renderUI();
  }return;
 }
 const elapsed=simTime-s.started;
 if(s.phase==='exchange'||s.phase==='ack'){
  const duration=Math.max(clipDuration('giveDocumentSeated'),clipDuration('receiveDocumentSeated'));
  // Recipient and seat do not translate or rotate. Only the native head yaw.
  b.x=s.spots.home.x;b.y=s.spots.home.y;
  a.t=Math.min(elapsed,clipDuration('giveDocumentSeated'));b.t=Math.min(elapsed,clipDuration('receiveDocumentSeated'));
  if(elapsed>=transferMeta.handoffMs&&s.paperOwner!==b.id){s.paperOwner=b.id;renderUI();}
  // Acknowledgement is the seated left gaze; no additional pose or gesture.
  if(s.kind==='report'&&s.phase==='exchange'&&elapsed>=2900){s.phase='ack';renderUI();}
  if(elapsed>=duration)finishTransfer();
 }
}

function stepAutoReport(){
 if(!autoReport||transferState)return;
 const a=actor(autoReport.source),b=actor(autoReport.receiver);if(!a||!b||gateBusy(a)||gateBusy(b)){autoReport=null;renderUI();return;}
 if(a.mode!=='typing'||b.mode!=='typing'){autoReport.workSince=null;return;}
 if(autoReport.workSince==null){autoReport.workSince=simTime;return;}
 if(simTime-autoReport.workSince>=4500){autoReport.workSince=null;startTransfer('report',b.id,a.id);}
}
function setupTransferUI(){
 $('transferTarget').addEventListener('change',renderTransferUI);
 $('dispatchBtn').addEventListener('click',()=>startTransfer('dispatch'));
 $('cycleBtn').addEventListener('click',()=>{const source=selected,receiver=$('transferTarget').value;if(startTransfer('dispatch',source,receiver)){autoReport={source,receiver,workSince:null};renderUI();}});
 $('reportBtn').addEventListener('click',()=>startTransfer('report'));
 $('cancelTransferBtn').addEventListener('click',cancelTransfer);
 $('reportBackBtn').addEventListener('click',()=>{const k=lastTransfer?.receiver,task=assignments.get(k);if(task&&task.status==='assigned'){choose(task.receiver);startTransfer('report',task.receiver,task.source);}});
}
function drawTransferPaper(){
 const s=transferState;if(!s||s.phase!=='exchange'||!transferPaper||!transferMeta)return;
 if(s.paperOwner===s.receiver){
  // One sheet leaves the courier at exact contact. It slides a short way
  // to the seated cat's hidden left paw/lap behind the front chair layer;
  // never float a document on the floor or teleport it onto the tabletop.
  const u=clamp((simTime-s.started-transferMeta.handoffMs)/430,0,1),q=u*u*(3-2*u),p=s.spots.paper;
  if(u>=1)return;
  ctx.save();ctx.translate(p.x+19*q,p.y+8*q);ctx.rotate(-.13*q);ctx.scale(-1,1);
  const w=transferMeta.paper.width*SC,h=transferMeta.paper.height*SC*(1-.16*q);
  ctx.drawImage(transferPaper,-w/2,-h/2,w,h);ctx.restore();return;
 }
 const owner=actor(s.source),key='giveDocumentSeated',m=manifest.clips[key],anchors=transferMeta.anchors[key];
 if(!owner||!m||!anchors?.length)return;
 const f=clamp(owner.t*m.fps/1000,0,anchors.length-1),i=Math.floor(f),j=Math.min(i+1,anchors.length-1),mix=f-i;
 const u=anchors[i],v=anchors[j],ownerMirror=s.paperOwner===s.source&&s.spots.senderFacing==='right',x=(u.x+(v.x-u.x)*mix-m.root.x)*SC*(ownerMirror?-1:1),y=(u.y+(v.y-u.y)*mix-m.root.y)*SC;
 const opacity=s.paperOwner===s.source?1:(u.alpha??u.opacity??1)+((v.alpha??v.opacity??1)-(u.alpha??u.opacity??1))*mix;const sourceMirror=s.spots.senderFacing==='right';const angle=((u.rotation??u.angle??0)+((v.rotation??v.angle??0)-(u.rotation??u.angle??0))*mix)*(ownerMirror?-1:1);
 ctx.save();ctx.globalAlpha=clamp(opacity,0,1);ctx.translate(owner.x+x,owner.y+y);ctx.rotate(angle*Math.PI/180);if(sourceMirror)ctx.scale(-1,1);
 const w=transferMeta.paper.width*SC,h=transferMeta.paper.height*SC;ctx.drawImage(transferPaper,-w/2,-h/2,w,h);ctx.restore();
}

let actorShadow=null;
function drawActorShadow(x,y,radius,opacity){
 if(!actorShadow){
  actorShadow=document.createElement('canvas');actorShadow.width=96;actorShadow.height=32;
  const g=actorShadow.getContext('2d');
  g.save();g.translate(48,16);g.scale(48,16);
  const gradient=g.createRadialGradient(0,0,0,0,0,1);
  gradient.addColorStop(0,'rgba(51,54,55,1)');
  gradient.addColorStop(.48,'rgba(51,54,55,.85)');
  gradient.addColorStop(1,'rgba(51,54,55,0)');
  g.fillStyle=gradient;g.fillRect(-1,-1,2,2);g.restore();
 }

 // Reuse the soft shadow texture instead of a costly per-actor Canvas filter.
 ctx.save();ctx.globalAlpha*=opacity;
 ctx.drawImage(actorShadow,x-radius-6,y-6,radius*2+12,12);
 ctx.restore();
}
function drawActor(a){
 if(a.mode==='offstage')return;
 const gateMotion=['leaving','returning'].includes(a.mode);
 const traveling=a.mode==='walking',climbing=a.mode==='climbing'||a.mode==='descending',chairAction=chairPhase(a);
 let clip;
 if(a.petYield&&a.mode==='walking'){const suffix=/(Up|Down)$/.exec(a.travelClip||'')?.[1]||'';const k=(a.documentCarry?'carryDocument':'walk')+suffix;clip=hasClip(k)?k:(a.documentCarry?'carryDocument':'walk');}
 else if(a.mode==='transferReady')clip=a.documentCarry&&hasClip('carryDocument')?'carryDocument':'walk';
 else if(seated(a))clip=hasClip(a.mode)?a.mode:a.mode==='seatPeek'&&hasClip('seatedIdle')?'seatedIdle':'typing';
 else if(climbing)clip=a.mode==='descending'?'descend':'climb';
 else if(chairAction)clip=a.mode==='standingUp'?'standUp':'sitDown';
 else if(sleepPose(a))clip='sleep';
 else if(toiletPhase(a)){
   const phoneReady=a.mode==='toilet'&&a.toiletPhone&&hasClip('toiletPhone')&&a.t<clipDuration('toiletPhone');
   clip=phoneReady?'toiletPhone':hasClip(a.mode)?a.mode:'toilet';
 }
 else if(traveling)clip=a.travelClip||'walk';
 else if(a.mode==='fallen')clip='fallDown';
 else if(hasClip(a.mode))clip=a.mode;
 else clip='walk';
 if(!gateMotion&&!seated(a)&&a.mode!=='run'&&!bedPhase(a)&&!toiletPhase(a)&&!a.access&&!chairAction){
   const m=manifest.clips[clip],root=m?.root||ROOT;
   const count=m?.frameCount||1,raw=Math.floor(Math.max(0,a.t)*(m?.fps||30)/1000);
   const idx=a.mode==='fallen'?count-1:m?.loop===false?Math.min(count-1,raw):raw%count;
   const candidate=m?.frameVisibleBounds?.[idx],bounds=Array.isArray(candidate)&&candidate.length>=4&&candidate.every(Number.isFinite)?candidate:null,gap=bounds?clamp((root.y-bounds[3])*SC,0,35):0;
   const horizontalBody=['fallDown','fallen','recover'].includes(a.mode)&&bounds;
   const radius=horizontalBody?clamp((bounds[2]-bounds[0])*SC*.36,17,40):17-gap*.18;
   const x=horizontalBody?a.x+((bounds[0]+bounds[2])/2-root.x)*SC:a.x;
   drawActorShadow(x,a.y+1,radius,.085*(1-gap/55));
 }
 const directional=/^(walk|run|carryCoffee|carryDocument|runDocument)(Up|Down)$/.test(clip);
 const chairFrame=chairAction?Math.floor(a.t*manifest.clips[clip].fps/1000):0;
 const rearPhase=chairAction&&chairRear(a.mode,chairFrame);
 const facing=String(manifest.clips[clip]?.facing||'');
 const frontEmote=!(transferBusy(a)&&a.mode==='ticket')&&(SOLO_EMOTES.includes(a.mode)||CHEER_ROLES.includes(a.mode)||a.mode==='fallen'||a.mode==='recover')&&/front|3q|3\/4|down|rear|up/i.test(facing);
 const flip=chairAction?Boolean(a.chairTransit?.flip&&!rearPhase):!seated(a)&&!sleepPose(a)&&!climbing&&!toiletPhase(a)&&!directional&&!frontEmote&&a.facing==='right';
 if(gateMotion){ctx.save();const ratio=clamp(a.t/clipDuration(a.mode),0,1);ctx.globalAlpha=a.mode==='leaving'?clamp((1-ratio)/.28,0,1):clamp(ratio/.26,0,1);}
 drawFrame(ctx,a.skin||a.id,clip,(a.mode==='transferReady'||a.petYield)?0:a.mode==='fallen'?clipDuration('fallDown'):sleepPose(a)&&a.mode!=='rest'?0:a.t,{x:a.x,y:a.y,size:D,flip,still:a.petYield||a.mode==='idle'||a.mode==='groupReady'||(a.mode==='transferReady'&&!a.documentCarry),once:climbing||chairAction||manifest.clips[clip]?.loop===false||['toiletSit','toiletRise','pickCoffee','putCoffee','fallen','recover'].includes(a.mode)});
 if(gateMotion)ctx.restore();
 if(sleepPose(a)){
   const amount=a.mode==='settling'?a.t/BED_SETTLE_MS:a.mode==='waking'?1-a.t/BED_WAKE_MS:1;
   drawBedCover(a,amount);if(a.mode==='rest')drawSleepZ(a);
 }
 if(a.mode==='chairSleep')drawSleepZ(a,'chairSleep');
 if(a.mode==='talkSeated'||a.mode==='talkStanding')drawSpeechBubble(a);
 if(CHEER_ROLES.includes(a.mode)&&hasClip(a.mode))drawCheerSparkles(a);

}
function drawNameTooltip(a){
 if(!a)return;
 ctx.save();ctx.font='600 13px system-ui';
 const tw=ctx.measureText(a.label).width+16,view=viewportGeometry(room.width,room.height);
 // A transient name centered above the head, never beside it or pinned.
 const x=clamp(a.x,cameraLeft()+tw/2+4,cameraLeft()+view.worldWidth-tw/2-4),y=clamp(a.y-D-8,cameraTop()+13,cameraTop()+view.worldHeight-16);
 ctx.fillStyle='rgba(255,255,255,.96)';ctx.shadowColor='rgba(0,0,0,.1)';ctx.shadowBlur=5;
 ctx.beginPath();ctx.roundRect(x-tw/2,y-10,tw,21,6);ctx.fill();ctx.shadowBlur=0;ctx.fillStyle='#30383b';
 ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(a.label,x,y+1);ctx.restore();
}
function drawFloor(){
 const gr=ctx.createLinearGradient(W*.12,0,W*.85,H);gr.addColorStop(0,darkTheme?'#393834':'#fcfcfa');gr.addColorStop(.5,darkTheme?'#2d2e2d':'#f5f5f2');gr.addColorStop(1,darkTheme?'#232424':'#ecece9');ctx.fillStyle=gr;
 const view=viewportGeometry(room.width,room.height);
 ctx.fillRect(cameraLeft()-view.x/view.scale,cameraTop()-view.y/view.scale,room.width/view.scale,room.height/view.scale);
 // Continuous floor; aisle coordinates and routing remain unchanged.
}
function cacheBackdrop(){
 const real=ctx,can=backdropBuffer||(backdropBuffer=document.createElement('canvas'));
 if(can.width!==room.width||can.height!==room.height){can.width=room.width;can.height=room.height;}
 const off=can.getContext('2d');backdropContext=off;
 off.setTransform(1,0,0,1,0,0);off.clearRect(0,0,can.width,can.height);applyCamera(off);
 // Reuse the backing store when the compact camera follows an agent.
 try{
  ctx=off;ctx.save();
  drawFloor();clipCamera();
  for(const d of desks)stationShadow(d);for(const z of zones)drawZone(z,true);
  backdrop=can;ctx.restore();
 }finally{ctx=real;}
}
function drawPet(){
 const m=petManifest.clips[pet.clip],im=petSheets[pet.clip];if(!m||!im)return;const f=m.frames[Math.floor(pet.t*m.fps/1000)%m.frameCount],sc=PET_SIZE/192;
 ctx.save();ctx.fillStyle=darkTheme?'rgba(0,0,0,.22)':'rgba(30,32,33,.075)';ctx.beginPath();ctx.ellipse(pet.x,pet.y+1,13,3,0,0,Math.PI*2);ctx.fill();ctx.translate(pet.x,pet.y);if(darkTheme){ctx.shadowColor='rgba(227,221,204,.26)';ctx.shadowBlur=1.5;}
 if(pet.facing==='right'&&!/(Up|Down)$/.test(pet.clip))ctx.scale(-1,1);ctx.drawImage(im,f.x,f.y,f.w,f.h,-m.root.x*sc,-m.root.y*sc,f.w*sc,f.h*sc);ctx.restore();
}
function stepPet(dt){
 if(!petManifest||!pet.visible)return;pet.t+=dt;
 // Predict a moving agent crossing the pet's position, then move out of the lane.
 const threat=actors.filter(a=>a.mode==='walking'&&a.route?.length).map(a=>{const q=a.route[0],dx=q.x-a.x,dy=q.y-a.y,n=Math.hypot(dx,dy);if(n<.01)return null;return {a,dx,dy,along:((pet.x-a.x)*dx+(pet.y-a.y)*dy)/n,across:Math.abs(((pet.x-a.x)*dy-(pet.y-a.y)*dx)/n)};}).filter(x=>x&&x.along>0&&x.along<130&&x.across<34).sort((a,b)=>a.along-b.along)[0];
 if(threat&&(!pet.avoid||pet.avoid.phase!=='away'||threat.a.petYield)){
  const horizontal=Math.abs(threat.dx)>Math.abs(threat.dy),origin=pet.avoid?.origin||{x:pet.x,y:pet.y},lane=horizontal?threat.a.y:threat.a.x;
  // Choose clearance relative to the actual travel lane, not the pet's previous position.
  const target=horizontal?{x:pet.x,y:lane>H-75?lane-48:lane+48}:{x:lane>900?lane-48:lane+48,y:pet.y};
  if(!pet.avoid||pet.avoid.phase!=='away'||Math.hypot(target.x-pet.avoid.target.x,target.y-pet.avoid.target.y)>12){pet.avoid={origin,target,phase:'away',hold:0};pet.wait=0;}
 }
 let dest=pet.avoid?(pet.avoid.phase==='back'?pet.avoid.origin:pet.avoid.target):petPath[pet.next];
 if(pet.avoid?.phase==='hold'){
  if(threat||actors.some(a=>a.mode==='walking'&&Math.hypot(a.x-pet.avoid.origin.x,a.y-pet.avoid.origin.y)<92)){pet.avoid.hold=0;return;}
  pet.avoid.hold+=dt;if(pet.avoid.hold<420)return;pet.avoid.phase='back';dest=pet.avoid.origin;
 }
 const dx=dest.x-pet.x,dy=dest.y-pet.y,len=Math.hypot(dx,dy);
 if(!pet.avoid&&pet.wait>0){pet.wait-=dt;return;}
 if(len<.2){pet.x=dest.x;pet.y=dest.y;pet.t=0;pet.clip=pet.facing==='up'?'petIdleUp':pet.facing==='down'?'petIdleDown':'petIdle';if(pet.avoid){if(pet.avoid.phase==='away'){pet.avoid.phase='hold';pet.avoid.hold=0;}else pet.avoid=null;}else{pet.next=(pet.next+1)%petPath.length;pet.wait=650;}return;}
 const facing=Math.abs(dx)>Math.abs(dy)?(dx>0?'right':'left'):(dy>0?'down':'up'),clip=facing==='up'?'petWalkUp':facing==='down'?'petWalkDown':'petWalk';
 const rate=pet.avoid?3.2:1,v=petManifest.clips[clip].movement.texturePxPerSecond*PET_SIZE/192/1000*rate,step=Math.min(len,v*dt),px=pet.x+dx/len*step,py=pet.y+dy/len*step;
 if(!pet.avoid&&actors.some(a=>a.mode!=='offstage'&&!seated(a)&&Math.hypot(a.x-px,a.y-py)<42)){const idle=pet.facing==='up'?'petIdleUp':pet.facing==='down'?'petIdleDown':'petIdle';if(pet.clip!==idle){pet.clip=idle;pet.t=0;}pet.wait=240;return;}
 if(pet.clip!==clip||pet.facing!==facing){pet.t=0;pet.clip=clip;pet.facing=facing;}else if(rate>1)pet.t+=dt*(rate-1);pet.x=px;pet.y=py;
}

function startLeaving(a=actor(selected)){
 if(!a||gateBusy(a)||transferBusy(a)||!hasClip('leaving'))return;
 cancelGroupMember(a);a.coffeePlan=null;a.carrying=false;a.exitRequested=true;
 const dest={kind:'floor',x:rightAisle,y:GATE_Y};begin(a,planRoute(a,dest),null,null,'leaving');
}
function startReturning(a=actor(selected)){
 if(!a||a.mode!=='offstage'||!hasClip('returning'))return;
 if(paused)paused=false;a.exitRequested=true;a.mode='returning';a.facing='left';a.gateStartX=a.x;a.y=GATE_Y;a.t=0;a.actionStart=simTime;renderUI();
}
function stepGate(a,dt){
 const m=manifest.clips[a.mode],duration=clipDuration(a.mode);a.t=Math.min(duration,a.t+dt*speed*transitionRate(a));
 const frame=clamp(a.t*m.fps/1000,0,m.frameCount-1),i=Math.floor(frame),j=Math.min(i+1,m.frameCount-1),f=frame-i;
 const x=(m.rootOffsets[i].x+(m.rootOffsets[j].x-m.rootOffsets[i].x)*f)*SC;
 a.x=a.gateStartX+(a.facing==='right'?-x:x);a.y=GATE_Y;
 if(a.t>=duration){
  a.t=0;a.actionStart=simTime;
  if(a.mode==='leaving'){a.mode='offstage';a.exitRequested=false;renderUI();}
  else{a.mode='walking';a.exitRequested=true;a.gateStartX=null;a.arrivalMode='gateHome';a.route=[{x:rightAisle,y:GATE_Y,local:true,access:null}];a.running=false;a.longTrip=false;a.t=0;renderUI();}
 }
}
function drawConfetti(){
 const group=groupState?.type==='cheer'&&groupState.started!=null;
 const lead=group?actors.find(a=>a.groupToken===groupState.id&&a.mode==='cheerMain'):null;
 const bursts=lead?[{x:lead.x,y:lead.y-100,t:simTime-groupState.started}]:actors.filter(a=>a.mode==='cheerMain'&&!a.groupToken).map(a=>({x:a.x,y:a.y-100,t:a.t}));
 if(!runtimeControlled&&transferState?.kind==='report'&&transferState.phase==='ack'){const a=actor(transferState.source),b=actor(transferState.receiver);bursts.push({x:(a.x+b.x)/2,y:b.y-100,t:simTime-transferState.started+420});}
 const colors=['#ffb847','#f08b7e','#6bb6a7','#83aedf','#b7a1d9','#f7d586'];
 const rnd=n=>{const x=Math.sin(n*91.831+43.1)*43758.5453;return x-Math.floor(x);};
 for(const b of bursts){const t=(b.t-420)/1000;if(t<0||t>2.2)continue;ctx.save();
  for(let i=0;i<44;i++){const tl=t-rnd(i+900)*.16;if(tl<0||tl>1.96)continue;const vx=(rnd(i+200)-.5)*210,vy=-50-rnd(i+400)*120;
  const x=b.x+vx*tl+(rnd(i+700)-.5)*16+6*Math.sin(tl*6+i),y=b.y+vy*tl+92*tl*tl;
  ctx.save();ctx.translate(x,y);ctx.rotate(i+tl*(2+rnd(i+330)*6));ctx.globalAlpha=Math.min(1,tl*8,(1.96-tl)*2.2);ctx.fillStyle=colors[i%colors.length];const w=3+rnd(i+100)*4,h=5+rnd(i+300)*4;ctx.fillRect(-w/2,-h/2,w,h);ctx.restore();
  }ctx.restore();
 }
}
function setTheme(on){
 darkTheme=!!on;document.documentElement.dataset.theme=darkTheme?'dark':'light';$('themeBtn').setAttribute('aria-pressed',String(darkTheme));$('themeBtn').innerHTML=darkTheme?'☀ <span>'+translate("native_office_light_mode")+'</span>':'☾ <span>'+translate("native_office_dark_mode")+'</span>';
 backdrop=null;scaledProps.clear();try{localStorage.setItem('claven.theme',darkTheme?'dark':'light')}catch{};if(ready)draw();
}
function setScene(scene){
 if(!['office','project','plaza'].includes(scene))return;
 sceneView=scene;altHover=null;$('app').dataset.scene=scene;$('officeStage').hidden=scene!=='office';$('officeLegend').hidden=scene!=='office';$('alternateStage').hidden=scene==='office';
 $('rightSidebar').inert=scene!=='office';$('rightSidebar').setAttribute('aria-disabled',String(scene!=='office'));
 for(const [id,key] of [['sceneOffice','office'],['sceneProject','project'],['scenePlaza','plaza']])$(id).setAttribute('aria-pressed',String(scene===key));
 $('plazaFeatures').hidden=scene!=='plaza';$('centerPreview').hidden=scene==='office'||!window.__clavenCenterReady;
 $('altTitle').textContent=scene==='project'?translate("native_office_project_room"):translate("native_office_plaza");$('altDetail').textContent=scene==='project'?translate("native_office_1353_workstations"):translate("native_office_6_stations_resource_area");
 $('autoBtn').disabled=scene!=='office';$('pauseBtn').disabled=scene!=='office';
 if(scene==='office'){fitCanvas();draw();}else{hoverPoint=null;hoverCat=null;const c=$('alternateCanvas');c.width=scene==='project'?832:960;c.height=scene==='project'?320:520;drawAlternate();}
}
function setupSceneViews(){
 for(const [id,key] of [['sceneOffice','office'],['sceneProject','project'],['scenePlaza','plaza']])$(id).addEventListener('click',()=>setScene(key));
 $('themeBtn').addEventListener('click',()=>setTheme(!darkTheme));
 const alt=$('alternateCanvas');function altIndex(e){const r=alt.getBoundingClientRect(),x=(e.clientX-r.left)*alt.width/r.width,y=(e.clientY-r.top)*alt.height/r.height;if(sceneView==='plaza')return clamp(Math.floor(y/260)*3+Math.floor(x/320),0,5);return null;}
 alt.addEventListener('pointermove',e=>{altHover=altIndex(e);alt.style.cursor=altHover!=null?'pointer':'default';});alt.addEventListener('pointerleave',()=>{altHover=null;alt.style.cursor='default';});alt.addEventListener('click',e=>{const i=altIndex(e);if(i!=null)choose(theme[i].id);});
 $('petBtn').addEventListener('click',()=>{pet.visible=!pet.visible;$('petBtn').setAttribute('aria-pressed',String(pet.visible));});
 const features=[['apps',translate("native_office_applications")],['battery',translate("native_office_battery")],['memory',translate("native_office_memory")],['network',translate("native_office_network")],['disk-cleanup',translate("native_office_cleanup")],['disk-cache','Cache'],['disk-health',translate("native_office_drive")],['sound',translate("native_office_sound")],['settings',translate("native_office_settings")],['arrow',translate("native_office_details")]];
 for(const [id,label] of features){const div=document.createElement('div');div.className='plaza-feature';const im=document.createElement('img');im.src='extra/plaza-icon-'+id+'.webp';im.alt='';div.append(im,document.createTextNode(label));$('plazaFeatures').append(div)}
 try{darkTheme=localStorage.getItem('claven.theme')==='dark'}catch{};setTheme(darkTheme);setScene('office');
}
function drawCenterPreview(){
 if(!centerManifest||!centerSheets[selected])return;
 const can=$('centerCanvas'),g=can.getContext('2d'),m=centerManifest,frame=m.frames[Math.floor(simTime*m.fps/1000)%m.frameCount];
 g.clearRect(0,0,234,234);g.drawImage(centerSheets[selected],frame.x,frame.y,frame.w,frame.h,0,0,234,234);
}
function drawAlternate(){
 if(!ready||sceneView==='office')return;
 const c=$('alternateCanvas'),g=c.getContext('2d'),w=c.width,h=c.height;
 const grad=g.createRadialGradient(w*.45,h*.32,30,w*.5,h*.5,w*.74);grad.addColorStop(0,darkTheme?'#3a3733':'#fff');grad.addColorStop(1,darkTheme?'#1f2021':'#f1f2f2');g.fillStyle=grad;g.fillRect(0,0,w,h);g.imageSmoothingQuality='high';
 const real=ctx;ctx=g;try{
 if(sceneView==='project'){
  for(let i=0;i<3;i++){const d={id:-1,x:160+i*256,y:104,desk:i===0?'desk_boss':'desk',chair:i===0?'chair_boss':'chair',screen:'screen'};
   stationShadow(d);const mon=stationProps(d),a=theme[(theme.findIndex(z=>z.id===selected)+i)%theme.length];stationPreviewScreen(actor(a.id),mon,i);
   drawFrame(g,a.id,'typing',simTime+i*250,{x:d.x,y:d.y+KEY_Y_OFFSET,size:D});stationChair(d);
   g.font='600 12px system-ui';g.textAlign='center';g.fillStyle=darkTheme?'#b9b9b9':'#8c9091';g.fillText(translate("native_office_desk_number", { number: String(i+1).padStart(2,'0') }),d.x,286);
  }
 }else{
  for(let i=0;i<6;i++){
   const col=i%3,row=Math.floor(i/3),x=col*320+148,y=row*260+78,a=theme[i],
      d={id:-1,x,y,desk:i===0?'desk_boss':'desk',chair:i===0?'chair_boss':i%2?'ergonomic_chair':'chair',screen:'screen',pc:['pc_boss','pc','pc_compact'][i%3]};
   stationShadow(d);const mon=stationProps(d);stationPreviewScreen(actor(a.id),mon,i);stationChair(d);
   const ck=hasClip('peek')?'peek':'walk',t=ck==='peek'?Math.min(clipDuration('peek'),(simTime+i*940)%6500):0;
   drawFrame(g,a.id,ck,t,{x:x+104,y:y+122,size:99,once:true,still:ck==='walk'});
   if(altHover===i){g.font='600 13px system-ui';g.textAlign='center';g.fillStyle=darkTheme?'#d8d9d9':'#555a5c';g.fillText(a.label,x+104,y+21);}

  }
 }
 }finally{ctx=real;}drawCenterPreview();previewFrames++;
}

function draw(){
 if(runtimeControlled&&!isOfficeVisible())return;
 if(sceneView!=='office'){drawAlternate();return;}
 if(!ready){
  ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,room.width,room.height);
  applyCamera();drawFloor();return;
 }
 if(!backdrop)cacheBackdrop();
 stopScreenPlayers();
 ctx.setTransform(1,0,0,1,0,0);ctx.drawImage(backdrop,0,0);applyCamera();
 ctx.save();clipCamera();
 for(const z of zones)drawZoneOverlay(z);
 if(ready){
 const depth=[];
 const monitorByDesk=new Map();
 const cupDesks=new Set();

 for(const a of actors){
  // Runtime desks are reserved by agent ID even when the mascot is away.
  if(runtimeControlled)monitorByDesk.set(a.home,a);
  else if(seated(a))monitorByDesk.set(a.desk,a);
  if(a.carrying&&a.mode==='sittingDown'&&a.chairTransit)cupDesks.add(a.chairTransit.id);
 }
 for(const d of desks){
  if(!cameraVisible(d.x-120,d.y-106,240,225,12))continue;
  depth.push({z:d.y+82,draw:()=>stationProps(d,monitorByDesk.get(d.id),cupDesks.has(d.id))});
  depth.push({z:d.y+106,draw:()=>stationChair(d)});
 }
 if(transferState?.phase==='exchange')depth.push({z:desks[transferState.desk].y+90.95,draw:drawTransferPaper});
 for(const a of actors){
   if(!cameraVisible(a.x-80,a.y-108,160,120,14))continue;
   // A chair-side transition is behind the chair but in front of its desk;
   // ordinary aisle traffic uses its actual foot-depth.
   const accessDesk=a.access?.kind==='desk'?desks[a.access.id]:null;
   let z=seated(a)?desks[a.desk].y+91:a.y;
   if(transferBusy(a)&&a.id===transferState.source&&['transferReady','giveDocument','giveDocumentSeated','salute'].includes(a.mode))z=Math.max(z,desks[transferState.desk].y+107.5);
   if(accessDesk&&a.mode==='walking')z=Math.max(z,accessDesk.y+107);
   if(chairPhase(a)&&a.chairTransit){
     const d=desks[a.chairTransit.id],c=manifest.clips[a.mode==='standingUp'?'standUp':'sitDown'];
     const frame=Math.floor(a.t*c.fps/1000);
     // The profile side gait is NEVER hidden by the chair. Occlusion is
     // restricted to the authored rear seated pose, when the body belongs behind it.
     z=chairBehind(a.mode,frame)?d.y+91:d.y+107;
   }
   depth.push({z,draw:()=>drawActor(a)});
 }
 if((!runtimeControlled||actors.length)&&pet.visible&&petManifest&&cameraVisible(pet.x-50,pet.y-60,100,72))depth.push({z:pet.y,draw:drawPet});
 depth.sort((a,b)=>a.z-b.z);for(const p of depth)p.draw();drawConfetti();
 hoverCat=hoverPoint?hitActor(hoverPoint)?.id||null:null;
 if(hoverCat)drawNameTooltip(actor(hoverCat));
 }
 ctx.restore();
}
function drawPortrait(can,id){
 let c=can.getContext('2d');c.clearRect(0,0,192,192);drawFrame(c,id,'walk',0,{x:96,y:184,size:192,still:true});
}
function stateText(a){if(transferBusy(a)&&transferState.cue)return teamTransferLabel(transferState);if(transferBusy(a))return transferState.kind==='dispatch'?translate("native_office_handing_over_task"):translate("native_office_handing_over_report");if(a.mode==='offstage')return translate("native_office_out_of_office");if(a.exitRequested)return a.arrivalMode==='gateHome'||a.mode==='returning'?translate("native_office_returning_to_office"):translate("native_office_leave_office_action");if(seated(a))return translate("native_office_desk_number", { number: num(a.desk) });if(a.targetDesk!=null)return translate("native_office_heading_to_desk", { desk: num(a.targetDesk) });if(a.targetZone)return translate("native_office_heading_to_zone", { zone: zoneMap[a.targetZone].label });if(a.zone)return zoneMap[a.zone].label;return a.mode==='walking'?translate("native_office_in_the_aisle"):translate("native_office_in_office")}
function renderUI(){
 if(!ready)return;
 if(runtimeControlled){renderPresenceUI();return;}
 const a=actor(selected);
 $('catTitle').textContent=a.label;
 $('catState').textContent=actorMode(a);
 $('catState').className='chip '+(a.running?'running':a.mode);
 $('catDesk').textContent=stateText(a);
 if(lastPortrait!==a.id){drawPortrait($('portraitCanvas'),a.id);lastPortrait=a.id;}
 for(const b of document.querySelectorAll('.cat-select')){
   const cat=actor(b.dataset.cat);b.classList.toggle('active',cat.id===selected);
   b.querySelector('small').textContent=actorMode(cat);
 }
 let n=0;
 for(const d of desks){
   const cat=occupancy(d.id);if(cat?.desk===d.id)n++;
   const tag=$('tag-'+d.id), button=$('desk-'+d.id);tag.disabled=false;
   tag.dataset.empty=String(!cat);
   tag.dataset.active=String(cat?.id===selected);
   tag.dataset.reserved=String(cat&&(cat.targetDesk===d.id||cat.coffeePlan?.desk===d.id)&&cat.desk!==d.id);
   tag.textContent=cat?cat.label+' · '+num(d.id):translate("native_office_desk_number", { number: num(d.id) })+' · '+translate("native_office_empty");
   tag.setAttribute('aria-label',tag.textContent);
   button.disabled=Boolean(cat&&cat.id!==selected);
   button.dataset.current=String(cat?.id===selected);button.querySelector('span').textContent=cat?cat.targetDesk===d.id?translate("native_office_on_the_way"):cat.coffeePlan?.desk===d.id&&cat.desk!==d.id?translate("native_office_reserved"):cat.id===selected?translate("native_office_agent_s_desk"):translate("native_office_in_use"):translate("native_office_empty");
 }
 $('occupancy').textContent=translate("native_office_desk_occupancy", { occupied: n, total: 6 });
 $('walkBtn').disabled=a.mode==='walking';$('typeBtn').disabled=a.mode==='typing';$('idleBtn').disabled=a.mode==='idle';
 $('gameBtn').disabled=a.mode==='game'||a.mode==='seatPeek';
 const currentScreen=screenKeyFor(a),screenPending=a.screenNext;
 const screenDesc=$('screenState');if(screenDesc)screenDesc.textContent=screenPending?translate("native_office_switching_screen", { screen: (imageLabel(screenPending)) }):(currentScreen?imageLabel(currentScreen):standbyScreenFor(a)?translate("native_office_standby_screen"):translate("native_office_screen_off_status"));
 for(const [id,key] of Object.entries(SCREEN_BUTTONS)){const b=$(id);b.dataset.active=String(currentScreen===key&&a.mode==='typing');b.disabled=!screenCatalog[key]||Boolean(currentScreen===key&&a.mode==='typing');}
 $('playClipBtn').disabled=!hasClip('seatPeek')||!screenCatalog[$('gamePicker').value]||a.mode==='seatPeek';
 $('gamePicker').disabled=!Object.keys(screenCatalog).some(isGameKey);
 for(const [button,clip] of [['seatIdleBtn','seatedIdle'],['chairSleepBtn','chairSleep'],['coffeeSeatBtn','coffeeSeated']]){
   $(button).disabled=!hasClip(clip)||a.mode===clip||a.arrivalMode===clip;
   $(button).dataset.active=String(a.mode===clip||a.arrivalMode===clip);
 }
 const cafe=zoneOccupancy('coffee');
 $('carryBtn').disabled=!hasClip('carryCoffee')||!hasClip('coffeeSeated')||Boolean(a.coffeePlan)||Boolean(cafe&&cafe.id!==a.id);
 $('carryBtn').dataset.active=String(Boolean(a.coffeePlan));
 for(const z of zones){
   const cat=zoneOccupancy(z.id),tag=$('zone-'+z.id),button=$(z.id+'Btn');
   const active=cat?.id===selected, supported=enabledClip(z.id);
   tag.dataset.active=String(active);tag.dataset.reserved=String(cat?.targetZone===z.id);tag.dataset.empty=String(!cat);
   tag.textContent=cat?z.label+' · '+cat.label:z.label;tag.disabled=!supported||Boolean(cat&&!active);
   button.disabled=!supported||Boolean(cat&&!active)||a.zone===z.id||a.targetZone===z.id;
   button.dataset.active=String(a.zone===z.id||a.targetZone===z.id);
 }
 const extra=[['ticketBtn','ticket'],['talkSeatBtn','talkSeated'],['talkStandBtn','talkStanding'],['saluteBtn','salute'],['peekBtn','peek'],['sighBtn','sigh'],['sorryBtn','sorry'],['stressBtn','highPress'],['fallBtn','fallDown'],['cheerBtn','cheerMain']];
 for(const [id,mode] of extra){
   const b=$(id);b.disabled=!hasClip(mode)||((a.mode===mode||a.arrivalMode===mode)&&!(mode==='talkStanding'&&groupState?.type==='talk'));
   b.dataset.active=String(a.mode===mode||a.arrivalMode===mode||(mode==='fallDown'&&['fallen','recover'].includes(a.mode)));
 }
 $('cheerGroupBtn').disabled=!CHEER_ROLES.every(hasClip);
 $('cheerGroupBtn').dataset.active=String(groupState?.type==='cheer');
 $('cheerGroupBtn').querySelectorAll?.('span')[1] && ($('cheerGroupBtn').querySelectorAll('span')[1].textContent=groupState?.type==='cheer'?translate("native_office_stop_celebration"):translate("native_office_group_celebration_action"));
 $('talkStandBtn').querySelectorAll?.('span')[1] && ($('talkStandBtn').querySelectorAll('span')[1].textContent=groupState?.type==='talk'?translate("native_office_stop_chatting"):translate("native_office_standing_chat"));
 $('liveStatus').textContent=paused?translate("native_office_paused"):transferState?translate("native_office_handing_over_document_demo"):groupState&&groupState.started==null?translate("native_office_gathering"):groupState?.type==='cheer'?translate("native_office_group_celebrating"):groupState?.type==='talk'?translate("native_office_office_conversation"):translate("native_office_cats_active", { count: actors.length });
 $('gameBtn').dataset.active=String(a.mode==='game');
 const locked=gateBusy(a)||transferBusy(a);
 $('leaveBtn').disabled=locked||!hasClip('leaving');$('returnBtn').disabled=a.mode!=='offstage'||!hasClip('returning');
 if(locked){for(const b of document.querySelectorAll('#rightSidebar .actions button,#deskGrid button,#stationOverlay button'))if(b.id!=='returnBtn')b.disabled=true;$('gamePicker').disabled=true;}
 $('occupancy').textContent=translate("native_office_desk_occupancy", { occupied: actors.filter(c=>c.desk!=null).length, total: 6 });
 $('pauseBtn').textContent=paused?translate("native_office_resume"):translate("native_office_pause");$('pauseBtn').setAttribute('aria-pressed',String(paused));
 $('autoBtn').textContent=auto?translate("native_office_disable_auto"):translate("native_office_auto");$('autoBtn').setAttribute('aria-pressed',String(auto));
 if(transferState){$('cheerGroupBtn').disabled=true;$('talkStandBtn').disabled=true;}
 renderTransferUI();
}
function choose(id,notify=true){
 if(!actor(id))return false;
 const changed=selected!==id;
 selected=id;if(changed&&cameraAuto&&compactDock)fitCompact();renderUI();
 if(notify&&parent!==window)parent.postMessage({type:'clawen-office-select',id},'*');
 return true;
}
function complete(a){
 a.petYield=false;
 if(a.arrivalMode==='gateHome'){
   a.route=[];
   a.arrivalMode=null;
   a.exitRequested=false;
   a.access=null;
   a.mode='idle';
   a.t=0;

   const home=desks[a.home];
   const available=home&&!occupancy(home.id)?home:desks.find(d=>!occupancy(d.id));
   if(runtimeControlled){
     if(a.desired===PRESENCE.absent)startLeaving(a);
     else if(home&&!toDesk(home.id,a,a.desired===PRESENCE.work?'typing':'seatedIdle'))a.intent=null;
   }else if(available)toDesk(available.id,a);
   else renderUI();
   return;
 }
 if(a.arrivalMode==='leaving'&&a.targetDesk==null&&!a.targetZone){
   a.access=null;a.departureDesk=null;a.chairTransit=null;a.running=false;a.longTrip=false;a.travelClip=null;a.desk=null;a.zone=null;
   if(Math.abs(a.x-GATE_X)>.2||Math.abs(a.y-GATE_Y)>.2){a.route=[{x:GATE_X,y:GATE_Y,local:true,access:null}];a.mode='walking';a.t=0;renderUI();return;}
   a.route=[];a.arrivalMode=null;a.mode='leaving';a.facing='right';a.gateStartX=a.x;a.t=0;a.actionStart=simTime;renderUI();return;
 }
 if(a.targetDesk!=null){
   let d=desks[a.targetDesk],r=seatRoot(d);a.x=r.x;a.y=r.y;a.desk=d.id;if(!runtimeControlled)a.home=d.id;
   a.targetDesk=null;a.mode=a.arrivalMode||'typing';a.t=0;a.carrying=false;a.coffeePlan=null;
   if(a.mode==='typing'&&!String(a.screenKey||'').startsWith('work-'))a.screenKey=a.workKey||'work-main';
 }
 else if(a.targetZone){
   let z=zoneMap[a.targetZone];a.zone=z.id;a.targetZone=null;a.facing='left';a.t=0;
   if(z.id==='rest'){a.x=BED_FLOOR.x;a.y=BED_FLOOR.y;a.mode='climbing';}
   else if(z.id==='coffee'){a.x=z.x;a.y=z.y;a.mode=hasClip('pickCoffee')?'pickCoffee':'coffee';cafeMugAvailable=false;}
   else if(z.id==='toilet'){const p=hasClip('toiletSit')?TOILET_GATE:TOILET_ROOT;a.x=p.x;a.y=p.y;a.mode=hasClip('toiletSit')?'toiletSit':'toilet';}
   else{a.x=z.x;a.y=z.y;a.mode=z.id;}
 }
 else{
   a.mode=FLOOR_MODES.includes(a.arrivalMode)?a.arrivalMode:'idle';a.t=0;a.desk=null;a.carrying=false;a.coffeePlan=null;
   if(a.mode==='groupReady'&&(!groupState||a.groupToken!==groupState.id))a.mode='idle';
   if(a.mode==='groupReady'&&groupState){const member=groupState.members.find(m=>m.id===a.id);if(member)a.facing=member.facing;}
 }
 a.route=[];a.arrivalMode=null;a.access=null;a.running=false;a.travelClip=null;a.longTrip=false;a.chairTransit=null;a.departureDesk=null;a.actionStart=simTime;renderUI();
 if(runtimeControlled)checkSummonReady();
}
// The navigation mesh is made of three vertical aisles and the three clear
// cross-lanes BELOW the chair feet, never along the keyboard/desk surface.
const point=(x,y)=>({x,y});
const pathLength=(origin,p)=>p.reduce((n,q,i)=>n+dist(i?p[i-1]:origin,q),0);
const routeLength=(origin,p)=>p.reduce((n,q,i)=>n+(q.local?0:dist(i?p[i-1]:origin,q)),0);
function urgentDeskReturn(a){
 return runtimeControlled && [PRESENCE.ready,PRESENCE.work,PRESENCE.coordinating].includes(a.desired) &&
  (a.targetDesk===a.home || a.pending?.target===a.home || a.chairPending?.target===a.home || gateBusy(a));
}

function transitionRate(a){
 return urgentDeskReturn(a)?CALL_TRANSITION_RATE:1;
}

function travelRate(a,point){
 if(urgentDeskReturn(a))return point.local?CALL_ACCESS_RATE:CALL_SPRINT_RATE;
 return runtimeControlled?RUNTIME_TRAVEL_RATE:1;
}

function pendingDestination(path,target,zone,arrivalMode){
 return {path,target,zone,arrivalMode,dest:target!=null?{kind:'desk',id:target}:zone?{kind:'zone',id:zone}:{kind:'floor',...(path[path.length-1]||{x:aisle,y:LANES[0]})}};
}
function resumePending(a,pending){
 if(!pending)return;
 const route=pending.arrivalMode==='transferReady'&&transferBusy(a)?transferRoute(a,transferState,a.id===transferState.source):planRoute(a,pending.dest);
 if(runtimeControlled&&pending.target!=null&&!route.length&&dist(a,seatRoot(desks[pending.target]))>.15){
  a.intent=null;a.targetDesk=null;a.targetZone=null;a.arrivalMode=null;a.route=[];a.mode='idle';
  return;
 }
 begin(a,route,pending.target,pending.zone,pending.arrivalMode);
}
function begin(a,path,target=null,zone=null,arrivalMode='typing'){
 if(arrivalMode!=='seatPeek'){a.screenNext=null;clearPendingVideo(a.id);}
 if(paused)paused=false;
 if(['fallDown','fallen','recover'].includes(a.mode)&&hasClip('recover')){
   a.pending=pendingDestination(path,target,zone,arrivalMode);a.targetDesk=target;a.targetZone=zone;
   if(a.mode==='fallen'){a.mode='recover';a.t=0;}renderUI();return;
 }
 if(a.zone==='rest'&&bedPhase(a)){
   a.pending=pendingDestination(path,target,zone,arrivalMode);a.targetDesk=target;a.targetZone=zone;
   if(a.mode==='rest'||a.mode==='settling'){a.mode='waking';a.t=0;}
   renderUI();return;
 }
 if(a.zone==='coffee'&&!a.carrying&&hasClip('putCoffee')&&['coffee','pickCoffee','putCoffee'].includes(a.mode)){
   a.pending=pendingDestination(path,target,zone,arrivalMode);a.targetDesk=target;a.targetZone=zone;
   if(a.mode==='coffee'){a.mode='putCoffee';a.t=0;}
   renderUI();return;
 }
 if(a.zone==='toilet'&&toiletPhase(a)&&hasClip('toiletRise')){
   a.pending=pendingDestination(path,target,zone,arrivalMode);a.targetDesk=target;a.targetZone=zone;
   if(a.mode==='toilet'){a.mode='toiletRise';a.t=0;}
   renderUI();return;
 }
 if(chairPhase(a)){
   a.chairPending=pendingDestination(path,target,zone,arrivalMode);a.targetDesk=target;a.targetZone=zone;renderUI();return;
 }
 const prev=a.desk;if(prev!=null&&!runtimeControlled)a.home=prev;
 a.petYield=false;a.desk=null;a.zone=null;a.targetDesk=target;a.targetZone=zone;a.arrivalMode=arrivalMode;a.mode='walking';a.t=0;a.running=false;a.travelClip=null;
 a.route=path.filter((p,i)=>dist(i?path[i-1]:a,p)>.15);
 const distance=routeLength(a,a.route);
 // Ordinary trips run only over long, unobstructed corridors. A called
 // actor runs on any free corridor; the chair/zone access still uses a walk.
 a.longTrip=!a.carrying&&distance>=155&&enabledClip('run');
 if(prev!=null&&hasClip('standUp')&&a.route.length){
   const d=desks[prev],p=a.route[0];
   if(p.access?.kind==='desk'&&p.access.id===prev&&near(p.x,d.x+p.access.side*CHAIR_SIDE)&&near(p.y,d.y+CHAIR_APPROACH_Y)){
     a.route.shift();a.departureDesk=prev;a.mode='standingUp';a.access=p.access;
     a.chairTransit={id:prev,start:{x:a.x,y:a.y},end:{x:p.x,y:p.y},flip:p.access.side>0};a.t=0;
     renderUI();return;
   }
 }
 if(!a.route.length)complete(a);else renderUI();
}
function chairAccess(d,side){
 const lane=d.y+140, laneX=d.x+side*CHAIR_SIDE, ax=d.x<600?(side<0?leftAisle:aisle):(side<0?aisle:rightAisle);
 return {kind:'desk',id:d.id,side,points:[point(ax,lane),point(laneX,lane),point(laneX,d.y+CHAIR_APPROACH_Y),seatRoot(d)]};
}
function zoneAccess(z){
 const local=(x,y)=>point(x+z.dx,y+z.dy);
 let pts;
 if(z.id==='coffee')pts=[local(leftAisle,204),local(295,204),point(z.x,z.y)];
 else if(z.id==='run')pts=[local(leftAisle,422),local(250,422),local(232,405),point(z.x,z.y)];
 else if(z.id==='rest')pts=[local(leftAisle,BASE_BED_FLOOR.y),point(BED_FLOOR.x,BED_FLOOR.y)];
 else pts=[local(leftAisle,895),local(235,895),point(TOILET_GATE.x,TOILET_GATE.y)];
 return {kind:'zone',id:z.id,points:pts};
}
function accessKey(access){return {kind:access.kind,id:access.id,side:access.side};}
function accessSegment(access,i){
 // The first desk segment is in the free cross-lane; only the final corner
 // around the chair is a slow, protected access path.
 return access.kind!=='desk'||i>0;
}
function tagged(p,access,i){
 return {...p,local:accessSegment(access,i),access:accessSegment(access,i)?accessKey(access):null};
}
function entry(access){
 return {anchor:access.points[0],path:access.points.slice(1).map((p,i)=>tagged(p,access,i))};
}
function projectSegment(p,a,b){
 const dx=b.x-a.x,dy=b.y-a.y,len=dx*dx+dy*dy;
 let t=len?clamp(((p.x-a.x)*dx+(p.y-a.y)*dy)/len,0,1):0;
 return {x:a.x+dx*t,y:a.y+dy*t};
}
function exitAccess(access,start){
 const pts=access.points;let best=Infinity,at=0,q=pts[0];
 for(let i=0;i<pts.length-1;i++){
   const p=projectSegment(start,pts[i],pts[i+1]),d=dist(p,start);
   if(d<=best){best=d;at=i;q=p;}
 }
 const path=[];
 if(dist(q,start)>.15)path.push(tagged(q,access,at));
 for(let i=at;i>=0;i--)path.push(tagged(pts[i],access,i));
 return {anchor:pts[0],path};
}
function floorProjection(p){
 const candidates=[];
 for(const x of AISLES)candidates.push(point(x,clamp(p.y,85,H-38)));
 for(const y of LANES)candidates.push(point(clamp(p.x,leftAisle,rightAisle),y));
 return candidates.reduce((best,c)=>dist(p,c)<dist(p,best)?c:best,candidates[0]);
}
function exits(a){
 if(a.desk!=null)return [-1,1].map(side=>exitAccess(chairAccess(desks[a.desk],side),a));
 if(a.zone)return [exitAccess(zoneAccess(zoneMap[a.zone]),a.zone==='rest'?BED_FLOOR:a.zone==='toilet'?TOILET_GATE:a)];
 if(a.access){
   const ac=a.access.kind==='desk'?chairAccess(desks[a.access.id],a.access.side):zoneAccess(zoneMap[a.access.id]);
   return [exitAccess(ac,a)];
 }
 const q=floorProjection(a);
 return [{anchor:q,path:dist(q,a)<.15?[]:[{...q,local:true}]}];
}
function entries(dest){
 if(dest.kind==='desk')return [-1,1].map(side=>entry(chairAccess(desks[dest.id],side)));
 if(dest.kind==='zone')return [entry(zoneAccess(zoneMap[dest.id]))];
 return [{anchor:floorProjection(dest),path:[]}];
}
function corridors(start,end){
 if(dist(start,end)<.15)return [];
 const nodes=[start,end];
 for(const x of AISLES)for(const y of LANES)nodes.push(point(x,y));
 const adjacent=(a,b)=>(near(a.x,b.x)&&AISLES.some(x=>near(x,a.x)))||(near(a.y,b.y)&&LANES.some(y=>near(y,a.y)));
 const costs=nodes.map(()=>Infinity),prev=nodes.map(()=>-1),seen=new Set();costs[0]=0;
 while(seen.size<nodes.length){
   let u=-1;for(let i=0;i<nodes.length;i++)if(!seen.has(i)&&(u<0||costs[i]<costs[u]))u=i;
   if(u<0||!Number.isFinite(costs[u]))break;
   if(u===1){const path=[];while(u!==0){path.unshift({...nodes[u],local:false,access:null});u=prev[u];}return path;}
   seen.add(u);
   for(let v=0;v<nodes.length;v++)if(!seen.has(v)&&adjacent(nodes[u],nodes[v])){
     const cand=costs[u]+dist(nodes[u],nodes[v]);
     if(cand<costs[v]){costs[v]=cand;prev[v]=u;}
   }
 }
 return null;
}
function planRoute(a,dest){
 let best=null,cost=Infinity;
 for(const out of exits(a))for(const into of entries(dest)){
   const mid=corridors(out.anchor,into.anchor);if(!mid)continue;
   const path=[...out.path,...mid,...into.path],n=pathLength(a.zone==='rest'?BED_FLOOR:a.zone==='toilet'?TOILET_GATE:a,path);
   if(n<cost){best=path;cost=n;}
 }
 return best||[];
}
function toDesk(id,a=actor(selected),mode='typing',keepCoffee=false){
 if(!a||!ready||!desks[id]||gateBusy(a)||transferBusy(a))return false;
 const other=occupancy(id);if(other&&other.id!==a.id){if(!runtimeControlled)choose(other.id);return false;}
 if(!keepCoffee){cancelGroupMember(a);a.coffeePlan=null;a.carrying=false;}
 if(mode!=='seatPeek'){a.screenNext=null;clearPendingVideo(a.id);}
 if(seated(a)&&a.desk===id){a.mode=mode;if(mode==='typing'&&!String(a.screenKey||'').startsWith('work-'))a.screenKey=a.workKey||'work-main';a.t=0;a.actionStart=simTime;renderUI();return true;}
 const d=desks[id],path=planRoute(a,{kind:'desk',id});
 // An unavailable route must never become instantaneous arrival.
 if(runtimeControlled&&!path.length&&dist(a,seatRoot(d))>.15)return false;
 begin(a,path,id,null,mode);return true;
}
function toZone(id,a=actor(selected),keepCoffee=false){
 if(!a||!ready||gateBusy(a)||transferBusy(a)||!enabledClip(id))return;
 const other=zoneOccupancy(id);if(other&&other.id!==a.id){choose(other.id);return;}
 if(a.zone===id||a.targetZone===id)return;
 if(!keepCoffee){cancelGroupMember(a);a.coffeePlan=null;a.carrying=false;}
 const z=zoneMap[id];begin(a,planRoute(a,{kind:'zone',id}),null,id);
}
function toFloor(point,a=actor(selected)){
 if(!ready||!a||gateBusy(a)||transferBusy(a))return;cancelGroupMember(a);a.coffeePlan=null;a.carrying=false;begin(a,planRoute(a,{kind:'floor',x:clamp(point.x,40,W-40),y:clamp(point.y,90,H-40)}),null);
}
function wander(a=actor(selected)){
 if(a.mode==='walking')return;
 const x=a.x<420?leftAisle:a.x>920?rightAisle:aisle;let y=clamp(a.y+100,128,H-38);
 toFloor({x:x+(a.x>x?-18:18),y},a);
}
function goHome(a=actor(selected),mode='typing'){if(!a)return false;if(runtimeControlled)return toDesk(a.home,a,mode);let d=desks[a.desk??a.home];if(!d||(occupancy(d.id)&&occupancy(d.id).id!==a.id))d=desks.find(d=>!occupancy(d.id));if(d)toDesk(d.id,a,mode);}
const SCREEN_BUTTONS={screenMainBtn:'work-main',screenFileBtn:'work-file',screenBrowserBtn:'work-browser',screenWindowsBtn:'work-windows',screenAppBtn:'work-app'};
const imageLabel=k=>isGameKey(k)?translate("native_office_game_number", { number: k.slice(-2) }):SCREEN_LABELS[k]||k;
function startScreen(key,a=actor(selected)){
 if(!a||!ready||gateBusy(a)||transferBusy(a)||!screenCatalog[key])return;
 if(isGameKey(key)){
   if(!hasClip('seatPeek'))return;
   a.peekFromScreen=screenKeyFor(a);
   a.screenNext=key;preloadScreen(a,key);
   if(!screenKeyFor(a))a.screenKey=a.workKey||'work-main';
   goHome(a,'seatPeek');
 }else{
   a.screenNext=null;a.screenKey=key;a.workKey=key;goHome(a,'typing');
 }
 renderUI();
}
function startGame(a=actor(selected),key='game-01'){
 if(runtimeControlled&&!isEntertainmentKey(key))return;
 if(screenCatalog[key])startScreen(key,a);
 else if(!Object.keys(screenCatalog).some(isGameKey))goHome(a,'game');
}
function cancelGroup(){
 if(!groupState)return;
 const id=groupState.id;groupState=null;
 for(const a of actors)if(a.groupToken===id){
   a.groupToken=null;
   if(a.arrivalMode==='groupReady')a.arrivalMode='idle';
   if(a.pending?.arrivalMode==='groupReady')a.pending.arrivalMode='idle';
   if(a.chairPending?.arrivalMode==='groupReady')a.chairPending.arrivalMode='idle';
   if(a.mode==='groupReady'||a.mode==='talkStanding'||CHEER_ROLES.includes(a.mode)){a.mode='idle';a.t=0;a.actionStart=simTime;}
 }
}
function cancelGroupMember(a){if(groupState&&a.groupToken===groupState.id)cancelGroup();}
function gestureSpot(a){
 if(a.desk!=null){const d=desks[a.desk];return {kind:'floor',x:d.x,y:d.y+140};}
 const q=floorProjection(a);
 // Wide horizontal lanes comfortably accommodate the collapse silhouette.
 if(q.x===leftAisle||q.x===aisle||q.x===rightAisle){
   const lane=LANES.reduce((best,y)=>Math.abs(y-q.y)<Math.abs(best-q.y)?y:best,LANES[0]);
   if(dist(q,{x:q.x,y:lane})<80)return {kind:'floor',x:q.x,y:lane};
 }
 return {kind:'floor',...q};
}
function soloAction(mode,a=actor(selected)){
 if(!a||gateBusy(a)||transferBusy(a)||!hasClip(mode)||!FLOOR_MODES.includes(mode))return;
 cancelGroupMember(a);a.coffeePlan=null;a.carrying=false;
 const dest=gestureSpot(a);begin(a,planRoute(a,dest),null,null,mode);
}
function startSeatedTalk(a=actor(selected)){
 if(!a||!hasClip('talkSeated'))return;
 goHome(a,'talkSeated');
}
function startMeeting(type,a=actor(selected)){
 if(!a||gateBusy(a)||transferState)return;
 if(type==='cheer'&&!CHEER_ROLES.every(hasClip))return;
 if(type==='talk'&&!hasClip('talkStanding'))return;
 cancelGroup();
 let members;
 if(type==='cheer'){
   const others=actors.filter(x=>x.id!==a.id&&!gateBusy(x)).sort((u,v)=>dist(a,u)-dist(a,v));if(others.length<2){soloAction('cheerMain',a);return;}
   members=[{id:a.id,role:'cheerMain',x:660,y:900,facing:'left'},
     {id:others[0].id,role:'cheerSub1',x:535,y:900,facing:'right'},
     {id:others[1].id,role:'cheerSub2',x:785,y:900,facing:'left'}];
 }else{
   const choices=actors.filter(x=>x.id!==a.id&&['typing','idle','seatedIdle','game','talkSeated'].includes(x.mode));
   const partner=choices.sort((x,y)=>dist(a,x)-dist(a,y))[0];
   if(!partner){soloAction('talkStanding',a);return;}
   const mid=(a.y+partner.y)/2;
   const y=LANES.filter(y=>y<900).reduce((best,y)=>Math.abs(y-mid)<Math.abs(best-mid)?y:best,LANES[0]);
   members=[{id:a.id,role:'talkStanding',x:615,y,facing:'right'},{id:partner.id,role:'talkStanding',x:705,y,facing:'left'}];
 }
 const id=++groupSeq;groupState={id,type,members,started:null};
 for(const m of members){
   const cat=actor(m.id);cat.groupToken=id;cat.coffeePlan=null;cat.carrying=false;
   const dest={kind:'floor',x:m.x,y:m.y};begin(cat,planRoute(cat,dest),null,null,'groupReady');
 }
 renderUI();
}
function stepGroup(){
 if(!groupState)return;
 const g=groupState;
 if(g.started==null){
   if(!g.members.every(m=>actor(m.id)?.groupToken===g.id&&actor(m.id).mode==='groupReady'))return;
   // Every member starts on the exact same simulation tick, after the last
   // arrival. The three cheer animations have genuinely different roles.
   g.started=simTime;
   for(const m of g.members){
     const a=actor(m.id);a.mode=m.role;a.t=0;a.actionStart=simTime;a.facing=m.facing;
   }
   renderUI();return;
 }
 const duration=g.type==='talk'?7600:Math.max(GROUP_CHEER_BEATS.duration,...g.members.map(m=>clipDuration(m.role)))+180;
 if(simTime-g.started>=duration){cancelGroup();renderUI();}
}
function startCarry(a=actor(selected)){
 if(!a||!hasClip('carryCoffee')||!hasClip('coffeeSeated'))return;cancelGroupMember(a);
 const occupied=zoneOccupancy('coffee');if(occupied&&occupied.id!==a.id)return;
 let d=desks[a.desk??a.home];if(!d||(occupancy(d.id)&&occupancy(d.id).id!==a.id))d=desks.find(d=>!occupancy(d.id));
 if(!d)return;
 a.coffeePlan={desk:d.id};a.carrying=false;
 if(a.zone==='coffee'){
   a.pending=null;a.targetDesk=null;a.targetZone=null;
   if(a.mode==='coffee')finishPickup(a);
   else if(a.mode!=='pickCoffee'&&a.mode!=='putCoffee'){a.mode=hasClip('pickCoffee')?'pickCoffee':'coffee';a.t=0;}
   renderUI();
 }
 else toZone('coffee',a,true);
}
function finishPickup(a){
 let d=desks[a.coffeePlan?.desk];
 if(!d||(occupancy(d.id)&&occupancy(d.id).id!==a.id))d=desks.find(d=>!occupancy(d.id));
 if(!d){a.coffeePlan=null;a.mode='coffee';renderUI();return;}
 cafeMugAvailable=false;a.carrying=true;a.coffeePlan={desk:d.id};toDesk(d.id,a,'coffeeSeated',true);
}
function bedMotionPoint(key,t){
 const clip=manifest.clips[key],offsets=clip.rootOffsets||clip.movement?.rootOffsets||[];
 const i=Math.min(clip.frameCount-1,Math.floor(Math.max(0,t)*clip.fps/1000)),p=offsets[i]||offsets[offsets.length-1]||{x:0,y:0};
 const origin=key==='descend'?{x:222+zoneMap.rest.dx,y:623+zoneMap.rest.dy}:BED_FLOOR;
 return {x:origin.x+SC*(p.x??p.dx??p[0]??0),y:origin.y+SC*(p.y??p.dy??p[1]??0)};
}
function bedWalkStep(a,dt,dest,done){
 dt*=transitionRate(a);
 const dx=dest.x-a.x,dy=dest.y-a.y,len=Math.hypot(dx,dy),velocity=Math.abs(manifest.clips.walk.movement.texturePxPerSecond)*SC/1000;
 a.t+=dt*speed;
 if(len<=.01||dt*speed*velocity>=len){a.x=dest.x;a.y=dest.y;done();return;}
 a.x+=dx/len*dt*speed*velocity;a.y+=dy/len*dt*speed*velocity;
}
function stepBed(a,dt){
 const elapsed=dt*transitionRate(a);
 const duration=clipDuration(a.mode==='descending'?'descend':'climb');
 if(a.mode==='climbing'||a.mode==='descending'){
   a.t+=elapsed*speed;
   const down=a.mode==='descending',p=bedMotionPoint(down?'descend':'climb',a.t);a.x=p.x;a.y=p.y;
   if(a.t>=duration){
     if(!down){a.mode='bedwalk';a.t=0;a.facing='left';}
     else{
       a.x=BED_FLOOR.x;a.y=BED_FLOOR.y;a.zone=null;a.mode='idle';a.t=0;
       const pending=a.pending;a.pending=null;
       if(pending)resumePending(a,pending);
       else renderUI();
     }
   }
 }else if(a.mode==='bedwalk'){
   bedWalkStep(a,dt,SLEEP_ROOT,()=>{a.mode='settling';a.t=0;a.running=false;});
 }else if(a.mode==='settling'){
   a.t+=elapsed*speed;
   if(a.t>=BED_SETTLE_MS){a.t=0;a.mode=a.pending?'waking':'rest';a.actionStart=simTime;renderUI();}
 }else if(a.mode==='rest'){
   a.t+=elapsed*speed;
 }else if(a.mode==='waking'){
   a.t+=elapsed*speed;
   if(a.t>=BED_WAKE_MS){a.mode='bedwalkOut';a.t=0;a.facing='right';}
 }else if(a.mode==='bedwalkOut'){
   bedWalkStep(a,dt,bedMotionPoint('climb',clipDuration('climb')),()=>{a.mode='descending';a.t=0;a.facing='right';});
 }
}
function stepChair(a,dt){
 const up=a.mode==='standingUp',key=up?'standUp':'sitDown',c=manifest.clips[key],p=a.chairTransit;
 const duration=clipDuration(key);
 a.t=Math.min(duration,a.t+dt*speed*transitionRate(a));
 const idx=Math.min(c.frameCount-1,Math.floor(a.t*c.fps/1000));
 const authoredProgress=clamp(c.rootProgress?.[idx]??(a.t/duration),0,1);
 // Shift the world root out of the chair earlier on departure and stay outside
 // until the cat actually turns its back to sit. The authored body animation is unchanged.
 const progress=up?Math.pow(authoredProgress,.66):Math.pow(authoredProgress,1.38);
 a.x=p.start.x+(p.end.x-p.start.x)*progress;a.y=p.start.y+(p.end.y-p.start.y)*progress;
 if(a.t>=duration){
   a.x=p.end.x;a.y=p.end.y;a.chairTransit=null;a.departureDesk=null;a.t=0;
   const queued=a.chairPending;a.chairPending=null;
   if(up){a.mode='walking';a.travelClip=null;a.facing=p.flip?'right':'left';if(queued)resumePending(a,queued);else renderUI();}
   else{
     // If the user redirected during the sit, finish the physical handoff before standing again.
     a.targetDesk=p.id;a.targetZone=null;
     complete(a);if(queued)resumePending(a,queued);
   }
 }
}
function travelClipFor(a,p,dx,dy){
 const vertical=Math.abs(dy)>Math.abs(dx)*1.35,canRun=(a.longTrip||urgentDeskReturn(a))&&!p.local;
 if(a.documentCarry&&hasClip('carryDocument')){const suffix=vertical?(dy<0?'Up':'Down'):'';const brisk=canRun&&routeLength(a,a.route)>70?'runDocument'+suffix:'';if(brisk&&hasClip(brisk))return brisk;const key='carryDocument'+suffix;return hasClip(key)?key:'carryDocument';}
 if(a.carrying&&hasClip('carryCoffee')){
   const dir=dy<0?'Up':'Down';
   return vertical&&hasClip('carryCoffee'+dir)?'carryCoffee'+dir:'carryCoffee';
 }
 if(vertical){
   const suffix=dy<0?'Up':'Down';
   if(canRun&&hasClip('run'+suffix))return 'run'+suffix;
   if(hasClip('walk'+suffix))return 'walk'+suffix;
 }
 return canRun&&hasClip('run')?'run':'walk';
}
function stepToilet(a,dt){
 a.t+=dt*speed*transitionRate(a);
 if(a.mode==='toiletSit'||a.mode==='toiletRise'){
   const sitting=a.mode==='toiletSit',key=a.mode,c=manifest.clips[key],duration=clipDuration(key);
   const i=Math.min(c.frameCount-1,Math.floor(a.t*c.fps/1000));
   const start=sitting?TOILET_GATE:TOILET_ROOT,end=sitting?TOILET_ROOT:TOILET_GATE;
   const raw=c.rootProgress?.[i];const progress=clamp(typeof raw==='number'?raw:Math.min(1,a.t/duration),0,1);
   const off=c.rootOffsets?.[i]||c.movement?.rootOffsets?.[i];
   if(off){a.x=TOILET_ROOT.x+SC*(off.x??off.dx??off[0]??0);a.y=TOILET_ROOT.y+SC*(off.y??off.dy??off[1]??0);}
   else{a.x=start.x+(end.x-start.x)*progress;a.y=start.y+(end.y-start.y)*progress;}
   if(a.t>=duration){
     a.x=end.x;a.y=end.y;a.t=0;
     if(sitting){
       a.mode=a.pending&&hasClip('toiletRise')?'toiletRise':'toilet';
       if(a.mode==='toilet'){
         // Alternate seated visits; the phone is an idle variant, not a new task.
         a.toiletPhone=!a.toiletPhone;
       }
       a.actionStart=simTime;renderUI();
     }
     else{const pending=a.pending;a.pending=null;a.mode='idle';if(pending)resumePending(a,pending);else{a.zone=null;renderUI();}}
   }
 }
}
function stepEmotion(a,dt){
 if(a.mode==='fallen'){
   a.t+=dt*speed*transitionRate(a);
   if(a.t>=850&&hasClip('recover')){a.mode='recover';a.t=0;renderUI();}
   return true;
 }
 if(a.mode==='fallDown'){
   a.t+=dt*speed*transitionRate(a);
   if(a.t>=clipDuration('fallDown')){a.mode='fallen';a.t=0;renderUI();}
   return true;
 }
 if(a.mode==='recover'){
   a.t+=dt*speed*transitionRate(a);
   if(a.t>=clipDuration('recover')){
     const pending=a.pending;a.pending=null;a.mode='idle';a.t=0;a.actionStart=simTime;
     if(pending)resumePending(a,pending);else renderUI();
   }
   return true;
 }
 if(a.mode==='groupReady')return true;
 if(FLOOR_MODES.includes(a.mode)&&hasClip(a.mode)){
   a.t+=dt*speed*transitionRate(a);
   if(a.groupToken&&groupState?.id===a.groupToken)return true;
   const m=manifest.clips[a.mode];
   if(m.loop===false&&a.t>=clipDuration(a.mode)){
     a.mode='idle';a.t=0;a.actionStart=simTime;renderUI();
   }
   return true;
 }
 return false;
}
function step(a,dt){
 if(transferBusy(a)&&!['seating','approach'].includes(transferState.phase))return;
 if(a.mode==='offstage')return;
 if(a.mode==='leaving'||a.mode==='returning'){stepGate(a,dt);return;}
 if(a.mode==='seatPeek'){
   a.t+=dt*speed;
   if(a.t>=clipDuration('seatPeek')){
     const next=a.screenNext;a.screenNext=null;
     a.screenKey=isGameKey(next)&&screenCatalog[next]?next:(a.workKey||'work-main');
     a.mode=isGameKey(a.screenKey)?'game':'typing';a.t=0;a.actionStart=simTime;renderUI();
   }
   return;
 }
 if(stepEmotion(a,dt))return;
 if(a.zone==='rest'&&bedPhase(a)){stepBed(a,dt);return;}
 if(chairPhase(a)){stepChair(a,dt);return;}
 if(a.zone==='toilet'&&toiletPhase(a)){stepToilet(a,dt);return;}
 if(a.mode==='pickCoffee'){
   a.t+=dt*speed*transitionRate(a);
   if(a.t>=clipDuration('pickCoffee')){
     a.t=0;
     if(a.pending){a.mode='putCoffee';renderUI();}
     else if(a.coffeePlan)finishPickup(a);
     else{a.mode='coffee';a.actionStart=simTime;renderUI();}
   }
   return;
 }
 if(a.mode==='putCoffee'){
   a.t+=dt*speed*transitionRate(a);
   if(a.t>=clipDuration('putCoffee')){
     cafeMugAvailable=true;const pending=a.pending;a.pending=null;a.t=0;a.mode='idle';
     if(pending)resumePending(a,pending);
     else if(a.coffeePlan){a.mode='pickCoffee';cafeMugAvailable=false;renderUI();}
     else renderUI();
   }
   return;
 }
 if(a.mode==='coffee'&&a.coffeePlan){a.t+=dt*speed;if(a.t>=clipDuration('coffee'))finishPickup(a);return;}
 if(a.mode!=='walking'){if(a.mode!=='idle')a.t+=dt*speed;return;}
 let remain=dt*speed;
 while(remain>0&&a.route.length){
   const p=a.route[0],dx=p.x-a.x,dy=p.y-a.y,len=Math.hypot(dx,dy);
   if(len<.01){a.route.shift();continue;}
   if(a.targetDesk!=null&&hasClip('sitDown')){
     const d=desks[a.targetDesk],r=seatRoot(d);
     if(p.access?.kind==='desk'&&p.access.id===d.id&&near(p.x,r.x)&&near(p.y,r.y)&&near(a.x,d.x+p.access.side*CHAIR_SIDE)&&near(a.y,d.y+CHAIR_APPROACH_Y)){
       a.route=[];a.running=false;a.mode='sittingDown';a.t=0;a.access=p.access;a.chairTransit={id:d.id,start:{x:a.x,y:a.y},end:r,flip:p.access.side<0};
       renderUI();return;
     }
   }
   const along=pet.visible?(pet.x-a.x)*dx/len+(pet.y-a.y)*dy/len:-1,across=pet.visible?Math.abs((pet.x-a.x)*dy/len-(pet.y-a.y)*dx/len):Infinity;
   // The small mascot yields sideways when its path crosses a courier; an agent pauses outside its silhouette, not on top of it.
   if(pet.visible&&along>0&&along<49&&across<33){a.petYield=true;a.running=false;a.t=0;return;}
   a.petYield=false;const clip=travelClipFor(a,p,dx,dy),running=clip.startsWith('run');
   if(a.travelClip!==clip){a.travelClip=clip;a.t=0;}
   a.running=running;a.access=p.access||null;
   const m=manifest.clips[clip].movement;
   const playback=travelRate(a,p);
   const velocity=Math.abs(m?.texturePxPerSecond||manifest.clips.walk.movement.texturePxPerSecond)*SC/1000*playback;
   if(Math.abs(dx)>Math.abs(dy)*.25)a.facing=dx>0?'right':'left';
   const elapsed=Math.min(remain,len/velocity),move=elapsed*velocity;
   a.t+=elapsed*playback;
   if(move>=len-.001){a.x=p.x;a.y=p.y;a.route.shift();}
   else{a.x+=dx/len*move;a.y+=dy/len*move;}
   remain-=elapsed;
 }
 if(!a.route.length)complete(a);
}
function reset(){if(runtimeControlled){applyRoster(pendingRoster||[]);return;}transferState=null;autoReport=null;lastTransfer=null;assignments.clear();deskDocuments.clear();transferTargetOwner=null;for(const id of pendingScreenPlayers.keys())clearPendingVideo(id);groupState=null;groupSeq=0;actors=theme.map(c=>{let r=seatRoot(desks[c.initial]);return{id:c.id,label:c.label,desk:c.initial,home:c.initial,targetDesk:null,zone:null,targetZone:null,arrivalMode:null,pending:null,chairPending:null,chairTransit:null,departureDesk:null,groupToken:null,coffeePlan:null,carrying:false,travelClip:null,actionStart:0,access:null,running:false,longTrip:false,x:r.x,y:r.y,mode:'typing',screenKey:c.work,workKey:c.work,screenPhase:c.phase,screenNext:null,t:0,facing:'left',route:[]}});selected='black';pet={x:660,y:242,next:1,t:0,wait:0,facing:'left',clip:'petWalk',visible:pet.visible};hoverCat=null;hoverPoint=null;auto=false;paused=false;speed=1;cafeMugAvailable=true;lastPortrait=null;$('speed').value='1';simTime=0;lastAuto=0;lastUI=0;autoIndex=0;renderUI();}
let autoIndex=0;
function autoplay(){
 if(!auto||groupState||transferState||autoReport||simTime-lastAuto<5000)return;
 lastAuto=simTime;
 const away=actors.find(a=>!gateBusy(a)&&['run','coffee','rest','game','idle','seatedIdle','chairSleep','coffeeSeated','toilet','talkSeated','talkStanding','highPress'].includes(a.mode)&&!a.coffeePlan&&simTime-a.actionStart>6500);
 if(away){goHome(away);return;}
 const candidates=actors.filter(a=>!gateBusy(a)&&a.mode==='typing');if(!candidates.length)return;
 const a=candidates[autoIndex%candidates.length],activities=['ticket','coffee','run','game','rest','seatedIdle','chairSleep','carry','toilet','talkSeated','salute','peek','sigh','sorry','highPress','cheerMain','talk','cheer'];
 const activity=activities[autoIndex++%activities.length];
 if(activity==='game'){const key=entertainmentScreen(Object.keys(screenCatalog),autoIndex);if(key)startGame(a,key);return;}
 if(['seatedIdle','chairSleep'].includes(activity)&&hasClip(activity)){goHome(a,activity);return;}
 if(activity==='carry'){startCarry(a);return;}
 if(activity==='talkSeated'){startSeatedTalk(a);return;}
 if(activity==='talk'||activity==='cheer'){startMeeting(activity,a);return;}
 if(SOLO_EMOTES.includes(activity)){soloAction(activity,a);return;}
 if(enabledClip(activity)&&!zoneOccupancy(activity))toZone(activity,a);
}
let lastDrawAt=-Infinity,clientFrames=0;
let officeVisible=true,viewportVisible=true;
const HIDDEN_TICK_MS=100,MAX_HIDDEN_ELAPSED_MS=1200,SIMULATION_STEP_MS=60,HIDDEN_SUMMON_SPEED=3;

function isOfficeVisible(){
 return !runtimeControlled||(officeVisible&&viewportVisible&&document.visibilityState!=='hidden');
}
function pauseOfficeScreens(){
 for(const p of screenPlayers.values()){
  if(!p.video.paused)p.video.pause();
  p.wanted=false;
 }
}
function setOfficeVisibility(value){
 if(typeof value!=='boolean')return;
 officeVisible=value;
 if(!isOfficeVisible()){pauseOfficeScreens();suspendTeamVisuals();}
}
function simulationStep(dt){
 simTime+=dt*speed;
 actors.forEach(a=>step(a,dt));
 if(runtimeControlled){updatePresence();stepTeamOffice();}
 if(!runtimeControlled||actors.length)stepPet(dt*speed);
 if(!runtimeControlled){stepGroup();stepTransfer();stepAutoReport();autoplay();}
 if(simTime-lastUI>500){lastUI=simTime;renderUI();}
}
function advanceSimulation(now,hidden=false){
 const limit=hidden?MAX_HIDDEN_ELAPSED_MS:SIMULATION_STEP_MS;
 let remaining=lastTime?clamp(now-lastTime,0,limit):0;
 // WebKit can throttle timer callbacks in an undisplayed iframe. Advance
 // the same collision-safe route and authored clips faster only while
 // the summoned agent is offscreen; visible movement stays unchanged.
 if(hidden&&focusedSummon&&!focusedSummon.ready)remaining*=HIDDEN_SUMMON_SPEED;
 lastTime=now;
 if(!ready||paused)return;
 while(remaining>0){
  const dt=Math.min(remaining,SIMULATION_STEP_MS);
  simulationStep(dt);remaining-=dt;
 }
}

function loop(t){
 if(isOfficeVisible()){
  advanceSimulation(t);
  if(t-lastDrawAt>=1000/60-2){lastDrawAt=t;draw();if(ready)clientFrames++;}
 }
 requestAnimationFrame(loop);
}
// Hidden iframes can lose requestAnimationFrame entirely. Continue the same
// authored route/clip steps with bounded elapsed time, without drawing.
let hiddenClock=null;
function startHiddenClock(){
 if(hiddenClock!==null)return;
 hiddenClock=setInterval(()=>{
  if(!runtimeControlled||isOfficeVisible())return;
  pauseOfficeScreens();advanceSimulation(performance.now(),true);
 },HIDDEN_TICK_MS);
}
startHiddenClock();
window.addEventListener('pagehide',()=>{clearInterval(hiddenClock);hiddenClock=null;});
window.addEventListener('pageshow',startHiddenClock);
document.addEventListener('visibilitychange',()=>{if(!isOfficeVisible()){pauseOfficeScreens();suspendTeamVisuals();}});
function setPanel(name){
 for(const key of ['life','social','screen']){
   $(key+'Panel').hidden=key!==name;
   $(key+'Tab').setAttribute('aria-selected',String(key===name));
 }
}
function setupSidebarToggles(){
 const app=$('app');if(!app)return;
 let leftHidden=window.innerWidth!=null&&window.innerWidth<=850,rightHidden=false;
 try{const saved=JSON.parse(localStorage.getItem('clawen.layout')||'null');if(saved){leftHidden=!!saved.left;rightHidden=!!saved.right;}}catch{}
 function sync(){
   app.dataset.leftHidden=String(leftHidden);app.dataset.rightHidden=String(rightHidden);
   for(const [id,hidden,showLabel,hideLabel] of [['toggleNav',leftHidden,translate("native_office_show_left_sidebar"),translate("native_office_hide_left_sidebar")],['toggleControls',rightHidden,translate("native_office_show_right_sidebar"),translate("native_office_hide_right_sidebar")]]){
     const b=$(id);b.setAttribute('aria-expanded',String(!hidden));const label=hidden?showLabel:hideLabel;b.setAttribute('aria-label',label);b.title=label;b.dataset.collapsed=String(hidden);
   }
   try{localStorage.setItem('clawen.layout',JSON.stringify({left:leftHidden,right:rightHidden}));}catch{}
   fitCanvas();
 }
 $('toggleNav').addEventListener('click',()=>{leftHidden=!leftHidden;sync();});
 $('toggleControls').addEventListener('click',()=>{rightHidden=!rightHidden;sync();});
 sync();
}
const worldPoint=e=>{
 const r=room.getBoundingClientRect(),view=viewportGeometry(r.width,r.height);
 return {x:cameraLeft()+(e.clientX-r.left-view.x)/view.scale,y:cameraTop()+(e.clientY-r.top-view.y)/view.scale};
};
function hitActor(p){return [...actors].reverse().find(a=>a.mode!=='offstage'&&Math.abs(a.x-p.x)<D*.41&&p.y>a.y-D+4&&p.y<a.y+9);}
const cameraGesture={points:new Map(),dragged:false,lastPinch:null};
function setupCameraUI(){
 const point=e=>({x:e.clientX,y:e.clientY}),rect=()=>room.getBoundingClientRect(),fraction=(p,r)=>{const v=viewportGeometry(r.width,r.height);return{x:(p.x-r.left-v.x)/(v.scale*v.worldWidth),y:(p.y-r.top-v.y)/(v.scale*v.worldHeight)}};
 const mid=(a,b)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2}),len=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
 room.addEventListener('keydown',e=>{
  if(e.ctrlKey||e.metaKey||e.altKey)return;
  const key=e.key.toLowerCase();
  if(!['+','=','-','0','f'].includes(key))return;
  e.preventDefault();
  if(key==='f'){fitCompact();return;}
  if(key==='0'){setCamera(1,W/2,H/2);return;}
  setCamera(camera.zoom*(key==='-'?1/1.5:1.5));
 });
 room.addEventListener('wheel',e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();const f=fraction(point(e),rect());zoomAt(camera.zoom*Math.exp(-e.deltaY*.003),worldPoint(e),f.x,f.y);},{passive:false});
 room.addEventListener('pointerdown',e=>{
  if(e.button!==0&&e.pointerType==='mouse')return;
  if(!cameraGesture.points.size){cameraGesture.dragged=false;cameraGesture.lastPinch=null;}
  cameraGesture.points.set(e.pointerId,{...point(e),startX:e.clientX,startY:e.clientY,type:e.pointerType});
  if(e.pointerType==='touch'||camera.zoom>1)try{room.setPointerCapture(e.pointerId)}catch{}
  if(cameraGesture.points.size===2){const [a,b]=[...cameraGesture.points.values()];cameraGesture.lastPinch={distance:len(a,b),center:mid(a,b)};cameraGesture.dragged=true;zoomSuppressUntil=performance.now()+350;}
 });
 room.addEventListener('pointermove',e=>{
  const prev=cameraGesture.points.get(e.pointerId);if(!prev)return;
  const p=point(e),dx=p.x-prev.x,dy=p.y-prev.y;cameraGesture.points.set(e.pointerId,{...prev,...p});
  if(cameraGesture.points.size>=2){
   const [a,b]=[...cameraGesture.points.values()],center=mid(a,b),d=len(a,b),old=cameraGesture.lastPinch;
   if(old&&old.distance>2){const r=rect(),oldF=fraction(old.center,r),newF=fraction(center,r),view=viewportGeometry(r.width,r.height),world={x:cameraLeft()+oldF.x*view.worldWidth,y:cameraTop()+oldF.y*view.worldHeight};zoomAt(camera.zoom*d/old.distance,world,newF.x,newF.y);}
   cameraGesture.lastPinch={distance:d,center};cameraGesture.dragged=true;zoomSuppressUntil=performance.now()+350;return;
  }
  if(Math.hypot(p.x-prev.startX,p.y-prev.startY)>5||cameraGesture.dragged){
   cameraGesture.dragged=true;zoomSuppressUntil=performance.now()+350;
   if(camera.zoom>1.001){const r=rect();const scale=viewportGeometry(r.width,r.height).scale;setCamera(camera.zoom,camera.x-dx/scale,camera.y-dy/scale);}
   else if(prev.type==='touch')window.scrollBy(0,-dy);
  }
 });
 function end(e){
  if(!cameraGesture.points.has(e.pointerId))return;
  cameraGesture.points.delete(e.pointerId);cameraGesture.lastPinch=null;if(cameraGesture.dragged)zoomSuppressUntil=performance.now()+300;
  if(!cameraGesture.points.size)cameraGesture.dragged=false;
  try{if(room.hasPointerCapture(e.pointerId))room.releasePointerCapture(e.pointerId)}catch{}
 }
 room.addEventListener('pointerup',end);room.addEventListener('pointercancel',end);room.addEventListener('lostpointercapture',end);syncCameraOverlay();
}
// Runtime state is separate from the animation asset demo controls.
let runtimeControlled=parent!==window;
let pendingRoster=null,lastPresenceCheck=-Infinity,hasReceivedRoster=false;
let focusedSummon=null;
const officeTeam=new OfficeTeamProjection();
const TEAM_VISUAL_TIMEOUT_MS=60000;
let pendingCueClock=null;

function runtimeStatus(a){
 return a.record?.status==='running'||officeTeam.agent(a.id).running?'running':a.record?.status||'idle';
}

function teamWaitLabel(a){
 const status=officeTeam.agent(a.id).status;
 if(status==='queued')return translate("native_office_task_queued");
 if(status==='blocked')return translate("native_office_waiting_for_dependency");
 if(status==='waiting-approval')return translate("native_office_waiting_for_approval");
 if(status==='report-ready')return translate("native_office_report_ready");
 return '';
}

function teamTransferLabel(s){
 if(!s?.cue)return '';
 if(s.kind==='dispatch')return translate("native_office_delivering_approved_task");
 switch(s.cue.outcome){
  case 'failed':return translate("native_office_reporting_task_failure");
  case 'cancelled':return translate("native_office_reporting_cancellation");
  case 'interrupted':return translate("native_office_reporting_interruption");
  default:return translate("native_office_delivering_task_result");
 }
}

function suspendTeamVisuals(){
 if(!runtimeControlled)return;
 const pending=officeTeam.clear(),active=Boolean(transferState?.cue);
 pendingCueClock=null;
 if(active)cancelTransfer();
 if(pending||active)refreshDesired();
}

function setTeamState(value,reconcile=false){
 const result=officeTeam.accept(value,!reconcile&&isOfficeVisible());
 if(!result.accepted)return;
 if(result.reconcile)suspendTeamVisuals();
 else if(transferState?.cue&&!officeTeam.valid(transferState.cue))cancelTransfer();
 refreshDesired();
}

function stepTeamOffice(){
 if(!isOfficeVisible()){suspendTeamVisuals();return;}
 if(transferState?.cue){
  if(!officeTeam.valid(transferState.cue)||simTime-transferState.cueStarted>TEAM_VISUAL_TIMEOUT_MS)cancelTransfer();
  else stepTransfer();
  if(!transferState)refreshDesired();
  return;
 }

 const cue=officeTeam.peek();
 if(!cue){pendingCueClock=null;return;}
 if(pendingCueClock?.sequence!==cue.sequence)pendingCueClock={sequence:cue.sequence,started:simTime};
 const source=actor(cue.source),receiver=actor(cue.receiver);
 // A cue never holds a backend request. Missing actors/assets/paths only
 // delay or discard presentation; the durable snapshot remains authoritative.
 if(!source||!receiver||simTime-pendingCueClock.started>TEAM_VISUAL_TIMEOUT_MS){
  officeTeam.take();pendingCueClock=null;refreshDesired();return;
 }
 if(!canTransfer()||!atAssignedPC(source)||!atAssignedPC(receiver))return;
 if(startTransfer(cue.kind,cue.source,cue.receiver,cue)){
  officeTeam.take();pendingCueClock=null;refreshDesired();
 }
}

function validToken(token){
 return (typeof token==='string'&&token.length>0)||(typeof token==='number'&&Number.isFinite(token));
}

function effectivePresence(record){
 const team=officeTeam.agent(record.id);
 if(record.status==='running'||team.running)return PRESENCE.work;
 if(team.coordination)return PRESENCE.coordinating;
 const visual=transferState?.cue&&(transferState.source===record.id||transferState.receiver===record.id);
 if(team.present||visual)return PRESENCE.ready;
 return desiredPresence(record,focusedSummon?.id===record.id);
}

function refreshDesired(){
 for(const a of actors){
  const next=effectivePresence(a.record);
  if(next===a.desired)continue;
  a.desired=next;a.intent=null;
 }
 lastPresenceCheck=-Infinity;
 updatePresence();
 if(ready)renderPresenceUI();
}

function summonAgent(id,token){
 if(typeof id!=='string'||!id||!validToken(token))return false;
 runtimeControlled=true;
 focusedSummon={id,token,ready:false};
 const called=actor(id);
 if(called&&transferBusy(called)&&transferState?.cue&&!atAssignedPC(called)){cancelTransfer();}
 if(called)called.intent=null;
 refreshDesired();
 checkSummonReady();
 return true;
}

function releaseAgent(id,token){
 if(!focusedSummon||focusedSummon.id!==id||focusedSummon.token!==token)return false;
 focusedSummon=null;
 refreshDesired();
 return true;
}

function atAssignedPC(a){
 if(!a||a.desk!==a.home||!['typing','seatedIdle'].includes(a.mode)||
  ![PRESENCE.ready,PRESENCE.work,PRESENCE.coordinating].includes(a.desired))return false;
 const home=desks[a.home];
 if(!home)return false;
 const seat=seatRoot(home);
 return near(a.x,seat.x)&&near(a.y,seat.y)&&!a.exitRequested;
}

function checkSummonReady(){
 if(!ready||!focusedSummon||focusedSummon.ready||!atAssignedPC(actor(focusedSummon.id)))return;
 focusedSummon.ready=true;
 if(parent!==window)parent.postMessage({type:'clawen-agent-ready',id:focusedSummon.id,token:focusedSummon.token},'*');
}

const IDLE_BREAKS=['coffee','game','rest','toilet','run'];
const PRESENCE_CHECK_MS=220,IDLE_WAIT_MS=1800,BREAK_DWELL_MS=5800,GAME_DWELL_MS=8000;

function runtimeActor(record,index,initial){
 const desired=effectivePresence(record);
 const home=desks[index],seat=seatRoot(home),present=initial&&desired!==PRESENCE.absent;
 return {
  id:record.id,skin:record.avatar,label:record.name,home:index,desk:present?index:null,
  desired,record,intent:present?desired:null,leisureIndex:index%IDLE_BREAKS.length,
  targetDesk:null,zone:null,targetZone:null,arrivalMode:null,pending:null,chairPending:null,
  chairTransit:null,departureDesk:null,groupToken:null,coffeePlan:null,carrying:false,
  travelClip:null,actionStart:simTime,access:null,running:false,longTrip:false,
  x:present?seat.x:GATE_X+D*.25,y:present?seat.y:GATE_Y,
  mode:present?(desired===PRESENCE.work?'typing':'seatedIdle'):'offstage',
  screenKey:record.screenKey,workKey:record.screenKey,screenPhase:(index*.173)%1,
  screenNext:null,t:0,facing:'left',route:[],
 };
}

function renderPresenceUI(){
 document.body.classList.add('runtime-controlled');
 let empty=$('runtimeOfficeEmpty');
 if(!empty){
  empty=document.createElement('div');empty.id='runtimeOfficeEmpty';
  empty.className='runtime-office-empty';empty.textContent=translate("native_office_no_agents_in_the_office");
  $('officeStage').append(empty);
 }
 empty.hidden=actors.length!==0;
 let summary=$('compactOfficeSummary');
 if(!summary){
  summary=document.createElement('section');summary.id='compactOfficeSummary';
  summary.className='compact-office-summary';
  const count=document.createElement('strong');count.id='compactOfficeCount';
  const state=document.createElement('span');state.id='compactOfficeState';
  summary.append(count,state);$('officeStage').append(summary);
 }
 const working=actors.filter(a=>a.desired===PRESENCE.work).length;
 const coordinating=actors.filter(a=>a.desired===PRESENCE.coordinating).length;
 const leisure=actors.filter(a=>a.desired===PRESENCE.leisure).length;
 const waiting=actors.filter(a=>a.desired===PRESENCE.ready).length;
 const target=actor(selected);
 const player=target?screenPlayers.get(target.id):null;
 const activeScreen=target&&screenKeyFor(target);
 const monitor=player&&activeScreen&&player.video.readyState>=2&&!player.video.paused;
 const monitorStatus=activeScreen==='team-progress'?translate("native_office_task_progress"):monitor?translate("native_office_screen_playing"):activeScreen?translate("native_office_loading_screen"):target&&standbyScreenFor(target)?translate("native_office_standby_screen"):translate("native_office_screen_off");
 $('compactOfficeCount').textContent=(desks.length===1?translate("native_office_desk_count_one", { count: desks.length }):translate("native_office_desk_count_many", { count: desks.length }))+' · '+translate("native_office_working_count", { count: working })+(coordinating?' · '+translate("native_office_coordinating_count", { count: coordinating }):'')+(waiting?' · '+translate("native_office_ready_count", { count: waiting }):'')+(leisure?' · '+translate("native_office_resting_count", { count: leisure }):'');
 const activity=target&&transferBusy(target)&&transferState?.cue?teamTransferLabel(transferState):
  target&&runtimeStatus(target)==='running'&&target.mode==='typing'?
   activityText(target.record.activityLabel)||SCREEN_LABELS[activeScreen]||translate("native_office_working"):
   target?actorMode(target):translate("native_office_no_activity");
 $('compactOfficeState').textContent=activity;
 summary.dataset.state=target?.desired||'absent';
 summary.title=[ $('compactOfficeCount').textContent, activity, monitorStatus ].join(' · ');
 $('compactOfficeState').setAttribute('aria-label',activity+' · '+monitorStatus);
 $('occupancy').textContent=translate("native_office_desk_occupancy", { occupied: actors.filter(a=>a.desk!=null).length, total: desks.length });
 $('liveStatus').textContent=translate("native_office_agents_working_count", { count: working })+(coordinating?' · '+translate("native_office_coordinating_count", { count: coordinating }):'');
}

function setRoster(value){
 const roster=normalizeRoster(value);
 if(!roster)return false;

 pendingRoster=roster;
 runtimeControlled=true;
 auto=false;
 if(ready)applyRoster(roster);
 return true;
}

function applyRoster(roster){
 const previous=new Map(actors.map(a=>[a.id,a]));
 const records=new Map(roster.map(record=>[record.id,record]));
 if(focusedSummon&&previous.has(focusedSummon.id)&&!records.has(focusedSummon.id))focusedSummon=null;
 // Keep the existing desk order for surviving IDs. New agents append.
 const ordered=[...actors.filter(a=>records.has(a.id)).map(a=>records.get(a.id)),
  ...roster.filter(record=>!previous.has(record.id))];
 const structureChanged=ordered.length!==desks.length||ordered.some((r,i)=>actors[i]?.id!==r.id);
 const previousGateY=GATE_Y;
 let previousLeisure=null;
 const initial=!hasReceivedRoster&&pendingRoster!==null;
 hasReceivedRoster=hasReceivedRoster||pendingRoster!==null;

 if(structureChanged){
  suspendTeamVisuals();
  desks.splice(0,desks.length,...ordered.map((_,i)=>reservedDesk(i,deskTemplates,ROW_PITCH)));
  H=Math.max(BASE_HEIGHT,(Math.ceil(desks.length/2)-1)*ROW_PITCH+BASE_HEIGHT-2*ROW_PITCH);
  GATE_X=W+D/2;GATE_Y=H-50;
  previousLeisure=arrangeLeisure(desks.length);
  // Leisure entrances connect vertically to an aisle; never make a cross-lane
  // through a relocated amenity. Dense layouts keep their original grid.
  const leisureLanes=desks.length<=4?[]:[204,422,BED_FLOOR.y,895];
  LANES=[...new Set([...desks.map(d=>d.y+140),...leisureLanes,GATE_Y])];
  camera={zoom:1,x:W/2,y:H/2};cameraAuto=true;lastCompactTarget=null;backdrop=null;
  hoverCat=null;hoverPoint=null;
 }

 for(const [id] of previous){
  if(!records.has(id)){disposeScreenPlayer(id);clearPendingVideo(id);}
 }

 actors=ordered.map((record,index)=>{
  const current=previous.get(record.id);
  if(!current)return runtimeActor(record,index,initial);

  // Roster compaction can relocate a desk. Translate a seated occupant with
  // that desk; an in-transit actor uses its new home on the next route.
  if(current.home!==index){
   if(seated(current)&&current.desk!=null){
    const seat=seatRoot(desks[index]);
    current.x=seat.x;current.y=seat.y;current.desk=index;
   }else if(current.mode!=='offstage'){
    // A removed chair can invalidate the old access path. Return from the
    // office edge rather than walking through a newly placed workstation.
    disposeScreenPlayer(current.id);clearPendingVideo(current.id);
    return runtimeActor(record,index,false);
   }
   current.home=index;current.targetDesk=null;current.access=null;
  }

  if(previousLeisure&&!seated(current)&&current.mode!=='offstage'){
   const old=previousLeisure.get(current.zone),zone=zoneMap[current.zone];
   // A settled cat relocates with its amenity. An active route belongs to
   // the previous floor plan, so resume from the safe office entrance.
   if(old&&zone&&!current.pending&&current.targetDesk==null&&!current.targetZone&&!current.route.length){
    current.x+=zone.dx-old.dx;current.y+=zone.dy-old.dy;
   }else{
    disposeScreenPlayer(current.id);clearPendingVideo(current.id);
    return runtimeActor(record,index,false);
   }
  }
  if(current.exitRequested&&previousGateY!==GATE_Y){
   if(['leaving','returning'].includes(current.mode)||current.x>=W){
    disposeScreenPlayer(current.id);clearPendingVideo(current.id);
    return runtimeActor(record,index,false);
   }
   current.exitRequested=false;current.intent=null;
   current.arrivalMode=null;current.route=[];
   if(current.mode==='walking')current.mode='idle';
  }
  if(current.mode==='offstage'){current.x=GATE_X+D*.25;current.y=GATE_Y;}
  const next=effectivePresence(record);
  if(current.desired!==next)current.intent=null;
  if(current.skin!==record.avatar){
   current.skin=record.avatar;
   disposeScreenPlayer(current.id);clearPendingVideo(current.id);
  }
  current.workKey=record.screenKey;
  if((record.status==='running'||officeTeam.agent(record.id).running)&&current.mode==='typing')current.screenKey=record.screenKey;
  current.label=record.name;current.record=record;current.desired=next;
  return current;
 });
 if(previousLeisure&&!actors.some(a=>a.zone==='coffee'||a.carrying||a.coffeePlan))cafeMugAvailable=true;
 if(!actor(selected))selected=actors[0]?.id||null;

 // Demo timers and assignments remain isolated from committed task cues.
 auto=false;autoReport=null;groupState=null;
 assignments.clear();
 if(!transferState?.cue)deskDocuments.clear();
 if(structureChanged)fitCanvas();
 lastPresenceCheck=-Infinity;
 updatePresence();
 stopScreenPlayers();
 renderPresenceUI();
}

function continueDeskReturn(a,mode){
 if(a.targetDesk!==a.home)return false;
 if(a.pending?.target===a.home){a.pending.arrivalMode=mode;return true;}
 if(a.chairPending?.target===a.home){a.chairPending.arrivalMode=mode;return true;}
 if((a.mode==='walking'&&a.route.length)||chairPhase(a)){a.arrivalMode=mode;return true;}
 return false;
}

function dispatchIntent(a){
 if(transferBusy(a)||a.intent===a.desired)return;
 if(a.mode==='offstage'){
  if(a.desired===PRESENCE.absent){a.intent=a.desired;return;}
  if(!hasClip('returning'))return;
  startReturning(a);a.intent=a.desired;return;
 }

 if(gateBusy(a)){
  // A summon may arrive before the actor crosses the exit threshold. Redirect
  // safely from its current access path instead of making it leave and return.
  const canRedirect=a.desired!==PRESENCE.absent&&a.exitRequested&&a.x<W&&
   !['leaving','returning'].includes(a.mode)&&a.arrivalMode!=='gateHome';
  if(!canRedirect)return;
  a.exitRequested=false;
 }
 if(a.desired===PRESENCE.absent){
  if(!hasClip('leaving'))return;
  startLeaving(a);a.intent=a.desired;return;
 }

 const mode=a.desired===PRESENCE.work?'typing':'seatedIdle';
 // A second call while already heading to the correct desk accelerates the
 // existing path without restarting the walk or projecting through furniture.
 if(continueDeskReturn(a,mode)||goHome(a,mode))a.intent=a.desired;
}

function chooseLeisure(a){
 for(let attempt=0;attempt<IDLE_BREAKS.length;attempt++){
  const activity=IDLE_BREAKS[a.leisureIndex++%IDLE_BREAKS.length];
  if(activity==='game'){
   const key=entertainmentScreen(Object.keys(screenCatalog),a.leisureIndex+Math.floor(a.screenPhase*16));
   if(!hasClip('seatPeek')||!key)continue;
   startGame(a,key);
   return;
  }
  if(!enabledClip(activity)||zoneOccupancy(activity))continue;
  toZone(activity,a);
  return;
 }
}

function updatePresence(){
 if(!ready||simTime-lastPresenceCheck<PRESENCE_CHECK_MS)return;
 lastPresenceCheck=simTime;
 if(cameraAuto&&compactDock){automaticFrame(room.width,room.height);syncCameraOverlay();}

 for(const a of actors){
  dispatchIntent(a);
  if(transferBusy(a)||a.desired!==PRESENCE.leisure||a.intent!==PRESENCE.leisure||gateBusy(a))continue;

  const dwell=simTime-a.actionStart;
  if(a.mode==='seatedIdle'&&dwell>=IDLE_WAIT_MS){chooseLeisure(a);continue;}
  if(a.mode==='game'&&dwell>=GAME_DWELL_MS){goHome(a,'seatedIdle');continue;}
  if(['coffee','rest','toilet','run'].includes(a.mode)&&dwell>=BREAK_DWELL_MS)goHome(a,'seatedIdle');
 }
 checkSummonReady();
}

function presenceSnapshot(){
 return {
  controlled:runtimeControlled,deskCount:desks.length,world:{width:W,height:H},
  summon:focusedSummon?{...focusedSummon}:null,visible:isOfficeVisible(),team:officeTeam.diagnostic(),
  agents:actors.map(a=>({id:a.id,name:a.label,avatar:a.skin||a.id,desk:a.desk,home:a.home,
    x:a.x,y:a.y,mode:a.mode,desired:a.desired,openChats:a.record?.openChats||0,
    status:runtimeStatus(a),assigned:a.record?.assigned===true,teamStatus:officeTeam.agent(a.id).status,
    coordination:officeTeam.agent(a.id).coordination,
    screenKey:screenKeyFor(a),standby:standbyScreenFor(a),activityLabel:a.record?.activityLabel||''})),
  screens:[...screenPlayers.entries()].map(([id,p])=>({id,key:p.key,ready:p.video.readyState,
    paused:p.video.paused,time:p.video.currentTime,blob:p.video.src.startsWith('blob:')})),
 };
}

window.addEventListener('message',event=>{
 if(event.source!==parent||parent===window||!event.data)return;
 const {type,id,token,visible,agents}=event.data;
 switch(type){
  case 'clawen-runtime-presence':setRoster(agents);break;
  case 'clawen-team-state':setTeamState(event.data.team,event.data.reconcile===true);break;
  case 'clawen-agent-summon':summonAgent(id,token);break;
  case 'clawen-agent-release':releaseAgent(id,token);break;
  case 'clawen-office-visibility':setOfficeVisibility(visible);break;
 }
});

function setupUI(){
 setupSidebarToggles();setupSceneViews();setupTransferUI();setupCameraUI();
 $('lifeTab').addEventListener('click',()=>setPanel('life'));$('socialTab').addEventListener('click',()=>setPanel('social'));$('screenTab').addEventListener('click',()=>setPanel('screen'));
 for(const [id,key] of Object.entries(SCREEN_BUTTONS))$(id).addEventListener('click',()=>startScreen(key));
 const picker=$('gamePicker');
 for(let i=1;i<=16;i++){
   const key=gameKey(i);if(!screenCatalog[key])continue;const option=document.createElement('option');option.value=key;option.textContent=imageLabel(key);picker.append(option);
 }
 if(screenCatalog['game-01'])picker.value='game-01';
 picker.addEventListener('change',renderUI);
 $('playClipBtn').addEventListener('click',()=>startGame(actor(selected),picker.value));
 setPanel('social');
 for(const parent of [$('navCats'),$('mobileCats')]){
  for(const c of theme){
   const b=document.createElement('button');b.type='button';b.className='cat-select';b.dataset.cat=c.id;b.setAttribute('aria-label',translate("native_office_select_agent", { name: c.label }));
   const av=document.createElement('span');av.className='cat-avatar';const can=document.createElement('canvas');can.width=192;can.height=192;av.append(can);
   const info=document.createElement('span');info.className='cat-meta';const label=document.createElement('span');label.textContent=c.label;const small=document.createElement('small');small.textContent=translate("native_office_typing");info.append(label,small);b.append(av,info);b.addEventListener('click',()=>choose(c.id));parent.append(b);drawPortrait(can,c.id);
  }
 }
 for(const d of desks){
  const tag=document.createElement('button');tag.type='button';tag.className='station-tag';tag.id='tag-'+d.id;tag.dataset.worldX=d.x;tag.dataset.worldY=clamp(d.y-102,13,H-12);tag.style.left=(d.x/W*100)+'%';tag.style.top=(clamp(d.y-102,13,H-12)/H*100)+'%';tag.addEventListener('click',()=>{if(!runtimeControlled)toDesk(d.id);});$('stationOverlay').append(tag);
  const b=document.createElement('button');b.type='button';b.className='desk-button';b.id='desk-'+d.id;b.innerHTML=translate("native_office_desk_number", { number: num(d.id) })+'<span>'+translate("native_office_empty")+'</span>';b.addEventListener('click',()=>toDesk(d.id));$('deskGrid').append(b);
 }
 for(const z of zones){
   const tag=document.createElement('button');tag.type='button';tag.className='station-tag zone';tag.id='zone-'+z.id;tag.dataset.worldX=z.tagX;tag.dataset.worldY=z.tagY;tag.style.left=(z.tagX/W*100)+'%';tag.style.top=(z.tagY/H*100)+'%';tag.addEventListener('click',()=>{if(!runtimeControlled)toZone(z.id);});$('stationOverlay').append(tag);
   $(z.id+'Btn').addEventListener('click',()=>toZone(z.id));
 }
 $('leaveBtn').addEventListener('click',()=>startLeaving());$('returnBtn').addEventListener('click',()=>startReturning());$('walkBtn').addEventListener('click',()=>wander());$('typeBtn').addEventListener('click',()=>goHome());$('gameBtn').addEventListener('click',()=>{setPanel('screen');startGame(actor(selected),$('gamePicker').value||'game-01');});$('seatIdleBtn').addEventListener('click',()=>goHome(actor(selected),'seatedIdle'));$('chairSleepBtn').addEventListener('click',()=>goHome(actor(selected),'chairSleep'));$('coffeeSeatBtn').addEventListener('click',()=>goHome(actor(selected),'coffeeSeated'));$('carryBtn').addEventListener('click',()=>startCarry());
 $('talkSeatBtn').addEventListener('click',()=>startSeatedTalk());$('talkStandBtn').addEventListener('click',()=>{if(groupState?.type==='talk'){cancelGroup();renderUI();}else startMeeting('talk');});
 for(const [button,mode] of [['ticketBtn','ticket'],['saluteBtn','salute'],['peekBtn','peek'],['sighBtn','sigh'],['sorryBtn','sorry'],['stressBtn','highPress'],['fallBtn','fallDown'],['cheerBtn','cheerMain']])$(button).addEventListener('click',()=>soloAction(mode));
 $('cheerGroupBtn').addEventListener('click',()=>{if(groupState?.type==='cheer'){cancelGroup();renderUI();}else startMeeting('cheer');});$('idleBtn').addEventListener('click',()=>{let a=actor(selected);cancelGroupMember(a);if(a.desk!=null||a.zone||chairPhase(a)||['fallDown','fallen','recover'].includes(a.mode)){wander(a);}else if(a.access){toFloor({x:a.x,y:a.y},a);}else{a.route=[];a.running=false;a.longTrip=false;a.coffeePlan=null;a.carrying=false;a.travelClip=null;a.targetDesk=null;a.targetZone=null;a.arrivalMode=null;a.mode='idle';renderUI();}});
 $('autoBtn').addEventListener('click',()=>{auto=!auto;lastAuto=simTime-3400;renderUI();});
 $('pauseBtn').addEventListener('click',()=>{paused=!paused;renderUI();});$('speed').addEventListener('change',e=>{speed=Number(e.target.value)||1});$('resetBtn').addEventListener('click',reset);
 room.addEventListener('pointermove',e=>{if(!ready||performance.now()<zoomSuppressUntil||cameraGesture.dragged)return;hoverPoint=worldPoint(e);const a=hitActor(hoverPoint);hoverCat=a?.id||null;room.style.cursor=a?'pointer':'default';});
 room.addEventListener('pointerleave',()=>{hoverCat=null;hoverPoint=null;room.style.cursor='default';});
 room.addEventListener('click',e=>{
  if(!ready||performance.now()<zoomSuppressUntil)return;const p=worldPoint(e),hit=hitActor(p);if(hit){choose(hit.id);return;}if(runtimeControlled)return;if(gateBusy(actor(selected))||transferBusy(actor(selected)))return;
  const z=zones.find(z=>p.x<300&&Math.abs(p.y-z.y)<110);if(z){toZone(z.id);return;}
  let d=desks.find(d=>Math.abs(d.x-p.x)<112&&p.y>d.y-95&&p.y<d.y+105);if(d){toDesk(d.id);return;}
  toFloor(p);
 });
}
async function init(){
 try{
  manifest=await fetch('cats/manifest.json?v=9.3').then(r=>{if(!r.ok)throw new Error('Manifest '+r.status);return r.json()});
  if(manifest.frameCanvas.w!==192||!manifest.clips.walk||!manifest.clips.typing)throw new Error(translate("native_office_invalid_rig_manifest"));
  const propLoad=Promise.all(propNames.map(async name=>{props[name]=await loadImage('props/'+name+'.webp'+(ORIGINAL_STATION_PROPS.has(name)?'?v='+ORIGINAL_STATION_VERSION:''))}));
  const extraLoad=Promise.all(extraNames.map(async name=>{extraProps[name]=await loadImage('extra/'+name+'.webp'+(ORIGINAL_STATION_PROPS.has(name.replace(/_dark$/,''))?'?v='+ORIGINAL_STATION_VERSION:''))}));
  const petLoad=fetch('extra/pet/manifest.json').then(r=>{if(!r.ok)throw new Error('Pet '+r.status);return r.json()}).then(async m=>{petManifest=m;await Promise.all(Object.entries(m.skins.officePet.sheets).map(async([key,item])=>{petSheets[key]=await loadImage('extra/pet/'+item.file+'?v='+item.sha256)}));});
  const handoffLoad=fetch('extra/handoff/manifest.json').then(r=>r.ok?r.json():null).then(async m=>{if(!m)return;transferMeta=m;transferPaper=await loadImage('extra/handoff/'+m.paper.file);});
  const centerLoad=fetch('extra/center/manifest.json').then(r=>{if(!r.ok)throw new Error('Center '+r.status);return r.json()}).then(async m=>{centerManifest=m;await Promise.all(Object.entries(m.skins).map(async ([id,item])=>{centerSheets[id]=await loadImage('extra/center/'+item.file+'?v='+item.sha256)}));window.__clavenCenterReady=true;});
  // Parallel asset queue avoids 36 serial RTTs per skin across the ROG tunnel.
  const screenFetch=fetch('screens/manifest.json?v=9.3').then(r=>r.ok?r.json():null).catch(()=>null);
  const jobs=[];for(const c of theme){sheets[c.id]={};for(const clip of Object.keys(manifest.clips).filter(k=>manifest.skins[c.id].sheets[k]))jobs.push([c.id,clip,manifest.skins[c.id].sheets[clip]]);}
  const core=new Set(['walk','walkUp','walkDown','typing','standUp','sitDown','seatedIdle','seatPeek']);
  const first=jobs.filter(j=>core.has(j[1])),rest=jobs.filter(j=>!core.has(j[1]));
  async function loadQueue(queue){
    let next=0;await Promise.all(Array.from({length:12},async()=>{while(next<queue.length){
      const [id,clip,item]=queue[next++];sheets[id][clip]=await loadImage('cats/'+item.file+(item.sha256?'?v='+item.sha256:''));
    }}));
  }
  await Promise.all([propLoad,loadQueue(first),extraLoad,centerLoad,petLoad,handoffLoad]);
  const media=await screenFetch;if(media&&Array.isArray(media.games)&&media.work){
    for(const item of [...Object.values(media.work),...media.games])if(item&&typeof item.id==='string'&&/^(work-(main|file|browser|windows|app|code|terminal)|game-(0[1-9]|1[0-6]))$/.test(item.id)&&/^previews\/[a-z0-9-]+\.mp4$/.test(item.file))screenCatalog[item.id]=item;
  }
  ready=true;setupUI();reset();$('loadCover').classList.add('hidden');
  loadQueue(rest).then(()=>{renderUI();window.__clawenAllAssets=true;}).catch(e=>console.error(translate("native_office_background_clip_load"),e.message));
  window.clawenDemo={version:'10.7',stats:()=>({ready,frames:clientFrames,assetsReady:!!window.__clawenAllAssets,scene:sceneView,dark:darkTheme,previewFrames,zoom:camera.zoom,canvas:[room.width,room.height],cameraRaster,hdLoaded,hdBytes,hdFailures,hdDraws,hdClipDraws:{...hdClipDraws},hdCached:hdCache.size,hdClips:Object.keys(hdManifest?.clips||{}).length}),getCamera:()=>({...camera}),setZoom:(z,x,y)=>setCamera(z,x,y),startTransfer,cancelTransfer,getTransfer:()=>transferState?JSON.parse(JSON.stringify(transferState)):lastTransfer?JSON.parse(JSON.stringify(lastTransfer)):null,getAssignments:()=>Array.from(assignments.values()).map(v=>({...v})),getDeskDocuments:()=>Array.from(deskDocuments.entries()).map(([id,p])=>({id,...p})),getAutoReport:()=>autoReport?{...autoReport}:null,startLeaving,startReturning,getPet:()=>({...pet}),getState:()=>actors.map(a=>({...a,route:a.route.map(p=>({...p}))})),select:choose,toDesk,toZone,goHome,wander,reset,startCarry,soloAction,startMeeting,startSeatedTalk,startScreen,startGame,setScene:setScene,setTheme:setTheme,screenKeys:()=>Object.keys(screenCatalog),groupBeats:GROUP_CHEER_BEATS,getGroup:()=>groupState?{...groupState,members:groupState.members.map(m=>({...m}))}:null,manifest,zones,desks,planRoute};
  const baseStats=window.clawenDemo.stats;
  Object.assign(window.clawenDemo,{
    stationLayout:id=>desks[id]?stationLayout(desks[id]):null,
    setRoster,
    getPresence:presenceSnapshot,
    stats:()=>({...baseStats(),originalStationSet:ORIGINAL_STATION_VERSION})
  });
 }catch(e){$('loadCover').innerHTML='<span>'+translate("native_office_could_not_load_assets")+'</span><small>'+String(e.message).replace(/[<>&]/g,'')+'</small><button id="retryAssets" class="quiet">'+translate("native_office_reload")+'</button>';$('retryAssets')?.addEventListener('click',()=>location.reload());$('liveStatus').textContent=translate("native_office_asset_loading_error");console.error(e);}
}
function resizeOffice(){
 const rect=room.getBoundingClientRect();
 viewportVisible=rect.width>0&&rect.height>0;
 if(!isOfficeVisible()){pauseOfficeScreens();return;}
 fitCanvas();draw();
}
new ResizeObserver(resizeOffice).observe(room);
window.visualViewport?.addEventListener('resize',resizeOffice);
resizeOffice();requestAnimationFrame(loop);init();
