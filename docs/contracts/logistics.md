# Logistics contract — warehouse routing, three legs, warehouse desk

> **Update (warehouses by area).** Routing is no longer "nearest warehouse by distance": the destination and origin warehouses are
> the ones that **cover** the customer's / the seller's **area**, and legs may chain over several warehouses (lanes, hops, transfer
> runs). Where this file says "nearest", read `docs/contracts/areas.md` (binding): §1 destination / origin, §2 fee, §3 quote
> (`fallback` now means "the covering warehouse has no rider"), §4 hub directory (`areaId`, coverage), §11 seed (two Kinshasa
> warehouses, no Paris / Lubumbashi, no `*.paris@` accounts). The three-leg model, the desk, tiers, scan-in rules and all task
> payloads below are unchanged except for the fields areas.md adds (`finalHubId`, `hop`, `hops`, `runId`, `runReference`).

Owner: the logistics API builder. Web, app and after-sale builders code against this file. Companion to
`docs/WAREHOUSE-SELLER-FLOWS-PLAN.md` §6–§7 (which this implements) and `docs/MULTILINGUAL-PLAN.md` §2.5.

All events are Socket.IO events on the one socket every client already opens (JWT in the handshake). Every request
gets the standard ack `{ ok: true, data }` or `{ ok: false, error }`. Error strings are stable English texts; clients map
them to French by exact match (see "Errors" at the end for the new ones).

## 1. The model in one picture

```
order:   seller --pickup--> ORIGIN hub --transfer--> DESTINATION hub --delivery--> customer
return:  customer --return_pickup--> DESTINATION hub --return_transfer--> ORIGIN hub --return_to_seller--> seller
replace: seller --pickup--> ORIGIN hub --transfer--> DESTINATION hub --replacement_delivery--> customer
express: seller --express--> customer            (same commune, seller switched express on: no warehouse in between; §17)
```

- **Destination hub** = the active hub that covers the customer's delivery area (the most specific covered area on the way up: commune → district → city → province). If that hub has no active rider, the nearest staffed hub of the same city, then of the same province, delivers instead (`fallback`). See areas.md.
- **Origin hub** (one per seller) = the same rule for the seller's pickup area (`sellers.pickupAreaId`, derived from the pickup pin or
  given; `sellers.originHubId` stores the covering warehouse for display). A seller with no known area sends to the destination hub
  (no transfer); a seller whose area is not served cannot be ordered from.
- If origin = destination there is **no transfer leg**.
- Zones are gone. `zoneId` columns stay (nullable, history only). The API ignores `zoneId` and `deliveryFeeUsd` sent by
  old builds. `deliveryZones` stays readable in settings but is not writable and not used.
- Riders and warehouse staff **always** belong to one hub (`users.hubId`). A rider sees only the tasks assigned to them;
  there is no self-accept and no open pool.
- **One open customer leg per order, and a multi-seller order can be split** (§16): the customer leg waits for every seller's parcel; once the oldest
  waiting parcel has waited longer than `splitDeliveryAfterHours` the arrived parcels go alone and the rest follows on a later leg.
- A leg that **ends at a hub** (`pickup`, `transfer`, `return_pickup`, `return_transfer`) is finished by hub staff
  scanning it in: "delivered" = scanned in. A leg that ends at a customer or a seller (`delivery`, `express`,
  `replacement_delivery`, `return_to_seller`) is finished by the rider with `delivery:updateStatus`.
- **Express** (§17): when the seller and the customer are in the same commune and the seller has express on, the order is routed express **automatically** (the customer is not asked):
  one `express` leg takes the parcel from the seller straight to the customer, managed by the warehouse of that commune, which never holds it.

## 2. Settings (public: every client may read them; admin writes with `settings:set {key, value}`)

| key | meaning | validation | default |
|---|---|---|---|
| `deliveryBaseUsd` | base fee | 0–100 | 2 |
| `deliveryPerKmUsd` | fee per km (destination hub -> customer pin) | 0–50 | 0.5 |
| `deliveryMaxUsd` | cap on base + distance part | 0–500 | 15 |
| `deliveryTransferUsd` | added when any parcel travels origin hub -> destination hub | 0–100 | 1.5 |
| `requirePinnedAddress` | `'true'` = `orders:create` refuses an address with no map pin ("Pin your delivery address on the map.") | true/false | false (prod bootstrap: true) |
| `requireSellerPickupPin` | `'true'` = a seller cannot list a new product until the store has a pickup pin | true/false | false (prod bootstrap: true) |
| `localDeliveryDays` | the platform's transit days from the hub to the customer; **delivery time = the seller's preparation + this (+ lane / inter-city days)** | whole 0–30. `Local delivery days must be a whole number between 0 and 30.` | 1 |
| `splitDeliveryAfterHours` | the oldest parcel waiting at the destination hub leaves after this many hours: what arrived is delivered and the rest follows (split delivery, §16); 0 = never split | whole 0–720. `Split delivery hours must be a whole number between 0 and 720.` | 24 |
| `expressDeliveryEnabled` | master switch for express delivery (seller -> customer in the same commune, §17); keep `false` until the rider app and the web rider portal that know the `express` leg ship | true/false. `Express delivery flag must be one of: true, false.` | false |
| `expressDeliveryDays` | the platform's days for an express delivery, counted from the managing warehouse's next working moment | whole 0–30 | 0 |
| `expressBaseUsd` / `expressPerKmUsd` / `expressMaxUsd` | express fee = `min(max, base + perKm × km(seller pin -> customer pin))`, no transfer fee, no area override | 0–100 / 0–50 / 0–500 | 2 / 0.5 / 15 |
| `expressMaxKm` | express distance guard; 0 = no limit | 0–100 | 0 |

All of the above are public and writable with `settings:set` (admin). A key that was never stored reads as its default (`localDeliveryDays` 1,
`splitDeliveryAfterHours` 24, express off); the dev seed and `bootstrap:prod` store them. `splitDeliveryAfterHours` is used by the warehouse job (§16). The `express*` settings drive express delivery (§17).

Fee = `min(max, base + perKm × km) + transfer fees`, rounded to cents (km from the delivering warehouse to the pin; 0 with no pin). A flat per-area `feeOverrideUsd` replaces `base + perKm × km`; the transfer fee is charged per hop (a lane may set its own price; with no lanes it is the single `deliveryTransferUsd`). See areas.md "Fee and estimate".
`deliveryZones` is still in the public view for old clients; ignore it.

## 3. Quote

`delivery:quote { addressId?, geo?: {lat, lng}, city?, lines?: [{productId, qty}] }`  (any connected client, guests included)

- `addressId` = one of the caller's saved addresses (its `geo` pin and `city` are used); or send `geo` (+ `city`).
- `lines` are the cart lines (their sellers give the origin hubs; their products give the preparation time of each seller).

Besides the fee and route fields (areas.md), the reply carries the **delivery estimate** (see "Delivery time" below):
`deliveryMode: 'standard' | 'express'` (always `'standard'` for now) and `express: boolean`, `prepDays`, `routeDays`, `estimateDays`
(the deciding, i.e. slowest, seller's; `null` when `lines` resolves to no product), `estimatedDeliveryDate` (YYYY-MM-DD, Kinshasa: **the date
`orders:create` stamps**, `null` without lines), `splitAfterHours` (the setting, default 24), and per origin `origins[].prepDays`, `routeDays`,
`estimatedDeliveryDate`. `extraDays` keeps its old meaning (lane transit or the inter-city allowance only; 0 on express), so older app
builds that add it to a product's `totalDeliveryDays` still agree with standard orders.

Ack data:

```
{ feeUsd, deliveryUsd, transferUsd, distanceKm,
  destinationHubId, destinationHub: {id, name, city},
  originHubIds: string[],          // one per seller, in the order sellers first appear in lines (see `originBySeller` on the order: orders store the map)
  transfer: boolean,               // is any origin != destination
  pinned: boolean,                 // false = no pin: routed by city (fallback)
  fallback: null | 'city' | 'nearest' | 'no_riders' }   // areas.md: 'city' / 'nearest' = the covering hub has no rider; no pin is just pinned:false
```

`orders:create` computes the same route from the order's `shippingAddress` (JSON string; the pin is `geo: {lat,lng}`
or top-level `lat`/`lng`) and charges exactly `feeUsd`. Order fields added: `destinationHubId`, `originHubIds` (string[]).
`order.deliveryFeeUsd` is the quoted fee. If the route used a fallback, admins and that hub's staff get a notice.
A client that has no pin must not let the customer check out (set `requirePinnedAddress` in production).

## 4. Hub directory

| event | who | payload | ack data |
|---|---|---|---|
| `hubs:list` | any signed-in | `{activeOnly?}` | ops (admin\*, warehouse_staff): `Hub[]` = `{id, name, city, country, address, capacity, active, lat, lng, activeRiders, staffCount, placed}`; others: `{id,name,city,country,lat,lng,active}` |
| `hubs:create` | `admin`, `admin_operations` | `{name, city, country?, address?, capacity?, lat, lng}` (lat+lng required) | `Hub` |
| `hubs:update` | admins; a **manager** of that hub (name/address/capacity/position, not `active`) | `{id, ...fields, active?}` | `HubView` |
| `hubs:setActive` | admins | `{id, active}` | `Hub` (cannot switch off the last active hub) |
| `hubs:people` | manager of the hub / admins (`hubId`) | `{hubId?}` | `[{id,name,email,phone,role,active,hubId,warehouseTier}]` |
| `hubs:setTier` | manager (same hub, not self, not to `manager`) / admins | `{userId, tier}` | `{id, warehouseTier}` |

