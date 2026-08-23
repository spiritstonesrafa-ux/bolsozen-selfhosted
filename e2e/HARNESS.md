# E2E shared-account contract

Authenticated Playwright tests use one dedicated E2E user and therefore share
the same financial state. Isolation is enforced at two levels:

1. `playwright.config.ts` fixes `workers: 1`, so spec files cannot overlap in a
   normal Playwright invocation.
2. Global setup holds an advisory `flock` until global teardown, so a second
   Playwright process cannot use the account concurrently. The operating system
   releases this lock if the runner exits unexpectedly.

`test.describe.configure({ mode: "serial" })` is still useful for stateful tests
inside a file, but it is not the cross-file isolation mechanism.

## Cleanup ownership

- A spec deletes only concrete row IDs attributed to that spec.
- Immediate operation IDs are preferred. Under the serialized account contract,
  a file-level before/after delta is also attributable, but the resulting IDs
  must be deleted individually.
- Transactions, commitments, card settlements, chat messages, goals, and
  budgets follow the same ownership rule.
- Deletion by description, amount, date, card, payment method, or `user_id`
  alone is prohibited in specs.
- Broad deletion by `user_id` exists only in global setup when
  `E2E_CLEANUP=true`. At that point the process lock is held and no worker has
  started, so it is a controlled suite-boundary reset of the dedicated account.

Set `E2E_BASELINE_SENTINEL=true` to insert a harness-owned historical
transaction before workers start. Global teardown verifies that it survived and
then removes exactly its returned ID.

## Shared-state inventory

The following specs write shared account state and must run under this contract:

- `23b5-auto2-rebase.spec.ts`
- `23b5-auto3-rebase.spec.ts`
- `24d-card-billing.spec.ts`
- `24f-projected-invoice.spec.ts`
- `25e-cash-ux.spec.ts`
- `25f-installment-parser.spec.ts`
- `card-aggregate-query.spec.ts`
- `card-extended-harness.spec.ts`
- `card-location-disambiguation.spec.ts`
- `card-nlp-hardening.spec.ts`
- `card-pending-safety.spec.ts`
- `card-remaining-final.spec.ts`
- `chat-stream.spec.ts`
- `dashboard.spec.ts`
- `false-edit-safety.spec.ts`
- `finance-hardening-10.spec.ts`
- `installment-integrity.spec.ts`
- `merchant-card-disambiguation.spec.ts`
- `notification-preferences.spec.ts`
- `router.spec.ts`
- `salary-installment-followup.spec.ts`
- `zen-full-human.spec.ts`
- `zen-hardening-11-final.spec.ts`
- `zen-nlp-p2-cleanup.spec.ts`
- `zen-nlp-recurrence-article.spec.ts`

Public/header/recovery/foundation checks are read-only. Any new authenticated
spec is `UNKNOWN` until its database behavior is audited; treat it as shared
state by default.

## Historical unsafe patterns

The architecture fix addresses the prior ambiguity in file-level `AFTER -
BEFORE` cleanup found in the card, installment, merchant, salary, full-human,
hardening, and NLP specs. Those deltas are now evaluated while the shared
account is exclusively locked. The former per-spec broad cleanup helper was
removed; dashboard seeders return their actual IDs, and notification preferences
restore or remove only the row IDs they observed.
