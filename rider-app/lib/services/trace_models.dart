// The rider's own history (`rider:history`, docs/contracts/rider-trace.md): what they collected, handed over and failed.

/// The rows a rider's own list shows: the rider's moves and the scan-in that proves a drop-off at the warehouse (not the
/// desk's hand-overs, which are not the rider's work).
const kHistoryTypes = ['picked_up', 'delivered', 'scanned_in', 'failed'];

/// One row of the ledger as the rider sees it.
class TraceEntry {
  const TraceEntry({
    required this.id,
    required this.taskId,
    required this.orderReference,
    required this.kind,
    required this.type,
    required this.at,
    this.parcelCount = 1,
    this.parcelIds = const [],
    this.reason,
  });

  final String id, taskId, orderReference, kind;

  /// `picked_up` | `delivered` | `scanned_in` | `failed` (the list asks for those; others are shown by their own name).
  final String type;
  final DateTime at;

  /// The leg's boxes (1 when the leg carries no label) and their codes.
  final int parcelCount;
  final List<String> parcelIds;
  final String? reason;

  /// A failed attempt, shown in red.
  bool get isFailure => type == 'failed';

  static TraceEntry? tryParse(Object? j) {
    if (j is! Map) return null;
    final id = j['id'], at = j['at'] is String ? DateTime.tryParse(j['at'] as String)?.toLocal() : null;
    if (id is! String || at == null) return null;
    final count = j['parcelCount'];
    final codes = j['parcelIds'];
    final reason = j['reason'];
    return TraceEntry(
      id: id,
      taskId: '${j['taskId'] ?? ''}',
      orderReference: '${j['orderReference'] ?? ''}',
      kind: '${j['kind'] ?? ''}',
      type: '${j['type'] ?? ''}',
      at: at,
      parcelCount: count is num && count >= 1 ? count.toInt() : 1,
      parcelIds: codes is List ? [for (final c in codes) if (c is String) c] : const [],
      reason: reason is String && reason.trim().isNotEmpty ? reason.trim() : null,
    );
  }
}

/// A page of the rider's history and the cursor of the next one (null = no more).
class TracePage {
  const TracePage(this.items, this.nextCursor);
  final List<TraceEntry> items;
  final String? nextCursor;

  static TracePage fromJson(Object? j) {
    if (j is! Map) throw const FormatException('history answer');
    final raw = j['items'];
    final next = j['nextCursor'];
    final items = <TraceEntry>[];
    if (raw is List) {
      for (final e in raw) {
        final entry = TraceEntry.tryParse(e);
        if (entry != null) items.add(entry);
      }
    }
    return TracePage(items, next is String && next.isNotEmpty ? next : null);
  }
}
