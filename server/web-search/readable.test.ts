/**
 * What `./readable.ts` must do to a downloaded page, fixture by fixture: keep the main content and drop the chrome,
 * render each block and inline form as Markdown, resolve relative addresses, read the title and the publication day,
 * and tell an application shell from a page. Every fixture is a string here; no test reads the network or a file.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { extractReadable } from "./readable.ts";

const URL = "https://example.com/blog/rust-borrows";

/** A realistic article page: chrome around it, a cookie banner and a sidebar beside it, and content in one `<article>`. */
const ARTICLE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>How Rust Borrows Work | Example Site</title>
  <meta property="article:published_time" content="2024-03-11T09:30:00Z">
  <meta name="description" content="A page about the borrow checker.">
  <script>window.dataLayer = [];</script>
</head>
<body>
  <nav><ul><li><a href="/home">Home</a></li><li><a href="/about">About</a></li></ul></nav>
  <header><p>Example Site — the blog</p></header>
  <div class="cookie-banner"><p>We use cookies. Accept?</p><button>Accept</button></div>
  <aside class="sidebar"><h3>More stories</h3><ul><li><a href="/other">Another story</a></li></ul></aside>
  <article>
    <div class="cookie-consent">Cookie notice inside the article</div>
    <h1>How Rust Borrows Work</h1>
    <p>The borrow checker looks at &amp; references and lifetimes. See the <a href="/guide/ownership">ownership guide</a> for the rest.</p>
    <p>An inline <code>let x = 5;</code> example is enough, and here is a picture: <img src="/images/borrow.png" alt="A borrow diagram">.</p>
    <ul>
      <li>One owner at a time</li>
      <li>Many readers or one writer</li>
    </ul>
    <pre><code>fn main() {
    let x = 5;
    println!("{x}");
}</code></pre>
  </article>
  <footer><p>© 2024 Example Site. All rights reserved.</p></footer>
</body>
</html>`;

/** The article's content as Markdown, exactly: the heading, two paragraphs, a list and one fenced block. */
const ARTICLE_MARKDOWN = [
  "# How Rust Borrows Work",
  "",
  "The borrow checker looks at & references and lifetimes. See the [ownership guide](https://example.com/guide/ownership) for the rest.",
  "",
  "An inline `let x = 5;` example is enough, and here is a picture: ![A borrow diagram](https://example.com/images/borrow.png).",
  "",
  "- One owner at a time",
  "- Many readers or one writer",
  "",
  "```",
  "fn main() {",
  "    let x = 5;",
  '    println!("{x}");',
  "}",
  "```",
].join("\n");

test("an article page keeps its content and drops every piece of chrome around it", () => {
  const page = extractReadable(ARTICLE, URL);
  assert.equal(page.markdown, ARTICLE_MARKDOWN);
  assert.equal(page.title, "How Rust Borrows Work");
  assert.equal(page.publishedAt, "2024-03-11");
  assert.equal(page.looksLikeShell, false);
  // Nothing from the nav, the header, the footer, the cookie banner, the sidebar, or the script survives.
  for (const gone of [
    "Home", "About", "the blog", "We use cookies", "More stories", "Another story", "All rights reserved",
    "Cookie notice inside the article",
  ]) {
    assert.ok(!page.markdown.includes(gone), `“${gone}” is chrome and must not reach the Markdown`);
  }
  // The relative addresses inside the content were resolved against the page's own address.
  assert.ok(page.markdown.includes("(https://example.com/guide/ownership)"));
  assert.ok(page.markdown.includes("(https://example.com/images/borrow.png)"));
});

test("the first <main> is the content, and a lone <article> is, and the body is the fallback", () => {
  const main = extractReadable(
    `<html><body><nav><a href="/">home</a></nav><main><h1>Main title</h1><p>First paragraph.</p><p>Second <em>one</em>.</p></main><article><p>Ignored article</p></article></body></html>`,
    "https://example.com/a/b",
  );
  assert.equal(main.markdown, "# Main title\n\nFirst paragraph.\n\nSecond *one*.");
  assert.equal(main.title, "Main title");
  assert.ok(!main.markdown.includes("home"));
  assert.ok(!main.markdown.includes("Ignored article"));

  const article = extractReadable(
    `<html><body><header><p>Site header</p></header><article><p>Only story.</p></article></body></html>`,
    "https://example.com/story",
  );
  assert.equal(article.markdown, "Only story.");

  const body = extractReadable(`<html><body><p>Loose prose.</p></body></html>`, "https://example.com/loose");
  assert.equal(body.markdown, "Loose prose.");
});

