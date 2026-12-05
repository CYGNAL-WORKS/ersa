# 0048: Admission's table is checked in small worlds whose leave-outs are tested, and a daily run of random sequences for a fixed time

- Status: accepted
- Date: 2026-12-04
- Related briefs: ARCH-CORE

## Context

ADR 0037 tests admission's table by applying every input in every reachable state of small worlds, and by seeded random sequences. On 2026-11-16 ARCH-CORE added a scheduled run that explored one world holding every input at once, and the cost of that world is the product of its parts. With sign-ins (2026-11-26) and bringing a session in (2026-11-29) added, the world grew to about 500 million states, and the daily run has not finished since 2026-11-25. In its life it opened three issues (#468, #577, #795), each because the runner ran out of time or memory, and it found no defect. Leaving sign-ins out (the owner's first choice, 2026-12-03) measured 32,457,250 states and 65.8 minutes, and it would grow again with the next input. On seeing those numbers the owner said the combinatorial growth was no good this early and asked for simpler checks.

## Options considered

1. **Keep one exhaustive world, without sign-ins**: 66 minutes today, and it multiplies again with each new part of admission's state.
2. **A larger runner for the whole world**: about 4 hours on 16 cores and 18 GB, paid, and still multiplying.
3. **Flat cost**: each input is explored completely in a small world together with what its rows read. A test checks that two inputs no world holds together read nothing the other changes. A daily run applies random sequences of every input for a fixed time, from new seeds.

## Decision

Option 3, decided by the orchestrator on the owner's stated direction of 2026-12-03. The owner accepts it by merging the pull request that carries it, which changes the scheduled workflow only he merges. ADR 0037 stands: its tests are the small worlds and the random sequences, and this drops the exhaustive world the brief added beside them.

## Consequences

- No longer claimed: that every reachable combination of every input at once was checked. A defect that needs three or more parts of the state, each read by the next, to be under way together is found only by a small world that holds them all, or by chance in the random sequences.
- What is claimed: every input in every reachable state of a small world; every two inputs no world holds together shown not to read each other's changes on every reachable state, apart from the one order in which held commands wait; and every input together, sampled every check and for a fixed time each day.
- Cost grows with the number of parts of the state, not their product: a new part adds a world and a leave-out check against each world that does not hold it.
- Today only sign-ins are checked that way; the other worlds' claims are checked by reading until their ticket adds the tests, which may run daily if they are too slow for every check.
- Revisit if a defect reaches `main` that a world holding all its parts would have found, or if the checks of inputs no world holds together grow past a few minutes.
