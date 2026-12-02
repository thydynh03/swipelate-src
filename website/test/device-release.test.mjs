import {JSDOM} from "jsdom";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {test} from "node:test";
const html=readFileSync(new URL("../stats.html",import.meta.url),"utf8");
const script=readFileSync(new URL("../assets/admin.js",import.meta.url),"utf8");
const tick=()=>new Promise(r=>setTimeout(r,0));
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
   if(url.endsWith("/admin/device-release")) data=options.method==="POST"?{ok:true}:{editable:true,devices:[{device_id:"app-device-12345",tag:"v0.1.44-beta.1",note:"<img src=x onerror=alert(1)>",updated_at:0}]};
   return {ok:true,status:200,json:async()=>data};
  };
  w.eval(script); await tick(); await tick();
  const $=id=>w.document.getElementById(id);
  assert.equal($("release-devices").firstChild.value,"app-device-12345");
  assert.match($("device-picker").textContent,/Work laptop/);
  assert.match($("device-picker").textContent,/của tôi/);
  $("device-picker").querySelector("button").click();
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
   assert.equal(JSON.parse(req.options.body).device_id,"app-device-12345");
   assert.equal(req.options.headers.authorization,"Bearer test-owner-token");
  }
 } finally {w.close();}
});
