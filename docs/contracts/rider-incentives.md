# Per-parcel rider incentives contract

Owner: R6 / T2. The admin pages (`web/src/app/admin/rider-pay`, `web/src/components/rider-pay/`), the warehouse pages (`web/src/app/warehouse/rider-pay`,
`hub-incentive-rates.tsx`), the rider app (Work screen "Earnings": `rider-app/lib/screens/earnings_card.dart`, `services/earnings_store.dart`) and the
smoke (`api/test/rider-incentives-smoke.cjs`) code against this file. Same conventions as the other contracts: Socket.IO events on the one authenticated
socket, ack `{ ok: true, data }` or `{ ok: false, error }`, stable English error texts (French in `common/error-fr-*`, `web/src/lib/api-errors.ts`,
the apps' maps).

Riders keep their salary. The incentive is **on top**, **off by default**, per **parcel** (a box label; a leg with no label counts 1), and paid **outside
the app** (cash, mobile money): finance approves, marks paid with a reference and the rider is told. Automatic pawaPay payouts are a later follow-up.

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
a `paid` line is left alone (money is out) and finance voids it by hand if it must be clawed back. Finance can void any line that is not voided yet. A refund after delivery
does not void by itself (the ledger writes `voided` for open legs only).

## 3. The table `rider_earnings` (migration `1793620000001-RiderIncentives`)

`id`, `riderId`, `hubId` (the warehouse of the task), `traceEventId`, `taskId`, `orderReference`, `kind`, `basis` (`pickup` | `delivery`), `parcels`, `codes` (JSON),
`rateUsd`, `amountUsd`, `status` (`pending` | `approved` | `paid` | `voided`), `periodStart`, `periodEnd` (exclusive), `earnedAt` (ms), `approvedAt/ById`, `paidAt/ById`,
`paidRef`, `voidReason`, `voidedAt/ById`, `createdAt`. Unique (`traceEventId`, `basis`); indexes (`riderId`, `periodStart`), (`periodStart`, `status`), (`hubId`), (`taskId`).
It also adds `hub_ops_settings.ratePickupUsd`, `rateDeliveryUsd` (double NULL). Nothing is back-filled. Down drops both. MySQL and SQLite.

A **period** is named by its Monday: key `2026-11-23` (the UTC date of its start plus 12 hours, so warehouses in different zones share the key).

## 4. The rider: `rider:earnings`

`rider:earnings { period?, cursor?, limit? }` (riders only; `Riders only.` otherwise). **Called with no body, or an empty `{}`**, it is still the deprecated alias of `rider:workStats`
(older apps); the new app always sends at least `limit`.

```
{ enabled, period: { key, start, end }, today, week, periodTotals, lines: [Line], nextCursor }
Totals = { pickups, deliveries, parcels, amountUsd, pendingUsd, approvedUsd, paidUsd, lines }   // voided lines are not counted
Line   = { id, riderId, hubId, orderReference, kind, basis, parcels, rateUsd, amountUsd, status, earnedAt, periodStart, paidAt, paidRef, voidReason }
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
| `riderPay:list` | `{ period?, hubId?, status? }` | `{ period, periods: [key], enabled, rates, riders: [{ riderId, riderName, hubId, hubName, pickups, deliveries, parcels, amountUsd, pendingUsd, approvedUsd, paidUsd, lines, status }], totals, canManage }`; `status` = the one step all the rider's lines are at, or `mixed` |
| `riderPay:list` | `{ riderId, period?, status?, cursor?, limit? }` | `{ period, rider, lines: [Line + riderName], nextCursor, canManage }` |
| `riderPay:approve` | `{ ids }` or `{ period, riderId?, hubId? }` | `{ updated, amountUsd, parcels }`: `pending` becomes `approved` |
| `riderPay:markPaid` | `{ ids \| period [+ riderId, hubId], reference }` (2-80 characters) | `{ updated, amountUsd, parcels, reference }`: **approved** lines become `paid`; each rider gets one notice with their own total |
| `riderPay:void` | `{ id \| ids, reason }` (3-200 characters) | `{ updated, ... }`: any line that is not voided; the amount is kept |
| `riderPay:export` | `{ period?, riderId?, hubId?, status?, locale? }` | `{ filename: 'rider-pay-<key>.csv', csv, rows, truncated }`: UTF-8 with BOM, CRLF, at most 20 000 lines, headings and statuses in the language of `locale` or of the caller |
| `riderPay:hubRates` | - | `{ platform: { pickupUsd, deliveryUsd }, canManage, hubs: [{ hubId, name, city, ratePickupUsd, rateDeliveryUsd }] }` |
| `riderPay:setHubRate` | `{ hubId, ratePickupUsd?, rateDeliveryUsd? }` (`null` clears) | the same as `hubRates`; finance only |

Pushes to `admin` / `admin_finance`: `riderPay:updated { reason }`. Errors: `Choose at least one line.`, `Choose at most 2000 lines at a time.`, `Choose the lines or a period.`,
`There are no pending lines to approve.`, `Only approved lines can be marked paid. Approve them first.`, `Those lines cannot be voided.`, `Choose a valid pay period.`, `Rider not found.`.
A bulk action by `period` is every line of that period in the right step (optionally one rider or one warehouse); lines in another step are left alone.

**Audit** (`audit_logs`, entity `rider_earning`, French `detailFr` filled): `rider.pay.approved` (`4 line(s) · $3.00`), `rider.pay.paid` (`4 line(s) · $3.00 · ref MP-778`),
`rider.earning.voided` (`KOM-12 · reason`, by `system` when a reversed leg voided it), and `hub.settings.updated` for a rate change of a warehouse.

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

## 8. Not done here

Automatic payouts (pawaPay), tax lines, a rider's own CSV, a minimum-payout threshold, and a demo seed with a week of lines (the plan puts it after T2 and T3).
