<script>
(() => {
const $ = s => document.querySelector(s);
const editor = $('#editor'), backdrop = $('#backdrop'), mdEl = $('#md'), preview = $('#preview');
const hasFSA = 'showOpenFilePicker' in window;
const MD_RE = /\.(md|markdown|mdx|txt)$/i;
const FILE_TYPES = [{description:'Markdown', accept:{'text/markdown':['.md','.markdown','.mdx']}}];
const esc = s => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

let docs = [];      // {id,name,text,saved,handle,path}
let active = null;
let uid = 0;
let folderHandle = null, folderFiles = [];

/* ---------- IndexedDB (세션 복원·최근 폴더) ---------- */
const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('md-editor', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => {
    const t = db.transaction('kv', mode); const r = fn(t.objectStore('kv'));
    t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); }); };
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)) };
})();

/* ---------- 마크다운 확장: 수식 / Mermaid ---------- */
function tex(src, display){
  try { return katex.renderToString(src, {displayMode:display, throwOnError:false, output:'htmlAndMathml'}); }
  catch(e){ return '<span class="render-err">'+esc(e.message)+'</span>'; }
}
marked.use({ gfm:true, breaks:false,
  extensions:[
    { name:'mathBlock', level:'block',
      start(s){ const i=s.indexOf('$$'); return i<0?undefined:i; },
      tokenizer(src){ const m=/^\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src); if(m) return {type:'mathBlock', raw:m[0], text:m[1].trim()}; },
      renderer(t){ return '<div class="math-block">'+tex(t.text,true)+'</div>\n'; } },
    { name:'mathInline', level:'inline',
      start(s){ const i=s.indexOf('$'); return i<0?undefined:i; },
      tokenizer(src){
        let m=/^\$\$([^$]+?)\$\$/.exec(src); if(m) return {type:'mathInline', raw:m[0], text:m[1], display:true};
        m=/^\$(?![\s$])((?:\\\$|[^$\n])+?)(?<![\s\\])\$(?!\d)/.exec(src); if(m) return {type:'mathInline', raw:m[0], text:m[1], display:false};
      },
      renderer(t){ return tex(t.text, t.display); } }
  ],
  renderer:{
    code(t){ if((t.lang||'').trim().toLowerCase()==='mermaid') return '<div class="mermaid-box loading" data-src="'+encodeURIComponent(t.text)+'">다이어그램 그리는 중…</div>\n'; return false; }
  }
});

let mermaidReady=false, mmCache=new Map(), mmSeq=0, renderGen=0;
function loadMermaid(){
  if(mermaidReady) return true;
  const src=$('#mermaid-src'); if(!src) return false;
  const s=document.createElement('script'); s.textContent=src.textContent; document.head.appendChild(s); src.remove();
  if(!window.mermaid) return false;
  initMermaid(); mermaidReady=true; return true;
}
function initMermaid(){ mermaid.initialize({startOnLoad:false, securityLevel:'strict', theme:document.body.classList.contains('dark')?'dark':'default', fontFamily:'inherit'}); }
async function drawMermaid(gen){
  const boxes=[...mdEl.querySelectorAll('.mermaid-box')]; if(!boxes.length) return;
  for(const b of boxes){
    const code=decodeURIComponent(b.dataset.src||'');
    if(mmCache.has(code)){ setBox(b, mmCache.get(code)); continue; }
    if(!loadMermaid()){ setBox(b, {err:'Mermaid를 불러오지 못했어요'}); continue; }
    let out;
    try{ const r=await mermaid.render('mmd'+(++mmSeq), code); out={svg:r.svg}; }
    catch(e){ out={err:String(e.message||e)}; document.querySelectorAll('[id^="dmmd"]').forEach(n=>n.remove()); }
    mmCache.set(code,out);
    if(gen!==renderGen) return;   // 그 사이 다시 렌더됨
    setBox(b,out);
  }
}
function setBox(b,o){ b.classList.remove('loading'); if(o.svg) b.innerHTML=o.svg; else b.innerHTML='<div class="render-err">다이어그램 오류: '+esc(o.err)+'</div>'; }

/* ---------- 클립보드 복사 (권한이 없는 환경에서도 동작하도록 예비 방법 포함) ---------- */
async function copyText(text){
  try{ if(navigator.clipboard && window.isSecureContext){ await navigator.clipboard.writeText(text); return true; } }catch(e){}
  const ta=document.createElement('textarea');
  ta.value=text; ta.setAttribute('readonly',''); ta.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0';
  document.body.appendChild(ta); const prev=document.activeElement;
  ta.focus(); ta.select(); ta.setSelectionRange(0,text.length);
  let ok=false; try{ ok=document.execCommand('copy'); }catch(e){}
  ta.remove(); if(prev&&prev.focus) prev.focus({preventScroll:true});
  return ok;
}

