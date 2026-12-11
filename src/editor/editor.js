// The slide editor at /editor.
//
//   left    slide list (add, duplicate, delete, reorder)
//   middle  the slide itself, editable: src/editor/stage.js runs inside the frame
//   right   Design (properties of what is selected) or Code (the file as text)
//
// Every change is saved to slides/<file> a moment later. The file API lives in
// plugins/slides-plugin.js and only exists while `npm run dev` is running.

import { EditorView, basicSetup } from 'codemirror';
import { Compartment, EditorState } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { html } from '@codemirror/lang-html';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { isMarkdown, isSubSlide, slideNumbers, stripPrefix, toSectionHtml } from '../../plugins/slide-format.js';
import { FONTS, fontKeyFor, fontStyles } from './fonts.js';
import { fillIcons, icon } from './icons.js';
import './editor.css';

const $ = (id) => document.getElementById(id);
const listEl = $('list');
const statusEl = $('status');
const frame = $('stage');
const inspector = $('inspector');

fillIcons();

const state = {
  files: [],
  current: null,
  text: '', // content of the current file, as it is or will be on disk
  visual: false, // false: the slide can only be edited as code
  tab: 'design',
};

let stage = null; // API of src/editor/stage.js inside the frame

// ---- Small DOM helper -----------------------------------------------------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key in el) el[key] = value;
    else el.setAttribute(key, value);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

// ---- API ------------------------------------------------------------------

