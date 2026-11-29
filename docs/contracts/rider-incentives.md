# Per-parcel rider incentives contract

Owner: R6 / T2. The admin pages (`web/src/app/admin/rider-pay`, `web/src/components/rider-pay/`), the warehouse pages (`web/src/app/warehouse/rider-pay`,
`hub-incentive-rates.tsx`), the rider app (Work screen "Earnings": `rider-app/lib/screens/earnings_card.dart`, `services/earnings_store.dart`) and the
smoke (`api/test/rider-incentives-smoke.cjs`) code against this file. Same conventions as the other contracts: Socket.IO events on the one authenticated
socket, ack `{ ok: true, data }` or `{ ok: false, error }`, stable English error texts (French in `common/error-fr-*`, `web/src/lib/api-errors.ts`,
the apps' maps).

Riders keep their salary. The incentive is **on top**, **off by default**, per **parcel** (a box label; a leg with no label counts 1). Finance approves, then pays
either **by hand** (cash, a transfer made outside the app: "mark paid" with a reference) or **by mobile money through pawaPay** (R7 / F3, sections 9 and 10: one click per rider, the
rider's own payout number); the rider is told either way. A delivery that is reversed takes its credit back (section 10). There is no automatic schedule: finance clicks.

## 1. Settings

| Key | Public | Writable by | Meaning |
|---|---|---|---|
| `riderIncentivesEnabled` | **yes** (apps follow it live through `settings:updated`) | `settings:set` (`admin`, `admin_finance`, `admin_operations`: the `config` group) | `'true'` / `'false'`, default `'false'`: nothing is credited while it is off |
| `riderRatePickupUsd` | no (staff views only) | same | USD per parcel brought to a warehouse, 0 to 100, at most two decimals, default 0 |
| `riderRateDeliveryUsd` | no | same | USD per parcel handed over, same rules |
| `riderIncentivePeriod` | no | same | `'weekly'` (the only value): Monday 00:00 to the next Monday 00:00 in the warehouse's time zone (`hub_ops_settings.timezone`; UTC for a task with no warehouse) |

Clients: customers, sellers, guests and riders get only the switch (`settings:get`, `settings:updated`); warehouse staff and every admin role read the rates
and the period too (`staffView`); `admin` and the `config` roles read the full set. A rate of 0 credits nothing. A rate change never edits a line already earned.

Errors: `Pickup rate must be a number between 0 and 100.`, `Delivery rate must be ...`, `Pickup rate must have at most two decimals.`,
`Rider incentives switch must be one of: true, false.`, `Pay period must be one of: weekly.`

## 2. Credit rules (`api/src/incentives/incentive-rules.ts`)

A credit is created from a trace row (`delivery_task_events`, docs/contracts/rider-trace.md) by ONE hook: `TraceService.onRecorded(listener)`; `IncentivesService`
registers itself and is called with every row after it is written. It is best effort (a failure is logged, never blocks the transition) and serialised.

| Trace row | Earns |
|---|---|
| `scanned_in` of a `pickup` or `return_pickup` leg (the row's `riderId`: the rider who brought it) | a **pickup** credit |
| `delivered` of a `delivery`, `return_to_seller` or `replacement_delivery` leg | a **delivery** credit |
| `delivered` of an `express` leg | **both** a pickup and a delivery credit (one event, two bases) |
| `picked_up`, `in_transit`, `assigned`, `unassigned`, `returned` | nothing (a pickup that is only collected proves nothing: the scan-in does) |
| `failed` | nothing (the retry, a new leg, earns once when it is handed over) |
| `scanned_in` of a `transfer` / `return_transfer`, `delivered` of one | nothing: transfers earn 0 |
| a row with `meta.backfilled` (rebuilt by the T1 migration) or `meta.manual` (an operator closed the leg by hand) or with no rider | nothing |

Only while `riderIncentivesEnabled` is `'true'` and the rate that applies is above 0. **Rate that applies**: the warehouse's own rate of the task's warehouse
(`hub_ops_settings.ratePickupUsd` / `rateDeliveryUsd`, even 0) when set, else the platform rate. Return and replacement legs use the same two rates.

**Parcels counted**: the row's box codes not yet counted. The sibling orders of one label set repeat the same codes on each leg (`meta.sharedBy`): a code is counted
once per **rider + basis + leg kind** among the lines that are not voided, so three sibling deliveries of two boxes earn two parcels, not six. A leg with no codes counts 1.
A line whose boxes were all counted already is not created. Voiding a line frees its codes.

**Idempotency**: `UNIQUE (traceEventId, basis)`; a replayed event, a repeated tap, a second scan-in and concurrent identical events credit once.

**Amount** = parcels x rate, rounded once to cents; `rateUsd` and `amountUsd` are a snapshot and are never edited.

**Void**: a `voided` row of the same task voids its `pending` and `approved` lines (`voidReason` = the row's reason, `voidedById` = `system`, audit `rider.earning.voided`);
a `paid` line is left alone (money is out) when the leg was merely cancelled while open. When a DELIVERED leg is reversed (a `voided` row with `meta.reversal`) the clawback
of section 10 applies: voided while pending / approved, a negative adjustment line once paid. Finance can void any line that is not `voided` or `sending` yet (a line that is
being paid by mobile money is locked until pawaPay answers). A refund after delivery does not void or claw back (section 10).

## 3. The table `rider_earnings` (migration `1793620000001-RiderIncentives`)

`id`, `riderId`, `hubId` (the warehouse of the task), `traceEventId`, `taskId`, `orderReference`, `kind`, `basis` (`pickup` | `delivery`), `parcels`, `codes` (JSON),
`rateUsd`, `amountUsd`, `status` (`pending` | `approved` | `sending` | `paid` | `voided`), `periodStart`, `periodEnd` (exclusive), `earnedAt` (ms), `approvedAt/ById`, `paidAt/ById`,
`paidRef`, `voidReason`, `voidedAt/ById`, `createdAt`. R7 / F3 adds (migration `1793640000001-RiderPayouts`): `payoutId` (the mobile-money payout the line is locked into / was paid by),
`payoutNote` (why the last payout of the line failed), `adjustsId` (an adjustment line: the paid line it claws back), `adjustReason`. Unique (`traceEventId`, `basis`); indexes (`riderId`, `periodStart`), (`periodStart`, `status`), (`hubId`), (`taskId`).
It also adds `hub_ops_settings.ratePickupUsd`, `rateDeliveryUsd` (double NULL). Nothing is back-filled. Down drops both. MySQL and SQLite.

A **period** is named by its Monday: key `2026-11-23` (the UTC date of its start plus 12 hours, so warehouses in different zones share the key).

## 4. The rider: `rider:earnings`

`rider:earnings { period?, cursor?, limit? }` (riders only; `Riders only.` otherwise). **Called with no body, or an empty `{}`**, it is still the deprecated alias of `rider:workStats`
(older apps); the new app always sends at least `limit`.

```
{ enabled, period: { key, start, end }, today, week, periodTotals, lines: [Line], nextCursor }
Totals = { pickups, deliveries, parcels, amountUsd, pendingUsd, approvedUsd, sendingUsd, paidUsd, lines }   // voided lines are not counted; adjustments count negative
Line   = { id, riderId, hubId, orderReference, kind, basis, parcels, rateUsd, amountUsd, status, earnedAt, periodStart, paidAt, paidRef, voidReason,
           adjustsId, adjustReason, payoutId, payoutNote }     // F3 additions; an adjustment line has adjustsId set and a NEGATIVE amountUsd and parcels
```

`today` is the local day of the rider's warehouse, `week` the current pay week, `periodTotals` the totals of `period` (default: the current one; `period` may be a key or any date in it).
`lines` are the lines of `period`, newest first, `limit` 1-200 (default 50), pass `nextCursor` back as `cursor`. The totals are returned (with `enabled: false`) even while incentives are off.

Pushes to the rider: `earnings:updated { reason }` (`credited`, `approved`, `paid`, `voided`: read again) and, when lines are paid, one notification per rider
(type `earnings`, opens the Work tab / `/rider/work`): `Incentive paid` / `$12.50 for 25 parcels was paid. Reference MP-123.` (French: `Prime payée` / `Versement de 12,50 $ pour 25 colis. Référence MP-123.`).

`rider:workStats` keeps every field and adds `pickups`, `deliveries`, `parcels` (boxes brought to a warehouse / handed over / both, from the ledger, whether or not incentives are on).

## 5. Finance: `riderPay:*`

Who: `admin` and `admin_finance` do everything. A **warehouse manager** (`warehouse_staff`, tier `manager`) reads (`list`, `export`, `hubRates`) their own warehouse only (a `hubId` they send is ignored).
Everyone else, every other admin role included, is refused with `Only finance admins and warehouse managers can see rider pay.`; a manager who writes gets
`Only finance admins can approve, pay or void rider pay.`

| Event | Body | Answer |
|---|---|---|
| `riderPay:list` | `{ period?, hubId?, status? }` | `{ period, periods: [key], enabled, rates, riders: [{ riderId, riderName, hubId, hubName, pickups, deliveries, parcels, amountUsd, pendingUsd, approvedUsd, paidUsd, lines, status }], totals, canManage }`; `status` = the one step all the rider's lines are at, or `mixed`. F3 adds to each rider `hasPayoutAccount`, `payoutPhoneMasked`, `payoutOperator`, `payoutOperatorLabel`, `lastPayout`, and to the answer `mobileMoney: { connected, reason }` (the number is never in this list in full, for finance or a manager) |
| `riderPay:list` | `{ riderId, period?, status?, cursor?, limit? }` | `{ period, rider, lines: [Line + riderName], nextCursor, canManage }` |
| `riderPay:approve` | `{ ids }` or `{ period, riderId?, hubId? }` | `{ updated, amountUsd, parcels }`: `pending` becomes `approved` |
| `riderPay:markPaid` | `{ ids \| period [+ riderId, hubId], reference }` (2-80 characters) | `{ updated, amountUsd, parcels, reference }`: **approved** lines become `paid`; each rider gets one notice with their own total |
| `riderPay:void` | `{ id \| ids, reason }` (3-200 characters) | `{ updated, ... }`: any line that is not voided; the amount is kept |
| `riderPay:export` | `{ period?, riderId?, hubId?, status?, locale? }` | `{ filename: 'rider-pay-<key>.csv', csv, rows, truncated }`: UTF-8 with BOM, CRLF, at most 20 000 lines, headings and statuses in the language of `locale` or of the caller |
| `riderPay:payMobileMoney` | `{ riderId, periodStart? }` | the payout (section 9): `{ id, reference, riderId, amountUsd, lineCount, phoneMasked, provider, operatorLabel, status, failureReason, receiptRef, createdAt, paidAt }`; finance only |
| `riderPay:payouts` | `{ riderId?, status?, cursor?, limit? }` | `{ payouts: [payout + riderName], nextCursor, connected }`, newest first; finance only |
| `riderPay:payoutAccount` | `{ riderId }` | a rider's payout number IN FULL, to edit it (section 9); finance only |
| `riderPay:setPayoutAccount` | `{ riderId, phone, operator? }` | the same view after saving (an empty `phone` removes the number); finance only |
| `riderPay:hubRates` | - | `{ platform: { pickupUsd, deliveryUsd }, canManage, hubs: [{ hubId, name, city, ratePickupUsd, rateDeliveryUsd }] }` |
| `riderPay:setHubRate` | `{ hubId, ratePickupUsd?, rateDeliveryUsd? }` (`null` clears) | the same as `hubRates`; finance only |

Pushes to `admin` / `admin_finance`: `riderPay:updated { reason }` (reasons now include `sending`, `paid`, `failed`, `adjusted`, `account`). Errors: `Choose at least one line.`, `Choose at most 2000 lines at a time.`, `Choose the lines or a period.`,
`There are no pending lines to approve.`, `Only approved lines can be marked paid. Approve them first.`, `Those lines cannot be voided.`, `Choose a valid pay period.`, `Rider not found.`, and for the payout events the texts of section 9. `riderPay:markPaid`, `approve` and `void` never touch a `sending` line (`Those lines are being paid by mobile money. Wait for the result.`).
A bulk action by `period` is every line of that period in the right step (optionally one rider or one warehouse); lines in another step are left alone.

**Audit** (`audit_logs`, entity `rider_earning`, French `detailFr` filled): `rider.pay.approved` (`4 line(s) · $3.00`), `rider.pay.paid` (`4 line(s) · $3.00 · ref MP-778`),
`rider.earning.voided` (`KOM-12 · reason`, by `system` when a reversed leg voided it), `hub.settings.updated` for a rate change of a warehouse, and (F3) `rider.pay.mobile_money` (`RP-123456789 · 4 line(s) · $3.00`), `rider.pay.failed`, `rider.earning.adjusted`, `rider.payout_account.updated` (entity `user`, the number masked).

## 6. Warehouse rates

`hubSettings:get` carries `ratePickupUsd` and `rateDeliveryUsd` (read by the warehouse team and the admins; `null` = the platform rate). They are in `EDITABLE_HUB_OPS` and validated like the platform
rates, but **only `admin` and `admin_finance` may change them** (`Only finance admins can change the rider incentive rates of a warehouse.` for a manager or `admin_operations`,
unless the value is unchanged: a form that sends the stored rates back along with its own fields is not a change); a finance admin may change nothing else. Finance
reaches it through `riderPay:setHubRate` (the Settings card and the Rider pay page); the change is audited and pushed as `hubSettings:updated`.

## 7. Clients

- Web: admin `/admin/rider-pay` (Finance menu: `admin`, `admin_finance`; `canAdminAccess`): period picker, status filter, per rider pickups, deliveries, parcels, amount, status,
  approve / mark paid (with the reference) / void (with a reason), CSV; the "Rider incentives" card (switch, two rates, warehouse rates) is also on Settings. Warehouse `/warehouse/rider-pay`
  (managers, read-only) and the read-only rates on the warehouse Settings page. EN + FR.
- Rider app: Work screen "Earnings" (today, this week, to be paid against paid, the lines with their status and reference, "Show more"), hidden while
  `riderIncentivesEnabled` is false, live through `settings:updated`; it reads `rider:earnings` and again on `earnings:updated`. The rates never reach the app. EN + FR.
  F3: a line shows "Sending…" while `sending`, "Paid by mobile money" when its `paidRef` came from a payout (`payoutId` set), and "Adjustment" (with the reason) when `adjustsId` is set;
  Profile has "Payout number" (view / edit, validated, snackbar feedback; `rider:payoutAccount:get|set`).
- Web F3: `/admin/rider-pay` has the payout-number column (masked; finance edits it in a dialog that reads the full number), "Pay by mobile money" per rider with a confirmation
  (amount, masked number, lines), the payout status and history, and the adjustment lines (a "Adjustment" tag, negative amounts). The button is disabled with the `mobileMoney.reason` text
  while pawaPay is not connected. `/warehouse/rider-pay` stays read-only and shows line statuses only (no payout number, no payout history).

## 8. Not done here

An automatic payout schedule (finance clicks, by design), tax lines, a rider's own CSV, a minimum-payout threshold, and a demo seed with a week of lines (the plan puts it after T2 and T3).

## 9. Payouts by mobile money (R7 / F3)

**The payout number.** `users.payoutPhone` (E.164, DRC only: `+243` and nine digits, the first of them 8 or 9; encrypted at rest), `payoutOperator` (a pawaPay provider code:
`AIRTEL_COD`, `ORANGE_COD`, `VODACOM_MPESA_COD`, `AFRICELL_COD`), `payoutUpdatedAt`. The forms people type are accepted (`0812345678`, `+243 81 234 5678`, `243812345678`, `00243...`) and
stored as E.164. **The network is predicted by pawaPay when it is connected** (`predict-provider`; the chosen one is only the fallback when pawaPay does not answer); when it is not connected
the rider or finance must choose it (`guessOperator` gives the screens a prefix-based first suggestion). Errors: `Enter a valid DRC mobile number, like +243 81 234 5678.`,
`Choose the mobile-money network of this number.`, `Choose a valid mobile-money network.`, `pawaPay could not tell the network of this number. Check the number.`.

| Event | Who | Body | Answer |
|---|---|---|---|
| `rider:payoutAccount:get` | the rider | - | `{ phone, phoneFormatted, phoneMasked, operator, operatorLabel, updatedAt, predicts, operators: [{ code, label }] }` (their own number, in full) |
| `rider:payoutAccount:set` | the rider | `{ phone, operator? }` (an empty `phone` removes it) | the same view |
| `riderPay:payoutAccount` / `riderPay:setPayoutAccount` | `admin`, `admin_finance` | `{ riderId }` / `{ riderId, phone, operator? }` | the same view |

Every change is audited (`rider.payout_account.updated`, the number masked as `+243 81 ••• ••78`) and the rider gets the notice `Payout number changed` (EN/FR; "Finance changed your payout
number. It is now ..." when finance did it) plus `payoutAccount:updated` live; finance's page refreshes (`riderPay:updated { reason: 'account' }`). Saving the same number again changes nothing and tells nobody.
**Masking**: the number is in full only for the rider themself and for finance (`riderPay:payoutAccount`); lists, the payout history, notices, the audit log and everything a warehouse
manager can reach carry `phoneMasked` only. Warehouse staff never get a number or a payout.

**`riderPay:payMobileMoney { riderId, periodStart? }`** (`admin`, `admin_finance`). Takes the rider's `approved` lines (those of the pay period named by `periodStart`, a key or any date in it;
without it every approved line, adjustments included), creates ONE `rider_payouts` row and sends it through the existing pawaPay client (the one the seller payouts use).

`rider_payouts`: `id` (also the pawaPay payout id: a repeated send is a `DUPLICATE_IGNORED`), `riderId`, `reference` (`RP-...`, the clientReferenceId), `amountUsd` (the NET total), `lineIds`, `lineCount`,
`phone` (snapshot, encrypted), `provider`, `providerRef`, `receiptRef` (pawaPay's `providerTransactionId`), `status` (`requested` | `sending` | `paid` | `failed`), `failureReason`, `createdBy`, `paidAt`,
`createdAt`, `updatedAt`.

1. The lines are locked in ONE conditional update `approved -> sending` (`payoutId` set). If any line changed in between, nothing is sent and everything is left as it was
   (`Some of these lines changed while the payout was being made. Refresh and try again.`). So two clicks, a hand "mark paid", an approve and a void can never touch the same line twice.
2. pawaPay answers: ACCEPTED -> payout `sending`; **REJECTED -> payout `failed` at once, lines back to `approved`** with the reason, finance told, the caller gets `pawaPay refused the payout: <reason>`;
   no answer (unreachable) -> stays `sending`, the status check settles it.
3. Settlement, only ever after a status check of pawaPay itself (a forged callback can do nothing): the pawaPay callback (`POST /api/v1/payments/webhook/pawapay`, the same URL as deposits and seller payouts;
   `PaymentsService` hands a payout callback to every owner of payouts) and a job every two minutes (payouts still `sending`; a payout left `requested` by a stopped process is sent again with the same id).
   **COMPLETED** -> lines `paid` with `paidRef` = the receipt (else the reference), `paidById` = the finance admin who clicked; the rider gets the notice `Incentive paid` / `$3.00 was sent to your mobile-money number
   +243 81 ••• ••78. Reference <receipt>.` (FR: `Prime payée`); audit `rider.pay.paid`. **FAILED** -> lines back to `approved`, `payoutNote` = the reason, notice `Rider payout failed` to finance (opens `/admin/rider-pay`),
   audit `rider.pay.failed`; the payout stays `failed` for the history and finance can pay again (a new payout). A late COMPLETED for a payout we already failed moves nothing.
4. A delivery reversed while a line is `sending` writes its adjustment (section 10); if the payout then fails, the line and its adjustment cancel out (both voided).

Not connected (`MM_PROVIDER` is not `pawapay` or no token): the action is refused with `pawaPay is not connected. Pay by hand and mark the lines paid.` (FR in the catalogue), `riderPay:list` carries
`mobileMoney: { connected: false, reason: <that text> }` and the web button is disabled with it. "Mark paid" by hand always works. Other errors: `This rider has no payout number. Add one here, or ask the rider to set it in the app.`,
`There are no approved lines to pay for this rider.`, `The approved lines add up to nothing: there is nothing to send. Approve more lines, or mark them paid by hand.`, `Only finance admins can see or change a rider's payout number.`.

## 10. Clawback of a reversed delivery (R7 / F3)

A delivery credit is taken back only when **the delivery itself is reversed**: the customer never got the parcel. Every path that does this writes one `voided` row with `meta.reversal = true` for each delivered customer
leg (`delivery`, `express`, not a replacement / exchange / return leg) of the order, through `LogisticsService.reverseDelivered` (once per leg: replays write nothing), and the incentives hook reads it:

| Credit of that leg | Result |
|---|---|
| `pending` / `approved` | `voided`, `voidReason` = the reason, `voidedById` = `system`, audit `rider.earning.voided`; the rider is told (`Incentive cancelled`) |
| `paid` (or `sending`: the money is on its way) | a NEW **adjustment line**: same rider, hub, task, kind and basis, `parcels` and `amountUsd` NEGATIVE, `rateUsd` of the original, `status` `pending`, the **current** period, `adjustsId` = the original (which stays `paid`), `adjustReason`; audit `rider.earning.adjusted`; the rider is told (`Incentive adjusted`: "$1.50 will be deducted from your next payment") |
| an express leg | both its credits (pickup and delivery), each by the rule of its own step |

An adjustment goes through the same steps (approve, pay, void) and is paid as part of the next payout, which nets it against the new lines (a total of zero or less is not sent: pay by hand or approve more lines).
Clients show it as "Adjustment" with the reason. A repeated decision adds no second adjustment (one per original line).

**Paths that reverse a delivery**: `disputes:decide` with `refund_full`, `refund_partial` or `replacement`, and the legacy `disputes:resolve { refund: true }`, on a dispute whose category is **`not_received`**
(`DisputesService.reverseDelivery`, best effort after the decision is saved). A refused dispute and every other category keep the rider's pay.
**Never a clawback**: refunds for returns, defects (`damaged`, `wrong_item`, `missing`, `other`), cancellations after a real delivery, the order moving `delivered -> returned` by hand, and a refund of an order: the rider did hand the parcel over.
There is no other staff action that reverses a delivered leg today; a finance admin can still void a line by hand (the amount of a `paid` line is then kept, no adjustment is made).
