# 0047: Ersa is ordinary use of the vendor's unmodified CLI by the person signed in to it

- Status: accepted
- Date: 2026-12-04
- Related briefs: PRD-ERSA, FLOW-SIGN-IN, PROTO-CLAUDE-CODE-STREAM

## Context

ADR 0014 holds the owner's reading of Anthropic's terms from October: their advice that Agent SDK developers use API keys concerns headless deployments, and Ersa is a different front end on ordinary use of Claude Code. ADR 0004 said the usage the CLI reports would show in the first week whether this path is metered like interactive use. Nobody measured it.

What the vendor's pages say, read on 2026-12-03:

- The legal and compliance page (https://code.claude.com/docs/en/legal-and-compliance, undated): a subscription sign-in is for ordinary use of Claude Code and Anthropic's own apps; developers building products, the Agent SDK included, should use API keys; third-party developers may not offer the Claude.ai login inside their own applications or route requests through plan credentials on behalf of their users; an end user may sign in to the unmodified Claude Code binary with their own subscription, including where a platform hosts Claude Code. It says nothing on usage pools or print mode.
- The help page on the Agent SDK and plans (https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan, dated 2026-10-30): an update of 2026-06-15 paused a previously announced change to Agent SDK usage, and for now the Agent SDK, `claude -p` and third-party apps draw on the plan's subscription limits. An update of 2026-10-07 adds monthly API credits to larger plans, used only when the SDK or `claude -p` runs with an API key. The page does not say what the paused change would have done or promise notice before a future one; secondary reports, not the vendor, date its announcement to May 2026.

Ersa starts the unmodified CLI in print mode with the person's own sign-in, and since ADR 0040 starts the CLI's own sign-in from inside Ersa without taking part in it.

The owner's reading, 2026-12-04: "Our usage is fine, it works the same way VS Code does. The change was specifically to prevent teams using one Claude AI account for services... for example if we ran Docket on a server using my personal Claude account that everyone could connect to, that would be problematic. For those sorts of uses, they want you to use API billing. We'd only hit this if we were trying to get our own OAUTH keys, etc and reuse them, I think."

## Options considered

1. **Leave ADR 0014's reading as the only record.** Nothing changes, but the line the terms now draw explicitly is written nowhere.
2. **Record that Ersa is ordinary use, and the use it does not build.** Ersa keeps to what the terms permit by name, as the vendor's own VS Code extension does.
3. **Have Ersa sign sessions in with an API key.** Contradicts PRD-ERSA-R01 and ADR 0004, and moves every person onto API billing whether or not their plan covers the use.

## Decision

Option 2 (owner's decision, 2026-12-04).

- For a vendor's backend, Ersa runs only the vendor's unmodified CLI, signed in as the person who uses it, on that person's machine or host. It never offers a login of its own, never obtains or reuses a credential of its own, and never routes one person's use through another's sign-in.
- Signing in from inside Ersa is the person signing in to the CLI: Ersa only starts the CLI's own sign-in (ADR 0040).
- A service that many people reach through one person's subscription, such as a shared review service run on a server under one person's account, is the use the terms forbid. Ersa does not build it; such a service signs in with an API key under its own decision.
- A statement here about what the vendor's terms say keeps its source and the date it was read.

## Consequences

- PRD-ERSA-R01 and ADR 0040 stand, and stay on the line the terms draw between a third party's login and a person signing in to the unmodified CLI.
- Which limits an Ersa session draws on is still unmeasured; by the vendor's help page of 2026-10-30 it is the plan's subscription limits, as for its other print-mode and SDK use.
- Revisit if the vendor's terms name front ends like Ersa, if the paused change resumes, or if Ersa comes to run a session where no person is signed in, which ADR 0014 already calls the headless case.
