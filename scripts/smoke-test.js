const assert = require('node:assert/strict');
const JSZip = require('jszip');
const WebSocket = require('ws');

const base = process.env.SMOKE_BASE || 'http://127.0.0.1:3000';
async function request(path, options) {
  const response=await fetch(`${base}${path}`,options);
  const content=await response.text();
  let json=null;try{json=JSON.parse(content)}catch{}
  return {response,content,json};
}
function waitMessage(socket,predicate,timeout=5000){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('WebSocket message timed out')),timeout);const listener=raw=>{let data;try{data=JSON.parse(raw.toString())}catch{return}if(predicate(data)){clearTimeout(timer);socket.off('message',listener);resolve(data)}};socket.on('message',listener);});}
function connect(url){return new Promise((resolve,reject)=>{const socket=new WebSocket(url);const timer=setTimeout(()=>reject(new Error('WebSocket connection timed out')),5000);socket.once('open',()=>{clearTimeout(timer);resolve(socket)});socket.once('error',error=>{clearTimeout(timer);reject(error)});});}

(async()=>{
  const health=await request('/health');assert.equal(health.response.status,200);assert.equal(health.json.ok,true);console.log('PASS /health');
  const list=await request('/api/games');assert.equal(list.response.status,200);assert.ok(list.json.games.some(game=>game.id==='sample-coindash'));console.log('PASS seeded catalog');
  const sample=await request('/g/sample-coindash/index.html');assert.equal(sample.response.status,200);assert.ok(sample.content.includes('/boblox-runtime.js'));assert.match(sample.response.headers.get('content-security-policy')||'',/frame-ancestors/);console.log('PASS sandboxed game delivery with bridge injection');

  const form=new FormData();form.set('title','Smoke Solo');form.set('owner','Tester');form.set('mode','solo');form.set('game',new Blob(['<!doctype html><html><head><title>Smoke</title></head><body>Single test</body></html>'],{type:'text/html'}),'smoke.html');
  const uploaded=await request('/api/games',{method:'POST',body:form});assert.equal(uploaded.response.status,201,uploaded.content);const solo=uploaded.json.game;assert.equal(solo.mode,'solo');
  const soloFile=await request(`/g/${solo.id}/index.html`);assert.equal(soloFile.response.status,200);assert.ok(soloFile.content.includes('Single test'));assert.ok(soloFile.content.includes('/boblox-runtime.js'));console.log('PASS HTML upload, catalog metadata, and game serving');

  const zip=new JSZip();zip.file('index.html','<!doctype html><body>Zip works</body>');zip.file('assets/sample.txt','test');const zipBlob=await zip.generateAsync({type:'nodebuffer'});const zipForm=new FormData();zipForm.set('title','Smoke ZIP');zipForm.set('owner','Tester');zipForm.set('mode','solo');zipForm.set('game',new Blob([zipBlob],{type:'application/zip'}),'bundle.zip');const zipUpload=await request('/api/games',{method:'POST',body:zipForm});assert.equal(zipUpload.response.status,201,zipUpload.content);const zipGame=zipUpload.json.game;const zipPage=await request(`/g/${zipGame.id}/index.html`);assert.equal(zipPage.response.status,200);assert.ok(zipPage.content.includes('Zip works'));console.log('PASS safe ZIP upload and root index resolution');

  const badZip=new JSZip();badZip.file('index.html','ok');badZip.file('../escape.txt','nope');const badBuffer=await badZip.generateAsync({type:'nodebuffer'});const badForm=new FormData();badForm.set('title','Unsafe ZIP');badForm.set('owner','Tester');badForm.set('mode','solo');badForm.set('game',new Blob([badBuffer],{type:'application/zip'}),'bad.zip');const bad=await request('/api/games',{method:'POST',body:badForm});assert.equal(bad.response.status,400);assert.match(bad.json.error,/путь|relative path/i);console.log('PASS ZIP path traversal rejection');

  const multiForm=new FormData();multiForm.set('title','Smoke Multi');multiForm.set('owner','Tester');multiForm.set('mode','multi');multiForm.set('game',new Blob(['<!doctype html><body>Multi</body>'],{type:'text/html'}),'multi.html');const multiUpload=await request('/api/games',{method:'POST',body:multiForm});assert.equal(multiUpload.response.status,201,multiUpload.content);const multi=multiUpload.json.game;
  const created=await request('/api/rooms',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({gameId:multi.id,name:'Host'})});assert.equal(created.response.status,201,created.content);const room=created.json.room;
  const wsUrl=`${base.replace(/^http/,'ws')}/ws?room=${room.id}&name=Host`;const one=await connect(wsUrl);const joinedOne=waitMessage(one,data=>data.type==='joined');one.send(JSON.stringify({type:'chat',text:'hello'}));
  const playerUpdate=waitMessage(one,data=>data.type==='players'&&data.players.length===2);const two=await connect(`${base.replace(/^http/,'ws')}/ws?room=${room.id}&name=Guest`);await joinedOne;await playerUpdate;
  const chat=waitMessage(two,data=>data.type==='chat'&&data.text==='from-host');one.send(JSON.stringify({type:'chat',text:'from-host'}));await chat;
  const event=waitMessage(two,data=>data.type==='event'&&data.event==='score');one.send(JSON.stringify({type:'event',event:'score',payload:{value:42}}));const received=await event;assert.equal(received.payload.value,42);assert.equal(received.player.name,'Host');one.close();two.close();console.log('PASS multiplayer WebSocket presence, chat, and game event relay');

  const exported=await fetch(`${base}/api/games/${solo.id}/android-export`);assert.equal(exported.status,200);const androidZip=await JSZip.loadAsync(Buffer.from(await exported.arrayBuffer()));assert.ok(androidZip.file('app/src/main/AndroidManifest.xml'));assert.ok(androidZip.file('app/src/main/assets/www/index.html'));assert.ok(androidZip.file('.github/workflows/build-apk.yml'));console.log('PASS Android project ZIP and Actions workflow export');

  const routes=await request('/manus-routes.json');assert.equal(routes.response.status,200);assert.deepEqual(routes.json.routes.map(route=>route.path),['/','/play/:id','/about.html']);const about=await request('/about.html');assert.equal(about.response.status,200);assert.match(about.content,/Boblox Bridge/);console.log('PASS Webdev route manifest and About page');
  console.log('ALL SMOKE TESTS PASSED');
  process.exit(0);
})().catch(error=>{console.error('SMOKE TEST FAILED:',error);process.exit(1);});
