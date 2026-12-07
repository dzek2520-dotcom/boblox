const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { WebSocketServer, WebSocket } = require('ws');
const { prepareGameUpload } = require('./lib/upload');
const { writeAndroidProject, createAndroidProjectZip } = require('./lib/android-project');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '.data'));
const GAMES_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(DATA_DIR, 'games'));
const APK_DIR = path.join(DATA_DIR, 'apks');
const APK_WORK_DIR = path.join(DATA_DIR, 'apk-work');
const DB_FILE = path.join(DATA_DIR, 'games.json');
const APK_BUILDER_ENABLED = process.env.APK_BUILDER_ENABLED === 'true';
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_ROOMS = 2000;
const MAX_ROOM_CLIENTS = 12;
const MAX_APK_JOBS = 1;
const ROOM_TTL_MS = 30 * 60 * 1000;

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 9000, perMessageDeflate: false });
const rooms = new Map();
const apkJobs = new Map();
let games = [];
let dbWrite = Promise.resolve();

const roomJanitor = setInterval(() => {
  const cutoff = Date.now() - ROOM_TTL_MS;
  for (const [id, room] of rooms) {
    if (room.clients.size === 0 && room.createdAt < cutoff) rooms.delete(id);
  }
}, 5 * 60 * 1000);
roomJanitor.unref();

function cleanText(value, max, fallback='') { return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0,max) || fallback; }
function gameDir(id) { if(!/^[a-z0-9-]{6,48}$/.test(id)) throw new Error('Некорректный идентификатор игры.'); return path.join(GAMES_DIR,id); }
function roomId() { return crypto.randomBytes(4).toString('hex'); }
function safeGameView(game) { const {id,title,description,owner,mode,accent,createdAt}=game; return {id,title,description,owner,mode,accent,createdAt}; }
function findGame(id) { return games.find(game=>game.id===id); }
function makeAccent(id) { const colors=['#a8d0ff','#b9ecdc','#ffd99e','#d6c9ff','#ffbec4','#b7e5f5','#ffd8a9','#c6e2bc']; const number=parseInt(id.slice(-2),36)||0; return colors[number%colors.length]; }
async function persistGames() {
  dbWrite=dbWrite.then(async()=>{
    const temp=`${DB_FILE}.${process.pid}.tmp`;
    await fsp.writeFile(temp,JSON.stringify(games,null,2),{mode:0o600});
    await fsp.rename(temp,DB_FILE);
  });
  return dbWrite;
}
async function initialize() {
  await Promise.all([fsp.mkdir(GAMES_DIR,{recursive:true}),fsp.mkdir(APK_DIR,{recursive:true}),fsp.mkdir(APK_WORK_DIR,{recursive:true})]);
  try { const parsed=JSON.parse(await fsp.readFile(DB_FILE,'utf8')); if(Array.isArray(parsed)) games=parsed.filter(item=>item&&/^[a-z0-9-]{6,48}$/.test(item.id)); }
  catch(error) { if(error.code!=='ENOENT') console.error('Game metadata could not be loaded:',error.message); }
  if(!games.some(game=>game.id==='sample-coindash')) {
    const sampleId='sample-coindash'; const target=gameDir(sampleId); await fsp.mkdir(target,{recursive:true});
    await fsp.copyFile(path.join(__dirname,'public','samples','demo.html'),path.join(target,'index.html'));
    games.unshift({id:sampleId,title:'Coin Dash',description:'Собирай монеты, делись счётом и играй вместе.',owner:'Boblox Studio',mode:'multi',accent:'#b9e8dd',createdAt:new Date().toISOString(),source:'sample'});
    await persistGames();
  }
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req,res,next)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  next();
});
app.use(express.json({limit:'24kb'}));
app.use(express.urlencoded({extended:false,limit:'24kb'}));
app.use('/api',rateLimit({windowMs:60_000,limit:100,standardHeaders:true,legacyHeaders:false}));
app.use(express.static(path.join(__dirname,'public'),{index:'index.html',maxAge:process.env.NODE_ENV==='production'?'1h':0,etag:true}));

