// The texts of the work history (`rider:history`): key -> (English, French). Spread into `kMessages` (messages.dart),
// typed accessors in trace_strings.dart.

const Map<String, (String, String)> kTraceMessages = {
  'history_title': ('History', 'Historique'),
  'history_empty': ('Nothing yet. Your pick-ups and deliveries will be listed here.', 'Rien pour le moment. Vos collectes et livraisons apparaîtront ici.'),
  'history_picked_up': ('Picked up', 'Récupérée'),
  'history_delivered': ('Handed over', 'Remise'),
  'history_scanned_in': ('Dropped at the warehouse', 'Déposée à l’entrepôt'),
  'history_failed': ('Failed attempt', 'Tentative échouée'),
  'history_parcels': ('{n} parcels', '{n} colis'),
  'history_parcel_one': ('1 parcel', '1 colis'),
  'history_more': ('Show more', 'Voir plus'),
  'history_load_failed': ('Could not load your history.', 'Impossible de charger votre historique.'),
  'history_retry': ('Try again', 'Réessayer'),
};
