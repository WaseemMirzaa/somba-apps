// Typed accessors for the work-history texts (trace_messages.dart).
import 'strings.dart';

extension TraceStrings on Strings {
  String get historyTitle => t('history_title');
  String get historyEmpty => t('history_empty');
  String get historyMore => t('history_more');
  String get historyLoadFailed => t('history_load_failed');
  String get historyRetry => t('history_retry');

  /// "Picked up", "Handed over", "Dropped at the warehouse", "Failed attempt" (anything else: the type's own words).
  String historyType(String type) => has('history_$type') ? t('history_$type') : type.replaceAll('_', ' ');

  /// "1 parcel" / "3 parcels".
  String historyParcels(int n) => n <= 1 ? t('history_parcel_one') : t('history_parcels', {'n': n});
}
