/** The CALL use cases: local live calls on the conversation's utility model. */
import type { UseCase } from "./types.ts";

const DECISION = "SPEC.md#local-speech-runs-dictation-and-live-calls-2026-12-27";
const API = "docs/api.md#local-live-calls";

const cases: UseCase[] = [
  {
    id: "CALL-035",
    title: "Talk in a local live call",
    behaviour: "A conversation's composer offers Start a live call beside the microphone; it is disabled with its reason when no utility model is chosen or the conversation runs on a worker. With a utility model and the local speech service ready, pressing it shows the call view: Connecting… while the utility model writes a handoff note from the active conversation, then Listening, Speaking, Hearing you… and Thinking… with captions, the same mute, speaker and hang-up controls, and the same minimized strip. The live model answers from the handoff and asks the main conversation through its one fallback tool when it does not know; talking over an answer stops it and starts a new turn; typed text goes to the live model; hanging up leaves only fallback questions and answers in the conversation. With the speech service not set up, pressing it shows the composer notice with the Voice settings button instead of a call.",
    spec: [DECISION, API, "docs/api.md#post-__huisessionsidlive"],
    surfaces: ["route:POST /__hui/sessions/:id/live"],
    journeys: ["bot-setup", "chat-composer"],
    web: "required",
    phone: { excluded: "A local live call needs the microphone; the headless phone targets have no capture device to grant, so the shared test proves the setup gate and the live view is proved on the web with Chromium's fake microphone.", decision: DECISION },
  },
];

export default cases;
