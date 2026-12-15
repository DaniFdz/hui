import { test } from "vitest";
import assert from "node:assert/strict";
import { parseCodeBlockInfo, renderCodeBlock } from "./code-block.ts";

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function codeBody(html: string): string {
  const match = /<div class="code-block-viewport"><pre><code[^>]*>([\s\S]*)<\/code><\/pre><\/div>/u.exec(html);
  assert.ok(match, "the block has a viewport");
  return match[1] ?? "";
}

function stripTokenSpans(html: string): string {
  return html.replace(/<span class="code-block-token--[a-z]+">/gu, "").replaceAll("</span>", "");
}

test("parseCodeBlockInfo defaults", () => {
  assert.deepEqual(parseCodeBlockInfo(""), {
    language: "",
    filename: undefined,
    showLineNumbers: false,
    highlightLines: [],
    wrap: false,
    maxHeight: undefined,
    copyable: true,
  });
  assert.deepEqual(parseCodeBlockInfo("ts"), {
    language: "ts",
    filename: undefined,
    showLineNumbers: false,
    highlightLines: [],
    wrap: false,
    maxHeight: undefined,
    copyable: true,
  });
});

test("a quoted filename keeps spaces and backslash escapes", () => {
  assert.equal(parseCodeBlockInfo('ts filename="my file.ts"').filename, "my file.ts");
  assert.equal(parseCodeBlockInfo("ts filename='single quoted.ts'").filename, "single quoted.ts");
  assert.equal(parseCodeBlockInfo('ts filename="a \\"b\\".ts"').filename, 'a "b".ts');
  assert.equal(parseCodeBlockInfo('ts filename="dir\\\\file.ts"').filename, "dir\\file.ts");
  // An unterminated quote is ignored rather than reaching the markup.
  assert.equal(parseCodeBlockInfo('ts filename="never closed').filename, undefined);
});

test("key aliases and normalisation map to the same fields", () => {
  for (const key of ["filename", "title"]) {
    assert.equal(parseCodeBlockInfo(`ts ${key}=a.ts`).filename, "a.ts", key);
  }
  for (const key of ["showLineNumbers", "line-numbers", "line_numbers", "linenumbers"]) {
    assert.equal(parseCodeBlockInfo(`ts ${key}`).showLineNumbers, true, key);
    assert.equal(parseCodeBlockInfo(`ts ${key}=false`).showLineNumbers, false, key);
  }
  for (const key of ["highlight", "highlight-lines", "highlightLines"]) {
    assert.deepEqual(parseCodeBlockInfo(`ts ${key}=2,4-5`).highlightLines, [[2, 2], [4, 5]], key);
  }
  assert.equal(parseCodeBlockInfo("ts max-height=10rem").maxHeight, "10rem");
});

test("flags accept true spellings and treat every other value as false", () => {
  for (const value of ["true", "1", "yes", "on", "TRUE"]) {
    assert.equal(parseCodeBlockInfo(`bsh wrap=${value}`).wrap, true, value);
  }
  for (const value of ["false", "0", "no", "off", "anything", ""]) {
    assert.equal(parseCodeBlockInfo(`bsh wrap=${value}`).wrap, false, value);
  }
  assert.equal(parseCodeBlockInfo("ts wrap").wrap, true);
  assert.equal(parseCodeBlockInfo("ts copyable").copyable, true);
  assert.equal(parseCodeBlockInfo("ts copyable=false").copyable, false);
});

test("an empty value leaves a flag at its default instead of turning it off", () => {
  assert.equal(parseCodeBlockInfo("ts copyable=").copyable, true, "copy stays available");
  assert.equal(parseCodeBlockInfo("ts wrap=").wrap, false, "wrap is off by default");
  assert.equal(parseCodeBlockInfo("ts showLineNumbers=").showLineNumbers, false);
  assert.equal(parseCodeBlockInfo("ts copyable=false copyable=").copyable, false, "and it does not undo an earlier token");
  assert.equal(parseCodeBlockInfo('ts filename=""').filename, undefined);
});