async function api(method, path = '', body) {
  const res = await fetch(`/api/slides${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const enc = encodeURIComponent;

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = `status ${kind}`;
}

// What went wrong, in words that say what to do next.
function explain(error) {
  const message = String(error?.message || error);
  if (error instanceof TypeError || /fetch|network/i.test(message))
    return 'The editor server is not answering. Is npm run dev still running? Start it, then press Ctrl+S.';
  if (/No such slide/.test(message)) return 'This slide file is gone: it was renamed or deleted. Pick the slide again in the list.';
  if (/out of date/.test(message)) return 'The slide list is out of date. Reload the page (F5).';
  if (/^Only png/.test(message)) return 'That file cannot be used. Use a png, jpg, gif, webp, avif or svg image, or a pdf.';
  return `Something went wrong (${message}). Try again, and reload the page if it keeps happening.`;
}

async function guard(action) {
  try {
    return await action();
  } catch (error) {
    setStatus(explain(error), 'is-error');
    console.error(error);
  }
}

// ---- Saving: automatic, a moment after the last change --------------------

let saveTimer = 0;
let saving = Promise.resolve();

function scheduleSave() {
  setStatus('Saving', 'is-busy');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 500);
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  const file = state.current;
  const text = state.text;
  if (!file) return saving;
  stage?.markSaved(text); // so the stage knows the coming file change is ours
  saving = saving.then(() =>
    guard(async () => {
      await api('PUT', `/${enc(file)}`, { content: text });
      if (!saveTimer) setStatus('Saved');
    }),
  );
  return saving;
}

const flushSave = () => (saveTimer ? save() : saving);

// ---- Code view ------------------------------------------------------------

const language = new Compartment();

const theme = EditorView.theme(
  {
    '&': { backgroundColor: '#050505', color: '#ffffff', fontSize: '13px' },
    '.cm-scroller': { fontFamily: "'Geist Mono', ui-monospace, Consolas, monospace", lineHeight: '1.65' },
    '.cm-content': { padding: '14px 0', caretColor: '#ffffff' },
    '.cm-gutters': { backgroundColor: '#050505', color: 'rgba(255,255,255,0.4)', border: 'none', paddingLeft: '6px' },
    '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.05)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#ffffff' },
    '&.cm-focused': { outline: 'none' },
    '&.cm-focused .cm-cursor': { borderLeftColor: '#ffffff' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'rgba(139,92,246,0.45)' },
    '.cm-matchingBracket': { backgroundColor: 'rgba(139,92,246,0.4)', outline: 'none' },
    '.cm-tooltip': { backgroundColor: '#111', border: '1px solid rgba(255,255,255,0.3)', borderRadius: '0' },
    '.cm-panels': { backgroundColor: '#111', color: '#fff' },
  },
  { dark: true },
);

const highlight = HighlightStyle.define([
  { tag: [t.tagName, t.keyword, t.heading], color: '#b9a2fb' },
  { tag: [t.attributeName, t.propertyName], color: '#dcd0ff' },
  { tag: [t.string, t.attributeValue], color: '#ffffff' },
  { tag: [t.comment, t.meta], color: 'rgba(255,255,255,0.55)' },
  { tag: [t.angleBracket, t.punctuation], color: 'rgba(255,255,255,0.6)' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '600' },
]);

let muted = false; // true while code is replaced by the program, not by typing
let codeTimer = 0;

const code = new EditorView({
  parent: $('code'),
  state: EditorState.create({
    doc: '',
    extensions: [
      basicSetup,
      keymap.of([indentWithTab, { key: 'Mod-s', preventDefault: true, run: () => (save(), true) }]),
      language.of(html()),
      theme,
      syntaxHighlighting(highlight),
      EditorView.lineWrapping,
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !muted) onCodeEdit(update.state.doc.toString());
      }),
    ],
  }),
});

function showCode(text) {
  if (code.state.doc.toString() === text) return;
  muted = true;
  code.dispatch({
    changes: { from: 0, to: code.state.doc.length, insert: text },
    effects: language.reconfigure(isMarkdown(state.current || '') ? markdown() : html()),
  });
  muted = false;
}

function onCodeEdit(text) {
  state.text = text;
  scheduleSave();
  clearTimeout(codeTimer);
  codeTimer = setTimeout(() => {
    if (!stage) return;
    setVisual(stage.setSource(text).visual);
  }, 250);
}

function setTab(tab) {
  state.tab = tab;
  $('tab-design').classList.toggle('is-active', tab === 'design');
  $('tab-code').classList.toggle('is-active', tab === 'code');
  inspector.hidden = tab !== 'design';
  $('code').hidden = tab !== 'code';
  document.querySelector('.panes').classList.toggle('is-code', tab === 'code');
  if (tab === 'code') {
    showCode(state.text);
    code.requestMeasure();
  }
}

let autoCode = false; // the Code tab was opened by the editor, not by the user

$('tab-design').addEventListener('click', () => ((autoCode = false), setTab('design')));
$('tab-code').addEventListener('click', () => ((autoCode = false), setTab('code')));

// ---- Stage wiring ---------------------------------------------------------

let selection = null; // info about the selected element, from the stage
let slideInfo = null;

function setVisual(visual) {
  state.visual = visual;
  for (const id of ['add-text', 'add-heading', 'add-image', 'add-pdf', 'add-rect', 'add-code']) $(id).disabled = !visual;
  $('stage-hint').textContent = visual
    ? 'Click to select. Double-click to type. Drag to move.'
    : 'This slide is edited in the Code tab.';
  if (!visual) renderInspector(true);
}

function attachStage() {
  const next = frame.contentWindow.fogyaStage;
  if (!next || next === stage) return;
  stage = next;
  stage.setSnap(snapOn);
  updateTitlesSoon(0);

  stage.on('change', (text) => {
    if (text == null) return;
    updateTitlesSoon();
    state.text = text;
    if (state.tab === 'code') showCode(text);
    scheduleSave();
  });

  stage.on('select', (info, slide, history) => {
    // Same element of the same kind: keep the panel and only refresh its values.
    const kind = (i) => (i ? `${i.eid}:${i.box}:${i.shape}:${i.image}:${i.text}` : 'slide');
    const sameTarget = kind(info) === kind(selection) && !!slide === !!slideInfo;
    selection = info;
    slideInfo = slide;
    $('undo').disabled = !history.undo;
    $('redo').disabled = !history.redo;
    $('revert').disabled = !history.revert;
    // A code-only slide has neither: rebuild, so no field reads missing values.
    renderInspector(!sameTarget || (!info && !slide));
  });

  stage.on('geometry', (info) => {
    selection = info;
    renderInspector(false);
  });

  stage.on('renamed', (file) => {
    state.current = file;
    renderList();
  });

  // Another program changed the file we have open.
  stage.on('external', (file) => {
    if (file === state.current && !saveTimer) select(file, { reload: true });
  });

  stage.on('save', save);
  stage.on('copy', () => copySelection());
  stage.on('cut', () => copySelection({ cut: true }));
  stage.on('paste', pasteClipboard);
  stage.on('dropfile', (file, at) =>
    guard(async () => stage.insert(file.type === 'application/pdf' ? 'pdf' : 'image', { src: await upload(file), ...at })),
  );

  if (state.current) select(state.current, { reload: true });
}

window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
  if (event.data?.type === 'fogya:ready') attachStage();
});

// ---- Inspector ------------------------------------------------------------

// [value written to the file, name in the menu, what it does]
const PRESETS = [
  ['', 'None', 'Already there when the slide appears.'],
  ['fade-up', 'Fade up', 'Fades in while moving up.'],
  ['fade-down', 'Fade down', 'Fades in while moving down.'],
  ['slide-in', 'Slide in from the left', 'Comes in from the left.'],
  ['slide-in-right', 'Slide in from the right', 'Comes in from the right.'],
  ['scale', 'Grow', 'Fades in while growing slightly.'],
  ['fade', 'Fade', 'Fades in without moving.'],
  ['wipe', 'Wipe', 'Uncovered from left to right by a hard edge.'],
  ['wipe-rise', 'Wipe and rise', 'Uncovered by a hard edge while coming up from below.'],
];
const TRANSITIONS = [
  ['', 'Deck default (Rise)', 'Fades in while coming up from below, like every slide that has no transition of its own.'],
  ['morph', 'Morph', 'Everything that is also on the slide before glides to its new place, size and colour. The rest fades. Easiest way: duplicate a slide, change the copy, set Morph on the copy.'],
  ['rise', 'Rise', 'Fades in while coming up from below.'],
  ['drift', 'Drift', 'Fades in while moving in sideways.'],
  ['wipe', 'Wipe', 'Uncovered from the left by a hard edge.'],
  ['cut', 'Cut', 'Appears at once. Only the background moves.'],
  ['fade', 'Fade', 'Fades in without moving.'],
  ['slide', 'Slide', 'Pushes the slide before out to the side.'],
  ['zoom', 'Zoom', 'Grows in from the middle.'],
  ['none', 'None', 'Appears at once.'],
];
const describe = (list, value) => (list.find(([v]) => v === (value || '')) || list[0])[2];
const layoutName = (layout) => (layout ? layout.charAt(0).toUpperCase() + layout.slice(1).replace(/-/g, ' ') : '');
const ZOOMS = [
  ['grow', 'Grow from its place'],
  ['fade', 'Fade in'],
  ['scale', 'Scale up'],
  ['rise', 'Rise from below'],
];
const TEXT_COLORS = [
  ['White', '#ffffff'],
  ['Muted', 'rgba(255, 255, 255, 0.74)'],
  ['Violet tint', '#b9a2fb'],
  ['Violet', '#8b5cf6'],
  ['Black', '#000000'],
];
const FILLS = [
  ['Violet', '#8b5cf6'],
  ['Deep violet', '#4c1d95'],
  ['Indigo', '#1e1b4b'],
  ['White', '#ffffff'],
  ['Black', '#000000'],
];
const WEIGHTS = [['300', 'Light'], ['400', 'Regular'], ['500', 'Medium'], ['600', 'SemiBold'], ['700', 'Bold'], ['800', 'ExtraBold']];
const LANGUAGES = [
  ['javascript', 'JavaScript'], ['typescript', 'TypeScript'], ['xml', 'HTML / XML'], ['css', 'CSS'], ['python', 'Python'],
  ['java', 'Java'], ['csharp', 'C#'], ['cpp', 'C / C++'], ['php', 'PHP'], ['sql', 'SQL'], ['json', 'JSON'], ['bash', 'Shell'], ['plaintext', 'Plain text'],
];

// Font menu entries, each shown in its own typeface.
const fontOptions = () =>
  FONTS.map((font) => {
    const option = h('option', { value: font.key }, font.label);
    option.style.fontFamily = font.family;
    if (font.weight) option.style.fontWeight = font.weight;
    if (font.style) option.style.fontStyle = font.style;
    return option;
  });
const currentFont = (info) => fontKeyFor({ family: info.style.fontFamily, style: info.style.fontStyle, weight: info.style.fontWeight });
const applyFont = (key) => Object.entries(fontStyles(key)).forEach(([prop, value]) => stage.setStyle(prop, value));

// Fields register how to refresh themselves, so values can update while the
// panel stays in place (for example while you drag an element on the slide).
let bindings = [];

function bind(el, read, prop = 'value') {
  bindings.push(() => {
    if (document.activeElement === el) return; // do not fight the user's typing
    const value = read();
    if (value != null && el[prop] !== value) el[prop] = value;
  });
  return el;
}

const field = (label, control) => h('label', { class: 'field' }, label, control);

function numberField(label, read, write, { min, max, step = 1 } = {}) {
  const input = h('input', { type: 'number', step });
  if (min != null) input.min = min;
  if (max != null) input.max = max;
  input.addEventListener('input', () => {
    if (input.value !== '' && Number.isFinite(input.valueAsNumber)) write(input.valueAsNumber);
  });
  return field(label, bind(input, () => String(read())));
}

function selectField(label, options, read, write) {
  const select = h(
    'select',
    { onchange: () => write(select.value) },
    options.map(([value, text]) => h('option', { value }, text)),
  );
  return field(label, bind(select, read));
}

function swatches(label, colors, read, write) {
  const buttons = colors.map(([name, color]) => {
    const button = h('button', { type: 'button', class: 'swatch', title: name, 'aria-label': name, onclick: () => write(color) });
    button.style.background = color;
    bindings.push(() => button.classList.toggle('is-on', sameColor(read(), color)));
    return button;
  });
  return h('div', { class: 'field' }, label, h('div', { class: 'swatches' }, buttons));
}

const probe = document.createElement('span');
function sameColor(a, b) {
  const norm = (c) => {
    probe.style.color = '';
    probe.style.color = c;
    return probe.style.color.replace(/\s+/g, '');
  };
  return norm(a) === norm(b);
}

const button = (text, onclick, extra = {}) => h('button', { type: 'button', class: 'btn', onclick, ...extra }, text);
const group = (title, ...children) => h('section', { class: 'group' }, title && h('p', { class: 'group-title' }, title), children);

// A group that can be folded away. It opens by itself when it matters for
// this selection; once you open or close it yourself, that choice is kept.
const foldChoice = new Map();
function foldGroup(title, openByDefault, ...children) {
  const details = h('details', { class: 'group group-fold' }, h('summary', { class: 'group-title' }, title), children);
  details.open = foldChoice.get(title) ?? openByDefault;
  details.addEventListener('toggle', () => foldChoice.set(title, details.open));
  return details;
}

// The index of the slide a sub-slide belongs to.
function headIndex(index) {
  let i = index;
  while (i > 0 && isSubSlide(state.files[i])) i--;
  return i;
}

// A sub-slide window on its slide: where it is, and the way into its sub-slide.
function windowPanels() {
  const s = () => selection;
  const head = headIndex(state.files.indexOf(state.current));
  const file = state.files.slice(head + 1).find((f) => isSubSlide(f) && slug(f) === selection.subWindow);
  return [
    group('Selected', h('h2', {}, `Sub-slide window${file ? ` · slide ${state.files.indexOf(file) + 1}` : ''}`)),
    group(
      'Position and size',
      h(
        'div',
        { class: 'row' },
        numberField('X', () => s().geo.x, (x) => stage.setGeometry({ x })),
        numberField('Y', () => s().geo.y, (y) => stage.setGeometry({ y })),
        numberField('Width', () => s().geo.w, (w) => stage.setGeometry({ w }), { min: 120 }),
      ),
      h('p', {}, 'The window keeps the 16:9 shape of a slide. In the deck it shows the sub-slide live, and the next click (or a click on it) zooms in.'),
    ),
    group(null, file ? button('Edit this sub-slide', () => select(file)) : h('p', {}, 'No sub-slide uses this window any more.')),
  ];
}

function elementPanels() {
  const s = () => selection;
  if (selection.subWindow != null) return windowPanels();
  const panels = [];

  panels.push(
    group(
      'Selected',
      h('h2', {}, selection.label),
      h(
        'div',
        { class: 'row' },
        selection.text && button('Edit text', () => stage.editText()),
        selection.hasParent && button('Select group', () => stage.selectParent()),
      ),
    ),
  );

  if (selection.box) {
    panels.push(
      group(
        'Position and size',
        h(
          'div',
          { class: 'row' },
          numberField('X', () => s().geo.x, (x) => stage.setGeometry({ x })),
          numberField('Y', () => s().geo.y, (y) => stage.setGeometry({ y })),
          numberField('Width', () => s().geo.w, (w) => stage.setGeometry({ w }), { min: 16 }),
          selection.shape && numberField('Height', () => s().geo.h, (hh) => stage.setGeometry({ h: hh }), { min: 16 }),
        ),
      ),
    );
  } else {
    panels.push(
      group(
        'Position',
        h('p', {}, 'This element belongs to the slide layout. Drag it to nudge it, drag a side handle to change its width, or free it to place it anywhere.'),
        h(
          'div',
          { class: 'row' },
          numberField('Offset X', () => s().offset.dx, (x) => stage.setGeometry({ x })),
          numberField('Offset Y', () => s().offset.dy, (y) => stage.setGeometry({ y })),
          selection.canSetWidth && numberField('Width', () => s().geo.w, (w) => stage.setGeometry({ w }), { min: 40 }),
        ),
        h(
          'div',
          { class: 'row' },
          button('Reset', () => stage.resetOffset()),
          selection.canDetach && button('Free from layout', () => stage.detach()),
        ),
      ),
    );
  }

  if (selection.image) {
    const img = h('img', { class: 'preview-img', alt: '' });
    bindings.push(() => {
      if (img.getAttribute('src') !== s().src) img.src = s().src;
    });
    const alt = h('input', { type: 'text', oninput: () => stage.setImage(null, alt.value) });
    panels.push(
      group('Image', img, button('Replace image', () => openImages('replace')), field('Description (alt text)', bind(alt, () => s().alt))),
    );

    // Click to enlarge: a switch, and the animation it opens with.
    let lastZoom = selection.zoom || 'grow';
    const zoomOn = h('input', { type: 'checkbox', onchange: () => stage.setZoom(zoomOn.checked ? lastZoom : '') });
    const zoomField = selectField(
      'Opens with',
      ZOOMS,
      () => s().zoom || lastZoom,
      (name) => {
        lastZoom = name;
        stage.setZoom(name);
      },
    );
    bindings.push(() => {
      if (s().zoom) lastZoom = s().zoom;
      zoomField.hidden = !s().zoom;
    });
    panels.push(
      foldGroup(
        'Click to enlarge',
        !!selection.zoom,
        h('label', { class: 'check' }, bind(zoomOn, () => !!s().zoom, 'checked'), 'Enlarge this image when clicked'),
        zoomField,
        h('p', {}, 'Works in the deck, not here. Click the image there to open it, click again or press Esc to close.'),
      ),
    );
  }

  if (selection.shape) {
    panels.push(group('Fill', swatches('Colour', FILLS, () => s().style.background, (c) => stage.setStyle('background', c))));
  }

  if (selection.code) panels.push(codePanel());
  if (selection.pdf) panels.push(...pdfPanels());

  // Font, size, alignment and lists are in the Text group of the top bar.
  if (!selection.image && !selection.shape && !selection.code && !selection.pdf) {
    panels.push(
      group(
        'Text',
        selectField(
          'Weight',
          WEIGHTS,
          () => (WEIGHTS.some(([w]) => w === s().style.fontWeight) ? s().style.fontWeight : '400'),
          (v) => stage.setStyle('font-weight', v),
        ),
        swatches('Colour', TEXT_COLORS, () => s().style.color, (c) => stage.setStyle('color', c)),
        h('p', {}, 'While typing: ', h('kbd', {}, 'Ctrl+B'), ' bold, ', h('kbd', {}, 'Ctrl+I'), ' serif italic, ', h('kbd', {}, 'Shift+Enter'), ' new line. Start a line with ', h('kbd', {}, '- '), ' or ', h('kbd', {}, '1. '), ' for a list.'),
      ),
    );
  }

  const anim = (patch) => stage.setAnim({ ...s().anim, ...patch });
  const presetHint = h('p', {});
  bindings.push(() => (presetHint.textContent = describe(PRESETS, s().anim.preset)));
  const stagger = h('input', { type: 'checkbox', onchange: () => anim({ stagger: stagger.checked }) });
  panels.push(
    group(
      'Animation',
      h(
        'div',
        { class: 'row row-main' },
        selectField('Preset', PRESETS, () => s().anim.preset, (preset) => anim({ preset })),
        numberField('Delay (ms)', () => parseFloat(s().anim.delay) || 0, (ms) => anim({ delay: ms ? `${ms}ms` : '' }), { min: 0, step: 20 }),
      ),
      h('label', { class: 'check' }, bind(stagger, () => s().anim.stagger, 'checked'), 'Stagger: animate its children one by one'),
      presetHint,
      button('Play animations', () => stage.play(), { title: 'Plays every animation on this slide, here' }),
    ),
  );

  const morphName = h('input', { type: 'text', spellcheck: false, placeholder: 'none', oninput: () => stage.setMorphName(morphName.value) });
  panels.push(
    foldGroup(
      'Morph',
      slideInfo?.transition === 'morph',
      field('Object name', bind(morphName, () => s().morphName)),
      h('p', {}, 'On a slide with the Morph transition, an object moves into place from the object with the same name on the slide before. Duplicated slides get matching names by themselves. Type the same name on two different objects to morph one into the other.'),
    ),
  );

  panels.push(
    group(
      null,
      h('div', { class: 'row' }, button('Duplicate', () => stage.duplicate(), { title: 'Ctrl+D' })),
    ),
  );
  return panels;
}

// A PDF box: file, the page shown on the slide, and opening on click.
function pdfPanels() {
  const s = () => selection.pdf || {};
  const name = h('p', {});
  bindings.push(() => (name.textContent = decodeURIComponent((s().src || '').split('/').pop())));

  let lastZoom = selection.zoom || 'scale';
  const on = h('input', { type: 'checkbox', onchange: () => stage.setZoom(on.checked ? lastZoom : '') });
  const how = selectField(
    'Opens with',
    ZOOMS.map(([value, label]) => [value, value === 'grow' ? 'Scale up' : label]).filter(([value]) => value !== 'grow'),
    () => (selection.zoom === 'grow' ? 'scale' : selection.zoom || lastZoom),
    (value) => {
      lastZoom = value;
      stage.setZoom(value);
    },
  );
  bindings.push(() => {
    if (selection.zoom) lastZoom = selection.zoom;
    how.hidden = !selection.zoom;
  });

  return [
    group(
      'PDF',
      name,
      button('Replace PDF', () => openImages('replace-pdf')),
      numberField('Page shown on the slide', () => s().page, (page) => stage.setPdf({ page }), { min: 1 }),
    ),
    group(
      'Open when clicked',
      h('label', { class: 'check' }, bind(on, () => !!selection.zoom, 'checked'), 'Open the whole PDF when clicked'),
      how,
      h('p', {}, 'In the deck: scroll to read, Ctrl + scroll or + / - to zoom, Esc to close. Not here: press Present.'),
    ),
  ];
}

// Editing a code block: the code itself is typed here, not on the slide,
// because the slide shows the highlighted version.
function codePanel() {
  const s = () => selection.code || {};
  let timer = 0;
  const area = h('textarea', { class: 'code-area', spellcheck: false, wrap: 'off' });
  area.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => stage.setCode({ text: area.value }), 200);
  });
  area.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    event.preventDefault(); // Tab indents instead of leaving the field
    area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end');
    area.dispatchEvent(new Event('input'));
  });
  const numbers = h('input', { type: 'checkbox', onchange: () => stage.setCode({ lineNumbers: numbers.checked }) });
  return group(
    'Code',
    field('Type or paste your code', bind(area, () => s().text)),
    h(
      'div',
      { class: 'row' },
      selectField('Language', LANGUAGES, () => s().language, (language) => stage.setCode({ language })),
      numberField('Text size (px)', () => selection.style.fontSize, (v) => stage.setStyle('font-size', v + 'px'), { min: 10, max: 80 }),
    ),
    h('label', { class: 'check' }, bind(numbers, () => !!s().lineNumbers, 'checked'), 'Line numbers'),
  );
}

function slidePanels() {
  const s = () => slideInfo;
  const dim = h('input', { type: 'range', min: 0, max: 1, step: 0.02, oninput: () => stage.setSlide('data-bg-dim', dim.value) });
  const notes = h('textarea', { placeholder: 'What you want to say on this slide.', oninput: () => stage.setNotes(notes.value) });
  const sub = !!state.current && isSubSlide(state.current) && state.files.indexOf(state.current) > 0;
  const transitionHint = h('p', {});
  bindings.push(() => (transitionHint.textContent = describe(TRANSITIONS, s().transition)));
  const bgImage = h('img', { class: 'preview-img', alt: '' });
  const removeBg = button('Remove image', () => stage.setSlide('data-background-image', ''));
  bindings.push(() => (removeBg.hidden = !s().image));
  bindings.push(() => {
    bgImage.hidden = !s().image;
    if (s().image && bgImage.getAttribute('src') !== s().image) bgImage.src = s().image;
  });

  return [
    group(
      'Slide',
      h('h2', {}, slideInfo.layout ? `Layout: ${layoutName(slideInfo.layout)}` : 'Slide'),
      h('p', {}, 'Nothing is selected. Click something on the slide, or add a text box, image or rectangle from the bar above.'),
    ),
    sub
      ? group(
          'Sub-slide',
          h('p', {}, `This is a window on slide ${headIndex(state.files.indexOf(state.current)) + 1}. In the deck the click before this zooms into the window until it fills the screen. After the last sub-slide the next click zooms back out to the whole slide, then moves on. Move or resize the window on that slide.`),
          button('Go to its slide', () => select(state.files[headIndex(state.files.indexOf(state.current))])),
        )
      : group(
          'Transition',
          selectField('When this slide appears', TRANSITIONS, () => s().transition, (v) => stage.setSlide('data-transition', v)),
          transitionHint,
          button('Play this slide', () => stage.play({ transition: true }), { title: 'Plays the transition and the animations, here' }),
        ),
    group(
      'Background',
      field('Darkness of the animated background', bind(dim, () => (s().dim === '' ? '0.62' : String(s().dim)))),
      h('div', { class: 'row' }, button('Use deck default', () => stage.setSlide('data-bg-dim', ''))),
      bgImage,
      h(
        'div',
        { class: 'row' },
        button('Full-screen image', () => openImages('background')),
        removeBg,
      ),
    ),
    group('Speaker notes', bind(notes, () => s().notes)),
  ];
}

function codeOnlyPanels() {
  const md = isMarkdown(state.current || '');
  return [
    group(
      'Code only',
      h('h2', {}, md ? 'Markdown slide' : 'Edited as code'),
      h(
        'p',
        {},
        md
          ? 'Markdown slides are edited as text. Convert it to an HTML slide to place text boxes and images by hand.'
          : 'This file is not a single <section>, so it cannot be edited on the slide. Fix it in the Code tab.',
      ),
      h('div', { class: 'row' }, button('Open Code tab', () => setTab('code')), md && button('Convert to HTML', convertMarkdown)),
    ),
  ];
}

function renderInspector(rebuild) {
  if (rebuild) {
    bindings = [];
    const panels = !state.current ? [] : !state.visual ? codeOnlyPanels() : selection ? elementPanels() : slideInfo ? slidePanels() : [];
    inspector.replaceChildren(...panels);
  }
  if (selection || slideInfo) bindings.forEach((refresh) => refresh());
  updateRibbon();
}

// ---- Images ---------------------------------------------------------------

let imageMode = 'insert'; // insert | replace | background | pdf | replace-pdf
const isPdfMode = () => imageMode === 'pdf' || imageMode === 'replace-pdf';
const IMAGE_TYPES = 'image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml';

async function upload(file) {
  const res = await fetch(`/api/assets?name=${enc(file.name)}`, {
    method: 'POST',
    headers: { 'X-Fogya-Upload': '1', 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
  return data.url;
}

function useImage(url) {
  $('image-panel').hidden = true;
  if (imageMode === 'pdf') stage.insert('pdf', { src: url });
  else if (imageMode === 'replace-pdf') stage.setPdf({ src: url, page: 1 });
  else if (imageMode === 'replace') stage.setImage(url);
  else if (imageMode === 'background') {
    stage.setSlide('data-background-image', url);
    stage.setSlide('data-background-size', 'cover');
  } else stage.insert('image', { src: url });
}

// Long file names keep their start and their end, so files that only differ at
// the end ("screenshot-2026-11-17-100218.png") can still be told apart.
const shortName = (name) => (name.length > 24 ? `${name.slice(0, 11)}…${name.slice(-12)}` : name);

async function openImages(mode) {
  imageMode = mode;
  $('image-panel-title').textContent = { insert: 'Add image', replace: 'Replace image', background: 'Full-screen image', pdf: 'Add PDF', 'replace-pdf': 'Replace PDF' }[mode];
  $('image-file').accept = isPdfMode() ? 'application/pdf,.pdf' : IMAGE_TYPES;
  $('image-panel').hidden = false;
  await guard(async () => {
    const res = await fetch('/api/assets');
    const { assets } = await res.json();
    // PDFs in the PDF panel, pictures in the others.
    const files = assets.filter((name) => /\.pdf$/i.test(name) === isPdfMode());
    $('image-grid').replaceChildren(
      ...files.map((name) =>
        h(
          'button',
          { type: 'button', class: 'thumb', title: name, onclick: () => useImage(`/assets/${name}`) },
          isPdfMode() ? h('span', { class: 'thumb-pdf' }, 'PDF') : h('img', { src: `/assets/${name}`, alt: '', loading: 'lazy' }),
          h('span', {}, shortName(name)),
        ),
      ),
      ...(files.length ? [] : [h('p', { class: 'hint' }, isPdfMode() ? 'No PDFs in assets/ yet. Upload one.' : 'No images in assets/ yet. Upload one.')]),
    );
  });
}

$('add-image').addEventListener('click', () => ($('image-panel').hidden || imageMode !== 'insert' ? openImages('insert') : ($('image-panel').hidden = true)));
$('add-pdf').addEventListener('click', () => ($('image-panel').hidden || imageMode !== 'pdf' ? openImages('pdf') : ($('image-panel').hidden = true)));
$('image-close').addEventListener('click', () => ($('image-panel').hidden = true));
$('image-upload').addEventListener('click', () => $('image-file').click());
$('image-file').addEventListener('change', (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) guard(async () => useImage(await upload(file)));
});

// ---- Copy, cut, paste ------------------------------------------------------
// The clipboard lives here, outside the slide, so you can copy on one slide,
// open another and paste. It also survives a reload of the editor.

let clipboard = null;
try {
  clipboard = JSON.parse(sessionStorage.getItem('fogya-clipboard') || 'null');
} catch {
  clipboard = null;
}

function copySelection({ cut = false } = {}) {
  const clip = stage?.copy();
  if (!clip) return;
  clipboard = clip;
  try {
    sessionStorage.setItem('fogya-clipboard', JSON.stringify(clip));
  } catch {
    /* too large to keep across a reload: still works until then */
  }
  if (cut) stage.remove();
  updateRibbon();
  setStatus(cut ? 'Cut' : 'Copied');
}

function pasteClipboard() {
  if (!clipboard || !state.visual) return;
  stage?.paste(clipboard);
}

$('copy').addEventListener('click', () => copySelection());
$('paste').addEventListener('click', pasteClipboard);

// Snapping: remembered between visits.
let snapOn = localStorage.getItem('fogya-snap') !== 'off';

function applySnap() {
  $('snap').title = `Snap is ${snapOn ? 'on' : 'off'}: edges, centres and margins ${snapOn ? 'pull' : 'do not pull'} what you drag. Hold Alt to switch it for one drag.`;
  $('snap').classList.toggle('is-on', snapOn);
  $('snap').setAttribute('aria-pressed', String(snapOn));
  stage?.setSnap(snapOn);
}

$('snap').addEventListener('click', () => {
  snapOn = !snapOn;
  localStorage.setItem('fogya-snap', snapOn ? 'on' : 'off');
  applySnap();
});
applySnap();

$('add-text').addEventListener('click', () => stage?.insert('text'));
$('add-heading').addEventListener('click', () => stage?.insert('heading'));
$('add-rect').addEventListener('click', () => stage?.insert('rect'));
$('add-code').addEventListener('click', () => stage?.insert('code'));
$('del').addEventListener('click', () => stage?.remove());
$('front').addEventListener('click', () => stage?.order('front'));
$('back').addEventListener('click', () => stage?.order('back'));

// ---- Ribbon controls that mirror the selection ------------------------------

$('r-font').append(...fontOptions());
$('r-font').addEventListener('change', () => applyFont($('r-font').value));
$('r-size').addEventListener('input', () => {
  const v = $('r-size').valueAsNumber;
  if (Number.isFinite(v) && v >= 8) stage?.setStyle('font-size', v + 'px');
});
['left', 'center', 'right'].forEach((value) => $('r-' + value).addEventListener('click', () => stage?.setStyle('text-align', value)));
$('r-bullets').addEventListener('click', () => stage?.setList('ul'));
$('r-numbers').addEventListener('click', () => stage?.setList('ol'));

function updateRibbon() {
  const sel = state.visual ? selection : null;
  const textual = !!sel && !sel.image && !sel.shape && !sel.code && !sel.pdf;
  $('copy').disabled = $('del').disabled = !sel;
  $('paste').disabled = !state.visual || !clipboard;
  $('front').disabled = $('back').disabled = !sel?.box;
  for (const id of ['r-font', 'r-size', 'r-left', 'r-center', 'r-right']) $(id).disabled = !textual;
  const set = (el, value) => {
    if (document.activeElement !== el && el.value !== value) el.value = value;
  };
  set($('r-font'), textual ? currentFont(sel) : '');
  set($('r-size'), textual ? String(sel.style.fontSize) : '');
  for (const value of ['left', 'center', 'right']) $('r-' + value).classList.toggle('is-on', textual && sel.style.textAlign === value);
  $('r-bullets').disabled = $('r-numbers').disabled = !sel?.canList;
  $('r-bullets').classList.toggle('is-on', sel?.list === 'ul');
  $('r-numbers').classList.toggle('is-on', sel?.list === 'ol');
}
$('undo').addEventListener('click', () => stage?.undo());
$('revert').addEventListener('click', () => stage?.revert());
$('redo').addEventListener('click', () => stage?.redo());

// Shortcuts also work when the focus is on the editor around the slide.
document.addEventListener('keydown', (event) => {
  if (!stage) return;
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (event.key === 'Escape' && !$('image-panel').hidden) return ($('image-panel').hidden = true);
  if (mod && key === 's') {
    event.preventDefault();
    return save();
  }
  if (event.target.closest('input, textarea, select, .cm-editor')) return;
  if (mod && key === 'z') {
    event.preventDefault();
    event.shiftKey ? stage.redo() : stage.undo();
  } else if (mod && key === 'y') {
    event.preventDefault();
    stage.redo();
  } else if (mod && key === 'c' && selection && !String(window.getSelection())) {
    event.preventDefault();
    copySelection();
  } else if (mod && key === 'x' && selection && !String(window.getSelection())) {
    event.preventDefault();
    copySelection({ cut: true });
  } else if (mod && key === 'v' && clipboard) {
    event.preventDefault();
    pasteClipboard();
  } else if (mod && key === 'd' && selection) {
    event.preventDefault();
    stage.duplicate();
  } else if (event.key === 'Delete' && selection) {
    stage.remove();
  }
});

// ---- Slides: select, list, add, duplicate, delete, reorder ----------------

async function select(file, { reload = false } = {}) {
  if (file === state.current && !reload) return;
  await flushSave();
  if (!file) {
    state.current = null;
    state.text = '';
    $('current-file').textContent = '';
    renderList();
    renderInspector(true);
    return;
  }
  await guard(async () => {
    const text = (await api('GET', `/${enc(file)}`)).content;
    state.current = file;
    state.text = text;
    selection = null;
    slideInfo = null;
    $('current-file').textContent = `slides/${file}`;
    $('present').href = presentLink(file);
    showActiveRow();
    showCode(text);
    setStatus('Saved');
    if (stage) setVisual(stage.open(file, text).visual);
    renderInspector(true);
    // Markdown opens as code. Coming back to a normal slide returns to Design,
    // unless you chose the Code tab yourself.
    if (isMarkdown(file)) {
      if (state.tab !== 'code') autoCode = true;
      setTab('code');
    } else if (autoCode) {
      autoCode = false;
      setTab('design');
    }
  });
}

function tool(name, title, onClick, disabled = false) {
  return h(
    'button',
    {
      type: 'button',
      class: 'tool',
      title,
      'aria-label': title,
      disabled,
      onclick: (e) => {
        e.stopPropagation();
        onClick();
      },
    },
    icon(name),
  );
}

// How a slide is shown in the list: its heading, and the next line of text on
// it, read from the slide in the frame. Slides that share a heading (a
// duplicated slide) are told apart by that second line.
const slug = (file) => stripPrefix(file).replace(/\.(html|md)$/i, '');

// Where Present opens: reveal.js counts a slide's sub-slides downwards, #/4/1 is 5.1.
function presentLink(file) {
  const [h, v = 0] = (slideNumbers(state.files)[file] || '1').split('.').map(Number);
  return v ? `/#/${h - 1}/${v}` : `/#/${h - 1}`;
}
const TEXT = 'h1, h2, h3, h4, p, li, figcaption, th, td';

function slideSummary(file) {
  let section = null;
  try {
    section = frame.contentDocument?.querySelector(`.reveal .slides section[data-file="${CSS.escape(file)}"]`);
  } catch {
    section = null;
  }
  if (!section) return { title: slug(file), detail: '' };
  const texts = [...section.querySelectorAll(TEXT)]
    .filter((el) => !el.closest('aside.notes') && !el.parentElement.closest(TEXT))
    .map((el) => el.textContent.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const heading = [...section.querySelectorAll('h1, h2, h3')].find((el) => !el.closest('aside.notes'));
  const title = heading?.textContent.replace(/\s+/g, ' ').trim() || texts[0] || slug(file);
  return { title, detail: texts.find((t) => t !== title) || '' };
}

function updateTitles() {
  for (const row of listEl.children) {
    const { title, detail } = slideSummary(row.dataset.file);
    const name = row.querySelector('.slide-title');
    const sub = row.querySelector('.slide-detail');
    // No second line of text: the file name tells it apart instead.
    const second = detail || slug(row.dataset.file);
    if (name.textContent !== title) name.textContent = title;
    if (sub.textContent !== second) sub.textContent = second;
    sub.classList.toggle('is-file', !detail);
    row.setAttribute('aria-label', `${row.querySelector('.slide-num').textContent}. ${title}${detail ? `, ${detail}` : ''}`);
  }
}

let titleTimer = 0;
const updateTitlesSoon = (ms = 300) => {
  clearTimeout(titleTimer);
  titleTimer = setTimeout(updateTitles, ms);
};

// Opening another slide only moves the highlight; the list stays as it is,
// scroll position included. Rebuilt only when the rows no longer match the files.
function showActiveRow() {
  const rows = [...listEl.children];
  if (rows.length !== state.files.length || rows.some((row, i) => row.dataset.file !== state.files[i])) return renderList();
  for (const row of rows) {
    const active = row.dataset.file === state.current;
    row.classList.toggle('is-active', active);
    row.tabIndex = active ? 0 : -1;
    if (active) row.setAttribute('aria-current', 'true');
    else row.removeAttribute('aria-current');
  }
  if (!state.current && rows[0]) rows[0].tabIndex = 0;
  listEl.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
}

function renderList() {
  // Numbered straight through, sub-slides included, the way the deck counts them.
  const subs = state.files.filter((f, i) => i > 0 && isSubSlide(f)).length;
  $('count').textContent = `(${state.files.length})`;
  $('count').title = subs ? `${state.files.length} slides, ${subs} of them sub-slides` : `${state.files.length} slides`;
  // Rebuilding empties the list for a moment, which would throw its scroll
  // back to the top: keep it where it was.
  const scroll = listEl.scrollTop;
  listEl.replaceChildren(
    ...state.files.map((file, index) => {
      const active = file === state.current;
      const sub = isSubSlide(file) && index > 0;
      const row = h(
        'li',
        { class: `slide-row${active ? ' is-active' : ''}${sub ? ' is-sub' : ''}`, tabIndex: active ? 0 : -1, draggable: true, title: `slides/${file}` },
        h('span', { class: 'slide-num' }, String(index + 1).padStart(2, '0')),
        h('span', { class: 'slide-name' }, h('span', { class: 'slide-title' }), h('span', { class: 'slide-detail' })),
        h(
          'span',
          { class: 'slide-tools' },
          tool('up', sub ? 'Move up' : 'Move up, with its sub-slides', () => moveBy(index, -1), index === 0),
          tool('down', sub ? 'Move down' : 'Move down, with its sub-slides', () => moveBy(index, 1), index === state.files.length - 1),
          sub
            ? tool('outdent', 'Make it a slide of its own', () => nest(file, false))
            : tool('indent', 'Make it a sub-slide of the slide above', () => nest(file, true), index === 0),
          tool('copy', 'Duplicate slide', () => duplicate(file)),
          tool('delete', 'Delete slide', () => remove(file)),
        ),
      );
      if (active) row.setAttribute('aria-current', 'true');
      row.dataset.file = file;
      row.addEventListener('click', () => select(file));
      row.addEventListener('keydown', (e) => {
        if (e.target !== row) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          select(file);
          return;
        }
        // Arrow keys, Home and End walk the list and open the slide.
        const to = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: state.files.length - 1 }[e.key];
        if (to == null || to < 0 || to >= state.files.length) return;
        e.preventDefault();
        select(state.files[to]).then(() => listEl.children[to]?.focus());
      });
      return row;
    }),
  );
  // Headings first: rows without them are shorter, and the scroll would land wrong.
  updateTitles();
  listEl.scrollTop = scroll;
  // The open slide stays in view (after the arrow keys, a move or a new slide).
  listEl.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  // Nothing open yet: the first row is where Tab lands.
  if (!listEl.querySelector('[tabindex="0"]') && listEl.firstElementChild) listEl.firstElementChild.tabIndex = 0;
  updateTitlesSoon(600); // the frame may still be swapping in changed slides
}

