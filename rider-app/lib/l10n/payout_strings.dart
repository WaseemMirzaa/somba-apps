// Typed accessors for the texts in payout_messages.dart.
import 'strings.dart';

extension PayoutStrings on Strings {
  String get payoutTitle => t('payout_title');
  String get payoutSub => t('payout_sub');
  String get payoutNotSet => t('payout_not_set');
  String get payoutEdit => t('payout_edit');
  String get payoutAdd => t('payout_add');
  String get payoutPhone => t('payout_phone');
  String get payoutNetwork => t('payout_network');
  String get payoutNetworkChoose => t('payout_network_choose');
  String get payoutNetworkAuto => t('payout_network_auto');
  String get payoutRemove => t('payout_remove');
  String get payoutSaved => t('payout_saved');
  String get payoutRemoved => t('payout_removed');
  String get payoutLoadFailed => t('payout_load_failed');
  String get payoutErrPhone => t('payout_err_phone');
  String get payoutErrOperator => t('payout_err_operator');
  String get earnPaidMobileMoney => t('earn_paid_mm');
  String get earnAdjustment => t('earn_adjustment');

  /// The reason of an adjustment line: the server's English sentence, in French when the app is.
  /// "Delivery not received (dispute X)" -> "Livraison non reçue (litige X)"; any other reason is shown as received.
  String earnAdjustReason(String reason) {
    final m = RegExp(r'^Delivery not received \(dispute (.+)\)$').firstMatch(reason.trim());
    return m == null ? reason : t('earn_adjust_not_received', {'id': m.group(1)});
  }

  /// "1 parcel" / "3 parcels", with a minus sign when negative ("−2 parcels", an adjustment).
  String earnSignedParcels(int n) => n < 0 ? '−${t(n == -1 ? 'earn_parcel_one' : 'earn_parcels', {'n': -n})}' : (n <= 1 ? t('earn_parcel_one') : t('earn_parcels', {'n': n}));
}
