import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {database} from "./database.mjs";
import worker from "../src/index.js";
import {sha256} from "../src/util.js";
async function setup(migrate=true) {
 const {sqlite,DB}=database(), token="device-names-owner-session";
 if(migrate) { const sql=readFileSync(new URL("../device-names.sql",import.meta.url),"utf8"); sqlite.exec(sql); sqlite.exec(sql); }
 else { sqlite.exec("DROP TABLE IF EXISTS device_names; DROP TABLE IF EXISTS device_names_audit;"); }
 sqlite.exec(readFileSync(new URL("../device-release.sql",import.meta.url),"utf8"));
 sqlite.prepare("INSERT INTO admin_sessions VALUES(?,?,?)").run(await sha256(token),Date.now(),Date.now()+60000);
 const call=async(path,body,auth=true)=>worker.fetch(new Request("https://test"+path,{method:body?"POST":"GET",headers:auth?{authorization:"Bearer "+token}:{},...(body?{body:JSON.stringify(body)}:{})}),{DB});
 const visit=(id,name,at,day="2026-12-02",kind="app")=>sqlite.prepare("INSERT INTO visitors(day,kind,id,name,at,os,version) VALUES(?,?,?,?,?,'windows','0.1.43')").run(day,kind,id,name,at);
 return {sqlite,call,visit};
}
const nickname=(name="Work laptop")=>({device_id:"device-12345678",nickname:name,request_id:crypto.randomUUID()});
test("device names require admin auth and tolerate missing migration",async()=>{
 const x=await setup(false); x.visit("device-12345678","Owner PC",1);
 assert.equal((await x.call("/admin/devices",null,false)).status,401);
 assert.equal((await x.call("/admin/device-name",nickname(),false)).status,401);
 const list=await(await x.call("/admin/devices")).json();
 assert.equal(list.editable,false); assert.equal(list.devices[0].name,"Owner PC");
 assert.equal((await x.call("/admin/device-name",nickname())).status,503);
});
test("nickname audit is atomic, immutable, idempotent and private",async()=>{
 const x=await setup(), b=nickname();
 assert.equal((await x.call("/admin/device-name",b)).status,200);
 assert.equal((await x.call("/admin/device-name",b)).status,200);
 assert.equal((await x.call("/admin/device-name",{...b,nickname:"Changed"})).status,409);
 assert.equal(x.sqlite.prepare("SELECT count(*) n FROM device_names_audit").get().n,1);
 assert.throws(()=>x.sqlite.exec("DELETE FROM device_names_audit"),/append-only/);
 assert.throws(()=>x.sqlite.exec("UPDATE device_names_audit SET after_value='bad'"),/append-only/);
 await x.call("/admin/device-release",{device_id:b.device_id,tag:"v0.1.43-beta.1",reason:"test",request_id:crypto.randomUUID()});
 assert.deepEqual(await(await x.call("/update/channel?id="+b.device_id,null,false)).json(),{tag:"v0.1.43-beta.1"});
 assert.equal((await(await x.call("/admin/device-release")).json()).devices[0].nickname,b.nickname);
 assert.equal((await x.call("/admin/device-name",nickname(""))).status,200);
 assert.equal(x.sqlite.prepare("SELECT nickname FROM device_names").get().nickname,"");
 assert.equal((await x.call("/admin/device-name",nickname("x".repeat(65)))).status,400);
});
test("picker uses latest app record per id, pagination, mine and literal searches",async()=>{
 const x=await setup();
 x.visit("device-12345678","Old PC",1,"2026-12-01");
 x.visit("device-12345678","Owner PC",3);
 x.visit("device-87654321","Other PC",2);
 x.visit("web-device-1234","Browser",4,"2026-12-02","web");
 x.sqlite.prepare("INSERT INTO owner_ids(id) VALUES(?)").run("device-12345678");
 await x.call("/admin/device-name",nickname());
 const page=await(await x.call("/admin/devices?limit=1")).json();
 assert.equal(page.has_more,true); assert.equal(page.devices[0].name,"Owner PC"); assert.equal(page.devices[0].mine,1);
 const next=await(await x.call("/admin/devices?limit=1&offset=1")).json();
 assert.equal(next.has_more,false); assert.equal(next.devices[0].id,"device-87654321");
 for(const q of ["work LAPTOP","owner pc","12345678"]) assert.equal((await(await x.call("/admin/devices?q="+encodeURIComponent(q))).json()).devices.length,1);
 for(const q of ["%","Old PC","Browser"]) assert.equal((await(await x.call("/admin/devices?q="+encodeURIComponent(q))).json()).devices.length,0);
});
