# PROTO-COPILOT-SDK: changes

- 2026-12-18: the front matter cites the ADRs in force: ADR 0042 for ADR 0017. No requirement IDs changed.
- 2026-11-25: open question added on telling signed out and starting sign-in (ADR 0040, FLOW-SIGN-IN).
- 2026-11-09: open questions added on running through the transport and on detecting the CLI.
- 2026-11-01: history and listing through the SDK (`list_sessions`, `resume_session`, `Session::get_events`), Copilot CLI sessions only, per ADR 0017; the raw-log open question replaced.
- 2026-10-31: replaces PROTO-COPILOT-RPC; wire protocol delegated to the official SDK per ADR 0009.
