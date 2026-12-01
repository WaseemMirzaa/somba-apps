# Demo data: add it, use it, remove it

This puts a complete set of test data on a running KOMORIKO server, so you can try the customer app and the seller portal (and the admin and warehouse portals) with real-looking stores, orders and messages.

- It only **adds**. It never wipes anything, never touches your real admin, your real warehouse or the geography, and never changes a setting, with two opt-in exceptions: `--with-express` switches express delivery on (see "Express delivery" below) and `--with-incentives` switches rider incentives on (see "Rider incentives" below). **Both change the whole platform, and the removal does not switch them back.**
- Run it twice and the second run adds nothing.
- One command removes it again, and leaves your real customers, orders and stores exactly as they were.

**Remove the demo before real orders start.** While it is installed the second demo warehouse (Entrepôt Maluku, démo) serves the commune of Maluku, so a real customer pinned there is routed to it.

**While the demo is installed, real visitors can see it.** The demo stores and products show in the shop, and a real customer could add a demo product to a cart. The demo also sends notices to your real admins (new orders, new products to review). Install it for testing and remove it before you launch.

**The demo super admin (`admin.super@demo.komoriko.test`) can do everything, including creating staff. Remove the demo before launch.**

Everything the demo creates belongs to an account with an e-mail ending in `@demo.komoriko.test`. That is how the removal finds it.

A server seeded before the rename to KOMORIKO has its demo accounts on `@demo.sombateka.test`. The next `seed-demo.sh seed` moves them to `@demo.komoriko.test` (same name before the @, same passwords, no second set of accounts) and writes the new addresses to `/etc/somba/demo-credentials.txt`. The removal and `seed-demo.sh code EMAIL` accept both domains.

## Before you start

- The server was deployed with `deploy/droplet-deploy.sh`, which already ran the bootstrap (settings, categories, geography, the launch warehouse "Entrepôt Kinshasa", your admin). If not, the script stops and tells you.
- The demo is written for the live settings: verified account needed to check out, pinned addresses, seller pickup pin, product moderation, delivery code, split delivery after 24 hours. It does not change them. If one differs, it prints a warning and goes on.
- It pays every demo order with the **wallet**. No card, no mobile money.

## Commands (on the server, as root, in this order)

**First deploy `main` with this change.** `seed-demo.sh` runs the compiled code in `/opt/somba/api/dist`, so a plain `git pull` is not enough (it does not rebuild). Run the normal deploy, the same one you used before. It is safe on a server that already runs: your admin is left unchanged, secrets are kept, data is kept.

```bash
curl -fsSL https://raw.githubusercontent.com/waseemmirzaa/somba-apps/main/deploy/droplet-deploy.sh -o deploy.sh
DOMAIN=komoriko.com ADMIN_EMAIL=<your admin e-mail> bash deploy.sh
```

Then, from the same shell:

```bash
bash /opt/somba/deploy/seed-demo.sh  # add the demo (about 30 seconds); reloads the API at the end
sudo cat /etc/somba/demo-credentials.txt   # every account, its password, its two-factor key
```

| What you want | Command |
|---|---|
| **Recommended for a full demo**: add it with express orders and the rider Earnings card | `bash /opt/somba/deploy/seed-demo.sh --with-express --with-incentives` |
| Add the demo and also switch **express delivery** on (see "Express delivery") | `bash /opt/somba/deploy/seed-demo.sh --with-express` |
| Add the demo and also switch **rider incentives** on (see "Rider incentives") | `bash /opt/somba/deploy/seed-demo.sh --with-incentives` |
| Give every demo account a new password | `bash /opt/somba/deploy/seed-demo.sh reset` |
| Choose the password yourself (12+ characters) | `DEMO_PASSWORD='your-long-password' bash /opt/somba/deploy/seed-demo.sh reset` |
| See the current two-factor code of an account | `bash /opt/somba/deploy/seed-demo.sh code seller.a@demo.komoriko.test` |
| See what a removal would delete (changes nothing) | `bash /opt/somba/deploy/seed-demo.sh remove` |
| Remove the demo | `bash /opt/somba/deploy/seed-demo.sh remove --yes` |
| Refresh the dates (see "Time") | remove with `--yes`, then add again |

**Fresh clock on a server seeded before.** A second run is a top-up: it adds what this version added and leaves what is there. The new orders are dated from today while the older demo is dated from the day it was first added, riders' rounds, shifts and suggestions from that first run may be stale or already finished by testers, and the earnings step may turn what testers did since into paid or pending lines. For one coherent clock on a server that already holds the demo: `bash /opt/somba/deploy/seed-demo.sh remove` (a dry run: read the blockers), then `remove --yes`, then `seed-demo.sh --with-express --with-incentives`. The removal deletes the credentials file, so the new run writes **new passwords** (or set `DEMO_PASSWORD` for a chosen one): tell anyone who had the old ones.

Customers and store owners share one random password (the one you may hand to a client). Staff (all six admins, warehouse, riders) share a different one. `DEMO_PASSWORD` instead sets one password for everyone.

The credentials file is readable by root only (mode 600). It is never in git and never printed by the script. Run the add again later and accounts that exist keep their password; only `reset` changes them.

**Two-factor is OFF on every demo account by default**: a client signs in with the password only. Running the seed again also switches it off on accounts that had it from an earlier run.

To get two-factor on the demo (all six admins and the store owners A, B, D, E, F, G, H), run `bash /opt/somba/deploy/seed-demo.sh --with-2fa`. Those accounts then need the six-digit code from an authenticator app: choose "enter a setup key" and paste the `totp_key` of that account (time based, 6 digits), or run the `code` command above. The `recovery_codes` in the file work once each instead of a code.

If you switch on the platform rule "staff two-factor required" while the demo has two-factor off, the demo admins are asked to enrol at their next sign-in. Seed with `--with-2fa` first if you want them ready.

## What it creates

- **44 accounts** (unchanged by the latest additions): 18 customers (ten from before, eight more that look like real people, see "Customer app: what each demo customer can show"), 6 admins (one per department plus the super admin), warehouse manager, supervisor and operator, two riders (one of them mid-round), a supervisor and a rider for a second demo warehouse, 8 store owners and 5 team members of store A.
- **8 stores** and **45 listings** in every state, in 8 categories, with **114 pictures** (about 7.4 MB: Unsplash photos, drawn logos and drawn customer avatars, credits in `deploy/demo/images/CREDITS.md`).
- **About 120 orders** (all of them with express delivery and a mobile-money sandbox on; fewer without, see "Customer app: what each demo customer can show") in every state, with their legs, riders and warehouse scans, wallet payments, refunds, returns, an exchange, a replacement, a dispute, 16 reviews (8 with photos), questions, chats (with photos), support tickets, a payout, campaigns, a flash sale, promo codes, banners, fraud alerts, warehouse incidents and stock. Twelve of them are the "orders to process" of the next section: work waiting for each active store, a split delivery and a failed attempt.
- **Warehouse and rider additions (round 8)**: about 124 orders (four more, **M1-M4**, to the Maluku depot), **transfer runs** between Entrepôt Kinshasa and Entrepôt Maluku (one closed, one on the road, one planned, and a parcel waiting for a run), a **delivery through a run with its return coming back**, a **proof of delivery** (photo and signature), a **batch** in the batch builder's history, **aged-parcel alerts** (written so the server never pages a real admin), **vehicles**, **documents**, **shift history**, a **payout number**, two **rider payouts** (one paid by mobile money, one failed), a **clawback adjustment**, and **support tickets** from riders and from warehouse staff.
- A second warehouse, **Entrepôt Maluku (démo)**, that serves only the commune of Maluku, so one order can travel between two warehouses. It is the only change near real routing: a real customer pinned in Maluku would be routed to it while the demo is installed.

