import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
const html=readFileSync(new URL('../stats.html',import.meta.url),'utf8');
const script=readFileSync(new URL('../assets/pro-admin.js',import.meta.url),'utf8');
const tick=()=>new Promise(r=>setTimeout(r,0));

test('refund form offers only reason codes and bilingual guidance excludes banking details', () => {
 const dom=new JSDOM(html,{runScripts:'outside-only'});
 try {
  const input=dom.window.document.querySelector('#pro-change [name="reason"]');
  assert.equal(input.tagName,'SELECT');
  assert.deepEqual([...input.options].map(o=>o.value),['support_request','billing_correction','refund_requested','refund_completed','other']);
  assert.equal(input.getAttribute('aria-describedby'),'pro-reason-help');
  assert.match(dom.window.document.getElementById('pro-reason-help').textContent,/số tài khoản/);
  const translations=readFileSync(new URL('../assets/admin-i18n.js',import.meta.url),'utf8');
  assert.match(translations,/Do not enter recipient names, banks or account numbers/);
  const privacy=readFileSync(new URL('../assets/theme-i18n.js',import.meta.url),'utf8');
  assert.match(privacy,/admin-only store, expires 30 days/);
  assert.match(privacy,/hết hạn sau 30 ngày từ lúc ghi/);
 } finally {dom.window.close();}
});
function setup(){
 const dom=new JSDOM(html,{url:'https://example.com/stats.html',runScripts:'outside-only'});
 const w=dom.window;let overview=0,accounts=0;const requests=[];
 w.confirm=()=>true;
 w.SwipelateAdmin={headers:()=>({}),signOut(){},refreshOverview:async()=>{overview++;},refreshUsers:async()=>{accounts++;}};
 w.fetch=async(url,options)=>{requests.push({url,options});return {ok:true,status:200,json:async()=>({users:[],audit:[],plans:{},page:1,limit:20,total:0})};};
 w.eval(script);
 return {dom,w,requests,counts:()=>[overview,accounts]};
}
test('Pro days validation follows the action; successful changes refresh accounts and overview',async()=>{
 const {dom,w,requests,counts}=setup();try{
 const form=w.document.getElementById('pro-change'),f=form.elements;
 f.user_id.value='1';f.reason.value='support_request';
 for(const action of ['grant','extend','revoke','refund_note','sign_out']){
  f.action.value=action;f.action.dispatchEvent(new w.Event('change'));f.days.value='';
  const needed=['grant','extend'].includes(action);
  assert.equal(f.days.required,needed);assert.equal(f.days.disabled,!needed);
  assert.equal(f.days.checkValidity(),!needed);
 }
 f.action.value='revoke';f.action.dispatchEvent(new w.Event('change'));
 form.dispatchEvent(new w.Event('submit',{cancelable:true}));await tick();await tick();
 assert.deepEqual(counts(),[1,1]);assert.equal('days' in JSON.parse(requests[0].options.body),false);
 assert.equal(form.querySelector('[type=submit]').disabled,false);
 }finally{dom.window.close();}
});
test('non-JSON errors display HTTP status and retain the request id for retry',async()=>{
 const {dom,w}=setup();try{
 const ids=[];w.fetch=async(url,o)=>{ids.push(JSON.parse(o.body).request_id);return {ok:false,status:503,json:async()=>{throw new SyntaxError('bad JSON');}};};
 const form=w.document.getElementById('pro-change');form.elements.action.value='revoke';
 for(let i=0;i<2;i++){form.dispatchEvent(new w.Event('submit',{cancelable:true}));await tick();}
 assert.match(w.document.getElementById('pro-admin-state').textContent,/503/);assert.equal(ids[0],ids[1]);
 }finally{dom.window.close();}
});
test('a refresh failure after a successful mutation does not recommend repeating the mutation',async()=>{
 const {dom,w}=setup();try{
 w.SwipelateAdmin.refreshOverview=async()=>{throw new Error('offline');};
 const form=w.document.getElementById('pro-change');form.elements.action.value='revoke';
 form.dispatchEvent(new w.Event('submit',{cancelable:true}));await tick();await tick();
 const message=w.document.getElementById('pro-admin-state').textContent;
 assert.match(message,/Làm mới/);assert.doesNotMatch(message,/thử lại cùng thao tác/);
 }finally{dom.window.close();}
});
