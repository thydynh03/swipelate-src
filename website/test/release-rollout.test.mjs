import {JSDOM} from "jsdom";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {test} from "node:test";
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
for (const lang of ["vi", "en"]) test(`rollout confirmation, assignment and identical retry (${lang})`, async () => {
 const dom = new JSDOM(read("../stats.html"), {url:"https://test/stats.html#/channels",runScripts:"outside-only"});
 const w = dom.window, posts = [];
 try {
  w.QT_STATS_URL = "https://api.test";
  w.SwipelateI18n = {getActiveLang: () => lang};
  w.sessionStorage.setItem("swipelate-admin", JSON.stringify({token:"owner-token",expires_at:Date.now()+60000}));
  w.fetch = async (url, options={}) => {
   let data = {users:[],promos:[],redemptions:[],messages:[],logs:[],features:[],daily:[],visitors:[]};
   if (url.endsWith("/admin/device-release")) data = {editable:true,devices:[]};
   if (url.endsWith("/admin/releases")) data = {stable:"v0.1.42",editable:true,github_enabled:false,audit:[],releases:[{tag:"v0.1.43",date:"2026-12-02",prerelease:true,latest:false,assets:["SHA256SUMS.txt"],signature:false,ready:true}]};
   if (url.endsWith("/admin/release-rollout")) {
    posts.push(JSON.parse(options.body));
    if (posts.length === 1) throw Error("Network disconnected");
    data = {ok:true,github_status:"manual"};
   }
   return {ok:true,status:200,json:async()=>data};
  };
  w.eval(read("../assets/admin-i18n.js"));
  w.eval(read("../assets/admin.js"));
  await tick(); await tick();
  const $ = id => w.document.getElementById(id);
  const buttons = $("rollout-releases").querySelectorAll("button");
  buttons[0].click(); assert.equal($("release-tag").value,"v0.1.43");
  buttons[1].click(); assert.equal(posts.length,0);
  assert.equal($("rollout-form").hidden,false);
  assert.match($("rollout-confirm").textContent,/v0\.1\.42.*v0\.1\.43/);
  assert.match($("rollout-confirm").textContent,lang === "en" ? /Token not configured/ : /Chưa cấu hình token/);
  assert.equal($("rollout-submit").textContent,lang === "en" ? "Confirm" : "Xác nhận");
  const submit = () => $("rollout-form").dispatchEvent(new w.Event("submit",{cancelable:true}));
  submit(); assert.equal(posts.length,0);
  $("rollout-reason").value="Tested on chosen device";
  submit(); await tick(); await tick();
  assert.equal($("rollout-reason").readOnly,true);
  assert.equal($("rollout-form").hidden,false);
  submit(); await tick(); await tick();
  assert.equal(posts.length,2); assert.deepEqual(posts[0],posts[1]);
  assert.equal(posts[0].action,"promote");
  assert.equal($("rollout-form").hidden,true);
  buttons[2].click(); $("rollout-reason").value="Rollback tested";
  submit(); await tick(); await tick();
  assert.equal(posts.at(-1).action,"rollback");
 } finally {w.close();}
});
