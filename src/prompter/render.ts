/**
 * Turns plain-text / light-markdown scripts into prompter DOM.
 *
 * - Blank lines separate paragraphs; a visible pause marker is drawn between them.
 * - Single newlines become line breaks.
 * - `**bold**` becomes <strong> (may span sentences).
 * - Every sentence is wrapped in a `.s` span so we can jump between sentences
 *   and remember the reading position independently of font size.
 *
 * All text is inserted as text nodes — script content is never parsed as HTML.
 */

const SENTENCE_RE = /[^.!?…\n]*(?:[.!?…]+["'”’)\]]*|\n|$)\s*/g;

export interface Rendered {
  /** One element per sentence, in document order. */
  sentences: HTMLElement[];
  /** Marker placed after the last line; its offsetTop is the end of the text. */
  end: HTMLElement;
}

export function renderScript(container: HTMLElement, body: string): Rendered {
  const sentences: HTMLElement[] = [];
  const frag = document.createDocumentFragment();
  let bold = false;

  const paragraphs = body
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  paragraphs.forEach((para, pi) => {
    if (pi > 0) {
      const pause = document.createElement("div");
      pause.className = "pause";
      pause.setAttribute("aria-hidden", "true");
      frag.append(pause);
    }
    const p = document.createElement("p");
    for (const raw of para.match(SENTENCE_RE) ?? []) {
      if (!raw) continue;
      const span = document.createElement("span");
      span.className = "s";
      // Split on ** to toggle bold; bold state carries across sentences.
      const parts = raw.split("**");
      parts.forEach((part, i) => {
        if (i > 0) bold = !bold;
        if (!part) return;
        appendText(bold ? span.appendChild(document.createElement("strong")) : span, part);
      });
      if (span.childNodes.length) {
        p.append(span);
        sentences.push(span);
      }
    }
    frag.append(p);
    // An unclosed ** should not bleed into the next paragraph.
    bold = false;
  });

  const end = document.createElement("div");
  end.className = "end";
  frag.append(end);

  container.replaceChildren(frag);
  return { sentences, end };
}

/** Append text, turning single newlines into <br>. */
function appendText(el: HTMLElement, text: string) {
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (i > 0) el.append(document.createElement("br"));
    if (line) el.append(document.createTextNode(line));
  });
}
