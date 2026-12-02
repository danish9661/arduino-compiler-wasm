// Docs panel wiring. Static content comes from docs.js; no network required.
import { DOCS } from './docs.js';

const $ = (id) => document.getElementById(id);
const panel = $('docs-panel');
const nav = $('docs-nav');
const body = $('docs-body');

function show(id) {
  const doc = DOCS.find((d) => d.id === id) ?? DOCS[0];
  body.innerHTML = doc.html;
  for (const b of nav.querySelectorAll('[data-doc]')) {
    b.classList.toggle('active', b.dataset.doc === doc.id);
  }
  panel.scrollTop = 0;
  body.scrollTop = 0;
}

for (const d of DOCS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tab-btn';
  b.dataset.doc = d.id;
  b.textContent = d.title;
  b.addEventListener('click', () => show(d.id));
  nav.append(b);
}

$('docs-open')?.addEventListener('click', () => {
  panel.hidden = false;
  show(DOCS[0].id);
});
$('docs-close')?.addEventListener('click', () => { panel.hidden = true; });
panel?.addEventListener('click', (e) => { if (e.target === panel) panel.hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') panel.hidden = true; });
