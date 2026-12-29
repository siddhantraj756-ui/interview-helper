// Render untrusted chat content without enabling embedded media or interactive HTML.
(() => {
  function toHTML(text) {
    const source = String(text ?? '');
    if (!window.marked || !window.DOMPurify?.isSupported) {
      const el = document.createElement('div');
      el.textContent = source;
      return el.innerHTML.replace(/\n/g, '<br>');
    }
    const html = window.marked.parse(source, { gfm: true, breaks: true, async: false });
    return window.DOMPurify.sanitize(html, {
      ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'del', 'pre', 'code', 'blockquote',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'hr', 'a',
        'table', 'thead', 'tbody', 'tr', 'th', 'td', 'sup', 'sub'],
      ALLOWED_ATTR: ['class', 'href', 'title', 'start', 'align'],
      ALLOWED_URI_REGEXP: /^https?:\/\//i,
      ALLOW_DATA_ATTR: false
    });
  }
  window.markdown = { toHTML };
})();
