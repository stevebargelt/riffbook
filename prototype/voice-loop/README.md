# PROTOTYPE: voice loop spike (riffbook#12)

Throwaway. Lives on `prototype/voice-loop`, never merged.

Deepgram Flux (speech-to-text + end-of-turn) → one Interviewer Job (Agent SDK,
`mattpocock-skills:grilling` under the voice contract, `ask` / `drop` / `reply`
tools) → question queue → Azure neural TTS (default) or ElevenLabs Flash v2.5
(`TTS=elevenlabs` in `.env.local`), 16 kHz PCM over HTTP.
The front has no model: it speaks the top queued question at a gap (EndOfTurn +
hold), plays a thinking cue on a direct question until the Job calls `reply`, and
stops speech on the first non-backchannel word (barge-in).

## Run

    pnpm install
    ./setup-keys.sh   # walks you through both keys, checks them, writes .env.local (gitignored)
    pnpm start

Without keys it still runs: typed turns only, questions shown not spoken.
`RIFF_SMOKE=1 pnpm start` runs a headless check of the agent half and quits.

## What to measure

- **stop→audio** (Metrics tab): last new word to first sound, for a question
  already queued. Target well under 1 s. Try the hold slider at 1500 vs lower.
- **Direct question** ("what do you think?"): stop→audio on `direct` rows.
- **Barge-in**: talk over it with headphones, then with speakers. Log false
  barge-ins with the note box.
- **Echo canceller**: the mic settings panel shows what Chromium picked; try
  each `echoCancellation` value with speakers.
- **Word cap**: does 25 words sound right spoken?

Every run writes `runs/run-*.jsonl` (gitignored): turns, metrics, asks,
barge-ins, notes, RSS.