## Both languages (English and French)

Every demo record that people read exists in **both languages**, so the apps and the web show French in French mode and English in English mode, with or without a Google Translate key on the server:

- **Products** (title, description, option labels such as Taille / Couleur), **stores** (description, returns and shipping policy), **banners**, **campaigns** and **flash sales** are written in English and get their French as an **author** row (the same kind a seller types by hand, never a machine row, so nothing is billed and the "Translated automatically" badge does not appear on them).
- **Reviews, store replies, questions, answers and chat messages**: each text is in the language its demo author uses (Jean-Baptiste writes French, the others English) and the **other language is stored next to it** (`translations` rows `review` / `review_reply` / `question` / `answer` / `chat_message`, field `text` or `reply`), so a reader can switch language without a translate call.
- **Notices** that quote a person's words (a new review, a question, a return reason...) or name a product get a French body that has the quote and the product name in French.

How it works: `seed-demo.ts` runs the real services (they write one language), then `demo/demo-bilingual.ts` adds the other language from `demo/demo-texts.ts` (every demo sentence with its twin) and from the catalogue. It only **adds**: a row is inserted when none exists for that record, field and language, so text a person edited, a French row a person wrote or one Google produced is never replaced, and a second run adds nothing ("both languages: 0 author row(s) added").

Adding a demo text (a new review, message, note...) without its twin in `demo-texts.ts` fails `demo-bilingual.spec.ts`; the seed prints `! no twin in demo-texts.ts for ...` for a text it does not know.

Not stored in two languages, because the data model has no second-language field for them: promo and coupon descriptions, and the free text inside returns, disputes, exchanges, replacements and warehouse notes. The notices about them show the French of the sentence around the quote, and the quote itself in French (the demo texts are in the table).

### One-off: bring French to a server that was seeded before this change

The products and other records "were already there", so the older seed skipped them and French never arrived. After deploying the version with `demo-bilingual.ts` (the normal deploy, see "Commands"), on the server as root:

```bash
bash /opt/somba/deploy/seed-demo.sh        # idempotent top-up: adds the missing French/English author rows (about 30 seconds); reloads the API
```

The summary line says how many rows were added (`✓ both languages: N author row(s) added`). It touches only demo records, never overwrites a row that is already there, and costs nothing (no translation call).

