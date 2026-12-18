/**
 * The Automation page reached from the navigation. It frames the same scheduler surface Settings shows, so the two
 * cannot drift apart; the scheduler page itself lives in settings-automation.ts.
 */
import { html } from "lit";
import { icons } from "../lib/icons.ts";
import { renderAutomationPage, type AutomationProps } from "./settings-automation.ts";

/** The navigation routes use the same real scheduler surface as Settings. */
export function renderAutomationSurface(props: AutomationProps, title: string) {
  return html`
    <header class="content-header content-header--settings content-header--page">
      <div><div class="page-title" data-testid="page-title">${title}</div><div class="page-subtitle">Scheduled tasks and run history.</div></div>
      <button class="btn" @click=${props.onRetryAutomation}>${icons.refresh} Refresh</button>
    </header>
    <div class="settings-page settings-page--wide">${renderAutomationPage(props)}</div>`;
}
