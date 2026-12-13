# Recovery review: deployment 42624937941, attempt 1

The GitHub run stays **failed**. The protected host recorded a capture and
started the rehearsal phase, but retained neither a rehearsal input nor a
rehearsal/restore result, and never created a cutover journal, deployment
receipt, or ready marker. The successful production predecessor is still
38707390820/1. This is not a successful rehearsal or a reusable release backup.

The new evidence class is restricted to that exact repository, attempt,
control commit, and production predecessor. GitHub run/attempt/chronology,
capture pointer, source binding, active manifest, operation inventory,
retained files, healthy runtime, database binding, and absence of owned
temporary resources are checked again by the existing host recovery gate,
including under its cutover lock. No historical database dump is read,
restored, or considered deployable, and normal rehearsal and cutover checks
for the next candidate remain mandatory.

**Separate outstanding check:** while preparing this review, the runtime
configuration hashes for backend and worker did not match the older committed
proof for 42611259530/1. Images, service identities, mounts and database binding
matched. This PR intentionally does not rewrite that historical proof,
normalize unexplained configuration drift, or open a production deployment.
Reconcile that separately from read-only evidence before proceeding.