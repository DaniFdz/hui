/**
 * Fenced and indented code blocks: what a fence's info string sets (language, filename, line numbers, highlighted
 * lines, wrap, max height and whether the block is copyable), the HTML every renderer draws for it, and the small
 * per-language colourisers that turn a block's source into escaped token spans. The markup matches the controls
 * `blocks.ts` wires up, and the source round-trips through the token spans once they are stripped. CRLF and lone CR
 * line endings normalise to LF, so every reader below splits lines on `\n` alone.
 */
export type CodeBlockInfo = {
  language: string;
  filename?: string;
  showLineNumbers: boolean;
  highlightLines: readonly (readonly [number, number])[];
  wrap: boolean;
  maxHeight?: string;
  copyable: boolean;
};

type TokenKind = "com" | "str" | "kw" | "num" | "lit" | "fn" | "key" | "var";

type Token = { kind?: TokenKind; text: string };

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

const MAX_HIGHLIGHT_RANGES = 1000;
const MAX_COLORED_SOURCE_CHARS = 100_000;
const PREVIEW_LINES = 7;
const MAX_HEIGHT_RE = /^(\d+(?:\.\d+)?)(px|rem|em|vh|dvh|svh|lvh|vw|vmin|vmax|ch|pt)?$/iu;
const TRUE_FLAG_VALUES = new Set(["true", "1", "yes", "on"]);
const ATTRIBUTE_KEYS = new Set([
  "filename",
  "title",
  "showlinenumbers",
  "linenumbers",
  "highlightlines",
  "highlight",
  "wrap",
  "maxheight",
  "copyable",
]);

function normalizeAttributeKey(raw: string): string {
  return raw.toLowerCase().replace(/[-_]/gu, "");
}

function parseHighlightLines(raw: string): (readonly [number, number])[] {
  const ranges: (readonly [number, number])[] = [];
  for (const item of raw.replace(/\s*-\s*/gu, "-").split(/[\s,]+/u)) {
    if (!item) continue;
    if (ranges.length >= MAX_HIGHLIGHT_RANGES) break;
    const match = /^(\d+)(?:-(\d+))?$/u.exec(item);
    if (!match) continue;
    const start = Number(match[1]);
    const end = match[2] === undefined ? start : Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) continue;
    if (start <= 0 || end < start) continue;
    ranges.push([start, end]);
  }
  return ranges;
}

/** Positive integers or decimals in px, rem, em, viewport and typographic units; a bare number means px. */
function parseMaxHeight(raw: string): string | undefined {
  const match = MAX_HEIGHT_RE.exec(raw.trim());
  if (!match) return undefined;
  const numberText = match[1] ?? "";
  const amount = Number(numberText);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const unit = (match[2] ?? "px").toLowerCase();
  return `${numberText}${unit}`;
}

function unescapeQuoted(value: string): string {
  let text = "";
  for (let index = 0; index < value.length; index += 1) {
    const character = value.charAt(index);
    if (character !== "\\" || index + 1 >= value.length) {
      text += character;
      continue;
    }
    const next = value.charAt(index + 1);
    index += 1;
    if (next === "n") text += "\n";
    else if (next === "t") text += "\t";
    else if (next === "r") text += "\r";
    else text += next;
  }
  return text;
}

/** Reads a fence's info string: the leading word is the language, the rest are `key`, `key=value`,
 * `key="quoted value"` or `key='quoted value'` attributes, with whitespace allowed around `=`. When that leading
 * word names an attribute instead of a language (` ```showLineNumbers `), the language stays empty and the whole
 * info string parses as attributes. Unknown keys and malformed tokens are ignored. */
