// The rider's own per-parcel incentive (`rider:earnings`, docs/contracts/rider-incentives.md): totals for today, this week and
// the pay period, and the lines (one per pickup or delivery credit). Amounts are USD. The rates never reach the app.

/// Counts and money of a set of lines (voided lines are not in it).
class EarningsTotals {
  const EarningsTotals({this.pickups = 0, this.deliveries = 0, this.parcels = 0, this.amountUsd = 0, this.pendingUsd = 0, this.approvedUsd = 0, this.sendingUsd = 0, this.paidUsd = 0});

  final int pickups, deliveries, parcels;
  final double amountUsd, pendingUsd, approvedUsd, sendingUsd, paidUsd;

  /// Earned but not paid yet: still to be approved, approved and waiting, or on its way by mobile money (`sending`).
  double get unpaidUsd => pendingUsd + approvedUsd + sendingUsd;

  static EarningsTotals parse(Object? j) {
    if (j is! Map) return const EarningsTotals();
    int i(Object? v) => v is num ? v.toInt() : 0;
    double d(Object? v) => v is num ? v.toDouble() : 0;
    return EarningsTotals(
      pickups: i(j['pickups']),
      deliveries: i(j['deliveries']),
      parcels: i(j['parcels']),
      amountUsd: d(j['amountUsd']),
      pendingUsd: d(j['pendingUsd']),
      approvedUsd: d(j['approvedUsd']),
      sendingUsd: d(j['sendingUsd']),
      paidUsd: d(j['paidUsd']),
    );
  }
}

/// One line: a parcel count at a rate, for a pickup (`basis` pickup) or a delivery, and where it stands.
class EarningLine {
  const EarningLine({
    required this.id,
    required this.orderReference,
    required this.kind,
    required this.basis,
    required this.parcels,
    required this.amountUsd,
    required this.status,
    required this.earnedAt,
    this.paidRef,
    this.voidReason,
    this.adjustsId,
    this.adjustReason,
    this.payoutId,
    this.payoutNote,
  });

  final String id, orderReference, kind, basis, status;
  final int parcels;
  final double amountUsd;
  final DateTime earnedAt;
  final String? paidRef, voidReason;

  /// F3: the line this one corrects (an adjustment: its amount and parcels are negative), why, the mobile-money payout that
  /// carries it, and the note left when a payout failed. All null on an older server.
  final String? adjustsId, adjustReason, payoutId, payoutNote;

  bool get isAdjustment => adjustsId != null;
  bool get isSending => status == 'sending';

  /// Paid through a mobile-money payout (not by hand).
  bool get isPaidByMobileMoney => isPaid && payoutId != null;
  bool get isPaid => status == 'paid';
  bool get isVoided => status == 'voided';

  static EarningLine? tryParse(Object? j) {
    if (j is! Map) return null;
    final id = j['id'];
    final at = j['earnedAt'] is String ? DateTime.tryParse(j['earnedAt'] as String)?.toLocal() : null;
    if (id is! String || at == null) return null;
    final ref = j['paidRef'], why = j['voidReason'];
    String? text(Object? v) => v is String && v.trim().isNotEmpty ? v.trim() : null;
    final adjusts = text(j['adjustsId']);
    final rawParcels = j['parcels'] is num ? (j['parcels'] as num).toInt() : 1;
    // An adjustment keeps its negative count; any other line counts at least one parcel.
    final parcels = adjusts != null && rawParcels != 0 ? rawParcels : (rawParcels >= 1 ? rawParcels : 1);
    return EarningLine(
      id: id,
      orderReference: '${j['orderReference'] ?? ''}',
      kind: '${j['kind'] ?? ''}',
      basis: '${j['basis'] ?? ''}',
      parcels: parcels,
      amountUsd: j['amountUsd'] is num ? (j['amountUsd'] as num).toDouble() : 0,
      status: '${j['status'] ?? 'pending'}',
      earnedAt: at,
      paidRef: ref is String && ref.trim().isNotEmpty ? ref.trim() : null,
      voidReason: why is String && why.trim().isNotEmpty ? why.trim() : null,
      adjustsId: adjusts,
      adjustReason: text(j['adjustReason']),
      payoutId: text(j['payoutId']),
      payoutNote: text(j['payoutNote']),
    );
  }
}

/// The answer of `rider:earnings`: whether the platform pays incentives, the three totals, one page of lines and the next cursor.
class EarningsView {
  const EarningsView({required this.enabled, required this.today, required this.week, required this.period, required this.lines, this.nextCursor});

  final bool enabled;
  final EarningsTotals today, week, period;
  final List<EarningLine> lines;
  final String? nextCursor;

  static EarningsView fromJson(Object? j) {
    if (j is! Map) throw const FormatException('earnings answer');
    final raw = j['lines'];
    final next = j['nextCursor'];
    return EarningsView(
      enabled: j['enabled'] == true,
      today: EarningsTotals.parse(j['today']),
      week: EarningsTotals.parse(j['week']),
      period: EarningsTotals.parse(j['periodTotals']),
      lines: [
        if (raw is List)
          for (final l in raw)
            if (EarningLine.tryParse(l) != null) EarningLine.tryParse(l)!,
      ],
      nextCursor: next is String && next.isNotEmpty ? next : null,
    );
  }
}
