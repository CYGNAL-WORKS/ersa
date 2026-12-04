# 0047: Ersa is ordinary use of the vendor's unmodified CLI by the person signed in to it, and says so when the vendor meters that use apart

- Status: proposed
- Date: 2026-12-03
- Related briefs: PRD-ERSA, FLOW-SIGN-IN, PROTO-CLAUDE-CODE-STREAM

## Context

ADR 0014 holds the owner's reading of Anthropic's terms from October: their advice that Agent SDK developers use API keys concerns headless deployments, and Ersa is a different front end on ordinary use of Claude Code. ADR 0004 said the usage the CLI reports would show in the first week whether this path is metered like interactive use; it has not been measured.

What the vendor's pages say, read on 2026-12-03:

- The legal and compliance page (https://code.claude.com/docs/en/legal-and-compliance, undated): a subscription sign-in is for ordinary use of Claude Code and Anthropic's own apps; developers building products, the Agent SDK included, should use API keys; third-party developers may not offer the Claude.ai login inside their own applications or route requests through plan credentials on behalf of their users; an end user may sign in to the unmodified Claude Code binary with their own subscription, including where a platform hosts Claude Code. It says nothing on usage pools or print mode.
- The help page on the Agent SDK and plans (https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan, dated 2026-10-30): an update of 2026-06-15 paused a previously announced change to Agent SDK usage, and for now the Agent SDK, `claude -p` and third-party apps draw on the plan's subscription limits. An update of 2026-10-07 adds monthly API credits to larger plans, used only when the SDK or `claude -p` runs with an API key. The page does not say what the paused change would have done or promise notice before a future one; secondary reports, not the vendor, date its announcement to May 2026 and say it would have moved this use to a separate credit billed at API rates.

Ersa starts the unmodified CLI in print mode with the person's own sign-in, and since ADR 0040 starts the CLI's own sign-in from inside Ersa without taking part in it.

## Options considered

1. **Leave ADR 0014's reading as the only record.** Nothing to do now; the next change on the vendor's side finds Ersa with no plan and no measurement.
2. **Stay ordinary use, measure, and say so when the metering changes.** Ersa keeps to what the terms permit by name, measures once which pool a session draws on, and has a stated answer if the paused change resumes.
3. **Have Ersa sign sessions in with an API key.** Contradicts PRD-ERSA-R01 and ADR 0004, and moves every person onto API billing whether or not their plan covers the use.

## Decision

Option 2.

- Ersa runs only the vendor's unmodified CLI, signed in as the person who uses it, on that person's machine or host. It never offers a login of its own, never holds or passes a credential, and never routes one person's use through another's sign-in. Signing in stays the CLI's own flow, which Ersa only starts (ADR 0040).
- Before this record is accepted, the owner measures once, on his own plan, which limits an Ersa session draws on against an interactive session doing comparable work, and the result is recorded here with its date and the CLI version.
- If the vendor meters print-mode or SDK use apart from interactive use, Ersa says so in plain words where it shows a session's cost, and points the person to the CLI's own setting for using an API key, which the CLI holds and Ersa never sees.
- Each planning pass that relies on what these pages say reads them again and records the date.

## Consequences

- PRD-ERSA-R01 and ADR 0040 stand; the line the terms draw between a third party's login and a person signing in to the unmodified CLI is the one Ersa must stay on, and FLOW-SIGN-IN is checked against it.
- A resumed change costs a person money, not Ersa a redesign: Ersa only has to say it and point to the CLI's setting.
- Revisit if the vendor's terms name front ends like Ersa, if the paused change resumes, or if the measurement shows an Ersa session draws on a different pool than interactive use.