/* ---------- 렌더 ---------- */
const slug = s => s.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu,'').replace(/\s+/g,'-');
function render(){
  const gen=++renderGen;
  const d = cur(); if(!d){ mdEl.innerHTML=''; $('#toc').innerHTML=''; refreshCopyUI(); return; }
  let html = marked.parse(d.text);
  html = DOMPurify.sanitize(html, {ADD_ATTR:['target']});
  mdEl.innerHTML = html;
  mdEl.querySelectorAll('input[type=checkbox]').forEach((cb,i)=>{
    cb.disabled=false; cb.dataset.idx=i;
    const li=cb.closest('li'); if(li){li.classList.add('task-list-item'); li.parentElement.classList.add('contains-task-list');}
  });
  mdEl.querySelectorAll('pre code').forEach(c=>{
    try{ hljs.highlightElement(c); }catch(e){}
    const b=document.createElement('button'); b.className='copy'; b.textContent='복사';
    b.onclick=async e=>{ e.preventDefault(); e.stopPropagation();
      const ok=await copyText(c.textContent);
      b.textContent=ok?'복사됨 ✓':'복사 실패'; toast(ok?'클립보드에 복사했어요':'복사하지 못했어요. 코드를 선택해서 Ctrl+C 해 주세요');
      setTimeout(()=>b.textContent='복사',1500); };
    c.parentElement.appendChild(b);
  });
  mdEl.querySelectorAll('a[href]').forEach(a=>{ if(!a.getAttribute('href').startsWith('#')) a.target='_blank'; });
  const used={}; const toc=$('#toc'); toc.innerHTML='';
  mdEl.querySelectorAll('h1,h2,h3,h4').forEach(h=>{
    let id=slug(h.textContent)||'h'; if(used[id]!=null){used[id]++; id+='-'+used[id];} else used[id]=0;
    h.id=id;
    const t=document.createElement('div'); t.className='titem'; t.textContent=h.textContent;
    t.style.paddingLeft=(8+(+h.tagName[1]-1)*12)+'px';
    t.onclick=()=>{ if(document.body.classList.contains('mode-edit')) setMode('split'); h.scrollIntoView({behavior:'smooth',block:'start'}); };
    toc.appendChild(t);
  });
  if(!toc.children.length) toc.innerHTML='<div class="empty-note">제목이 없어요</div>';
  refreshCopyUI();
  drawMermaid(gen);
}
// 문서 안의 "복사" 버튼 (data-t / data-copy / data-clipboard-text 속성에 복사할 글자가 든 버튼)
// 복사한 버튼은 초록색 + ✔ 로 계속 표시되고, 다시 렌더링하거나 창을 닫았다 열어도 유지됨
const copyKey = b => b.dataset.t ?? b.dataset.copy ?? b.dataset.clipboardText;
function refreshCopyUI(){
  const d=cur(); const bs=[...mdEl.querySelectorAll('button')].filter(b=>!b.classList.contains('copy')&&copyKey(b)!=null);
  let done=0; const seen=new Map();
  // 같은 글자의 버튼이 여러 개여도 따로 표시되도록 "글자 + 몇 번째" 로 구분
  bs.forEach(b=>{ const k=copyKey(b), n=(seen.get(k)||0)+1; seen.set(k,n); b.dataset.ck=k+'\u0000'+n;
    const on=!!(d&&d.copied.has(b.dataset.ck)); b.classList.toggle('done',on); if(on) done++; });
  const box=$('#copyprog');
  box.style.display=bs.length?'flex':'none';
  $('#copycount').textContent=`복사 ${done} / ${bs.length}`;
  $('#copyreset').style.display=done?'':'none';
  if(bs.length&&done===bs.length) $('#copycount').textContent+=' · 모두 완료 ✔';
}
mdEl.addEventListener('click', async e=>{
  const b=e.target.closest('button'); if(!b||b.classList.contains('copy')||!mdEl.contains(b)) return;
  const txt=copyKey(b);
  if(txt==null) return;
  e.preventDefault();
  const ok=await copyText(txt);
  if(ok){ const d=cur(); if(d&&b.dataset.ck){ d.copied.add(b.dataset.ck); saveSession(); } refreshCopyUI(); return; }
  if(b.dataset.orig==null) b.dataset.orig=b.textContent;
  b.textContent='✖ 복사 실패'; b.classList.add('bad');
  clearTimeout(b._t); b._t=setTimeout(()=>{ b.textContent=b.dataset.orig; b.classList.remove('bad'); },3000);
  toast('복사하지 못했어요. 글자를 선택해서 Ctrl+C 해 주세요');
});
$('#copyreset').onclick=()=>{ const d=cur(); if(d&&confirm('복사 표시를 모두 지울까요?')){ d.copied.clear(); saveSession(); refreshCopyUI(); } };
mdEl.addEventListener('change', e=>{
  const cb=e.target; if(cb.type!=='checkbox') return;
  const d=cur(); let n=-1, idx=+cb.dataset.idx;
  d.text = d.text.replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[( |x|X)\]/gm,(m,p,c)=>{ n++; return n===idx ? p+(c===' '?'[x]':'[ ]') : m; });
  editor.value=d.text; changed(false);
});

