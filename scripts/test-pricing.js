'use strict';
// Local Electron exercise with static release fixtures and no external requests.
const {app, BrowserWindow} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {setTimeout: delay} = require('node:timers/promises');
const root = path.join(__dirname,'..','webapp');
const out = path.join(__dirname,'..','dist','pricing-preview');
fs.mkdirSync(out,{recursive:true});
app.setPath('userData',out);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

async function exercise(width, offline = false) {
  const win = new BrowserWindow({show:false, width, height:1050, useContentSize:true,
    webPreferences:{offscreen:true,sandbox:true,backgroundThrottling:false,partition:'pricing-test'}});
  try {
    win.webContents.session.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},
      (_,done)=>done({cancel:true}));
    const evaluate = js => win.webContents.executeJavaScript(js);
    const html = fs.readFileSync(path.join(root,'index.html'),'utf8')
      .replace('<script src="script.js" defer></script>','')
      .replace('<link rel="stylesheet" href="style.css" />','<style>'+fs.readFileSync(path.join(root,'style.css'),'utf8')+'</style>');
    const page = path.join(out,'preview.html');
    fs.writeFileSync(page,html);
    await win.loadFile(page);
    const repo='https://github.com/siddhantraj756-ui/interview-helper/releases/download/v1/';
    const assets=['setup.exe','mac-arm64.dmg','mac-x64.dmg','desktop.deb','desktop.AppImage','latest.yml'].map(name=>({
      name,size:100,browser_download_url:repo+name
    }));
    if (width === 1280) await evaluate("Object.defineProperty(navigator,'userAgent',{value:'Macintosh'});Object.defineProperty(navigator,'platform',{value:'MacIntel'});true");
    await evaluate('window.fetch=async()=>({ok:'+!offline+',json:async()=>('+JSON.stringify({tag_name:'v1',assets})+')}); true');
    await evaluate(fs.readFileSync(path.join(root,'script.js'),'utf8'));
    await delay(150);
    if (offline) {
      assert.ok(await evaluate('!document.querySelector("#dl-error").classList.contains("hidden") && document.querySelector("#dl-error a").href.endsWith("/releases/latest")'));
      return;
    }
    if (width === 1280) assert.equal(await evaluate('document.querySelector("#hero-dl-label").textContent'),'View macOS downloads');
    const cards=await evaluate('Array.from(document.querySelectorAll("#pricing article")).map(el=>el.innerText)');
    assert.equal(cards.length,2);
    assert.match(cards[0],/₹0/);
    for (const term of ['₹1,000','180 minutes','60 days','500 answers']) assert.ok(cards[1].includes(term),term);
    assert.equal(await evaluate('document.querySelectorAll("#dl-grid .asset[download]").length'),5);
    assert.equal(await evaluate("document.querySelectorAll('#dl-grid a[href$=\\\".dmg\\\"]').length"),2);
    await evaluate('document.querySelector("#pricing").scrollIntoView({behavior:"instant"});true');
    await delay(900);
    assert.ok(await evaluate('Array.from(document.querySelectorAll("#pricing article, .purchase-guide, .plan-cta")).every(e=>e.getBoundingClientRect().left>=0 && e.getBoundingClientRect().right<=innerWidth+1 && e.scrollWidth<=e.clientWidth+1)'));
    await win.webContents.capturePage();
    await delay(350);
    const img=await win.webContents.capturePage();
    fs.writeFileSync(path.join(out,width+'.png'),img.resize({width}).toPNG());
    for(const link of ['.plan-cta','.plan-featured a','.purchase-guide a']) {
      const target=await evaluate('(()=>{const a=document.querySelector('+JSON.stringify(link)+');a.click();return document.querySelector(a.hash)?.id})()');
      assert.equal(target,link.includes('guide')?'faq':'download');
    }
    assert.ok(await evaluate('(()=>{const d=[...document.querySelectorAll("details")].find(d=>d.innerText.includes("receipt"));d.querySelector("summary").click();return d.open})()'));
  } finally {win.destroy();}
}

app.whenReady().then(async()=>{
  for (const width of [1280,390,320]) {await exercise(width);console.log('Pricing and downloads passed',width);}
  await exercise(390,true);
  console.log('Release service outage fallback passed');
  app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
