// The editor's icons: 16 px, drawn on a 16x16 grid with a 1.5 px square stroke,
// to match the flat, square controls. Buttons in editor/index.html ask for one
// with data-icon="name"; code gets one from icon(name).

const ICONS = {
  undo: '<path d="M5.5 2.5l-3 3 3 3"/><path d="M3 5.5h7a3.5 3.5 0 0 1 0 7H6"/>',
  redo: '<path d="M10.5 2.5l3 3-3 3"/><path d="M13 5.5H6a3.5 3.5 0 0 0 0 7h4"/>',
  copy: '<path d="M5.5 5.5h8v8h-8z"/><path d="M10.5 5.5v-3h-8v8h3"/>',
  paste: '<path d="M5.5 3h-3v10.5h11V3h-3"/><path d="M5.5 1.75h5v2.5h-5z"/>',
  delete: '<path d="M2 4.25h12"/><path d="M6 4.25V2.5h4v1.75"/><path d="M3.75 4.25l.75 9.25h7l.75-9.25"/>',
  front:
    '<path d="M9.5 6.5h4v7h-7v-4"/><path d="M2.5 2.5h7v7h-7z" fill="currentColor"/>',
  back: '<path d="M9.5 6.5h4v7h-7v-4h3z" fill="currentColor"/><path d="M2.5 2.5h7v7h-7z"/>',
  'align-left': '<path d="M2 3.5h12M2 6.5h7.5M2 9.5h12M2 12.5h7.5"/>',
  'align-center': '<path d="M2 3.5h12M4.25 6.5h7.5M2 9.5h12M4.25 12.5h7.5"/>',
  'align-right': '<path d="M2 3.5h12M6.5 6.5h7.5M2 9.5h12M6.5 12.5h7.5"/>',
  bullets:
    '<path d="M2 3.25h2v2H2zM2 7h2v2H2zM2 10.75h2v2H2z" fill="currentColor" stroke="none"/><path d="M6.5 4.25H14M6.5 8H14M6.5 11.75H14"/>',
  numbers:
    '<path d="M2.25 2.5h1.25V6.5" stroke-width="1.25"/><path d="M1.75 9.25h2.5v1.6h-2.5v2.4h2.5" stroke-width="1.25"/><path d="M7 4.5h7M7 11.25h7"/>',
  revert: '<path d="M2.25 2.75V6.5H6"/><path d="M2.6 6.25A5.75 5.75 0 1 1 2.75 10"/><path d="M8.25 5v3.5l2.25 1.5"/>',
  snap: '<path d="M3.5 2.5v6a4.5 4.5 0 0 0 9 0v-6"/><path d="M6.5 2.5v6a1.5 1.5 0 0 0 3 0v-6"/><path d="M3.5 5.25h3M9.5 5.25h3"/>',
  indent: '<path d="M2 3h12M7 6.5h7M7 9.5h7M2 13h12"/><path d="M2 5.75 4.5 8 2 10.25"/>',
  outdent: '<path d="M2 3h12M7 6.5h7M7 9.5h7M2 13h12"/><path d="M4.5 5.75 2 8l2.5 2.25"/>',
  up: '<path d="M8 13.5v-11"/><path d="M3.75 6.75 8 2.5l4.25 4.25"/>',
  down: '<path d="M8 2.5v11"/><path d="M3.75 9.25 8 13.5l4.25-4.25"/>',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'square');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('icon');
  svg.innerHTML = ICONS[name];
  return svg;
}

// Fill every <button data-icon="..."> on the page with its icon.
export function fillIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) el.replaceChildren(icon(el.dataset.icon));
}
