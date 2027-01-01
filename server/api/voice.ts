/** Public voice-mode payloads: the speech service's status and voice catalog, license acceptance and model removal,
 * speech synthesis requests and the short-lived ticket for a microphone's listen socket. The WAV response of
 * `/__hui/voice/speak` and the socket itself stay outside the JSON payload catalog (docs/api.md). */
import { Type, type Static } from "typebox";

export const VoiceInfo = Type.Object({ id: Type.String(), name: Type.String() }, { $id: "VoiceInfo" });
export type VoiceInfo = Static<typeof VoiceInfo>;

export const VoiceState = Type.Union([
  Type.Literal("unset"), Type.Literal("starting"), Type.Literal("downloading"), Type.Literal("ready"), Type.Literal("failed"),
], { $id: "VoiceState" });
export type VoiceState = Static<typeof VoiceState>;

export const VoiceStatus = Type.Object({
  where: Type.Union([Type.Literal("local"), Type.Literal("external")]),
  state: VoiceState,
  done: Type.Number(), total: Type.Number(),
  error: Type.Union([Type.String(), Type.Null()]),
  licenseAccepted: Type.Boolean(),
  voices: Type.Array(VoiceInfo), languages: Type.Array(VoiceInfo),
  defaultVoice: Type.String(), defaultLanguage: Type.String(),
  version: Type.Union([Type.String(), Type.Null()]),
}, { $id: "VoiceStatus" });
export type VoiceStatus = Static<typeof VoiceStatus>;

export const VoiceDownloadRequest = Type.Object({ acceptLicense: Type.Literal(true) }, { $id: "VoiceDownloadRequest" });
export type VoiceDownloadRequest = Static<typeof VoiceDownloadRequest>;

export const VoiceSpeakRequest = Type.Object({
  text: Type.String(),
  voice: Type.Optional(Type.String()),
  speed: Type.Optional(Type.Number()),
  language: Type.Optional(Type.String()),
}, { $id: "VoiceSpeakRequest" });
export type VoiceSpeakRequest = Static<typeof VoiceSpeakRequest>;

export const VoiceListenRequest = Type.Object({
  silence: Type.Optional(Type.Number()),
  /** Ask the gateway for provisional `interim` text while the utterance is still being spoken. */
  interim: Type.Optional(Type.Boolean()),
}, { $id: "VoiceListenRequest" });
export type VoiceListenRequest = Static<typeof VoiceListenRequest>;

export const VoiceListenTicket = Type.Object({ path: Type.String() }, { $id: "VoiceListenTicket" });
export type VoiceListenTicket = Static<typeof VoiceListenTicket>;

export const VoiceError = Type.Object({ error: Type.String(), code: Type.Optional(Type.String()) }, { $id: "VoiceError" });
export type VoiceError = Static<typeof VoiceError>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/voice", response: VoiceStatus },
  { method: "POST", path: "/__hui/voice/download", request: VoiceDownloadRequest, response: VoiceStatus },
  { method: "POST", path: "/__hui/voice/remove", response: VoiceStatus },
  { method: "POST", path: "/__hui/voice/listen", request: VoiceListenRequest, response: VoiceListenTicket },
];
