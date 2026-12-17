// The microphone glyph on the composer's Dictate button, drawn in the shared icons' stroke shell (24px, 2px round stroke). It lives here because `src/lib/icons.ts` is pinned to OpenClaw's geometry.
import { html, svg, type TemplateResult } from "lit";

export const micIcon: TemplateResult = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg`<path d="M12 19v3" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><rect x="9" y="2" width="6" height="13" rx="3" />`}</svg>`;
