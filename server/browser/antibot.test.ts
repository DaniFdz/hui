/** What a block looks like: each kind from a page that is one, the ordinary pages that must not read as one, and the
 * bound that keeps a huge page cheap. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { ANTIBOT_HEAD_BYTES, ANTIBOT_KINDS, antibotLine, detectAntibotChallenge } from "./antibot.ts";

const URL = "https://example.com/pricing";

/** A page as an ordinary site serves it: a hero, a nav and a footer, and nothing that proves a human is driving. */
const ORDINARY =
  '<!doctype html><html><head><title>HUI — an agent harness</title><meta name="description" content="Chat with an agent."></head><body><header><nav><a href="/">Home</a><a href="/pricing">Pricing</a></nav></header><main><h1>Ship it</h1><p>An ordinary page.</p></main><footer><p>© 2025 HUI</p></footer></body></html>';

/** A sign-in page as an ordinary site serves it: a 200 that embeds a reCAPTCHA widget and refuses nobody. */
const SIGN_IN_WITH_CAPTCHA =
  '<!doctype html><html><head><title>Sign in — example.com</title></head><body><main><h1>Sign in</h1>' +
  '<form action="/session" method="post"><label>Email <input type="email" name="email"></label>' +
  '<div class="g-recaptcha" data-sitekey="6Lc-fixture"></div><button type="submit">Sign in</button></form></main></body></html>';

test("cloudflare's cf-mitigated challenge header is a block with no HTML signal", () => {
  const headers = { "content-type": "text/html", "cf-mitigated": "challenge" };
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, headers, html: ORDINARY }), { kind: "cloudflare", signal: "cf-mitigated-header" });
  assert.deepEqual(
    detectAntibotChallenge({ url: URL, status: 200, headers: { "CF-Mitigated": "Challenge" }, html: ORDINARY }),
    { kind: "cloudflare", signal: "cf-mitigated-header" },
    "a managed challenge is a 200, and neither the header's name nor its value needs its own case",
  );
});

test("cloudflare's challenge-platform script is a block on its own", () => {
  const html =
    '<!doctype html><html><head><title>example.com</title></head><body><script defer src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 200, html }), { kind: "cloudflare", signal: "challenge-platform-script" });
});

test("cloudflare's interstitial title is a block when nothing else marks it", () => {
  const html = '<!doctype html><html lang="en"><head><title>Just a moment...</title></head><body><div id="challenge-running"></div></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 200, html }), { kind: "cloudflare", signal: "just-a-moment-title" });
});

test("datadome's delivery host is a block, and so is its script with the cookie it writes", () => {
  const hosted = '<html><body><iframe src="https://geo.captcha-delivery.com/captcha/?initialCid=AHrlqAAAAAM&hash=8d3f"></iframe></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html: hosted }), { kind: "datadome", signal: "datadome-captcha-host" });
  const scripted = '<html><body><script>var dd={host:"dd.datadome.test",cookie:"datadome="+document.cookie};</script></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html: scripted }), { kind: "datadome", signal: "datadome-cookie-and-script" });
});

test("perimeterx is a block through its captcha hook or its CDN", () => {
  const hook =
    '<html><body><div id="_pxCaptcha"></div><script src="https://client.px-cloud.net/PX1234/main.min.js"></script><script src="https://captcha.px-cdn.net/PX1234/captcha.js"></script></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html: hook }), { kind: "perimeterx", signal: "px-captcha" });
  const cdn = '<html><body><script src="https://captcha.px-cdn.net/PX1234/captcha.js"></script></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html: cdn }), { kind: "perimeterx", signal: "px-cdn-host" });
});

test("google's sorry page and its unusual-traffic identifier are blocks", () => {
  const sorry = '<html><body><p>Please try again later.</p></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: "https://www.google.com/sorry/index?continue=https://www.google.com/search%3Fq%3Dhui", html: sorry }), {
    kind: "google",
    signal: "google-sorry-url",
  });
  const identifier = '<html><body><script>window.unusualTraffic = { q: "hui" };</script></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: "https://www.google.com/search?q=hui", html: identifier }), { kind: "google", signal: "google-unusual-traffic" });
});

