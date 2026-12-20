# 0058: A harness rule ships with proof that it changes behavior

- Status: accepted
- Date: 2026-12-16
- Related briefs: none

## Context

The lessons pass already called a change learning only when a session would now act differently, but nothing asked anyone to show it, and no other pull request was held to it. #993 reworded rules it was asked to trim, and passed two reviews. The owner: "That way we actually eventually (should) trend towards a neutral point instead of just oscillating back and forth on words?", "How do you *know* it changes something?", and "I think we should require proof for harness changes that they will alter behavior... otherwise, we're just guessing?"

## Options considered

1. **Judgment, as now.** Free. #993's author believed its wording worked; most of it did nothing, and one sentence added in review brought back the stop it was meant to remove.
2. **Watch the next sessions after the merge.** Real behavior, but each request differs, so a change in outcome says little about the rule.
3. **Replay the moment that prompted the change under both texts.** Minutes and a few agents. It shows what a session says it would do, not what it does.

## Decision

Option 3 for every rule added or reworded; `docs/agents/harness-lessons.md` (Prove a change) says how. Removing or moving a rule needs no replay, so the harness gets shorter more easily than it gets longer.

The rule is stated in `CLAUDE.md`. From the `writing-for-agents` skill alone, replays on 2026-12-20 found it every time, and three of five kept their unproven rewordings because the owner had asked for a trim. With it in `CLAUDE.md`, none of six did.

## Consequences

A harness pull request costs a replay. A rule whose case can't be replayed waits under Seen once until it happens again. Revisit if replays pass and real sessions still stop: the next step is a real session in a scratch checkout, on the owner's word.