export function parseCodeBlockInfo(info: string): CodeBlockInfo {
  const trimmed = info.trim();
  let cursor = 0;
  while (cursor < trimmed.length && !/\s/u.test(trimmed.charAt(cursor))) cursor += 1;
  const firstToken = trimmed.slice(0, cursor);
  const attributeOnly = ATTRIBUTE_KEYS.has(normalizeAttributeKey(firstToken.split("=", 1)[0] ?? ""));
  const language = attributeOnly ? "" : firstToken;
  if (attributeOnly) cursor = 0;

  let filename: string | undefined;
  let showLineNumbers = false;
  let highlightLines: (readonly [number, number])[] = [];
  let wrap = false;
  let maxHeight: string | undefined;
  let copyable = true;

  while (cursor < trimmed.length) {
    while (cursor < trimmed.length && /\s/u.test(trimmed.charAt(cursor))) cursor += 1;
    if (cursor >= trimmed.length) break;
    const keyStart = cursor;
    while (cursor < trimmed.length && !/[\s=]/u.test(trimmed.charAt(cursor))) cursor += 1;
    const rawKey = trimmed.slice(keyStart, cursor);
    const keyEnd = cursor;
    let equals = cursor;
    while (equals < trimmed.length && /\s/u.test(trimmed.charAt(equals))) equals += 1;
    let hasValue = false;
    let value = "";
    if (trimmed.charAt(equals) === "=") {
      hasValue = true;
      cursor = equals + 1;
      while (cursor < trimmed.length && /\s/u.test(trimmed.charAt(cursor))) cursor += 1;
      const quote = trimmed.charAt(cursor);
      if (quote === '"' || quote === "'") {
        cursor += 1;
        let closed = false;
        let raw = "";
        while (cursor < trimmed.length) {
          const character = trimmed.charAt(cursor);
          if (character === "\\" && cursor + 1 < trimmed.length) {
            raw += character + trimmed.charAt(cursor + 1);
            cursor += 2;
            continue;
          }
          if (character === quote) {
            cursor += 1;
            closed = true;
            break;
          }
          raw += character;
          cursor += 1;
        }
        if (!closed) break;
        value = unescapeQuoted(raw);
      } else {
        const valueStart = cursor;
        while (cursor < trimmed.length && !/\s/u.test(trimmed.charAt(cursor))) cursor += 1;
        value = trimmed.slice(valueStart, cursor);
      }
    } else {
      // No `=`: leave the cursor at the key so the next token still parses as its own attribute.
      cursor = keyEnd;
    }
    if (!rawKey) continue;
    const key = normalizeAttributeKey(rawKey);
    const trimmedValue = value.trim();
    // `key=` with nothing after it leaves a flag at its default rather than turning it off.
    const valued = hasValue && trimmedValue !== "";
    const flag = valued ? TRUE_FLAG_VALUES.has(trimmedValue.toLowerCase()) : true;
    const setsFlag = !hasValue || valued;
    switch (key) {
      case "filename":
      case "title":
        if (valued) filename = value;
        break;
      case "showlinenumbers":
      case "linenumbers":
        if (setsFlag) showLineNumbers = flag;
        break;
      case "highlightlines":
      case "highlight":
        if (hasValue) highlightLines = parseHighlightLines(value);
        break;
      case "wrap":
        if (setsFlag) wrap = flag;
        break;
      case "maxheight":
        if (hasValue) maxHeight = parseMaxHeight(value);
        break;
      case "copyable":
        if (setsFlag) copyable = flag;
        break;
      default:
        break;
    }
  }

  return { language, filename, showLineNumbers, highlightLines, wrap, maxHeight, copyable };
}

const LANGUAGE_LABELS: Record<string, string> = {
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "TSX",
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "JSX",
  mjs: "JavaScript",
  cjs: "JavaScript",
  json: "JSON",
  jsonc: "JSON",
  bash: "Bash",
  sh: "Shell",
  shell: "Shell",
  zsh: "Zsh",
  console: "Terminal",
  python: "Python",
  py: "Python",
};

function languageDisplay(language: string): string {
  if (!language) return "code";
  return LANGUAGE_LABELS[language.toLowerCase()] ?? language;
}

type Family = "js" | "json" | "bash" | "python";

const FAMILY_BY_LANGUAGE: Record<string, Family> = {
  js: "js",
  ts: "js",
  tsx: "js",
  jsx: "js",
  typescript: "js",
  javascript: "js",
  mjs: "js",
  cjs: "js",
  json: "json",
  jsonc: "json",
  bash: "bash",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  python: "python",
  py: "python",
};

