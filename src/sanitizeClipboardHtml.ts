// Rebuild rich text from an inert template. Never copy arbitrary attributes,
// URLs, SVG/MathML, images, or CSS capable of fetching resources.
const tags = new Set("p div span br b strong i em u s del sub sup blockquote pre code ul ol li table thead tbody tfoot tr td th h1 h2 h3 h4 h5 h6 hr a".split(" "));
const drop = new Set("script style iframe object embed template svg math form input video audio source link meta base".split(" "));
const styles: Record<string, RegExp> = {
  color: /^(#[\da-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\))$/i,
  "background-color": /^(#[\da-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\))$/i,
  "font-weight": /^(normal|bold|[1-9]00)$/,
  "font-style": /^(normal|italic|oblique)$/,
  // Plain family names/lists only: no escapes, functions, or CSS variables.
  "font-family": /^(?:[a-z][a-z0-9 -]*|"[a-z][a-z0-9 -]*"|'[a-z][a-z0-9 -]*')(?:\s*,\s*(?:[a-z][a-z0-9 -]*|"[a-z][a-z0-9 -]*"|'[a-z][a-z0-9 -]*'))*$/i,
  "font-size": /^(?:\d{1,2}(?:\.\d{1,2})?)(?:px|pt)$/i,
  "text-align": /^(left|right|center|justify|start|end)$/,
  "text-decoration-line": /^(none|underline|line-through|overline)( (underline|line-through|overline))*$/,
  "white-space": /^(normal|pre|pre-wrap|pre-line)$/,
};

export function sanitizeClipboardHtml(html: string): string {
  if (html.length > 256_000) return "";
  const input = document.createElement("template");
  input.innerHTML = html;
  // Parse a bounded subset of class rules without attaching source CSS to a
  // document. Unsupported selectors and resource-bearing values are discarded.
  const rules: { selector: string; style: CSSStyleDeclaration; specificity: number }[] = [];
  for (const style of input.content.querySelectorAll("style")) {
    for (const match of (style.textContent ?? "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (rules.length >= 200) break;
      for (const selector of match[1].split(",").map(value => value.trim())) {
        if (!/^(?:[a-z][a-z0-9-]*)?(?:\.[a-z_][a-z0-9_-]*)+$/i.test(selector)) continue;
        const declaration = document.createElement("span").style;
        declaration.cssText = match[2];
        rules.push({ selector, style: declaration,
          specificity: (selector.match(/\./g)?.length ?? 0) * 100 + (selector.startsWith(".") ? 0 : 1) });
        if (rules.length >= 200) break;
      }
    }
  }
  const output = document.createElement("div");
  function copy(node: Node, parent: Node, depth: number) {
    if (depth > 100) return;
    if (node.nodeType === Node.TEXT_NODE) {
      parent.appendChild(document.createTextNode(node.textContent ?? ""));
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const tag = node.localName;
    if (drop.has(tag)) return;
    let target = parent;
    if (tags.has(tag)) {
      const clean = document.createElement(tag);
      for (const [property, allowed] of Object.entries(styles)) {
        let value = "";
        let priority = -1;
        for (const rule of rules) {
          if (!node.matches(rule.selector)) continue;
          const candidate = rule.style.getPropertyValue(property).trim();
          const rank = rule.specificity + (rule.style.getPropertyPriority(property) ? 1_000_000 : 0);
          if (candidate && rank >= priority) { value = candidate; priority = rank; }
        }
        const inline = node.style.getPropertyValue(property).trim();
        if (inline && (priority < 1_000_000 || node.style.getPropertyPriority(property))) value = inline;
        if (value.length > 256 || !allowed.test(value)) continue;
        // Absolute units prevent inherited relative sizes from compounding.
        // 72pt = 96 CSS pixels. Zero, oversized and relative sizes are dropped.
        if (property === "font-size") {
          const size = parseFloat(value);
          if (size <= 0 || size > (value.toLowerCase().endsWith("pt") ? 72 : 96)) continue;
        }
        clean.style.setProperty(property, value);
      }
      parent.appendChild(clean);
      target = clean;
    }
    for (const child of node.childNodes) copy(child, target, depth + 1);
  }
  for (const child of input.content.childNodes) copy(child, output, 0);
  return output.innerHTML;
}