// After the server renames files (numbers change), re-open ours under its new name.
async function reopen(file) {
  state.current = null;
  await select(file);
}

// The rows that move together: a slide with its sub-slides, or one sub-slide.
function blockAt(index) {
  if (isSubSlide(state.files[index])) return [index, index];
  let end = index;
  while (end + 1 < state.files.length && isSubSlide(state.files[end + 1])) end++;
  return [index, end];
}

function headOf(index) {
  let i = index;
  while (i > 0 && isSubSlide(state.files[i])) i--;
  return i;
}

// One step up or down. A slide jumps over the whole slide (and sub-slides) next
// to it, taking its own sub-slides along. A sub-slide moves one row; past the
// edge of its slide it becomes a sub-slide of the neighbouring slide.
function moveBy(index, dir) {
  const [start, end] = blockAt(index);
  if (start === end && isSubSlide(state.files[index])) return move(index, index + dir);
  if (dir < 0) return start > 0 && move(start, headOf(start - 1), end);
  if (end + 1 >= state.files.length) return;
  const [, nextEnd] = blockAt(end + 1);
  return move(start, nextEnd - end + start, end);
}

// Moves the rows from..last (default: one row) so the first lands at `to`,
// counted in the list without the moved rows.
async function move(from, to, last = from) {
  if (to < 0 || to > state.files.length - (last - from + 1) || from === to) return;
  await flushSave();
  const order = [...state.files];
  order.splice(to, 0, ...order.splice(from, last - from + 1));
  await reorder(order);
}