test("whitespace around = separates a key from its value without swallowing a following flag", () => {
  assert.equal(parseCodeBlockInfo('ts filename = "a.ts"').filename, "a.ts");
  assert.equal(parseCodeBlockInfo('ts filename= "a.ts"').filename, "a.ts");
  assert.equal(parseCodeBlockInfo("ts filename = a.ts").filename, "a.ts");
  assert.equal(parseCodeBlockInfo("ts filename = a.ts wrap").wrap, true, "the flag after the value still parses");
  const bare = parseCodeBlockInfo("ts wrap copyable");
  assert.equal(bare.wrap, true);
  assert.equal(bare.copyable, true);
  const spaced = parseCodeBlockInfo("ts filename wrap highlight = 1-2");
  assert.equal(spaced.filename, undefined);
  assert.equal(spaced.wrap, true, "a flag between two keys is not eaten by the one before it");
  assert.deepEqual(spaced.highlightLines, [[1, 2]]);
});

test("a fence whose leading word is an attribute has no language", () => {
  assert.match(renderCodeBlock("a\nb", "showLineNumbers"), /class="code-block-wrapper has-line-numbers"/u);
  assert.match(renderCodeBlock("a\nb", "showLineNumbers"), /class="code-block-lang">code<\/span>/u);
  const quoted = parseCodeBlockInfo('filename="my file.ts" max-height=10rem');
  assert.equal(quoted.language, "");
  assert.equal(quoted.filename, "my file.ts");
  assert.equal(quoted.maxHeight, "10rem");
  for (const key of ["filename", "title", "showLineNumbers", "line-numbers", "highlightLines", "highlight", "wrap", "max-height", "copyable"]) {
    assert.equal(parseCodeBlockInfo(`${key}=x`).language, "", key);
  }
  assert.equal(parseCodeBlockInfo("ts wrap").language, "ts", "a language stays a language");
  assert.equal(parseCodeBlockInfo("").language, "");
  assert.equal(parseCodeBlockInfo("wat").language, "wat");
});

test("highlight ranges ignore invalid, reversed and non-positive entries", () => {
  const info = parseCodeBlockInfo('ts highlight="1-2,4, 8-10,0,5-3,-2,foo,7-"');
  assert.deepEqual(info.highlightLines, [[1, 2], [4, 4], [8, 10]]);
  const many = Array.from({ length: 1200 }, (_, index) => index + 1).join(",");
  assert.equal(parseCodeBlockInfo(`ts highlight=${many}`).highlightLines.length, 1000);
});

test("highlight ranges allow spaces around the hyphen", () => {
  assert.deepEqual(parseCodeBlockInfo('ts highlight="1 - 3"').highlightLines, [[1, 3]]);
  assert.deepEqual(parseCodeBlockInfo('ts highlight="1 - 3, 5 - 6 , 8"').highlightLines, [[1, 3], [5, 6], [8, 8]]);
  assert.deepEqual(parseCodeBlockInfo('ts highlight="5 - 3, 0 - 2, 8 - "').highlightLines, [], "reversed, non-positive and open ranges stay ignored");
});

test("max height accepts positive integers or decimals in CSS units and rejects the rest", () => {
  const cases: [string, string | undefined][] = [
    ["320", "320px"],
    ["320px", "320px"],
    ["320PX", "320px"],
    ["20rem", "20rem"],
    ["12.5rem", "12.5rem"],
    ["10em", "10em"],
    ["50vh", "50vh"],
    ["100dvh", "100dvh"],
    ["100svh", "100svh"],
    ["100lvh", "100lvh"],
    ["50vw", "50vw"],
    ["50vmin", "50vmin"],
    ["50vmax", "50vmax"],
    ["40ch", "40ch"],
    ["10pt", "10pt"],
    ["80%", undefined],
    ["0", undefined],
    ["0.0rem", undefined],
    ["0px", undefined],
    ["-5px", undefined],
    ["calc(100vh - 1rem)", undefined],
    ["320foo", undefined],
    ["abc", undefined],
    ["10 px", undefined],
    ["12.", undefined],
  ];
  for (const [value, expected] of cases) {
    const raw = value.includes(" ") ? `"${value}"` : value;
    assert.equal(parseCodeBlockInfo(`ts max-height=${raw}`).maxHeight, expected, value);
  }
  assert.equal(parseCodeBlockInfo("ts max-height").maxHeight, undefined);
});

