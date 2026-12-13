# Paired runtime re-attestation for the November 9 refusals

The two reviewed historical refusals share the accepted full predecessor
`38707390820/1` but compare protected Docker inspection hashes from different
observation times. The exact two records are retained unchanged, and both
GitHub attempts remain failed. The cause of the hash difference is not proven.

The older observations are bound to the protected post-success full anchor
and immutable resolved composition. The newer observations must match the
live host exactly and independently agree with the retained Compose service
hashes, the pinned image launch, the effective environment, and the audited
security and network settings. The deployment journal, database binding,
routing, application identities, source certifications, and protected files
must independently match. Verification runs before capture and again under
the cutover lock. Any other predecessor, refusal set, image or field drift is
not covered by this re-attestation.

This is not a successful historical rehearsal, current database snapshot,
or authorization for a cutover. The next exact candidate still needs its own
fresh production backup, isolated restore, rollback and health checks under
the normal release workflow. Do not retry the historical workflows or infer
current recoverability from the historical anchor.