/* ---------- 문서 관리 ---------- */
const cur = () => docs.find(d=>d.id===active);
// 줄바꿈(CRLF)은 편집 중에는 LF로 통일하고, 저장할 때 원래대로 되돌림
const normEol = s => { const crlf=/\r\n/.test(s); return {text:s.replace(/\r\n/g,'\n'), eol:crlf?'\r\n':'\n'}; };
const withEol = (s,eol) => eol==='\r\n' ? s.replace(/\n/g,'\r\n') : s;
async function addDoc({name,text,handle=null,path=''}){
  let dup = path && docs.find(d=>d.path===path);
  if(!dup && handle){ for(const d of docs){ try{ if(d.handle && await d.handle.isSameEntry(handle)){ dup=d; break; } }catch(e){} } }
  if(dup){ activate(dup.id); return dup; }
  const n=normEol(text);
  const d={id:++uid,name,text:n.text,saved:n.text,eol:n.eol,handle,path,copied:new Set()};
  docs.push(d); activate(d.id); saveSession(); return d;
}
function activate(id){
  const prev=cur(); if(prev) prev.scroll={e:editor.scrollTop,p:preview.scrollTop};
  active=id; const d=cur();
  editor.value=d?d.text:''; render(); drawTabs(); drawFiles(); updateUI();
  if(d&&d.scroll){ editor.scrollTop=d.scroll.e; preview.scrollTop=d.scroll.p; } else { editor.scrollTop=0; preview.scrollTop=0; }
  if(F.open) runFind(false); else paintFind();
  saveSession();
}
async function closeDoc(id){
  const d=docs.find(x=>x.id===id); if(!d) return;
  if(d.text!==d.saved && !confirm(`"${d.name}" 변경 내용이 저장되지 않았어요. 저장하지 않고 닫을까요?`)) return;
  const i=docs.indexOf(d); docs.splice(i,1);
  if(active===id){ const n=docs[i]||docs[i-1]; active=null; if(n) activate(n.id); else { editor.value=''; render(); paintFind(); } }
  drawTabs(); drawFiles(); updateUI(); saveSession();
}
function drawTabs(){
  const t=$('#tabs'); t.innerHTML='';
  docs.forEach(d=>{
    const el=document.createElement('div');
    el.className='tab'+(d.id===active?' active':'')+(d.text!==d.saved?' dirty':'');
    el.title=d.path||d.name;
    el.innerHTML='<span class="dot"></span><span class="name"></span><span class="x" title="닫기">×</span>';
    el.querySelector('.name').textContent=d.name;
    el.onclick=e=>{ if(e.target.classList.contains('x')) closeDoc(d.id); else activate(d.id); };
    el.onauxclick=e=>{ if(e.button===1) closeDoc(d.id); };
    t.appendChild(el);
  });
}
let statusNote='';
function updateUI(){
  const d=cur();
  $('#welcome').style.display = d?'none':'flex';
  $('#btnSave').disabled=$('#btnSaveAs').disabled=$('#btnPrint').disabled=!d;
  if(d){
    const words=(d.text.match(/\S+/g)||[]).length;
    $('#status').textContent=`${d.text.length.toLocaleString()}자 · ${words.toLocaleString()}단어 · ${d.handle?'원본 저장 가능':'다운로드로 저장'}${statusNote?' · '+statusNote:''}`;
    document.title=(d.text!==d.saved?'● ':'')+d.name+' - MD 에디터';
  } else { $('#status').textContent=''; document.title='MD 뷰어 · 에디터'; }
}
let rt=null;
function changed(fromEditor=true){
  const d=cur(); if(!d) return;
  if(fromEditor) d.text=editor.value;
  statusNote='';
  clearTimeout(rt); rt=setTimeout(render, fromEditor?150:0);
  drawTabs(); updateUI(); saveSession(); scheduleAutosave(d);
  if(F.open){ clearTimeout(F.t); F.t=setTimeout(()=>runFind(false),120); }
}
editor.addEventListener('input',()=>changed());

/* ---------- 세션 저장 / 복원 (실수로 닫아도 복구) ---------- */
let st=null;
function saveSession(){
  clearTimeout(st);
  st=setTimeout(()=>{
    const data={active:docs.findIndex(d=>d.id===active), docs:docs.map(d=>({name:d.name,text:d.text,saved:d.saved,eol:d.eol,copied:[...d.copied],handle:d.handle,path:d.path}))};
    idb.set('session',data).catch(()=>{});
  },400);
}
async function restoreSession(){
  let s; try{ s=await idb.get('session'); }catch(e){ return; }
  if(!s||!s.docs||!s.docs.length) return;
  let unsaved=0;
  for(const x of s.docs){
    // 저장된 상태였고 권한이 있으면 디스크에서 최신 내용을 다시 읽음
    if(x.handle && x.text===x.saved){
      try{ if((await x.handle.queryPermission({mode:'read'}))==='granted'){ const n=normEol(await (await x.handle.getFile()).text()); x.text=x.saved=n.text; x.eol=n.eol; } }catch(e){}
    }
    if(x.text!==x.saved) unsaved++;
    docs.push({id:++uid,name:x.name,text:x.text,saved:x.saved,eol:x.eol||'\n',copied:new Set(x.copied||[]),handle:x.handle||null,path:x.path||''});
  }
  const a=docs[s.active]||docs[0]; activate(a.id);
  toast(`지난번 연 파일 ${docs.length}개를 다시 열었어요`+(unsaved?` (저장 안 된 파일 ${unsaved}개)`:''));
}

