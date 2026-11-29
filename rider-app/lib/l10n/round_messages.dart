// The texts of the round (R6 / T3): the Deliveries list grouped into "To pick up" / "To deliver", the optional nearest-first sort, the
// bag and the round map: key -> (English, French). Spread into `kMessages` (messages.dart), typed accessors in round_strings.dart.

const Map<String, (String, String)> kRoundMessages = {
  'round_to_pick_up': ('To pick up', 'À enlever'),
  'round_to_deliver': ('To deliver', 'À livrer'),
  'round_nearest_first': ('Nearest first', 'Les plus proches d’abord'),
  'round_bag': ('Bag {load}/{capacity}', 'Sac {load}/{capacity}'),
  'round_bag_full': ('Bag full', 'Sac plein'),
  'round_map': ('Round map', 'Carte de la tournée'),
  'round_map_title': ('Your round', 'Votre tournée'),
  'round_no_position': ('Your position is not available, so the stops cannot be sorted by distance.', 'Votre position n’est pas disponible : les arrêts ne peuvent pas être triés par distance.'),
  'round_no_pin_one': ('1 stop has no exact pin on the map.', '1 arrêt n’a pas de repère exact sur la carte.'),
  'round_no_pin_many': ('{n} stops have no exact pin on the map.', '{n} arrêts n’ont pas de repère exact sur la carte.'),
  'round_no_stops': ('Nothing to show: you have no open stops.', 'Rien à afficher : vous n’avez aucun arrêt en cours.'),
  'round_away': ('{distance} away', 'À {distance}'),
  'round_stop_pick_up': ('Pick up', 'Enlever'),
  'round_stop_deliver': ('Deliver', 'Livrer'),
  'round_you': ('Your position', 'Votre position'),
  'round_free_route': ('You choose the order and the route.', 'Vous choisissez l’ordre et l’itinéraire.'),
};
