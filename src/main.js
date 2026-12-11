import Reveal from 'reveal.js';
import Notes from 'reveal.js/plugin/notes';
import Highlight from 'reveal.js/plugin/highlight';

import 'reveal.js/reset.css';
import 'reveal.js/reveal.css';
import './styles/fonts.css';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layouts.css';
import './styles/code-theme.css';
import './styles/animations.css';
import './styles/pdf.css';

import slides from 'virtual:slides';
import { createBackground } from './background/background.js';
import backgroundConfig from './background/config.js';
import { morphConfig, prepareMorph, wireMorph } from './morph.js';
import { prepareZoom, wireZoom } from './zoom.js';
import { preparePdfs, wirePdfViewer } from './pdf.js';
import { groupSlides, stripPrefix } from '../plugins/slide-format.js';

const params = new URLSearchParams(location.search);
const isExport = params.has('export'); // used by `npm run pdf`
const isEdit = params.has('edit'); // the stage inside /editor
if (isExport || isEdit) document.documentElement.classList.add('no-motion');

const slidesEl = document.querySelector('.reveal .slides');

// --- Build the slides from the files in /slides ----------------------------

function sectionsFor(file, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const sections = [...tpl.content.children].filter((el) => el.tagName === 'SECTION');
  sections.forEach((s) => s.setAttribute('data-file', file));
  return sections;
}

// Puts `next` into `parent` in order, without moving nodes that are already in
// their place (moving the slide being edited would end typing in it).
function syncChildren(parent, next) {
  [...parent.children].forEach((child) => !next.includes(child) && child.remove());
  next.forEach((node, i) => {
    if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
  });
}

/**
 * A slide with sub-slides becomes a reveal.js stack: one <section> holding the
 * slide and its sub-slides, which the deck shows one below the other (5, 5.1,
 * 5.2). The stack takes the slide's transition, so arriving at slide 5 looks
 * the same with or without sub-slides. `keep(slide)` may return sections that
 * are already on the page, to reuse instead of new ones.
 */
function buildSlides(list, keep = () => null) {
  const stacks = new Map([...slidesEl.querySelectorAll(':scope > section.stack[data-stack]')].map((s) => [s.dataset.stack, s]));
  return groupSlides(list).flatMap(({ head, subs }) => {
    const own = (s) => keep(s) || sectionsFor(s.file, s.html);
    if (!subs.length) return own(head);
    const stack = stacks.get(head.file) || document.createElement('section');
    stack.classList.add('stack');
    stack.dataset.stack = head.file;
    const children = [...own(head), ...subs.flatMap(own)];
    const transition = children[0]?.getAttribute('data-transition');
    if (transition) stack.setAttribute('data-transition', transition);
    else stack.removeAttribute('data-transition');
    syncChildren(stack, children);
    return [stack];
  });
}

// --- Sub-slide windows ---------------------------------------------------------
// Each sub-slide is drawn as a small window on its slide, where a
// <figure class="box sub-window" data-sub="name"> box says. This measures the
// boxes and sets the transforms src/styles/animations.css (2b) uses: --place
// shrinks a sub-slide into its window, --cam-N moves the camera so window N
// fills the screen. Sizes are px on the 1920x1080 stage, as everywhere.

const STAGE_W = 1920;
const subName = (file) => stripPrefix(file || '').replace(/\.(html|md)$/i, '');
const px = (n) => `${Math.round(n * 100) / 100}px`;

function layoutWindows() {
  for (const stack of slidesEl.querySelectorAll(':scope > section.stack')) {
    const [head, ...subs] = stack.children;
    stack.classList.add('has-windows');
    const boxes = [...head.querySelectorAll('.sub-window')];
    const used = new Set();
    subs.forEach((sub, i) => {
      const box = boxes.find((b) => b.dataset.sub === subName(sub.dataset.file));
      if (box) used.add(box);
      // The box's own left / top / width are stage px, and can be read even
      // while reveal.js has the slide hidden. No box (yet): a column on the right.
      const num = (value, fallback) => (Number.isFinite(parseFloat(value)) ? parseFloat(value) : fallback);
      const x = num(box?.style.left, STAGE_W - 128 - 480);
      const y = num(box?.style.top, 112 + (i % 3) * 302);
      const w = Math.max(120, num(box?.style.width, 480));
      const s = w / STAGE_W;
      sub.style.setProperty('--s', String(s));
      sub.style.setProperty('--place', `translate(${px(x)}, ${px(y)}) scale(${s})`);
      stack.style.setProperty(`--cam-${i + 1}`, `translate(${px(-x / s)}, ${px(-y / s)}) scale(${1 / s})`);
    });
    // A box whose sub-slide is gone shows nothing in the deck.
    boxes.forEach((b) => b.classList.toggle('is-orphan', !used.has(b)));
  }
}

