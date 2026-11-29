// The texts of the payout number (`rider:payoutAccount:*`) and of the payout / adjustment states on the Earnings card:
// key -> (English, French). Spread into `kMessages` (messages.dart), typed accessors in payout_strings.dart.

const Map<String, (String, String)> kPayoutMessages = {
  'payout_title': ('Payout number', 'Numéro de paiement'),
  'payout_sub': ('The mobile-money number your incentive is sent to.', 'Le numéro mobile money où votre prime est envoyée.'),
  'payout_not_set': ('Not set', 'Non défini'),
  'payout_edit': ('Edit', 'Modifier'),
  'payout_add': ('Add', 'Ajouter'),
  'payout_phone': ('Mobile-money number', 'Numéro mobile money'),
  'payout_network': ('Network', 'Réseau'),
  'payout_network_choose': ('Choose a network', 'Choisissez un réseau'),
  'payout_network_auto': ('Detected automatically when possible', 'Détecté automatiquement quand c’est possible'),
  'payout_remove': ('Remove number', 'Supprimer le numéro'),
  'payout_saved': ('Payout number saved.', 'Numéro de paiement enregistré.'),
  'payout_removed': ('Payout number removed.', 'Numéro de paiement supprimé.'),
  'payout_load_failed': ('Could not load your payout number.', 'Impossible de charger votre numéro de paiement.'),
  'payout_err_phone': ('Enter a valid DRC mobile number, like +243 81 234 5678.', 'Saisissez un numéro mobile congolais valide, par exemple +243 81 234 5678.'),
  'payout_err_operator': ('Choose the mobile-money network of this number.', 'Choisissez le réseau mobile money de ce numéro.'),
  'earn_status_sending': ('Sending…', 'Envoi en cours…'),
  'earn_paid_mm': ('Paid by mobile money', 'Payé par mobile money'),
  'earn_adjustment': ('Adjustment', 'Ajustement'),
  'earn_adjust_not_received': ('Delivery not received (dispute {id})', 'Livraison non reçue (litige {id})'),
};

/// The server's own messages for the payout number (always English), in French.
const Map<String, String> kPayoutServerErrorsFr = {
  'Enter a valid DRC mobile number, like +243 81 234 5678.': 'Saisissez un numéro mobile congolais valide, par exemple +243 81 234 5678.',
  'Choose the mobile-money network of this number.': 'Choisissez le réseau mobile money de ce numéro.',
  'Choose a valid mobile-money network.': 'Choisissez un réseau mobile money valide.',
  'pawaPay could not tell the network of this number. Check the number.': 'pawaPay n’a pas pu déterminer le réseau de ce numéro. Vérifiez le numéro.',
};