interface RuleSpec {
  kind: TokenKind;
  pattern: RegExp;
  accept?: (source: string, index: number) => boolean;
}

interface CompiledColorizer {
  regex: RegExp;
  rules: readonly RuleSpec[];
}

const JS_COM = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/;
const JS_STR = /"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\[\s\S]|[^`\\])*`?/;
const JS_NUM = /\b(?:0[xX][\da-fA-F]+|0[bB][01]+|0[oO][0-7]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/;
const JS_KW = /\b(?:abstract|as|async|await|break|case|catch|class|const|continue|declare|default|delete|do|else|enum|export|extends|finally|for|from|function|get|if|implements|import|in|infer|instanceof|interface|is|keyof|let|namespace|new|of|private|protected|public|readonly|return|satisfies|set|static|super|switch|this|throw|try|type|typeof|var|void|while|yield)\b/;
const JS_LIT = /\b(?:true|false|null|undefined|NaN|Infinity)\b/;
const JS_FN = /\b[A-Za-z_$][\w$]*(?=\s*\()/;

const JSON_COM = JS_COM;
const JSON_KEY = /"(?:\\.|[^"\\\n])*"(?=\s*:)/;
const JSON_STR = /"(?:\\.|[^"\\\n])*"?/;
const JSON_NUM = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/;
const JSON_LIT = /\b(?:true|false|null)\b/;