async function reorder(order) {
  await guard(async () => {
    const result = await api('POST', '/_reorder', { order });
    stage?.renamed(result.renamed);
    const current = result.renamed[state.current] || state.current;
    state.files = result.slides;
    await reopen(current);
  });
}

// Turns a slide into a sub-slide of the slide above it, or back into a slide.
async function nest(file, sub) {
  await flushSave();
  await guard(async () => {
    const result = await api('POST', `/${enc(file)}/nest`, { sub });
    stage?.renamed(result.renamed);
    const current = result.renamed[state.current] || state.current;
    state.files = result.slides || (await api('GET')).slides;
    await reopen(current);
  });
}

async function duplicate(file) {
  // Name the slide's objects first, so Morph can follow them into the copy.
  if (file !== state.current) await select(file);
  if (state.visual) stage?.ensureMorphIds();
  await flushSave();
  await guard(async () => {
    const created = await api('POST', `/${enc(file)}/duplicate`, {});
    state.files = (await api('GET')).slides;
    await reopen(created.file);
  });
}

async function remove(file) {
  if (!window.confirm(`Delete ${file}?\nIt is moved to slides/.trash, not erased.`)) return;
  await flushSave();
  await guard(async () => {
    const before = [...state.files];
    const index = before.indexOf(file);
    await api('DELETE', `/${enc(file)}`, {});
    state.files = (await api('GET')).slides;
    // Files after the deleted one were renumbered: find ours by position.
    const survivors = before.filter((f) => f !== file);
    const next = state.current === file ? Math.min(index, state.files.length - 1) : survivors.indexOf(state.current);
    await reopen(state.files[next] || null);
  });
}

