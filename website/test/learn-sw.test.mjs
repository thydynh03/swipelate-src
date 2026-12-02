import assert from 'node:assert/strict';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
const root=new URL('../',import.meta.url);
const read=file=>readFileSync(new URL(file,root),'utf8');
test('every page uses the release cache version for shared CSS and i18n',()=>{
 const version=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).version;
 for(const page of readdirSync(root,{recursive:true}).filter(f=>f.endsWith('.html'))){
  if (!page.startsWith('google')) {
   assert.match(read(page), /assets\/site\.css\?v=/, page);
   assert.match(read(page), /assets\/theme-i18n\.js\?v=/, page);
  }
  for(const match of read(page).matchAll(/assets\/(?:site\.css|theme-i18n\.js)\?v=([^"']+)/g))assert.equal(match[1],version,page);
 }
});
test('learn service worker precaches i18n and serves versioned learning assets offline',async()=>{
 const handlers={},stored=new Map(),deleted=[];let cacheName;
 const caches={
  open:async name=>{cacheName=name;return {addAll:async files=>{for(const file of files){assert.ok(existsSync(new URL(file.split('?')[0],root)),file);stored.set(new URL(file,'https://example.com/').href,{file});}}};},
  keys:async()=>['qt-learn-v1','qt-learn-v2','unrelated'],delete:async name=>deleted.push(name),
  match:async(request,options)=>{for(const [key,value] of stored){if(options.ignoreSearch?key.split('?')[0]===request.url.split('?')[0]:key===request.url)return value;}}
 };
 vm.runInNewContext(read('learn-sw.js'),{self:{addEventListener:(n,fn)=>handlers[n]=fn,skipWaiting(){},clients:{claim(){}}},caches,URL,location:{origin:'https://example.com'},fetch:async()=>{throw new Error('offline');}});
 let pending;handlers.install({waitUntil:p=>pending=p});await pending;assert.equal(cacheName,'qt-learn-v2');
 handlers.activate({waitUntil:p=>pending=p});await pending;assert.deepEqual(deleted,['qt-learn-v1']);
 const assets=[...read('learn.html').matchAll(/(?:src|href)="(assets\/[^"?]+(?:\?[^" ]+)?)"/g)].map(m=>m[1]);
 assert.ok(assets.some(a=>a.startsWith('assets/theme-i18n.js')));
 for(const asset of assets){pending = undefined; handlers.fetch({request:{method:'GET',url:new URL(asset,'https://example.com/').href},respondWith:p=>pending=p});assert.ok(pending,asset);assert.ok(await pending,asset);}
});
