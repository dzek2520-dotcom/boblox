const fs = require('node:fs/promises');
const path = require('node:path');
const JSZip = require('jszip');

const TEMPLATE_ROOT = path.join(__dirname, '..', 'android-template');
function packageId(game) {
  const safe = String(game.id || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18) || 'game';
  return `com.boblox.game.g${safe}`;
}
function xmlEscape(value='') {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function placeholders(game) {
  const title = xmlEscape(game.title || 'Boblox Game').slice(0, 80);
  return { '__APP_ID__': packageId(game), '__APP_NAME__': title, '__GAME_TITLE__': title };
}
async function walk(directory, relative='') {
  const result=[];
  for(const entry of await fs.readdir(directory,{withFileTypes:true})) {
    const rel=path.posix.join(relative,entry.name); const abs=path.join(directory,entry.name);
    if(entry.isDirectory()) result.push(...await walk(abs,rel)); else if(entry.isFile()) result.push({abs,rel});
  }
  return result;
}
function render(content,map) { let output=content; for(const [key,value] of Object.entries(map)) output=output.split(key).join(value); return output; }

async function writeAndroidProject(projectDir, gameDir, game) {
  const map=placeholders(game);
  for(const item of await walk(TEMPLATE_ROOT)) {
    const target=path.join(projectDir,item.rel); await fs.mkdir(path.dirname(target),{recursive:true});
    const raw=await fs.readFile(item.abs);
    if(item.rel.endsWith('.png')||item.rel.endsWith('.jar')) await fs.writeFile(target,raw);
    else await fs.writeFile(target,render(raw.toString('utf8'),map));
  }
  const assets=path.join(projectDir,'app','src','main','assets','www');
  await fs.mkdir(assets,{recursive:true});
  for(const item of await walk(gameDir)) { const target=path.join(assets,...item.rel.split('/')); await fs.mkdir(path.dirname(target),{recursive:true}); await fs.copyFile(item.abs,target); }
  return packageId(game);
}

async function createAndroidProjectZip(gameDir, game) {
  const zip=new JSZip(); const map=placeholders(game);
  for(const item of await walk(TEMPLATE_ROOT)) {
    const raw=await fs.readFile(item.abs);
    const content=(item.rel.endsWith('.png')||item.rel.endsWith('.jar'))?raw:render(raw.toString('utf8'),map);
    zip.file(item.rel,content);
  }
  for(const item of await walk(gameDir)) zip.file(path.posix.join('app/src/main/assets/www',item.rel),await fs.readFile(item.abs));
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:6}});
}
module.exports={writeAndroidProject,createAndroidProjectZip,packageId};