test("unknown attributes are ignored", () => {
  const info = parseCodeBlockInfo('ts nonsense=1 other="two words" flag');
  assert.equal(info.language, "ts");
  assert.equal(info.filename, undefined);
  assert.equal(info.wrap, false);
  assert.equal(info.maxHeight, undefined);
  assert.equal(info.copyable, true);
  assert.match(renderCodeBlock("x", 'ts nonsense=1 other="two words"'), /class="code-block-lang">TypeScript<\/span>/u);
});

test("language labels come from the display map and fall back to the raw language", () => {
  const cases: [string, string][] = [
    ["ts", "TypeScript"],
    ["typescript", "TypeScript"],
    ["tsx", "TSX"],
    ["js", "JavaScript"],
    ["javascript", "JavaScript"],
    ["jsx", "JSX"],
    ["mjs", "JavaScript"],
    ["cjs", "JavaScript"],
    ["json", "JSON"],
    ["jsonc", "JSON"],
    ["bash", "Bash"],
    ["sh", "Shell"],
    ["shell", "Shell"],
    ["zsh", "Zsh"],
    ["console", "Terminal"],
    ["python", "Python"],
    ["py", "Python"],
    ["wat", "wat"],
    ["", "code"],
  ];
  for (const [language, label] of cases) {
    const html = renderCodeBlock("x", language);
    assert.match(html, new RegExp(`class="code-block-lang">${label}</span>`, "u"), language);
  }
  const plain = renderCodeBlock("x", "");
  assert.match(plain, /<pre><code>x<\/code><\/pre>/u);
});

test("filename, language and code are escaped in markup attributes and text", () => {
  const html = renderCodeBlock("<script>alert(1)</script>", 'x<y filename="a<b>&\\"c\'</b>.ts"');
  assert.match(html, /data-hui-tooltip="a&lt;b&gt;&amp;&quot;c&#39;&lt;\/b&gt;\.ts"/u);
  assert.match(html, /class="code-block-lang" data-hui-tooltip="[^"]*">a&lt;b&gt;&amp;&quot;c&#39;&lt;\/b&gt;\.ts<\/span>/u);
  assert.match(html, /class="language-x&lt;y"/u);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
  assert.equal(html.includes("<script>"), false);
  assert.doesNotMatch(html, /\btitle=/u);
});

test("CRLF, lone CR and one trailing newline are normalised away", () => {
  const html = renderCodeBlock("a\r\nb\r\n", "text");
  assert.equal(codeBody(html), "a\nb");
  assert.doesNotMatch(html, /\r/u);
  assert.equal(codeBody(renderCodeBlock("a\rb\r", "text")), "a\nb", "a lone carriage return is a line break too");
  // Only a single trailing newline is dropped.
  assert.equal(codeBody(renderCodeBlock("a\n\n", "text")), "a\n");
});

