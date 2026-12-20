# Voice settings

Voice settings, at the foot of the Interview pane, shows where each voice key comes from (the environment, `~/.config/riffbook/.env`, or saved), lets a key with no higher source be saved encrypted, and sets the end-of-turn hold, threshold and keyterms.

## Sub-features

- `source` each label names its key's source; an overridden field and its **Save** are disabled.
- `save` a key saved here lands encrypted in `keys.enc` with mode 600, never as plain text.
- `missing` a missing key's label names both ways to set it, and "or enter it here" (Azure's: "or enter them here") when Riffbook can encrypt; where it cannot (no keyring), the label ends "Riffbook cannot encrypt a key entered here." and every key field and **Save** is disabled.
- `tuning` hold, threshold and keyterms apply on `change` (Enter or leaving the field), not on each keystroke.

## How to get to it (user POV)

- In a Session, click **Voice settings** (`#voice-settings-open`): a pop-out over the foot of the Interview pane (`dialog#voice-settings`); × (`#voice-settings-close`) or Esc closes it.

## Driving it with riff.mjs

Preconditions:

- A Session open. Note what `~/.config/riffbook/.env` sets (`cut -d= -f1 ~/.config/riffbook/.env`, never print values).

- **Open.** `$R click '#voice-settings-open'`; shot. Every field and **Save** sits inside the pane: `$R eval '[...document.querySelectorAll("#voice-settings input, #voice-settings button")].every((e) => e.getBoundingClientRect().right <= 380)'` is `true`.
- **Source.** `$R text '#key-label'` and `$R text '#azure-label'`. With the `.env` set they read `… (from ~/.config/riffbook/.env)` and `$R eval 'document.querySelector("#deepgram-key").disabled'` is `true`.
- **Save.** Only for a key the `.env` and environment do not set, where Riffbook can encrypt (the macOS Keychain; a Linux runner under Xvfb has no keyring, so there `save` is unreachable): type a dummy value into its field, click its form's button, then `ls -l <run>/user-data/keys.enc` starts `-rw-------` and `grep -c <dummy> <run>/user-data/keys.enc` prints `0`.
- **Missing.** Needs no key in the environment or `.env` (a fresh agent runner has neither); `$R text '#key-label'` reads `No Deepgram key: set DEEPGRAM_API_KEY in ~/.config/riffbook/.env or the environment…`, and `#azure-label` names `AZURE_SPEECH_KEY and AZURE_SPEECH_REGION` the same way.
- **Tuning.** `$R type '#keyterms' 'monstera, pothos'`, `$R key Tab`; `$R key Escape` closes the dialog (`$R eval 'document.querySelector("#voice-settings").open'` is `false`); open it again and `#keyterms` still holds the terms.
- **Proof.** Shots of the open panel; the `keys.enc` checks.

## Gotchas

- `~/.config/riffbook/.env` is the owner's real file, shared by every instance. Do not edit it to set up `missing` or `save`; report those as unreachable when it sets the key, with the precondition that failed.
- Never put a real key in a command line or evidence.