test("a table becomes pipe rows with a header separator", () => {
  const page = extractReadable(
    `<body><main><table><thead><tr><th>Name</th><th>Year</th></tr></thead><tbody><tr><td>Rust</td><td>2015</td></tr><tr><td>Go</td><td>2009</td></tr></tbody></table></main></body>`,
    "https://example.com/t",
  );
  assert.equal(page.markdown, ["| Name | Year |", "| --- | --- |", "| Rust | 2015 |", "| Go | 2009 |"].join("\n"));
});

test("entities are decoded and whitespace is folded per line", () => {
  const page = extractReadable(
    `<body><main><p>Tom &amp; Jerry&#39;s &nbsp;cat &mdash; a &quot;mouse&quot;.</p><p>   Spread\n\t over   lines.   </p></main></body>`,
    "https://example.com/e",
  );
  assert.equal(page.markdown, `Tom & Jerry's cat — a "mouse".\n\nSpread over lines.`);
});

test("script, style and comment content never reaches the Markdown", () => {
  const page = extractReadable(
    `<body><main><p>Text</p><script>window.x=1</script><style>.a{color:red}</style><!-- hidden note --></main></body>`,
    "https://example.com/s",
  );
  assert.equal(page.markdown, "Text");
  for (const gone of ["window.x", "color:red", "hidden note"]) assert.ok(!page.markdown.includes(gone));
});

test("an empty application mount with several scripts is a shell", () => {
  const page = extractReadable(
    `<html><head><title>App</title><script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script><script src="/d.js"></script><noscript>You need to enable JavaScript to run this app.</noscript></head><body><div id="root"></div></body></html>`,
    "https://app.example.com/",
  );
  assert.equal(page.looksLikeShell, true);
  assert.equal(page.markdown, "");
  assert.equal(page.title, "App");
});

test("a mount that renders text, and a page with real prose, are not shells", () => {
  const loading = extractReadable(
    `<html><head><title>App</title></head><body><div id="root">Loading the app…</div></body></html>`,
    "https://example.com/m",
  );
  assert.equal(loading.looksLikeShell, false);

  // Four scripts and no paragraph at all: only its prose keeps this page from being a shell.
  const prose = extractReadable(
    `<html><head><title>Post</title><script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script><script src="/d.js"></script></head><body><div id="root"><p>${"Real prose here. ".repeat(40)}</p></div></body></html>`,
    "https://example.com/post",
  );
  assert.equal(prose.looksLikeShell, false);
  assert.equal(prose.title, "Post");
  assert.ok(prose.markdown.startsWith("Real prose here. Real prose here."));
});

test("the title is <title>, else the first <h1>, else the URL, and only a suffix naming the host is trimmed", () => {
  const both = extractReadable(`<head><title>From title</title></head><body><h1>From h1</h1><p>x</p></body>`, URL);
  assert.equal(both.title, "From title");

  const heading = extractReadable(`<body><h1>From h1</h1><p>x</p></body>`, URL);
  assert.equal(heading.title, "From h1");

  const segment = extractReadable(`<body><p>Just a paragraph of text.</p></body>`, "https://example.com/some/path/page.html");
  assert.equal(segment.title, "page");

  const host = extractReadable(`<body><p>Just a paragraph of text.</p></body>`, "https://www.example.com/");
  assert.equal(host.title, "www.example.com");

  // A suffix that does not name the host is part of the title and stays.
  const other = extractReadable(`<head><title>Foo | Another Site</title></head><body><p>x</p></body>`, URL);
  assert.equal(other.title, "Foo | Another Site");

  // A document that renders nothing is named by nothing, so the URL does not name it.
  assert.equal(extractReadable("<not html", URL).title, "");
});