$('new-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('new-name');
  const sub = event.submitter?.value === 'sub' && !!state.current;
  guard(async () => {
    await flushSave();
    const created = await api('POST', '', { name: input.value.trim(), ext: 'html', after: state.current, sub });
    input.value = '';
    state.files = (await api('GET')).slides;
    await reopen(created.file);
  });
});

async function convertMarkdown() {
  const file = state.current;
  if (!file || !isMarkdown(file)) return;
  await flushSave();
  await guard(async () => {
    const name = stripPrefix(file).replace(/\.md$/i, '');
    const content = `${toSectionHtml(file, state.text)}\n`;
    const created = await api('POST', '', { name, ext: 'html', after: file, content, sub: isSubSlide(file) });
    await api('DELETE', `/${enc(file)}`, {});
    state.files = (await api('GET')).slides;
    const at = state.files.findIndex((f) => stripPrefix(f) === stripPrefix(created.file));
    setTab('design');
    await reopen(state.files[at]);
  });
}

// ---- Drag to reorder ------------------------------------------------------

let dragFrom = -1;

const rowAt = (event) => event.target.closest?.('.slide-row');
const clearDrop = () =>
  listEl.querySelectorAll('.is-drop-before, .is-drop-after').forEach((el) => el.classList.remove('is-drop-before', 'is-drop-after'));

