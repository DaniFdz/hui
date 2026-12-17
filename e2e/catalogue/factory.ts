/** The FACTORY use cases: Software Factory's opt-in Labs key and its settings surface. The Control Room, its lane
 * tools and its routes are claimed by the use cases that prove them. */
import type { UseCase } from "./types.ts";

const cases: UseCase[] = [
  {
    id: "FACTORY-001",
    title: "Opt in to the Software Factory preview in Labs",
    behaviour: "Labs offers a *Software Factory (Preview)* switch; turning it on saves `labs.factory` as `true` through `PUT /__hui/settings`, the switch is still on after a reload, and turning it off saves `false` again.",
    spec: ["SPEC.md#behaviour", "docs/api.md#put-__huisettings"],
    surfaces: ["page:labs", "setting:labs.factory", "route:PUT /__hui/settings"],
    web: "required",
    phone: "required",
  },
];

export default cases;
