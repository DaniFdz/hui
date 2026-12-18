/**
 * Real full-color brand logos and transport glyphs for HUI MCP connectors: official multi-color
 * brand marks (Figma, Atlassian gradient, Datadog, Google, Slack, Jira gradient, Supabase,
 * Cloudflare, Stripe, GitHub, Notion, Linear, Sentry, Vercel) auto-matched from URL host, id or
 * name with zero external network fetches, plus clean monochrome `terminal`/`plug` fallbacks and
 * optional custom emoji/preset overrides.
 */
import { html, type TemplateResult } from "lit";
import type { ConnectorView } from "../api/connectors.ts";
import { icons } from "./icons.ts";

export type ResolvedConnectorIcon =
  | { kind: "svg"; template: TemplateResult; logo?: string; adaptive?: boolean }
  | { kind: "emoji"; text: string };

const brandBoundary = (pattern: string) => new RegExp(`(?:^|[\\s.\\-_/])(?:${pattern})(?:$|[\\s.\\-_/])`, "u");

/** Real full-color official brand marks (SVG paths from official brand assets / svgl / gilbarbara/logos). */
const BRANDS: Readonly<Record<string, { svg: TemplateResult; match: RegExp; adaptive?: boolean }>> = {
  github: {
    match: brandBoundary("github|githubcopilot"),
    adaptive: true,
    svg: html`<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>`,
  },
  atlassian: {
    match: brandBoundary("atlassian|confluence"),
    svg: html`<svg viewBox="0 0 256 256" preserveAspectRatio="xMidYMid" aria-hidden="true"><defs><linearGradient x1="99.7%" y1="15.8%" x2="39.8%" y2="97.4%" id="hui-logo-atlassian-a"><stop stop-color="#0052CC" offset="0%"/><stop stop-color="#2684FF" offset="92.3%"/></linearGradient></defs><path d="M76 118c-4-4-10-4-13 1L1 245a7 7 0 0 0 6 10h88c3 0 5-1 6-4 19-39 8-98-25-133Z" fill="url(#hui-logo-atlassian-a)"/><path d="M122 4c-35 56-33 117-10 163l42 84c1 3 4 4 7 4h87a7 7 0 0 0 7-10L134 4c-2-5-9-5-12 0Z" fill="#2681FF"/></svg>`,
  },
  datadog: {
    match: brandBoundary("datadog(?:hq)?"),
    svg: html`<svg viewBox="0 0 256 274" fill="none" aria-hidden="true"><path fill="#632CA6" fill-rule="evenodd" d="M214.4 194.5l-22.8-15-19 31.7-22.1-6.4-19.5 29.7 1 9.3 105.8-19.5-6.1-66-17.3 36.2zM115.7 166l17-2.3c2.7 1.2 4.6 1.7 8 2.5a25 25 0 0019.8-1.8c2-1 6.3-5 8-7.1l69.6-12.7 7 86-119 21.4-10.4-86zm129.2-31l-6.9 1.4L224.8 0 .1 26l27.7 225 26.2-4c-2.1-3-5.4-6.6-11-11.2-7.7-6.5-5-17.4-.4-24.3 6-11.7 37.2-26.5 35.4-45.2-.6-6.7-1.7-15.6-8-21.6-.2 2.5.2 5 .2 5s-2.6-3.4-3.9-7.9c-1.2-1.7-2.2-2.2-3.6-4.5-1 2.6-.8 5.7-.8 5.7s-2.2-5-2.5-9.2a14.7 14.7 0 00-1.6 5.5s-2.7-8-2-12.1c-1.3-3.7-5-11-4-27.7 6.9 4.8 22 3.7 27.8-5 2-2.9 3.3-10.7-1-26.2-2.7-9.9-9.5-24.6-12.1-30.2l-.3.2a428 428 0 015.3 18.5C75 70.8 76 75.6 74.3 82c-1.3 5.6-4.5 9.2-12.6 13.3-8.1 4-18.9-5.9-19.6-6.4a43.3 43.3 0 01-14.6-21.5c-.7-5.5 3.1-8.7 5-13.2a50 50 0 00-5.8 2.2s3.7-3.8 8.2-7c2-1.3 3-2.1 5-3.8h-5.2s4.8-2.5 9.8-4.4c-3.7-.2-7.2 0-7.2 0s10.7-4.8 19.2-8.3c5.8-2.4 11.5-1.7 14.7 2.9 4.1 6 8.5 9.3 17.9 11.3 5.7-2.5 7.4-3.8 14.6-5.8 6.3-7 11.3-7.8 11.3-7.8s-2.5 2.2-3.1 5.8c3.6-2.8 7.5-5.2 7.5-5.2s-1.5 1.9-3 4.9l.4.5a79 79 0 019.1-4.5l-3 4c3.1 0 9.5.2 12 .5 14.7.3 17.7-15.7 23.3-17.7 7-2.5 10.2-4 22.2 7.8 10.3 10 18.4 28.2 14.4 32.3-3.4 3.3-10-1.3-17.3-10.5a39.5 39.5 0 01-8.2-17.8c-1.1-6.1-5.6-9.7-5.6-9.7s2.6 5.8 2.6 11c0 2.8.3 13.2 4.8 19.1-.4.9-.6 4.3-1.1 5-5.2-6.4-16.5-11-18.3-12.2 6.2 5 20.4 16.7 26 27.9 5.1 10.6 2 20.3 4.7 22.8.7.7 11.1 13.6 13.1 20.2 3.5 11.3.2 23.2-4.4 30.6l-12.7 2c-1.9-.5-3.1-.8-4.8-1.8a32 32 0 002.8-6.5l-.7-1.3a54.4 54.4 0 01-16.2 14.2 27.2 27.2 0 01-21 1.8 117.4 117.4 0 01-33.4-17.9s0 2.2.6 2.7c3.8 4.4 12.7 12.3 21.3 17.8l-18.3 2 8.7 67.4c-3.9.6-4.5.9-8.7 1.5a45.1 45.1 0 00-18.5-26.6A35 35 0 0065 200l-.5.6c6.2-.6 13.6.3 21.2 5.1 7.5 4.7 13.5 17 15.7 24.2 2.9 9.4 4.8 19.4-2.8 30-5.4 7.6-21.3 11.8-34 2.8 3.3 5.5 8 10 14.2 10.8 9.2 1.3 18-.3 24-6.5 5.2-5.3 7.9-16.4 7.2-28l8.1-1.2 3 20.9 135-16.3L245 135.1zm-82-56.8c-.5.9-1 1.4-.2 4.2v.2l.2.4.4.8c1.6 3.3 3.4 6.4 6.3 8 .8-.2 1.5-.3 2.4-.3 2.7-.1 4.5.3 5.6.9v-2.6c-.2-4.1.8-11.2-7.1-14.9-3-1.4-7.3-1-8.7.8l.7.2c2.1.7.7 1.4.3 2.3zm22.3 38.7a45.6 45.6 0 00-24.6 4.3c-2.8 2.2-1.5 6 .6 7.5 5.8 4.4 11 7.3 16.3 6.6 3.3-.4 6.2-5.7 8.3-10.4 1.4-3.3 1.4-6.8-.7-8zm-58-33.5c1.9-1.8-9.2-4.1-17.7 1.7-6.3 4.3-6.5 13.6-.5 18.8l1.6 1.2a51.7 51.7 0 0115.9-4.7c1.3-1.4 2.8-4 2.4-8.5-.5-6.2-5.2-5.2-1.7-8.5z" clip-rule="evenodd"/></svg>`,
  },
  figma: {
    match: brandBoundary("figma"),
    svg: html`<svg viewBox="0 0 54 80" fill="none" aria-hidden="true"><path d="M13.3333 80.0002C20.6933 80.0002 26.6667 74.0268 26.6667 66.6668V53.3335H13.3333C5.97333 53.3335 0 59.3068 0 66.6668C0 74.0268 5.97333 80.0002 13.3333 80.0002Z" fill="#0ACF83"/><path d="M0 39.9998C0 32.6398 5.97333 26.6665 13.3333 26.6665H26.6667V53.3332H13.3333C5.97333 53.3332 0 47.3598 0 39.9998Z" fill="#A259FF"/><path d="M0 13.3333C0 5.97333 5.97333 0 13.3333 0H26.6667V26.6667H13.3333C5.97333 26.6667 0 20.6933 0 13.3333Z" fill="#F24E1E"/><path d="M26.6667 0H40.0001C47.3601 0 53.3334 5.97333 53.3334 13.3333C53.3334 20.6933 47.3601 26.6667 40.0001 26.6667H26.6667V0Z" fill="#FF7262"/><path d="M53.3334 39.9998C53.3334 47.3598 47.3601 53.3332 40.0001 53.3332C32.6401 53.3332 26.6667 47.3598 26.6667 39.9998C26.6667 32.6398 32.6401 26.6665 40.0001 26.6665C47.3601 26.6665 53.3334 32.6398 53.3334 39.9998Z" fill="#1ABCFE"/></svg>`,
  },
  google: {
    match: brandBoundary("google|gmail|gdrive|gcal"),
    svg: html`<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`,
  },
  jira: {
    match: brandBoundary("jira"),
    svg: html`<svg viewBox="0 0 256 256" preserveAspectRatio="xMidYMid" aria-hidden="true"><defs><linearGradient x1="98.03%" y1="0.16%" x2="58.89%" y2="40.77%" id="hui-logo-jira-1"><stop stop-color="#0052CC" offset="18%"/><stop stop-color="#2684FF" offset="100%"/></linearGradient><linearGradient x1="100.67%" y1="0.46%" x2="55.4%" y2="44.73%" id="hui-logo-jira-2"><stop stop-color="#0052CC" offset="18%"/><stop stop-color="#2684FF" offset="100%"/></linearGradient></defs><path d="M244.66 0H121.71c0 14.72 5.85 28.84 16.25 39.25 10.41 10.41 24.53 16.25 39.25 16.25h22.65v21.87c.02 30.63 24.84 55.45 55.47 55.47V10.67c0-5.89-4.78-10.67-10.67-10.67Z" fill="#2684FF"/><path d="M183.82 61.26H60.87c.02 30.63 24.84 55.45 55.47 55.47h22.65v21.94c.04 30.63 24.88 55.43 55.5 55.43V71.93c0-5.89-4.78-10.67-10.67-10.67Z" fill="url(#hui-logo-jira-1)"/><path d="M122.95 122.49H0c0 30.65 24.85 55.5 55.5 55.5h22.72v21.87c.02 30.6 24.8 55.41 55.4 55.47V133.16c0-5.9-4.78-10.67-10.67-10.67Z" fill="url(#hui-logo-jira-2)"/></svg>`,
  },
  linear: {
    match: brandBoundary("linear"),
    svg: html`<svg viewBox="0 0 100 100" fill="none" aria-hidden="true"><path fill="#5E6AD2" d="M1.225 61.523c-.222-.949.908-1.546 1.597-.857l36.512 36.512c.69.69.092 1.82-.857 1.597-18.425-4.323-32.93-18.827-37.252-37.252ZM.002 46.889a.99.99 0 0 0 .29.76L52.35 99.71c.201.2.478.307.76.29 2.37-.149 4.695-.46 6.963-.927.765-.157 1.03-1.096.478-1.648L2.576 39.448c-.552-.551-1.491-.286-1.648.479a50.067 50.067 0 0 0-.926 6.962ZM4.21 29.705a.988.988 0 0 0 .208 1.1l64.776 64.776c.289.29.726.375 1.1.208a49.908 49.908 0 0 0 5.185-2.684.981.981 0 0 0 .183-1.54L8.436 24.336a.981.981 0 0 0-1.541.183 49.896 49.896 0 0 0-2.684 5.185Zm8.448-11.631a.986.986 0 0 1-.045-1.354C21.78 6.46 35.111 0 49.952 0 77.592 0 100 22.407 100 50.048c0 14.84-6.46 28.172-16.72 37.338a.986.986 0 0 1-1.354-.045L12.659 18.074Z"/></svg>`,
  },
  sentry: {
    match: brandBoundary("sentry"),
    svg: html`<svg viewBox="0 0 256 227" preserveAspectRatio="xMidYMid" aria-hidden="true"><path fill="#362D59" d="M148.368 12.403a23.935 23.935 0 0 0-41.003 0L73.64 70.165c52.426 26.174 87.05 78.177 90.975 136.642h-23.679c-3.918-50.113-34.061-94.41-79.238-116.448l-31.213 53.97a81.595 81.595 0 0 1 47.307 62.375h-54.38a3.895 3.895 0 0 1-3.178-5.69l15.069-25.626a55.046 55.046 0 0 0-17.221-9.738L3.167 191.277a23.269 23.269 0 0 0 8.662 31.982 23.884 23.884 0 0 0 11.583 3.075h74.471a99.432 99.432 0 0 0-41.003-88.72l11.84-20.5c35.679 24.504 55.754 66.038 52.79 109.22h63.094c2.99-65.43-29.047-127.512-84.107-162.986l23.935-41.002a3.947 3.947 0 0 1 5.382-1.384c2.716 1.486 103.993 178.208 105.89 180.258a3.895 3.895 0 0 1-3.486 5.792h-24.396c.307 6.526.307 13.035 0 19.528h24.499A23.528 23.528 0 0 0 256 202.91a23.015 23.015 0 0 0-3.178-11.685L148.368 12.403Z"/></svg>`,
  },
  slack: {
    match: brandBoundary("slack"),
    svg: html`<svg viewBox="0 0 2447.6 2452.5" preserveAspectRatio="xMidYMid" aria-hidden="true"><g clip-rule="evenodd" fill-rule="evenodd"><path d="m897.4 0c-135.3.1-244.8 109.9-244.7 245.2-.1 135.3 109.5 245.1 244.8 245.2h244.8v-245.1c.1-135.3-109.5-245.1-244.9-245.3.1 0 .1 0 0 0m0 654h-652.6c-135.3.1-244.9 109.9-244.8 245.2-.2 135.3 109.4 245.1 244.7 245.3h652.7c135.3-.1 244.9-109.9 244.8-245.2.1-135.4-109.5-245.2-244.8-245.3z" fill="#36c5f0"/><path d="m2447.6 899.2c.1-135.3-109.5-245.1-244.8-245.2-135.3.1-244.9 109.9-244.8 245.2v245.3h244.8c135.3-.1 244.9-109.9 244.8-245.3zm-652.7 0v-654c.1-135.2-109.4-245-244.7-245.2-135.3.1-244.9 109.9-244.8 245.2v654c-.2 135.3 109.4 245.1 244.7 245.3 135.3-.1 244.9-109.9 244.8-245.3z" fill="#2eb67d"/><path d="m1550.1 2452.5c135.3-.1 244.9-109.9 244.8-245.2.1-135.3-109.5-245.1-244.8-245.2h-244.8v245.2c-.1 135.2 109.5 245 244.8 245.2zm0-654.1h652.7c135.3-.1 244.9-109.9 244.8-245.2.2-135.3-109.4-245.1-244.7-245.3h-652.7c-135.3.1-244.9 109.9-244.8 245.2-.1 135.4 109.4 245.2 244.7 245.3z" fill="#ecb22e"/><path d="m0 1553.2c-.1 135.3 109.5 245.1 244.8 245.2 135.3-.1 244.9-109.9 244.8-245.2v-245.2h-244.8c-135.3.1-244.9 109.9-244.8 245.2zm652.7 0v654c-.2 135.3 109.4 245.1 244.7 245.3 135.3-.1 244.9-109.9 244.8-245.2v-653.9c.2-135.3-109.4-245.1-244.7-245.3-135.4 0-244.9 109.8-244.8 245.1 0 0 0 .1 0 0" fill="#e01e5a"/></g></svg>`,
  },
  notion: {
    match: brandBoundary("notion"),
    svg: html`<svg viewBox="0 0 256 268" preserveAspectRatio="xMidYMid" aria-hidden="true"><path fill="#FFF" d="M16.092 11.538 164.09.608c18.179-1.56 22.85-.508 34.28 7.801l47.243 33.282C253.406 47.414 256 48.975 256 55.207v182.527c0 11.439-4.155 18.205-18.696 19.24L65.44 267.378c-10.913.517-16.11-1.043-21.825-8.327L8.826 213.814C2.586 205.487 0 199.254 0 191.97V29.726c0-9.352 4.155-17.153 16.092-18.188Z"/><path fill="#111" d="M164.09.608 16.092 11.538C4.155 12.573 0 20.374 0 29.726v162.245c0 7.284 2.585 13.516 8.826 21.843l34.789 45.237c5.715 7.284 10.912 8.844 21.825 8.327l171.864-10.404c14.532-1.035 18.696-7.801 18.696-19.24V55.207c0-5.911-2.336-7.614-9.21-12.66l-1.185-.856L198.37 8.409C186.94.1 182.27-.952 164.09.608ZM69.327 52.22c-14.033.945-17.216 1.159-25.186-5.323L23.876 30.778c-2.06-2.086-1.026-4.69 4.163-5.207l142.274-10.395c11.947-1.043 18.17 3.12 22.842 6.758l24.401 17.68c1.043.525 3.638 3.637.517 3.637L71.146 52.095l-1.819.125Zm-16.36 183.954V81.222c0-6.767 2.077-9.887 8.3-10.413L230.02 60.93c5.724-.517 8.31 3.12 8.31 9.879v153.917c0 6.767-1.044 12.49-10.387 13.008l-161.487 9.361c-9.343.517-13.489-2.594-13.489-10.921ZM212.377 89.53c1.034 4.681 0 9.362-4.681 9.897l-7.783 1.542v114.404c-6.758 3.637-12.981 5.715-18.18 5.715-8.308 0-10.386-2.604-16.609-10.396l-50.898-80.079v77.476l16.1 3.646s0 9.362-12.989 9.362l-35.814 2.077c-1.043-2.086 0-7.284 3.63-8.318l9.351-2.595V109.823l-12.98-1.052c-1.044-4.68 1.55-11.439 8.826-11.965l38.426-2.585 52.958 81.113v-71.76l-13.498-1.552c-1.043-5.733 3.111-9.896 8.3-10.404l35.84-2.087Z"/></svg>`,
  },
  stripe: {
    match: brandBoundary("stripe"),
    svg: html`<svg viewBox="100 100 312 312" fill="none" aria-hidden="true"><path fill="#533afd" fill-rule="evenodd" d="m120 392 272-57.683V120l-272 58.357z" clip-rule="evenodd"/></svg>`,
  },
  supabase: {
    match: brandBoundary("supabase"),
    svg: html`<svg viewBox="0 0 109 113" fill="none" aria-hidden="true"><path d="M63.708 110.284C60.848 113.885 55.05 111.912 54.981 107.314L53.974 40.063h45.219c8.19 0 12.759 9.46 7.666 15.874L63.708 110.284Z" fill="url(#hui-logo-supabase-a)"/><path d="M63.708 110.284C60.848 113.885 55.05 111.912 54.981 107.314L53.974 40.063h45.219c8.19 0 12.759 9.46 7.666 15.874L63.708 110.284Z" fill="url(#hui-logo-supabase-b)" fill-opacity="0.2"/><path d="M45.317 2.071C48.177-1.53 53.975.443 54.043 5.041l.442 67.251H9.831c-8.19 0-12.759-9.46-7.666-15.874L45.317 2.071Z" fill="#3ECF8E"/><defs><linearGradient id="hui-logo-supabase-a" x1="53.974" y1="54.974" x2="94.164" y2="71.83" gradientUnits="userSpaceOnUse"><stop stop-color="#249361"/><stop offset="1" stop-color="#3ECF8E"/></linearGradient><linearGradient id="hui-logo-supabase-b" x1="36.156" y1="30.578" x2="54.484" y2="65.081" gradientUnits="userSpaceOnUse"><stop/><stop offset="1" stop-opacity="0"/></linearGradient></defs></svg>`,
  },
  cloudflare: {
    match: brandBoundary("cloudflare"),
    svg: html`<svg viewBox="0 0 256 116" preserveAspectRatio="xMidYMid" aria-hidden="true"><path fill="#F4811F" d="M176.332 108.348c1.593-5.31 1.062-10.622-1.593-13.809-2.656-3.187-6.374-5.31-11.154-5.842L71.17 87.634c-.531 0-1.062-.53-1.593-.53-.531-.532-.531-1.063 0-1.594.531-1.062 1.062-1.594 2.124-1.594l92.946-1.062c11.154-.53 22.839-9.56 27.087-20.182l5.312-13.809c0-.532.531-1.063 0-1.594C191.203 20.182 166.772 0 138.091 0 111.535 0 88.697 16.995 80.73 40.896c-5.311-3.718-11.684-5.843-19.12-5.31-12.747 1.061-22.838 11.683-24.432 24.43-.531 3.187 0 6.374.532 9.56C16.996 70.107 0 87.103 0 108.348c0 2.124 0 3.718.531 5.842 0 1.063 1.062 1.594 1.594 1.594h170.489c1.062 0 2.125-.53 2.125-1.594l1.593-5.842Z"/><path fill="#FAAD3F" d="M205.544 48.863h-2.656c-.531 0-1.062.53-1.593 1.062l-3.718 12.747c-1.593 5.31-1.062 10.623 1.594 13.809 2.655 3.187 6.373 5.31 11.153 5.843l19.652 1.062c.53 0 1.062.53 1.593.53.53.532.53 1.063 0 1.594-.531 1.063-1.062 1.594-2.125 1.594l-20.182 1.062c-11.154.53-22.838 9.56-27.087 20.182l-1.063 4.78c-.531.532 0 1.594 1.063 1.594h70.108c1.062 0 1.593-.531 1.593-1.593 1.062-4.25 2.124-9.03 2.124-13.81 0-27.618-22.838-50.456-50.456-50.456"/></svg>`,
  },
  vercel: {
    match: brandBoundary("vercel"),
    adaptive: true,
    svg: html`<svg viewBox="0 0 256 222" preserveAspectRatio="xMidYMid" aria-hidden="true"><path fill="currentColor" d="m128 0 128 221.705H0z"/></svg>`,
  },
  postgres: {
    match: brandBoundary("postgres|postgresql|sqlite|mysql|database|db|sql"),
    svg: html`<svg viewBox="0 0 24 24" fill="none" stroke="#336791" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/></svg>`,
  },
  files: {
    match: brandBoundary("filesystem|files|fs|notes|docs|obsidian"),
    svg: html`<svg viewBox="0 0 24 24" fill="none" stroke="#0284c7" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons.fileText}</svg>`,
  },
  browser: {
    match: brandBoundary("playwright|puppeteer|browser|chrome"),
    svg: html`<svg viewBox="0 0 24 24" fill="none" stroke="#0d9488" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons.globe}</svg>`,
  },
};

