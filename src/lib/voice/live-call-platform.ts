/**
 * A GPT-Live call's capabilities in the browser: the microphone with
 * echo cancellation, a native RTCPeerConnection carrying it to ChatGPT with
 * the call's data channel, the bot's voice on a hidden audio element, both
 * levels from analysers (for activity and the bot's face), over the gateway's
 * call routes (src/api/calls.ts), whose requests its creator passes in. No dependencies; `LiveCall` (live-call.ts)
 * holds the logic.
 */
import type { CallDelegationResult, CallLine, CallTaskResult } from "../../api/schema/calls.ts";
import type { GptLiveVoice } from "../../api/schema/bots.ts";
import type { LiveCallPlatform, LiveConnection, LiveMicrophone } from "./live-call.ts";
import type { subscribeSession } from "../../api/sessions.ts";
import type { deleteCall, postCallDelegation, postCallHeartbeat, postCallLines, postCallTask, startBotCall } from "../../api/calls.ts";
import { frameLevel } from "./level.ts";
import { microphoneContext, microphoneErrorMessage } from "./voice.ts";

/** The level (0–1) of what an analyser hears now. */
function analyserLevel(analyser: AnalyserNode, buffer: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(buffer);
  return frameLevel(buffer);
}

function analyse(context: AudioContext, stream: MediaStream): () => number {
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  const buffer = new Float32Array(analyser.fftSize);
  return () => analyserLevel(analyser, buffer);
}

type LiveCallApi = {
  startBotCall: typeof startBotCall;
  postCallDelegation: typeof postCallDelegation;
  postCallTask: typeof postCallTask;
  postCallLines: typeof postCallLines;
  postCallHeartbeat: typeof postCallHeartbeat;
  deleteCall: typeof deleteCall;
  subscribeSession: typeof subscribeSession;
};

/**
 * A live session's routes, as a conversation's own calls take them
 * (`docs/api.md#post-__huisessionsidlive`): every one of them names the session, so one platform
 * serves any conversation the app decides to make live. A bot's call passes the same six calls,
 * bound to its id, through `liveCallPlatform`.
 */
export type SessionLiveApi = {
  startSessionLive(sessionId: string, sdp: string): Promise<{ callId: string; answer: string; voice: GptLiveVoice }>;
  postSessionLiveDelegation(sessionId: string, callId: string, id: string, request: string, signal?: AbortSignal): Promise<CallDelegationResult>;
  postSessionLiveTask(sessionId: string, callId: string, task: string, signal?: AbortSignal): Promise<CallTaskResult>;
  postSessionLiveLines(sessionId: string, callId: string, lines: readonly (CallLine & { at: number })[]): Promise<void>;
  postSessionLiveHeartbeat(sessionId: string, callId: string): Promise<void>;
  deleteSessionLive(sessionId: string, callId: string, leaving?: boolean): Promise<void>;
  subscribeSession: typeof subscribeSession;
};

/** What a call needs from whichever route family owns it: the six calls, bound to one owner. */
type LiveCallRoutes = {
  start(sdp: string): Promise<{ callId: string; answer: string; voice: GptLiveVoice }>;
  delegate(callId: string, id: string, request: string, signal: AbortSignal): Promise<CallDelegationResult>;
  waitTask(callId: string, task: string, signal: AbortSignal): Promise<CallTaskResult>;
  writeLines(callId: string, lines: readonly (CallLine & { at: number })[]): Promise<void>;
  heartbeat(callId: string): Promise<void>;
  end(callId: string, leaving?: boolean): Promise<void>;
};

/** The bot routes, for one bot: the part of a call's capabilities that is HUI's own contract. */
function botRoutes(bot: { id: string }, api: LiveCallApi): LiveCallRoutes {
  return {
    start: (sdp) => api.startBotCall(bot.id, sdp),
    delegate: (callId, id, request, signal) => api.postCallDelegation(bot.id, callId, id, request, signal),
    waitTask: (callId, task, signal) => api.postCallTask(bot.id, callId, task, signal),
    writeLines: (callId, lines) => api.postCallLines(bot.id, callId, lines),
    heartbeat: (callId) => api.postCallHeartbeat(bot.id, callId),
    end: (callId, leaving) => api.deleteCall(bot.id, callId, leaving),
  };
}

/** A conversation's own routes, for the session they belong to. */
function sessionRoutes(sessionId: string, api: SessionLiveApi): LiveCallRoutes {
  return {
    start: (sdp) => api.startSessionLive(sessionId, sdp),
    delegate: (callId, id, request, signal) => api.postSessionLiveDelegation(sessionId, callId, id, request, signal),
    waitTask: (callId, task, signal) => api.postSessionLiveTask(sessionId, callId, task, signal),
    writeLines: (callId, lines) => api.postSessionLiveLines(sessionId, callId, lines),
    heartbeat: (callId) => api.postSessionLiveHeartbeat(sessionId, callId),
    end: (callId, leaving) => api.deleteSessionLive(sessionId, callId, leaving),
  };
}

/** The ringback while a call is placed: 425 Hz, 1.5 s on and 3 s off, the tone most of Europe rings with. */
export const RINGBACK = { hz: 425, onMs: 1_500, offMs: 3_000, gain: 0.06 } as const;

/** A GPT-Live call with one bot, through the gateway's call routes. */
export function liveCallPlatform(bot: { id: string; sessionId: string }, api: LiveCallApi): LiveCallPlatform {
  return buildLiveCallPlatform(bot.sessionId, botRoutes(bot, api), api);
}

/**
 * A live session with a conversation, through the gateway's session routes: the same microphone,
 * peer connection, levels and data channel a bot's call uses, so a conversation's call is not a
 * second transport.
 */