const upload = multer({storage:multer.memoryStorage(),limits:{fileSize:MAX_UPLOAD_BYTES,files:1,fields:8,fieldSize:250_000}});
const uploadLimiter = rateLimit({windowMs:60*60_000,limit:12,standardHeaders:true,legacyHeaders:false,message:{error:'Слишком много загрузок. Попробуй позже.'}});
const apkLimiter = rateLimit({windowMs:60*60_000,limit:5,standardHeaders:true,legacyHeaders:false,message:{error:'Слишком много APK-сборок. Попробуй позже.'}});
app.get('/health',(req,res)=>res.status(200).json({ok:true,service:'boblox-hub',time:new Date().toISOString(),apkBuilder:APK_BUILDER_ENABLED}));
app.get('/api/games',(req,res)=>res.json({games:games.map(safeGameView)}));
app.get('/api/games/:id',(req,res)=>{const game=findGame(req.params.id);if(!game)return res.status(404).json({error:'Игра не найдена.'});res.json({game:safeGameView(game)});});
app.post('/api/games',uploadLimiter,upload.single('game'),async(req,res)=>{
  let destination;
  try {
    if(!req.file) return res.status(400).json({error:'Добавь HTML или ZIP-файл.'});
    const original=String(req.file.originalname||'').toLowerCase();
    if(!/\.(html?|zip)$/.test(original)) return res.status(415).json({error:'Разрешены только HTML или ZIP.'});
    const title=cleanText(req.body.title,60);
    if(!title)return res.status(400).json({error:'Укажи название игры.'});
    const mode=req.body.mode==='multi'?'multi':'solo';
    const id=crypto.randomBytes(12).toString('hex');
    destination=gameDir(id);
    await prepareGameUpload(req.file,destination);
    const record={id,title,description:cleanText(req.body.description,220,'HTML-игра сообщества Boblox.'),owner:cleanText(req.body.owner,24,'Игрок'),mode,accent:makeAccent(id),createdAt:new Date().toISOString(),source:'upload'};
    games.unshift(record);
    try { await persistGames(); } catch(error) { games=games.filter(game=>game.id!==id); throw error; }
    res.status(201).json({game:safeGameView(record)});
  } catch(error) {
    console.error('Game upload failed:', error.message);
    if(destination) await fsp.rm(destination,{recursive:true,force:true}).catch(()=>{});
    const clientError=/ZIP|HTML|файл|путь|лимит|символ|формат|index\.html|слишком много|invalid relative path/i.test(error.message);
    res.status(clientError?400:500).json({error:clientError?error.message:'Не удалось сохранить игру. Проверь постоянный диск сервера.'});
  }
});

app.post('/api/rooms',async(req,res)=>{
  const game=findGame(cleanText(req.body.gameId,48));
  if(!game)return res.status(404).json({error:'Игра не найдена.'});
  if(game.mode!=='multi')return res.status(400).json({error:'Эта игра опубликована как одиночная.'});
  if(rooms.size>=MAX_ROOMS)return res.status(503).json({error:'Слишком много активных комнат. Попробуй позже.'});
  const id=roomId(); const room={id,gameId:game.id,createdAt:Date.now(),clients:new Map()}; rooms.set(id,room);
  res.status(201).json({room:{id,gameId:game.id},url:`/play/${encodeURIComponent(game.id)}?room=${encodeURIComponent(id)}`});
});

function injectRuntime(html) {
  const script='<script src="/boblox-runtime.js"></script>';
  if(/<head(?:\s[^>]*)?>/i.test(html)) return html.replace(/<head(?:\s[^>]*)?>/i,match=>match+script);
  if(/<html(?:\s[^>]*)?>/i.test(html)) return html.replace(/<html(?:\s[^>]*)?>/i,match=>match+'<head>'+script+'</head>');
  return script+html;
}
app.get('/g/:id/*',async(req,res)=>{
  try {
    const game=findGame(req.params.id); if(!game)return res.status(404).send('Игра не найдена.');
    const raw=decodeURIComponent(req.params[0]||'index.html').replace(/\\/g,'/');
    if(raw.includes('\0')||raw.split('/').some(part=>part==='..'))return res.status(400).send('Некорректный путь.');
    const root=gameDir(game.id); const file=path.resolve(root,...raw.split('/').filter(Boolean));
    if(!file.startsWith(root+path.sep))return res.status(400).send('Некорректный путь.');
    const stat=await fsp.stat(file); if(!stat.isFile())return res.status(404).send('Файл не найден.');
    if(path.extname(file).toLowerCase()==='.html'||path.extname(file).toLowerCase()==='.htm') {
      const html=await fsp.readFile(file,'utf8');
      res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Cache-Control','no-store');
      res.setHeader('Content-Security-Policy',"default-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self' https: wss:; frame-ancestors 'self'");
      return res.send(injectRuntime(html));
    }
    res.setHeader('Cache-Control','public, max-age=300');
    return res.sendFile(file);
  } catch(error) { if(error.code==='ENOENT'||error.code==='ENOTDIR')return res.status(404).send('Файл не найден.'); console.error('Game file error:',error.message);return res.status(500).send('Ошибка чтения игры.'); }
});

