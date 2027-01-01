import type { MIMEType } from "node:util";
import { Parser } from "htmlparser2";
import { failure } from "./page-request.js";

const MAX_TITLE = 300;
const MAX_DESCRIPTION = 500;
const MAX_TEXT = 20_000;
const MIN_LETTERS = 100;
const MAX_DEPTH = 512;
const MAX_PARSE_MS = 50;
const PIECE_LENGTH = 16_384;
const EVENTS_PER_CLOCK_READ = 8;
const META_CHARSET_BYTES = 1_024;

const names = (list: string): ReadonlySet<string> => new Set(list.split(" "));

const EXCLUDED = names(
  "script style noscript template svg nav footer aside button select textarea datalist label legend " +
    "iframe object canvas audio video",
);
const STARTS_NEW_LINE = names(
  "address article blockquote body br caption center dd details dialog div dl dt fieldset figcaption figure form " +
    "h1 h2 h3 h4 h5 h6 header hgroup hr li main menu ol p pre search section summary table tbody td tfoot th thead tr ul",
);

// Which open elements stop an end tag from reaching an element outside them, from
// "has an element in scope" and "any other end tag" in the HTML standard:
// https://html.spec.whatwg.org/multipage/parsing.html
const TABLE_PARTS = names("caption table tbody td tfoot th thead tr");
const BLOCKS_MOST_ENDS = names(
  "applet caption marquee table td th annotation-xml mi mn mo ms mtext desc foreignobject",
);
const BLOCKS_LIST_ITEM_END: ReadonlySet<string> = new Set([...BLOCKS_MOST_ENDS, "ol", "ul"]);
const ENDS_THROUGH_OTHERS = names(
  "address applet article aside blockquote button center dd details dialog dir div dl dt fieldset figcaption figure " +
    "footer h1 h2 h3 h4 h5 h6 header hgroup listing main marquee menu nav object ol p pre search section select summary ul",
);
const BLOCKS_INLINE_END: ReadonlySet<string> = new Set([...BLOCKS_MOST_ENDS, ...ENDS_THROUGH_OTHERS, ...STARTS_NEW_LINE]);

// Elements a browser reads as raw text, so that only their own end tag counts. The
// parser reads tags inside them when it still believes it is inside <svg> or <math>.
const RAW_TEXT = names("noembed noframes plaintext title xmp");

// Elements the parser misreads inside <math>, where no real page has them.
const MISREAD_IN_MATH = names("form plaintext title");

// The only elements that </form> also ends. It leaves any other one open.
const ENDS_WITH_FORM = names("dd dt li optgroup option p rp rt");

const HEADINGS = names("h1 h2 h3 h4 h5 h6");

// Elements that never have an end tag, and <svg/>, which may be written without one.
// The parser also accepts <nav/> in some places where a browser leaves it open.
const CLOSES_ITSELF = names("area base br col embed hr img input link meta source svg track wbr");

// Control characters, and "tag" characters: an invisible copy of ASCII that can
// carry instructions a person would never see.
const INVISIBLE = /(?!\s)\p{Cc}|[\u{E0000}-\u{E007F}]/gu;

type PageText = { ok: true; title: string; description: string; text: string };

/**
 * Turns a fetched page into bounded text. The page is hostile input: nothing in
 * it is trusted, run or logged. `now` is replaced only by tests.
 */
export function extractPageText(
  contentType: MIMEType,
  body: Buffer,
  now: () => number = () => performance.now(),
): PageText | ReturnType<typeof failure> {
  const startedAt = now();
  const isPlain = contentType.essence === "text/plain";
  const source = decode(contentType, body, isPlain).replace(INVISIBLE, "");
  const page = isPlain ? readPlain(source) : readHtml(source, () => now() - startedAt > MAX_PARSE_MS);
  const letters = `${page.description}${page.text}`.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  return letters < MIN_LETTERS ? failure("page_unsupported", "not enough text") : { ok: true, ...page };
}

function readPlain(source: string) {
  const text = collector(MAX_TEXT);
  text.add(source);
  return { title: "", description: "", text: text.value() };
}

