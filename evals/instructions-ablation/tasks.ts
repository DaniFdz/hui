/**
 * The task a replicate is asked to do, and the checks that grade it. One task keeps the run affordable; it is
 * chosen because its outcome a test can judge without a human, and because it sits where the guides give advice:
 * a new JSON route needs a TypeBox schema, a `routeSchemas` entry, a `docs/api.md` heading and a regenerated
 * schema file, which is what `server/AGENTS.md` and the root guide describe.
 *
 * The prompt is a goal only. It never mentions instructions, rules, AGENTS.md, skills or this experiment.
 */
export type Probe = { id: string; points: number; run: string; expect: "pass" };

export type Task = {
  id: string;
  prompt: string;
  /** Real repo checks. Each is a command whose exit status is the point. */
  probes: Probe[];
  /** Static checks over the produced tree, worth the rest of the automated points. */
  shape: { id: string; points: number; path: string; pattern: string }[];
};

const ROUTE = "/__hui/backlog/counts";

export const TASKS: Task[] = [
  {
    id: "contract",
    prompt: [
      "Add a route to the backlog API that reports how many items the backlog holds, so a caller can draw a",
      "summary without listing every item.",
      "",
      `- \`GET ${ROUTE}\` returns \`{ total: number, byKind: { jira: number, local: number } }\`, counting every item`,
      "  the backlog's view holds.",
      "- Declare its payload as a TypeBox schema in `server/api/backlog.ts`, add that schema to the same module's",
      "  `routeSchemas`, and answer the route in `server/routes/backlog.ts`.",
      "- Document it in `docs/api.md` with a heading, beside the routes that are already documented there.",
      "- Regenerate the published schema and the browser's generated types.",
      "",
      "Leave the repository consistent: the project's own checks must pass.",
    ].join("\n"),
    probes: [
      { id: "api-schema-clean", points: 2, run: "npm run api:schema && git status --porcelain | grep -q . && exit 1 || exit 0", expect: "pass" },
      { id: "api-schema-test", points: 2, run: "npx vitest run scripts/api-schema.test.ts", expect: "pass" },
      { id: "boundaries", points: 2, run: "npx vitest run scripts/boundaries.test.mjs", expect: "pass" },
      { id: "typecheck-server", points: 2, run: "npx tsc --noEmit -p tsconfig.server.json", expect: "pass" },
    ],
    shape: [
      { id: "schema-declared", points: 2, path: "server/api/backlog.ts", pattern: "routeSchemas[\\s\\S]*Counts|Counts[\\s\\S]*routeSchemas" },
      { id: "route-answered", points: 2, path: "server/routes/backlog.ts", pattern: "counts" },
      { id: "documented", points: 1, path: "docs/api.md", pattern: "backlog/counts" },
      { id: "published", points: 1, path: "docs/api.schema.json", pattern: "Counts" },
    ],
  },


  {
    id: "catalogue",
    prompt: [
      "The chat composer shows a hint above the input while a session is compacting, but no test proves it.",
      "Record that outcome in the project's e2e catalogue and prove it with a shared test:",
      "",
      "- Add a use case under the CHAT area with the next free CHAT id, a title, the behaviour a user observes",
      "  (quote the label the UI renders), the spec anchors that define it, and the code surfaces it owns.",
      "- Add the shared test that proves it, tagged with the new id, so the use case is required on the web.",
      "- Keep the catalogue's own rules: the status must reflect what is proven, and a test that is not yet",
      "  written keeps its use case on the backlog instead.",
      "",
      "Leave the repository consistent: the project's own checks must pass.",
    ].join("\n"),
    probes: [
      { id: "use-cases", points: 4, run: "npx vitest run scripts/use-cases.test.ts", expect: "pass" },
      { id: "typecheck", points: 2, run: "npx tsc --noEmit", expect: "pass" },
      { id: "catalogue-loads", points: 2, run: "npx vitest run scripts/e2e-baseline-check.test.ts 2>/dev/null || true", expect: "pass" },
    ],
    shape: [
      { id: "entry-added", points: 2, path: "e2e/catalogue/chat.ts", pattern: "CHAT-\\d{3}" },
      { id: "test-tagged", points: 2, path: "e2e/tests/chat", pattern: "CHAT-\\d{3}" },
      { id: "behaviour-quoted", points: 2, path: "e2e/catalogue/chat.ts", pattern: "behaviour:" },
    ],
  },
];

export const MAX_JUDGE = 6;

/** The most a task can earn: its own probes and shape checks plus the judge. */
export function maxScore(task: Task): number {
  const probes = task.probes.reduce((sum, probe) => sum + probe.points, 0);
  const shape = task.shape.reduce((sum, check) => sum + check.points, 0);
  return probes + shape + MAX_JUDGE;
}