Then, for **any other record** (a seller's own products, categories, stores, banners, campaigns that has no French or English yet):

```bash
sudo -u somba bash -c "cd /opt/somba/api && npm run translate:backfill:prod -- --dry-run"   # how many records and characters, and the cost: writes nothing
sudo -u somba bash -c "cd /opt/somba/api && npm run translate:backfill:prod"                 # queues them and translates (needs the Google key, see set-secret.sh)
```

The dry run prints the provider, the records per type, the characters and the estimate. Google Cloud Translation costs about **US$ 20 per million characters**, so the demo-sized catalogue (a few thousand characters) is a few cents, and a 1,000-product shop with 500-character descriptions is about US$ 10. A daily character limit (`TRANSLATE_DAILY_CHAR_LIMIT`, default 300,000) applies; what does not fit stays queued and the API's own 60-second sweeper finishes it the next day. The backfill only fills the missing language of products, categories, stores, campaigns, flash sales, banners and broadcasts; it never touches an author row. Reviews, questions and chat messages are translated when written or on demand instead.

## Orders to process, per store

These orders are made through the real order service (basket, wallet payment, pickup legs, notices), so the seller portal, the customer app, the rider app and the warehouse desk all show them. Each customer's basket is different from their other baskets, and every order belongs to a demo customer, so the removal takes them out. Sign in as the **store owner** (`seller.a`, `seller.b`, `seller.c`, all `@demo.komoriko.test`) and open **Orders**; the customer is in the second column.

| Store | Order (customer) | What to try |
|---|---|---|
| **A** Maison Kinshasa (`seller.a`) | Honey, 2 jars (`reviewer.1`, Limete) | Paid and waiting. Open it and press **Package Ready**. The pickup leg then waits for a rider (warehouse desk, or `rider`). |
| | Solar lantern + football (`reviewer.2`, Kalamu) | Two lines, waiting. Press **Cancel items**, tick one line, give a reason: only that line is cancelled, restocked and refunded to the customer's wallet; the other line carries on. |
| | Wooden building blocks (`reviewer.3`, Bandalungwa) | Already marked ready. Its pickup leg waits for a rider: as the warehouse supervisor assign `rider`, or sign in as `rider` and follow the task. |
| **B** Limete Grossiste (`seller.b`) | Hibiscus tea, 3 (`reviewer.4`, Kintambo) | Waiting: **Package Ready**. |
| | Storage bins + notebooks (`reviewer.1`, Limete) | Two lines: **Cancel items**. |
| | Steel water bottle, 2 (`customer.fr`, Ngaliema) | Already marked ready, waiting for a rider. |
| **C** Ndolo Électro (`seller.c`) | Electric kettle (`reviewer.2`, Kalamu) | Waiting: **Package Ready**. |
| | Stand fan + USB charger (`reviewer.3`, Bandalungwa) | Two lines: **Cancel items**. |
| | Steam iron (`reviewer.4`, Kintambo) | Already marked ready, waiting for a rider. |

No demo store needs a code unless the seed ran with `--with-2fa` (then stores A and B do; store C never has two-factor).

### Split delivery (stores A and B in one order)

The warehouse delivers what has arrived once a parcel has waited longer than **Split delivery after (hours)** (default 24, setting `splitDeliveryAfterHours`; 0 means never). Two orders show it:

| Order | Where to look | What you see |
|---|---|---|
| Planner + bath towel (`customer.full`, Gombe) | `customer.full`: **Orders**, open it, the 4-digit code. `seller.a`: the order. `seller.b`: the order. `rider`: **Tasks**. | A's parcel (the planner) reached the warehouse more than 24 hours ago, so a **partial delivery** left with `rider` alone, with its own code. B's parcel (the towel) is still on its way to the warehouse and will get its own leg later. |
| Football + cassava flour (`customer.fr`, Ngaliema) | `customer.fr`: **Orders**, the order is delivered. `seller.a` and `seller.b`: both packages show delivered. `admin.operations`: the order shows two delivery legs. | Both parts were delivered, on two legs about a day apart, each with its own code. |

Try it live: as `warehouse.operator` scan in B's parcel of the first order and the leg of the second part is planned by itself; as `rider` finish the partial leg with the code from `customer.full` and see the order stay open until B's part is delivered. The warehouse job (every 5 minutes) is what starts a partial leg for an order that waited too long; to see it start one, change **Split delivery after (hours)** in Admin > Settings.

### Failed delivery attempt

Ceramic dinner plate set (`reviewer.4`, Kintambo, store A): the rider went out, the customer did not answer, and the attempt was marked failed ("Customer not reachable"). The delivery leg was re-opened as **attempt 2**. As `reviewer.4` (the order shows the failed attempt and the new one, plus a notice "Delivery attempt failed"). As `rider` the retry is in the task list: pick it up, and deliver it with the code from the customer's order screen.

### Express delivery (store C)

Express delivery sends a rider **straight from the seller to the customer** (no warehouse) when seller and customer are in the same commune. Store C (Ndolo Électro) has express switched on and its pickup pin is in Kasa-Vubu; `reviewer.1` has a second pinned address there (Avenue Kasa-Vubu). Express is off in production (setting `expressDeliveryEnabled`) until the current **rider app build, which knows the express job**, is installed on the riders' phones, so the express orders are made only with the explicit opt-in:

```bash
bash /opt/somba/deploy/seed-demo.sh --with-express      # or: DEMO_WITH_EXPRESS=1 bash ...   
```

It sets **only** `expressDeliveryEnabled=true`, says so loudly, and from then on a real order from any store that offers express, to a customer in the same commune, gets an express rider: **install the current rider app first**. Without the flag the seed skips the orders and prints the flag; if express was already on they are made without it. The removal leaves the setting as it is and prints how to turn it off (**Admin > Settings > Checkout and delivery > Express delivery**). Store C's toggle needs no clean-up: the store is a demo store and goes with the demo.

| Order (`reviewer.1`, Kasa-Vubu) | What to try |
|---|---|
| Charger x2 | Paid, waiting. `seller.c`: **Package Ready**. The express leg is released to the warehouse desk (Express tab), which shows "Waiting for the seller to pack" on it until then (a rider can already be assigned by hand). **Auto-assignment is off by default**, so the desk assigns the rider (`rider`) itself: Warehouse > Express > **Assign rider**. |
| Stand fan | Out for delivery: the rider collected it and is on the road, with a 4-digit code on the customer's order screen. `rider`: finish it with the code. |
| Steam iron | Delivered about a day ago (code checked). |
| Kettle + charger | Paid, waiting to be packed (`seller.c`: **Package Ready**), like the charger order above. |

**Auto-assignment on "Entrepôt Kinshasa".** The warehouse the express order and the other demo orders use is the launch warehouse that `bootstrap:prod` creates, not a demo record: the demo removal does not delete it, and the seed does not change its settings (auto-assignment stays **off**, the platform default). To let the express order go to a rider the moment the seller presses Package Ready, turn it on yourself, and turn it off again after the demo if you wish: sign in as the warehouse manager (`warehouse.manager`) or an admin, open **Warehouse > Settings > How the warehouse runs** (an admin picks the warehouse in the scope bar first), tick **Auto-assignment** and save. It then hands new pickup and express legs to the least busy available rider while the warehouse is open.

### Seller portal: read-only Returns, Exchanges, Replacements and Express card

KOMORIKO support decides every return, exchange and replacement; a store only **reads** them (the customer's first name only, never the customer conversation) and talks to support in a **private thread per case** that the customer never sees. Each section shows in a store's portal only when admin switches it on (contract: `docs/contracts/admin-controls.md` section 13).

**What the demo adds (all of it removed by `seed-demo.sh remove --yes`).** On each of the three active stores, `A` Maison Kinshasa, `B` Limete Grossiste and `C` Ndolo Électro: 3 returns, 2 exchanges and 2 replacements, each on its own delivered demo order (21 extra orders for `reviewer.1` to `reviewer.4` and `customer.fr`, who also get a little extra wallet credit so the orders go through; the full customer `customer.full` is not touched).

| Per store | Where it stands |
|---|---|
| Return 1 | **Waiting for support** (support has not decided) |
| Return 2 | **Approved, the rider has the goods** and is on the road to the warehouse |
| Return 3 | **Received and refunded**; the leg that brings the goods back to the store is open (`return_to_seller`, waiting for a rider) |
| Exchange 1 | **Pending** |
| Exchange 2 | **Approved, with a price difference** (the customer pays or is credited the difference on delivery) |
| Replacement 1 | **Pending** |
| Replacement 2 | **Approved** (the pickup and the delivery legs exist) |

**Private threads (seller <-> support)** are written on several of those cases, as history (no push, no notice), with a seller question and a support answer, some **unread by the store** (support wrote last) and some **unread by support** (the store wrote last). Both languages are stored with every message. On store A's first return (waiting for support) there is also a **customer <-> support** conversation (a message from `reviewer.1` and support's answer), so the two separate threads can be seen side by side: the desk shows both on the return page (**Seller thread** pane next to the customer conversation), the store sees only its own.

**The switches: three states, so each can be shown.** The seed never changes the six platform defaults (the four sections and the two visibility switches below; they stay **off**) and never touches a live setting. It sets an override on the stores only:

| Store | Switches | What its owner sees |
|---|---|---|
| **A** Maison Kinshasa (`seller.a`) | override **On** for Returns, Exchanges, Replacements, Express, **Customer & support messages** and **Customer's reason and photos** | **Returns**, **Exchanges** and **Replacements** in the menu at once (with an unread badge), the read-only **Express delivery** card in **Storefront**, the customer's reason on every case, and a read-only **Customer & support conversation** panel on a return that has one |
| **B** Limete Grossiste (`seller.b`) | none: follows the default (**off**) | none of them (no section, no reason, no conversation); `/seller/returns` sends the store back to the dashboard |
| **C** Ndolo Électro (`seller.c`) | override **On** for Returns and **Customer's reason and photos** | **Returns** only, with the customer's reason, but **no** customer conversation panel |

**Two more switches, separate from the sections.** *Customer & support messages* shows a store, read-only, the customer's conversation with support on each return (customer by first name, support as KOMORIKO; exchanges and replacements have no such conversation). *Customer's reason and photos* shows the reason, its photos and support's decision note; off, the server removes those fields and the store reads "KOMORIKO support has the reason for this request". They only matter where a section is on. Store A has both (on its first return, `reviewer.1` and support exchanged two messages, and the private seller thread is separate), store C has the reasons only, store B neither.

**To turn a section on for everybody (every store that has no override of its own):** sign in as `admin.super`, `admin.operations` or `admin.support` and open **Admin > Seller portal** (`/admin/seller-portal`; the Super Admin also finds the four default switches in **Settings > Seller portal: after-sale sections**). Switch **Returns**, **Exchanges**, **Replacements**, **Express delivery card**, **Customer & support messages** and/or **Customer's reason and photos** on. Store B then shows them live, without signing in again. The same page has, per store, **Follow default (On/Off) / On / Off**: set store A or C to **Follow default** to see them follow the platform setting. Turn the defaults off again afterwards if you wish: the demo removal does not change them (they are settings, not demo rows).

**Try this.** `seller.a`: open **Returns**, open the first return, write to support in **Talk to support**. `admin.support`: **Returns**, the same case, **Seller thread**: the message is there; reply. `seller.a`: the reply arrives live. `reviewer.1`: the return shows the customer conversation only. `seller.b`: nothing shows until you switch the defaults on.

### Parcel labels and scanning

Every demo package that is ready or further has KOMORIKO labels (`PKG-` and 8 characters), and the scans agree with each leg's state: legs already collected have their pickup scans, finished legs have both. About every third package is in **2 boxes**. The setting **Admin > Settings > Delivery model > Require parcel scanning** is on, so a rider cannot collect or hand over a parcel until every box was scanned.

Try it with a phone (the camera needs `https`, which the demo server has):

1. **Print a label.** `seller.a`: open an order marked ready (or press **Package Ready** on a waiting one, with the **Boxes** stepper at 2) > **Print labels**. Choose *Label 100 x 150 mm* or *A4 sheet*, print or **Save as PDF**, and open the PDF on a computer screen. Before the rider scanned anything the stepper can change the box count (new labels, the old ones are void); afterwards it is locked.
2. **Scan out.** `rider` (rider app, or the rider web portal on the phone): open a leg that is *assigned*, tap **Scan parcels**, point the camera at the label on the screen: "1 of 2 scanned", then the second label. **Picked up** stays disabled until both are scanned; try typing the code (**Type the code**) and scanning a wrong code ("... is not part of this pickup.").
3. **Scan in at the warehouse.** `warehouse.operator`: Warehouse > Desk > **Receive**, scan the boxes with the camera or type their codes: "PKG-... received · 1 of 2 boxes in", the leg is scanned in with the last box. `warehouse.manager` (or supervisor) can **Mark scanned by hand** a box whose label is damaged, with a reason (it is in the audit log).
4. **Deliver.** `rider`: on the delivery leg scan the boxes at the customer; only then does **Delivered** and the customer's code step open.
5. **Switch it off.** `admin.super`: turn **Require parcel scanning** off: scanning still records but nothing is blocked. Turn it on again.
6. **A return.** `customer.full` (customer app or web): a return that is approved shows the box's **QR code** and its code with "write this code on the package"; the rider scans it when collecting.

### Preparation time

Demo listings carry a preparation time from 0 to 5 days (food and oils 0, clothes and electronics 1 to 2, hand-made pieces 3 to 5; the Djembe drum of store G is 5), and the stores keep a handling time (A 1 day, B 2, C 1, G 3). The delivery estimate shown on a product and at checkout is the preparation time plus the platform's transit for the route.

### What is not seeded (and how to get it)

- **Mobile-money and card orders** need pawaPay or Stripe keys (`MM_PROVIDER` is `none` in production): put the keys in with `set-secret.sh`, see `LIVE-RUNBOOK.md` sections 6 and 7. Then place an order in the customer app with that method, or ask for the sandbox provider (`https://api.sandbox.pawapay.io`).
- **Awaiting-payment orders** need a mobile-money provider the demo may settle by hand (`sandbox` or `manual`): see "Customer app: what each demo customer can show". With no provider they are skipped; with a real aggregator they are never made.

## Customer app: what each demo customer can show

Eighteen customers (all `@demo.komoriko.test`, one shared password in `/etc/somba/demo-credentials.txt`, never in this file). Ten are the original ones; eight look like real people (Congolese and international names, Kinshasa addresses with commune, street, landmark and a map pin, a drawn avatar, French or English, phones in the unassigned `+243 900 000 xxx` range). Orders are spread over about 90 days; a delivered order has a timeline (placed, confirmed, packed, collected, at the warehouse, out for delivery, delivered, hours or days apart) and its notices are spread the same way.

| Login (e-mail) | Language | What it shows |
|---|---|---|
| `customer.vip@` Marie-Claire Tshimanga | fr | The VIP: wallet over $1,000 (Orange, Airtel and M-Pesa top-ups, a welcome gift), three pinned addresses, 14 orders over 90 days: ten delivered (some rated with photos, some "rate me", one delivered 4 days ago and still returnable, coupons DEMO10 and MAISON5, a two-store basket, a basket of two boxes), one out for delivery, one on the way to the customer, one being prepared, one just placed; a cart with a saved item, a wishlist, followed stores, a closed support ticket |
| `customer.regular.fr@` Joël Kabasele | fr | A regular, 11 orders: a **return refused** by support (with the reason), an **exchange delivered**, an **exchange refused**, a 3-star review, one out for delivery, one on the way, one just placed |
| `customer.regular.en@` Priscilla Nsimba | en | A regular, 12 orders and a case at every after-sale stage: **return approved, waiting for the rider**, **return withdrawn**, **dispute settled with a partial refund**, **replacement delivered**, **replacement refused**, an order **delivered on the second try** (first attempt failed), an order with **one line cancelled by the store** (the rest goes on, that line refunded), a cart, a wishlist, an open ticket |
| `customer.business@` Olivier Kasongo | fr | A business buyer (Kasongo & Fils): bulk lines (30 to 50 units), a two-store basket, a store coupon, a large wallet, a return waiting for support, a package **ready** for the rider, and an **express** order when express is on (`--with-express`) |
| `customer.cancelled@` Fabrice Lumbu | en | Only cancelled and returned history, each refunded to the wallet: cancelled **by the customer**, **by the store** (out of stock), **by KOMORIKO support** (reason shown), **undeliverable after three attempts**, and a **returned** order |
| `customer.expat@` Sarah Whitfield | en | Mobile-money states (see below): **awaiting payment**, **payment declined**, **payment expired**, paid with **Airtel Money** (delivered) and **Orange Money** (out for delivery); always: wallet orders and a **dispute refused** by support |
| `customer.newfr@` Aimée Mavungu | fr | New, no order: one address, a small wallet, a wishlist, a ticket answered by support |
| `customer.cart@` Amina Diallo | en | New, ready to buy: a cart worth more than $30, items saved for later, a wishlist, an address, a wallet; apply `DEMOWELCOME` or `MAISON5` at checkout |
| `customer.full@`, `customer.fr@`, `customer.new@`, `customer.unverified@`, `customer.fraud@`, `reviewer.1@` to `reviewer.4@` | | The original customers (see "The scenarios"); they now have an avatar too |

**Orders per status, per customer** (`customer.full` and `customer.business` include the Maluku orders M1-M4 and are current; the **all** row is for a run without the mobile-money orders, so with them it is a few higher; the seed was run with express and the sandbox mobile-money provider on):

| Customer | pending | confirmed | processing | shipped | out for delivery | delivered | cancelled | returned | total |
|---|---|---|---|---|---|---|---|---|---|
| `customer.full` | 0 | 2 | 3 | 3 | 1 | 6 | 1 | 2 | 18 |
| `customer.fr` | 0 | 1 | 0 | 0 | 1 | 8 | 0 | 0 | 10 |
| `customer.new` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `customer.unverified` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `customer.fraud` | 0 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | 2 |
| `reviewer.1` | 0 | 4 | 0 | 0 | 1 | 7 | 0 | 0 | 12 |
| `reviewer.2` | 0 | 2 | 0 | 0 | 0 | 6 | 0 | 0 | 8 |
| `reviewer.3` | 0 | 2 | 0 | 0 | 0 | 5 | 0 | 0 | 7 |
| `reviewer.4` | 0 | 3 | 0 | 0 | 0 | 5 | 0 | 0 | 8 |
| `customer.vip` | 0 | 1 | 1 | 1 | 1 | 10 | 0 | 0 | 14 |
| `customer.regular.fr` | 0 | 1 | 0 | 1 | 1 | 8 | 0 | 0 | 11 |
| `customer.regular.en` | 0 | 2 | 1 | 1 | 0 | 8 | 0 | 0 | 12 |
| `customer.business` | 0 | 2 | 0 | 2 | 1 | 5 | 0 | 0 | 10 |
| `customer.cancelled` | 0 | 0 | 0 | 0 | 0 | 0 | 4 | 1 | 5 |
| `customer.expat` | 1 | 1 | 0 | 0 | 1 | 2 | 2 | 0 | 7 |
| `customer.newfr` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `customer.cart` | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| **all** | **1** | **22** | **5** | **9** | **9** | **71** | **7** | **3** | **127** |

**Where to find each status and screen**

| Status or screen | Where |
|---|---|
| Awaiting payment (`pending`) | `customer.expat` (M-Pesa), needs the mobile-money sandbox or manual provider |
| Payment declined / expired (cancelled) | `customer.expat`, same condition |
| Confirmed (paid, waiting for the seller) | `customer.vip`, `.regular.fr`, `.regular.en`, `.business` and the store orders |
| Package ready, waiting for the rider | `customer.business`, `reviewer.3` |
| Processing (rider assigned) | `customer.vip`, `.regular.en` |
| Shipped (at the warehouse / on the way to it) | `customer.vip`, `.regular.fr`, `.regular.en` |
| Out for delivery (4-digit code) | `customer.vip`, `.regular.fr`, `.expat`, `.business` (express) |
| Delivered (rated, "rate me", returnable) | `customer.vip` (ten) |
| Delivered after a failed attempt / split in two legs | `customer.regular.en` / `customer.fr` |
| Cancelled by customer / store / support / undeliverable | `customer.cancelled` |
| Returned (refunded) | `customer.cancelled`, `customer.full` |
| Part-cancelled line | `customer.regular.en` |
| Express | `customer.business` and `reviewer.1` (express on) |
| Coupon / platform fee line | `customer.vip` (DEMO10, MAISON5); every order with a delivery fee |
| After-sale: return waiting / approved / on the road / refunded / refused / withdrawn | `customer.business` / `.regular.en` / `reviewer.2` / `customer.cancelled` / `.regular.fr` / `.regular.en` |
| Exchange pending / approved / delivered / refused | `reviewer.4` / `customer.fr` / `.regular.fr` / `.regular.fr` |
| Replacement pending / approved / delivered / refused | `reviewer.1` / `customer.full` / `.regular.en` / `.regular.en` |
| Dispute open / settled / refused | `customer.full` / `.regular.en` / `.expat` |
| Wallet: top-up, order payment, cancellation refund, return refund, dispute refund | `customer.vip`, `.cancelled`, `.regular.en` |
| Cart, saved for later, wishlist, coupon to apply | `customer.cart`, `customer.vip` |
| Notices unread and read, French for French customers | every new customer; French ones: `.vip`, `.regular.fr`, `.business`, `.newfr` |

**Mobile-money orders.** They are made only when the server's mobile-money provider is `sandbox` or `manual` (read from the payment service itself); with no provider (`MM_PROVIDER=none`, the production default) or a real aggregator the seed skips them, says so, and never sends a charge. To get them on a server, set `MM_PROVIDER=manual` (see `LIVE-RUNBOOK.md`) and run the seed again: finance then confirms or declines payments by hand. The awaiting-payment order is closed by the platform's own timeout (24 hours in manual mode, 15 minutes with the sandbox), after which it reads as an expired payment.

## The scenarios

Sign in at the web portal (`/login`) for stores, admins, warehouse and riders, and in the customer app for customers. Email addresses below all end in `@demo.komoriko.test`.

### Customers

| Account | What it is for | Try this |
|---|---|---|
| `customer.full` (Grace Mbuyi) | The full customer: verified, a large wallet, two pinned addresses (Gombe and Maluku) | Open **Orders**: 16 orders (the split-delivery orders are described in "Orders to process"). Paid; seller preparing; ready for pickup; at the warehouse; out for delivery (open it to see the 4-digit code); delivered 2 days ago (can be returned and reviewed); delivered 35 days ago (return window closed, shows why); cancelled and refunded; a return waiting for the seller (with its timer); a return approved and refunded; an exchange; a replacement; a dispute; a basket from two sellers (one package at the warehouse, one not collected); an order using promo code `DEMO10`; one using the store coupon `MAISON5`; one going to Maluku through two warehouses. Also **Wishlist**, **Cart** (with a saved item that is out of stock), **Followed stores**, **Notifications** (read and unread), **Wallet history**, **Chats** (one with photos), **Support tickets** (one closed, one open with a photo), **Help**. |
| `customer.new` (Patrick Kasongo) | New, verified, nothing yet | Empty orders, wallet, addresses, wishlist. Add the first address (type one, or use the map), then place the first order: it will ask you to top up the wallet first. |
| `customer.unverified` (Chantal Ilunga) | Phone and e-mail not verified | Her cart has two items. Start checkout: it is blocked and asks you to verify. (Sending the code needs SMS or e-mail keys, see below.) |
| `customer.fr` (Jean-Baptiste Mukendi) | Language French | The whole app in French. Product names are shown in French. Open the chat with Maison Kinshasa: he writes French, the store answers in English, and each message has its other language stored (no wait for a translation). A question he asked in French is answered in English and shows in both. A return the store rejected is escalated to KOMORIKO. |
| `customer.suspended` (Albert Tshibangu) | Suspended | Sign-in is refused. In the admin portal (Customers) reactivate and sign in again. |
| `customer.fraud` (Rita Banza) | Has fraud alerts | Nothing special in the app. In the admin portal, **Fraud** shows two open alerts for her. |
| `reviewer.1` to `reviewer.4` | Past buyers | They wrote the reviews, photos and helpful votes on the product pages. One of them wrote an abusive 1-star review that store B reported. |

### Store owners (seller portal)

| Account | What it is for | Try this |
|---|---|---|
| `seller.a` (Maison Kinshasa) | Approved, **Pro** plan, two-factor on. The full store | **Products**: live, waiting for moderation (2), rejected, blocked, draft, out of stock, low stock, options (size, colour), an 8-photo gallery, a price drop and a flash price. **Orders**: every state, mark one ready. **Returns / Exchanges / Replacements**: read-only (support decides): 7 cases with private threads, see "Seller portal: read-only Returns...". **Questions**: answer the open one. **Reviews**: reply, report. **Messages**: the chats. **Promotions**, **Coupons**, **Flash sales**: one running, one waiting for marketing. **Finance**: earnings, statements, transactions, tax, two payouts (one paid with a made-up receipt, one requested; no real money moves). **Analytics**: 30 days of views and sales. **Team**: five members and one open invitation. **Storefront**: profile, logo, banner, French text, policies, goals. |
| `seller.b` (Limete Grossiste) | Approved, **Free** plan, another commune | Second seller in the two-seller basket. Try **Coupons** or **Flash sales** or invite a second team member: the plan refuses and offers an upgrade. Subscribe to Pro with the wallet. |
| `seller.c` (Ndolo Électro) | Approved, **no two-factor** | With Admin > Settings "Require two-factor for sellers" switched **on**, sign-in forces enrolment before anything else. Switch the setting back when you are done. |
| `seller.d` (Bandal Textiles) | KYC submitted | As an admin (moderation, operations or super) open **Sellers**, read the documents, approve or reject. |
| `seller.e` (Kintambo Cosmétiques) | Rejected with a reason | Sign in: the reason shows. Correct the KYC and **resubmit**. |
| `seller.f` (Gombe Gadgets) | Suspended | Read-only: orders and earnings can be read, nothing can be changed, and the listings are off the shop. |
| `seller.g` (Kasa-Vubu Artisanat) | Vacation mode on | In the shop its listings show a "back on" date and cannot be ordered. |
| `seller.h` (Ngaliema Fournitures) | Approved, **no pickup pin** | Try to add a product: refused until you pin the pickup location on the map. |
| `team.manager`, `team.catalog`, `team.orders`, `team.finance`, `team.support` | The five team roles of store A | Each sees only what its role allows: the menu changes, and a typed URL shows "Page not available". |

### Admins and warehouse

| Account | Try this |
|---|---|
| `admin.super` | Everything. Settings, roles, audit log. **Remove this account before launch.** |
| `admin.moderation` | Moderation queue (2 products), reported review, seller approvals, fraud. |
| `admin.operations` | Settings, geography, warehouses (the demo one), orders, seller approval. |
| `admin.finance` | Payments, refunds, payouts (one waiting), finance figures. |
| `admin.marketing` | Banners (3), promo codes (one paused), flash sales, the campaign waiting for approval. |
| `admin.support` | Tickets (3), disputes and returns (one escalated), customers. |
| `warehouse.manager`, `.supervisor`, `.operator` | Desk with open parcels, custody, transfer runs, returns, incidents (3), bins and stock ledger, settings, analytics (manager). |
| `rider` | Assigned pickups and deliveries. The delivery code is on the customer's order screen. |
| `rider.two` | A rider mid-round: see "Rider milestone" below. |
| `warehouse.maluku`, `rider.maluku` | The demo warehouse and its rider: the Maluku order arrives here. |

### Rider milestone: trace, return-trip pickups, per-parcel incentives

The demo also carries a fortnight of rider history and a rider in the middle of a round, so the three rider features can be tried at once. Everything hangs on demo accounts, the demo warehouse or demo orders and goes with `seed-demo.sh remove --yes` (the trace rows, the incentive lines and their audit lines, the shift, the demo warehouse's rule and rates).

| Login | What to try | Where |
|---|---|---|
| `rider.two` (Demo Rider Two) | **History**: about 90 rows over the last weeks (pickups, scan-ins, deliveries), each with a time and a place. **Round**: three open deliveries (two on the road, one to collect), bag about 9/12, a shift already started, last seen at Kasa-Vubu. **Earnings** (once incentives are on, see below): last week paid with a reference, this week pending. | Rider app: Work screen (History, Earnings), Deliveries (To pick up / To deliver, Nearest first, round map, bag) |
| `rider` | The same History and Earnings, plus the open legs of the older scenarios. One of the legs it first held was handed over to `rider.two` (see the trace of any of the three round orders). | Rider app: Work screen |
| `warehouse.supervisor` / `warehouse.manager` | **Suggested pickups** for Demo Rider Two: the ready pickups of Ndolo Électro (0.4 km), a customer return near the stop and Maison Kinshasa (2.8 km); Limete Grossiste (about 4.9 km, ready) is outside the 3 km radius and is not suggested. The **assign modal** of a ready pickup shows each rider's distance, last seen and bag. **Trace**: a task's timeline (assigned, handed over, collected, in transit, delivered, a failed attempt then the retry) and a rider's history with CSV. Press **Assign** on a suggestion to give it to the rider. | Warehouse: Riders page, Desk, task detail, rider page |
| `admin.finance` (or `admin.super`) | **Rider pay**: last week approved and paid (one reference per rider, `MP-...`), this week pending, one line voided with a reason; approve, mark paid, void, CSV. | Admin > Finance > Rider pay |
| `warehouse.maluku` | The demo warehouse's own rules: auto-assign rule **nearest rider** (radius 3 km), rates $0.50 per pickup and $1.00 per delivery (its override; the platform rates are not touched). | Warehouse > Settings |

What to know:

- **Incentives stay as the server has them, unless you pass `--with-incentives`.** Without the flag the seed leaves `riderIncentivesEnabled` as it was (off by default): the seeded lines are in Admin > Rider pay either way, but the rider app shows no Earnings card. With the flag, see "Rider incentives" below. To switch it on by hand instead: Admin > Settings > Rider incentives (the switch, and the platform rates; use $0.50 and $1.00 to match the seeded lines).
- **The nearest-rider rule only acts on the warehouse that has it and auto-assignment on.** The seed puts the rule on the demo warehouse only. Entrepôt Kinshasa (the real one, which the demo never changes) keeps its own rule: to see pickups added to a round by themselves, open Warehouse > Settings as `warehouse.manager`, choose **nearest rider** and tick **Auto-assignment**. The Suggested pickups panel works with either rule.
- **The scenario ages.** The shared position of Demo Rider Two counts for 30 minutes; after that the stop of the rider's open legs (Kasa-Vubu) is used, so the suggestions stay. The shift is closed by the server after 16 hours: sign in as `rider.two` in the rider app and tap **Start shift** (in the app's Work screen), after which the rider app reports its own position. Pickups you assign leave the list: remove and add the demo again for a fresh start.
- Order references of the round, in the three orders of customers `reviewer.1`, `reviewer.2` and `reviewer.3` (Kasa-Vubu, Kalamu, Bandalungwa).

### Creating accounts live (to try sign-up yourself)

Use any e-mail ending in `@demo.komoriko.test` so the removal also takes it out.

**New customer** (app or web): name `Test Customer`, e-mail `my.customer@demo.komoriko.test`, phone `+243 900 000 901`, a password you choose (8+ characters). Afterwards the account is unverified: checkout is refused until a code is entered (needs SMS or e-mail).

**New store**: sign up as a seller with `my.store@demo.komoriko.test`, phone `+243 900 000 902`, then fill the KYC form:

| Field | Value |
|---|---|
| Store name | Test Store |
| Legal name | Test Store SARL (demo) |
| Phone | +243 900 000 902 |
| ID number | DEMO-ID-0901 |
| RCCM | CD/KIN/RCCM/DEMO-0901 |
| Tax number | A0000901D |
| Documents | `deploy/demo/kyc/sample-id-card.jpg` and `sample-rccm.jpg` (also `sample-tax-certificate.jpg`). They say SPECIMEN and carry made-up data. |

Then sign in as `admin.super` (or moderation, operations), open **Sellers**, approve it. The owner then needs two-factor, pins the pickup location on the map, and can add a product (it goes to the moderation queue). This path is tested end to end by `api/test/demo-signup-check.cjs`.

### Rider incentives (`--with-incentives`)

The rider app shows its **Earnings card** only while the platform setting `riderIncentivesEnabled` is on, and it is off by default. To see the card (today and this week, paid, pending, voided, the adjustment, "paid by mobile money"):

```bash
bash /opt/somba/deploy/seed-demo.sh --with-incentives      # or: DEMO_WITH_INCENTIVES=1 bash ...
```

It sets `riderIncentivesEnabled=true`, and each platform per-parcel rate (`riderRatePickupUsd` 0.50, `riderRateDeliveryUsd` 1.00) **only when that rate is missing or 0**: a rate you entered is kept. It does this at the **end** of the run, after every demo leg moved. The seed also mutes the crediting hook **in its own process** for the whole run (the running API is another process, so real riders keep earning meanwhile), and writes the demo's earning lines itself. The result is therefore the same whether `riderIncentivesEnabled` was already on before the seed (a re-seed after a first `--with-incentives`, or a `remove` then a seed) or not: last week paid with a reference, this week pending, one voided line, the paid and the failed mobile-money payout, the -$1.00 adjustment, and a second run adds nothing. It prints a loud block when it switches the setting. From then on **every real rider pickup and delivery earns the per-parcel rate and riders see the card**; the removal does not switch it off. When you are done: **Admin > Settings > Rider incentives**, switch it off. Without the flag the seed prints how to get the card; if it was already on it says so and changes nothing. Pre-launch there are no real riders, so passing the flag now is safe; turn the switch off before launch if the pay rules are not decided.

**VAT** has no flag. Switching it on changes the price every real customer pays, and orders keep the VAT of the moment they were placed, so a seed-time switch would not even change the existing demo orders. To see a VAT line: turn VAT on in Admin > Settings, place one order as `customer.cart` (code `DEMOWELCOME`), then turn it off again.

## What to try, by surface

Logins are the part before `@demo.komoriko.test`; the passwords are in `/etc/somba/demo-credentials.txt`.

### Customer app and web shop

| Login | Try |
|---|---|
| `customer.full` | Orders: the Maluku order **delivered through two warehouses** (M1) with its **return on the way back**; M2 **between warehouses**; G16 on the road between the hubs; every older state. |
| `customer.business` | Two bulk orders to the Maluku depot (M3, M4) waiting for the inter-warehouse run. |
| `customer.vip`, `.regular.fr`, `.regular.en`, `.cancelled`, `.expat`, `.newfr`, `.cart`, `.unverified`, `.suspended` | As in "Customer app: what each demo customer can show". |
| any customer, with VAT on | The VAT line at checkout and on the order (see "Rider incentives" above: VAT has no flag). |

### Rider app (and the rider web portal)

| Login | Try |
|---|---|
| `rider.two` | Round (3 deliveries, bag 9/12, nearest first, map), History, **Shift** (on; last 6 working days), **Vehicle** (bicycle), **Documents** (licence pending, insurance rejected with its reason: upload again), **Profile > Payout number** (set, Africell), **Earnings** (with `--with-incentives`: paid by mobile money, pending, the -$1.00 adjustment), Support (a closed ticket). |
| `rider` | Older-scenario legs, History, Shift **off** (tap Start shift, break, end; history of 6 days), **Vehicle** (motorbike), **Documents** (three approved; the insurance expires in 20 days), **Payout number** empty (add one), **Earnings**: approved lines after a failed payout (with its reason), Support (an open ticket on the failed attempt). |
| `rider.maluku` | **Transfer run on the road** (TR-0002): arrive, scan the boxes at Maluku; the closed run (TR-0001, shown for 3 days); the delivery M1 and the return pickup in History; **Vehicle** (insurance expired, service overdue: warnings only); **no documents** (upload one); a shift **closed by the server** after 16 hours. |
| a new rider made in Admin > Warehouses > Staff | The first sign-in forces a new password. |

The rider web portal has no Earnings, Vehicle or Documents page: those are in the app only.

### Warehouse portal

| Login (tier) | Try |
|---|---|
| `warehouse.operator` (operator) | Desk: receive pickups (scan); the **Transfer out** tab: scan out the boxes of TR-0003 once a driver is set; Custody; Inventory. |
| `warehouse.supervisor` (supervisor) | **Transfer runs**: TR-0003 planned (assign a driver, split, dispatch), the **proposal** for M4 (Create run), TR-0002 on the road, TR-0001 closed. **Batch builder**: history with one batch of Demo Rider, build another. **Aged parcels**: levels, "alerted at", return to seller. **Riders**: suggestions, **compliance** (approve or reject `rider.two`'s licence), **attendance**. Support (the printer ticket). Returns, exchanges, replacements, exceptions. |
| `warehouse.manager` (manager) | Everything above, plus Analytics (batches, exceptions), My warehouse, **Rider pay** (read only; the failed payout), Settings. |
| `warehouse.maluku` (supervisor, demo hub) | **Runs in**: receive TR-0002 (after `rider.maluku` scanned, or Mark scanned by hand), close it; Desk **Return transfer**: the M1 return waiting to go back; the task page of M1's delivery: **proof photo and signature**; Support (an answered ticket); Settings (nearest rider, rates). |

### Seller and admin

`seller.a`, `.b`, `.c` see M1-M4 in **Orders**. `admin.finance` > **Rider pay**: the payouts tab (one paid by mobile money, one failed with its reason), the payout numbers, the adjustment line, approve and mark paid. `admin.support`: tickets from riders and warehouse staff. `admin.operations`: the fulfilment mirrors (runs, aged parcels, riders, batches).

### What not to press on a live payment provider

With real pawaPay keys on the server, never press **Pay by mobile money** (Rider pay) or **Send with pawaPay** (seller payouts) for demo accounts: the demo numbers are made up (`+243 900 000 xxx`) and a real transfer would go to whoever owns that number. Put your own number on the account first. The seed itself never writes a payout waiting to be sent: the two rider payouts are written as paid and failed, so the server's two-minute payout jobs leave them alone.

## Phone numbers and SMS

The demo phone numbers (`+243 900 000 xxx`) are made up, but a number is a number: when Twilio is live, a code sent to one could reach a stranger. Seeding itself sends no SMS or e-mail. **To test SMS or phone-code sign-in, first put your own number on the account** (profile > phone), and in the live sign-up samples below use your own number instead of the sample ones.

## What cannot work without keys

| Missing | Effect in the demo |
|---|---|
| Stripe | No card payments. Demo orders use the wallet. |
| pawaPay (mobile money) | No top-up, no mobile-money checkout, no refund to a phone, no "Pay by mobile money" for riders (the two demo payouts are already written). The demo wallets were filled by the seed. |
| SMTP (e-mail) | No verification e-mail, password reset or team invitation e-mail. |
| Twilio (SMS) | No phone code. `customer.unverified` can be seen blocked, but cannot be verified. |

Google Maps, Google Translate and Firebase push work if their keys are installed on the server. The demo's own texts do not need the Google key: both languages are stored (see "Both languages"). The key only matters for text that people type later.

## Time

The demo is dated relative to the day you add it. Two things age:

- The order "delivered 2 days ago" can be returned for 7 days after delivery. After about 5 days the Return button closes.
- The return waiting for the seller has a 48-hour answer time that started 20 hours before you added the demo. After about 28 hours it times out and the customer can escalate (a valid scenario too).

- The new customers' newest delivered order (`customer.vip`, delivered 4 days ago) can be returned for 7 days after delivery; the oldest orders are about 90 days old, so after a few weeks the history is older than a "recent" list expects.
- The awaiting-payment order of `customer.expat` closes by the platform's timeout (24 hours in manual mode, 15 minutes with the sandbox, `MM_PENDING_TTL_MIN`) and then reads as an expired payment.

- The **shift history** shows 7 days in the rider app and the attendance card; the closed transfer run TR-0001 leaves the rider app after 3 days.
- **Aged-parcel levels** keep growing with the parcels' age, but nobody is notified after the seed: every level of every open demo parcel was claimed by the seed on purpose (a level not yet due is claimed too), so the server's sweep never escalates a demo parcel to your real admins. A demo order placed later by a tester can still escalate after 72 hours.
- The **failed payout**, the **adjustment** and the **rider documents** keep the dates they were written with (the insurance of `rider` shows "expiring" for 20 days, then "expired"; the vehicle dates move the same way).

To start the clock again, remove the demo and add it again (a minute).

## What the demo does not cover

- **Help contacts** (support phone, e-mail, WhatsApp) are platform settings. The demo does not change settings: set them in Admin > Settings to see them in the Help screen.
- **Recently viewed** products live in the phone only: browse a few products and it fills.
- A rejected product shows no written reason. The platform does not store one for products (stores and campaigns do).
- No broadcast was sent, because a broadcast reaches every real customer.
- **VAT** is a platform setting that changes real prices: no flag, see "Rider incentives". **Live shopping** and **cash on delivery** do not exist in the product.
- The **rider web portal** has no Earnings, Vehicle or Documents page (the rider app has them).
- Things that need a device or a live action: the live position on the tracking map (a rider app on the road), a delivery proof for an open leg (the rider captures it), the forced password of a new rider.

## Removal in detail

`seed-demo.sh remove` prints, for every table, how many rows belong to the demo, and the files it would delete. `remove --yes` deletes exactly those rows in one transaction, then the picture files, the private documents and the proof-of-delivery photos and signatures, then reloads the API.

It finds the demo **only** through the demo accounts. It leaves your settings, categories, geography, your admin and the real warehouse untouched.

It refuses, and deletes nothing, while real data still points at the demo: a real order containing a demo product, or a real delivery that uses the demo warehouse or a demo rider. It tells you which orders; finish or cancel them, then run it again.

Real products that carry a demo review get their rating recomputed. A demo customer who ordered a real product keeps no stock adjustment (the units are not given back).

It also removes what the rider and warehouse additions wrote: rider vehicles and documents (the document scans are private files of the demo riders), proofs of delivery (rows and the files under `pod/` of the private folder), checkout idempotency rows (`order_requests`) of the demo customers, the rider payouts and the audit lines about them (their actor is the system, so they are matched by the payout id), transfer runs, batches, aged-parcel alerts, shifts and tickets. The two platform switches (`expressDeliveryEnabled`, `riderIncentivesEnabled`) are **not** switched back.

## Troubleshooting: the seed and the API must use the same keys

The seed runs as the `somba` user and encrypts e-mails, phones and addresses with `DATA_ENCRYPTION_KEY`. The running API takes that key (and `JWT_SECRET`, `JWT_REFRESH_SECRET`) from `/etc/somba/secrets.env`. `seed-demo.sh` now reads the same file and gives the same three values to the seed for `seed`, `reset`, `remove` and `code`, whatever `/opt/somba/api/.env` says. `droplet-deploy.sh` also leaves any line of `/etc/somba/api.extra.env` that redefines a key owned by `secrets.env` out of `api/.env` and prints a red warning with the key names.

Symptoms of the old behaviour (a second key set in `api.extra.env`): the seed ends with `Cannot read properties of null (reading 'trim')` at `UsersService.emailHash`; `remove` prints "Demo data found: 0 demo accounts" and lists demo orders as real. Fix: update to a `main` that has this change, delete the duplicate `JWT_SECRET` / `JWT_REFRESH_SECRET` / `DATA_ENCRYPTION_KEY` lines from `/etc/somba/api.extra.env`, deploy, then run the seed again. Rows a failed run wrote with the other key are not found by `remove`: see the troubleshooting table in `LIVE-RUNBOOK.md`.

## Checking a server: `api/test/demo-seed-check.cjs`

`API_URL=https://… DEMO_CREDENTIALS_FILE=… node api/test/demo-seed-check.cjs` signs in as every demo account and asks the API what it shows (read only). The after-sale checks of stores B and C (and "the six platform defaults stay OFF") assume the platform's six after-sale defaults (returns, exchanges, replacements, express, customer conversation, reasons) are OFF. When one of them is ON on your server (an Admin > Settings choice, not something the seed writes), the dependent checks print `setting differs on this server (platform default "returns" = true ...)`, are counted apart ("N not applicable") and do not fail the run; every other failure still does. Switch the defaults off to see them pass.
