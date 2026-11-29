// Typed accessors for the Earnings card texts (incentive_messages.dart).
import 'strings.dart';

extension IncentiveStrings on Strings {
  String get earnTitle => t('earn_title');
  String get earnSub => t('earn_sub');
  String get earnToday => t('earn_today');
  String get earnWeek => t('earn_week');
  String get earnPending => t('earn_pending');
  String get earnPaid => t('earn_paid');
  String get earnList => t('earn_list');
  String get earnEmpty => t('earn_empty');
  String get earnMore => t('earn_more');
  String get earnLoadFailed => t('earn_load_failed');
  String get earnRetry => t('earn_retry');

  /// "3 picked up · 5 delivered".
  String earnParcelsLine(int pickups, int deliveries) => t('earn_parcels_line', {'p': pickups, 'd': deliveries});

  /// "Pickup" / "Delivery".
  String earnBasis(String basis) => has('earn_basis_$basis') ? t('earn_basis_$basis') : basis;

  /// "Pending", "Approved", "Paid", "Cancelled" (anything else: the status's own word).
  String earnStatus(String status) => has('earn_status_$status') ? t('earn_status_$status') : status;

  String earnRef(String ref) => t('earn_ref', {'ref': ref});

  /// "1 parcel" / "3 parcels".
  String earnParcelCount(int n) => n <= 1 ? t('earn_parcel_one') : t('earn_parcels', {'n': n});
}