app.get('/play/:id',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));

function publicRoomPlayers(room) { return [...room.clients.values()].map(client=>({id:client.id,name:client.name})); }
function sendJson(socket,data) { if(socket.readyState===WebSocket.OPEN)socket.send(JSON.stringify(data)); }
function broadcastRoom(room,data,exceptId=null) { for(const client of room.clients.values()) if(client.id!==exceptId)sendJson(client.socket,data); }
function removeClient(socket) {
  const room=socket.room; if(!room)return;
  room.clients.delete(socket.clientId); socket.room=null;
  if(room.clients.size===0)rooms.delete(room.id); else broadcastRoom(room,{type:'players',players:publicRoomPlayers(room)});
}
function safeJson(buffer) { try { return JSON.parse(buffer.toString()); } catch { return null; } }
function allowWebsocketOrigin(req) {
  const origin=req.headers.origin; if(!origin)return true;
  try { const parsed=new URL(origin); return parsed.host===req.headers.host && ['http:','https:'].includes(parsed.protocol); } catch { return false; }
}
server.on('upgrade',(req,socket,head)=>{
  let url;
  try { url=new URL(req.url,'http://localhost'); } catch { socket.destroy();return; }
  if(url.pathname!=='/ws'||!allowWebsocketOrigin(req)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');socket.destroy();return; }
  const id=url.searchParams.get('room'); const room=rooms.get(id);
  if(!room||room.clients.size>=MAX_ROOM_CLIENTS) { socket.write('HTTP/1.1 404 Not Found\r\n\r\n');socket.destroy();return; }
  wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req,room,url));
});
wss.on('connection',(socket,req,room,url)=>{
  const clientId=crypto.randomBytes(8).toString('hex');
  const client={id:clientId,name:cleanText(url.searchParams.get('name'),24,'Игрок'),socket};
  socket.room=room;socket.clientId=clientId;room.clients.set(clientId,client);
  sendJson(socket,{type:'joined',room:room.id,gameId:room.gameId,players:publicRoomPlayers(room)});
  broadcastRoom(room,{type:'players',players:publicRoomPlayers(room)},clientId);
  let windowStart=Date.now(),messagesInWindow=0;
  socket.on('message',data=>{
    const now=Date.now();if(now-windowStart>1000){windowStart=now;messagesInWindow=0;}if(++messagesInWindow>30){sendJson(socket,{type:'error',error:'Слишком частые сообщения.'});return;}
    const message=safeJson(data);if(!message||typeof message.type!=='string')return;
    if(message.type==='event') {
      const event=cleanText(message.event,40);if(!/^[a-zA-Z0-9_.:-]+$/.test(event))return;
      let payload;try{payload=JSON.parse(JSON.stringify(message.payload??null));}catch{return;}
      const encoded=JSON.stringify(payload);if(encoded.length>7500)return;
      broadcastRoom(room,{type:'event',event,payload,player:{id:client.id,name:client.name}},clientId);
    }
    if(message.type==='chat') {
      const text=cleanText(message.text,200);if(text)broadcastRoom(room,{type:'chat',name:client.name,text,at:Date.now()});
    }
  });
  socket.on('close',()=>removeClient(socket));socket.on('error',()=>removeClient(socket));
});

