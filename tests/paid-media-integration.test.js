const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const {readFileSync} = require("node:fs");
const source = readFileSync(require.resolve("../app.js"),"utf8");
const mount = source.slice(source.indexOf("function mountPaidMediaWorkspace()"), source.indexOf("function renderBrandHero()"));
function harness(enabled=true, brandRows=[], excludedIds=[]) {
  const calls=[];let options;
  const context={paidMediaWorkspace:null,paidMediaAdmin:null,brands:brandRows,window:{LUMEN_PAID_MEDIA_CONFIG:{excludedBrandIds:excludedIds}},users:[],dataState:{paidMediaCapabilities:{canConfigure:false}},
    document:{getElementById:()=>({})},canOpenModule:()=>enabled,
    LumenPaidMediaWorkspace:{mount:(_container,config)=>{options=config;return {destroy(){}};}},
    debugInteraction:()=>{},getSupabaseConfig:()=>({url:"https://internal-project.example",anonKey:"public-key"}),
    supabaseClient:{auth:{getSession:async()=>({data:{session:{access_token:"qa-token"}}})},functions:{invoke:async(name,body)=>{calls.push({name,body});return {data:{ok:true}};}}},
    fetch:async(url,init)=>{calls.push({url,init});return new Response(new Uint8Array([137,80,78,71]),{headers:{"content-type":"image/png"}});},
    AbortSignal,Blob,Error,JSON};
  vm.runInNewContext(mount+"\nmountPaidMediaWorkspace();",context);
  return {calls,options};
}
test("real app media wrapper preserves original binary and defers cover kind to the ad",async()=>{
  const {calls,options}=harness();
  const result=await options.request("media",{platform:"meta",accountId:"a",adId:"d"});
  assert.deepEqual([...new Uint8Array(await result.blob.arrayBuffer())],[137,80,78,71]);
  assert.equal(result.blob.type,"image/png");assert.equal(result.kind,undefined);
  assert.equal(calls.length,1);assert.equal(calls[0].url,"https://internal-project.example/functions/v1/paid-media");
  assert.equal(calls[0].init.headers.authorization,"Bearer qa-token");
  assert.equal(JSON.parse(calls[0].init.body).action,"media");
});

test("former clients are excluded only from Paid Media without mutating legacy brands",()=>{
 const brands=[{id:"current"},{id:"former"}];
 assert.deepEqual(harness(true,brands,["former"]).options.brands.map(b=>b.id),["current"]);
 assert.deepEqual(brands.map(b=>b.id),["current","former"]);
});
test("Paid Media runtime flags are loaded before the app without editing the Supabase config",()=>{
  const html=readFileSync(require.resolve("../index.html"),"utf8");
  const flagsScript="./assets/lumen-paid-media-config.js?v=1";
  const flagsAt=html.indexOf(flagsScript), appAt=html.indexOf('./app.js?');
  assert.ok(flagsAt>0 && appAt>flagsAt);
  const scope={window:{}};
  vm.runInNewContext(readFileSync(require.resolve("../assets/lumen-paid-media-config.js"),"utf8"),scope);
  assert.equal(scope.window.LUMEN_PAID_MEDIA_CONFIG.enabled,false);
  assert.equal(scope.window.LUMEN_PAID_MEDIA_CONFIG.excludedBrandIds.length,0);
  assert.equal(scope.window.LUMEN_SUPABASE_CONFIG,undefined);
  assert.match(source,/const ENABLE_PAID_MEDIA = window\.LUMEN_PAID_MEDIA_CONFIG\?\.enabled === true/);
});
test("summary uses existing authenticated client; a disabled module never mounts",async()=>{
  const {calls,options}=harness();await options.request("summary",{brandId:"brand"});
  assert.equal(calls.length,1);assert.equal(calls[0].name,"paid-media");
  assert.equal(calls[0].body.body.action,"summary");
  assert.equal(harness(false).options,undefined);
});