/* ---------- 자동 저장 ---------- */
const autoEl=$('#autosave');
autoEl.checked=localStorage.getItem('mdv-autosave')==='1';
autoEl.onchange=()=>{ localStorage.setItem('mdv-autosave',autoEl.checked?'1':'0'); toast(autoEl.checked?'자동 저장 켬: 입력을 멈추면 원본 파일에 저장돼요':'자동 저장 끔'); if(autoEl.checked&&cur()) scheduleAutosave(cur()); };
let at=null;
function scheduleAutosave(d){
  if(!autoEl.checked||!d.handle) return;
  clearTimeout(at);
  at=setTimeout(async()=>{
    if(d.text===d.saved||!docs.includes(d)) return;
    try{
      let p=await d.handle.queryPermission({mode:'readwrite'});
      if(p!=='granted') p=await d.handle.requestPermission({mode:'readwrite'});
      if(p!=='granted') throw new Error('권한 없음');
      const text=d.text; await writeTo(d.handle,text,d.eol); d.saved=text;
      statusNote='자동 저장 '+new Date().toLocaleTimeString('ko-KR',{hour:'2-digit',minute:'2-digit'});
      drawTabs(); updateUI(); saveSession();
    }catch(e){ statusNote='자동 저장 대기: Ctrl+S로 한 번 저장해 주세요'; updateUI(); }
  },1500);
}

/* ---------- 열기 ---------- */
async function openFiles(){
  if(hasFSA){
    try{
      const hs=await showOpenFilePicker({multiple:true,types:FILE_TYPES,excludeAcceptAllOption:false});
      for(const h of hs) await openHandle(h);
    }catch(e){ if(e.name!=='AbortError') toast('열기 실패: '+e.message); }
  } else $('#fileInput').click();
}
async function openHandle(h,path=''){
  const f=await h.getFile(); await addDoc({name:f.name,text:await f.text(),handle:h,path:path||''});
}
$('#fileInput').onchange=async e=>{ for(const f of e.target.files) await addDoc({name:f.name,text:await f.text()}); e.target.value=''; };

/* ---------- 폴더 + 최근 폴더 ---------- */
let recent=[];   // [{name,handle}]
async function openFolder(){
  if(!('showDirectoryPicker' in window)){ toast('이 브라우저는 폴더 열기를 지원하지 않아요 (Chrome/Edge 권장)'); return; }
  try{ await useFolder(await showDirectoryPicker({mode:'readwrite'})); }
  catch(e){ if(e.name!=='AbortError') toast('폴더 열기 실패: '+e.message); }
}
async function useFolder(h){
  folderHandle=h; await scanFolder(); $('#side').classList.remove('hidden');
  const keep=[]; for(const r of recent){ try{ if(!(await r.handle.isSameEntry(h))) keep.push(r); }catch(e){} }
  recent=[{name:h.name,handle:h},...keep].slice(0,6);
  idb.set('recent',recent).catch(()=>{}); drawRecent();
}
async function reopenRecent(r){
  try{
    let p=await r.handle.queryPermission({mode:'readwrite'});
    if(p!=='granted') p=await r.handle.requestPermission({mode:'readwrite'});
    if(p!=='granted'){ toast('폴더 접근을 허용해야 열 수 있어요'); return; }
    await useFolder(r.handle);
  }catch(e){
    toast('폴더를 열 수 없어요 (이동·삭제됐을 수 있어요)');
    recent=recent.filter(x=>x!==r); idb.set('recent',recent).catch(()=>{}); drawRecent();
  }
}
function drawRecent(){
  const box=$('#recent'); box.innerHTML='';
  const others=recent.filter(r=>!(folderHandle&&r.handle===folderHandle));
  $('#recentH').style.display=others.length?'':'none';
  others.forEach(r=>{ const el=document.createElement('div'); el.className='fitem'; el.textContent=r.name; el.title='클릭해서 열기'; el.onclick=()=>reopenRecent(r); box.appendChild(el); });
  const w=$('#wRecent'); w.innerHTML='';
  if(recent.length){
    w.innerHTML='<div class="lbl">최근 폴더</div>';
    recent.forEach(r=>{ const b=document.createElement('button'); b.textContent='📁 '+r.name; b.onclick=()=>reopenRecent(r); w.appendChild(b); });
  }
}
async function restoreRecent(){
  try{ recent=(await idb.get('recent'))||[]; }catch(e){ recent=[]; }
  drawRecent();
  const last=recent[0]; if(!last) return;
  try{ if((await last.handle.queryPermission({mode:'readwrite'}))==='granted'){ folderHandle=last.handle; await scanFolder(); drawRecent(); return; } }catch(e){}
  // 권한이 없으면 클릭 한 번으로 다시 열 수 있게 표시
  $('#folderName').textContent='파일';
  const list=$('#filelist'); list.innerHTML='';
  const b=document.createElement('button'); b.textContent='📁 '+last.name+' 다시 열기'; b.style.cssText='margin:2px 4px;color:var(--accent)';
  b.onclick=()=>reopenRecent(last); list.appendChild(b);
}
async function scanFolder(){
  folderFiles=[];
  const skip=new Set(['node_modules','.git','.venv','venv','__pycache__','dist','build','.next']);
  async function walk(dir,prefix,depth){
    if(depth>6) return;
    for await (const [name,h] of dir.entries()){
      if(h.kind==='directory'){ if(!skip.has(name)&&!name.startsWith('.')) await walk(h,prefix+name+'/',depth+1); }
      else if(/\.(md|markdown|mdx)$/i.test(name)) folderFiles.push({name,path:prefix+name,handle:h});
    }
  }
  await walk(folderHandle,'',0);
  folderFiles.sort((a,b)=>a.path.localeCompare(b.path,'ko'));
  $('#folderName').textContent=folderHandle.name+` (${folderFiles.length})`;
  $('#btnRefresh').style.display=''; $('#filter').style.display='';
  drawFiles();
}
function drawFiles(){
  if(!folderHandle) return;
  const q=$('#filter').value.trim().toLowerCase();
  const list=$('#filelist'); list.innerHTML='';
  const d=cur();
  folderFiles.filter(f=>!q||f.path.toLowerCase().includes(q)).forEach(f=>{
    const el=document.createElement('div'); el.className='fitem'+(d&&d.path===folderHandle.name+'/'+f.path?' active':'');
    const dir=f.path.slice(0,-f.name.length);
    el.innerHTML=(dir?'<span class="dir"></span>':'')+'<span class="n"></span>';
    if(dir) el.querySelector('.dir').textContent=dir; el.querySelector('.n').textContent=f.name;
    el.title=f.path;
    el.onclick=()=>openHandle(f.handle,folderHandle.name+'/'+f.path);
    list.appendChild(el);
  });
  if(!list.children.length) list.innerHTML='<div class="empty-note">MD 파일이 없어요</div>';
}
$('#filter').oninput=drawFiles;
$('#btnRefresh').onclick=scanFolder;

