# ADR format (Ersa)

Ersa's ADRs use the template in `docs/adr/0000-template.md`: one decision per file, numbered sequentially, with a status of `proposed`, `accepted`, `superseded by NNNN` or `rejected`. Record one when a decision would be costly to reverse or a future reader could plausibly choose differently. An accepted record is never edited except its status line; a change of mind is a new record that supersedes it. A statement about what a vendor's product does follows `docs/agents/briefs.md` (Evidence). `node scripts/manifest.mjs` regenerates the index in `docs/adr/README.md`.
