// Turns the source of one slide file into the HTML of one <section>.
// Shared by the Vite plugin (Node) and the live preview (browser).
import { marked } from 'marked';

const escapeAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');

export function isMarkdown(file) {
  return /\.md$/i.test(file);
}

export function toSectionHtml(file, source) {
  if (!isMarkdown(file)) {
    const html = source.trim();
    // A slide file normally holds its own <section>. Loose content is wrapped.
    return /^(<!--[\s\S]*?-->\s*)*<section[\s>]/i.test(html) ? html : `<section>\n${html}\n</section>`;
  }

  let md = source;
  let attrs = 'data-layout="markdown"';

  // <!-- .slide: data-transition="fade" data-bg-dim="0.5" -->
  md = md.replace(/<!--\s*\.slide:\s*([\s\S]*?)\s*-->/, (_, a) => {
    attrs = /data-layout=/.test(a) ? a : `${attrs} ${a}`;
    return '';
  });

  // Everything after a line starting with "Note:" becomes speaker notes.
  let notes = '';
  const noteAt = md.search(/^Notes?:/im);
  if (noteAt !== -1) {
    notes = md.slice(noteAt).replace(/^Notes?:/i, '').trim();
    md = md.slice(0, noteAt);
  }

  const body = marked.parse(md.trim());
  const aside = notes ? `\n<aside class="notes">${marked.parse(notes)}</aside>` : '';
  return `<section ${attrs}>\n<div class="md">\n${body}</div>${aside}\n</section>`;
}

export function toSlide(file, source) {
  return { file, html: toSectionHtml(file, source), fileAttr: escapeAttr(file) };
}

// ---- Sub-slides ---------------------------------------------------------------
// A slide file is numbered "05-name.html". A sub-slide, a slide inside slide 5,
// is "05.1-name.html", "05.2-name.html" ... It comes right after its slide, and
// the deck shows it as 5.1, 5.2.

const PREFIX_RE = /^(\d+)(?:\.(\d+))?[-_]?/;

/** The name without its number: "05.1-results.html" -> "results.html". */
export const stripPrefix = (file) => file.replace(PREFIX_RE, '');

/** True for "05.1-name.html". */
export const isSubSlide = (file) => !!PREFIX_RE.exec(file)?.[2];

/** Order of slide files: by number, sub-slides after their slide. */
export function compareSlideFiles(a, b) {
  const pa = PREFIX_RE.exec(a);
  const pb = PREFIX_RE.exec(b);
  const main = (p) => (p ? Number(p[1]) : Infinity);
  const sub = (p) => (p?.[2] ? Number(p[2]) : 0);
  return main(pa) - main(pb) || sub(pa) - sub(pb) || a.localeCompare(b, 'en', { numeric: true });
}

/**
 * Groups an ordered list of slide files (or { file } objects) into slides with
 * their sub-slides: [{ head, subs: [] }]. A sub-slide with no slide before it
 * counts as a slide of its own.
 */
export function groupSlides(list) {
  const groups = [];
  for (const item of list) {
    const file = typeof item === 'string' ? item : item.file;
    if (isSubSlide(file) && groups.length) groups.at(-1).subs.push(item);
    else groups.push({ head: item, subs: [] });
  }
  return groups;
}

/** How the deck numbers each file: { "05-a.html": "5", "05.1-b.html": "5.1" }. */
export function slideNumbers(files) {
  const numbers = {};
  groupSlides(files).forEach(({ head, subs }, i) => {
    numbers[head] = String(i + 1);
    subs.forEach((sub, k) => (numbers[sub] = `${i + 1}.${k + 1}`));
  });
  return numbers;
}