const BASH_STR = /"(?:\\.|[^"\\])*"?|'[^']*'?/;
const BASH_COM = /#[^\n]*/;
const BASH_VAR = /\$\{[^}\n]*\}?|\$[A-Za-z_]\w*|\$[0-9@*#?$!-]/;
const BASH_KW = /\b(?:case|declare|do|done|elif|else|esac|exit|export|fi|for|function|if|in|local|readonly|return|select|shift|source|then|time|until|unset|while)\b/;
const BASH_CMD = /[A-Za-z_][\w./-]*/;

const PYTHON_STR = /(?:[rRbBuUfF]{0,2})(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)/;
const PYTHON_COM = /#[^\n]*/;
const PYTHON_DECORATOR = /@[A-Za-z_][\w.]*/;
const PYTHON_NUM = /\b(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/;
const PYTHON_LIT = /\b(?:True|False|None|self|cls)\b/;
const PYTHON_KW = /\b(?:and|as|assert|async|await|break|case|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|match|nonlocal|not|or|pass|raise|return|try|while|with|yield)\b/;
const PYTHON_FN = /\b[A-Za-z_]\w*(?=\s*\()/;

function bashCommentAt(source: string, index: number): boolean {
  if (index === 0) return true;
  const previous = source.charAt(index - 1);
  return /\s/u.test(previous) || ";|&(".includes(previous);
}

function bashCommandAt(source: string, index: number): boolean {
  let cursor = index - 1;
  while (cursor >= 0) {
    const character = source.charAt(cursor);
    if (character === " " || character === "\t") {
      cursor -= 1;
      continue;
    }
    return character === "\n" || character === ";" || character === "|" || character === "&" || character === "(";
  }
  return true;
}

const RULES_BY_FAMILY: Record<Family, readonly RuleSpec[]> = {
  js: [
    { kind: "com", pattern: JS_COM },
    { kind: "str", pattern: JS_STR },
    { kind: "num", pattern: JS_NUM },
    { kind: "kw", pattern: JS_KW },
    { kind: "lit", pattern: JS_LIT },
    { kind: "fn", pattern: JS_FN },
  ],
  json: [
    { kind: "com", pattern: JSON_COM },
    { kind: "key", pattern: JSON_KEY },
    { kind: "str", pattern: JSON_STR },
    { kind: "num", pattern: JSON_NUM },
    { kind: "lit", pattern: JSON_LIT },
  ],
  bash: [
    { kind: "str", pattern: BASH_STR },
    { kind: "com", pattern: BASH_COM, accept: bashCommentAt },
    { kind: "var", pattern: BASH_VAR },
    { kind: "kw", pattern: BASH_KW },
    { kind: "fn", pattern: BASH_CMD, accept: bashCommandAt },
  ],
  python: [
    { kind: "str", pattern: PYTHON_STR },
    { kind: "com", pattern: PYTHON_COM },
    { kind: "fn", pattern: PYTHON_DECORATOR },
    { kind: "num", pattern: PYTHON_NUM },
    { kind: "lit", pattern: PYTHON_LIT },
    { kind: "kw", pattern: PYTHON_KW },
    { kind: "fn", pattern: PYTHON_FN },
  ],
};

const colorizerCache = new Map<Family, CompiledColorizer>();

function colorizerFor(family: Family): CompiledColorizer {
  const cached = colorizerCache.get(family);
  if (cached) return cached;
  const rules = RULES_BY_FAMILY[family];
  const regex = new RegExp(rules.map((rule) => `(${rule.pattern.source})`).join("|"), "g");
  const compiled = { regex, rules };
  colorizerCache.set(family, compiled);
  return compiled;
}

function tokenize(source: string, family: Family | undefined): Token[] {
  if (!source) return [];
  if (!family || source.length > MAX_COLORED_SOURCE_CHARS) return [{ text: source }];
  const { regex, rules } = colorizerFor(family);
  const tokens: Token[] = [];
  let last = 0;
  regex.lastIndex = 0;
  for (;;) {
    const match = regex.exec(source);
    if (!match) break;
    const index = match.index;
    const text = match[0];
    if (!text) {
      regex.lastIndex = index + 1;
      continue;
    }
    let rule: RuleSpec | undefined;
    for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
      if (match[ruleIndex + 1] !== undefined) {
        rule = rules[ruleIndex];
        break;
      }
    }
    if (!rule || (rule.accept && !rule.accept(source, index))) {
      regex.lastIndex = index + 1;
      continue;
    }
    if (index > last) tokens.push({ text: source.slice(last, index) });
    tokens.push({ kind: rule.kind, text });
    last = index + text.length;
  }
  if (last < source.length) tokens.push({ text: source.slice(last) });
  return tokens;
}

function splitTokenLines(tokens: readonly Token[], lineCount: number): Token[][] {
  const lines: Token[][] = Array.from({ length: lineCount }, () => []);
  let line = 0;
  for (const token of tokens) {
    const parts = token.text.split("\n");
    for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
      if (partIndex > 0) line += 1;
      const text = parts[partIndex];
      if (!text || line >= lineCount) continue;
      lines[line]?.push(token.kind ? { kind: token.kind, text } : { text });
    }
  }
  return lines;
}

function renderTokens(tokens: readonly Token[]): string {
  let html = "";
  for (const token of tokens) {
    const escaped = escapeHtml(token.text);
    html += token.kind ? `<span class="code-block-token--${token.kind}">${escaped}</span>` : escaped;
  }
  return html;
}

function isHighlighted(lineNumber: number, ranges: readonly (readonly [number, number])[]): boolean {
  for (const [start, end] of ranges) {
    if (lineNumber >= start && lineNumber <= end) return true;
  }
  return false;
}

function renderLineLayout(
  lines: readonly Token[][],
  showLineNumbers: boolean,
  highlightLines: readonly (readonly [number, number])[],
): string {
  let html = "";
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const marked = isHighlighted(lineNumber, highlightLines);
    html += `<span class="code-block-line${marked ? " is-highlighted" : ""}">`;
    if (showLineNumbers) html += `<span class="code-block-line-number" aria-hidden="true">${lineNumber}</span>`;
    html += `<span class="code-block-text">${renderTokens(lines[index] ?? [])}</span>`;
    html += "</span>";
  }
  return html;
}

const COPY_BUTTON = '<button type="button" class="code-block-copy" data-copy-code aria-label="Copy code"><span class="code-block-copy__idle" aria-hidden="true"></span><span class="code-block-copy__done" aria-hidden="true"></span><span class="code-block-copy__failed" aria-hidden="true">!</span></button>';

