// Run: npm test (from web/). Transpiles api-errors.ts with the project's own `typescript` and imports it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const src = readFileSync(new URL("./api-errors.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const { localizeApiError } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("exact contract sentences map to French; English is untouched", () => {
  const m = "Pin your delivery address on the map.";
  assert.equal(localizeApiError(m, "en"), m);
  assert.equal(localizeApiError(m, "fr"), "Placez votre adresse de livraison sur la carte.");
  assert.equal(localizeApiError("This parcel was already scanned in.", "fr"), "Ce colis a déjà été scanné.");
});

test("sentences with numbers and names map to French", () => {
  assert.match(localizeApiError('You can return at most 2 of "Shoe".', "fr"), /2 × « Shoe »/);
  assert.match(localizeApiError("Returns are accepted within 7 days of delivery, and that time has passed.", "fr"), /7 jours/);
  assert.match(localizeApiError('Only 3 of "Shoe" (Size: 42) left in stock.', "fr"), /Il ne reste que 3/);
});

test("the refund cap's sentences are French on every refund path (C-refund)", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("Nothing is left to refund on this order."), "Il ne reste rien à rembourser sur cette commande.");
  assert.equal(fr("Already refunded."), "Déjà remboursé.");
  assert.equal(fr("That is more than what is left to refund on this order ($23.00)."), "C'est plus que ce qu'il reste à rembourser sur cette commande ($23.00).");
  assert.equal(fr("Only a completed payment can be refunded."), "Seul un paiement abouti peut être remboursé.");
  assert.match(fr("pawaPay refused the refund: Deposit not completed"), /^pawaPay a refusé le remboursement : Deposit not completed$/);
  assert.equal(localizeApiError("Nothing is left to refund on this order.", "en"), "Nothing is left to refund on this order.");
});

test("a bilingual sentence keeps the French half; unknown sentences pass through", () => {
  const v = "Acme is on vacation until 12 Nov 2026 and is not taking new orders. / Acme est en vacances jusqu’au 12 nov. 2026 et ne prend pas de nouvelles commandes.";
  assert.match(localizeApiError(v, "fr"), /^Acme est en vacances/);
  assert.equal(localizeApiError("Something odd", "fr"), "Something odd");
});

test("area contract errors map to French (docs/contracts/areas.md)", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("This area is already covered by Entrepôt Limete."), "Cette zone est déjà couverte par Entrepôt Limete.");
  assert.equal(fr("Choose where this warehouse is."), "Choisissez où se trouve cet entrepôt.");
  assert.equal(fr("Area not found."), "Zone introuvable.");
  assert.match(fr("A warehouse cannot cover an area it is not allowed to serve."), /^Un entrepôt ne peut pas couvrir/);
  assert.match(fr("Your pickup area is not served yet. You can prepare your store; sales open when we deliver there."), /^Votre zone de collecte n'est pas encore desservie/);
  assert.equal(fr("We don't deliver to Lubumbashi yet."), "Nous ne livrons pas encore à Lubumbashi.");
  assert.equal(fr("We don’t deliver to Masina yet."), "Nous ne livrons pas encore à Masina.");
  // English readers get the sentence untouched.
  assert.equal(localizeApiError("We don't deliver to Lubumbashi yet.", "en"), "We don't deliver to Lubumbashi yet.");
});

test("lane and transfer-run errors map to French", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("This run has already left."), "Cette tournée est déjà partie.");
  assert.equal(fr("Choose a driver for this run first."), "Choisissez d'abord un chauffeur pour cette tournée.");
  assert.equal(fr("Only parcels waiting at this warehouse can join this run."), "Seuls les colis qui attendent dans cet entrepôt peuvent rejoindre cette tournée.");
  assert.equal(fr("Parcel missing from run TR-0042."), "Colis manquant dans la tournée TR-0042.");
  assert.equal(fr("These warehouses are not connected by any lane."), "Ces entrepôts ne sont reliés par aucune liaison.");
});

test("geography, lane and run validation errors map to French", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("Run not found."), "Tournée introuvable.");
  assert.equal(fr("Lane not found."), "Liaison introuvable.");
  assert.equal(fr("A lane connects two different warehouses."), "Une liaison relie deux entrepôts différents.");
  assert.equal(fr("Choose some of the parcels of this run, not all of them."), "Choisissez une partie des colis de cette tournée, pas tous.");
  assert.equal(fr("Name must be 2-150 characters."), "Le nom : 2 à 150 caractères.");
  assert.equal(fr("Transit time (hours) must be a number between 0 and 720."), "Le temps de transit (heures) : un nombre entre 0 et 720.");
  assert.equal(fr("A quartier cannot be added under a province."), "Impossible d'ajouter un quartier sous une province.");
  assert.equal(fr("An area with this name already exists here."), "Une zone portant ce nom existe déjà à cet endroit.");
});

