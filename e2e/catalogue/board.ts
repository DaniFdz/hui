/** The BOARD use cases: the Jira work item integration in sessions. */
import type { UseCase } from "./types.ts";

const cases: UseCase[] = [
  {
    id: "BOARD-033",
    title: "See a session's linked Jira work item in the sidebar",
    behaviour: "A linked session shows a Jira mark in its row's leading status column, coloured by status category (blue for In Progress), and its row's accessible name ends with \"Jira <key>, <status>: <summary>\" (plus \", <n> more linked\"). Clicking the mark opens the work item in a new tab without selecting the session.",
    spec: ["SPEC.md#behaviour", "docs/api.md#jira-work-items"],
    surfaces: [],
    journeys: ["jira-integration"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "BOARD-034",
    title: "Preview a Jira work item",
    behaviour: "Hovering a session's Jira mark opens a card with \"<key> · <type>\", a status pill, the summary and the description rendered as Markdown, which scrolls without the card closing. Other linked items are listed as \"Also linked: …\", and an item Jira could not read says \"Jira details are unavailable. Open the work item to view it.\"",
    spec: ["SPEC.md#behaviour", "docs/api.md#jira-work-items"],
    surfaces: [],
    journeys: ["jira-integration"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "BOARD-035",
    title: "Create a Jira work item from a session",
    behaviour: "Create Jira work item… in the session menu opens a dialog with the default project preselected, a parent marked suggested and a summary and Markdown description drafted by the utility model (\"Drafted by <model>. Review before creating.\", or a note saying why it fell back), with Assign to me checked. Create shows \"Created Jira work item <key>.\" and the session gains that mark; switching project resets the parent but keeps fields you edited. Without a Jira connection the dialog says \"Connect Jira with an API token before creating work items.\" and offers Open Integrations.",
    spec: ["SPEC.md#behaviour", "docs/api.md#post-__huisessionsidjiradraft", "docs/api.md#post-__huisessionsidjira"],
    surfaces: ["route:POST /__hui/sessions/:id/jira/draft", "route:POST /__hui/sessions/:id/jira", "route:GET /__hui/jira/projects", "route:GET /__hui/jira"],
    journeys: ["jira-integration"],
    web: "required",
    phone: "backlog",
  },
  {
    id: "BOARD-036",
    title: "Link a session to an existing Jira work item",
    behaviour: "Link Jira work item… opens a search (\"Key, URL or summary text\") that lists Recently viewed items, then Results as you type a key, a pasted /browse/ URL or words from the summary. Choosing one shows \"Linked Jira work item <key>.\" and the row's mark becomes that item, and a search that finds nothing reads \"No matching work items. Try a key such as CI-123 or paste its URL.\"",
    spec: ["SPEC.md#behaviour", "docs/api.md#get-__huijiraissues", "docs/api.md#post-__huisessionsidjiralink"],
    surfaces: ["route:GET /__hui/jira/issues", "route:POST /__hui/sessions/:id/jira/link"],
    journeys: ["jira-integration"],
    web: "required",
    phone: "required",
  },
  {
    id: "BOARD-037",
    title: "Open or copy a session's linked Jira work item",
    behaviour: "Once a session is linked, Create and Link Jira work item are hidden, and the sidebar menu's Open in and Copy submenus gain Jira · <key> and Jira link · <key>, which copies the link (\"Jira link copied.\").",
    spec: ["SPEC.md#behaviour"],
    surfaces: [],
    journeys: ["jira-integration"],
    web: "required",
    phone: "backlog",
  },
];

export default cases;