test("line layout draws numbered lines and highlights without literal newlines", () => {
  const html = renderCodeBlock("one\ntwo\nthree", "ts showLineNumbers highlight=2-3");
  assert.match(html, /class="code-block-wrapper has-line-numbers" style="--code-block-digits: 1"/u);
  assert.equal(
    codeBody(html),
    '<span class="code-block-line"><span class="code-block-line-number" aria-hidden="true">1</span><span class="code-block-text">one</span></span>'
      + '<span class="code-block-line is-highlighted"><span class="code-block-line-number" aria-hidden="true">2</span><span class="code-block-text">two</span></span>'
      + '<span class="code-block-line is-highlighted"><span class="code-block-line-number" aria-hidden="true">3</span><span class="code-block-text">three</span></span>',
  );
  assert.doesNotMatch(codeBody(html), /\n/u);

  const blank = renderCodeBlock("a\n\nb", "ts showLineNumbers");
  assert.match(blank, /<span class="code-block-text"><\/span>/u);
  assert.match(blank, /aria-hidden="true">2<\/span><span class="code-block-text"><\/span><\/span>/u);

  const unnumbered = renderCodeBlock("one\ntwo", "ts highlight=1");
  assert.match(unnumbered, /class="code-block-line is-highlighted"><span class="code-block-text">one<\/span><\/span>/u);
  assert.doesNotMatch(unnumbered, /code-block-line-number|has-line-numbers|--code-block-digits/u);

  const outOfRange = renderCodeBlock("one\ntwo", "ts highlight=2-99");
  assert.doesNotMatch(outOfRange, /is-highlighted"><span class="code-block-text">one/u);
  assert.match(outOfRange, /class="code-block-line is-highlighted"><span class="code-block-text">two<\/span>/u);
  const noMatch = renderCodeBlock("one\ntwo", "ts highlight=99");
  assert.doesNotMatch(noMatch, /is-highlighted/u);
  assert.match(noMatch, /<span class="code-block-line"><span class="code-block-text">one<\/span><\/span>/u);
});

test("plain blocks have no line layout when line numbers and highlights are not asked for", () => {
  const html = renderCodeBlock("const x = 1;\nconst y = 2;", "ts");
  assert.doesNotMatch(html, /code-block-line|has-line-numbers|--code-block-digits/u);
  assert.match(html, /<span class="code-block-token--kw">const<\/span>/u);
  assert.match(codeBody(html), /\n/u);
});

test("wrap, line numbers, maxHeight and copyable shape the wrapper", () => {
  const wrapped = renderCodeBlock("x", "ts wrap");
  assert.match(wrapped, /class="code-block-wrapper is-wrapped"/u);
  assert.match(wrapped, /aria-label="Disable word wrap" data-hui-tooltip="Disable word wrap" aria-pressed="true"/u);
  assert.doesNotMatch(wrapped, /\btitle=/u);
  assert.match(wrapped, /class="code-block-copy" data-copy-code/u);

  const plain = renderCodeBlock("x", "ts copyable=false");
  assert.doesNotMatch(plain, /data-copy-code|code-block-copy/u);
  assert.match(plain, /aria-label="Enable word wrap" data-hui-tooltip="Enable word wrap" aria-pressed="false"/u);

  const lines = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join("\n");
  const sized = renderCodeBlock(lines, "ts showLineNumbers max-height=320");
  assert.match(sized, /style="--code-block-digits: 3; --code-block-max-height: 320px"/u);
  assert.match(sized, /class="code-block-wrapper has-line-numbers has-max-height"/u);
  assert.doesNotMatch(sized, /is-collapsible|code-block-expand/u, "a max height clips without hiding lines");

  const marked = renderCodeBlock(lines, "ts highlightLines=96-98");
  assert.match(marked, /class="code-block-wrapper"/u);
  assert.doesNotMatch(marked, /is-collapsible|code-block-expand/u, "a highlight past the preview keeps the block open");
  assert.match(marked, /class="code-block-line is-highlighted"/u);
});

test("only a highlight hidden behind the preview suppresses the seven-line fold", () => {
  const hundred = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join("\n");
  const early = renderCodeBlock(hundred, "ts highlight=1");
  assert.match(early, /class="code-block-wrapper is-collapsible"/u);
  assert.match(early, /aria-label="Show 93 hidden lines"/u);
  assert.match(early, /class="code-block-line is-highlighted"><span class="code-block-text">line /u, "line 1 stays marked");

  const twenty = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
  const unreachable = renderCodeBlock(twenty, "ts highlight=99");
  assert.match(unreachable, /class="code-block-wrapper is-collapsible"/u);
  assert.match(unreachable, /aria-label="Show 13 hidden lines"/u);
  assert.doesNotMatch(unreachable, /is-highlighted/u, "no line falls in the range");

  const late = renderCodeBlock(hundred, "ts highlight=96-98");
  assert.doesNotMatch(late, /is-collapsible|code-block-expand/u, "lines 96 to 98 would sit behind the preview");
  assert.equal(late.match(/code-block-line is-highlighted/gu)?.length, 3);

  assert.match(renderCodeBlock(hundred, "ts highlight=7"), /is-collapsible/u, "the folded preview still shows line 7");
  assert.doesNotMatch(renderCodeBlock(hundred, "ts highlight=7-8"), /is-collapsible/u, "line 8 would be hidden");
});

test("a block clipped to seven lines gets an expand button and reveal classes", () => {
  const eight = renderCodeBlock(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), "wat");
  assert.match(eight, /class="code-block-wrapper is-collapsible"/u);
  assert.match(eight, /aria-label="Show 1 hidden line" aria-expanded="false"/u);
  assert.match(eight, /<span>1 hidden line<\/span>/u);

  const ten = renderCodeBlock(Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n"), "wat");
  assert.match(ten, /aria-label="Show 3 hidden lines" aria-expanded="false"/u);

  const seven = renderCodeBlock(Array.from({ length: 7 }, (_, index) => `line ${index + 1}`).join("\n"), "wat");
  assert.doesNotMatch(seven, /is-collapsible|code-block-expand/u);

  for (const language of ["text", "md", "markdown", "TEXT"]) {
    const html = renderCodeBlock(Array.from({ length: 20 }, () => "line").join("\n"), language);
    assert.doesNotMatch(html, /is-collapsible|code-block-expand/u, language);
  }
});

test("coloured languages round-trip to the escaped source", () => {
  const samples: [string, string][] = [
    ["ts", '// note\nconst value = "hi <x>";\nfunction run(a = 42) {\n  return true && a <= Infinity;\n}\n/* block */'],
    ["json", '{\n  // comment\n  "key": "value",\n  "count": 12.5,\n  "ok": true,\n  "none": null\n}'],
    ["bash", '#!/bin/bash\n# comment\necho "hello $USER" && ls -la\nexport PATH=$PATH:/bin'],
    ["python", '# comment\n@decorator(arg)\ndef greet(name: str = "world"):\n    """doc"""\n    return True if name else None\nx = 3.14'],
  ];
  for (const [language, source] of samples) {
    const html = renderCodeBlock(source, language);
    const body = codeBody(html);
    assert.match(body, /class="code-block-token--/u, language);
    assert.equal(stripTokenSpans(body), escapeHtml(source), language);
  }

  const ts = codeBody(renderCodeBlock(samples[0]?.[1] ?? "", "ts"));
  for (const kind of ["com", "str", "kw", "num", "lit", "fn"]) {
    assert.match(ts, new RegExp(`code-block-token--${kind}`, "u"), kind);
  }
  const json = codeBody(renderCodeBlock(samples[1]?.[1] ?? "", "json"));
  for (const kind of ["com", "key", "str", "num", "lit"]) {
    assert.match(json, new RegExp(`code-block-token--${kind}`, "u"), kind);
  }
  const bash = codeBody(renderCodeBlock(samples[2]?.[1] ?? "", "bash"));
  for (const kind of ["com", "str", "var", "kw", "fn"]) {
    assert.match(bash, new RegExp(`code-block-token--${kind}`, "u"), kind);
  }
  const python = codeBody(renderCodeBlock(samples[3]?.[1] ?? "", "python"));
  for (const kind of ["com", "str", "fn", "num", "lit", "kw"]) {
    assert.match(python, new RegExp(`code-block-token--${kind}`, "u"), kind);
  }
});

test("tokens split across lines keep every line's text in line layout", () => {
  const source = 'const message = `line one\nline two`;\n// tail';
  const html = renderCodeBlock(source, "ts showLineNumbers highlight=2");
  const body = codeBody(html);
  assert.doesNotMatch(body, /\n/u, "no literal newline between line spans");
  assert.match(body, /class="code-block-line is-highlighted"><span class="code-block-line-number" aria-hidden="true">2<\/span><span class="code-block-text"><span class="code-block-token--str">line two`<\/span>;<\/span><\/span>/u);
  const texts = [...body.matchAll(/<span class="code-block-text">([\s\S]*?)<\/span><\/span>/gu)].map((match) => stripTokenSpans(match[1] ?? ""));
  assert.deepEqual(texts, ["const message = `line one", "line two`;", "// tail"]);
});

test("unknown languages stay plain escaped text", () => {
  const html = renderCodeBlock("<x> const 1", "wat");
  assert.equal(codeBody(html), "&lt;x&gt; const 1");
  assert.doesNotMatch(html, /code-block-token--/u);
});

test("a source longer than 100k characters skips colouring but still escapes", () => {
  const source = "const x = 1;\n".repeat(8000);
  const html = renderCodeBlock(source, "ts");
  assert.equal(codeBody(html), escapeHtml(source.replace(/\n$/u, "")));
  assert.doesNotMatch(html, /code-block-token--/u);
});