test("routing and checkout errors of the final areas contract map to French", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("Delivery between cities is not available right now."), "La livraison entre villes n'est pas disponible pour le moment.");
  assert.equal(fr("One seller in your cart cannot ship from their area yet."), "Un vendeur de votre panier ne peut pas encore expédier depuis sa zone.");
  assert.equal(fr("This parcel is part of a transfer run. Manage it from the run."), "Ce colis fait partie d'une tournée de transfert. Gérez-le depuis la tournée.");
  assert.equal(fr("Address not found."), "Adresse introuvable.");
  // `{area}` is "this area" when the server matched nothing at all.
  assert.equal(fr("We don't deliver to this area yet."), "Nous ne livrons pas encore dans cette zone.");
  assert.equal(fr("We don’t deliver to this area yet."), "Nous ne livrons pas encore dans cette zone.");
  assert.equal(localizeApiError("Delivery between cities is not available right now.", "en"), "Delivery between cities is not available right now.");
});

test("every error sentence listed in docs/contracts/areas.md has a French text (drift guard)", () => {
  let doc;
  try {
    doc = readFileSync(new URL("../../../docs/contracts/areas.md", import.meta.url), "utf8");
  } catch {
    return; // the contract is not shipped with this checkout
  }
  const section = doc.slice(doc.indexOf("## Errors (English on the wire"));
  const sentences = [...section.matchAll(/`([^`]+)`/g)].map((x) => x[1]).filter((s) => s.endsWith(".") && s.includes(" ") && /[A-Za-z]{3}/.test(s));
  assert.ok(sentences.length > 30, "the Errors section was not found");
  const fill = (s) => s.replace("{area}", "Lubumbashi").replace("{hub}", "Entrepôt Limete").replace("{ref}", "TR-0042").replaceAll("{level}", "province");
  const missing = sentences.map(fill).filter((s) => localizeApiError(s, "fr") === s);
  assert.deepEqual(missing, []);
});

test("staff:setActive errors map to French", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("Only riders and warehouse staff can be switched on or off here."), "Seuls les livreurs et le personnel d'entrepôt peuvent être activés ou désactivés ici.");
  assert.equal(fr("Super admin only."), "Réservé au super administrateur.");
  assert.equal(fr("Account not found."), "Compte introuvable.");
  assert.equal(fr("Active must be true or false."), "« Active » doit être vrai ou faux.");
  assert.equal(localizeApiError("Super admin only.", "en"), "Super admin only.");
});

test("the permission refusals of the tiers and departments are French (least privilege)", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("Only supervisors and managers can see this."), "Seuls les superviseurs et les responsables peuvent voir ceci.");
  assert.equal(fr("Only supervisors and managers can do this."), "Seuls les superviseurs et les responsables peuvent effectuer cette action.");
  assert.equal(fr("Only managers can see this."), "Seuls les responsables peuvent voir ceci.");
  assert.equal(fr("Only a moderator can change this listing's status."), "Seul un modérateur peut modifier le statut de cette annonce.");
  assert.equal(fr("Only marketing can decide on campaigns."), "Seule l'équipe marketing peut décider des campagnes.");
  assert.equal(fr("Only sellers or marketing can create campaigns."), "Seuls les vendeurs ou l'équipe marketing peuvent créer des campagnes.");
  assert.equal(localizeApiError("Only managers can see this.", "en"), "Only managers can see this.");
});

test("rider vehicle and document errors map to French (docs/contracts/rider-compliance.md)", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("Give a reason of 3-300 characters."), "Indiquez un motif de 3 à 300 caractères.");
  assert.equal(fr("Rider not found."), "Livreur introuvable.");
  assert.equal(fr("Only JPEG, PNG or PDF files are accepted."), "Seuls les fichiers JPEG, PNG ou PDF sont acceptés.");
  assert.equal(fr("Odometer must be a whole number between 0 and 5000000."), "Le compteur : un nombre entre 0 et 5000000.");
  assert.equal(fr("Plate must be 1-20 characters."), "La plaque : 1 à 20 caractères.");
  assert.equal(fr("Next service must be a date written YYYY-MM-DD."), "Le prochain entretien : une date au format AAAA-MM-JJ.");
  assert.equal(fr("Fuel must be one of: petrol, diesel, electric, hybrid, none."), "Le carburant n'est pas valide.");
  assert.equal(localizeApiError("Give a reason of 3-300 characters.", "en"), "Give a reason of 3-300 characters.");
});

test("a refused account deletion is French sentence by sentence; an unknown reason stays English", () => {
  const raw =
    "You cannot delete your account yet. Your wallet still holds $204.00: spend it or ask support to pay it out first. You have 2 orders that are not finished yet: wait until they are delivered, or cancel them, first.";
  const fr = localizeApiError(raw, "fr");
  assert.match(fr, /^Vous ne pouvez pas encore supprimer votre compte\. Votre portefeuille contient encore 204,00 \$/);
  assert.match(fr, /Vous avez 2 commandes qui ne sont pas terminées/);
  assert.equal(localizeApiError(raw, "en"), raw);
  assert.equal(localizeApiError(`${raw} Something new is pending.`, "fr"), `${raw} Something new is pending.`);
});

test("the warehouse desk and order-reading refusals are French (least privilege)", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("Only operations admins and warehouse staff can work the warehouse desk."), "Seuls les administrateurs des opérations et le personnel d'entrepôt peuvent utiliser le poste de l'entrepôt.");
  assert.equal(fr("Your role cannot read orders."), "Votre rôle ne permet pas de consulter les commandes.");
  assert.equal(localizeApiError("Your role cannot read orders.", "en"), "Your role cannot read orders.");
});

test("forced password change, password re-issue and e-mail correction sentences are French", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("You must set a new password before you can continue."), "Vous devez définir un nouveau mot de passe avant de continuer.");
  assert.equal(fr("Choose a new password that is different from the temporary one."), "Choisissez un nouveau mot de passe différent du mot de passe temporaire.");
  assert.match(fr("You cannot reset your own password here. Change it under Account."), /propre mot de passe/);
  assert.match(fr("You cannot change your own e-mail here."), /propre e-mail/);
  assert.match(fr("Only staff, riders and administrators are managed here. Customers and sellers manage their own account."), /Les clients et les vendeurs/);
  assert.equal(fr("An account with this email already exists."), "Un compte existe déjà avec cet e-mail.");
  assert.equal(fr("Enter a valid email."), "Saisissez une adresse e-mail valide.");
  assert.equal(localizeApiError("Enter a valid email.", "en"), "Enter a valid email.");
});

test("session and staff-suspension errors map to French", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("You cannot switch off your own account."), "Vous ne pouvez pas désactiver votre propre compte.");
  assert.equal(fr("You cannot switch off the last active super admin."), "Vous ne pouvez pas désactiver le dernier super administrateur actif.");
  assert.equal(fr("Only staff accounts (riders, warehouse staff and administrators) can be switched on or off here."), "Seuls les comptes du personnel (livreurs, personnel d'entrepôt et administrateurs) peuvent être activés ou désactivés ici.");
  assert.equal(fr("Session has been revoked."), "Votre session a été fermée. Reconnectez-vous.");
  assert.equal(fr("Your session expired. Sign in again."), "Votre session a expiré. Reconnectez-vous.");
  assert.equal(fr("This token belongs to another account."), "Ce jeton appartient à un autre compte.");
});

test("the delivery code lockout sentences are French (RD-01)", () => {
  const fr = (m) => localizeApiError(m, "fr");
  const wrong = "Wrong delivery code. Ask the customer for the 4-digit code shown in their app.";
  assert.match(fr(wrong), /^Code de livraison incorrect\./);
  assert.equal(fr(`${wrong} 2 tries left before this step locks.`), "Code de livraison incorrect. Demandez au client le code à 4 chiffres affiché dans son application. Il vous reste 2 essais avant le verrouillage.");
  assert.match(fr(`${wrong} 1 try left before this step locks.`), /Il vous reste 1 essai avant/);
  assert.equal(
    fr("Too many wrong delivery codes. The code step is locked for 15 minutes. Ask the customer to confirm the code in their app, or call the warehouse."),
    "Trop de codes de livraison erronés. La saisie du code est verrouillée pendant 15 minutes. Demandez au client de confirmer le code dans son application, ou appelez l'entrepôt.",
  );
  assert.match(fr("Too many wrong delivery codes. The code step is locked for 1 minute. Ask the customer to confirm the code in their app, or call the warehouse."), /pendant 1 minute\./);
  assert.match(fr("Too many wrong delivery codes. The code step is locked until a warehouse supervisor unlocks it. Call the warehouse."), /jusqu'à ce qu'un superviseur de l'entrepôt/);
  assert.match(fr("Only a warehouse supervisor or an operations administrator can unlock a delivery code."), /^Seul un superviseur/);
  assert.equal(localizeApiError("This delivery code is not locked.", "en"), "This delivery code is not locked.");
});

test("the delivery model's errors read in French", () => {
  const cases = [
    ["Part of this order was already delivered. Contact support to stop the rest.", /déjà été livrée/],
    ["An express parcel is still with the seller. Cancel the order instead.", /encore chez le vendeur/],
    ["Preparation time (days) must be a whole number between 0 and 30.", /délai de préparation/],
    ["Pin your pickup location on the map (Store settings) before offering express delivery.", /livraison express/],
    ["Express delivery must be true or false.", /livraison express/],
    ["Local delivery days must be a whole number between 0 and 30.", /livraison locale/],
    ["Maximum express fee must be a number between 0 and 500.", /plafond des frais express/],
    ["Seller commission must be a number between 0 and 60.", /commission vendeur/],
    ["An express delivery that is delivered cannot become failed.", /Une livraison express « delivered » ne peut pas passer à « failed »/],
  ];
  for (const [en, re] of cases) {
    assert.equal(localizeApiError(en, "en"), en);
    assert.match(localizeApiError(en, "fr"), re, en);
  }
});

test("shopper-side sentences (cart, payments, wallet, store opening) map to French", () => {
  assert.equal(localizeApiError("Insufficient wallet balance.", "fr"), "Solde du portefeuille insuffisant.");
  assert.equal(localizeApiError("You cannot buy your own listing.", "fr"), "Vous ne pouvez pas acheter votre propre annonce.");
  assert.equal(localizeApiError("Mobile money is not available yet. Please use another method.", "fr"), "Le mobile money n'est pas encore disponible. Utilisez un autre moyen de paiement.");
  assert.equal(localizeApiError("Insufficient wallet balance.", "en"), "Insufficient wallet balance.");
});

// The server sends its own French next to the English (docs/contracts/error-text.md). The rule: French page + field present
// -> show it; otherwise the client's own mapping / the English.
const { serverFrenchError, serverFrenchText, frenchRefusals } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("server French (errorFr / messageFr) is used in French only, and only when present", () => {
  assert.equal(serverFrenchError("fr", "Il ne reste que 3 en stock."), "Il ne reste que 3 en stock.");
  assert.equal(serverFrenchError("en", "Il ne reste que 3 en stock."), null);
  assert.equal(serverFrenchError("fr", undefined), null);
  assert.equal(serverFrenchError("fr", "  "), null);
  // the first present field wins
  assert.equal(serverFrenchError("fr", undefined, "Motif"), "Motif");
});

test("messageFr as a list is joined like message, junk is ignored", () => {
  assert.equal(serverFrenchText(["Saisissez un e-mail valide.", "Mot de passe trop court."]), "Saisissez un e-mail valide. Mot de passe trop court.");
  assert.equal(serverFrenchText(["a", 3, null]), "a");
  assert.equal(serverFrenchText(null), "");
});

test("a refusal inside a successful ack shows reasonFr / errorFr in French and keeps the English", () => {
  const data = { ok: false, discount: 0, reason: "Invalid code.", reasonFr: "Code invalide.", lines: [{ id: 1, reason: "Out of stock.", reasonFr: "Rupture de stock." }, { id: 2, reason: "Unknown." }] };
  const fr = frenchRefusals(data, "fr");
  assert.equal(fr.reason, "Code invalide.");
  assert.equal(fr.reasonEn, "Invalid code.");
  assert.equal(fr.discount, 0);
  assert.equal(fr.lines[0].reason, "Rupture de stock.");
  assert.equal(fr.lines[1].reason, "Unknown."); // no French sent: untouched
  assert.equal(frenchRefusals(data, "en"), data); // English readers get the data as it is
  assert.equal(frenchRefusals("text", "fr"), "text");
  assert.equal(frenchRefusals({ payouts: [{ error: "Nope.", errorFr: "Non." }] }, "fr").payouts[0].error, "Non.");
});

const { httpErrorText } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);
test("HTTP error bodies: messageFr in French, message otherwise; lists are joined", () => {
  const body = { message: "File too large.", messageFr: "Fichier trop volumineux." };
  assert.equal(httpErrorText(body, "fr"), "Fichier trop volumineux.");
  assert.equal(httpErrorText(body, "en"), "File too large.");
  assert.equal(httpErrorText({ message: ["a", "b"] }, "fr"), "a b");
  assert.equal(httpErrorText({ message: ["a", "b"], messageFr: ["x", "y"] }, "fr"), "x y");
  assert.equal(httpErrorText({}, "fr"), undefined);
});

test("admin-controls contract errors map to French (docs/contracts/admin-controls.md §8)", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("Messaging sellers is closed. Contact support from your account."), "La messagerie avec les vendeurs est fermée. Contactez le support depuis votre compte.");
  assert.equal(fr("Returns are decided by KOMORIKO support."), "Les retours sont décidés par le support KOMORIKO.");
  assert.equal(fr("Your request is already with KOMORIKO support."), "Votre demande est déjà entre les mains du support KOMORIKO.");
  assert.match(fr("Not enough stock to send a replacement. Ask the seller to restock the item, or reject the request."), /^Stock insuffisant pour envoyer un remplacement/);
  assert.match(fr("Not enough stock for this exchange. Ask the seller to restock the item, or reject the request."), /^Stock insuffisant pour cet échange/);
  assert.match(fr("This store has no pinned pickup location. Ask the seller to pin it in Store settings before turning on express delivery."), /^Cette boutique n’a pas de lieu de collecte placé sur la carte/);
  assert.equal(fr("Policy change not found."), "Modification de politique introuvable.");
  assert.equal(fr("This policy change was already decided."), "Cette modification de politique a déjà été traitée.");
  assert.equal(fr("Tell the seller why the policy was not approved."), "Expliquez au vendeur pourquoi la politique n’a pas été approuvée.");
  assert.equal(fr("Nothing to publish: write at least one policy."), "Rien à publier : rédigez au moins une politique.");
  assert.equal(fr("Status must be pending, approved, rejected or all."), "Le statut doit être en attente, approuvé, refusé ou tous.");
  assert.equal(fr("Support response time must be a number between 0.001 and 720."), "Le délai de réponse du support doit être un nombre entre 0,001 et 720.");
  // English readers get every sentence untouched.
  assert.equal(localizeApiError("Policy change not found.", "en"), "Policy change not found.");
});

test("wallet switch: the refusals the server sends while the wallet is off map to French", () => {
  assert.equal(localizeApiError("The wallet is not available right now.", "fr"), "Le portefeuille n'est pas disponible pour le moment.");
  assert.match(localizeApiError("The wallet is switched off and this payment cannot be refunded to its original method from here. Switch the wallet back on to refund it.", "fr"), /Réactivez le portefeuille/);
  assert.match(localizeApiError("This exchange costs more than the original item and the wallet is not available right now. Choose an item of the same price or less.", "fr"), /même prix ou moins cher/);
  assert.equal(localizeApiError("The wallet is not available right now.", "en"), "The wallet is not available right now.");
});

test("rider incentive errors map to French (docs/contracts/rider-incentives.md)", () => {
  const fr = (m) => localizeApiError(m, "fr");
  assert.equal(fr("Only finance admins can approve, pay or void rider pay."), "Seuls les administrateurs financiers peuvent approuver, payer ou annuler la rémunération des livreurs.");
  assert.equal(fr("Only finance admins and warehouse managers can see rider pay."), "Seuls les administrateurs financiers et les responsables d'entrepôt peuvent voir la rémunération des livreurs.");
  assert.equal(fr("Only finance admins can change the rider incentive rates of a warehouse."), "Seuls les administrateurs financiers peuvent modifier les tarifs de prime des livreurs d'un entrepôt.");
  assert.equal(fr("Only approved lines can be marked paid. Approve them first."), "Seules les lignes approuvées peuvent être marquées payées. Approuvez-les d'abord.");
  assert.equal(fr("There are no pending lines to approve."), "Il n'y a aucune ligne en attente à approuver.");
  assert.equal(fr("Those lines cannot be voided."), "Ces lignes ne peuvent pas être annulées.");
  assert.equal(fr("Choose at least one line."), "Choisissez au moins une ligne.");
  assert.equal(fr("Choose the lines or a period."), "Choisissez les lignes ou une période.");
  assert.equal(fr("Choose a valid pay period."), "Choisissez une période de paie valide.");
  assert.equal(fr("Choose at most 2000 lines at a time."), "Choisissez 2000 lignes au maximum à la fois.");
  assert.equal(fr("Pickup rate must be a number between 0 and 100."), "Le tarif de collecte doit être un nombre entre 0 et 100.");
  assert.equal(fr("Delivery rate must have at most two decimals."), "Le tarif de livraison : deux décimales au maximum.");
  assert.equal(fr("Rider incentives switch must be one of: true, false."), "L'option de prime des livreurs doit être « vrai » ou « faux ».");
  assert.equal(localizeApiError("Those lines cannot be voided.", "en"), "Those lines cannot be voided.");
});
