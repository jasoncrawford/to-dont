const ALLOWED_PROTOCOLS = ['http:', 'https:', 'mailto:'];

// Parse untrusted HTML in a separate, inert document. Assigning to innerHTML of
// an element owned by the live document makes the browser act on the markup
// immediately (e.g. <img onerror> fires even if the element is never attached),
// so never do that with untrusted text. A <template>'s content belongs to an
// inert document with no browsing context: it loads no resources and runs no
// scripts or handlers. (Unlike DOMParser, it uses fragment parsing, so leading
// whitespace is preserved.)
function parseInert(html: string): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content;
}

function serialize(fragment: DocumentFragment): string {
  const holder = fragment.ownerDocument.createElement('div');
  holder.appendChild(fragment);
  return holder.innerHTML;
}

export function sanitizeHTML(html: string): string {
  const fragment = parseInert(html);
  sanitizeNode(fragment);
  return serialize(fragment);
}

export function plainTextOfHTML(html: string): string {
  return parseInert(html).textContent || '';
}

function sanitizeNode(node: Node): void {
  const children = Array.from(node.childNodes);
  for (const child of children) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as Element;
      const tag = el.tagName.toLowerCase();

      if (tag === 'script' || tag === 'style') {
        el.remove();
        continue;
      }

      if (tag === 'a') {
        // Strip all attributes except href, then validate href
        const href = el.getAttribute('href') || '';
        let valid = false;
        try {
          const url = new URL(href, window.location.href);
          valid = ALLOWED_PROTOCOLS.includes(url.protocol);
        } catch {
          valid = false;
        }
        if (!valid) {
          // Unwrap invalid link
          unwrapElement(el);
          continue;
        }
        // Remove all attributes, re-add only allowed ones
        const attrs = Array.from(el.attributes);
        for (const attr of attrs) {
          el.removeAttribute(attr.name);
        }
        el.setAttribute('href', href);
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
        // Recurse into anchor children
        sanitizeNode(el);
      } else {
        // Unwrap: replace element with its children
        unwrapElement(el);
      }
    }
  }
}

function unwrapElement(el: Element): void {
  const parent = el.parentNode;
  if (!parent) return;
  // Recurse into children first (they'll become siblings)
  sanitizeNode(el);
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el);
  }
  el.remove();
}

export function isURL(text: string): boolean {
  return /^https?:\/\/\S+$/i.test(text);
}

export function textLengthOfHTML(html: string): number {
  return plainTextOfHTML(html).length;
}