// In the editor the boxes are dragged and resized: the windows follow.
let windowFrame = 0;
const windowWatch = new MutationObserver(() => {
  cancelAnimationFrame(windowFrame);
  windowFrame = requestAnimationFrame(layoutWindows);
});
if (isEdit) windowWatch.observe(slidesEl, { subtree: true, attributes: true, attributeFilter: ['style', 'data-sub'] });

// In the deck a click on a window zooms into its sub-slide.
slidesEl.addEventListener('click', (event) => {
  const box = !isEdit && event.target.closest?.('.sub-window');
  const stack = box?.closest('section.stack');
  if (!stack) return;
  const sub = [...stack.children].slice(1).find((s) => subName(s.dataset.file) === box.dataset.sub);
  if (!sub) return;
  const { h, v } = deck.getIndices(sub);
  deck.slide(h, v);
});

function renderSlides(list, keep) {
  syncChildren(slidesEl, buildSlides(list, keep));
  layoutWindows();
  prepareMorph(slidesEl);
  if (!isEdit) prepareZoom(slidesEl);
  preparePdfs(slidesEl);
}

renderSlides(slides);

// --- reveal.js -------------------------------------------------------------

const css = getComputedStyle(document.documentElement);
const defaultTransition = css.getPropertyValue('--slide-transition').trim() || 'fade';

const deck = new Reveal(document.querySelector('.reveal'), {
  // Fixed 16:9 stage. reveal.js scales it to the window.
  width: 1920,
  height: 1080,
  margin: 0,
  minScale: 0.05,
  maxScale: 4,
  center: false,
  display: 'grid',

  hash: true,
  controls: false,
  progress: true,
  slideNumber: 'c/t', // sub-slides are counted like any other slide
  navigationMode: 'linear', // clicker next/previous walks every slide
  transition: defaultTransition, // set in src/styles/animations.css
  backgroundTransition: 'fade',
  hideCursorTime: 2500,
  pdfSeparateFragments: false,
  // Never switch to reveal's scrolling "mobile" view: the deck is a fixed stage,
  // also when it is shown small (for example inside the editor).
  scrollActivationWidth: null,

  // Morph (data-transition="morph"), see src/morph.js. Off while editing and
  // for people who asked their system for less motion.
  ...morphConfig({ enabled: !isEdit && !isExport && !window.matchMedia('(prefers-reduced-motion: reduce)').matches }),

  // Next / previous keys (the clicker sends PageDown / PageUp) go through
  // goNext / goPrev, which zoom back out of sub-slides before moving on.
  keyboard: {
    34: goNext, // PageDown
    78: goNext, // N
    39: goNext, // right arrow
    33: goPrev, // PageUp
    80: goPrev, // P
    37: goPrev, // left arrow
    32: (e) => (e.shiftKey ? goPrev(e) : goNext(e)), // Space, Shift+Space
  },

  // While editing, keys and clicks belong to the editor, not to navigation.
  ...(isEdit && { keyboard: false, touch: false, overview: false, hideInactiveCursor: false }),

  plugins: [Notes, Highlight],
});

// --- Background: frozen on a slide, moves only on a slide change ------------

const background = createBackground(document.getElementById('bg'), backgroundConfig);

function applySlideState(slide = deck.getCurrentSlide(), { immediate = false } = {}) {
  if (!slide) return;
  document.body.dataset.layout = slide.dataset.layout || '';

  // Forward raises the slide number, back lowers it; the background follows.
  background.setSlide(deck.getSlidePastCount(slide), { immediate: immediate || isExport });

  // Flat black scrim over the background: config default or data-bg-dim.
  const dim = slide.dataset.bgDim ?? backgroundConfig.dim;
  document.documentElement.style.setProperty('--bg-dim', dim);
}