function updateJob(id,patch) { const job=apkJobs.get(id); if(job)Object.assign(job,patch); }
function runGradle(projectDir,jobId) {
  return new Promise((resolve,reject)=>{
    const gradle=process.env.GRADLE_BIN||'gradle';
    const child=spawn(gradle,['--no-daemon','--stacktrace','assembleDebug'],{cwd:projectDir,env:{...process.env,GRADLE_USER_HOME:path.join(DATA_DIR,'.gradle'),ANDROID_SDK_ROOT:process.env.ANDROID_SDK_ROOT||process.env.ANDROID_HOME||'/opt/android-sdk'},stdio:['ignore','pipe','pipe']});
    let output='';const append=data=>{output=(output+data.toString()).slice(-14000);};child.stdout.on('data',append);child.stderr.on('data',append);
    const timer=setTimeout(()=>{child.kill('SIGTERM');reject(new Error('Сборка превысила лимит времени.'));},8*60*1000);
    child.on('error',error=>{clearTimeout(timer);reject(error);});
    child.on('close',code=>{clearTimeout(timer);if(code===0)resolve(output);else reject(new Error(output||`Gradle завершился с кодом ${code}`));});
    updateJob(jobId,{status:'building',startedAt:new Date().toISOString()});
  });
}
async function startApkBuild(game) {
  if(!APK_BUILDER_ENABLED)throw new Error('Сборщик APK не включён в этом окружении. На Render используйте образ с Android SDK.');
  if(!process.env.ANDROID_SDK_ROOT&&!process.env.ANDROID_HOME)throw new Error('Android SDK не найден. Перезапусти сервис с официальной Docker-сборкой Boblox.');
  if([...apkJobs.values()].filter(job=>['queued','building'].includes(job.status)).length>=MAX_APK_JOBS)throw new Error('Сейчас уже собираются два APK. Попробуй позже.');
  const id=crypto.randomBytes(10).toString('hex');const work=path.join(APK_WORK_DIR,id);const project=path.join(work,'android');
  const job={id,gameId:game.id,status:'queued',createdAt:new Date().toISOString(),error:null};apkJobs.set(id,job);
  setImmediate(async()=>{
    try {
      await fsp.rm(work,{recursive:true,force:true});await fsp.mkdir(project,{recursive:true});
      await writeAndroidProject(project,gameDir(game.id),game);
      const output=await runGradle(project,id);
      const source=path.join(project,'app','build','outputs','apk','debug','app-debug.apk');
      const dest=path.join(APK_DIR,`${id}.apk`);await fsp.copyFile(source,dest);
      updateJob(id,{status:'complete',completedAt:new Date().toISOString(),size:(await fsp.stat(dest)).size,download:`/api/apk-builds/${id}/download`,buildLog:output.slice(-3000)});
    } catch(error) {
      const message=String(error.message||'APK build failed');console.error(`APK build ${id} failed:`,message.slice(-3000));
      updateJob(id,{status:'failed',completedAt:new Date().toISOString(),error:message.slice(-1200)});
    } finally { await fsp.rm(work,{recursive:true,force:true}).catch(()=>{}); }
  });
  return job;
}
app.post('/api/games/:id/apk',apkLimiter,async(req,res)=>{
  const game=findGame(req.params.id);if(!game)return res.status(404).json({error:'Игра не найдена.'});
  try { const job=await startApkBuild(game);res.status(202).json({job:{id:job.id,status:job.status}}); }
  catch(error) { res.status(503).json({error:error.message}); }
});
app.get('/api/apk-builds/:id',(req,res)=>{const job=apkJobs.get(req.params.id);if(!job)return res.status(404).json({error:'Сборка не найдена. Сборки хранятся только в памяти процесса.'});const {id,gameId,status,error,size,createdAt,completedAt}=job;res.json({id,gameId,status,error,size,createdAt,completedAt});});
app.get('/api/apk-builds/:id/download',(req,res)=>{const job=apkJobs.get(req.params.id);if(!job||job.status!=='complete')return res.status(404).json({error:'Готовый APK не найден.'});const file=path.join(APK_DIR,`${job.id}.apk`);return res.download(file,`${job.gameId}.apk`,error=>{if(error&&!res.headersSent)res.status(404).end();});});
app.get('/api/games/:id/android-export',async(req,res)=>{
  const game=findGame(req.params.id);if(!game)return res.status(404).json({error:'Игра не найдена.'});
  try {const buffer=await createAndroidProjectZip(gameDir(game.id),game);res.setHeader('Content-Type','application/zip');res.setHeader('Content-Disposition',`attachment; filename="${game.id}-android-project.zip"`);res.setHeader('Content-Length',buffer.length);res.end(buffer);}
  catch(error){console.error('Android export failed:',error.message);res.status(500).json({error:'Не удалось подготовить Android-проект.'});}
});
app.use((req,res)=>{if(req.path.startsWith('/api/'))return res.status(404).json({error:'API-маршрут не найден.'});if(req.path==='/ws')return res.status(426).send('WebSocket upgrade required');res.status(404).send('Страница не найдена.');});
app.use((error,req,res,next)=>{if(error instanceof multer.MulterError){const message=error.code==='LIMIT_FILE_SIZE'?'Файл больше 25 МБ.':'Ошибка загрузки файла.';return res.status(413).json({error:message});}console.error('Request error:',error.message);if(res.headersSent)return next(error);res.status(500).json({error:'Внутренняя ошибка сервера.'});});

initialize().then(()=>{
  server.listen(PORT,'0.0.0.0',()=>console.log(`Boblox Hub listening on 0.0.0.0:${PORT}; data=${DATA_DIR}; APK=${APK_BUILDER_ENABLED}`));
}).catch(error=>{console.error('Startup failed:',error);process.exit(1);});
