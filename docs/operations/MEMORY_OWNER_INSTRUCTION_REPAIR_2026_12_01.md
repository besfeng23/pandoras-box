# Documented Memory instruction repair

## Delivery envelope

- Goal: repair Pandora Connect's documented instruction save and bounded proposed-record recall.
- Authority: current owner request to fix Pandora Connect, 2026-12-01.
- Gateway source: repository ID `1345495177`, current full name `besfeng23/pandoras-box`, base `ea377cb008e01a8fcff524172ef3b63fb467860d`.
- Memory source: repository ID `1346392092`, `pandora-rvw-314296438-20260820/pandoras-box-memory`, base `87ebd05c8cc764e6005bcba2e28873a09aa43b92`. At intake, deployed Memory application source was `1db837852000ec72e214b75f178740037dfe86e3`; the two later source commits record isolation/grant migration files, which this repair does not apply. The backend release below supersedes that deployed application source.
- Isolated branch: `fix/documented-memory-instructions-20261201` in both repositories.
- Live bindings: gateway Vercel project `prj_Y5rZVcq8xJVzHVt4uvfmg9wPvXMk`; Memory Vercel project `prj_brg3BJDcHfSftHH84NhnFtDJAnDO`; isolated Tokyo Memory project `xyefkykwuppbweabvvmk`.

## Verified incident

The public candidate schema omitted `evidenceKind`, while the runtime required it. The public schema advertised `documented`, but all accepted kinds required tested or later evidence. The failed owner-instruction save was rejected before downstream dispatch, and exact provider readback found no candidate. Database permissions and project grants were already sufficient. Historical Sydney environment values do not select the current isolated Tokyo bridge.

## Change and boundaries

Add `owner_instruction` only for documented instructions with matching user-instruction provenance and reference. Keep pending review, canonical false, current privacy scanning, exact principal/project/namespace grants and immutable idempotency. A missing kind may normalize only for that exact legacy instruction shape; invalid explicit kinds and unverified technical outcomes stay rejected. Expose the kind in the public schema and return a safe structured local validation failure.

Add opt-in proposed retrieval in a separate bounded collection. Proposed records must never enter approved context, approved counts, freshness or conflict precedence. Scope readback to the authenticated principal, namespace, active project, current read/propose grant, and matching pending candidate/review pair. No general SQL surface, database relocation, broad permission change, automatic promotion, or unrelated pending PR is part of this repair.

Accept the authenticated execution-ledger finish receipt only when it matches the exact requested plan and final status, a valid request UUID and completion timestamp, and the normalized submitted duration. Validate terminal-outcome identities when supplied, without synthesizing an outcome absent from the live receipt. A missing or invalid acknowledgment still requires independent durable readback, beginning with ten recent plans; an unreadable or unresolved result remains non-retryable and requires reconciliation. Never repeat the provider mutation to recover a response.

## Backend release and finalization incident

Memory PR #153 merged to `f2be158b5456af5a49d677864b6a3ca86979cafc`. Vercel deployment `dpl_3BwQ6AewGsuNHAVEqdNDmVhFzcg1` is READY with that exact source and the production alias. Tokyo evidence version 4 and search version 3 were read back byte-for-byte against the released source. Evidence insertion also now uses the pinned postgres.js driver's JSON parameter wrapper, preventing double serialization of JSONB into a scalar. No migration or grant change was applied.

The deployed backend created candidate `9e7974e0-de4a-4ff1-94d7-28820cd3bfd1` and review `2a32471d-4542-45a5-b98d-15f70e41570d` for plan `7cb5cb5e-5214-4ac9-b236-00c5d8421dfe`. Both remain pending review, unapproved and noncanonical. The exact deployed proposed-read SELECT returned that pair under the live runtime role in a read-only transaction; the approved canonical query excluded it. This is backend readback proof, not yet a deployed gateway opt-in retrieval claim.

The save and durable plan completion succeeded, but the current gateway discarded the committed finish acknowledgment and required a 500-plan history read. Arguments alone in that result total 6,795,257 bytes, exceeding the 512,000-byte client bound; the first live list took 8.6 seconds at the REST layer, also near the 10-second client deadline. Client logs do not distinguish which guard fired first. The handler then attempted a conflicting failed finalization, which PostgreSQL correctly rejected because the plan was completed. The new receipt regression test uses the real MCP handler and ledger client to prove one provider call, one successful finish, a successful tool response, no unnecessary list, and denied replay.

The backend is deployed and the stored record is verified. This gateway source is prepared locally; publication through the owner-required `Github_supabase` path returned HTTP 403, so gateway deployment and full connector acceptance remain outstanding. Do not retry the successfully completed plan.

## Acceptance and release plan

1. Exercise explicit and legacy documented instructions, rejected proof inflation/invalid kinds, and unchanged verified-outcome evidence requirements.
2. Exercise exact idempotent replay, changed-payload conflict, privacy rejection, and tenant/project/namespace readback isolation.
3. Verify default retrieval excludes proposals and opt-in retrieval cannot improve canonical freshness.
4. Complete required repository checks and substantive independent review; preserve active branch rules and merge exact reviewed source.
5. Release aligned Edge handlers before gateway behavior, and deploy the Memory search route when required. Verify provider source bindings separately from readiness.
6. Execute a new governed save and read back the exact candidate/review IDs. Do not repeat the terminal failed plan.

## Rollback

Gateway previous production deployment: `dpl_G7QWFsjFaD5FiiFX215tgYDXtsWb` at the base above. Memory previous production deployment: `dpl_BMQ4ku2Emq6BpdN4duRBzpns4i9Z`. Preserve the pre-change Edge bundles before release. Roll back handlers and gateway together if contract verification fails; do not delete any candidates that were successfully created.

Implementation, test, merge, deployment and live verification are separate proof stages. Backend deployment and persistence are verified above; the gateway repair is not yet a production-completion claim.