`lat`/`lng` are validated together (−90..90, −180..180). `warehouse:hubs`, `warehouse:saveHub` and
`warehouse:setHubActive` still work and use the same code (so they also accept `lat`, `lng`). Push: `hub:updated`.
Changing a hub's position or active flag recomputes every pinned seller's `originHubId`.

## 5. People

- `users.hubId` is **required** for `rider` and `warehouse_staff`.
  `roles:createStaff {email, name, role, phone?, hubId, warehouseTier?}` — `hubId` mandatory for those roles;
  `warehouseTier` ∈ `operator | supervisor | manager`, default `operator`. Ack adds `hubId`, `warehouseTier`.
  `roles:setHub {userId, hubId}` — `hubId: null` is refused; `preferredZones` is gone.
  `roles:setRole {id, role, hubId?}` — turning someone into a rider / staff needs a `hubId` (given or already set).
  `roles:staff` rows: `{id,name,email,phone,role,active,hubId,warehouseTier}` (no `preferredZones`).
- **Temporary passwords (forced change).** `roles:createStaff` makes a random password, returned once, and flags the account
  `users.mustChangePassword`. The same flag is set by `roles:resetPassword` and by `bootstrap:prod` for the first admin.
  Sign-in works and answers `mustChangePassword: true` (top level and on `user`), but the server then refuses every socket event
  except `me:changePassword`, `me:get` and `devices:unregister` with `{ ok:false, error, code:'password_change_required' }`, and
  every REST route except `GET /auth/me` and `POST /auth/logout-all` with 403 `{ code:'password_change_required' }`
  (one guard per transport: `auth/password-change.ts`). A held socket joins only its own room, no role or warehouse rooms.
  `me:changePassword {current, next}` needs the temporary password as `current`, the 8-character policy, and `next` different from it;
  it clears the flag, ends every other session (token version, open sockets) and answers fresh tokens. A password reset through
  the e-mail link clears the flag too. Existing accounts are not flagged by the migration; the demo seeds (`seed`, `seed:demo`) do not flag.
  `roles:resetPassword {userId}` (super admin only, never oneself, staff / riders / administrators only): a NEW temporary password is
  generated on the server and returned once as `tempPassword`; it is never logged or audited (`staff.password_reissued` holds the role and e-mail);
  the account is flagged, its sessions and sockets end, and reset links sent earlier stop working.
  `roles:updateStaff {userId, email}` (super admin only, never oneself, never customers or sellers): the e-mail is trimmed, lower-cased,
  unique, marked unverified; audited as `staff.email_changed` (old -> new); links sent to the old address stop working.
- `me:get` / `ready.user` (public user): `mustChangePassword`, `hubId`, `warehouseTier` (null unless `warehouse_staff`); `preferredZones` removed.
- **Tiers** (enforced on the API): `operator` scans parcels in/out; `supervisor` also assigns riders; `manager` also
  manages the hub (hub settings, staff tiers). Admins can do everything. Existing staff were migrated to `manager`;
  new staff default to `operator`.
- `rider:assignment` → `{ hub: {id,name,city,address,lat,lng} | null }` (zones removed).
- Sellers: `sellers:update {…, pickupLat?, pickupLng?}` (both or `null` both to clear; validated) recomputes
  `originHubId`. `pickupLat`, `pickupLng`, `originHubId` are part of the seller's own / admin view and never public.

## 6. Delivery task (the leg)

Table `delivery_tasks`, new columns: `kind`, `fromHubId`, `toHubId`, `sellerId`, `parentTaskId`, `disputeId`,
`replacementId`, `exchangeId`, `itemsJson`. `hubId` = the **managing hub** (its staff assign the rider).

| kind | from → to | managing hub (`hubId`) | rider hubs allowed | finished by |
|---|---|---|---|---|
| `pickup` | seller → origin hub (`toHubId`) | origin | origin | **scan-in** at origin |
| `transfer` | origin (`fromHubId`) → destination (`toHubId`) | origin | origin **or** destination | **scan-in** at destination |
| `delivery` | destination hub (`fromHubId`) → customer; carries the parcels of `sellerIds` (§16) | destination | destination | rider (`delivered`, needs the customer's 4-digit code when `requireDeliveryCode`) |
| `return_pickup` | customer → destination hub | destination | destination | **scan-in** at destination |
| `return_transfer` | destination → origin | destination | either | **scan-in** at origin |
| `return_to_seller` | hub → seller | that hub | that hub | rider (`delivered`) |
| `replacement_delivery` | destination hub → customer (also collects the old unit: `collectOld`) | destination | destination | rider (`delivered`, no code) |
| `express` | **seller** → customer (`fromHub` / `toHub` null); carries the whole order, `sellerIds` = [the seller] (§17) | the order's recorded warehouse (`hubId`) | that warehouse | rider (`delivered`, needs the customer's code when `requireDeliveryCode`, proof photo) |

Status per leg: `unassigned → assigned → picked_up → in_transit → delivered | failed`.

- Rider moves (`delivery:updateStatus {taskId, status, reason?, code?}`): `assigned → picked_up|failed`,
  `picked_up → in_transit|failed`, `in_transit → delivered|failed`; **`delivered` is refused on hub-bound legs**
  (staff scan them in). A failed leg is re-opened as a new task (`attempts + 1`); after `DELIVERY_MAX_ATTEMPTS`
  (3) a `pickup`/`delivery` of an order cancels + refunds the order; `transfer` and return/replacement legs raise a
  "Task needs attention" notice to admins and hub staff instead. After a failed `pickup` or `delivery` attempt the order
  goes back to `confirmed` (the customer may still cancel; they are told "Delivery attempt failed") and the re-opened leg
  moves it forward again. **Split orders** (§16): when part of the order was already delivered, or the failed leg carries only some sellers, the
  order status is not touched and the leg is planned again (same code, next attempt); at the limit only that leg's lines are cancelled.
