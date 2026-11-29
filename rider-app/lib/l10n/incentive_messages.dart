// The texts of the "Earnings" card (`rider:earnings`, per-parcel incentives): key -> (English, French). Spread into `kMessages`
// (messages.dart), typed accessors in incentive_strings.dart.

const Map<String, (String, String)> kIncentiveMessages = {
  'earn_title': ('Earnings', 'Gains'),
  'earn_sub': ('A bonus per parcel, on top of your salary.', 'Une prime par colis, en plus de votre salaire.'),
  'earn_today': ('Today', 'Aujourd’hui'),
  'earn_week': ('This week', 'Cette semaine'),
  'earn_pending': ('To be paid', 'À payer'),
  'earn_paid': ('Paid', 'Payé'),
  'earn_parcels_line': ('{p} picked up · {d} delivered', '{p} collectés · {d} livrés'),
  'earn_list': ('Lines', 'Détail'),
  'earn_empty': ('Nothing earned yet. You earn when a parcel you collected is scanned in at the warehouse, and when you hand one over.', 'Rien de gagné pour le moment. Vous gagnez quand un colis collecté est scanné à l’entrepôt, et quand vous en remettez un.'),
  'earn_basis_pickup': ('Pickup', 'Collecte'),
  'earn_basis_delivery': ('Delivery', 'Livraison'),
  'earn_status_pending': ('Pending', 'En attente'),
  'earn_status_approved': ('Approved', 'Approuvé'),
  'earn_status_paid': ('Paid', 'Payé'),
  'earn_status_voided': ('Cancelled', 'Annulé'),
  'earn_ref': ('ref. {ref}', 'réf. {ref}'),
  'earn_parcels': ('{n} parcels', '{n} colis'),
  'earn_parcel_one': ('1 parcel', '1 colis'),
  'earn_more': ('Show more', 'Voir plus'),
  'earn_load_failed': ('Could not load your earnings.', 'Impossible de charger vos gains.'),
  'earn_retry': ('Try again', 'Réessayer'),
  'earn_paid_note': ('Incentive paid. See Earnings in My work.', 'Prime payée. Voir Gains dans Mon travail.'),
};
