# Projects and Sessions

The Project picker lists the apps in `~/code/home/AGENTS.md`; picking one opens its Project home, which lists its Sessions and starts new ones. A breadcrumb leads back.

## Sub-features

- `pick` lists home's apps and opens a Project home.
- `new-session` opens an empty Session window.
- `reopen` lists a Session on its Project home after leaving it, and reopens it with its transcript.
- `crumbs` returns to the Project home and the picker.

## How to get to it (user POV)

- Launch Riffbook; the picker is the first screen.
- Click a Project, then **New Session**, or an existing Session in the list.
- Click `Projects` or the Project's name in the breadcrumb.

## Driving it with riff.mjs

Preconditions:

- Baseline. Riffbook is in home's `AGENTS.md`.

- **Pick.** `$R text '#project-list'` lists each app with its folder. `$R click '#project-list button' --text Riffbook`, `$R wait '#project-screen'`; `$R text '#project-name'` prints `Riffbook` and `$R text '#no-sessions'` shows (fresh userData).
- **New Session.** `$R click '#new-session'`, `$R wait '#session-screen'`. `$R text '#crumbs'` prints `Projects`, `›`, `Riffbook`, `›`, `Session <date>` one per line (each is its own flex item; the date is in the locale's format).
- **Reopen.** Send one turn (see interview.md), then `$R click '#crumbs button' --text Riffbook`, `$R wait '#session-list li'`. The row reads the Session's title (its first turn), then `Session <date>`, then its state (`Talking · Continue`). `$R click '#session-list li button' --text '<your turn>'` and `$R wait '#transcript' --text '<your turn>'`.
- **Proof.** Shots at each screen; the Session record exists as `<run>/user-data/projects/<URI-encoded Project path>/<Session id>.json` (the first Session is `1.json`, unless an earlier Session's prototype worktree folder or `riffbook/<id>` branch has taken that id, which a new Session skips).

## Gotchas

- The picker reads home's `AGENTS.md` live; a Project whose folder is missing is not listed.
- A Session record is written only once something happens in it; an untouched New Session may leave no file.
- Reopening starts a new sitting: confirms waiting in `#send-offs` are gone, and the mic and voice keep the mute state they had when you left (see README's driving conventions).