/* ---------- 드래그 앤 드롭 ---------- */
let dc=0;
addEventListener('dragenter',e=>{ if(e.dataTransfer.types.includes('Files')){ e.preventDefault(); dc++; document.body.classList.add('dragging'); }});
addEventListener('dragleave',()=>{ if(--dc<=0){dc=0;document.body.classList.remove('dragging');} });
addEventListener('dragover',e=>e.preventDefault());
addEventListener('drop',async e=>{
  e.preventDefault(); dc=0; document.body.classList.remove('dragging');
  const items=[...e.dataTransfer.items].filter(i=>i.kind==='file');
  const reqs=items.map(i=> i.getAsFileSystemHandle ? i.getAsFileSystemHandle() : null);
  const files=items.map(i=>i.getAsFile());
  for(let k=0;k<items.length;k++){
    let h=null; try{ h=reqs[k]?await reqs[k]:null; }catch(_){}
    if(h&&h.kind==='directory'){ await useFolder(h); continue; }
    const f=files[k]; if(!f) continue;
    if(!MD_RE.test(f.name)&&!f.type.startsWith('text')){ toast(f.name+': 텍스트/MD 파일이 아니에요'); continue; }
    await addDoc({name:f.name,text:await f.text(),handle:h&&h.kind==='file'?h:null});
  }
});

/* ---------- 저장 ---------- */
async function save(as=false){
  const d=cur(); if(!d) return;
  try{
    if(!as && d.handle){
      if(d.handle.requestPermission && (await d.handle.queryPermission({mode:'readwrite'}))!=='granted'){
        if((await d.handle.requestPermission({mode:'readwrite'}))!=='granted') throw new Error('쓰기 권한이 없어요');
      }
      await writeTo(d.handle,d.text,d.eol);
    } else if('showSaveFilePicker' in window){
      const h=await showSaveFilePicker({suggestedName:d.name.match(/\.\w+$/)?d.name:d.name+'.md',types:FILE_TYPES});
      await writeTo(h,d.text,d.eol); d.handle=h; d.name=h.name; d.path='';
    } else {
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([withEol(d.text,d.eol)],{type:'text/markdown;charset=utf-8'}));
      a.download=d.name.match(/\.\w+$/)?d.name:d.name+'.md'; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    }
    d.saved=d.text; statusNote=''; drawTabs(); updateUI(); saveSession(); toast('저장했어요: '+d.name);
  }catch(e){ if(e.name!=='AbortError') toast('저장 실패: '+e.message); }
}
async function writeTo(h,text,eol='\n'){ const w=await h.createWritable(); await w.write(withEol(text,eol)); await w.close(); }