- Staff "scan out" (`logistics:scanOut`): `assigned → picked_up` on legs that leave their hub.
- Task fields in every payload (`TaskView`): `id, orderId, orderReference, kind, status, riderId, riderName, hubId,
  fromHubId, toHubId, sellerId, sellerName, parentTaskId, disputeId, replacementId, exchangeId, attempts,
  address, pickupAddress, lat, lng, failureReason, readyAt, receivedAt, pickedUpAt, deliveredAt, createdAt, updatedAt,
  from, to, fromHub, toHub, items, collectOld, needsCode, orderFlow, hop, hops, sellerIds, completesOrder`.
  `sellerIds` (customer legs only; `null` = a legacy leg that carries everything, and always `null` in a seller's view) lists the sellers whose parcels the leg
  carries; `completesOrder` is true when delivering the leg finishes the order (§16).
  `from` / `to` / `fromHub` / `toHub` are endpoints `{type: 'seller'|'hub'|'customer', id, name, address, lat, lng, city?, phone?}` ready to draw on a map.
  `items` = what the leg carries (`[{name, qty, ...}]`). `orderFlow` = the leg belongs to the order's own journey.
  **The handover code is never in a payload** (only the customer sees it: `orders:deliveryCode`).
- Legacy open tasks (created before this release) became `kind: 'delivery'` and keep working.

### Customer-facing order status

`confirmed → processing → shipped → out_for_delivery → delivered`, moving forward only:
- first pickup assigned → `processing`
- **every** pickup scanned in (all parcels at their origin hubs) → `shipped` (customer notice "Parcel at our warehouse")
- delivery picked up → `shipped` (no change); delivery in transit → `out_for_delivery`; delivery delivered → `delivered`
- `order.riderId` is set when the **delivery** leg is assigned (the customer sees that rider's name/phone while
  `shipped`/`out_for_delivery`, **and while any customer leg is `picked_up` / `in_transit`**, whatever the order status); pickup and transfer riders
  are never shown to the customer.
- **Only a customer leg that finishes the order moves the order status** (`completesOrder`). A partial leg leaves it alone and tells the customer
  about its part instead ("Part of your order is on its way" / "Part of your order was delivered").
- Seller "ready" (`orders:sellerReady`) marks the seller's lines `ready` and the seller's pickup task `readyAt`; it no longer
  waits for the other sellers. `orders:sellerCancel` that removes all of a seller's lines voids their legs; the
  delivery leg starts once the remaining parcels are at the destination.
- Seller line `fulfilment`: `open → ready → received` (received = their pickup scanned in at the hub). `received` stays `received` when the line reaches the customer: `order_items.deliveredAt` (+ `deliveryTaskId`) say so, and a seller's `packageStatus` reads `delivered` once all their live lines have `deliveredAt`.

## 7. Warehouse desk (staff, new gateway `logistics.gateway.ts`)

The caller's hub and tier are read from the database on every call. Staff without a hub get
"Your account is not linked to a warehouse. Ask an administrator." Admins pass `hubId` where a hub is needed.

| event | who | payload | ack data |
|---|---|---|---|
| `logistics:queue` | staff / admins | `{hubId? (admins), kind?, status? ('open' default, 'all', or one status), limit?, offset?}` | `{ hubId, tasks: (TaskView & {desk:{assign,scanIn,scanOut}})[], counts: {byKind, byStatus} }` — tasks the hub **manages, sends or receives** |
| `logistics:riders` | staff / admins | `{taskId}` | `[{id,name,phone,hubId,activeTasks}]` riders that may run the task |
| `logistics:assign` | **supervisor+**, admins | `{taskId, riderId}` | `TaskView & {desk}` — task must be managed by my hub; rider active and from an allowed hub |
| `logistics:scanIn` | any staff of the task's **to-hub**, admins | `{taskId}` | `{ task: TaskView, next: TaskView[] }` — `next` = legs created by the scan. **Only after a rider collected the parcel** (`picked_up` or `in_transit`); an `unassigned`/`assigned` leg is refused with `A rider must collect this parcel before it can be scanned in.` and `desk.scanIn` is false for it |
| `logistics:dispatchTransfer` (alias `logistics:scanOut`) | any staff of the task's **from-hub**, admins | `{taskId}` | `TaskView` — hands an assigned parcel to its rider (`picked_up`) |
| `logistics:custody` | staff / admins (`hubId`) | `{hubId?}` | `{ hubId, inbound: TaskView[], onHand: (TaskView & {since, waitingFor})[], outbound: TaskView[], counts }` |

`onHand.waitingFor` ∈ `other_parcels` (waiting for the order's other parcels), `next_leg`, or `<kind>:<status>` of the next leg. Custody is **per seller**: a parcel is on hand until a customer leg *that carries that seller* is taken out by a rider, so a split order's waiting parcel stays listed after the partial leg left. `onHand.splitAt` (date or null) is when a parcel waiting for the others will be sent on without them (the oldest waiting parcel of the order + `splitDeliveryAfterHours`; null when splitting is off or the parcel is not waiting).
Old events keep working with the same rules: `delivery:assign {taskId, riderId}` = `logistics:assign`;
`warehouse:receive {taskId}` = `logistics:scanIn` (returns the scanned task);
`warehouse:buildBatch {taskIds, riderId}` assigns several tasks to one rider (supervisor+, all-or-nothing);
`delivery:list`, `delivery:unassigned`, `warehouse:parcels|aged|batches|riders`, `analytics:warehouse` are
**scoped to the staff member's hub** (admins see all, or one with `hubId`). `delivery:list` rows are raw tasks.

### Pushes

`task:updated` (payload `TaskView`) — also sent as `delivery:updated` with the same payload for older clients — to:
the **hub room** of `hubId`, `fromHubId` and `toHubId` (staff join `hub:<id>` on connect), the admin roles, the assigned
rider, and (for `pickup`, `transfer`, `return_transfer`, `return_to_seller` legs) the seller's user in a redacted view
(no customer address, rider first name only). The customer follows the **order** (`order:updated`).
`delivery:location {taskId, orderId, kind, lat, lng}` goes to the customer (customer legs only), the hubs and admins.
`hub:updated`, `batch:updated` (hub room + admins). `notification:new` as always.

### Analytics (`analytics:warehouse {hubId?}`)

Staff get their own hub's figures; admins all, or one hub with `hubId`. Fields kept: `totalParcels` (every leg), `unassigned`,
`inTransit`, `byStatus` (every leg), `throughput` (`received` counts scan-ins; `delivered` / `pickedUp` count
customer deliveries), `agedOver24h`. `delivered`, `delivered30`, `failed30`, `failureRatePct` and
`avgPickupToDeliveryMinutes` now describe **customer deliveries** (`kind: 'delivery'`). New: `byKind` (open legs per kind).
`byZone` is gone; `byHub` = `[{hubId, hub, parcels, delivered, failed, batches30}]` (parcels = legs managed by that hub, 30 days;
a staff member's list holds their own hub only).

### Rider

- `rider:tasks` → only tasks **assigned to me**, newest first: `TaskView`-like rows plus `order` (`reference,
  customerName, paymentMethod, estimatedDeliveryDate, totalUsd, shippingAddress, items`). On legs that do not meet the
  customer (pickup, transfer, return_to_seller) `shippingAddress` is null and the name is the first name only. On a customer leg `order.items` is **the leg's lines only** and `order.partial` is true when the leg brings only part of the order (§16).
- `delivery:accept` → `{ok:false, error:"Your warehouse assigns your tasks. You cannot accept a task yourself."}`.
- `delivery:unassigned` for a rider → `[]`.
- `delivery:list` (rider) = my tasks. `rider:workStats` (riders only; any other role is refused with "Riders only.") -> `{ totalTasks, completed, active, failed, completedToday, completedLast7Days, successRate, byKind: [{ kind, count }], delivered }`. There is no money here: a rider's per-parcel incentive is `rider:earnings` (see `docs/contracts/rider-incentives.md`). `pickups`, `deliveries` and `parcels` count the boxes the rider brought to a warehouse and handed over, from the trace ledger (a box once per leg kind; incentives on or off). `completed` counts every finished leg (customer deliveries, seller pickups, transfers, return legs), `active` is everything not delivered or failed, `successRate` is `completed / (completed + failed)` as a whole percent (`null` when both are 0), `byKind` lists the kinds with at least one completed task in `DELIVERY_KINDS` order, counts only. `completedToday` / `completedLast7Days` use `deliveredAt` in UTC days (the last 7 days are today and the 6 before). `delivered` repeats `completed` for old clients and will be dropped one release later. `rider:earnings` called with no body or an empty one is still a deprecated alias with the same payload; with any field (the new app sends `limit`) it is the incentive view. Screens must call them tasks, not deliveries.

## 8. Calling logistics from other modules (after-sale)

`LogisticsService` (`api/src/logistics/logistics.service.ts`, import `LogisticsModule`). Nobody else writes delivery tasks.

```ts
planOrder(order): Promise<DeliveryTask[]>                       // pickup tasks (idempotent); called when the order is paid
onScanIn(taskId, hubId, actor?): Promise<{ task, next: DeliveryTask[] }>
createReturnPickup({ disputeId, orderId, items?: [{orderItemId? | productId?, qty?}] }): Promise<DeliveryTask>
createReplacementDelivery({ replacementId? | exchangeId?, orderId }): Promise<DeliveryTask>   // returns the FIRST leg (a pickup)
registerListener(fn: ({type, task}) => void | Promise<void>)
planWaiting(now?): Promise<number>                              // the warehouse job's split step (§16); returns the customer legs it created
withOrderLock(manager, orderId, fn)                             // common/order-lock.ts: one planning pass per order at a time
```

- `createReturnPickup` → one `return_pickup` task (customer → destination hub) carrying `disputeId`. When staff scan it in,
  logistics creates one `return_to_seller` (same hub) or `return_transfer` → `return_to_seller` per seller of the items.
  Idempotent per `disputeId`. `items` default to every live line. Refuses with
  "This order has no destination warehouse." for an order that never had one.
- `createReplacementDelivery` → legs `pickup` (seller → origin hub) → `transfer` (if hubs differ) → `replacement_delivery`
  (destination hub → customer, collects the old unit). Every leg carries `replacementId` or `exchangeId`; the **last** leg
  has `kind: 'replacement_delivery'`. Idempotent per replacement / exchange. These legs never change the customer's order status.
- Listener events `type`: `created | assigned | picked_up | in_transit | scanned_in | delivered | failed | voided`, with the
  `DeliveryTask` (`kind`, `disputeId`, `replacementId`, `exchangeId` tell the case). Use them to move your own statuses:
  `return_pickup` + `scanned_in` = goods are at the warehouse; `return_to_seller` + `delivered` = back with the seller;
  `replacement_delivery` + `delivered` = replacement / exchange delivered. A listener that throws is logged, never breaks logistics.
- Pushes your module should rely on: `task:updated` (above). Filter by `disputeId` / `replacementId` / `exchangeId` / `orderId`.

## 9. Notifications added (all have French in `notifications/localize.ts`)

`Task to assign` (hub supervisors, or all staff if none), `Task updated` (rider: parcels were merged into their customer leg), `New task assigned to you` (rider, type `task`),
`Pickup scheduled` and `Package at the warehouse` (seller), `Package collected` (seller: an express rider collected the parcel, §17), `Address without a map pin` and `No warehouse with riders`
(admins + destination hub staff), `Task needs attention` (admins + hub staff). Split delivery (to the customer): `Part of your order is on its way`, `Part of your order was delivered`, `Items could not be delivered`. Reused: `Rider assigned`, `Parcel at our
warehouse`, `Delivery update`, `Parcel ready for pickup`, `Seller package ready`. Removed: `New delivery available`
(riders are never offered tasks) and the batch notice "collect them at the warehouse".

## 10. Errors (English text → map to French by exact match)

- `Part of this order was already delivered. Contact support to stop the rest.` (`orders:cancel`, `orders:adminCancel` and `orders:refund` once part of a split order reached the customer)
- `Your warehouse assigns your tasks. You cannot accept a task yourself.`
- `A rider must collect this parcel before it can be scanned in.` (scan-in of an unassigned / assigned leg)
- `That parcel belongs to another warehouse.` (`exceptions:create` with a `taskId` of another warehouse) / `Exception not found.` (changing another warehouse's incident)
- `An express parcel is still with the seller. Cancel the order instead.` (`aged:returnToSeller` on an `express` leg)
- Store switch: `Express delivery must be true or false.` / `Pin your pickup location on the map (Store settings) before offering express delivery.` (`sellers:update { expressDelivery }`)
- Rider status change that is not allowed: `A <leg> that is <status> cannot become <status>.` (the article follows the label: `An express delivery that is picked up cannot become assigned.`, so clients' French pattern must accept `An?`) The French mapping is by pattern, with these word keys: legs (`pickup`, `transfer`, `delivery`, `express delivery`, `return pickup`, `return transfer`, `return to seller`, `replacement delivery`) and statuses (`unassigned`, `assigned`, `picked up`, `in transit`, `delivered`, `failed`): "Un <leg> qui est <statut> ne peut pas passer à <statut>." (e.g. `A pickup that is picked up cannot become assigned.`).
- `Your account is not linked to a warehouse. Ask an administrator.`
- `Only supervisors and managers can assign riders.`
- `Only managers can change staff tiers.` / `Only managers can see the staff list.` / `Only an administrator can make someone a manager.` / `You cannot change your own tier.` / `This person works at another warehouse.` / `Only warehouse staff have a tier.`
- `This task belongs to another warehouse.` / `This rider works at another warehouse.` / `Choose an active rider.` / `This delivery is no longer available.`
- `This parcel is not due at your warehouse.` / `This parcel was already scanned in.` / `A failed task cannot be scanned in.` / `This task is finished by the rider, not scanned in.`
- `This leg ends at the warehouse: warehouse staff scan the parcel in.` (rider tried `delivered` on a hub-bound leg)
- `This parcel does not leave from your warehouse.` / `Assign a rider before handing the parcel over.`
- `Pin your delivery address on the map.` / `Delivery is not available right now: no warehouse is open.`
- `Place the warehouse on the map: latitude and longitude are required.` / `Enter a valid latitude (-90 to 90) and longitude (-180 to 180).`
- `Enter a valid pickup location: latitude -90 to 90 and longitude -180 to 180.` / `Pin your pickup location on the map (Store settings) before listing products.`
- `Riders and warehouse staff must belong to a warehouse. Pick one from the list.` / `Pick an active warehouse from the list.`
- `This order has no destination warehouse.` / `One of the returned items is not on this order.`
- Existing: `Delivery task not found.`, `This delivery was just updated. Refresh and try again.`, `Wrong delivery code. Ask the customer for the 4-digit code shown in their app.`

## 11. Data, migration, seed

Migration `1792950000000-Logistics` (reversible): hubs `lat/lng`; sellers `pickupLat/pickupLng/originHubId`; users
`warehouseTier` (existing staff → `manager`; riders/staff without a hub → the first active hub); orders
`destinationHubId` (index) / `originHubIds`; delivery_tasks new columns + indexes, existing rows `kind='delivery'`.
Existing hubs get null coordinates (place them in Admin → Hubs; unplaced hubs are never chosen by the router).
Seed (`npm run seed`) — superseded by areas.md: Entrepôt Kinshasa (Gombe −4.3105, 15.3136, covers the province) and Entrepôt Limete (−4.3540, 15.3470, covers Mont-Amba and Tshangu). (Originally: Kinshasa Hub, Limete Hub, Lubumbashi Hub (no riders), Paris Hub (48.8566, 2.3522).) Riders: `rider@somba.app` (Kinshasa), `rider.limete@somba.app`, `rider.paris@somba.app`. Staff:
`warehouse@somba.app` = manager of Kinshasa Hub, `operator@somba.app` = operator at Kinshasa Hub,
`warehouse.limete@somba.app` = supervisor at Limete Hub, `warehouse.paris@somba.app` = manager at Paris Hub. Sellers:
`seller@somba.app` (Kinshasa Traders, pin in Gombe, origin Kinshasa Hub) and `seller2@somba.app` (Limete Wholesale, pin in
Limete, origin Limete Hub; owns every fifth demo product). The demo customer has three pinned saved addresses (Gombe — default,
Limete, Paris). Five demo orders walk the real services (one waiting, one with the pickup assigned, one out for delivery, two
delivered — one of them through a transfer). All demo passwords `Somba@2026`.
`bootstrap:prod` places the four hubs on the map (and gives known hubs without a position theirs), and turns
`requirePinnedAddress` and `requireSellerPickupPin` on.

## 12. Known limits (not changed here)

- (none for hub scoping any more: see §13)
- `users.preferredZones` and the `zoneId` columns stay in the schema (history), unused.

## 13. Integration fixes (hub scoping, customer journey, scan-in rule)

**Hub scoping (warehouse staff only ever get their own warehouse; admins get everything).** An order concerns a warehouse when it is the
order's `destinationHubId` or one of its `originHubIds` / `originBySeller` values.
- `orders:list` for `warehouse_staff` -> only those orders (newest 200, `limit` / `offset`).
- `order:created` / `order:updated` go to the admin roles and to the `hub:<id>` room of each warehouse of the order (no longer to every
  `warehouse_staff`). The same rule covers pushes from payments, disputes and logistics.
- `exceptions:list` / `exceptions:create` / `exceptions:setStatus`: an incident has a `hubId` (migration column). Staff create it for their own
  warehouse whatever `hub` name they typed (an admin names the `hub`, or the `taskId` decides); a `taskId` of another warehouse is refused; staff
  cannot read or change another warehouse's incident (`Exception not found.`). `exception:updated` goes to admins + that warehouse's staff.
- `warehouse:inventory` for staff = the products of the parcels in **their custody** (inbound, on hand, outbound; see `logistics:custody`), each row
  with `custodyQty` (units in custody) next to the seller's `stock`. Admins (optional `hubId`) keep the whole catalogue view (no `custodyQty`).

**Scan-in rule.** `logistics:scanIn` / `warehouse:receive` / `delivery:scanIn` need the leg to be `picked_up` or `in_transit` (a rider collected it).
`desk.scanIn` is true only then.

**`needsCode`** on a `TaskView` is true only for a customer leg (`CUSTOMER_KINDS`, today `delivery`) **and** only while the `requireDeliveryCode` setting is `'true'`.

**Reassignment.** When `logistics:assign` moves a task from one rider to another, the previous rider gets `task:updated` (and `delivery:updated`)
`{ id, orderId, orderReference, kind, status: 'unassigned', removed: true, reason: 'reassigned' }` (nothing about the new rider): drop it from the list.

**Customers read the journey.** Every order payload a customer receives (`orders:list`, the `orders:create` reply, `order:created`, `order:updated`) carries:
```
tracking: null | { carrier, currentLeg, riderFirstName, lastUpdateAt, legs: [{ id, kind, status, riderFirstName, readyAt, receivedAt, pickedUpAt,
                    deliveredAt, createdAt, updatedAt, attempts, failureReason, fromHub: HubName|null, toHub: HubName|null,
                    sellerIds?, items?: [{ orderItemId, qty }], completesOrder? }] }      // the last three: customer legs only (§16)
hubs: { destination: HubName|null, origins: HubName[], bySeller: { [sellerId]: HubName } }       // HubName = { id, name, city }
```
(`rider: { name, phone }` as before, while the order is shipped / out for delivery). A leg that changes pushes `order:updated` to the customer, so the
journey redraws. Customers still get no `task:updated` and no `delivery:list` (no phone, address or code of anyone else is ever in `tracking`).

**Which seller goes to which warehouse.** `originHubIds` has no line order. Orders now also store `originBySeller: { [sellerId]: hubId }` (keys =
the `sellerId` of the order lines; the raw order that admins / staff get carries it, and so does `hubs.bySeller` above). Orders placed before this
existed have `originBySeller: null`; the customer view reads them back from the pickup legs.

**Delivery estimate** (superseded: see "Delivery time: preparation + transit" below). The TOTAL is clamped to the platform maximum of 30 days
(`DELIVERY_DAYS.max`), exactly like the order's `estimatedDeliveryDate`.

**Migration** `1792990000001-IntegrationFixes`: `warehouse_exceptions.hubId` (+ index; existing incidents are matched through their parcel, then the
hub name), `orders.originBySeller` (text, JSON), `exchanges.attachments`.

## 14. Warehouse operations (round 2, workstream D): settings, aged parcels, auto-assignment, analytics

New gateway `warehouse-ops.gateway.ts` (same Socket.IO server). The warehouse assigns every task: nothing here has a
rider accept, refuse or switch on duty, and analytics carry **counts and times only, never pay**. The settings carry one money field pair that the
floor only reads: `ratePickupUsd` / `rateDeliveryUsd`, the warehouse's own per-parcel incentive rates (`null` = the platform rate), changed by finance
only (`docs/contracts/rider-incentives.md` §6).

**Per-warehouse settings** (`hub_ops_settings`, one row per warehouse; none saved = defaults). A manager of the warehouse and `admin` /
`admin_operations` edit them; the rest of the warehouse team and every admin read them. A staff member's own warehouse is always used (a
`hubId` they send is ignored); an admin names it.

| Event | Who | Notes |
|---|---|---|
| `hubSettings:get {hubId?}` | warehouse staff (own hub), admins (name the hub) | `{ hubId, workStart, workEnd, workDays[1..7], timezone, batchSize, autoAssign, autoAssignRule: 'least_busy', agedLevels: [h1,h2,h3], deliveryTargetHours, isDefault, openNow, updatedAt, updatedByName, canEdit }` |
| `hubSettings:update {hubId?, ...patch}` | manager of that hub, `admin`, `admin_operations` | validated, audited (`hub.settings.updated`, before -> after), pushes `hubSettings:updated` to the hub room and admins |

Defaults: Mon-Sat 08:00-18:00 `Africa/Kinshasa`, batch size 20, auto-assignment **off**, alert ages 24 / 48 / 72 h, delivery target 24 h.
Validation: times `HH:MM` with closing after opening; at least one weekday (1 = Monday .. 7 = Sunday); a real IANA time zone; batch size 1..200;
`autoAssign` boolean; `autoAssignRule` one of `least_busy`, `near_rider` (R6, see "Return-trip pickups" below and `docs/contracts/return-trip-pickups.md`); `agedLevels` three whole hours 1..720, strictly increasing; target 1..240 h.
The batch size is enforced by `WarehouseService.buildBatch` ("A batch at this warehouse holds at most N parcels.").

**Aged parcels.** An open leg (any kind, age = hours since `createdAt`) that passes the warehouse's ages raises alert level 1, 2, 3
(`aged_alerts`, unique per task and level). Levels 1 and 2 notify the warehouse's active **supervisors** (the managers if there are none),
in-app and push (type `task`, opens the leg); level 3, the last, escalates to the warehouse **manager** and **every admin**. A leg first seen past
several levels records the lower ones silently and alerts once, at the highest. The job (`WarehouseOpsJob`, every `WAREHOUSE_OPS_SWEEP_MS`,
default 5 min, `0` = off, overlapping runs skipped) is idempotent: a level is claimed by inserting its row, so re-running, a second API instance
or a restart tells nobody twice. `aged:summary {hubId?}` (supervisors and above, admins) -> `{ levels, counts: [n1,n2,n3], byTask: { [taskId]: { level, alertedAt } } }`.
`warehouseOps:runNow {asOf?}` (`admin`, `admin_operations`) runs the job now; `asOf` moves the job's clock and is honoured **outside production only**
(smokes use it to age parcels without waiting).

**Return to seller** `aged:returnToSeller {taskId}` (supervisor or manager of the managing warehouse, admins): only a customer-bound leg
(`delivery`, `replacement_delivery`) that is `unassigned` or `assigned` and not in a run. The leg is closed (`failed`, `failureReason: 'Returned to seller'`)
and one `return_to_seller` leg per seller (their share of the order's goods, cancelled lines excluded) is opened from the warehouse
(`parentTaskId` = the closed leg), for staff or auto-assignment to give a rider. Idempotent per parcel. The order is **not** cancelled or refunded:
the admins ("Parcel returned to seller") and the customer ("Order update") are told; money stays with the admin tools.
-> `{ closed: TaskView, legs: TaskView[] }`.

**Auto-assignment.** When a warehouse has it on and is open (working day, between opening and closing in its zone), a new leg of kind `pickup`,
`delivery`, `return_pickup`, `return_to_seller` or `replacement_delivery` is assigned on creation to the **least busy** active rider of that warehouse:
fewest open tasks (`assigned`, `picked_up`, `in_transit`), ties to whoever was given fewer tasks in the last 24 h, then by name and id. It is an
ordinary assignment (same claim, audit as "Auto-assignment", the rider gets "New task assigned to you"; staff get no "Task to assign"). Transfers are
planned into runs and are not auto-assigned. Legs that waited (closed hours, switch off) are given out by the job once the warehouse is open.

**Return-trip pickups (R6 / T3, rule `near_rider`).** A warehouse may choose the rule `near_rider` (default stays `least_busy`; it also needs `autoAssign` on).
It changes the choice of rider for two kinds only, `pickup` (seller packages) and `return_pickup` (a customer's returned goods): the clocked-in (shift
`on`) rider nearest to where the parcel is collected, measured from the nearer of their fresh last position and the last stop of their open legs, within
`returnTripRadiusKm` (default 3, 0.5..50) and with room for the leg's boxes in their bag (`bagCapacity` by vehicle type; 12 for a bicycle, scooter,
motorbike or other, 40 car, 200 van or truck, 12 for a rider with no vehicle record). Nobody qualifies: the least busy rider with room. A seller pickup
also waits for the seller's "Package Ready" (`readyAt`) under this rule; `markSellerReady` then gives it out. Express, transfers and customer deliveries are
untouched (`least_busy`), but since R7 / F2 **every** auto-assigned leg kind (`return_to_seller` and `replacement_delivery` included) only goes to a rider with room in the bag, and a leg with its siblings is given together or not at all; with no room it stays for the desk (`docs/contracts/return-trip-pickups.md` 3a). The warehouse still decides: riders never claim from a pool. `hubSettings:get/update` carry `returnTripRadiusKm` and
`bagCapacity` (`{ bicycle, scooter, motorbike, car, van, truck, other }`, a patch may name only the types it changes). Full rules, the trigger after a
rider's last customer leg, the sweep step `return_trip`, `warehouse:pickupSuggestions`, the extra fields of `logistics:riders` / `warehouse:riders` /
`rider:assignment` / `rider:tasks`, the rider notice and the errors: `docs/contracts/return-trip-pickups.md`.

**Analytics** `analytics:legs {hubId?, from?, to?}` (managers, admins; `from` / `to` as `YYYY-MM-DD` UTC days, default the last 30 days, at most 366 days):
`{ hubId, range, targetHours, onTime: { deliveries, onTime, late, ratePct }, legs: [{ kind, completed, failed, avgHours, avgTransitMinutes }], riders: [{ riderId, name, completed, failed, successRatePct }], totals: { completed, failed, voided } }`.
A leg belongs to the warehouse that manages it. On time = a customer delivery handed over within the warehouse's target of the leg opening. A leg closed by
the system or staff (order cancelled, seller cancelled, returned to seller, missing from a run) counts as `voided`, not as the rider's failure.

Migration `1793200000004-WarehouseOps` (`hub_ops_settings`, `aged_alerts`; QueryRunner API, MySQL + SQLite). Notifications added (French in `localize.ts`):
`Aged parcel`, `Parcel escalated`, `Parcel returned to seller`.

## 15. Delivery time: preparation + transit (migration `1793450000001-DeliveryPrepSplitExpress`)

**Delivery time = the seller's preparation time + the platform's transit time for the route.**

- `products.prepDays` (0–30, default 2) is the seller's preparation time. The store's `handlingDays` (0–14) is added on top. The platform adds
  `localDeliveryDays` (hub -> customer, default 1) plus the days a seller's parcels spend on lanes (`ceil(transitHours / 24)`) or, with no lane
  transit, the inter-city allowance when that seller crosses cities. Express (§17) uses `expressDeliveryDays` instead of the local + lane days.
- **Per seller**, then the slowest wins: `estimateDays = min(30, max over sellers of (prep_s + handling_s + route_s))` with
  `prep_s` = that seller's slowest product, `route_s = localDeliveryDays + extra_s`. A slow-preparing local seller and a quick far one are not
  added together. The quote's `prepDays` of the deciding seller is its product preparation **plus** its handling (the days until the parcel is handed over).
- `orders:create` stamps `estimatedDeliveryDate = today (Kinshasa) + estimateDays`: the same date `delivery:quote` returned, which clients should show.
  It also stores `orders.deliveryMode` (`'standard'` or `'express'`, §17).
- **Product payloads** (every listing the API serves): `prepDays`, `sellerHandlingDays` (unchanged), `totalDeliveryDays = min(30, max(1, prep + handling + local))`,
  and the **legacy** `deliveryDays = min(30, max(1, prep + local))` (no handling) which the web wizard and older apps read and send back, so a save
  round-trips exactly. Both are clamped to at least 1 even with `localDeliveryDays = 0`. `sellerExpressDelivery: boolean` is served too (stores
  with `sellers.expressDelivery` on; the toggle is `sellers:update { expressDelivery }`, §17).
- **Writes** (`products:create` / `products:update`, CSV import): `prepDays` (0–30) wins. A legacy `deliveryDays` (1–30, same error as before) is
  converted to `prep = clamp(deliveryDays - localDeliveryDays, 0, 30)` and ignored when `prepDays` is also sent. `products.deliveryDays` is still
  written (`prep + local`, at least 1). Error: `Preparation time (days) must be a whole number between 0 and 30.`
- **CSV import** gets a `prepDays` column (aliases: `prep`, `preparation`, `delaipreparation`, `prepjours`, `joursdepreparation` …; the template uses `prepDays`).
  The old `deliveryDays` / `delai` columns still work and are converted.
- Migration: `products.prepDays` int default 2, backfilled `CASE WHEN deliveryDays > 1 THEN deliveryDays - 1 ELSE 0 END` (1 -> 0, 4 -> 3, 30 -> 29; the
  platform's default transit is 1 day). It also adds the columns the next release uses: `sellers.expressDelivery` (bool, false), `orders.deliveryMode`
  (varchar 16, `'standard'`), `order_items.deliveredAt` / `deliveryTaskId` (null), `delivery_tasks.sellerIds` (simple-json text, null = a legacy
  leg that carries everything) and the index `IDX_delivery_tasks_kind_status`. Nothing reads or writes them yet except `prepDays` and `deliveryMode`.

## 16. Split delivery: one open customer leg, merged while it waits, the rest after a time limit

**Owner's rule.** A multi-seller order waits at the destination warehouse for every seller's parcel. Once the **oldest waiting parcel** has been there
longer than `splitDeliveryAfterHours` (default 24; 0 = never), the parcels that arrived are delivered and the rest follows later.

**One open customer leg per order** (`CUSTOMER_KINDS` in `leg-rules.ts`, `['delivery', 'express']`; every place that
asks "is this the delivery to the customer?" reads that list).
- A customer leg records `delivery_tasks.sellerIds` (`null` = a legacy leg, created before this release, that carries everything) and its cargo (`itemsJson`) is
  **the live, not yet delivered lines of those sellers**, read from `order_items` (a multi-seller leg no longer carries the first seller's items only).
- While the leg is `unassigned` or `assigned` (and not in a run), parcels that reach the destination are **merged** into it: `sellerIds` and cargo are
  updated, `task:updated` is pushed, and an assigned rider is told **"Task updated"**. While it is `picked_up` / `in_transit`, arrivals wait. When it is
  delivered, or failed and planned again, the next pass plans the next leg.
- `completesOrder` is **computed**, never stored: every live line that no *other* leg delivered belongs to one of the leg's sellers (a legacy leg always
  completes). It changes when the rest merges in or another seller cancels. **Only a leg that completes the order moves the order status**
  (`shipped` / `out_for_delivery` / `delivered`); a partial leg tells the customer about its part. A leg that finishes the order of a split order
  also happens when the last waiting parcel is cancelled after the others were delivered: the order is then marked delivered.
- **Planning** (`progressChain` → `planCustomerLeg`) runs inside `withOrderLock(orderId)` (`common/order-lock.ts`): an in-process queue per order (one API
  instance, ARCHITECTURE.md) plus a transaction that takes `SELECT … FOR UPDATE` on the order row (MySQL; moved there from `disputes.service`). It reads the legs
  and lines, decides from the current state and creates or merges the leg in that transaction; announcements, pushes and notifications run **after the
  commit**. Two scan-ins, a scan-in and the sweeper, or a seller cancel and a scan-in therefore make exactly one leg.
- **The sweeper** `planWaiting(now)` is step 3 of the 5-minute `WarehouseOpsJob.run` (after the aged-parcel sweep and auto-assignment). Candidates: orders
  with a scanned-in order-flow parcel at their destination, no open customer leg and a live line still undelivered (200 per pass, oldest first). Each goes through the same locked
  planning, so it starts a partial leg once the oldest waiting parcel is older than the limit, and it also **heals** "every parcel arrived but no leg
  exists" (a scan-in that failed half way). It is idempotent. `warehouseOps:runNow { asOf?, only? }` (`asOf` outside production only) replies
  `{ aged, autoAssigned, split }` (`split` = customer legs the pass created); `only` is a list from `'aged' | 'assign' | 'split'` (default all), so a test that ages every parcel can leave the split step out.
- **Proof code.** A new leg gets a new code; a retry or a merge keeps it. `orders:deliveryCode` and `codeForOrder` return the code of the **open** customer leg
  (the order status no longer gates it), and the customer sees the rider **only** while a customer leg (`delivery` or `express`) is `picked_up` / `in_transit` (after a partial leg is delivered the rider is gone although the order still reads `shipped`); the order-status rule is only a fallback for orders whose customer legs are all legacy (`sellerIds` null) or not planned yet. The code is likewise the open customer leg's only.
- **Lines.** Delivering a customer leg stamps its lines `deliveredAt` + `deliveryTaskId`. `fulfilment` stays `received` (old clients test it), and a seller's
  `packageStatus` can now be `delivered`. Returns still open only when the whole order is `delivered`, and seller payouts and the return window still
  wait for the whole order (finance clears per order; per-part clearance would need per-line return windows).

**Failures.**
- Below the attempt limit the leg is re-planned (same code, `attempts + 1`, everything now at the warehouse); the order status is not touched when anything was delivered
  or the leg does not complete the order, and the customer's message does not offer to cancel.
- At the limit on a leg that does not complete the order (or on any leg once something was delivered) the order is **not** cancelled: `cancelLines()` (taken out of `sellerCancel`)
  cancels only the leg's lines (reason `Could not be delivered`), refunds prepaid money to the wallet (ledger kind `cancellation`) and restocks;
  a `return_to_seller` leg per seller (`parentTaskId` = the failed leg) carries the goods back from the warehouse; the customer gets "Items could not be delivered";
  the parcels still waiting are planned as usual, and an order with nothing left to deliver is delivered. A whole-order leg that fails at the limit with nothing delivered cancels the order as before.
- **Cancel and refund guards.** Once part of an order reached the customer and the rest has not (some live line with `deliveredAt`, another without), `orders:cancel`, `orders:adminCancel` and
  `orders:refund` are refused with `Part of this order was already delivered. Contact support to stop the rest.` A fully delivered order is not "partial": it refunds as a return, as before.

**Elsewhere.** `returnToSeller` (aged parcels) sends back the leg's cargo only; the stock dispatch takes only the leg's products when `sellerIds` is set; sellers see only the customer
legs that carry their parcel (`orders:list` tracking, `legs[]`); `rider:tasks` shows the leg's lines and `order.partial`; the customer's tracking `legs[]` on a customer leg carry
`sellerIds`, `items` and `completesOrder`.

**Customer order view.** Every order the customer gets (`orders:list`, the `order:updated` push) carries `partiallyDelivered: boolean`: true when some live line has `deliveredAt` and another live line does not (cancelled lines ignored; a fully delivered order is simply `delivered`).

**Analytics (known).** Analytics count **legs**: a split order is counted once per customer leg in the delivered / failed / on-time figures and in the per-rider counts. Orders delivered
are not de-duplicated in this release.

## 17. Express delivery: the seller's rider goes straight to the customer

**Owner's rule.** When the seller and the customer are in the **same commune** and the seller has switched express on, a rider goes **straight from the seller to the customer**,
skipping the warehouse. It is applied **automatically** when an order qualifies; the customer is not asked and cannot refuse it.

**Eligibility** (`RoutingService.expressFor`, decided at `delivery:quote` and again at `orders:create`, recorded in `orders.deliveryMode`; planning never decides again). All of:
1. `expressDeliveryEnabled` is `'true'`;
2. exactly **one seller** on the order, with `sellers.expressDelivery` on;
3. the seller has a **pickup area** and a **pin**, and the customer's address has a **pin** (without both there is no distance);
4. **same commune**: the commune above the seller's pickup area (`ancestorAt(…, 'commune')`) is the commune above the delivery area (an area with no commune above it never qualifies);
5. one warehouse manages both ends (origin hub = destination hub) and **neither end is a stand-in** (`fallback` null: the covering warehouse has riders);
6. distance seller pin -> customer pin ≤ `expressMaxKm` (0 = no limit).

Anything else is a **standard** order, exactly as before.

**Fee.** `min(expressMaxUsd, expressBaseUsd + expressPerKmUsd × km)`, km = haversine **seller pin -> customer pin**, rounded to cents. No transfer fee and **no flat area fee**
(`feeOverrideUsd` is ignored and quoted `null`). **Estimate.** `prep + handling + expressDeliveryDays`, counted from the managing warehouse's **next working moment**
(`hub_ops_settings`: today at opening time when it has not opened yet, else the next working day's opening; the current moment while it is open), so a 21:00 order with 0 days is not "today".

**`delivery:quote`** (changed fields on an express quote; every existing field keeps its meaning): `deliveryMode: 'express'`, `express: true`, `transfer: false`, `transferUsd: 0`,
`hops: []` on the origin, `extraDays: 0`, `feeOverrideUsd: null`, `distanceKm` = seller -> customer, `routeDays` = `expressDeliveryDays`, `estimatedDeliveryDate` = what `orders:create` stamps.
A standard quote has `deliveryMode: 'standard'`, `express: false`.

**`orders:create`** records `orders.deliveryMode` and the route with **destination hub = origin hub = the managing hub** (`originBySeller[seller]` = `routeBySeller[seller][0]` = that hub),
so after-sale (returns, replacements) runs through it.

**The `express` leg** (`planOrder` → `planExpress`, one per order; `planOrder` is idempotent over existing order-flow `pickup` **or** `express` legs):
`hubId` = the managing hub, `fromHubId`/`toHubId` null, `sellerId` = the seller, `sellerIds` = [seller], cargo = every line (it always completes the order),
a 4-digit code, the proof photo, and the same statuses as a delivery leg. It is in `CUSTOMER_KINDS`, `CODE_KINDS`, `PROOF_KINDS` and `AUTO_ASSIGN_KINDS`, an order-flow kind, **not** in
`OUTBOUND_KINDS` (nothing to scan out) and **not** in `RETURNABLE_KINDS`: `aged:returnToSeller` answers `An express parcel is still with the seller. Cancel the order instead.`

**Lifecycle.**
- Created with the order but **held back**: it is not auto-assigned, and staff are not asked to assign it, until the seller marks the package ready. `orders:sellerReady` / `markSellerReady`
  find the seller's `pickup` **or** `express` leg, stamp `readyAt`, tell the warehouse ("Parcel ready for pickup") and auto-assign it when the warehouse uses auto-assignment
  (the sweeper's `autoAssignWaiting` skips an express leg with no `readyAt`). **Aged-parcel alerts count from `readyAt ?? createdAt`** (preparation days are not an alarm).
- Rider assigned: order -> `processing` (the seller also gets the task push over `task:updated` and the existing `Pickup scheduled`). `picked_up` -> order `shipped`;
  `in_transit` -> `out_for_delivery`; `delivered` -> `delivered`.
- **On `picked_up` (the rider collected it):** the seller's lines become `received` (the seller can no longer cancel what the rider holds) and the seller is told **`Package collected`**
  (`<ref>: the rider collected your package and is taking it to the customer.`).
- On `delivered`: the code (when required) is checked (the shared customer-leg path), the lines get `deliveredAt` + `deliveryTaskId` and the order is finished. While it waits, a seller part-cancel recomputes what the leg carries.
- `codeForOrder`, `resetCodeLock` and `repeatDelivered` work on `express` through `isCustomerKind`; the customer sees the rider while the leg is `picked_up` / `in_transit`.

**Failure (C4).** The rider fails the leg:
- **before collecting** (`pickedUpAt` null): the parcel is still with the seller, so the **same express leg opens again** (`attempts + 1`, same code, still ready, so auto-assigned straight away);
- **after collecting:** a **`pickup` leg for the same rider** is created, already `picked_up` (`toHubId` = `hubId` = the managing hub, `parentTaskId` = the express leg, the express cargo).
  Staff scan it in and the ordinary chain plans a **normal `delivery` leg** from the warehouse. The order **keeps its status** and the customer is not told they can cancel; this holds even
  at the attempt limit (an order is never cancelled around goods in a rider's hands). The delivery leg's `attempts` = 1 + the converted express leg's `attempts` (the failed attempt
  counts), then it is retried and gives up like any delivery.
- At the limit **before collection** the order is cancelled and refunded as for any delivery (the goods are still with the seller).

**Store toggle.** `sellers:update { expressDelivery: boolean }` (a storefront key, `touchesStorefront`; the same `storefront` permission as vacation and handling). Needs a pinned pickup location
(a pin sent in the same request counts): `Pin your pickup location on the map (Store settings) before offering express delivery.`; a non-boolean is `Express delivery must be true or false.`
Clearing the pin switches express off. `expressDelivery` is in `sellers:mine`, `seller:updated`, the admin seller views and the public `sellers:storefront.seller`, and products carry `sellerExpressDelivery`.

**Notifications (French in `localize.ts`).** New: `Package collected` (seller). Existing and reused: `Pickup scheduled` (seller), `Parcel ready for pickup` (warehouse), `Rider assigned`,
`Delivery update`, `Delivery attempt failed`. `kindLabel('express')` = `express delivery` (French `livraison express`).

**What clients must handle.** The new leg `kind: 'express'` (rider app: it meets the customer, needs the code and the proof photo, and its pickup end is the seller: `from.type === 'seller'`;
web rider portal `RIDER_FINISHED`; the customer journey); `orders.deliveryMode`, the quote's `deliveryMode` / `express`; `sellerExpressDelivery` and `expressDelivery`; the new errors above and the `An?`
status-error pattern; a rider's task list can show a `pickup` leg that is already `picked_up` (an express parcel coming back). Keep `expressDeliveryEnabled` `false` until those clients ship.

## 18. Parcels, labels and scans (migration `1793470000001-ParcelLabelsAndScans`)

**Owner's rule.** The rider scans every parcel, one by one, at the customer and at the warehouse, both when picking up and when delivering. The seller prints a KOMORIKO
label for every parcel when marking a package ready; the code on the label never changes from the seller to the customer. A package may be split into several boxes: each box has its own label ("1/3", "2/3", "3/3") and every box is scanned.

**Data.**
- `parcels` (`parcel.entity.ts`): `id`, `code` (UNIQUE: `PKG-` + 8 characters of `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`, so no 0 / O / 1 / I; random, collision checked, `parcel-code.ts`), `orderId`,
  `sellerId` (the same key as the pickup leg's `sellerId`; null for a return parcel), `returnId` (the after-sale case id; null for a seller's parcel), `boxNo`, `boxCount`, `createdAt`, `voidedAt`.
  Parcels are never deleted: a replaced label is voided, so scanning it says so.
- `parcel_scans`: `id`, `parcelId`, `taskId` (the leg), `stage` (`pickup` | `dropoff`), `actorId`, `actorRole`, `hubId`, `at`, `manual` (typed code, or marked by hand), `reason` (staff mark); UNIQUE (`parcelId`, `taskId`, `stage`).
- The migration back-fills one parcel (`boxCount` 1) for every seller package that is `ready` / `received`, not delivered or cancelled, of an order that is still alive (idempotent, reversible: `down` drops both tables).
- The old per-leg desk code `PKG-<6 chars of the task id>` is **not** a physical label; the web desk still finds a leg with it, the 8-character codes are the real ones.

**What a leg carries** (`parcel-rules.ts` `cargoMatches`, pure): `pickup` / `express` / `transfer` the seller's boxes of the order (`task.sellerId`); `delivery` the boxes of its `sellerIds` (null = every seller's);
a return leg (`return_pickup`, `return_transfer`, `return_to_seller`) the return's own parcel (`disputeId` = `returnId`); replacement and exchange legs carry no labelled parcel. A leg with no parcel is complete on both stages (orders from before labels are not blocked).
Every leg view (`TaskView`: `rider:tasks`, `logistics:queue`, `task:updated`) now has `parcels: [{code, boxNo, boxCount, pickupScannedAt, dropoffScannedAt}]`, `pickupComplete`, `dropoffComplete`, `scanRequired`.

**Seller (`orders:sellerReady { orderId, boxCount? }`).** `boxCount` 1 to 20 (default 1) makes the labels; the answer is the task plus `labels: [{code, boxNo, boxCount, orderReference, storeName, destinationArea}]`, `boxCount`, `boxesLocked`.
A label carries the area (commune, city) and never the customer's phone or street. `orders:sellerLabels { orderId }` returns `{labels, boxCount, locked}` for printing / reprinting until the package is delivered
(`This package was delivered: its labels can no longer be printed.`; before ready: `Mark the package ready first: the labels are made then.`). `orders:sellerBoxes { orderId, boxCount }` changes the count **before the first pickup scan**: the old labels are voided
and new ones made. **C-parcel-boxes:** after a pickup scan the count is locked, in the service and in the seller portal: `The rider already scanned these boxes. Contact support to change them.`
`1 to 20`: `Boxes must be a whole number from 1 to 20.` A package or an order that is cancelled voids its labels.

**Returns.** `createReturnPickup` creates the return's parcel (one box, `sellerId` null, `returnId` = the case id; idempotent). The customer reads it with `parcels:forReturn { returnId }` -> `{code, boxNo, boxCount, orderReference}` or `null` before the pickup exists (the owner of the order, or staff); the apps show its QR and the line "write the code on the package".

**Rider (`rider:scanParcel { taskId | runId, code, stage, manual? }`).** The leg must be the rider's and open (same answer for missing and someone else's: `Delivery task not found.`); a `runId` covers every leg of a transfer run. Answers
`{parcels, pickupComplete, dropoffComplete, taskId, stage, code, scanned, total, already, required}`. A repeat of the same scan by the same rider is idempotent (`already: true`, nothing written). A drop-off needs the leg to be picked up. `rider:legParcels { taskId | runId }` returns the checklist.
Errors: `PKG-… is not part of this <pickup | delivery | transfer | express delivery | return pickup>.` / `PKG-… was already scanned.` (someone else scanned it on this leg and stage) / `PKG-… was cancelled; use the new label.` /
`That is not a KOMORIKO parcel code. Codes look like PKG-7KQ2M9XA.` / `Collect PKG-… first: this leg is not picked up yet.` / `This leg is already closed.` / `Stage must be pickup or dropoff.`

**C-parcel-scan: the enforcement** (setting `requireParcelScan`, public + writable, default **true**; Admin > Settings > Delivery model; unset counts as on). Enforced in the data layer (`ParcelsService.assertComplete`, called from `DeliveryService.updateStatus`, `LogisticsService.scanOut` / `onScanIn`, `RunsService.dispatch` / `receive`) and in the apps (buttons disabled with the counter):
- a leg cannot be **picked up** until every box of its cargo has a `pickup` scan for THIS leg (rider tap, desk hand-over, run dispatch);
- a leg cannot be **completed** until every box has a `dropoff` scan for this leg: the delivery to the customer (checked **before** the delivery code), express, a drop-off at a warehouse (staff scan-in) and a transfer run's receive;
- a run is counted as a whole; the refusal reads `Scan every parcel first: 2 of 3 scanned.` (the numbers vary);
- with the setting off scanning still records (and `required: false` is answered) but nothing blocks.

**Warehouse desk.** `logistics:scanIn { taskId | code, manual? }` and `logistics:dispatchTransfer` / `logistics:scanOut { taskId | code, manual? }`. With a `code` the server finds the leg from the box (`PKG-… is not due at your warehouse.` / `…is not waiting to leave your warehouse.` /
`A rider must collect PKG-… before it can be scanned in.` / `Assign a rider before handing PKG-… over.`), records the box's arrival (stage `dropoff`) or departure (`pickup`) and, when every box of the leg is in (or the rule is off), scans the leg in / hands it over; the answer carries `checklist` and `completed`.
A box of a transfer run only ticks the run's manifest. `logistics:markParcel { taskId, code, stage, reason }`: a supervisor, a manager or a desk admin marks a box scanned by hand for a damaged label (reason of 3 or more characters, audited as `parcel.marked_by_hand`, stored `manual` with its `reason`); operators and riders cannot
(`Only a supervisor or a manager can mark a parcel by hand.`). `logistics:legParcels { taskId }` is the desk's checklist.

**Not done / limits.** Replacement and exchange units are not labelled. Notices are not sent for scans. A return that spans several sellers carries one parcel and each `return_to_seller` leg scans it.

## 19. Same-day parcel groups: one box set (one QR per box) for several orders (migration `1793500000001-ParcelGroups`)

Owner decisions: one QR per SELLER + CUSTOMER + DAY (Kinshasa) + same address + same delivery mode, chosen by the seller; phase 1 = single-seller orders. The label prints the code, "Box n/N", the store, the destination AREA and every product x quantity with its options (never the street or phone). Scanning a box resolves its full address and contents server-side, role-scoped. ONE handover (proof) code per group's delivery.

**Model.** `parcel_groups` (`sellerKey`, `customerId`, `dayKey` Kinshasa, `daySeq`, `addressKey`, `deliveryMode`, `originHubId`, `destinationHubId`, `groupKey` = hash of those, `lockedAt`, `contentsRev`), `parcel_group_orders` (`groupId`, `orderId` UNIQUE: an order is in one group), `parcels.groupId` (+ `parcels.orderId` is the group's first order, the anchor) and `parcels.liveSlot` (`groupId:sellerId:boxNo` while live, NULL once void) with a UNIQUE index: one live box per slot. An order packed alone is a group of one; a multi-seller order is a group of one with `sellerKey` null and is never merged. The migration back-fills one group per order that already had labels (key `legacy:<orderId>`: the address is encrypted at rest, so no real key can be made in SQL; legacy groups never match a new order) and voids the later copy of any box the old double-click race had made twice (the scanned copy, else the oldest, is kept). **The group LOCKS at the first pickup scan of any box** (`lockedAt`): its orders and box count cannot change any more; a later same-day order opens a new group (`daySeq` + 1).

**Group key.** seller + customer + Kinshasa day of the order (`localDay`) + `addressKey` (street, commune, city normalised: case, accents, punctuation and "av./avenue/n°" ignored; map pin rounded to 0.0005 degrees, about 55 m) + delivery mode + origin and destination warehouse. Contents are derived live from the order lines (cancelled and `ext:` lines never appear); a change after labels were made bumps `contentsRev` ("reprint").

**Race and half-ready fixes (bug 8).** `orders:sellerReady`, `orders:sellerPack` and `orders:sellerGroupEdit` run in ONE transaction that holds the order locks (`withOrderLocks`, ids sorted): the boxes are made first and the lines are marked `ready` only then, so a failure leaves the order exactly as it was and is reported to the seller (nothing is swallowed); a double click or a second tab reads back the first one's boxes (the unique `liveSlot` index refuses a second live set in the data layer too). `orders:sellerBoxes` takes the seller key from the boxes themselves (no fallback to the first line). A package marked ready by the old code but with no labels is repaired by pressing "Package ready" again.

**Seller events** (the seller never gets the street or phone):
- `orders:sellerGroups { limit?=10 (max 50), offset?, q? }` -> `{ clusters: [{ key (opaque hash), dayKey, area, deliveryMode, orders: [{ id, reference, createdAt, customerFirstName, packageStatus: to_pack|partly_ready|ready, groupId|null, items: [{ name, nameFr, variant, variantFr, qty }] }] }], total, limit, offset }`. Paged on the server by cluster; only clusters of two or more single-seller orders in unlocked state.
- `orders:sellerPack { orderIds[] (max 30), boxCount? }` -> `{ labels, boxCount, locked, groupId, orders: [{orderId, reference}], contentsRev, tasks: [{orderId, taskId}] }`. Marks every order ready, makes ONE box set. Refused with the literal copy when the orders differ ("These orders cannot share a label: they differ in customer, day, delivery address or delivery mode."), when one has several sellers, or when one is already in a collected group.
- `orders:sellerGroupEdit { groupId, add?[], remove?[], boxCount? }` -> the same set. Before the first pickup scan only; an order taken out gets a set of its own.
- `orders:sellerLabels { orderId | groupId }` and `orders:sellerBoxes { orderId | groupId, boxCount }` accept `groupId`. `orders:sellerReady` answers `groupId`, `orders`, `contentsRev` as well.
- `orders:sellerList { id }` (an order id or reference) opens one order from the server (the detail and label pages no longer depend on the first 200 orders).
- A label is `{ code, boxNo, boxCount, orderReference, orderRefs[], storeName, destinationArea, contents: [{ name, nameFr?, variant|null, variantFr?, qty, orderReference }], groupId, contentsRev }`. The QR is still the bare `PKG-XXXXXXXX` code.

**`parcels:resolve { code }`** -> `{ code, boxNo, boxCount, voided, storeName, destinationArea, destination: { area, address|null, phone|null, recipient|null }, contents[], orders: [{orderId, reference}], group: { id, orders, locked, contentsRev }|null, legs: [{ id, orderId, orderReference, kind, status }] }`. Role-scoped, and the same `Parcel not found.` for a box that does not exist and one that is not yours: a **rider** resolves boxes of THEIR legs (the street, phone and recipient only when they hold a customer delivery/express leg for it, never at the pickup), **warehouse staff** boxes on a leg that starts, ends or is managed at their warehouse (full address), an **admin** any box (address and phone only for the roles that read orders in full: `orderAudienceOf`; marketing is refused), a **seller** their own boxes (area only). `parcels:forOrder { orderId }` (admin, and staff of a warehouse a leg of the order touches) -> `{ orderId, sets: [{ groupId, orders[], locked, contentsRev, contents[], boxes: [{ code, boxNo, boxCount, voided, storeName, pickupScans, dropoffScans, lastScanAt }] }] }` (the Parcels section of the admin order page).

**Legs stay per order; scans fan out.** A box of a group is part of the leg of every order in the group (`cargoMatches` still decides by seller, `orderId` is matched against the group's orders). A scan (`rider:scanParcel`, `logistics:scanIn { code }`, `logistics:dispatchTransfer { code }`, `logistics:markParcel`) is recorded on the leg AND on the sibling legs of the other orders of the group (same kind, open, and for a rider scan the same rider; for a desk scan the legs the same scan fits). `logistics:scanIn { code }` / `dispatchTransfer { code }` also scan in / out the sibling legs the scan completed. `rider:legParcels` / `rider:scanParcel` answer ONE line per box (a box two sibling legs share counts once; it is scanned when every leg has it), so "2 of 3 scanned" is per box. `requireParcelScan` still counts per leg and passes for every sibling after one scan.

**Sibling legs are assigned together.** `logistics:assign` and auto-assignment give the same-kind open legs of the sibling orders (same warehouse, not in a run) to the same rider; the rider app shows them as one stop ("N orders, same address"). **One shared proof code**: a new customer (delivery/express) leg takes the handover code of a sibling order's open leg; the customer's `orders:deliveryCode` is therefore the same for every order of the group, and the rider enters it once per leg (the same digits).

**Contents everywhere.** `CargoLine` (`delivery_tasks.itemsJson`) now carries `variant` (the size/options label, null for "Default") and `variantFr`; legs created earlier get them from the order line when served. `TaskView` (`task:updated`, `delivery:list`, `logistics:queue`, `rider:tasks`, ...) gains `parcelContents: [{ name, nameFr?, variant, variantFr?, qty, orderReference }]` and `parcelOrders: [{ orderId, reference }]` (the contents of the whole box set the leg's boxes belong to; empty for a leg without labelled boxes); a checklist (`rider:legParcels`, `rider:scanParcel`, `logistics:legParcels`, the staff scan answers) carries `contents` and `orders` the same way; a box line has `groupId`.

**Rider app (Phase B) needs:** show `items[].variant` and the leg's `parcelContents` on the task card, detail and run card; group legs that share a `parcelOrders` set and the same rider into one stop; after any box scan show `contents` from the answer; on a camera scan of a box that is not on the open leg, call `parcels:resolve` to say what it is (or "not found"); the delivery code is the same for sibling deliveries (ask once, send it with each leg); keep reading `orderReference`/`parcels[]` as before (old builds keep working: every field was added, none renamed).

**New server errors** (French in `error-fr-exact.ts`, `error-fr-rules.ts` and `web/src/lib/api-errors.ts`): "Choose at least one order to pack.", "Pack at most N orders at once.", "These orders cannot share a label: they differ in customer, day, delivery address or delivery mode.", "A rider already collected these boxes. The orders in them cannot change; pack the other orders in a new set." (also prefixed with the order reference), "Orders with several sellers keep their own labels: they cannot be packed together.", "A label set needs at least one order.".

Constraint sites (`// C-nn` in code): C-parcel-race (`ensureBoxes`, `withOrderLocks`, unique `liveSlot`), C-parcel-ready (`packOrders`: boxes before ready), C-parcel-group (`packGroup`: same key, unlocked, single seller).
