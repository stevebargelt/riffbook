# Interview

A typed (or spoken) turn starts the Interviewer, a real Claude Job running the Playbook's first Skill (`grilling`). Its questions are said aloud, added to the transcript and listed in the Questions tab. The Conductor beside it switches or pins the Interviewer on plain-words overrides and answers "How's it going?".

## Sub-features

- `first-question` a first turn yields a question in the transcript and the Questions tab, with its tag, recommendation and long form.
- `pin` "stay in grilling" adds "Pin the Interviewer: grilling" to Decisions.
- `switch` "you can switch again, let's map this out with wayfinder" adds the switch to Decisions, announces it, and the Activity tab shows grilling stopped and wayfinder running.
- `status` "How's it going?" answers with what the Interviewer and background Jobs are doing.

## How to get to it (user POV)

- In a Session, type in the box at the foot of the Interview pane and press Enter (or click **Send**).
- Speak the same words with the mic on (see voice-settings.md for keys).

## Driving it with riff.mjs

Preconditions:

- Baseline; `doctor` shows the Claude login ok. A new Session on Riffbook is open; `#voice-mute` clicked.

- **First turn.** `$R type '#turn-text' 'A tiny app that reminds me to water my plants'`, `$R key Enter`, `$R wait '#transcript' --text 'water my plants'`, shot.
- **First question.** `$R wait '#asked li, #queued li' --timeout 90000`; `$R text '#questions'` shows a tag (`blocking`, `useful`, `nice-to-know`), `Recommended:` and the long form; `$R text '#transcript'` ends with the same question. Shot.
- **Pin.** Send `stay in grilling`; `$R click '#tab-decisions'`, `$R wait '#decision-list' --text 'Pin the Interviewer: grilling' --timeout 90000`.
- **Switch.** Send `you can switch again, let's map this out with wayfinder`; Decisions adds `Release the pin on grilling` and `Interviewer: wayfinder` (or the one line `Interviewer: wayfinder (pin on grilling released)`), so `$R wait '#decision-list' --text wayfinder --timeout 90000`; `$R click '#tab-activity'`, `$R wait '#job-list' --text wayfinder --timeout 90000`.
- **Status.** Send `How's it going?`; `$R wait '#transcript' --text 'wayfinder is interviewing you' --timeout 90000`.
- **Proof.** Shots per step; the Session record's `transcript`, `decisions` and `jobs` match what the window shows.

## Gotchas

- Jobs run on the owner's real `claude` login and cost real usage; keep journeys short.
- The question's wording is the model's; assert structure (a tag, `Recommended:`), not exact text.
- Every sub-feature was proven 2026-12-20 at commit 424b603 on the Linux agent runner (about 20 s to the first question).
- The status line reads `wayfinder is interviewing you.` then `Nothing is running in the background.` or what is running; it reads `, pinned.` while a pin holds.
