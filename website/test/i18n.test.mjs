import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {test} from 'node:test';
import {JSDOM} from 'jsdom';
const root=new URL('../',import.meta.url);
const read=file=>readFileSync(new URL(file,root),'utf8');
const pages=readdirSync(root,{recursive:true}).filter(f=>f.endsWith('.html')&&!f.startsWith('.wrangler'));
const signature=e=>JSON.stringify([e.tagName,...['id','href','class','type'].map(a=>e.getAttribute(a))]);
for(const page of pages)test(`${page}: nested i18n markup survives VI/EN/VI`,()=>{
 const dom=new JSDOM(read(page),{url:'https://example.com/'+page,runScripts:'outside-only'});
 try{
  const w=dom.window;w.matchMedia=()=>({matches:false,addEventListener(){}});
  const nested=[...w.document.querySelectorAll('[data-i18n]')].filter(e=>e.children.length).map(e=>({e,key:e.dataset.i18n,children:[...e.querySelectorAll('*')].map(signature)}));
  const imports=w.document.getElementById('import'),updated=w.document.getElementById('updated');
  const buttons=[...w.document.querySelectorAll('[data-asset]')];
  for(const button of buttons){const v=w.document.createElement('span');v.className='version';v.textContent='v0.1.43';button.append(v);}
  w.eval(read('assets/theme-i18n.js'));
  for(const lang of ['vi','en','vi']){
   w.SwipelateI18n.setLanguage(lang);
   for(const {e,key,children} of nested){
    assert.ok(e.isConnected,`${key} removed (${lang})`);
    const remaining=[...e.querySelectorAll('*')].map(signature);
    for(const child of children){const at=remaining.indexOf(child);assert.ok(at>=0,`${key} lost ${child} (${lang})`);remaining.splice(at,1);}
   }
   if(imports)assert.equal(w.document.getElementById('import'),imports);
   if(updated)assert.equal(w.document.getElementById('updated'),updated);
   for(const button of buttons)assert.equal(button.querySelector('.version')?.textContent,'v0.1.43');
  }
 }finally{dom.window.close();}
});