test("akamai's reference number and its edge errors host are blocks", () => {
  const reference = '<html><body><h1>Access Denied</h1><p>Reference #18.a1b2c3d4.1757200000.8f1e2d3</p></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html: reference }), { kind: "akamai", signal: "akamai-reference-number" });
  const edgesuite = '<html><body><p>You do not have permission to access this server.</p><a href="https://errors.edgesuite.net/18.a1b2c3d4.1">errors.edgesuite.net</a></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html: edgesuite }), { kind: "akamai", signal: "akamai-edgesuite-host" });
});

test("a captcha widget on a refusing response is a block", () => {
  for (const name of ["g-recaptcha", "h-captcha", "cf-turnstile"]) {
    const html = `<html><body><form><div class="${name}"></div></form></body></html>`;
    assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html }), { kind: "captcha", signal: "captcha-widget" }, name);
    const inList = `<html><body><div class="field ${name} wide"></div></body></html>`;
    assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html: inList }), { kind: "captcha", signal: "captcha-widget" }, `${name} beside other classes`);
  }
  const sitekey = '<html><body><div data-sitekey="6Lc-abcdef"></div></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html: sitekey }), { kind: "captcha", signal: "captcha-widget" }, "the widget's sitekey");
  const iframe = '<html><body><iframe src="https://challenges.cloudflare.com/turnstile/v0/iframe.html" title="Widget"></iframe></body></html>';
  assert.deepEqual(detectAntibotChallenge({ url: URL, status: 403, html: iframe }), { kind: "captcha", signal: "captcha-widget" }, "a turnstile iframe");
});

test("a captcha iframe on a refusing response is a block on its own", () => {
  const anchor = '<html><body><iframe src="https://www.google.com/recaptcha/api2/anchor?k=6Lc-fixture" title="reCAPTCHA"></iframe></body></html>';
  assert.deepEqual(
    detectAntibotChallenge({ url: URL, status: 403, html: anchor }),
    { kind: "captcha", signal: "captcha-widget" },
    "a challenge page that loads the widget's own frame and no bare class still names the block",
  );
});

test("a sign-in page that embeds a captcha widget is not a block", () => {
  assert.equal(
    detectAntibotChallenge({ url: "https://example.com/sign-in", status: 200, html: SIGN_IN_WITH_CAPTCHA }),
    null,
    "a 200 page that draws g-recaptcha embeds a CAPTCHA, and reporting it would hand off a page that loaded",
  );
});

test("a page with no status never turns its captcha widget into a block", () => {
  assert.equal(detectAntibotChallenge({ url: "https://example.com/sign-in", html: SIGN_IN_WITH_CAPTCHA }), null, "no status, no block");
});

test("an ordinary page is not a block", () => {
  assert.equal(detectAntibotChallenge({ url: URL, status: 200, html: ORDINARY }), null);
});

test("an ordinary error page behind a front end is not a block", () => {
  const nginx = "<html><head><title>403 Forbidden</title></head><body><center><h1>403 Forbidden</h1></center><hr><center>nginx</center></body></html>";
  assert.equal(detectAntibotChallenge({ url: URL, status: 403, headers: { server: "cloudflare", "content-type": "text/html" }, html: nginx }), null);
  assert.equal(
    detectAntibotChallenge({ url: URL, status: 503, headers: { "x-datadome": "protected" }, html: nginx }),
    null,
    "a front end's own header is not a challenge, and a bare status is never one",
  );
});

test("a help page about blocks is not a block", () => {
  const help =
    '<!doctype html><html><head><title>Captcha policy notes</title></head><body><h1>When a site asks you to prove you are human</h1>' +
    "<p>A site may answer with a captcha, a “Just a moment” interstitial or an unusual traffic warning. DataDome serves one from " +
    "captcha-delivery.com. An Akamai block shows a Reference #18. sentence with a hex string after it.</p></body></html>";
  assert.equal(detectAntibotChallenge({ url: "https://help.example.com/notes", status: 200, html: help }), null);
});

test("a page that only names a captcha widget is not a block", () => {
  const prose = '<html><body><p>The form failed because <code>g-recaptcha</code> was still loading.</p></body></html>';
  assert.equal(detectAntibotChallenge({ url: URL, status: 200, html: prose }), null);
});

