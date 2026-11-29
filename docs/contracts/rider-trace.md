# Trace ledger and rider position contract

Owner: R6 / T1. The warehouse and admin pages (`web/src/components/warehouse/trace-timeline.tsx`, `rider-trace-card.tsx`), the
rider app (Work screen history, `rider-app/lib/services/trace_store.dart`, `position_beacon.dart`) and the workstreams that
build on the ledger (T2 incentives, T3 return-trip pickups) code against this file. Same conventions as the other contracts:
Socket.IO events on the one authenticated socket, ack `{ ok: true, data }` or `{ ok: false, error }`, stable English error texts.

## 1. The ledger: `delivery_task_events`

One append-only row per status change of a delivery task. Never edited, never deleted. Written by ONE writer,
`TraceService.record(...)` (`api/src/trace/trace.service.ts`), which is best effort: it never throws, so a failed write can never
block a transition (the task row stays the truth). A hand-over between riders goes through `TraceService.handover(...)`.

| Column | Meaning |
|---|---|
| `id`, `taskId`, `orderId`, `orderReference` | the leg and its order |
| `kind` | the task's kind (`pickup`, `transfer`, `delivery`, `express`, `return_*`, `replacement_delivery`) |
| `type` | see 1.1 |
| `riderId` | the rider the row is about (the rider who lost the leg on `unassigned`); null = nobody held it |
| `actorId`, `actorRole` | who did it: a user id and role, or `system:auto-assign` / `system` (jobs, refunds); null actor for backfilled rows |
| `hubId` | the warehouse that manages the task |
| `lat`, `lng` | where the rider was: their last known position when it is at most 30 minutes old (rider-side types only) |
| `parcelCount`, `parcelIds` | the leg's box labels (count and JSON list of codes); `parcelCount` is 1 when the leg carries none |
| `reason` | the failure / void reason (what the rider typed, or the server's sentence: `Order cancelled`, `Refunded`, ...) |
| `meta` | JSON: `backfilled`, `approximate`, `nextRiderId` (on `unassigned`), `previousRiderId` (on `assigned` after a take-over), `manual` (an operator closed it), `sharedBy` |
| `at` | millisecond precision (an `unassigned` and the `assigned` after it are 1 ms apart) |

Indexes: `(taskId)`, `(riderId, at)`, `(orderId)`, `(hubId, at)`.

### 1.1 Event types (`TraceEventType`)

`assigned`, `unassigned`, `picked_up`, `in_transit`, `delivered`, `failed`, `scanned_in`, `voided`, `returned`.

| Type | Written by |
|---|---|
| `assigned` | `LogisticsService.giveTo` (desk assign, batch, auto-assign, sibling legs), `RunsService.attach` / `assign` (a leg given a driver by a run) |
| `unassigned` | the rider who loses a leg: reassignment (`giveTo`), a parcel removed from / moved out of a run. `meta.nextRiderId` names who got it |
| `picked_up` | `DeliveryService.updateStatus` (rider), `LogisticsService.scanOut` (staff hand it over), `RunsService.dispatch` |
| `in_transit` | `DeliveryService.updateStatus`, `RunsService.markInTransit` (each parcel of a run that moved now) |
| `delivered` | `DeliveryService.updateStatus` on a leg that ends with the rider (delivery, express, return to seller, replacement); `OrdersService.updateStatus` closing legs by hand (`meta.manual`) |
| `scanned_in` | `LogisticsService.onScanIn` (also each parcel of `RunsService.receive`): a leg that ends at a warehouse is finished by staff. `riderId` is the rider who brought it, `actorId` the staff member. A hand-closed warehouse leg is also `scanned_in` (`meta.manual`) |
| `failed` | `DeliveryService.updateStatus` (a rider's failed attempt; `reason` is theirs) |
| `voided` | `voidOrderTasks` (`Order cancelled`), `onSellerCancelled` (`Seller cancelled`), a refund (`Refunded`), `RunsService.close` for a parcel that never arrived (`Parcel missing from run TR-0042.`), and (R7 / F3) a DELIVERED customer leg whose delivery was reversed (`LogisticsService.reverseDelivered`: reason `Delivery not received (dispute DSP-1234)`, `meta.reversal = true`, the task keeps its `delivered` status): the rider incentives take the credit back (rider-incentives.md section 10) |
| `returned` | `LogisticsService.returnToSeller` (`Returned to seller`) |

Not recorded (not a transition): making a task, re-opening a failed leg as a new attempt (the new task starts with an empty trace),
and the pre-collected `pickup` leg an express failure creates (the express leg already has the `picked_up` row).

Exactly one row per transition: a repeated tap, a lost race, a refused move, assigning the same rider again, and a `markInTransit`
on a parcel that is already on the road write nothing.

### 1.2 Parcels

`parcelIds` are the live (not voided) labels the leg carries, by the same rule as the scan checklist (`cargoMatches`). The orders
of one label set (same seller, customer, day, address) share the same boxes, and each order has its own leg, so **several legs
carry the same codes**. Such rows have `meta.sharedBy = <number of orders in the set>`. A total over rows (T2 per-parcel
incentives) must count each code once per rider and basis, e.g. dedupe by `(riderId, type, code)`, not sum `parcelCount`.

### 1.3 Backfill

The migration `1793610000001-DeliveryTaskEvents` rebuilds history from the task timestamps. Every such row has
`meta.backfilled = true`, no actor and no position:

- `assigned` for a task that has a rider (time: its creation when it moved on, its last update while it still waits; `meta.approximate`),
- `picked_up` from `pickedUpAt`,
- `scanned_in` (warehouse-bound kinds) or `delivered` from `deliveredAt` / `receivedAt`,
- `failed` / `voided` / `returned` from the last update and `failureReason`.

`parcelCount` is the number of distinct boxes scanned on the task, 1 when none.

## 2. Rider position

`users.lastLat`, `users.lastLng` (float), `users.lastPositionAt` (datetime), null until a rider shares one. Written by:

- `delivery:location { taskId, lat, lng }` (an open task; unchanged behaviour: `delivery_tasks.lat/lng` and the live pushes), which
  also stores the rider's own position, no shift needed;
- `rider:position { lat, lng }` (new): works with no task open, for a rider who is **on shift** (not off, not on a break).

Writes are throttled: a new position is stored when at least **15 seconds** passed since the stored one, or the rider moved at
least **30 metres**; the first one always. `rider:position` answers `{ ok: true, data: { recorded: true } }` or
`{ recorded: false, reason }` with `reason` one of `throttled`, `off_shift`, `break`, `invalid`, `not_rider`: a refused report is not
an error. Other roles get `Riders only.`.

Staff read it as `lastLat`, `lastLng`, `lastPositionAt` on the rows of `warehouse:riders` and `logistics:riders` (the assign
modal's list); `me:get` does not carry it.

Exported for T2 / T3: `PositionService` (`api/src/trace/position.service.ts`), `shouldStore`, `freshPosition`, `validPosition`,
`POSITION_MIN_SECONDS`, `POSITION_MIN_METERS`, `POSITION_FRESH_MINUTES` (`api/src/trace/position.ts`).

## 3. Reading

### `trace:list` (desk admins `admin`, `admin_operations`; warehouse staff)

Body: exactly one of `taskId`, `orderId`, or `riderId` + `from` + `to` (ISO or `YYYY-MM-DD`; a bare `to` is inclusive); optional
`cursor`, `limit` (1-200, default 50), `types` (list of event types), `order` (`asc` / `desc`).
Answer: `{ items: TraceItem[], nextCursor: string | null }`. Pass `nextCursor` back as `cursor`. A task or an order reads oldest
first (a timeline), a rider newest first. `TraceItem` = the row with names resolved: `riderName`, `actorName`, `nextRiderId`,
`nextRiderName`, `parcelIds` as an array, `backfilled` as a boolean.

Scope: desk admins read everything. Warehouse staff read a task their warehouse manages, sends or receives (`touchesHub`), and the
legs of an order that touch their warehouse (the rest of the order is hidden: an empty list). A rider over a period needs a
supervisor or manager (`oversee`) of **that rider's warehouse**, or a desk admin; an operator is refused.

Errors: `Choose a task, an order or a rider.`, `Choose a period.`, `Delivery task not found.`, `Rider not found.`,
`This task belongs to another warehouse.`, `This rider belongs to another warehouse.`,
`Only supervisors and managers can see a rider's history.`, `Not allowed.`, `Staff only.`, and the desk errors
(`Only operations admins and warehouse staff can work the warehouse desk.`, `Your account is not linked to a warehouse. Ask an administrator.`).

### `rider:history { from?, to?, cursor?, limit?, types? }` (riders)

The rider's own rows (the id comes from the socket), newest first, same answer shape. The app asks for
`types: ['picked_up', 'delivered', 'scanned_in', 'failed']`.

### `trace:export { riderId, from, to, locale? }` (same scope as a rider over a period)

`{ filename, csv, rows, truncated }`: the CSV (UTF-8 with BOM, CRLF) of the rider's rows for the period, oldest first, at most 5000
rows (`truncated` says it was cut). Columns, in the language of `locale` or of the caller: time (UTC), rider, order, leg, event,
parcels, parcel codes, latitude, longitude, done by, reason, rebuilt from task times.

## 4. Exports for the next workstreams

- `TraceService` (`api/src/trace/trace.service.ts`, `TraceModule` exports it and `PositionService`): `record`, `handover`, `list`,
  `history`, `exportRider`, `view`; `finishedType(kind)`; `TraceEventType`, `TRACE_EVENT_TYPES`, `TraceInput`, `TraceItem`, `TracePage`.
- Entity `DeliveryTaskEvent` (`api/src/database/entities`), user fields `lastLat`, `lastLng`, `lastPositionAt`.
- T2 credits from rows by the rules of the plan: pickup earns on `scanned_in` of a `pickup`/`return_pickup` leg (the row's `riderId`),
  delivery on `delivered` of a customer leg, `failed` earns nothing, a `voided` row after the credit reverses it. Use the row id as
  the idempotency key.
- T3 reads `lastLat`/`lastLng`/`lastPositionAt` for "where is the rider", and may add its own `assigned` rows only through
  `TraceService.handover` / `record` (never write the table directly).

## 5. Clients

- Web: `TraceTimeline` on the warehouse task detail (`/warehouse/tasks/:id`, `/admin/.../tasks/:id`) and the admin order detail;
  `RiderTraceCard` (period, table, CSV) on the rider detail page; a "last seen" column on the riders list. EN + FR.
- Rider app: Work screen "History" (pages of 20, "Show more"); `PositionBeacon` reports `rider:position` every 30 s while the rider
  is on shift, the app is open and no delivery is in transit (the task stream carries the position then). It uses the location
  permission flow the app already has (the explanation screen once, then the phone's prompt, offered at clock-in) and asks for
  nothing new; without the permission it stays silent. It does not run a background service, so a backgrounded app stops reporting
  between deliveries (the in-transit stream still has its foreground service).
