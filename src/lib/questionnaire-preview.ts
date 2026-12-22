/**
 * The shared preview resolver for HUI's questionnaire card and Factory Decision cards: which proof kind an option
 * (or a decision's shared preview) offers, and the one value the card's preview pane draws. Precedence is a
 * screenshot first, then inline video, then a Mermaid graph, then a sandboxed HTML mockup, then Markdown, so an
 * option carrying more than one field keeps the richest proof a card can draw without leaking raw HTML into the page.
 * A screenshot or video is only ever the gateway's own media route or an inline data URL, so drawing a card never
 * puts a third-party image or video request on the page.
 */
export type QuestionnairePreviewKind = "image" | "video" | "mermaid" | "html" | "markdown";

/** Whether a URL is an image the browser may draw: the gateway's own media route or an inline data URL. */
export const isPreviewImageUrl = (value: string): boolean =>
  value.startsWith("/__hui/media/") || /^data:image\//iu.test(value);

/** Whether a URL is a video the browser may play inline: the gateway's own media route or an inline data URL. */
export const isPreviewVideoUrl = (value: string): boolean =>
  value.startsWith("/__hui/media/") || /^data:video\//iu.test(value);

export type QuestionnairePreview = { kind: QuestionnairePreviewKind; value: string };

/** The preview fields an option, a question option or a decision may carry. */
export type QuestionnairePreviewFields = {
  preview?: string;
  previewHtml?: string;
  previewImage?: string;
  previewVideo?: string;
  previewMermaid?: string;
};

/**
 * The preview a set of fields offers: its image, else video, else Mermaid source, else sandboxed HTML, else Markdown;
 * undefined when none of the fields holds text.
 */
export function questionnairePreview(fields: QuestionnairePreviewFields | undefined): QuestionnairePreview | undefined {
  if (!fields) return undefined;
  if (fields.previewImage && isPreviewImageUrl(fields.previewImage)) return { kind: "image", value: fields.previewImage };
  if (fields.previewVideo && isPreviewVideoUrl(fields.previewVideo)) return { kind: "video", value: fields.previewVideo };
  if (fields.previewMermaid) return { kind: "mermaid", value: fields.previewMermaid };
  if (fields.previewHtml) return { kind: "html", value: fields.previewHtml };
  if (fields.preview) return { kind: "markdown", value: fields.preview };
  return undefined;
}
