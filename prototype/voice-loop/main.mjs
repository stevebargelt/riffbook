// PROTOTYPE — throwaway voice loop spike for riffbook#12. Never merged.
// One file of plumbing: Deepgram Flux in, ElevenLabs Flash v2.5 out, one
// Interviewer Job (Agent SDK, voiced `grilling`) writing the question queue.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import { readFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { z } from 'zod';
import { query, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';

const here = dirname(fileURLToPath(import.meta.url));

// ---- keys: .env.local next to this file, written by the owner ----
const env = { ...process.env };
const envFile = join(here, '.env.local');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const DG_KEY = env.DEEPGRAM_API_KEY;
const XI_KEY = env.ELEVENLABS_API_KEY;
const VOICE = env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
const AZ_KEY = env.AZURE_SPEECH_KEY;
const AZ_REGION = env.AZURE_SPEECH_REGION;
const AZ_VOICE = env.AZURE_SPEECH_VOICE || 'en-US-AvaMultilingualNeural';
// TTS=azure|elevenlabs; default: whichever has a key, Azure first
const TTS = env.TTS || (AZ_KEY ? 'azure' : XI_KEY ? 'elevenlabs' : 'none');
const xml = (t) => t.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
function ttsRequest(text, signal) {
  if (TTS === 'azure') {
    return fetch(`https://${AZ_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': AZ_KEY, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'raw-16khz-16bit-mono-pcm', 'User-Agent': 'riffbook-spike' },
      body: `<speak version='1.0' xml:lang='en-US'><voice name='${AZ_VOICE}'>${xml(text)}</voice></speak>`,
      signal,
    });
  }
  return fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}/stream?output_format=pcm_16000`, {
    method: 'POST',
    headers: { 'xi-api-key': XI_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_flash_v2_5' }),
    signal,
  });
}

const runsDir = join(here, 'runs');
mkdirSync(runsDir, { recursive: true });
const runFile = join(runsDir, `run-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
const log = (kind, data) => {
  appendFileSync(runFile, JSON.stringify({ t: Date.now(), kind, ...data }) + '\n');
};

let win;
const ui = (ch, data) => win?.webContents.send(ch, data);

// ---- session state ----
const S = {
  settings: { eotThreshold: 0.7, eotTimeoutMs: 3000, holdMs: 1500, wordCap: 25, model: env.RIFF_MODEL || 'sonnet', topic: '' },
  dg: null,
  turn: 0,
  turnText: '',
  lastWordAt: 0, // last time the live transcript grew
  ownerTalking: false,
  owed: false, // the owner finished a turn and is owed the next spoken line
  holdTimer: null,
  directPending: null, // { turn, since, timer }
  speaking: null, // { id, kind, text, abort, startedAt }
  queue: [], // { id, spoken, tag, recommended, longForm, words, status, createdAt }
  qSeq: 0,
  lastSpokenQ: null,
  turnMetrics: new Map(), // turn -> metrics
  agent: null,
  pushUser: null,
  agentTurnStartedAt: 0,
  agentFirstTokenAt: 0,
};
const BACKCHANNEL = new Set(['mm', 'mhm', 'mm-hm', 'mmhm', 'uh-huh', 'uh', 'um', 'hmm', 'yeah', 'okay', 'ok', 'right', 'yep', 'sure']);
const TAG_RANK = { blocking: 0, useful: 1, 'nice-to-know': 2 };

const metric = (turn) => {
  if (!S.turnMetrics.has(turn)) S.turnMetrics.set(turn, { turn });
  return S.turnMetrics.get(turn);
};
const pushMetrics = () => ui('metrics', [...S.turnMetrics.values()]);
const pushQueue = () => ui('queue', S.queue);

// ---- Deepgram Flux ----
function openFlux() {
  const s = S.settings;
  const url = `wss://api.deepgram.com/v2/listen?model=flux-general-en&encoding=linear16&sample_rate=16000&eot_threshold=${s.eotThreshold}&eot_timeout_ms=${s.eotTimeoutMs}`;
  const ws = new WebSocket(url, { headers: { Authorization: `Token ${DG_KEY}` } });
  ws.on('open', () => ui('status', 'flux: connected'));
  ws.on('close', (c, r) => ui('status', `flux: closed ${c} ${r}`));
  ws.on('error', (e) => ui('status', `flux error: ${e.message}`));
  ws.on('message', (buf) => onFlux(JSON.parse(buf.toString())));
  S.dg = ws;
}

function onFlux(m) {
  if (m.type !== 'TurnInfo') {
    if (m.type !== 'Connected') ui('status', `flux ${m.type}: ${m.description || JSON.stringify(m)}`);
    return;
  }
  const now = Date.now();
  const text = m.transcript || '';
  if (m.event === 'StartOfTurn') {
    S.ownerTalking = true;
    clearTimeout(S.holdTimer);
    S.holdTimer = null;
  }
  if (text && text !== S.turnText) {
    S.turnText = text;
    S.lastWordAt = now;
    S.ownerTalking = true;
    clearTimeout(S.holdTimer); // new words inside the hold: the turn carries on
    S.holdTimer = null;
    ui('live', { turn: m.turn_index, text });
    // barge-in: a real word while the agent speaks
    if (S.speaking) {
      const words = text.toLowerCase().replace(/[^a-z' -]/g, '').split(/\s+/).filter(Boolean);
      const real = words.filter((w) => !BACKCHANNEL.has(w));
      if (real.length) bargeIn(text);
    }
    if (/\bgo ahead\b/i.test(text)) S.dg?.send(JSON.stringify({ type: 'ForceEndTurn' }));
  }
  if (m.event === 'EndOfTurn') onEndOfTurn(m, now);
}

function onEndOfTurn(m, now) {
  const text = (m.transcript || S.turnText).trim();
  S.ownerTalking = false;
  S.turnText = '';
  if (!text) return;
  const turn = ++S.turn;
  const direct = /\?\s*$/.test(text) || /\b(what do you think|your (take|opinion|view)|what would you|do you think|what should (i|we))\b/i.test(text);
  const mt = metric(turn);
  Object.assign(mt, { text, lastWordAt: S.lastWordAt, eotAt: now, trigger: m.trigger, eotConf: m.end_of_turn_confidence, direct });
  log('owner_turn', mt);
  ui('transcript', { who: 'owner', turn, text, trigger: m.trigger, direct });
  pushMetrics();

  // the Interviewer gets the turn at once, so it works through the hold
  const lastQ = S.lastSpokenQ ? `\n[last question spoken to the owner: ${S.lastSpokenQ.id}: "${S.lastSpokenQ.spoken}"]` : '';
  sendToAgent(`[owner, turn ${turn}${direct ? ', direct question to you: call reply first' : ''}] ${text}${lastQ}`);

  if (direct) {
    // a direct question gets a live Claude turn behind a thinking cue
    S.owed = true;
    S.directPending = { turn, since: now, timer: setTimeout(() => {
      ui('cue', false);
      S.directPending = null;
      metric(turn).directTimedOut = true;
      pushMetrics();
      trySpeak();
    }, 20000) };
    ui('cue', true);
    return;
  }
  S.holdTimer = setTimeout(() => {
    S.holdTimer = null;
    S.owed = true;
    metric(turn).holdEndAt = Date.now();
    trySpeak();
  }, S.settings.holdMs);
}

// ---- the queue and the front's one rule: speak the top at a gap ----
function nextQuestion() {
  return S.queue
    .filter((q) => q.status === 'queued')
    .sort((a, b) => TAG_RANK[a.tag] - TAG_RANK[b.tag] || a.createdAt - b.createdAt)[0];
}

function trySpeak() {
  if (!S.owed || S.speaking || S.ownerTalking || S.directPending || S.holdTimer) return;
  const q = nextQuestion();
  if (!q) return;
  q.status = 'spoken';
  q.spokenAt = Date.now();
  S.lastSpokenQ = q;
  S.owed = false;
  pushQueue();
  const mt = metric(S.turn);
  if (!mt.speakAt) {
    mt.speakAt = Date.now();
    mt.path = q.createdAt < (mt.eotAt || 0) ? 'queued' : 'agent';
    mt.spokenId = q.id;
  }
  speak(q.spoken, 'question', S.turn);
}

let utterSeq = 0;
async function speak(text, kind, turn) {
  const id = ++utterSeq;
  const abort = new AbortController();
  S.speaking = { id, kind, text, abort, startedAt: Date.now(), turn };
  ui('transcript', { who: 'agent', kind, text, id });
  const t0 = Date.now();
  if (TTS === 'none') { // no voice: show the text, count it as instantly played
    setTimeout(() => { if (S.speaking?.id === id) { S.speaking = null; trySpeak(); } }, 50);
    return;
  }
  try {
    const res = await ttsRequest(text, abort.signal);
    if (!res.ok) throw new Error(`tts ${res.status}: ${await res.text()}`);
    let first = true;
    let carry = null;
    for await (const chunk of res.body) {
      if (first) {
        first = false;
        const mt = metric(turn);
        if (mt.speakAt && !mt.ttsFirstByteMs) mt.ttsFirstByteMs = Date.now() - t0;
      }
      let buf = Buffer.from(chunk);
      if (carry) { buf = Buffer.concat([carry, buf]); carry = null; }
      if (buf.length % 2) { carry = buf.subarray(buf.length - 1); buf = buf.subarray(0, buf.length - 1); }
      ui('audio', { id, pcm: buf });
    }
    ui('audio-end', { id });
  } catch (e) {
    if (e.name !== 'AbortError') ui('status', `tts error: ${e.message}`);
    if (S.speaking?.id === id) S.speaking = null;
  }
}

ipcMain.on('first-audio', (_e, { id, at }) => {
  const sp = S.speaking;
  if (!sp || sp.id !== id) return;
  const mt = metric(sp.turn);
  if (!mt.firstAudioAt && mt.speakAt) {
    mt.firstAudioAt = at;
    mt.stopToAudioMs = mt.lastWordAt ? at - mt.lastWordAt : null;
    mt.eotToAudioMs = mt.eotAt ? at - mt.eotAt : null;
    log('turn_metrics', mt);
    pushMetrics();
  }
});
ipcMain.on('playback-done', (_e, { id }) => {
  if (S.speaking?.id === id) S.speaking = null;
  trySpeak();
});

function bargeIn(byText) {
  const sp = S.speaking;
  if (!sp) return;
  sp.abort.abort();
  S.speaking = null;
  ui('stop-audio', { id: sp.id });
  ui('transcript', { who: 'system', text: `cut off (${Date.now() - sp.startedAt} ms in) by: "${byText}"` });
  log('barge_in', { by: byText, utterance: sp.text, msIn: Date.now() - sp.startedAt });
}

// ---- the Interviewer Job ----
function voiceContract(cap) {
  return `
## Riffbook voice contract (you are the Interviewer)

You are running inside Riffbook, a voice app. The owner talks; their speech reaches you as transcript messages tagged [owner, turn N]. You never speak directly: only the riff tools reach the owner's ears. Write for the ear.

- Every question for the owner goes through mcp__riff__ask, one call per question: \`spoken\` is ONE sentence of at most ${cap} words, the recommended answer said last so that "yes" accepts it, at most three options read aloud. Rationale goes in \`long_form\`, never spoken. A grilling round of several questions is several ask calls, most important first.
- Keep at most 3 of your questions queued at once. Ask, then wait for the owner's answers.
- When the owner's talk answers one of your queued or spoken questions, or makes it moot, call mcp__riff__drop on it. Rewrite a question with mcp__riff__drop plus a fresh ask.
- If a turn is marked "direct question to you", call mcp__riff__reply FIRST, before any other tool or text, with a spoken answer of at most two sentences. Then carry on.
- "Yes" (or "sure", "go with that") accepts the recommended answer of the last question spoken, unless the owner names another.
- Your plain text output appears in the Work pane only. Keep it to short markdown notes of decisions so far.
- Never edit files or run commands.
`;
}

function startAgent() {
  const s = S.settings;
  const plugins = JSON.parse(readFileSync(join(homedir(), '.claude/plugins/installed_plugins.json'), 'utf8')).plugins;
  const mp = plugins['mattpocock-skills@claude-plugins-official']?.[0]?.installPath;

  const now = () => Date.now();
  const riff = createSdkMcpServer({
    name: 'riff',
    version: '0.0.1',
    tools: [
      tool('ask', `Queue ONE question to be spoken aloud to the owner at the next gap. spoken: one sentence, at most ${s.wordCap} words, recommended answer last. Returns the question id.`, {
        spoken: z.string(),
        tag: z.enum(['blocking', 'useful', 'nice-to-know']),
        recommended: z.string(),
        long_form: z.string(),
      }, async (a) => {
        const q = { id: `q${++S.qSeq}`, spoken: a.spoken, tag: a.tag, recommended: a.recommended, longForm: a.long_form, words: a.spoken.trim().split(/\s+/).length, status: 'queued', createdAt: now(), agentMsAfterTurn: S.agentTurnStartedAt ? now() - S.agentTurnStartedAt : null };
        S.queue.push(q);
        log('ask', q);
        pushQueue();
        trySpeak();
        return { content: [{ type: 'text', text: `queued as ${q.id}` }] };
      }),
      tool('drop', 'Drop one of your own queued or spoken questions because the owner answered it or it is moot.', {
        id: z.string(),
        reason: z.enum(['answered', 'stale', 'rewritten']),
      }, async (a) => {
        const q = S.queue.find((x) => x.id === a.id);
        if (q && q.status === 'queued') q.status = `dropped:${a.reason}`;
        else if (q) q.resolved = a.reason;
        pushQueue();
        return { content: [{ type: 'text', text: q ? 'ok' : 'no such id' }] };
      }),
      tool('reply', 'Speak a direct answer to the owner right now (at most two sentences). Only for turns marked "direct question to you".', {
        spoken: z.string(),
      }, async (a) => {
        const dp = S.directPending;
        const turn = dp?.turn ?? S.turn;
        const mt = metric(turn);
        mt.path = 'direct';
        mt.replyToolAt = now();
        mt.speakAt = now();
        if (dp) { clearTimeout(dp.timer); S.directPending = null; }
        ui('cue', false);
        S.owed = false;
        if (S.speaking) bargeIn('(reply preempts)');
        speak(a.spoken, 'reply', turn);
        pushMetrics();
        return { content: [{ type: 'text', text: 'spoken' }] };
      }),
    ],
  });

  // streaming input: an async queue of user messages
  const pending = [];
  let wake = null;
  S.pushUser = (msg) => { pending.push(msg); wake?.(); };
  async function* input() {
    while (true) {
      while (pending.length) yield pending.shift();
      await new Promise((r) => (wake = r));
      wake = null;
    }
  }

  const cleanEnv = { ...process.env };
  delete cleanEnv.ANTHROPIC_API_KEY;
  delete cleanEnv.ANTHROPIC_AUTH_TOKEN;
  delete cleanEnv.ANTHROPIC_PROFILE;
  try { cleanEnv.PATH = execSync(`${process.env.SHELL || '/bin/zsh'} -lc 'echo $PATH'`).toString().trim(); } catch {}

  const q = query({
    prompt: input(),
    options: {
      model: s.model,
      cwd: join(here, '..', '..'),
      env: cleanEnv,
      settingSources: [],
      plugins: mp ? [{ type: 'local', path: mp }] : [],
      skills: ['mattpocock-skills:grilling', 'mattpocock-skills:domain-modeling'],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: voiceContract(s.wordCap) },
      mcpServers: { riff },
      allowedTools: ['mcp__riff__ask', 'mcp__riff__drop', 'mcp__riff__reply', 'Skill', 'Read', 'Glob', 'Grep'],
      permissionMode: 'dontAsk',
      includePartialMessages: true,
      stderr: (d) => log('agent_stderr', { d }),
    },
  });
  S.agent = q;

  (async () => {
    try {
      for await (const m of q) onAgentMessage(m);
    } catch (e) {
      ui('status', `agent error: ${e.message}`);
      log('agent_error', { message: e.message });
    }
  })();

  sendToAgent(`/mattpocock-skills:grilling ${s.topic || 'The owner will talk through an idea out loud. Start by asking what they want to work through.'}`);
}

function sendToAgent(text) {
  if (!S.pushUser) return;
  S.agentTurnStartedAt = Date.now();
  S.agentFirstTokenAt = 0;
  S.pushUser({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
  ui('work', { kind: 'sent', text });
}

function onAgentMessage(m) {
  if (m.type === 'system' && m.subtype === 'init') {
    ui('work', { kind: 'init', text: `model ${m.model}; skills ${(m.skills || []).length}; plugins ${(m.plugins || []).map((p) => p.name).join(', ')}; apiKeySource ${m.apiKeySource}` });
    log('agent_init', { model: m.model, apiKeySource: m.apiKeySource, plugins: m.plugins });
    return;
  }
  if (m.type === 'stream_event') {
    const ev = m.event;
    if (!S.agentFirstTokenAt && ev.type === 'content_block_delta') {
      S.agentFirstTokenAt = Date.now();
      const ms = S.agentFirstTokenAt - S.agentTurnStartedAt;
      ui('work', { kind: 'ttft', text: `first token ${ms} ms` });
      const mt = S.turnMetrics.get(S.turn);
      if (mt && !mt.agentFirstTokenMs) { mt.agentFirstTokenMs = ms; pushMetrics(); }
    }
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') ui('work', { kind: 'delta', text: ev.delta.text });
    return;
  }
  if (m.type === 'assistant') {
    for (const b of m.message.content) {
      if (b.type === 'tool_use') ui('work', { kind: 'tool', text: `${b.name} ${JSON.stringify(b.input)}` });
    }
    return;
  }
  if (m.type === 'result') {
    const ms = Date.now() - S.agentTurnStartedAt;
    ui('work', { kind: 'result', text: `turn done in ${ms} ms (${m.subtype}${m.total_cost_usd != null ? `, $${m.total_cost_usd.toFixed(3)}` : ''})` });
    log('agent_result', { ms, subtype: m.subtype, cost: m.total_cost_usd, usage: m.usage });
  }
}

// ---- RSS of the agent subprocesses ----
function sampleRss() {
  try {
    const rows = execSync('ps -A -o pid=,ppid=,rss=,comm=').toString().trim().split('\n').map((l) => l.trim().split(/\s+/));
    const kids = new Map();
    for (const [pid, ppid] of rows) (kids.get(ppid) || kids.set(ppid, []).get(ppid)).push(pid);
    const mine = new Set();
    const walk = (p) => { for (const c of kids.get(p) || []) { mine.add(c); walk(c); } };
    walk(String(process.pid));
    let claude = 0, all = 0;
    for (const [pid, , rss, comm] of rows) {
      if (!mine.has(pid)) continue;
      all += +rss;
      if (/claude/.test(comm)) claude += +rss;
    }
    ui('rss', { claudeMb: Math.round(claude / 1024), treeMb: Math.round(all / 1024) });
    log('rss', { claudeMb: Math.round(claude / 1024), treeMb: Math.round(all / 1024) });
  } catch {}
}

// ---- IPC ----
ipcMain.handle('start', (_e, settings) => {
  Object.assign(S.settings, settings);
  log('start', { settings: S.settings, tts: TTS, voice: TTS === 'azure' ? AZ_VOICE : VOICE });
  ui('status', `tts: ${TTS}`);
  S.owed = true; // the opening question is owed
  if (DG_KEY) openFlux(); else ui('status', `no DEEPGRAM_API_KEY in ${envFile}: typed turns only`);
  if (!S.agent) startAgent();
  setInterval(sampleRss, 5000);
  return { ok: true, runFile };
});
ipcMain.on('mic', (_e, pcm) => {
  if (S.dg?.readyState === WebSocket.OPEN) S.dg.send(Buffer.from(pcm));
});
ipcMain.on('configure', (_e, { eotThreshold, eotTimeoutMs, holdMs }) => {
  if (holdMs != null) S.settings.holdMs = holdMs;
  if (eotThreshold != null || eotTimeoutMs != null) {
    if (eotThreshold != null) S.settings.eotThreshold = eotThreshold;
    if (eotTimeoutMs != null) S.settings.eotTimeoutMs = eotTimeoutMs;
    S.dg?.send(JSON.stringify({ type: 'Configure', thresholds: { eot_threshold: S.settings.eotThreshold, eot_timeout_ms: S.settings.eotTimeoutMs } }));
  }
  log('configure', { settings: S.settings });
});
ipcMain.on('mic-settings', (_e, info) => log('mic_settings', info));
ipcMain.on('note', (_e, text) => log('owner_note', { text }));
ipcMain.on('typed', (_e, text) => {
  // typing stands in for a spoken turn (testing without a mic)
  S.lastWordAt = Date.now();
  onEndOfTurn({ transcript: text, trigger: 'typed' }, Date.now());
});

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  win = new BrowserWindow({
    width: 1500,
    height: 900,
    title: 'PROTOTYPE: Riffbook voice loop spike',
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.loadFile(join(here, 'index.html'));
  if (process.env.RIFF_SMOKE) smoke();
});
app.on('window-all-closed', () => {
  S.dg?.send(JSON.stringify({ type: 'CloseStream' }));
  S.agent?.close?.();
  app.quit();
});

// RIFF_SMOKE=1: headless check of the agent half (no mic, no voice). Starts,
// waits for the first ask, answers it by typing, waits for the next ask, quits.
async function smoke() {
  const wait = (fn, ms = 180000) => new Promise((res, rej) => { const t0 = Date.now(); const i = setInterval(() => { if (fn()) { clearInterval(i); res(); } else if (Date.now() - t0 > ms) { clearInterval(i); rej(new Error('smoke timeout')); } }, 200); });
  Object.assign(S.settings, { topic: 'A tiny app that reminds me to water my plants.', model: process.env.RIFF_MODEL || 'sonnet' });
  S.owed = true;
  startAgent();
  try {
    await wait(() => S.queue.length >= 1);
    console.log('SMOKE first ask', JSON.stringify(S.queue[0]));
    await new Promise((r) => setTimeout(r, 8000));
    S.lastWordAt = Date.now();
    onEndOfTurn({ transcript: 'Yes, go with that. What do you think, should it be a phone app?', trigger: 'typed' }, Date.now());
    await wait(() => metric(S.turn).replyToolAt || metric(S.turn).directTimedOut);
    console.log('SMOKE direct', JSON.stringify(metric(S.turn)));
    await new Promise((r) => setTimeout(r, 15000));
    console.log('SMOKE queue', JSON.stringify(S.queue.map((q) => [q.id, q.status, q.resolved, q.words, q.spoken])));
  } catch (e) { console.log('SMOKE FAIL', e.message); }
  console.log('SMOKE log', runFile);
  app.quit();
}
