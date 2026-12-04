# 0050: A patch or minor dependency bump whose checks pass merges without the owner

- Status: accepted
- Date: 2026-12-04
- Related briefs: ARCH-CORE

## Context

ADR 0015 gates every new package version on its age, known vulnerabilities, source and licence, and has Dependabot propose weekly updates. It does not say who merges them. In practice every bot pull request waited for the owner: Docket labels it for him without a review, and the orchestration procedure called taking a new version his call. Of the 60 merges from 2026-11-27 to 2026-12-04, 6 were dependency bumps (#713 to #718) that merged on his click with nothing for him to judge. An approval given by habit protects nothing the checks don't. The owner chose this boundary on 2026-12-04.

## Options considered

1. **Every bump is the owner's** (today). Safe by default, but the click carries no judgment, and it spends his attention on what a machine already checked.
2. **Patch and minor bumps whose checks pass merge alone; the rest stay his.** The checks of ADR 0015 and CI stand in for the click where a version promises no breaking change.
3. **Every bump whose checks pass merges alone.** A major version can change behavior that no test covers, which is a judgment, not a check.

## Decision

Option 2. A bot's pull request that bumps a dependency's patch or minor version, and whose CI passes (the release-age, vulnerability and source checks included), joins the merge queue without the owner and without a review. A bump stays his when it changes the version's leftmost non-zero part, which is a major version (Cargo and npm read 0.61 to 0.62, and 0.0.3 to 0.0.4, as breaking); when it touches an owner-only path (a GitHub Actions bump changes `.github/`, and any change to `deps-policy.toml`); or when a check fails.

## Consequences

About half the pull requests labeled for the owner stop reaching him. A patch or minor release can still break something the tests miss; a revert is a normal pull request, and the release-age check keeps a bad release's first week out. A transitive package a bump moves is checked for age and vulnerabilities like any other, but not for its own version change. Docket labels every bot pull request for the owner today, so until it tells the kinds apart, the orchestrator queues a passing patch or minor bump itself. Revisit if a patch or minor bump that passed its checks breaks `main`.