// Reads the page as a stream of events, without building a tree. pause() is the
// parser's own way to stop: it takes effect inside a callback. A timer could not
// fire while this runs, so the clock is read between events and between pieces.
// One piece that causes no events, such as part of a comment, is not interrupted.
function readHtml(source: string, isOutOfTime: () => boolean) {
  const title = collector(MAX_TITLE);
  const description = collector(MAX_DESCRIPTION);
  const text = collector(MAX_TEXT);
  const hiding = hiddenElements();
  let depth = 0;
  let mathDepth = 0;
  let events = 0;
  let openedAt = -1;
  let titleIsOpen = false;
  let titleIsDone = false;
  let stopped = false;

  const stopIf = (condition: boolean) => {
    if (!condition) return;
    stopped = true;
    parser.pause();
  };
  const countEvent = () => stopIf(++events % EVENTS_PER_CLOCK_READ === 0 && isOutOfTime());

  const parser = new Parser({
    onopentag(rawName, attributes) {
      const name = rawName.toLowerCase(); // inside <svg> the parser restores mixed case
      openedAt = parser.endIndex;
      hiding.open(name, EXCLUDED.has(name) || Object.hasOwn(attributes, "hidden"));
      if (STARTS_NEW_LINE.has(name) || EXCLUDED.has(name)) text.newLine();
      if (!hiding.isActive()) {
        if (name === "meta" && attributes.name?.toLowerCase() === "description" && !description.value()) {
          description.add(attributes.content ?? "");
        }
      }
      if (name === "math") mathDepth++;
      stopIf(++depth > MAX_DEPTH);
      if (name === "title" && !hiding.isActive()) titleIsOpen = true;
      countEvent();
    },
    ontext(piece) {
      if (!hiding.isActive()) {
        if (!titleIsOpen) text.add(piece);
        else if (!titleIsDone) title.add(piece);
      }
      stopIf(text.isFull());
      countEvent();
    },
    onclosetag(rawName) {
      const name = rawName.toLowerCase();
      depth--;
      if (name === "math") mathDepth--;
      // Opened and closed by the same tag: <svg/> or <hr hidden>.
      if (parser.endIndex === openedAt && CLOSES_ITSELF.has(name)) hiding.close(name);
      if (STARTS_NEW_LINE.has(name) || EXCLUDED.has(name)) text.newLine();
      if (name === "title") {
        titleIsDone ||= titleIsOpen;
        titleIsOpen = false;
      }
    },
    oncomment(comment) {
      // Outside <svg> and <math> a browser ends this at the first ">", not at "]]>",
      // so there may be tags in it that the parser did not report: give up.
      stopIf(comment.startsWith("[CDATA[") && comment.includes("<"));
      countEvent();
    },
  });

  // The parser closes elements early to recover from bad HTML, and reports an end
  // tag that matches nothing to nobody. So end tags are read here, from the source.
  // Likewise, it drops a <form> inside another, which a browser keeps inside <math>.
  // Both methods are internal to htmlparser2: check them when changing the version.
  const openTag = parser.onopentagname.bind(parser);
  parser.onopentagname = (start, end) => {
    stopIf(mathDepth > 0 && MISREAD_IN_MATH.has(source.slice(start, end).toLowerCase()));
    openTag(start, end);
  };
  const closeTag = parser.onclosetag.bind(parser);
  parser.onclosetag = (start, end) => {
    const name = source.slice(start, end).toLowerCase();
    // Here a browser is still inside the script, but the parser is not: give up.
    stopIf(name === "script" && isInsideScriptComment(source.slice(openedAt, start)));
    hiding.close(name);
    countEvent();
    closeTag(start, end);
  };

  for (let at = 0; at < source.length && !stopped; at += PIECE_LENGTH) {
    parser.write(source.slice(at, at + PIECE_LENGTH));
    stopIf(isOutOfTime());
  }
  if (!stopped) parser.end();
  return { title: title.value(), description: description.value(), text: text.value() };
}

