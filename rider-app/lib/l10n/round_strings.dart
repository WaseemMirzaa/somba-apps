// Typed accessors for the round texts (round_messages.dart).
import 'strings.dart';

extension RoundStrings on Strings {
  String get roundToPickUp => t('round_to_pick_up');
  String get roundToDeliver => t('round_to_deliver');
  String get roundNearestFirst => t('round_nearest_first');
  String roundBag(int load, int capacity) => t('round_bag', {'load': load, 'capacity': capacity});
  String get roundBagFull => t('round_bag_full');
  String get roundMap => t('round_map');
  String get roundMapTitle => t('round_map_title');
  String get roundNoPosition => t('round_no_position');
  String roundNoPin(int n) => n == 1 ? t('round_no_pin_one') : t('round_no_pin_many', {'n': n});
  String get roundNoStops => t('round_no_stops');
  String roundAway(String distance) => t('round_away', {'distance': distance});
  String get roundStopPickUp => t('round_stop_pick_up');
  String get roundStopDeliver => t('round_stop_deliver');
  String get roundYou => t('round_you');
  String get roundFreeRoute => t('round_free_route');
}
