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

test('data-i18n-aria, data-i18n-title, index polish tones, and learn labels translate cleanly in VI and EN', () => {
  const themeI18n = read('assets/theme-i18n.js');
  const expectedKeys = [
    'polish-tone-fix',
    'polish-tone-pro',
    'polish-tone-polite',
    'aria-brand',
    'aria-nav-main',
    'aria-lang-switch',
    'lang-vi-title',
    'aria-footer-nav',
    'aria-toc',
    'aria-demo-tabs',
    'aria-dict-demo',
    'aria-polish-demo',
    'learn-streak-title',
    'learn-speak-aria',
  ];

  for (const page of pages) {
    if (page === 'stats.html') continue;
    const dom = new JSDOM(read(page), { url: 'https://example.com/' + page, runScripts: 'outside-only' });
    try {
      const w = dom.window;
      w.matchMedia = () => ({ matches: false, addEventListener() {} });
      w.eval(themeI18n);

      w.SwipelateI18n.setLanguage('en');
      const d = w.document;
      for (const el of d.querySelectorAll('[aria-label],[title],[placeholder],[alt]')) {
        for (const attr of ['aria-label', 'title', 'placeholder', 'alt']) {
          const val = el.getAttribute(attr);
          if (val) assert.doesNotMatch(val, /[À-ỹ]/, `${page} ${el.tagName} ${attr}="${val}" still has Vietnamese in EN`);
        }
      }

      if (page === 'index.html') {
        assert.deepEqual(
          [...d.querySelectorAll('.polish-tones span')].map((s) => s.textContent),
          ['Fix', 'Professional', 'Polite'],
        );
      }
      if (page === 'learn.html') {
        assert.equal(d.getElementById('streak').getAttribute('title'), 'Learning streak in days');
        assert.equal(d.getElementById('speak').getAttribute('aria-label'), 'Speak');
      }

      w.SwipelateI18n.setLanguage('vi');
      if (page === 'index.html') {
        assert.deepEqual(
          [...d.querySelectorAll('.polish-tones span')].map((s) => s.textContent),
          ['Sửa lỗi', 'Chuyên nghiệp', 'Lịch sự'],
        );
      }
      if (page === 'learn.html') {
        assert.equal(d.getElementById('streak').getAttribute('title'), 'Số ngày học liên tiếp');
        assert.equal(d.getElementById('speak').getAttribute('aria-label'), 'Đọc');
      }
      for (const key of expectedKeys) {
        assert.notEqual(w.SwipelateI18n.t(key), key, `missing VI key ${key}`);
        w.SwipelateI18n.setLanguage('en');
        assert.notEqual(w.SwipelateI18n.t(key), key, `missing EN key ${key}`);
        assert.doesNotMatch(w.SwipelateI18n.t(key), /[À-ỹ]/, `EN key ${key} should not contain Vietnamese`);
        w.SwipelateI18n.setLanguage('vi');
      }
    } finally {
      dom.window.close();
    }
  }
});