/* ---------- 찾기 / 바꾸기 ---------- */
const F={open:false,m:[],i:-1,cs:false,re:false,t:null};
const fq=$('#fq'), fr=$('#fr');
function findRegex(flags='g'){
  const q=fq.value; if(!q) return null;
  try{ return new RegExp(F.re?q:q.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'), flags+(F.cs?'':'i')+'m'); }catch(e){ return 'bad'; }
}
function runFind(move=true){
  const re=findRegex(); fq.classList.toggle('bad',re==='bad');
  F.m=[];
  if(re && re!=='bad'){
    const v=editor.value; let m;
    while((m=re.exec(v))){ if(m[0]===''){ re.lastIndex++; continue; } F.m.push({s:m.index,e:m.index+m[0].length}); if(F.m.length>=5000) break; }
  }
  const pos=editor.selectionStart;
  F.i=F.m.length? Math.max(0,F.m.findIndex(x=>x.s>=pos)) : -1;
  if(F.m.length && F.m.findIndex(x=>x.s>=pos)<0) F.i=0;
  if(move&&F.i>=0) select(); else paintFind();
}
function paintFind(){
  backdrop.style.width=editor.clientWidth+'px';
  if(!F.open||!F.m.length){ backdrop.innerHTML=''; $('#fcount').textContent=F.open&&fq.value?'없음':''; return; }
  const v=editor.value; let h='', last=0;
  F.m.forEach((x,k)=>{ h+=esc(v.slice(last,x.s))+'<mark'+(k===F.i?' class="cur"':'')+'>'+esc(v.slice(x.s,x.e))+'</mark>'; last=x.e; });
  backdrop.innerHTML=h+esc(v.slice(last))+'\n ';
  backdrop.scrollTop=editor.scrollTop;
  $('#fcount').textContent=(F.i+1)+' / '+F.m.length;
}
function select(){
  const x=F.m[F.i]; if(!x) return;
  editor.setSelectionRange(x.s,x.e);
  paintFind();
  const mk=backdrop.querySelector('mark.cur');
  if(mk){ const top=mk.offsetTop; if(top<editor.scrollTop+20||top>editor.scrollTop+editor.clientHeight-40) editor.scrollTop=top-editor.clientHeight/3; backdrop.scrollTop=editor.scrollTop; }
}
function step(d){ if(!F.m.length) return; F.i=(F.i+d+F.m.length)%F.m.length; select(); }
editor.addEventListener('scroll',()=>{ backdrop.scrollTop=editor.scrollTop; });
new ResizeObserver(()=>paintFind()).observe(editor);
function openFind(rep){
  if(!cur()) return;
  if(document.body.classList.contains('mode-view')) setMode('split');
  F.open=true; $('#find').classList.add('open'); $('#find').classList.toggle('rep',!!rep);
  const sel=editor.value.slice(editor.selectionStart,editor.selectionEnd);
  if(sel&&!sel.includes('\n')) fq.value=sel;
  (rep&&fq.value?fr:fq).focus(); fq.select();
  runFind(!!fq.value);
}
function closeFind(){ F.open=false; $('#find').classList.remove('open'); paintFind(); editor.focus(); }
function applyRep(matchText){
  if(!F.re) return fr.value;
  const r=findRegex(''); return r&&r!=='bad'? matchText.replace(r,fr.value) : fr.value;
}
function replaceOne(){
  const x=F.m[F.i]; if(!x) return;
  const st=editor.scrollTop;
  editor.focus(); editor.setSelectionRange(x.s,x.e);
  const rep=applyRep(editor.value.slice(x.s,x.e));
  document.execCommand('insertText',false,rep);
  editor.scrollTop=st;
  editor.setSelectionRange(x.s+rep.length,x.s+rep.length);
  runFind(true); fr.focus();
}
function replaceAll(){
  const re=findRegex(); if(!re||re==='bad'||!F.m.length) return;
  const n=F.m.length, st=editor.scrollTop;
  const nv=editor.value.replace(re, F.re? fr.value : ()=>fr.value);
  editor.focus(); editor.select(); document.execCommand('insertText',false,nv);
  editor.scrollTop=st; runFind(false); fr.focus(); toast(n+'개 바꿨어요');
}
fq.addEventListener('input',()=>runFind(true));
fq.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); step(e.shiftKey?-1:1); } else if(e.key==='Escape') closeFind(); });
fr.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); (e.ctrlKey||e.metaKey)?replaceAll():replaceOne(); } else if(e.key==='Escape') closeFind(); });
$('#fnext').onclick=()=>step(1); $('#fprev').onclick=()=>step(-1);
$('#fclose').onclick=closeFind;
$('#ftoggle').onclick=()=>{ $('#find').classList.toggle('rep'); if($('#find').classList.contains('rep')) fr.focus(); };
$('#frone').onclick=replaceOne; $('#frall').onclick=replaceAll;
$('#fcase').onclick=()=>{ F.cs=!F.cs; $('#fcase').classList.toggle('on',F.cs); runFind(true); };
$('#fre').onclick=()=>{ F.re=!F.re; $('#fre').classList.toggle('on',F.re); runFind(true); };