listEl.addEventListener('dragstart', (event) => {
  const row = rowAt(event);
  if (!row) return;
  dragFrom = state.files.indexOf(row.dataset.file);
  row.classList.add('is-dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', row.dataset.file);
});

listEl.addEventListener('dragover', (event) => {
  const row = rowAt(event);
  if (!row || dragFrom === -1) return;
  event.preventDefault();
  clearDrop();
  const box = row.getBoundingClientRect();
  row.classList.add(event.clientY < box.top + box.height / 2 ? 'is-drop-before' : 'is-drop-after');
});

listEl.addEventListener('drop', (event) => {
  const row = rowAt(event);
  if (!row || dragFrom === -1) return;
  event.preventDefault();
  const box = row.getBoundingClientRect();
  let to = state.files.indexOf(row.dataset.file) + (event.clientY < box.top + box.height / 2 ? 0 : 1);
  const [from, last] = blockAt(dragFrom);
  // A slide (with its sub-slides) lands between slides, never inside another slide's sub-slides.
  if (from !== last || !isSubSlide(state.files[from])) while (to < state.files.length && isSubSlide(state.files[to])) to++;
  dragFrom = -1;
  clearDrop();
  if (to >= from && to <= last + 1) return; // dropped onto itself
  move(from, to > last ? to - (last - from + 1) : to, last);
});

listEl.addEventListener('dragend', () => {
  dragFrom = -1;
  clearDrop();
  listEl.querySelectorAll('.is-dragging').forEach((el) => el.classList.remove('is-dragging'));
});

// ---- Start ----------------------------------------------------------------

window.addEventListener('beforeunload', (event) => {
  if (saveTimer) {
    save();
    event.preventDefault();
  }
});

// Slides added, removed or renamed outside the editor (for example in VS Code).
if (import.meta.hot) {
  import.meta.hot.on('slides:files', ({ slides }) => {
    const same = slides.length === state.files.length && slides.every((f, i) => f === state.files[i]);
    if (same) return;
    state.files = slides;
    renderList();
  });
}

setVisual(false);
guard(async () => {
  state.files = (await api('GET')).slides;
  renderList();
  const wanted = new URLSearchParams(location.search).get('file');
  await select(state.files.includes(wanted) ? wanted : state.files[0] || null);
  // The frame may have finished loading before this script did.
  if (!stage && frame.contentWindow.fogyaStage) attachStage();
});
