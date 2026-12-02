import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
test('handled failed images release collection cap; reset unwraps and OCR stays out of source', () => {
  const dom = new JSDOM(`<main>${'<img src="https://example.test/image">'.repeat(18)}<p>Hello world</p></main>`, {runScripts:'outside-only'});
  const w = dom.window;
  w.HTMLElement.prototype.getBoundingClientRect = () => ({width:300,height:200,top:0,bottom:200});
  w.scrollBy = () => {};
  for (const img of w.document.images) {
    Object.defineProperties(img, {complete:{value:true},naturalWidth:{value:300},naturalHeight:{value:200},currentSrc:{get(){return this.src;}}});
  }
  w.eval(readFileSync(new URL('../mobile/assets/reader.js',import.meta.url),'utf8'));
  const reader = w.swipelateReader;
  const first = reader.collect();
  assert.equal(first.length,18);
  reader.render(first.map(item => ({...item,regions:[]})));
  assert.equal(reader.collect()[0].value,'Hello world');
  reader.reset();
  const image = reader.collect()[0];
  reader.render([{...image,regions:[{x:0,y:0,w:1,h:1,text:'OCR text'}]}]);
  assert.equal(w.document.querySelectorAll('.sl-image').length,1);
  reader.reset();
  assert.equal(w.document.querySelectorAll('.sl-image').length,0);
  const p = w.document.querySelector('p');
  p.innerHTML = 'Hello world<span data-swipelate>123 OCR text</span>';
  reader.render(reader.collect().filter(item=>item.image).map(item=>({...item,regions:[]})));
  assert.equal(reader.collect()[0].value,'Hello world');
  dom.window.close();
});
