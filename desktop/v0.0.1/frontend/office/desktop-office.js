const timer=setInterval(()=>{
 const api=window.clawenDemo;
 if(!api?.stats().ready)return;
 clearInterval(timer);
 parent.postMessage({type:'clawen-office-ready'},'*');
 const cv=document.getElementById('office');const r=cv.getBoundingClientRect();parent.postMessage({type:'clawen-office-raster',css:[r.width,r.height],backing:[cv.width,cv.height],dpr:window.devicePixelRatio},'*');
},100);
window.addEventListener('message',e=>{
 if(e.source!==parent||!e.data||typeof e.data!=='object')return;
 const api=window.clawenDemo;
 if(!api?.stats().ready)return;
 if(e.data.type==='clawen-shell-theme'){
  api.setTheme(e.data.dark === true);
  document.documentElement.dataset.shellTheme = e.data.mode === 'dracula' ? 'dracula' : '';
  return;
 }
 if(e.data.type==='clawen-shell-select'&&typeof e.data.id==='string'){
  api.select(e.data.id,false);
 }
});

let last='';new ResizeObserver(()=>{const cv=document.getElementById('office');setTimeout(()=>{const r=cv.getBoundingClientRect();const sig=[r.width,r.height,cv.width,cv.height].join(':');if(sig!==last&&r.width>0){last=sig;parent.postMessage({type:'clawen-office-raster',css:[r.width,r.height],backing:[cv.width,cv.height],dpr:window.devicePixelRatio},'*')}},180)}).observe(document.getElementById('office'));
