import {JSDOM} from "jsdom";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {test} from "node:test";
const html=readFileSync(new URL("../stats.html",import.meta.url),"utf8");
const script=readFileSync(new URL("../assets/admin.js",import.meta.url),"utf8");
const tick=()=>new Promise(r=>setTimeout(r,0));
async function fixture({count=52, releasesError=false}={}) {
 const dom=new JSDOM(html,{url:"https://test/stats.html#/channels",runScripts:"outside-only"});
 const w=dom.window, requests=[], $=id=>w.document.getElementById(id);
 w.QT_STATS_URL="https://api.test";
 w.matchMedia=()=>({matches:false,addEventListener(){}});
 w.scrollTo=()=>{};
 w.sessionStorage.setItem("swipelate-admin",JSON.stringify({token:"test-owner-token",expires_at:Date.now()+60000}));
 const devices=Array.from({length:count},(_,i)=>({id:`app-device-${String(i).padStart(5,"0")}`,nickname:`Laptop ${i}`,os:"windows",version:"0.1.43",at:Date.now(),mine:i===0}));
 let failSave=false;
 w.fetch=async(url,options={})=>{
  requests.push({url,options});
  let data={users:[],promos:[],redemptions:[],messages:[],logs:[],features:[],daily:[],visitors:[]};
  if(url.includes("/admin/devices?")) {
   const u=new URL(url), offset=Number(u.searchParams.get("offset"));
   const filtered=devices.filter(d=>d.nickname.includes(u.searchParams.get("q")||""));
   data={editable:true,has_more:offset+25<filtered.length,devices:filtered.slice(offset,offset+25)};
  }
  if(url.endsWith("/admin/releases")) data={editable:true,releases:releasesError?[]:[
   {tag:"v0.1.42",date:"2026-11-01",assets:[]},
   {tag:"v0.1.44-beta.2",date:"2026-12-02",prerelease:true,assets:[]},
   {tag:"v0.1.43",date:"2026-12-01",assets:[]}
  ],audit:[],...(releasesError?{error:"GitHub unavailable"}:{})};
  if(url.endsWith("/admin/device-release")) {
   if(options.method==="POST" && failSave) throw new Error("Network unavailable");
   data=options.method==="POST"?{ok:true}:{editable:true,devices:[]};
  }
  return {ok:true,status:200,json:async()=>data};
 };
 for(const file of ["theme-i18n.js","admin-i18n.js","admin.js"]) w.eval(readFileSync(new URL(`../assets/${file}`,import.meta.url),"utf8"));
 await tick(); await tick();
 return {dom,w,$,requests,failSave:value=>{failSave=value;}};
}
test("bulk selection spans pages/search, supports chips and submits one authenticated request",async()=>{
 const {dom,w,$,requests}=await fixture();
 try {
  assert.equal($("release-save").disabled,true);
  assert.equal($("release-tag").tagName,"SELECT");
  assert.deepEqual([...$("release-tag").options].map(o=>o.value),["stable","v0.1.44-beta.2","v0.1.43","v0.1.42"]);
  $("device-picker").querySelector("input").click();
  assert.equal($("device-picker-all").indeterminate,true);
  $("device-picker-all").click();
  assert.equal($("device-selected").children.length,25);
  assert.equal($("device-name-save").disabled,true);
  $("device-picker-next").click(); await tick(); await tick();
  $("device-picker-all").click();
  assert.equal($("device-selected").children.length,50);
  $("device-picker-search").value="Laptop 51";
  $("device-picker-search").dispatchEvent(new w.Event("input")); await tick(); await tick();
  $("device-picker-all").click();
  assert.equal($("device-selected").children.length,51);
  $("device-selected").firstChild.click();
  assert.equal($("device-selected").children.length,50);
  $("release-tag").value="v0.1.44-beta.2"; $("release-reason").value="Testing selected machines";
  w.SwipelateI18n.setLanguage("en"); await tick(); await tick();
  assert.equal($("release-tag").value,"v0.1.44-beta.2");
  assert.match($("device-selected-count").textContent,/50\/200 devices selected/);
  assert.equal($("release-reason").value,"Testing selected machines");
  $("device-release-form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  $("device-release-form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  await tick(); await tick();
  const saves=requests.filter(r=>r.options.method==="POST"&&r.url.endsWith("/admin/device-release"));
  assert.equal(saves.length,1);
  const body=JSON.parse(saves[0].options.body);
  assert.equal(body.device_ids.length,50);
  assert.ok(!body.device_ids.includes("app-device-00000"));
  assert.ok(body.device_ids.includes("app-device-00051"));
  assert.equal(saves[0].options.headers.authorization,"Bearer test-owner-token");
  assert.equal(requests.some(r=>r.url.endsWith("/admin/release-rollout")),false);
  assert.equal($("release-state").textContent,"Assignment saved for 50 devices.");
  w.SwipelateI18n.setLanguage("vi"); await tick(); await tick();
  assert.match($("device-selected-count").textContent,/Đã chọn 50/);
  $("device-selection-clear").click();
  assert.equal($("device-selected").children.length,0);
  assert.equal($("release-save").disabled,true);
 } finally {w.close();}
});
test("selection enforces 200 devices and page deselection only removes that page",async()=>{
 const {w,$}=await fixture({count:205});
 try {
  for(let page=0;page<8;page++) {
   $("device-picker-all").click();
   $("device-picker-next").click(); await tick(); await tick();
  }
  assert.equal($("device-selected").children.length,200);
  $("device-picker-all").click();
  assert.equal($("device-picker-all").checked,false);
  $("device-picker").querySelector("input").click();
  assert.equal($("device-picker").querySelector("input").checked,false);
  assert.equal($("device-selected").children.length,200);
  $("device-picker-prev").click(); await tick(); await tick();
  assert.equal($("device-picker-all").checked,true);
  $("device-picker-all").click();
  assert.equal($("device-selected").children.length,175);
 } finally {w.close();}
});
test("failed bulk save retains selection and request ID; manual IDs can be added",async()=>{
 const {w,$,requests,failSave}=await fixture();
 try {
  $("release-device").value="manual-device-12345678";
  $("device-add-form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  $("release-reason").value="Return to stable";
  failSave(true);
  $("device-release-form").dispatchEvent(new w.Event("submit",{cancelable:true})); await tick(); await tick();
  assert.equal($("device-selected").children.length,1);
  assert.match($("release-state").textContent,/Network unavailable/);
  failSave(false);
  $("device-release-form").dispatchEvent(new w.Event("submit",{cancelable:true})); await tick(); await tick();
  const saves=requests.filter(r=>r.options.method==="POST"&&r.url.endsWith("/admin/device-release"));
  assert.equal(saves.length,2);
  assert.equal(saves[0].options.body,saves[1].options.body);
  assert.deepEqual(JSON.parse(saves[1].options.body).device_ids,["manual-device-12345678"]);
  assert.equal(JSON.parse(saves[1].options.body).tag,"stable");
 } finally {w.close();}
});
test("release inventory errors explain retry while stable remains available",async()=>{
 const {w,$}=await fixture({releasesError:true});
 try {
  assert.equal($("release-tag").options.length,1);
  assert.equal($("release-tag").value,"stable");
  w.SwipelateI18n.setLanguage("en"); await tick(); await tick();
  assert.match($("release-options-state").textContent,/Could not load releases/);
 } finally {w.close();}
});
test("owner can select a visitor, assign a tag and clear to stable without rendering HTML from notes",async()=>{
 const dom=new JSDOM(html,{url:"https://test/stats.html",runScripts:"outside-only"});
 const w=dom.window, requests=[];
 try {
  w.QT_STATS_URL="https://api.test";
  w.sessionStorage.setItem("swipelate-admin",JSON.stringify({token:"test-owner-token",expires_at:Date.now()+60000}));
  w.fetch=async(url,options={})=>{
   requests.push({url,options});
   let data={users:[],promos:[],redemptions:[],messages:[],logs:[],features:[],daily:[],visitors:[]};
   if(url.includes("/admin/visitors")) data={visitors:[{id:"app-device-12345",kind:"app",at:0,os:"windows",version:"0.1.43",mine:0}],me:""};
   if(url.includes("/admin/devices?")) data={editable:true,has_more:true,devices:[{id:"app-device-12345",nickname:"Work laptop",name:"Owner PC",at:0,os:"windows",version:"0.1.43",mine:1}]};
   if(url.endsWith("/admin/releases")) data={editable:true,releases:[{tag:"v0.1.44-beta.1",date:"2026-12-02",prerelease:true,assets:[]}],audit:[]};
   if(url.endsWith("/admin/device-release")) data=options.method==="POST"?{ok:true}:{editable:true,devices:[{device_id:"app-device-12345",tag:"v0.1.44-beta.1",note:"<img src=x onerror=alert(1)>",updated_at:0}]};
   return {ok:true,status:200,json:async()=>data};
  };
  w.eval(script); await tick(); await tick();
  const $=id=>w.document.getElementById(id);
  assert.equal($("release-devices").firstChild.value,"app-device-12345");
  assert.match($("device-picker").textContent,/Work laptop/);
  assert.match($("device-picker").textContent,/của tôi/);
  $("device-picker").querySelector("input").click();
  assert.equal($("release-device").value,"app-device-12345");
  assert.equal($("device-nickname").value,"Work laptop");
  $("device-picker-next").click(); await tick(); await tick();
  assert.ok(requests.some(r=>r.url.includes("offset=25")));
  $("device-picker-search").value="Owner PC";
  $("device-picker-search").dispatchEvent(new w.Event("input")); await tick(); await tick();
  assert.ok(requests.some(r=>r.url.includes("offset=0&q=Owner%20PC")));
  assert.equal($("release-table").querySelector("img"),null);
  $("visitors-table").querySelector('td[title="app-device-12345"] button').click();
  assert.equal($("release-device").value,"app-device-12345");
  for(const tag of ["v0.1.44-beta.1","stable"]) {
   $("release-tag").value=tag; $("release-reason").value="Owner test";
   $("device-release-form").dispatchEvent(new w.Event("submit",{cancelable:true}));
   await tick(); await tick();
   const req=requests.filter(r=>r.options.method==="POST" && r.url.endsWith("/admin/device-release")).at(-1);
   assert.equal(JSON.parse(req.options.body).tag,tag);
   assert.deepEqual(JSON.parse(req.options.body).device_ids,["app-device-12345"]);
   assert.equal(req.options.headers.authorization,"Bearer test-owner-token");
  }
 } finally {w.close();}
});