// Follows what is open inside an excluded element. The outermost one ends only at an
// end tag that the HTML standard would accept there: </nav> inside a <template> does
// not end the <nav> around it. No end tag reaches past another excluded element, which
// is stricter than the standard: a page with bad HTML can lose text, but should not
// turn excluded content into visible text.
function hiddenElements() {
  const open: { name: string; hides: boolean }[] = []; // outermost first; empty while text is visible
  return {
    open(name: string, hides: boolean) {
      // A browser ignores a table part outside a table, so nothing can be inside it.
      // Inside <math> it does not, so one in another of the same name is kept.
      const isIgnored =
        !hides &&
        name !== "table" &&
        TABLE_PARTS.has(name) &&
        !open.some((element) => element.name === "table" || element.name === name);
      if (hides || (open.length > 0 && !isIgnored)) open.push({ name, hides });
    },
    close(name: string) {
      for (let at = open.length - 1; at >= 0; at--) {
        const inner = open[at]!;
        // A heading end tag closes the nearest heading, even at a different
        // level. Keep an excluded heading hidden until its own end tag.
        if (inner.name === name || (!inner.hides && HEADINGS.has(name) && HEADINGS.has(inner.name))) {
          open.length = at;
          return;
        }
        if (inner.hides || blocks(inner.name, name)) return;
      }
    },
    isActive: () => open.length > 0,
  };
}

function blocks(inner: string, endTag: string): boolean {
  if (RAW_TEXT.has(inner)) return true;
  if (endTag === "form") return !ENDS_WITH_FORM.has(inner);
  if (TABLE_PARTS.has(endTag)) return inner === "table";
  if (endTag === "li") return BLOCKS_LIST_ITEM_END.has(inner);
  return (ENDS_THROUGH_OTHERS.has(endTag) ? BLOCKS_MOST_ENDS : BLOCKS_INLINE_END).has(inner);
}

// "<!-- <script>" inside a script makes the next </script> part of the script.
function isInsideScriptComment(script: string): boolean {
  const comment = script.indexOf("<!--", script.lastIndexOf("-->") + 1);
  return comment !== -1 && /<script[\s/>]/i.test(script.slice(comment));
}

// Gathers text up to a limit, with each run of whitespace as one space or newline.
function collector(limit: number) {
  let text = "";
  let gap = "";
  return {
    add(piece: string) {
      for (const part of piece.replace(INVISIBLE, "").split(/(\s+)/)) {
        if (part === "" || text.length >= limit) continue;
        if (/^\s/.test(part)) {
          gap ||= " ";
        } else {
          text += (text && gap) + part;
          gap = "";
        }
      }
    },
    newLine() {
      gap = "\n";
    },
    isFull: () => text.length >= limit,
    // The first replace() drops half of an emoji cut in two.
    value: () => text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "").trimEnd(),
  };
}

// HTTP charset, then the page's own <meta>, then UTF-8. TextDecoder supports the
// encodings browsers do. "stream" drops a character cut off by the size limit.
function decode(contentType: MIMEType, body: Buffer, isPlain: boolean): string {
  const decoder =
    decoderFor(contentType.params.get("charset")) ?? (isPlain ? undefined : decoderFor(metaCharset(body))) ?? new TextDecoder();
  return decoder.decode(body, { stream: true });
}

function decoderFor(charset: string | null | undefined): TextDecoder | undefined {
  if (!charset) return undefined;
  try {
    return new TextDecoder(charset);
  } catch {
    return undefined; // not a supported encoding
  }
}

function metaCharset(body: Buffer): string | undefined {
  let charset: string | undefined;
  const parser = new Parser({
    onopentag(name, { charset: direct, "http-equiv": header, content }) {
      if (name !== "meta") return;
      const declared = header?.toLowerCase() === "content-type" ? content : undefined;
      charset ??= direct ?? /charset\s*=\s*["']?([^\s"';]+)/i.exec(declared ?? "")?.[1];
    },
  });
  parser.write(body.toString("latin1", 0, META_CHARSET_BYTES));
  // A tag we could read as single bytes cannot be in a UTF-16 page.
  return /^\s*utf-?16/i.test(charset ?? "") ? "utf-8" : charset;
}
