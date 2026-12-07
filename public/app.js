const $ = (selector, root=document) => root.querySelector(selector);
const $$ = (selector, root=document) => [...root.querySelectorAll(selector)];
const state = { games: [], filter: 'all', query: '', owner: localStorage.getItem('boblox-name') || 'Игрок', currentGame: null, room: null, socket: null, myGames: [] };
const icons = ['✦','◈','⬟','✹','▧','⬡','✧','◉'];

function toast(message) { const node=$('#toast'); node.textContent=message; node.classList.add('show'); clearTimeout(toast.timer); toast.timer=setTimeout(()=>node.classList.remove('show'),3100); }
function escapeHtml(value='') { return String(value).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
async function api(url, options={}) {
  const response=await fetch(url,options);
  const contentType=response.headers.get('content-type')||'';
  const data=contentType.includes('application/json') ? await response.json() : null;
  if(!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
  return data;
}
function gameCard(game,index=0) {
  const emoji=game.emoji||icons[index%icons.length];
  return `<article class="game-card" data-game-card="${escapeHtml(game.id)}">
    <div class="game-cover" style="--cover-a:${escapeHtml(game.accent||'#a9d0ff')}"><span class="cover-emoji">${escapeHtml(emoji)}</span><span class="cover-code">BOBLOX COMMUNITY</span><span class="cover-badge">${game.mode==='multi'?'ДРУЗЬЯ':'SOLO'}</span></div>
    <div class="game-body"><div class="game-title-row"><h3>${escapeHtml(game.title)}</h3><span class="mode-tag ${game.mode==='multi'?'multi':''}">${game.mode==='multi'?'Online':'Solo'}</span></div>
      <p class="game-description">${escapeHtml(game.description||'HTML-игра от сообщества Boblox.')}</p>
      <div class="game-meta"><span>${escapeHtml(game.owner||'Игрок')}</span><span class="player-meta">${game.mode==='multi'?'комнаты':'игра'}</span></div>
      <div class="game-card-actions"><button class="primary-button" data-play="${escapeHtml(game.id)}">Играть <span>↗</span></button><button class="share-action" data-share="${escapeHtml(game.id)}" aria-label="Поделиться комнатой" title="Поделиться комнатой">Поделиться ↗</button></div>
    </div></article>`;
}
function visibleGames(list) {
  return list.filter(game => {
    if(state.filter==='multi' && game.mode!=='multi') return false;
    if(state.filter==='solo' && game.mode!=='solo') return false;
    const query=state.query.trim().toLowerCase();
    return !query || `${game.title} ${game.description||''} ${game.owner||''}`.toLowerCase().includes(query);
  });
}
function renderGames() {
  const games=visibleGames(state.games);
  $('#gameGrid').innerHTML=games.length?games.map(gameCard).join(''):'<div class="loading-state">Ничего не найдено. Попробуй другой запрос или опубликуй свою игру.</div>';
  const mine=state.games.filter(game=>(game.owner||'').toLowerCase()===state.owner.toLowerCase());
  state.myGames=mine;
  $('#myGameGrid').innerHTML=mine.length?mine.map(gameCard).join(''):'';
  $('#emptyLibrary').hidden=mine.length>0;
}
async function loadGames() {
  try { const data=await api('/api/games'); state.games=data.games||[]; renderGames(); }
  catch(error) { $('#gameGrid').innerHTML=`<div class="loading-state">Не удалось загрузить игры: ${escapeHtml(error.message)}</div>`; }
}
function setView(view) {
  $$('.view').forEach(section=>section.classList.toggle('active-view',section.id===`view-${view}`));
  $$('[data-view]').forEach(button=>button.classList.toggle('active',button.dataset.view===view));
  if(view==='library') renderGames();
  window.scrollTo({top:0,behavior:'smooth'});
}
function setOwner(value) {
  state.owner=(value||'Игрок').trim().slice(0,24)||'Игрок';
  $('#playerName').value=state.owner; $('#uploadOwner').value=state.owner;
  localStorage.setItem('boblox-name',state.owner); renderGames();
}
function openUpload() {
  $('#uploadForm').reset(); $('#uploadOwner').value=state.owner; $('#fileLabel').textContent='Выбрать HTML или ZIP';
  $('#uploadError').hidden=true; $('#uploadProgress').hidden=true; $('#uploadSubmit').disabled=false;
  $('#uploadDialog').showModal();
}
function closeUpload() { if($('#uploadDialog').open) $('#uploadDialog').close(); }
function setPickedFile(file) {
  if(!file) return;
  $('#fileLabel').textContent=`${file.name} · ${(file.size/1024/1024).toFixed(1)} МБ`;
  const title=$('#uploadTitle'); if(!title.value) title.value=file.name.replace(/\.(html?|zip)$/i,'').replace(/[-_]+/g,' ');
}
function uploadWithProgress(formData) {
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest(); xhr.open('POST','/api/games'); xhr.responseType='json';
    xhr.upload.addEventListener('progress',event=>{const bar=$('#uploadProgress span'); if(event.lengthComputable) bar.style.width=`${Math.max(8,Math.round(event.loaded/event.total*100))}%`;});
    xhr.onload=()=>{const result=xhr.response||{}; if(xhr.status>=200&&xhr.status<300) resolve(result); else reject(new Error(result.error||`HTTP ${xhr.status}`));};
    xhr.onerror=()=>reject(new Error('Сеть прервалась во время загрузки.'));
    xhr.send(formData);
  });
}
async function submitUpload(event) {
  event.preventDefault(); $('#uploadError').hidden=true;
  const file=$('#gameFile').files[0]; if(!file){$('#uploadError').textContent='Выбери HTML или ZIP-файл.';$('#uploadError').hidden=false;return;}
  const data=new FormData($('#uploadForm')); data.set('owner',state.owner);
  $('#uploadProgress').hidden=false; $('#uploadSubmit').disabled=true;
  try {
    const result=await uploadWithProgress(data); closeUpload(); await loadGames(); toast('Игра опубликована в каталоге.');
    if(result.game) setTimeout(()=>launchGame(result.game.id),250);
  } catch(error) { $('#uploadError').textContent=error.message; $('#uploadError').hidden=false; }
  finally { $('#uploadProgress').hidden=true; $('#uploadSubmit').disabled=false; }
}
async function createRoom(gameId) {
  const result=await api('/api/rooms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({gameId,name:state.owner})});
  return result;
}
async function shareGame(gameId) {
  try { const game=state.games.find(item=>item.id===gameId)||(await api(`/api/games/${encodeURIComponent(gameId)}`)).game; const result=game.mode==='multi'?await createRoom(gameId):{url:`/play/${encodeURIComponent(gameId)}`}; const link=new URL(result.url,location.origin).href; await copyText(link); toast(game.mode==='multi'?'Ссылка на комнату скопирована — отправь её друзьям.':'Ссылка на игру скопирована.'); }
  catch(error) { toast(error.message); }
}
async function copyText(text) {
  if(navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  const area=document.createElement('textarea'); area.value=text; area.style.position='fixed';area.style.opacity='0';document.body.append(area);area.select();document.execCommand('copy');area.remove();
}
function routePlay(gameId,roomId='') {
  const url=new URL(`/play/${encodeURIComponent(gameId)}`,location.origin); if(roomId) url.searchParams.set('room',roomId);
  history.pushState({play:true},'',url.pathname+url.search); launchGame(gameId,roomId);
}
async function launchGame(gameId,roomId='') {
  const game=state.games.find(item=>item.id===gameId) || (await api(`/api/games/${encodeURIComponent(gameId)}`).catch(()=>null))?.game;
  if(!game){toast('Игра не найдена.');return;}
  if(game.mode==='multi'&&!roomId){try{const created=await createRoom(game.id);roomId=created.room.id;history.pushState({play:true},'',`/play/${encodeURIComponent(game.id)}?room=${encodeURIComponent(roomId)}`);}catch(error){toast(error.message);return;}}
  state.currentGame=game; state.room=roomId||null;
  $$('.view').forEach(section=>section.classList.toggle('active-view',section.id==='view-play'));
  $$('.nav-link,.mobile-nav button').forEach(button=>button.classList.remove('active'));
  $('#playTitle').textContent=game.title;
  const badge=$('#roomBadge'); badge.hidden=!roomId; badge.textContent=roomId?`КОМНАТА ${roomId.toUpperCase()}`:'';
  $('#inviteButton').hidden=game.mode!=='multi';
  $('#multiplayerPanel').hidden=!roomId;
  $('#connectionLabel').textContent=roomId?'Подключаемся к комнате':'Одиночная игра';
  $('#playerCount').textContent=roomId?'Подключаемся…':'1 игрок';
  $('#roomStatus').textContent=roomId?'Подключаемся…':'Локальный запуск';
  $('#chatLog').innerHTML='';
  $('#playLoading').classList.remove('hidden');
  const frame=$('#gameFrame'); const url=new URL(`/g/${encodeURIComponent(game.id)}/index.html`,location.origin); if(roomId) url.searchParams.set('room',roomId);
  frame.src=url.pathname+url.search;
  frame.onload=()=>{ $('#playLoading').classList.add('hidden'); sendBridgeInit(); };
  setTimeout(()=>$('#playLoading').classList.add('hidden'),8000);
  closeSocket();
  if(roomId) connectRoom(roomId);
  window.scrollTo({top:0,behavior:'smooth'});
}
function connectRoom(roomId) {
  const url=new URL('/ws',location.href); url.protocol=location.protocol==='https:'?'wss:':'ws:'; url.searchParams.set('room',roomId); url.searchParams.set('name',state.owner);
  const socket=new WebSocket(url); state.socket=socket;
  socket.addEventListener('open',()=>{ $('#connectionLabel').textContent='Сетевая комната'; $('#roomStatus').textContent='Подключено'; sendBridgeInit(); });
  socket.addEventListener('message',event=>{let data;try{data=JSON.parse(event.data)}catch{return}
    if(data.type==='players'){ $('#playerCount').textContent=`${data.players.length} ${data.players.length===1?'игрок':'игрока'}`; $('#roomStatus').textContent=`${data.players.length} в комнате`; postToGame({kind:'players',players:data.players}); }
    if(data.type==='event') postToGame({kind:'event',event:data.event,player:data.player,payload:data.payload});
    if(data.type==='chat'){const line=document.createElement('div');line.className='chat-line';line.textContent=`${data.name}: ${data.text}`;$('#chatLog').append(line);$('#chatLog').scrollTop=$('#chatLog').scrollHeight;}
    if(data.type==='error') toast(data.error||'Комната недоступна.');
  });
  socket.addEventListener('close',()=>{ if(state.socket===socket){ $('#roomStatus').textContent='Связь закрыта'; if(state.currentGame&&state.room) $('#connectionLabel').textContent='Нет соединения'; } });
  socket.addEventListener('error',()=>{ $('#roomStatus').textContent='Нет связи с сервером'; });
}
function closeSocket(){if(state.socket){try{state.socket.close()}catch{}state.socket=null;}}
function postToGame(message){const frame=$('#gameFrame');if(frame?.contentWindow)frame.contentWindow.postMessage({boblox:'v1',...message},'*');}
function sendBridgeInit(){postToGame({kind:'init',player:state.owner,room:state.room});}
function sendGameEvent(event,payload){const socket=state.socket;if(!socket||socket.readyState!==WebSocket.OPEN)return;const safe=JSON.stringify({type:'event',event,payload});if(safe.length>8000){toast('Сообщение слишком большое.');return;}socket.send(safe);}
function onGameMessage(event){if(event.source!==$('#gameFrame').contentWindow||!event.data||event.data.boblox!=='v1')return;const data=event.data;if(data.kind==='ready')sendBridgeInit();if(data.kind==='send')sendGameEvent(String(data.event||'').slice(0,40),data.payload);if(data.kind==='chat'&&state.socket?.readyState===WebSocket.OPEN)state.socket.send(JSON.stringify({type:'chat',text:String(data.text||'').slice(0,200)}));}
function sendChat(){const input=$('#chatInput');const text=input.value.trim();if(!text)return;if(state.socket?.readyState!==WebSocket.OPEN){toast('Сначала подключись к комнате.');return;}state.socket.send(JSON.stringify({type:'chat',text}));input.value='';}
async function buildApk() {
  const game=state.currentGame;if(!game)return;
  $('#downloadApk').disabled=true;toast('Создаём APK… оставь страницу открытой.');
  try {
    const result=await api(`/api/games/${encodeURIComponent(game.id)}/apk`,{method:'POST'});
    const poll=async()=>{const job=await api(`/api/apk-builds/${encodeURIComponent(result.job.id)}`);if(job.status==='complete'){const a=document.createElement('a');a.href=`/api/apk-builds/${encodeURIComponent(job.id)}/download`;a.download=`${game.title.replace(/[^\p{L}\p{N}-]+/gu,'-')}.apk`;a.click();toast('APK готов к скачиванию.');$('#downloadApk').disabled=false;return;}if(job.status==='failed'){throw new Error(job.error||'Сборка APK завершилась ошибкой.');}setTimeout(poll,2500);};setTimeout(poll,1800);
  } catch(error) { toast(error.message); $('#downloadApk').disabled=false; }
}
function downloadAndroidProject() {
  const game=state.currentGame;if(!game)return;
  const a=document.createElement('a');a.href=`/api/games/${encodeURIComponent(game.id)}/android-export`;a.download=`${game.id}-android-project.zip`;a.click();toast('Готовим Android-проект для GitHub Actions.');
}
let previewUrl=null;
async function loadExample(){try{const response=await fetch('/samples/demo.html');$('#codeEditor').value=await response.text();$('#editorGameTitle').value='Boblox: Coin Dash';$('#editorGameMode').value='multi';runPreview();toast('Пример игры загружен.');}catch{toast('Не удалось загрузить пример.');}}
function runPreview(){const code=$('#codeEditor').value;if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=URL.createObjectURL(new Blob([code],{type:'text/html'}));const box=$('#editorPreview');box.innerHTML='<iframe title="Предпросмотр игры" sandbox="allow-scripts allow-forms allow-pointer-lock"></iframe>';const frame=$('iframe',box);frame.src=previewUrl;$('#editorStatus').textContent='Preview обновлён';}
async function publishEditor(){const html=$('#codeEditor').value.trim();if(!html){toast('Добавь HTML-код игры.');return;}const file=new File([html],`${$('#editorGameTitle').value||'my-game'}.html`,{type:'text/html'});const data=new FormData();data.set('game',file);data.set('title',$('#editorGameTitle').value||'Моя игра');data.set('owner',state.owner);data.set('mode',$('#editorGameMode').value);data.set('description','Создано в Boblox Studio.');$('#publishEditor').disabled=true;try{const result=await uploadWithProgress(data);await loadGames();toast('Игра опубликована!');routePlay(result.game.id);}catch(error){toast(error.message);}finally{$('#publishEditor').disabled=false;}}
function showRoute(){const match=location.pathname.match(/^\/play\/([a-z0-9-]+)/i);if(match){const room=new URLSearchParams(location.search).get('room')||'';launchGame(decodeURIComponent(match[1]),room);}else setView('discover');}
function bind(){
  $$('[data-view]').forEach(button=>button.addEventListener('click',()=>setView(button.dataset.view)));
  $$('[data-open-upload]').forEach(button=>button.addEventListener('click',openUpload));
  $('#closeUpload').addEventListener('click',closeUpload);$('#uploadForm').addEventListener('submit',submitUpload);$('#gameFile').addEventListener('change',event=>setPickedFile(event.target.files[0]));
  const drop=$('#dropZone');drop.addEventListener('dragover',event=>{event.preventDefault();drop.classList.add('dragover')});drop.addEventListener('dragleave',()=>drop.classList.remove('dragover'));drop.addEventListener('drop',event=>{event.preventDefault();drop.classList.remove('dragover');const file=event.dataTransfer.files[0];if(file){const transfer=new DataTransfer();transfer.items.add(file);$('#gameFile').files=transfer.files;setPickedFile(file);}});
  $('#playerName').addEventListener('change',event=>setOwner(event.target.value));$('#playerName').addEventListener('keydown',event=>{if(event.key==='Enter')event.target.blur();});
  $('#searchInput').addEventListener('input',event=>{state.query=event.target.value;renderGames()});$$('[data-filter]').forEach(button=>button.addEventListener('click',()=>{state.filter=button.dataset.filter;$$('[data-filter]').forEach(item=>item.classList.toggle('active',item===button));renderGames();}));
  document.addEventListener('click',event=>{const play=event.target.closest('[data-play]');const share=event.target.closest('[data-share]');if(play)launchGame(play.dataset.play);if(share)shareGame(share.dataset.share);});
  $('#exploreButton').addEventListener('click',()=>$('#catalogTop').scrollIntoView({behavior:'smooth'}));$('#loadExample').addEventListener('click',loadExample);$('#refreshPreview').addEventListener('click',runPreview);$('#previewButton').addEventListener('click',runPreview);$('#publishEditor').addEventListener('click',publishEditor);
  $('#backToCatalog').addEventListener('click',()=>{closeSocket();history.pushState({},'', '/');setView('discover');});$('#inviteButton').addEventListener('click',async()=>{if(!state.currentGame)return;try{const room=state.room?{id:state.room}:(await createRoom(state.currentGame.id)).room;const url=new URL(`/play/${encodeURIComponent(state.currentGame.id)}?room=${encodeURIComponent(room.id)}`,location.origin).href;await copyText(url);toast('Ссылка на комнату скопирована.');}catch(error){toast(error.message);}});
  $('#sendChat').addEventListener('click',sendChat);$('#chatInput').addEventListener('keydown',event=>{if(event.key==='Enter')sendChat();});$('#gameFrame').addEventListener('load',()=>$('#playLoading').classList.add('hidden'));window.addEventListener('message',onGameMessage);$('#downloadApk').addEventListener('click',buildApk);$('#androidProjectLink').addEventListener('click',downloadAndroidProject);
  window.addEventListener('popstate',showRoute);
  if('serviceWorker' in navigator)window.addEventListener('load',()=>navigator.serviceWorker.register('/sw.js').catch(()=>{}));
  let deferredInstall=null;window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();deferredInstall=event;$('#installButton').hidden=false;});$('#installButton').addEventListener('click',async()=>{if(!deferredInstall){toast('Открой меню браузера и выбери «Установить приложение».');return;}deferredInstall.prompt();await deferredInstall.userChoice;deferredInstall=null;$('#installButton').hidden=true;});
}
$('#playerName').value=state.owner;$('#uploadOwner').value=state.owner;bind();loadGames().then(showRoute);
