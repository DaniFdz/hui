import { test } from "vitest";
import assert from "node:assert/strict";
import { agentMarkdownToHtml, createMarkdownCache, markdownToHtml } from "./markdown.ts";

test("renders the Markdown used by agent replies", () => {
  const html = markdownToHtml("# Heading\n\n**bold** and `code`\n\n- one\n- two");
  assert.match(html, /<h1>Heading<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<li>one<\/li>/);
});

test("escapes HTML in agent-authored Markdown", () => {
  const html = markdownToHtml('<script>alert("xss")</script>');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test("renders fenced code as escaped copyable content", () => {
  const html = markdownToHtml("```ts\nconst value = '<safe>';\n```");
  assert.match(html, /data-copy-code/);
  assert.match(html, /class="code-block-wrapper"/);
  assert.match(html, /class="code-block-header"/);
  assert.match(html, /class="code-block-lang">TypeScript<\/span>/);
  assert.match(html, /class="code-block-copy" data-copy-code aria-label="Copy code"/);
  assert.match(html, /class="code-block-copy__done"/);
  assert.doesNotMatch(html, /markdown-code__copy/);
  assert.match(html, /class="language-ts"/);
  assert.doesNotMatch(html, /code-block-line|has-line-numbers/);
  assert.match(html, /&lt;safe&gt;/);
  assert.doesNotMatch(html, /<safe>/);
});

test("keeps safe links and never emits active javascript links", () => {
  const html = markdownToHtml(
    "[docs](https://example.com/docs) [local](/settings) [bad](javascript:alert(1))",
  );
  assert.match(html, /href="https:\/\/example\.com\/docs"/);
  assert.match(html, /href="\/settings"/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.match(html, / bad<\/p>/);
});

test("linkifies bare web addresses, www links and email without swallowing punctuation", () => {
  const html = markdownToHtml(
    "Visit https://example.com/docs?q=1, www.example.com/help. Contact test@example.com.",
  );
  assert.match(html, /href="https:\/\/example\.com\/docs\?q=1"/);
  assert.match(html, /class="markdown-bare-url"/);
  assert.match(html, />https:\/\/example\.com\/docs\?q=1<\/a>,/);
  assert.match(html, /href="http:\/\/www\.example\.com\/help"/);
  assert.match(html, /href="mailto:test@example\.com"/);
  assert.doesNotMatch(html, /mailto:test@example\.com\./);
});

test("supports angle autolinks and GitHub presentation while leaving code literal", () => {
  const html = markdownToHtml(
    "<https://example.com> <hello@example.com> https://github.com/openclaw/openclaw `https://code.example`",
  );
  assert.match(html, /^<p><a href="https:\/\/example\.com"/);
  assert.match(html, /href="mailto:hello@example\.com"/);
  assert.match(html, /class="markdown-bare-url markdown-github-link"/);
  assert.match(html, /<code>https:\/\/code\.example<\/code>/);
  assert.equal((html.match(/<a /g) ?? []).length, 3);
});

test("keeps balanced URL punctuation and trims sentence punctuation and CJK suffixes", () => {
  const html = markdownToHtml(
    "See https://example.com/foo(bar). Then https://example.com/path重新解读",
  );
  assert.match(html, /href="https:\/\/example\.com\/foo\(bar\)"/);
  assert.match(html, />https:\/\/example\.com\/foo\(bar\)<\/a>\./);
  assert.match(html, /href="https:\/\/example\.com\/path"/);
  assert.match(html, /<\/a>重新解读/);
});

test("renders GFM task lists with disabled checked and unchecked controls", () => {
  const html = markdownToHtml("- [ ] pending\n- [x] shipped\n- ordinary");
  assert.match(html, /^<ul class="contains-task-list">/);
  assert.match(html, /class="task-list-item-checkbox"[^>]*disabled=""[^>]*> pending/);
  assert.match(html, /class="task-list-item-checkbox"[^>]*checked=""[^>]*disabled=""[^>]*> shipped/);
  assert.match(html, /<li>ordinary<\/li>/);
});

test("code fences retain the original viewport, controls and seven-line preview", () => {
  const code = Array.from({ length: 10 }, (_, index) => `line ${index + 1}`).join("\n");
  const html = markdownToHtml(`\`\`\`unknown\n${code}\n\`\`\``);
  assert.match(html, /class="code-block-wrapper is-collapsible"/);
  assert.match(html, /class="code-block-viewport"><pre><code class="language-unknown">/);
  assert.match(html, /line 10<\/code>/);
  assert.match(html, /class="code-block-wrap" aria-label="Enable word wrap"/);
  assert.match(html, /aria-label="Show 3 hidden lines" aria-expanded="false"/);
  assert.doesNotMatch(markdownToHtml(`\`\`\`text\n${code}\n\`\`\``), /is-collapsible|code-block-expand/);
});

test("quotes preserve paragraph structure and strike-through uses the original element", () => {
  const quote = markdownToHtml("> First line.\n> Second line.\n>\n> Another paragraph.");
  assert.match(quote, /^<blockquote>\n<p>First line\.<br>\nSecond line\.<\/p>/);
  assert.match(quote, /<p>Another paragraph\.<\/p>\n<\/blockquote>\n$/);
  assert.equal(markdownToHtml("~~removed~~"), "<p><s>removed</s></p>\n");
});

test("renders compact pipe tables with inline formatting and column alignment", () => {
  const html = markdownToHtml("Programs:\n| Program | Times | Note |\n|:--|--:|:-:|\n| `confetti` | 23 | **most** |\n| rapid | 19 | [docs](https://example.com) |\n\nAfter.");
  assert.match(html, /<p>Programs:<\/p>\n<div class="markdown-table">/);
  assert.match(html, /tabindex="0" role="region" aria-label="Table"/);
  assert.match(html, /<th scope="col" style="text-align:right">Times<\/th>/);
  assert.match(html, /<td style="text-align:left"><code>confetti<\/code><\/td>/);
  assert.match(html, /<td style="text-align:center"><strong>most<\/strong><\/td>/);
  assert.match(html, /href="https:\/\/example.com"/);
  assert.match(html, /<p>After\.<\/p>\n$/);
});

test("tables allow optional outer pipes, escaped pipes and uneven body rows", () => {
  const html = markdownToHtml("Name | Value\n--- | ---\n`a\\|b` | left\\|right\nshort |\nextra | kept | ignored");
  assert.match(html, /<code>a\|b<\/code>/);
  assert.match(html, />left\|right<\/td>/);
  assert.match(html, />short<\/td>\n<td><\/td>/);
  assert.doesNotMatch(html, /ignored/);
  assert.equal((html.match(/<td(?: |\>)/g) ?? []).length, 6);
  assert.match(markdownToHtml("| Name |\n| --- |\n| last\\|"), />last\|<\/td>/);
});

test("table recognition rejects malformed headers and stays out of fences", () => {
  for (const source of ["a | b\n- | nope", "a | b\n| - |", "a | b\n| -", "plain | text"]) {
    assert.doesNotMatch(markdownToHtml(source), /<table>/);
  }
  assert.doesNotMatch(markdownToHtml("```md\n| a | b |\n| --- | --- |\n```"), /<table>/);
  assert.match(markdownToHtml("> a | b\n> --- | ---\n> 1 | 2"), /<blockquote>\n<div class="markdown-table">/);
  assert.match(markdownToHtml("a | b\n--- | ---\n1 | 2\n# Next"), /<h1>Next<\/h1>\n$/);
});

test("table cells escape HTML and disallow active links", () => {
  const html = markdownToHtml('| <img src=x onerror=alert(1)> | Link |\n| --- | --- |\n| <script>x</script> | [bad](javascript:alert) |');
  assert.doesNotMatch(html, /<img|<script|href="javascript:/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&lt;script&gt;/);
});

test("incomplete streamed tables become tables only when the delimiter is valid", () => {
  const header = "| Program | Times |\n";
  assert.doesNotMatch(markdownToHtml(header + "| --- |"), /<table>/);
  assert.match(markdownToHtml(header + "| --- | --- |"), /<table>/);
  assert.match(markdownToHtml(header + "| --- | --- |\n| confetti | 23"), />23<\/td>/);
});

test("supports nested CommonMark lists and OpenClaw disclosure blocks", () => {
  const html = markdownToHtml("<details><summary>More **info**</summary>\n\n- one\n  - nested\n\n</details>");
  assert.match(html, /^<details><summary>More <strong>info<\/strong><\/summary>/);
  assert.match(html, /<li>one\n<ul>\n<li>nested<\/li>/);
  assert.match(html, /<\/ul>\n<\/details>\n$/);
  assert.match(markdownToHtml("<details open>\n<summary>Streaming</summary>\nbody"), /^<details open>/);
  assert.match(markdownToHtml("<details open>\n<summary>Streaming</summary>\nbody"), /<\/details>\n$/);
});

test("escapes raw HTML while allowing line breaks and trusted task controls", () => {
  const html = markdownToHtml("safe<br>line <img src=x onerror=alert(1)>\n\n- [ ] task");
  assert.match(html, /safe<br>line &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /<input class="task-list-item-checkbox"/);
});

test("blocks remote images, permits inline data images and drops local image sources", () => {
  const html = markdownToHtml("![remote](https://example.com/a.png) ![inline](data:image/png;base64,AAAA) ![local](/a.png)");
  assert.match(html, /External image not loaded: remote/);
  assert.match(html, /href="https:\/\/example\.com\/a\.png"/);
  assert.match(html, /<button type="button" class="markdown-image-button" data-media-viewer aria-label="Open image: inline"><img src="data:image\/png;base64,AAAA" alt="inline"><\/button>/);
  assert.doesNotMatch(html, /src="\/a\.png"/);
  assert.match(html, / local<\/p>/);
});

const ARTIFACT = "/__hui/media/12345678-1234-4123-8123-123456789abc";

test("renders HUI media artifacts from Markdown images and links as their media kinds", () => {
  const html = markdownToHtml([
    `![Desktop shot](${ARTIFACT}/desktop.png)`,
    `[Recorded clip](${ARTIFACT}/clip.mp4)`,
    `[Voice note](${ARTIFACT}/voice.mp3)`,
    `[Log bundle](${ARTIFACT}/trace.zip)`,
  ].join("\n\n"));
  assert.match(html, /<button type="button" class="markdown-image-button" data-media-viewer data-media-name="desktop\.png" aria-label="Open image: Desktop shot"><img src="\/__hui\/media\/12345678-1234-4123-8123-123456789abc\/desktop\.png" alt="Desktop shot" loading="lazy" decoding="async"><\/button>/);
  assert.match(html, /<video class="markdown-media-artifact markdown-media-artifact--video" controls preload="metadata" src="\/__hui\/media\/12345678-1234-4123-8123-123456789abc\/clip\.mp4" aria-label="Recorded clip">Recorded clip<\/video>/);
  assert.match(html, /<audio class="markdown-media-artifact markdown-media-artifact--audio" controls preload="metadata" src="\/__hui\/media\/12345678-1234-4123-8123-123456789abc\/voice\.mp3" aria-label="Voice note">Voice note<\/audio>/);
  assert.match(html, /<a class="markdown-media-artifact markdown-media-artifact--file" href="\/__hui\/media\/12345678-1234-4123-8123-123456789abc\/trace\.zip" download="trace\.zip">Log bundle<\/a>/);
  assert.match(markdownToHtml(`![Clip](${ARTIFACT}/clip.mp4)`), /<video /);
});

test("keeps artifact links in agent replies and rejects lookalike local paths", () => {
  const agent = agentMarkdownToHtml(`See [Desktop](${ARTIFACT}/desktop.png) and [missing](/__hui/media/0/desktop.png).`);
  assert.match(agent, /<button type="button" class="markdown-image-button" data-media-viewer data-media-name="desktop\.png" aria-label="Open image: Desktop">/);
  assert.doesNotMatch(agent, /hui-file-ref[^>]*12345678-1234-4123-8123-123456789abc/u);
  assert.doesNotMatch(markdownToHtml(`![x](${ARTIFACT}/bad%2Fname.png)`), /<img|<video|<audio|<a class="markdown-media-artifact/u);
});

test("renders Mermaid fences as isolated lazy diagram elements", () => {
  const html = markdownToHtml("```mermaid\nflowchart LR\n  A[Idea] --> B[Model]\n```");
  assert.match(html, /^<hui-mermaid class="markdown-mermaid" role="figure" aria-label="Mermaid diagram" tabindex="0">/);
  assert.match(html, /<template>flowchart LR\n  A\[Idea\] --&gt; B\[Model\]\n<\/template>/);
  assert.doesNotMatch(html, /code-block-wrapper|<svg/i);
});

test("renders Vega-Lite chart fences as isolated lazy chart elements", () => {
  const source = '```chart\n{"data":{"values":[{"x":"A","y":2}]},"mark":"bar"}\n```';
  const html = markdownToHtml(source);
  assert.match(html, /^<hui-vega-chart class="markdown-vega-chart" role="figure" aria-label="Data chart" tabindex="0">/);
  assert.match(html, /<template>\{&quot;data&quot;:\{&quot;values&quot;:\[\{&quot;x&quot;:&quot;A&quot;,&quot;y&quot;:2\}\]\},&quot;mark&quot;:&quot;bar&quot;\}\n<\/template>/);
  assert.doesNotMatch(html, /<svg|code-block-wrapper/iu);
});

test("renders inline and display math without treating ordinary currency as math", () => {
  const html = markdownToHtml("Euler wrote $e^{i\\pi}+1=0$.\n\n$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n\nThe price is $56 and the cap is $99.");
  assert.match(html, /<hui-math class="markdown-math markdown-math--inline" data-display="inline" role="math"><template>e\^\{i\\pi\}\+1=0<\/template><\/hui-math>/u);
  assert.match(html, /<hui-math class="markdown-math markdown-math--block" data-display="block" role="math" tabindex="0"><template>\\int_0\^1 x\^2 \\, dx = \\frac\{1\}\{3\}<\/template><\/hui-math>/u);
  assert.match(html, /The price is \$56 and the cap is \$99\./u);
});

test("renders GitHub-style alert blockquotes and preserves ordinary quotes", () => {
  // The markup the composer's note block draws is this one (`../composer/rich/schema.ts`'s `toDOM`), so a note draft and
  // the transcript it becomes are the same callout: the kind's class, its label as the aria-label and the title.
  assert.equal(
    markdownToHtml("> [!NOTE]\n> hi"),
    '<aside class="markdown-alert markdown-alert--note" aria-label="Note"><div class="markdown-alert__title">Note</div><div class="markdown-alert__body"><p>hi</p>\n</div></aside>\n',
  );
  const html = markdownToHtml("> [!WARNING]\n> Check **the inputs**.\n\n> Ordinary quote");
  assert.match(html, /<aside class="markdown-alert markdown-alert--warning" aria-label="Warning">/u);
  assert.match(html, /<div class="markdown-alert__title">Warning<\/div>/u);
  assert.match(html, /Check <strong>the inputs<\/strong>\./u);
  assert.match(html, /<blockquote>\n<p>Ordinary quote<\/p>\n<\/blockquote>/u);
  // Only the five kinds are an alert, and only a quote's first line names one: everything else is the quote it reads as.
  assert.equal(markdownToHtml("> [!FOO]"), "<blockquote>\n<p>[!FOO]</p>\n</blockquote>\n");
  assert.equal(markdownToHtml("> one\n> [!NOTE]"), "<blockquote>\n<p>one<br>\n[!NOTE]</p>\n</blockquote>\n");
  // An alert inside a quote nests in it.
  assert.equal(
    markdownToHtml("> > [!NOTE]\n> > body"),
    '<blockquote>\n<aside class="markdown-alert markdown-alert--note" aria-label="Note"><div class="markdown-alert__title">Note</div><div class="markdown-alert__body"><p>body</p>\n</div></aside>\n</blockquote>\n',
  );
});

test("embeds only isolated bare X post URLs and keeps other link forms ordinary", () => {
  const bare = markdownToHtml("https://x.com/openai/status/123456789");
  assert.match(bare, /^<hui-tweet-embed data-tweet-id="123456789" data-url="https:\/\/x\.com\/openai\/status\/123456789"><\/hui-tweet-embed>$/);
  assert.doesNotMatch(bare, /<p>/);

  const twitter = markdownToHtml("<https://twitter.com/example/status/42>");
  assert.match(twitter, /data-tweet-id="42"/);
  assert.match(twitter, /data-url="https:\/\/twitter\.com\/example\/status\/42"/);

  for (const source of [
    "See https://x.com/openai/status/123456789 for context.",
    "[Read the post](https://x.com/openai/status/123456789)",
    "https://x.com/openai",
    "http://x.com/openai/status/123456789",
  ]) {
    assert.doesNotMatch(markdownToHtml(source), /<hui-tweet-embed/);
  }
});

test("embeds isolated Slack conversation links without resolving private content", () => {
  const message = markdownToHtml("https://acme.slack.com/archives/C01234567/p1723456789012345");
  assert.match(message, /^<hui-slack-link data-url="https:\/\/acme\.slack\.com\/archives\/C01234567\/p1723456789012345"/u);
  assert.match(message, /data-workspace="acme" data-channel-id="C01234567" data-kind="message"><\/hui-slack-link>$/u);
  assert.doesNotMatch(message, /<p>/u);

  const channel = markdownToHtml("<https://app.slack.com/client/T01234567/C01234567>");
  assert.match(channel, /data-workspace="T01234567" data-channel-id="C01234567" data-kind="channel"/u);

  for (const source of [
    "See https://acme.slack.com/archives/C01234567 for context.",
    "[Open the channel](https://acme.slack.com/archives/C01234567)",
    "http://acme.slack.com/archives/C01234567",
  ]) assert.doesNotMatch(markdownToHtml(source), /<hui-slack-link/u);
});

test("parses each distinct Markdown source once so re-renders stay cheap", () => {
  const parsed: string[] = [];
  const render = createMarkdownCache((source) => {
    parsed.push(source);
    return `<p>${source}</p>`;
  });

  // A transcript re-renders in full on every keystroke and streamed token.
  for (const source of ["first", "second", "first", "second", "first"]) {
    assert.equal(render(source), `<p>${source}</p>`);
  }
  assert.deepEqual(parsed, ["first", "second"]);
});

test("the Markdown cache stays bounded and still renders evicted sources", () => {
  const render = createMarkdownCache((source) => `<p>${source}</p>`);
  for (let index = 0; index <= 2_000; index += 1) assert.equal(render(`value ${index}`), `<p>value ${index}</p>`);
  // The oldest entries were dropped, and re-rendering one is still correct.
  assert.equal(render("value 0"), "<p>value 0</p>");
  assert.equal(render("value 2000"), "<p>value 2000</p>");
});


test("agent replies wrap path-shaped code spans and link targets as file references, nothing else", () => {
  const html = agentMarkdownToHtml([
    "Edited `src/lib/x.ts:42` and `README.md`; run `npm test`, call `foo()`, bump `1.2.3`, pass `--flag`.",
    "",
    "See [the guide](docs/guide.md#L7), [site](https://example.com/a.ts) and [`code`](src/y.ts).",
    "",
    "Plain prose src/lib/x.ts stays prose.",
    "",
    "```ts",
    "import x from \"src/lib/x.ts\";",
    "```",
  ].join("\n"));
  assert.match(html, /<hui-file-ref data-path="src\/lib\/x\.ts" data-line="42"><code>src\/lib\/x\.ts:42<\/code><\/hui-file-ref>/u);
  assert.match(html, /<hui-file-ref data-path="README\.md"><code>README\.md<\/code><\/hui-file-ref>/u);
  for (const text of ["npm test", "foo()", "1.2.3", "--flag"]) assert.match(html, new RegExp(`(?<!data-path=")<code>${text.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&")}</code>`, "u"));
  assert.equal(html.match(/<hui-file-ref /gu)?.length, 4, "x.ts, README.md, the guide link and the code link");
  assert.match(html, /<hui-file-ref data-path="docs\/guide\.md" data-line="7">the guide<\/hui-file-ref>/u);
  assert.match(html, /<hui-file-ref data-path="src\/y\.ts"><code>code<\/code><\/hui-file-ref>/u, "a link's own code span is not wrapped twice");
  assert.match(html, /<a href="https:\/\/example\.com\/a\.ts" target="_blank"/u);
  assert.match(html, /Plain prose src\/lib\/x\.ts stays prose\./u);
  const fenced = /<code class="language-ts">([\s\S]*?)<\/code>/u.exec(html);
  assert.ok(fenced, "the fence renders a language-ts code element");
  const fencedBody = fenced[1] ?? "";
  assert.equal(
    fencedBody.replace(/<span class="code-block-token--[a-z]+">/gu, "").replaceAll("</span>", ""),
    "import x from &quot;src/lib/x.ts&quot;;",
    "a fenced import stays code, not a file chip",
  );
  assert.doesNotMatch(fencedBody, /hui-file-ref/u, "file references never reach a fenced code block");
  assert.doesNotMatch(html, /<a href="docs\/guide\.md/u, "a file link is never a relative page link");
});

test("file references are escaped and absent from other Markdown", () => {
  assert.doesNotMatch(markdownToHtml("Edited `src/lib/x.ts`."), /hui-file-ref/u, "hovercards, previews and user text keep plain code");
  const html = agentMarkdownToHtml("Read [x](file:///srv/app/main.go:3) and [y](javascript:alert(1)).");
  assert.match(html, /<hui-file-ref data-path="\/srv\/app\/main\.go" data-line="3">x<\/hui-file-ref>/u);
  assert.doesNotMatch(html, /javascript:/u);
  assert.match(agentMarkdownToHtml("`a/<b>.ts`"), /<code>a\/&lt;b&gt;\.ts<\/code>/u);
});

test("keeps in-app Markdown links as links and still wraps real file paths", () => {
  const html = agentMarkdownToHtml([
    "[open the chat](/sessions/abc-123) [settings](/settings/models)",
    "",
    "[a file](docs/design.md) [a folder](/abs/dir/x.md)",
  ].join("\n"));
  assert.match(html, /<a href="\/sessions\/abc-123">open the chat<\/a>/u, "a chat link stays the link the app navigates");
  assert.match(html, /<a href="\/settings\/models">settings<\/a>/u, "so does a Settings link");
  assert.equal(html.match(/<hui-file-ref /gu)?.length, 2, "the in-app links are not file references");
  assert.match(html, /<hui-file-ref data-path="docs\/design\.md">a file<\/hui-file-ref>/u);
  assert.match(html, /<hui-file-ref data-path="\/abs\/dir\/x\.md">a folder<\/hui-file-ref>/u);
});

test("a session reference becomes a chip in prose and nowhere else", () => {
  const chip = (query: string, typed = query) => `<hui-session-ref data-query="${query}">session:${typed}</hui-session-ref>`;
  const prose = agentMarkdownToHtml("See session:195c3659 and session:195c3659-aaaa-4aaa-8aaa-aaaaaaaaaaaa.");
  assert.match(prose, new RegExp(chip("195c3659"), "u"), "a hex prefix of eight characters is a chip");
  assert.match(prose, new RegExp(chip("195c3659-aaaa-4aaa-8aaa-aaaaaaaaaaaa"), "u"), "so is a full id");
  assert.match(prose, /<p>See <hui-session-ref data-query="195c3659">session:195c3659<\/hui-session-ref> and/u, "the prose around it is untouched");

  const kept = agentMarkdownToHtml([
    "`session:195c3659`",
    "$session:195c3659$",
    "```",
    "session:195c3659",
    "```",
    "[session:195c3659](/sessions/195c3659-aaaa-4aaa-8aaa-aaaaaaaaaaaa)",
    "xsession:195c3659 a/session:195c3659 session:195c365 session:195c365z",
  ].join("\n\n"));
  assert.match(kept, /<code>session:195c3659<\/code>/u, "an inline code span stays code");
  assert.match(kept, /<a href="\/sessions\/195c3659-aaaa-4aaa-8aaa-aaaaaaaaaaaa">session:195c3659<\/a>/u, "a link's own label stays the link");
  assert.match(kept, /xsession:195c3659 a\/session:195c3659 session:195c365 session:195c365z/u, "a reference inside a word, a path or with no hex after it is prose");
  assert.equal(kept.match(/<hui-session-ref /gu)?.length ?? 0, 0, "math, a fence and a link label never hold a chip");
  assert.doesNotMatch(markdownToHtml("session:195c3659"), /hui-session-ref/u, "the plain parser (user text, hovercards) never chips");
});

test("a session reference ends at a separator and never swallows the one after it", () => {
  // The run is hexadecimal digits and dashes: a separator ends it instead of joining the query.
  assert.match(
    agentMarkdownToHtml("See session:195c3659_."),
    /<hui-session-ref data-query="195c3659">session:195c3659<\/hui-session-ref>_/u,
    "a trailing underscore ends the run, the chip is drawn and the `_` stays text",
  );

  // An underscore glued to another word makes one word, so the first reference here is prose; the scan resumes after
  // its `session:` prefix and still finds the second, which the greedy run used to swallow.
  const glued = agentMarkdownToHtml("See session:0badc0de_session:195c3659.");
  assert.match(
    glued,
    /<p>See session:0badc0de_<hui-session-ref data-query="195c3659">session:195c3659<\/hui-session-ref>\.<\/p>/u,
    "the first is the text that was typed, the second is the chip",
  );
  assert.equal(glued.match(/<hui-session-ref /gu)?.length ?? 0, 1, "exactly one chip");

  // A script that runs on without spaces between words is not a word the run is glued to.
  assert.match(
    agentMarkdownToHtml("chat session:195c3659です"),
    /<hui-session-ref data-query="195c3659">session:195c3659<\/hui-session-ref>です/u,
    "CJK text right after the reference is text beside the chip, not part of a longer word",
  );
});

test("a session reference inside a file reference's label stays plain", () => {
  const html = agentMarkdownToHtml("[session:195c3659](docs/design.md)");
  assert.match(html, /<hui-file-ref data-path="docs\/design\.md">session:195c3659<\/hui-file-ref>/u, "the link is the file reference, its label untouched");
  assert.doesNotMatch(html, /hui-session-ref/u, "a file reference is one control: its label never chips inside it");
  assert.match(
    agentMarkdownToHtml("See session:195c3659"),
    /<hui-session-ref data-query="195c3659">session:195c3659<\/hui-session-ref>/u,
    "the same text in prose still chips",
  );
});