function wrapButton(label: string, pressed: boolean): string {
  return `<button type="button" class="code-block-wrap" aria-label="${label}" data-hui-tooltip="${label}" aria-pressed="${String(pressed)}"><span class="code-block-wrap__enable" aria-hidden="true"></span><span class="code-block-wrap__disable" aria-hidden="true"></span></button>`;
}

/** The last line a highlight range marks inside a block, or 0 when none falls in it. */
function lastHighlightedLine(ranges: readonly (readonly [number, number])[], lineCount: number): number {
  let last = 0;
  for (const [start, end] of ranges) {
    if (start > lineCount) continue;
    last = Math.max(last, Math.min(end, lineCount));
  }
  return last;
}

/** Renders one code block: its wrapper, header controls, viewport and, for a block clipped to seven lines, its
 * expand button. CRLF and lone CR line endings normalise to LF, and one trailing newline is dropped. */
export function renderCodeBlock(text: string, info: string): string {
  const source = text.replace(/\r\n?/gu, "\n").replace(/\n$/u, "");
  const parsed = parseCodeBlockInfo(info);
  const language = parsed.language;
  const lowerLanguage = language.toLowerCase();
  const lineCount = source.split("\n").length;
  // Prose, a clipped height or a highlight hidden behind the preview would lose content, so those never fold.
  const foldHidden = ["text", "md", "markdown"].includes(lowerLanguage)
    || Boolean(parsed.maxHeight)
    || lastHighlightedLine(parsed.highlightLines, lineCount) > PREVIEW_LINES;
  const hiddenLines = foldHidden ? 0 : Math.max(0, lineCount - PREVIEW_LINES);
  const classes = [
    hiddenLines > 0 ? " is-collapsible" : "",
    parsed.wrap ? " is-wrapped" : "",
    parsed.showLineNumbers ? " has-line-numbers" : "",
    parsed.maxHeight ? " has-max-height" : "",
  ].join("");
  const styleParts: string[] = [];
  if (parsed.showLineNumbers) styleParts.push(`--code-block-digits: ${String(lineCount).length}`);
  if (parsed.maxHeight) styleParts.push(`--code-block-max-height: ${parsed.maxHeight}`);
  const styleAttr = styleParts.length ? ` style="${styleParts.join("; ")}"` : "";

  const filename = parsed.filename;
  const label = filename || languageDisplay(language);
  const langTooltip = filename ? ` data-hui-tooltip="${escapeHtml(filename)}"` : "";
  const wrapLabel = parsed.wrap ? "Disable word wrap" : "Enable word wrap";
  const wrapControl = wrapButton(wrapLabel, parsed.wrap);
  const header = `<div class="code-block-header"><span class="code-block-lang"${langTooltip}>${escapeHtml(label)}</span><div class="code-block-actions">${wrapControl}${parsed.copyable ? COPY_BUTTON : ""}</div></div>`;

  const family = FAMILY_BY_LANGUAGE[lowerLanguage];
  const tokens = tokenize(source, family);
  const lineLayout = parsed.showLineNumbers || parsed.highlightLines.length > 0;
  const body = lineLayout
    ? renderLineLayout(splitTokenLines(tokens, lineCount), parsed.showLineNumbers, parsed.highlightLines)
    : renderTokens(tokens);
  const languageClass = language ? ` class="language-${escapeHtml(language)}"` : "";
  const viewport = `<div class="code-block-viewport"><pre><code${languageClass}>${body}</code></pre></div>`;
  const hiddenLabel = hiddenLines === 1 ? "1 hidden line" : `${hiddenLines} hidden lines`;
  const expand = hiddenLines > 0
    ? `<button type="button" class="code-block-expand" aria-label="Show ${hiddenLabel}" aria-expanded="false"><span class="code-block-chevron" aria-hidden="true"></span><span>${hiddenLabel}</span></button>`
    : "";

  return `<div class="code-block-wrapper${classes}"${styleAttr}>${header}${viewport}${expand}</div>`;
}
