import 'dart:async';
import 'package:flutter/foundation.dart';
import 'rider_store.dart';
import 'trace_models.dart';

/// The rider's history (`rider:history`): every pick-up, hand-over and failed attempt with its time and parcels, newest first,
/// in pages (a cursor). Read when the Work screen opens and again when the rider pulls to refresh or the queue changes; an
/// older list stays on screen while a read fails ([loadError] says so).
class TraceStore extends ChangeNotifier {
  TraceStore._();
  static final TraceStore instance = TraceStore._();

  static const pageSize = 20;

  final List<TraceEntry> entries = [];
  String? nextCursor;
  bool loading = false;
  bool loadingMore = false;
  bool loaded = false;

  /// The last read failed (shown with a retry); cleared by the next good answer.
  Object? loadError;

  Future<dynamic> _ask(Map<String, dynamic> body) => RiderStore.instance.request('rider:history', body);

  /// A read was asked for before the socket was ready (the Work screen is built the moment the rider signs in, a beat before the
  /// server has verified the socket and joined its rooms, and an event sent then is refused as "Riders only."): it is held here and
  /// made by [onSocketReady]. Shown as the spinner, not as an error.
  bool waiting = false;

  /// The server verified the socket (`ready`): make the read that was held.
  void onSocketReady() {
    if (waiting) unawaited(load());
  }

  /// Read the first page again (the list is replaced). Quiet on failure.
  Future<void> load() async {
    if (loading) return;
    if (!RiderStore.instance.canAsk) {
      waiting = true;
      notifyListeners();
      return;
    }
    waiting = false;
    loading = true;
    notifyListeners();
    try {
      final page = TracePage.fromJson(await _ask({'types': kHistoryTypes, 'limit': pageSize}));
      entries
        ..clear()
        ..addAll(page.items);
      nextCursor = page.nextCursor;
      loaded = true;
      loadError = null;
    } catch (e) {
      loadError = e;
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  /// Read the next page and add it (a row already in the list is not added twice).
  Future<void> loadMore() async {
    final cursor = nextCursor;
    if (cursor == null || loadingMore || loading) return;
    loadingMore = true;
    notifyListeners();
    try {
      final page = TracePage.fromJson(await _ask({'types': kHistoryTypes, 'limit': pageSize, 'cursor': cursor}));
      final have = entries.map((e) => e.id).toSet();
      entries.addAll(page.items.where((e) => !have.contains(e.id)));
      nextCursor = page.nextCursor;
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
    entries.clear();
    nextCursor = null;
    loading = false;
    loadingMore = false;
    loaded = false;
    waiting = false;
    loadError = null;
    notifyListeners();
  }
}