function highlightCode(root = slidesEl) {
  const plugin = deck.getPlugin('highlight');
  root.querySelectorAll('pre code:not(.hljs)').forEach((block) => {
    // The plugin only trims on first load, so hot swapped slides are trimmed here.
    if (block.hasAttribute('data-trim')) block.innerHTML = block.innerHTML.trim();
    plugin.highlightBlock(block);
  });
}

deck.on('slidechanged', (e) => applySlideState(e.currentSlide));

// --- Sub-slides: zoom back out before moving on -------------------------------
// The clicker goes 9 -> its sub-slides -> back out to the whole of 9 -> 10. Going
// back mirrors it: 10 -> the whole of 9 -> its last sub-slide -> ... -> 9 -> 8.
// `zoomedOut` is the slide we are showing again after its sub-slides.

let zoomedOut = null;
const subCount = (h) => Math.max(0, (deck.getHorizontalSlides()[h]?.querySelectorAll(':scope > section').length || 1) - 1);
const showWhole = (h) => {
  deck.slide(h, 0);
  zoomedOut = h;
};

deck.on('slidechanged', () => {
  const { h, v } = deck.getIndices();
  if (h !== zoomedOut || v !== 0) zoomedOut = null;
});

function goNext(event) {
  const { h, v } = deck.getIndices();
  const skipFragments = !!event?.altKey;
  if (!skipFragments && deck.availableFragments().next) return deck.next();
  const subs = subCount(h);
  if (subs && v === subs) return showWhole(h); // last sub-slide: zoom out first
  if (subs && v === 0 && zoomedOut === h) return h + 1 < deck.getHorizontalSlides().length && deck.slide(h + 1, 0);
  return deck.next({ skipFragments });
}

function goPrev(event) {
  const { h, v } = deck.getIndices();
  const skipFragments = !!event?.altKey;
  if (!skipFragments && deck.availableFragments().prev) return deck.prev();
  if (v === 0 && zoomedOut === h) return deck.slide(h, subCount(h)); // back into the last sub-slide
  if (v === 0 && h > 0 && subCount(h - 1)) return showWhole(h - 1); // arriving from the slide after
  return deck.prev({ skipFragments });
}
wireMorph(deck);
if (!isEdit && !isExport) wireZoom(deck, slidesEl); // click an image to enlarge it
if (!isEdit && !isExport) wirePdfViewer(deck, slidesEl); // click a PDF to read it

// --- Swap slides in place (hot reload, editor) -----------------------------

function refresh() {
  const { h, v, f } = deck.getIndices();
  prepareMorph(slidesEl);
  if (!isEdit) prepareZoom(slidesEl);
  preparePdfs(slidesEl);
  deck.sync();
  highlightCode();
  const last = deck.getHorizontalSlides().length - 1;
  deck.slide(Math.max(0, Math.min(h, last)), v, f);
  layoutWindows();
  applySlideState();
}

function gotoFile(file) {
  const target = slidesEl.querySelector(`section[data-file="${CSS.escape(file)}"]`);
  if (!target) return;
  const { h, v } = deck.getIndices(target);
  deck.slide(h, v);
}

let stage = null; // the editing layer, only inside /editor

deck.initialize().then(async () => {
  applySlideState(undefined, { immediate: true });

  if (isEdit) {
    const { initStage } = await import('./editor/stage.js');
    stage = initStage({ deck, slidesEl, sectionsFor, renderSlides, refresh, gotoFile, applySlideState });
    window.fogyaStage = stage;
    window.parent?.postMessage({ type: 'fogya:ready' }, location.origin);
  }
});

if (import.meta.hot) {
  import.meta.hot.accept('virtual:slides', (mod) => {
    if (!mod) return;
    // The editor keeps the slide being edited as it is and swaps the rest.
    if (stage) return stage.onDisk(mod.default);
    renderSlides(mod.default);
    refresh();
  });
}

// Handy in the console: deck.next(), background.state
window.deck = deck;
window.background = background;
if (isExport) window.Reveal = deck; // decktape (npm run pdf) looks for this name