/* ---------- 편집 툴바 ---------- */
function ins(text, selFrom, selTo){
  // 현재 선택 영역을 text로 바꾸고, 바뀐 범위 안에서 [selFrom, selTo]를 선택
  const s=editor.selectionStart;
  editor.focus(); document.execCommand('insertText',false,text);
  if(selFrom!=null) editor.setSelectionRange(s+selFrom,s+(selTo??selFrom));
}
function wrap(a,b,ph){
  const s=editor.selectionStart,e=editor.selectionEnd,v=editor.value; const sel=v.slice(s,e);
  if(sel && v.slice(s-a.length,s)===a && v.slice(e,e+b.length)===b){ // 이미 감싸져 있으면 해제
    editor.setSelectionRange(s-a.length,e+b.length); ins(sel,0,sel.length); return;
  }
  const t=sel||ph; ins(a+t+b,a.length,a.length+t.length);
}
function lines(fn){
  const v=editor.value; let s=editor.selectionStart, e=editor.selectionEnd;
  s=v.lastIndexOf('\n',s-1)+1; if(e>s&&v[e-1]==='\n') e--; const ne=v.indexOf('\n',e); e=ne<0?v.length:ne;
  const arr=v.slice(s,e).split('\n'); const out=fn(arr).join('\n');
  editor.setSelectionRange(s,e); ins(out,0,out.length);
}
const LIST_RE=/^(\s*)(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/;
function listify(kind){
  lines(arr=>{
    const all=arr.filter(l=>l.trim()).every(l=> kind==='ul'?/^\s*[-*+]\s+(?!\[[ xX]\])/.test(l): kind==='ol'?/^\s*\d+[.)]\s+/.test(l): /^\s*[-*+]\s+\[[ xX]\]\s+/.test(l));
    let n=0;
    return arr.map(l=>{ if(!l.trim()) return l; const ind=(l.match(/^\s*/)||[''])[0]; const body=l.replace(LIST_RE,'').replace(/^\s*/,'');
      if(all) return ind+body;
      return ind+(kind==='ul'?'- ':kind==='ol'?(++n)+'. ':'- [ ] ')+body; });
  });
}
function heading(n){
  lines(arr=>arr.map(l=>{ const m=l.match(/^(#{1,6})\s+(.*)$/); const body=m?m[2]:l; return (m&&m[1].length===n)? body : '#'.repeat(n)+' '+body; }));
}
function block(text, from, to){
  // 새 줄에서 시작하도록 앞뒤 빈 줄 보정
  const v=editor.value, s=editor.selectionStart;
  const pre = s===0? '' : v[s-1]==='\n'? (v[s-2]==='\n'||s<2?'':'\n') : '\n\n';
  ins(pre+text+'\n', pre.length+from, pre.length+(to??from));
}
const ACT={
  bold:()=>wrap('**','**','굵은 글씨'),
  italic:()=>wrap('*','*','기울임'),
  strike:()=>wrap('~~','~~','취소선'),
  code:()=>wrap('`','`','code'),
  h1:()=>heading(1), h2:()=>heading(2), h3:()=>heading(3),
  ul:()=>listify('ul'), ol:()=>listify('ol'), task:()=>listify('task'),
  quote:()=>lines(arr=>{ const all=arr.every(l=>/^>\s?/.test(l)); return arr.map(l=>all?l.replace(/^>\s?/,''):'> '+l); }),
  link:()=>{ const sel=editor.value.slice(editor.selectionStart,editor.selectionEnd);
    if(/^https?:\/\//.test(sel)) ins('[링크]('+sel+')',1,3); else { const t=sel||'링크 텍스트'; ins('['+t+'](https://)',t.length+3,t.length+11); } },
  image:()=>{ const t=editor.value.slice(editor.selectionStart,editor.selectionEnd)||'설명'; ins('!['+t+'](이미지주소)',t.length+4,t.length+9); },
  table:()=>block('| 제목 1 | 제목 2 | 제목 3 |\n| --- | --- | --- |\n| 내용 | 내용 | 내용 |\n| 내용 | 내용 | 내용 |',2,6),
  codeblock:()=>{ const sel=editor.value.slice(editor.selectionStart,editor.selectionEnd); const t=sel||'코드'; block('```\n'+t+'\n```',3,3); },
  hr:()=>block('---',4),
  math:()=>block('$$\nE = mc^2\n$$',3,11),
  mermaid:()=>block('```mermaid\nflowchart LR\n  A[시작] --> B{조건}\n  B -->|예| C[처리]\n  B -->|아니오| D[끝]\n```',11,11),
};
$('#tb').addEventListener('mousedown',e=>{ if(e.target.closest('button')) e.preventDefault(); }); // 에디터 포커스 유지
$('#tb').addEventListener('click',e=>{ const b=e.target.closest('button[data-act]'); if(b&&cur()){ ACT[b.dataset.act](); } });

/* ---------- 모드 / 테마 / 기타 ---------- */
function setMode(m){
  document.body.classList.remove('mode-edit','mode-split','mode-view'); document.body.classList.add('mode-'+m);
  document.querySelectorAll('.seg button').forEach(b=>b.classList.toggle('on',b.dataset.mode===m));
  localStorage.setItem('mdv-mode',m);
  if(m!=='view') { editor.focus(); requestAnimationFrame(paintFind); }
}
document.querySelectorAll('.seg button').forEach(b=>b.onclick=()=>setMode(b.dataset.mode));
function setTheme(dark){
  document.body.classList.toggle('dark',dark);
  $('#hl-light').media=dark?'not all':''; $('#hl-dark').media=dark?'':'not all';
  localStorage.setItem('mdv-theme',dark?'dark':'light');
  if(mermaidReady){ initMermaid(); mmCache.clear(); render(); }
}
$('#btnTheme').onclick=()=>setTheme(!document.body.classList.contains('dark'));
$('#btnSide').onclick=()=>$('#side').classList.toggle('hidden');
$('#btnPrint').onclick=()=>window.print();
const newDoc=()=>{ if(document.body.classList.contains('mode-view')) setMode('split'); addDoc({name:'새 문서.md',text:''}); editor.focus(); };
$('#btnNew').onclick=$('#wNew').onclick=newDoc;
$('#btnOpen').onclick=$('#wOpen').onclick=openFiles;
$('#btnFolder').onclick=$('#wFolder').onclick=openFolder;
$('#btnSave').onclick=()=>save(false);
$('#btnSaveAs').onclick=()=>save(true);

// 스크롤 동기화 (분할 모드)
let lock=null;
function sync(from,to){
  if(!document.body.classList.contains('mode-split')||lock===to) return;
  lock=from; const r=from.scrollTop/Math.max(1,from.scrollHeight-from.clientHeight);
  to.scrollTop=r*(to.scrollHeight-to.clientHeight);
  clearTimeout(sync.t); sync.t=setTimeout(()=>lock=null,60);
}
editor.addEventListener('scroll',()=>sync(editor,preview));
preview.addEventListener('scroll',()=>sync(preview,editor));

// 에디터 편의: Tab 들여쓰기, 목록 자동 이어쓰기, 서식 단축키
editor.addEventListener('keydown',e=>{
  const c=e.ctrlKey||e.metaKey, k=e.key.toLowerCase();
  if(c&&!e.shiftKey&&!e.altKey&&(k==='b'||k==='i'||k==='k'||k==='e')){ e.preventDefault(); ACT[{b:'bold',i:'italic',k:'link',e:'code'}[k]](); return; }
  if(e.key==='Tab'){
    e.preventDefault();
    const s=editor.selectionStart, en=editor.selectionEnd, v=editor.value;
    if(s===en && !e.shiftKey){ document.execCommand('insertText',false,'  '); return; }
    const ls=v.lastIndexOf('\n',s-1)+1; const block=v.slice(ls,en);
    const out=e.shiftKey? block.replace(/^ {1,2}/gm,'') : block.replace(/^/gm,'  ');
    editor.setSelectionRange(ls,en); document.execCommand('insertText',false,out);
    editor.setSelectionRange(ls,ls+out.length);
  } else if(e.key==='Enter' && !e.shiftKey && !e.isComposing){
    const s=editor.selectionStart, v=editor.value; const ls=v.lastIndexOf('\n',s-1)+1; const line=v.slice(ls,s);
    const m=line.match(/^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/);
    if(m && editor.selectionStart===editor.selectionEnd){
      e.preventDefault();
      if(!m[5].trim()){ editor.setSelectionRange(ls,s); document.execCommand('insertText',false,'\n'); return; }
      let b=m[2]; const num=b.match(/^(\d+)([.)])$/); if(num) b=(+num[1]+1)+num[2];
      document.execCommand('insertText',false,'\n'+m[1]+b+m[3]+(m[4]?'[ ] ':''));
    }
  }
});

addEventListener('keydown',e=>{
  const k=e.key.toLowerCase(), c=e.ctrlKey||e.metaKey;
  if(e.key==='F3'&&F.open){ e.preventDefault(); step(e.shiftKey?-1:1); return; }
  if(e.key==='Escape'&&F.open){ closeFind(); return; }
  if(!c) return;
  if(k==='s'){ e.preventDefault(); save(e.shiftKey); }
  else if(k==='o'){ e.preventDefault(); openFiles(); }
  else if(k==='f'&&!e.shiftKey){ if(cur()&&!document.body.classList.contains('mode-view')){ e.preventDefault(); openFind(false); } }
  else if(k==='h'){ if(cur()){ e.preventDefault(); openFind(true); } }
  else if(e.key==='\\'){ e.preventDefault(); $('#side').classList.toggle('hidden'); }
  else if(k==='1'){ e.preventDefault(); setMode('edit'); }
  else if(k==='2'){ e.preventDefault(); setMode('split'); }
  else if(k==='3'){ e.preventDefault(); setMode('view'); }
  else if(k==='w'&&e.altKey){ e.preventDefault(); if(active) closeDoc(active); }
});
addEventListener('beforeunload',e=>{
  if(docs.some(d=>d.text!==d.saved)){
    idb.set('session',{active:docs.findIndex(d=>d.id===active), docs:docs.map(d=>({name:d.name,text:d.text,saved:d.saved,eol:d.eol,copied:[...d.copied],handle:d.handle,path:d.path}))}).catch(()=>{});
    e.preventDefault(); e.returnValue='';
  }
});

let tt; function toast(m){ const t=$('#toast'); t.textContent=m; t.classList.add('show'); clearTimeout(tt); tt=setTimeout(()=>t.classList.remove('show'),2600); }

// 초기화
setTheme(localStorage.getItem('mdv-theme')==='dark' || (!localStorage.getItem('mdv-theme') && matchMedia('(prefers-color-scheme: dark)').matches));
setMode(localStorage.getItem('mdv-mode')||'split');
updateUI(); render();
restoreRecent().then(restoreSession);

if('launchQueue' in window) launchQueue.setConsumer(async p=>{ for(const h of p.files||[]) await openHandle(h); });
})();
</script>
</body>
</html>
