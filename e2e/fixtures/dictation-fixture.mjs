/* What the fixture provider (pi-provider-fixture.mjs) answers to a dictation request, shared with the tests that read
 * it. The provider is declared in the fixture gateway's models.json with a literal API key, so dictation offers it. */

/** The one sentence every recording transcribes to. */
export const DICTATION_FIXTURE_TEXT = "turn the dictation on and send nothing";
/** The API key the fixture provider's models.json entry carries; a transcription request must send it as a bearer. */
export const DICTATION_FIXTURE_KEY = "e2e-not-a-secret";