test("a page that names cloudflare's js-detections script is not a block", () => {
  const prose =
    '<!doctype html><html><head><title>Behind Cloudflare</title></head><body><h1>Our setup</h1>' +
    "<p>This site runs /cdn-cgi/challenge-platform/scripts/jsd/main.js to detect automated clients, so the same path is a page's own script.</p>" +
    '<pre><code>&lt;script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"&gt;&lt;/script&gt;</code></pre>' +
    "</body></html>";
  assert.equal(
    detectAntibotChallenge({ url: URL, status: 200, html: prose }),
    null,
    "Cloudflare's JS-detections script sits on ordinary pages behind it, so its path is not a challenge bundle",
  );
});

test("a page that only talks about cloudflare's challenge cookie is not a block", () => {
  const prose =
    '<html><head><title>Cookies we set</title></head><body><p>Cloudflare writes a <code>__cf_chl_</code> cookie while it checks the browser, then clears it.</p></body></html>';
  assert.equal(detectAntibotChallenge({ url: URL, status: 200, html: prose }), null, "the cookie family is not the challenge object");
});

test("a page that only names perimeterx's cdn is not a block", () => {
  const prose =
    '<html><head><title>Browser checks</title></head><body><p>PerimeterX loads its captcha script from px-cdn.net under a customer id.</p></body></html>';
  assert.equal(detectAntibotChallenge({ url: URL, status: 200, html: prose }), null, "prose that names a host loads nothing from it");
});

test("a page that only names akamai's error host is not a block", () => {
  const prose =
    '<html><head><title>Edge errors</title></head><body><p>An Akamai denial points at errors.edgesuite.net for the reference number.</p></body></html>';
  assert.equal(detectAntibotChallenge({ url: URL, status: 200, html: prose }), null, "a named host is not a frame served from it");
});

test("a cf-mitigated header without the challenge value is not a block", () => {
  assert.equal(detectAntibotChallenge({ url: URL, status: 200, headers: { "cf-mitigated": "none" }, html: ORDINARY }), null);
});

test("a four-megabyte page with no signals is decided from its head", () => {
  const paragraph = "<p>The quick brown fox jumps over the lazy dog.</p>";
  const filler = paragraph.repeat(Math.ceil((4 * 1024 * 1024) / paragraph.length) + 1);
  const html = `<html><body>${filler}</body></html>`;
  assert.ok(html.length > 4 * 1024 * 1024, "the fixture really is over 4 MiB");
  const started = performance.now();
  assert.equal(detectAntibotChallenge({ url: URL, status: 200, html }), null);
  const elapsed = performance.now() - started;
  // The ceiling only has to catch catastrophic backtracking or a scan of the whole document, not microseconds.
  assert.ok(elapsed < 250, `deciding took ${elapsed.toFixed(1)} ms`);
});

test("a signal past the head is not read", () => {
  const marker = '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>';
  assert.equal(detectAntibotChallenge({ url: URL, status: 200, html: `${"a".repeat(ANTIBOT_HEAD_BYTES)}${marker}` }), null);
  assert.deepEqual(
    detectAntibotChallenge({ url: URL, status: 200, html: `<html><body>${marker}</body></html>` }),
    { kind: "cloudflare", signal: "challenge-platform-script" },
    "the same marker inside the head still names the block, so the cut is what hid it",
  );
});

test("a block's line names the kind and the two ways out", () => {
  assert.equal(
    antibotLine({ kind: "cloudflare", signal: "just-a-moment-title" }),
    "Blocked by antibot challenge (cloudflare): Cloudflare served a browser challenge instead of the page. Do not reload or retry in a loop; hand off once to the operator or use a non-browser source.\n" +
      "To clear it by hand, call handoff once with one sentence saying what the operator must do; HUI's browser keeps the cookies of the challenge they clear, so later calls pass. If a second block appears on the same attempt, stop there and report it instead of retrying.",
  );
});

test("every kind carries its own summary and the same way out", () => {
  const ending = "If a second block appears on the same attempt, stop there and report it instead of retrying.";
  const lines = ANTIBOT_KINDS.map((kind) => {
    const line = antibotLine({ kind, signal: "cf-mitigated-header" });
    assert.equal(line.split("\n").length, 2, kind);
    assert.ok(line.startsWith(`Blocked by antibot challenge (${kind}): `), kind);
    assert.ok(line.endsWith(ending), kind);
    return line;
  });
  assert.equal(new Set(lines).size, ANTIBOT_KINDS.length, "no two kinds read the same");
});
