// OpenClaw v2026.9.5 settings-ui.ts control slot (MIT); see THIRD_PARTY_NOTICES.md.
/**
 * The shared Settings switch: one boolean drawn with `<hui-switch>`, which paints HUI's own box first and upgrades to the
 * UI SDK's switch in place (see components/ui-sdk/switch.ts). Every page's boolean reaches it through
 * `renderSettingsSwitch` in views/settings-layout.ts, never by drawing a switch of its own.
 *
 * The label is the control's accessible name, and a press reports the new boolean through `onChange`; the host carries
 * the caller's `settings-toggle` class, so the pinned Settings sheets keep laying the row out.
 */
import { html } from "lit";
import { live } from "lit/directives/live.js";
import "../components/ui-sdk/switch.ts";

export function renderSettingsToggle(label: string, checked: boolean, onChange: (checked: boolean) => void, disabled = false) {
  return html`<hui-switch class="settings-toggle" label=${label} .checked=${live(checked)} ?disabled=${disabled}
    @change=${(event: Event) => onChange((event.currentTarget as HTMLElement & { checked: boolean }).checked)}></hui-switch>`;
}