export function sessionLiveCallPlatform(sessionId: string, api: SessionLiveApi): LiveCallPlatform {
  return buildLiveCallPlatform(sessionId, sessionRoutes(sessionId, api), api);
}

function buildLiveCallPlatform(sessionId: string, routes: LiveCallRoutes, api: Pick<LiveCallApi, "subscribeSession">): LiveCallPlatform {
  let context: AudioContext | undefined;
  let microphoneStream: MediaStream | undefined;
  const audio = () => (context ??= new AudioContext());
  return {
    async openMicrophone(): Promise<LiveMicrophone> {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (error) {
        throw new Error(microphoneErrorMessage(error, microphoneContext()));
      }
      const ctx = audio();
      await ctx.resume().catch(() => {});
      const level = analyse(ctx, stream);
      microphoneStream = stream;
      return {
        setEnabled: (enabled: boolean) => { for (const track of stream.getAudioTracks()) track.enabled = enabled; },
        level,
        close: () => { for (const track of stream.getTracks()) track.stop(); },
      };
    },

    ring(): () => void {
      const ctx = audio();
      // Resumed here, in the click that placed the call: a context resumed later may stay silent.
      void ctx.resume().catch(() => {});
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(ctx.destination);
      const oscillator = ctx.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = RINGBACK.hz;
      oscillator.connect(gain);
      oscillator.start();
      const burst = () => {
        const now = ctx.currentTime;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(RINGBACK.gain, now + 0.02);
        gain.gain.setValueAtTime(RINGBACK.gain, now + RINGBACK.onMs / 1000);
        gain.gain.linearRampToValueAtTime(0, now + RINGBACK.onMs / 1000 + 0.05);
      };
      burst();
      const timer = setInterval(burst, RINGBACK.onMs + RINGBACK.offMs);
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        try {
          gain.gain.cancelScheduledValues(ctx.currentTime);
          gain.gain.setValueAtTime(0, ctx.currentTime);
          oscillator.stop();
        } catch {
          // The context closed under the tone: already silent.
        }
        oscillator.disconnect();
        gain.disconnect();
      };
    },

    async connect(_microphone, handlers): Promise<LiveConnection> {
      const stream = microphoneStream;
      if (!stream) throw new Error("The microphone is not open.");
      const peer = new RTCPeerConnection();
      const player = document.createElement("audio");
      player.autoplay = true;
      player.setAttribute("playsinline", "");
      player.dataset["huiCallAudio"] = "";
      player.hidden = true;
      document.body.append(player);
      let voiceLevel: () => number = () => 0;
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        channel.close();
        peer.close();
        player.srcObject = null;
        player.remove();
        void context?.close().catch(() => {});
        context = undefined;
      };
      for (const track of stream.getAudioTracks()) peer.addTrack(track, stream);
      const channel = peer.createDataChannel("oai-events");
      channel.addEventListener("open", () => handlers.onOpen());
      channel.addEventListener("message", (event) => handlers.onMessage(event.data));
      channel.addEventListener("close", () => { if (!closed) handlers.onLost("The call's connection to GPT-Live closed."); });
      peer.addEventListener("track", (event) => {
        const remote = event.streams[0] ?? new MediaStream([event.track]);
        player.srcObject = remote;
        void player.play().catch(() => {});
        // Chromium hands Web Audio a remote stream's samples only while a media element plays it too.
        voiceLevel = analyse(audio(), remote);
      });
      let lostTimer: ReturnType<typeof setTimeout> | undefined;
      peer.addEventListener("connectionstatechange", () => {
        if (closed) return;
        clearTimeout(lostTimer);
        if (peer.connectionState === "failed") handlers.onLost("The call's connection to GPT-Live failed.");
        // A brief network change can recover by itself.
        else if (peer.connectionState === "disconnected") lostTimer = setTimeout(() => { if (!closed && peer.connectionState !== "connected") handlers.onLost("The call's connection to GPT-Live was lost."); }, 5_000);
      });
      try {
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        const started = await routes.start(offer.sdp ?? "");
        await peer.setRemoteDescription({ type: "answer", sdp: started.answer });
        return {
          callId: started.callId,
          voice: started.voice,
          send: (event) => {
            if (channel.readyState !== "open") return false;
            channel.send(JSON.stringify(event));
            return true;
          },
          level: () => voiceLevel(),
          setSpeakerMuted: (muted) => { player.muted = muted; },
          close,
        };
      } catch (error) {
        close();
        throw error;
      }
    },

    async delegate(callId, id, request, signal): Promise<CallDelegationResult> {
      return routes.delegate(callId, id, request, signal);
    },

    async waitTask(callId, task, signal): Promise<CallTaskResult> {
      return routes.waitTask(callId, task, signal);
    },

    async writeLines(callId, lines: readonly (CallLine & { at: number })[]) {
      await routes.writeLines(callId, lines);
    },

    async heartbeat(callId) {
      await routes.heartbeat(callId);
    },

    async end(callId, leaving) {
      await routes.end(callId, leaving);
    },

    watchTools(onTool) {
      return api.subscribeSession(sessionId, {
        onSnapshot: () => undefined,
        onStatus: () => undefined,
        onEvent: (event) => {
          if (event.type === "tool_start") onTool(event.name);
          else if (event.type === "tool_end" || event.type === "settled") onTool(undefined);
        },
        onTranscript: () => undefined,
        onModel: () => undefined,
        onThinking: () => undefined,
        onConnection: () => undefined,
      });
    },

    setTimer: (callback, ms) => {
      const timer = setTimeout(callback, ms);
      return () => clearTimeout(timer);
    },
    setInterval: (callback, ms) => {
      const timer = setInterval(callback, ms);
      return () => clearInterval(timer);
    },
    now: () => Date.now(),
  };
}