test("publishedAt reads each meta form, a <time> in the content and a JSON-LD datePublished", () => {
  const body = `<body><p>Text</p></body>`;
  const published = (head: string) => extractReadable(`<html><head>${head}</head>${body}</html>`, URL).publishedAt;

  assert.equal(published(`<meta property="article:published_time" content="2024-03-11T09:30:00Z">`), "2024-03-11");
  assert.equal(published(`<meta name="date" content="2021-07-04">`), "2021-07-04");
  assert.equal(published(`<meta property="og:article:published_time" content="2022-01-09T10:00:00+02:00">`), "2022-01-09");
  assert.equal(published(`<meta itemprop="datePublished" content="2023-05-06">`), "2023-05-06");
  assert.equal(
    published(`<script type="application/ld+json">{"@type":"Article","datePublished":"2018-02-03T04:05:06Z"}</script>`),
    "2018-02-03",
  );
  assert.equal(
    extractReadable(`<body><main><p>Text</p><time datetime="2019-11-12">Nov 12</time></main></body>`, URL).publishedAt,
    "2019-11-12",
  );
  assert.equal(published(`<meta name="date" content="not a date">`), null);
  assert.equal(published(``), null);
});

test("junk, an empty document and unclosed tags are answered, never thrown", () => {
  const empty = { title: "", publishedAt: null, markdown: "", looksLikeShell: false };
  assert.deepEqual(extractReadable("", URL), empty);
  assert.deepEqual(extractReadable("<not html", ""), empty);
  assert.deepEqual(extractReadable("<!-- unterminated", ""), empty);

  // Unclosed elements, a stray `<`, and a `<` that starts no name are read as best they can be.
  const unclosed = extractReadable(`<body><main><h2>Unclosed heading<p>paragraph 1 < 2<ul><li>item<li>second</main></body>`, URL);
  assert.equal(unclosed.markdown, "## Unclosed heading\n\nparagraph 1 < 2\n\n- item\n- second");
});

test("a document larger than the readable cap is cut at the cap", () => {
  const page = extractReadable(`<body><main><p>${"word ".repeat(300_000)}</p></main></body>`, URL);
  assert.ok(page.markdown.length <= 1_000_000, `markdown was ${page.markdown.length} characters`);
  assert.ok(page.markdown.length > 900_000, "the cap must be the reason it was cut, not an early stop");
});

test("markup that never balances is paired in linear time, not in the square of its nesting", { timeout: 5_000 }, () => {
  // A hundred thousand opens and a hundred thousand closes of a name that is open nowhere: the pathological shape that
  // made pairing walk the whole open stack per close token and block the gateway's event loop for half a minute.
  const hostile = ("<a>".repeat(125_000) + "</b>".repeat(125_000)).slice(0, 1_000_000);
  const page = extractReadable(hostile, URL);
  assert.equal(typeof page.markdown, "string", "the document is read rather than refused");

  // The same shape nested the other way: every close matches the innermost open frame, which is still one pass.
  const deep = `<body><main><p>${"<div>".repeat(40_000)}deep text${"</div>".repeat(40_000)}</p></main></body>`;
  const nested = extractReadable(deep, URL);
  assert.ok(nested.markdown.includes("deep text"));
});

test("an empty application mount is found in one pass however many of them a document repeats", { timeout: 5_000 }, () => {
  // Sixty-five thousand mount elements, the last with text in it: deciding each one by scanning its own subtree is the
  // square of the count. The reverse pass decides all of them at once.
  const page = extractReadable("<div id=root>".repeat(65_000) + "some text", URL);
  assert.equal(page.looksLikeShell, false, "the text sits inside every one of the mounts");

  const empty = extractReadable("<div id=root>".repeat(65_000), URL);
  assert.equal(empty.looksLikeShell, true, "a mount with nothing in it is still an empty mount");
});

test("a fenced block is fenced in one backtick more than the longest run its body holds", () => {
  const page = extractReadable(`<body><main><p>Code:</p><pre>line one\n\n\`\`\`\`\nline two</pre></main></body>`, URL);

  // Five backticks: the four-backtick line inside is the block's text and ends nothing, and the blank line inside is
  // kept because it is the block's text too.
  assert.equal(page.markdown, ["Code:", "", "`````", "line one", "", "````", "line two", "`````"].join("\n"));
});

test("a raw-text element ends only at its own closing tag, never at a longer name", () => {
  // `</scriptx>` is another element's close: reading it as `</script>` left the script's remaining text outside the
  // element, where the reader took it for the page's prose.
  const page = extractReadable(
    `<body><main><script>var a = 1;</scriptx> leaked text </script><p>Body.</p></main></body>`,
    URL,
  );
  assert.equal(page.markdown, "Body.");
  assert.ok(!page.markdown.includes("leaked"));
});
