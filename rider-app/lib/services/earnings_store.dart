import 'package:flutter/foundation.dart';
import 'earnings_models.dart';
import 'rider_store.dart';

/// The rider's incentive earnings (`rider:earnings`): totals and lines, read when the Work screen opens and again when the
/// server says a line changed (`earnings:updated`: earned, approved, paid or voided). An older answer stays on screen while a
/// read fails ([loadError] says so). Nothing is read while incentives are off.
class EarningsStore extends ChangeNotifier {
  EarningsStore._();
  static final EarningsStore instance = EarningsStore._();

  static const pageSize = 15;

  EarningsView? view;
  final List<EarningLine> lines = [];
  String? nextCursor;
  bool loading = false;
  bool loadingMore = false;

  /// The last read failed (shown with a retry); cleared by the next good answer.
  Object? loadError;

  bool get loaded => view != null;

  Future<dynamic> _ask(Map<String, dynamic> body) => RiderStore.instance.request('rider:earnings', body);

  /// Read the totals and the first page again (the lines are replaced). Quiet on failure.
  Future<void> load() async {
    if (loading) return;
    loading = true;
    notifyListeners();
    try {
      final v = EarningsView.fromJson(await _ask({'limit': pageSize}));
      view = v;
      lines
        ..clear()
        ..addAll(v.lines);
      nextCursor = v.nextCursor;
      loadError = null;
    } catch (e) {
      loadError = e;
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  /// Read the next page of lines (a line already shown is not added twice).
  Future<void> loadMore() async {
    final cursor = nextCursor;
    if (cursor == null || loadingMore || loading) return;
    loadingMore = true;
    notifyListeners();
    try {
      final v = EarningsView.fromJson(await _ask({'limit': pageSize, 'cursor': cursor}));
      final have = lines.map((l) => l.id).toSet();
      lines.addAll(v.lines.where((l) => !have.contains(l.id)));
      nextCursor = v.nextCursor;
      loadError = null;
    } catch (e) {
      loadError = e;
    } finally {
      loadingMore = false;
      notifyListeners();
    }
  }

  /// Sign-out: forget everything.
  void clear() {
    view = null;
    lines.clear();
    nextCursor = null;
    loading = false;
    loadingMore = false;
    loadError = null;
    notifyListeners();
  }
}