const GENERIC_KEYS: Readonly<Record<string, TemplateResult>> = {
  terminal: icons.terminal,
  plug: icons.plug,
  globe: icons.globe,
  folder: icons.folder,
  book: icons.book,
  wrench: icons.wrench,
  zap: icons.zap,
};

/** Quick preset choices shown in the Add/Edit connector modal. */
export const CONNECTOR_ICON_PRESETS: readonly { key: string; label: string }[] = [
  { key: "", label: "Auto" },
  { key: "github", label: "GitHub" },
  { key: "atlassian", label: "Atlassian" },
  { key: "datadog", label: "Datadog" },
  { key: "figma", label: "Figma" },
  { key: "linear", label: "Linear" },
  { key: "sentry", label: "Sentry" },
  { key: "slack", label: "Slack" },
  { key: "notion", label: "Notion" },
  { key: "google", label: "Google" },
  { key: "postgres", label: "Database" },
  { key: "files", label: "Notes / Docs" },
  { key: "terminal", label: "Terminal" },
  { key: "plug", label: "Plug" },
];

/** Resolves the logo for a connector: explicit custom icon/emoji > brand auto-match > transport glyph. */
export function resolveConnectorIcon(
  connector: Pick<ConnectorView, "id" | "name" | "transport" | "url" | "icon">,
): ResolvedConnectorIcon {
  const custom = connector.icon?.trim();
  if (custom) {
    const key = custom.toLowerCase();
    if (Object.hasOwn(BRANDS, key)) {
      const brand = BRANDS[key]!;
      return { kind: "svg", template: brand.svg, logo: key, ...(brand.adaptive ? { adaptive: true } : {}) };
    }
    if (Object.hasOwn(GENERIC_KEYS, key)) {
      return { kind: "svg", template: GENERIC_KEYS[key]! };
    }
    return { kind: "emoji", text: custom };
  }

  const haystack = `${connector.url ?? ""} ${connector.id} ${connector.name}`.toLowerCase();
  for (const [key, brand] of Object.entries(BRANDS)) {
    if (brand.match.test(haystack)) {
      return { kind: "svg", template: brand.svg, logo: key, ...(brand.adaptive ? { adaptive: true } : {}) };
    }
  }

  return connector.transport === "stdio"
    ? { kind: "svg", template: icons.terminal }
    : { kind: "svg", template: icons.plug };
}

export function renderConnectorIconGlyph(icon: ResolvedConnectorIcon): TemplateResult {
  if (icon.kind === "emoji") {
    return html`<span class="connector-icon-emoji" aria-hidden="true">${icon.text}</span>`;
  }
  const classes = ["connector-icon-svg", icon.logo ? `connector-icon-svg--${icon.logo}` : "", icon.adaptive ? "connector-icon-svg--adaptive" : ""].filter(Boolean).join(" ");
  return html`<span class=${classes} aria-hidden="true">${icon.template}</span>`;
}
