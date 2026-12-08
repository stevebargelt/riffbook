# Voice stack: realtime speech to and from a Claude brain

Research for [#2](https://github.com/stevebargelt/riffbook/issues/2). Dated 2026-12-08. Prices and model names are as the vendors' own pages state them on that date.

## Recommendation

**v1: Deepgram Flux for speech-to-text and end-of-turn, ElevenLabs Flash v2.5 for text-to-speech, barge-in decided locally in Electron.**

- **Flux** (`flux-general-en`, WebSocket `/v2/listen`) is a speech-to-text model with end-of-turn detection built into the model itself. It is not an LLM and runs no agent, so it sits in front of Claude without a second brain. It streams the words while they are spoken (for Jobs to read live) and emits `StartOfTurn`, `EagerEndOfTurn`, `TurnResumed` and `EndOfTurn` events. $0.0065 a minute: about $0.39 an hour of open mic.
- **ElevenLabs Flash v2.5** over the `stream-input` WebSocket reads Job-written text word for word, accepts text in chunks as a Job streams it, and can return per-character timings (`sync_alignment`), which tell the transcript exactly where speech was cut off. ~100 ms median model latency; $0.04 per 1,000 characters.
- **No vendor's conversation loop.** ElevenLabs Agents, Deepgram Voice Agent and OpenAI Realtime all own the turn loop and an LLM call; that is the second brain [#7](https://github.com/stevebargelt/riffbook/issues/7) rejected. Riffbook wires STT and TTS itself.

**Fallback: local turn-taking and speech-to-text on the Mac.** Silero VAD plus Pipecat **Smart Turn v3.2** (open source, audio-only semantic end-of-turn, ~8 MB, runs on the CPU) for end-of-turn, with **Apple SpeechAnalyzer** (macOS 26) or **whisper.cpp** (Metal / Core ML) for the words. Keep ElevenLabs for the voice; Deepgram Aura-2 or Cartesia Sonic are drop-in TTS swaps. Use it if Flux's end-of-turn proves wrong for long, thinking-aloud monologues, or to take talk off the network.

### The follow-up from Turn-taking: semantic end-of-turn and barge-in without the stack's own LLM

**Yes, both work with no LLM in the voice front.**

- **End-of-turn.** Flux's end-of-turn is part of the speech-to-text model, not an LLM call ([Flux quickstart](https://developers.deepgram.com/docs/flux/quickstart)). Smart Turn (fallback) is a Whisper-Tiny classifier on the audio alone ([smart-turn](https://github.com/pipecat-ai/smart-turn)). How #7's settings map onto Flux:
  - **~1.5 s base:** on `EndOfTurn` with `trigger: model`, the front waits the base hold (a setting, 1.5 s). If `StartOfTurn` or new words arrive inside the hold, the turn carries on.
  - **Up to ~3 s when it sounds unfinished:** when Flux judges the thought unfinished ("and…", "so…") it does not fire `EndOfTurn`. `eot_timeout_ms: 3000` forces one after 3 s of silence (`trigger: timeout`).
  - **"Go ahead":** the front matches the phrase in the transcript and sends `ForceEndTurn` (`trigger: manual`).
  - **Tuning:** `eot_threshold` (0.5–1.0, default 0.7) is the sensitivity knob. It can be changed mid-stream with `Configure`.
  - **Jobs drafting early:** `EagerEndOfTurn` / `TurnResumed` (`eager_eot_threshold`) can start Jobs drafting before the turn ends. Deepgram warns this adds 50–70% more LLM calls; leave it off in v1, since questions are already pre-queued.
- **Barge-in.** This is a local rule in the Electron renderer; no vendor feature is needed.
  - **Stopping speech:** while the agent speaks, mic audio keeps flowing to Flux. The front stops playback on the first transcribed real word (a Flux `Update` with a word not on a backchannel list such as "mm-hm", "yeah", "okay") or on ~300 ms of continuous speech from a local Silero VAD. Coughs give no words and are too short.
  - **Marking the cut:** the unplayed text is dropped. The TTS alignment timings mark the cut-off point in the transcript.
  - **Echo:** this needs echo cancellation, so the agent's own voice doesn't trigger barge-in. Capture with `getUserMedia({audio: {echoCancellation: true}})`. Chromium has a macOS native (system) echo canceller and lets you choose `system` or `browser` ([Chrome: more native echo cancellation](https://developer.chrome.com/blog/more-native-echo-cancellation/)). Verify which one Electron's Chromium picks in #12, and with headphones as the safe default.

## Comparison

Latency figures are the vendors' own medians, without network or app time. Cost per hour assumes 60 min of open mic and ~10 min of agent speech (~9,000 characters).

| Option | STT latency | TTS latency | End-of-turn | Barge-in | Cost / hour of talk | Electron | In front of Claude, no LLM of its own |
|---|---|---|---|---|---|---|---|
| **Deepgram Flux** (STT) + **Aura-2** (TTS) | Flux: "~260 ms end-of-turn detection" | not stated | **Semantic, in the model**; eager/resumed events; timeout; `ForceEndTurn` | `StartOfTurn` event; stopping playback is yours | Flux $0.39; Aura-2 $0.030/1k chars ≈ $0.27 | WebSocket from renderer or main | **Yes** |
| **ElevenLabs Scribe** (STT) + **Flash v2.5** (TTS) | Scribe v2 Realtime ~150 ms to committed transcript | Flash v2.5 ~100 ms | v2 Realtime: silence VAD (0.19–3 s). v3 Live: `commit_strategy=turn_prediction` (not in SDKs yet) | none in STT; yours | Scribe v2 Realtime $0.22; Flash $0.04/1k chars ≈ $0.36 | WebSocket | **Yes** (STT/TTS used alone) |
| **ElevenLabs Agents** | — | — | built in | built in | $0.08/min = $4.80 + LLM | SDK | **No.** It drives the turn loop and calls a "custom LLM" that must be an OpenAI-compatible SSE endpoint it can reach (a tunnel to the Mac) |
| **Deepgram Voice Agent API** | — | — | built in | built in | $0.075/min = $4.50 (Standard) | WebSocket | **No.** It owns the LLM turn |
| **OpenAI Realtime** speech-to-speech (`gpt-realtime-2.1` etc.) | — | — | `semantic_vad` (eagerness low/medium/high) | `interrupt_response` | audio $32 in / $64 out per 1M tokens | WebRTC / WebSocket | **No.** Semantic VAD is tied to its own model's turns |
| **OpenAI Realtime transcription** (`gpt-live-transcribe`) + `gpt-4o-mini-tts` | streaming deltas | not stated | **None**: the model "doesn't support `server_vad` or `semantic_vad`"; you commit turns yourself | yours | $0.017/min = $1.02; TTS $12/1M audio tokens | WebRTC / WebSocket | Yes, but no end-of-turn |
| **Cartesia Sonic 3.6** (TTS) + Ink (STT) | not stated | "fastest" (no figure) | not on the TTS page | yours | 1 credit/char; Pro $5 per 100k credits; Ink STT $0.40/h on Scale | WebSocket | Yes |
| **whisper.cpp** + Silero VAD + **Smart Turn v3.2** (local) | chunked (`stream` samples every 0.5 s); Metal / Core ML | — | **Semantic, audio-only**, ~10–100 ms CPU inference | yours | $0 | native addon or sidecar | **Yes** |
| **Apple SpeechAnalyzer** / `SpeechTranscriber` (macOS 26) + Smart Turn | volatile (provisional) results, finalized on demand | — | none built in; add Smart Turn | yours | $0 | Swift sidecar process | **Yes** |
| macOS system voices (`AVSpeechSynthesizer`) | — | local | — | — | $0 | Swift sidecar | Yes; voice quality well below ElevenLabs |

## Why not the others

- **OpenAI.** Its semantic end-of-turn exists only where OpenAI's own model takes the turn. The transcription-only model the guide recommends has none, so Riffbook would still need Flux or Smart Turn.
- **ElevenLabs Agents and Deepgram Voice Agent.** Both are a conversation loop around an LLM. Pointing them at Claude means exposing the local Agent SDK as an OpenAI-compatible public endpoint and letting the vendor decide when to call it. That inverts #7, where Jobs write questions ahead and the front plays the top of the queue at a gap. They also cost about 10× the STT+TTS pair.
- **ElevenLabs Scribe v3 Live turn prediction.** This is the closest rival to Flux. It is new, its SDKs don't support it yet, and its price isn't listed on the pricing page. Revisit it if Flux disappoints.
- **Local-only as v1.** Free and private, but it stitches three models together (Silero VAD, Smart Turn, Whisper or SpeechAnalyzer) and needs native code. The pieces are all real, so it makes a good fallback. Flux does the same job in one stream for under $0.40 an hour.

## For the voice loop spike (#12)

- **Questions to measure:**
  - Flux `EndOfTurn` → first TTS audio for a queued question.
  - Whether `eot_threshold` 0.7 plus a 1.5 s hold feels right for thinking aloud.
  - False barge-ins from echo, with speakers vs headphones.
  - Which echo canceller Electron's Chromium picks on macOS (`track.getSettings()`).
- **Build:**
  - Keep the STT and TTS behind two small interfaces (a transcript-and-turn-events stream; speak(text) → playback with alignment), so the fallback is a swap.

## Sources

- Deepgram Flux quickstart (models, `/v2/listen`, `eot_threshold`, `eager_eot_threshold`, `eot_timeout_ms`, ~260 ms, 50–70% extra LLM calls): https://developers.deepgram.com/docs/flux/quickstart
- Deepgram Flux API reference (TurnInfo events, `trigger` values): https://developers.deepgram.com/reference/speech-to-text/listen-flux
- Deepgram pricing (Flux $0.0065/min, Nova-3, Aura-2 $0.030/1k chars, Voice Agent $0.075/min): https://deepgram.com/pricing
- ElevenLabs models (Flash v2.5 ~100 ms, Scribe v2 Realtime ~150 ms, Scribe v3 Live turn prediction): https://elevenlabs.io/docs/models
- ElevenLabs commit strategies (manual / VAD / turn_prediction, VAD parameters): https://elevenlabs.io/docs/developers/guides/cookbooks/speech-to-text/realtime/transcripts-and-commit-strategies
- ElevenLabs TTS WebSocket stream-input (chunked text, flush, `sync_alignment`): https://elevenlabs.io/docs/api-reference/text-to-speech/v-1-text-to-speech-voice-id-stream-input
- ElevenLabs Agents custom LLM (OpenAI-compatible SSE endpoint, tunnel): https://elevenlabs.io/docs/agents-platform/customization/llm/custom-llm
- ElevenLabs API pricing (Scribe v2 Realtime $0.22/h, Flash $0.04/1k, Agents $0.08/min): https://elevenlabs.io/pricing/api
- OpenAI VAD guide (`server_vad`, `semantic_vad`, eagerness; `create_response`/`interrupt_response` speech-to-speech only): https://developers.openai.com/api/docs/guides/realtime-vad
- OpenAI realtime transcription (`gpt-live-transcribe` has no VAD): https://developers.openai.com/api/docs/guides/realtime-transcription
- OpenAI pricing: https://developers.openai.com/api/docs/pricing
- Cartesia TTS models (Sonic 3.6): https://docs.cartesia.ai/build-with-cartesia/tts-models/latest
- Cartesia pricing: https://cartesia.ai/pricing
- Pipecat Smart Turn (v3.2, audio-only, 8 MB int8, 23 languages, BSD-2): https://github.com/pipecat-ai/smart-turn
- whisper.cpp (stream example, Metal, Core ML, Silero VAD, MIT): https://github.com/ggml-org/whisper.cpp
- Apple SpeechAnalyzer (macOS 26.0+, SpeechTranscriber, volatile range): https://developer.apple.com/documentation/speech/speechanalyzer
- Chrome native echo cancellation (`echoCancellation`, system vs browser): https://developer.chrome.com/blog/more-native-echo-cancellation/
