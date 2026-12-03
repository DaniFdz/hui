/**
 * The summarize tool's card: which source the agent read, how long it is and how many words came back, the chapters
 * a video lists, and the opening of the text the model summarized. The whole transcript stays in the tool result;
 * the card never draws it, so a long video costs the chat a paragraph, not a page.
 */
import { html, nothing, type TemplateResult } from "lit";
import { clockDuration, groupedCount, type SummarizeView } from "../../lib/tool-cards.ts";

const KIND_LABEL: Record<SummarizeView["kind"], string> = {
  youtube: "YouTube",
  article: "Web page",
  podcast: "Podcast",
  text: "Text",
};

export function renderSummarizeToolBody(view: SummarizeView): TemplateResult {
  const facts = [
    view.author,
    view.durationSeconds ? clockDuration(view.durationSeconds) : undefined,
    `${groupedCount(view.wordCount)} word${view.wordCount === 1 ? "" : "s"}`,
    view.textSource,
  ].filter((fact): fact is string => Boolean(fact));
  return html`<div class="chat-tool-msg-body"><article class="chat-tool-card chat-summarize" data-testid="summarize-card">
    <div class="chat-summarize__head">
      <span class="chat-summarize__kind">${KIND_LABEL[view.kind]}</span>
      <a class="chat-summarize__title" href=${view.url} target="_blank" rel="noreferrer noopener">${view.title}</a>
    </div>
    <p class="chat-summarize__facts">${facts.join(" · ")}</p>
    ${view.chapters.length ? html`<ol class="chat-summarize__chapters">${view.chapters.map((chapter) => html`
      <li class="chat-summarize__chapter"><span class="chat-summarize__time">${clockDuration(chapter.startSeconds)}</span><span>${chapter.title}</span></li>`)}
    </ol>` : nothing}
    ${view.preview ? html`<p class="chat-summarize__preview">${view.preview}</p>` : nothing}
    ${view.truncated ? html`<p class="chat-summarize__note">${view.nextStartSeconds !== undefined
      ? `Longer than shown · the transcript continues at ${clockDuration(view.nextStartSeconds)}`
      : `Longer than shown · ${groupedCount(view.totalChars)} characters in the source`}</p>` : nothing}
  </article></div>`;
}
