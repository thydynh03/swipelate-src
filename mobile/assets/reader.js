(() => {
  if (window.swipelateReader) return;
  const nodes = new Map();
  const rendered = new Map();
  const wrappers = new Set();
  let bilingual = true;
  const selector = 'article p,main p,[role=main] p,article img,main img,[role=main] img';
  const style = document.createElement('style');
  style.textContent = [
    '[data-swipelate][hidden]{display:none!important}',
    '.sl-translation{font:inherit;color:#892e37;background:#fff4ee;border-inline-start:3px solid #b14048;padding:5px 10px;margin:6px 0 12px;white-space:pre-wrap}',
    '.sl-image{position:relative;display:block;max-width:100%;width:fit-content}',
    '.sl-marker{position:absolute;z-index:3;background:#a53740;color:white;border:2px solid white;border-radius:50%;font:700 14px system-ui;width:38px;height:38px;transform:translate(-50%,-50%)}',
    '.sl-answer{position:absolute;inset:auto 0 0;z-index:4;color:#241b18;background:#fff7f1;font:16px/1.45 system-ui;padding:12px;white-space:pre-wrap}',
    '@media(prefers-color-scheme:dark){.sl-translation{color:#ffb2b8;background:#302522}.sl-answer{color:#f2e5df;background:#302522}.sl-marker{background:#ffb2b8;color:#331015;border-color:#302522}}',
  ].join('\n');
  (document.head || document.documentElement).append(style);

  const near = node => {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom >= -220 && rect.top <= innerHeight + 220;
  };
  const position = node => {
    const parts = [];
    while (node && node !== document.body) {
      const peers = [...(node.parentElement?.children || [])]
        .filter(peer => !peer.hasAttribute('data-swipelate'));
      parts.push(peers.indexOf(node));
      node = node.parentElement;
    }
    return parts.reverse().join('/');
  };
  const valueOf = (node, image) => {
    if (image) return node.currentSrc;
    const clone = node.cloneNode(true);
    clone.querySelectorAll('[data-swipelate]').forEach(child => child.remove());
    return clone.textContent.trim();
  };
  const preservePosition = mutate => {
    const anchor = [...document.querySelectorAll(selector)].find(node => {
      const box = node.getBoundingClientRect();
      return box.bottom > 0 && box.top < innerHeight && box.width > 0;
    });
    const top = anchor?.getBoundingClientRect().top;
    const scroll = scrollY;
    mutate();
    if (anchor && scrollY === scroll) scrollBy(0, anchor.getBoundingClientRect().top - top);
  };
  const collect = () => {
    const items = [];
    nodes.clear();
    for (const node of document.querySelectorAll(selector)) {
      if (node.closest('[data-swipelate]') || !near(node)) continue;
      const image = node.tagName === 'IMG';
      const wrapper = node.parentElement;
      const anchor = image && wrapper?.classList.contains('sl-image') ? wrapper : node;
      const id = position(anchor);
      const value = valueOf(node, image);
      if (image ? (!node.complete || node.naturalWidth < 120 || node.naturalHeight < 120) : value.length < 2) continue;
      nodes.set(id, {node, value, image});
      if (rendered.get(node)?.value !== value && items.length < 18) items.push({id, value, image});
    }
    for (const node of rendered.keys()) if (!node.isConnected) rendered.delete(node);
    return items;
  };
  const item = (tag, className) => {
    const element = document.createElement(tag);
    element.className = className;
    element.setAttribute('data-swipelate', '');
    return element;
  };
  const render = results => preservePosition(() => {
    for (const result of results) {
      const entry = nodes.get(result.id);
      if (!entry || entry.value !== result.value || !entry.node.isConnected) continue;
      const {node, value, image} = entry;
      if (valueOf(node, image) !== value || rendered.get(node)?.value === value) continue;
      rendered.get(node)?.outputs.forEach(output => output.remove());
      const outputs = [];
      if (!image) {
        const translation = item('div', 'sl-translation');
        translation.textContent = result.text;
        node.after(translation);
        outputs.push(translation);
      } else if (result.regions?.length) {
        let wrapper = node.parentElement;
        if (!wrapper?.classList.contains('sl-image')) {
          wrapper = document.createElement('div');
          wrapper.className = 'sl-image';
          node.before(wrapper);
          wrapper.append(node);
          wrappers.add(wrapper);
        }
        const answer = item('div', 'sl-answer');
        answer.addEventListener('click', () => {answer.hidden = true;});
        result.regions.forEach((region,index) => {
          const marker = item('button','sl-marker');
          marker.type = 'button';
          marker.setAttribute('aria-label', 'Bản dịch ' + (index + 1));
          marker.textContent = index + 1;
          marker.style.left = (region.x + region.w / 2) * 100 + '%';
          marker.style.top = (region.y + region.h / 2) * 100 + '%';
          marker.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            answer.textContent = region.text;
            answer.hidden = false;
          });
          wrapper.append(marker);
          outputs.push(marker);
        });
        wrapper.append(answer);
        outputs.push(answer);
      }
      outputs.forEach(output => {output.hidden = !bilingual || output.classList.contains('sl-answer');});
      rendered.set(node, {value, outputs});
    }
  });
  const show = value => preservePosition(() => {
    bilingual = value;
    for (const {outputs} of rendered.values()) for (const output of outputs) {
      output.hidden = !value || output.classList.contains('sl-answer');
    }
  });
  const reset = () => preservePosition(() => {
    for (const {outputs} of rendered.values()) outputs.forEach(output => output.remove());
    rendered.clear();
    for (const wrapper of wrappers) wrapper.replaceWith(...wrapper.childNodes);
    wrappers.clear();
  });
  window.swipelateReader = {collect, render, show, reset};
})();
