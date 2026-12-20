# Spec and Tickets

When a Session has something spec-like, a Job writes the Spec and the Work pane asks to create it as a GitHub issue; settled Tickets are proposed the same way and filed as sub-issues labelled `ready-for-agent`. Nothing leaves the Mac without a click.

## Sub-features

- `spec-confirm` "Create the Spec issue on GitHub" shows with **Create Spec** and **Not now**.
- `spec-create` **Create Spec** opens the issue in the Project's repo; the Spec tab shows it.
- `ticket-file` **File and release** files a sub-issue and labels it `ready-for-agent`. While a prototype runs whose area takes in the Ticket, the confirm instead reads "…hold it, without ready-for-agent, while the prototype for "<name>" runs" with **File and hold**, and the Ticket is filed without the label (`src/renderer/renderer.ts`, `send-off-head`; not yet driven).
- `not-now` **Not now** drops the confirm and creates nothing.

## How to get to it (user POV)

- Talk a Session far enough for a Spec; the confirm appears in `#send-offs`.

## Driving it with riff.mjs

Preconditions:

- A throwaway Project: a GitHub repo made for this run and listed in home's `AGENTS.md`. Never drive Create or File against Riffbook or another real app; it releases work to the agent runner. Reaching the confirm and **Not now** create nothing, so those two run on any Project, Riffbook included.

- **Reach the confirm.** Answer the Interviewer until `$R wait '#send-offs li' --timeout 180000` shows; `$R text '#send-offs'`; shot. Asking for it helps: "Please write up the map as the Spec now." brought it in about a minute.
- **Not now.** Note the repo's newest issue number (`gh issue list -R <repo> --state all --limit 1 --json number`), `$R click '#send-offs button' --text 'Not now'`, `$R wait '#send-offs li' --gone`; the newest issue number is unchanged, and `#tab-spec` still says the Spec appears once you confirm it.
- **Create.** On the next confirm, `$R click '#send-offs button' --text 'Create Spec'`; `$R click '#tab-spec'`, `$R wait '#spec-title'`; `gh issue list -R <throwaway>` shows it.
- **File and release.** Answer on until a Ticket confirm shows (`$R wait '#send-offs li' --text 'File and release' --timeout 180000`), shot, then `$R click '#send-offs button' --text 'File and release'`; `$R click '#tab-spec'`, `$R wait '#ticket-list li'`; `gh issue list -R <throwaway> --label ready-for-agent` lists the Ticket, and `gh api repos/<throwaway>/issues/<spec>/sub_issues --jq '.[].title'` names it.
- **Proof.** Shots; `gh issue view` output; close the issues after.

## Gotchas

- Reaching the confirm depends on the model; it can take many turns. Report a timeout as a failure with the transcript, never shortcut it with `eval`.
- No throwaway GitHub Project exists by default (the runner's `riffbook-check` has a bare local `origin`, not a GitHub repo); without one `spec-create` and `ticket-file` are unreachable. Say so.
- A confirm lives only in the sitting: leaving the Session (even to its Project home) drops it unconfirmed, and nothing is filed. Stay in the Session from the confirm to the click.
