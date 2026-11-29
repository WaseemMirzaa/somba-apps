import 'dart:async';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../l10n/incentive_strings.dart';
import '../l10n/payout_strings.dart';
import '../l10n/strings.dart';
import '../services/earnings_models.dart';
import '../services/earnings_store.dart';
import '../theme/app_theme.dart';
import '../widgets/ui.dart';

/// "Earnings" on the Work screen (`rider:earnings`): the per-parcel incentive of today and this week, what is still to be paid
/// against what was paid, and the lines. The Work screen shows it only while the platform pays incentives. Amounts are the rider's
/// own; the rates are not here.
class EarningsCard extends StatelessWidget {
  const EarningsCard({super.key, required this.s});
  final Strings s;

  @override
  Widget build(BuildContext context) {
    final e = EarningsStore.instance;
    final v = e.view;
    return SurfaceCard(
      key: const ValueKey('work-earnings'),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(s.earnTitle, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14.5)),
        const SizedBox(height: 2),
        Text(s.earnSub, style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.35)),
        const SizedBox(height: 12),
        if (v == null && e.loading)
          const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Center(child: SizedBox(height: 20, width: 20, child: CircularProgressIndicator(strokeWidth: 2.4))))
        else if (v == null && e.loadError != null)
          Row(children: [
            Expanded(child: Text(s.earnLoadFailed, key: const ValueKey('earn-error'), style: const TextStyle(color: AppColors.danger, fontSize: 13))),
            TextButton(key: const ValueKey('earn-retry'), onPressed: () => unawaited(_retry(context, e.load)), child: Text(s.earnRetry)),
          ])
        else if (v != null) ...[
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(child: _Total(key: const ValueKey('earn-today'), label: s.earnToday, totals: v.today, s: s)),
            const SizedBox(width: 12),
            Expanded(child: _Total(key: const ValueKey('earn-week'), label: s.earnWeek, totals: v.week, s: s)),
          ]),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(child: _Pill(key: const ValueKey('earn-pending'), label: s.earnPending, value: s.usd(v.week.unpaidUsd), color: AppColors.accent)),
            const SizedBox(width: 12),
            Expanded(child: _Pill(key: const ValueKey('earn-paid'), label: s.earnPaid, value: s.usd(v.week.paidUsd), color: AppColors.success)),
          ]),
          const SizedBox(height: 14),
          Text(s.earnList, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
          const SizedBox(height: 4),
          if (e.lines.isEmpty)
            Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Text(s.earnEmpty, key: const ValueKey('earn-empty'), style: const TextStyle(color: AppColors.muted, fontSize: 13, height: 1.4)))
          else ...[
            for (final l in e.lines) _LineRow(line: l, s: s),
            if (e.nextCursor != null)
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(key: const ValueKey('earn-more'), onPressed: e.loadingMore ? null : () => unawaited(_retry(context, e.loadMore)), child: Text(e.loadingMore ? '…' : s.earnMore)),
              ),
          ],
          if (e.loadError != null)
            Row(children: [
              Expanded(child: Text(s.earnLoadFailed, key: const ValueKey('earn-error'), style: const TextStyle(color: AppColors.danger, fontSize: 12.5))),
              TextButton(key: const ValueKey('earn-retry'), onPressed: () => unawaited(_retry(context, e.load)), child: Text(s.earnRetry)),
            ]),
        ],
      ]),
    );
  }

  /// A read the rider asked for (retry, show more): a failure is said in a snackbar as well as in the card.
  Future<void> _retry(BuildContext context, Future<void> Function() read) async {
    await read();
    if (EarningsStore.instance.loadError != null && context.mounted) showSnack(context, s.earnLoadFailed);
  }
}

class _Total extends StatelessWidget {
  const _Total({super.key, required this.label, required this.totals, required this.s});
  final String label;
  final EarningsTotals totals;
  final Strings s;

  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(label, style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
        const SizedBox(height: 2),
        Text(s.usd(totals.amountUsd), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 20)),
        Text(s.earnParcelsLine(totals.pickups, totals.deliveries), style: const TextStyle(color: AppColors.muted, fontSize: 12)),
      ]);
}

class _Pill extends StatelessWidget {
  const _Pill({super.key, required this.label, required this.value, required this.color});
  final String label, value;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(14)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(label, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.inkSoft, fontSize: 12)),
          Text(value, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
        ]),
      );
}

class _LineRow extends StatelessWidget {
  const _LineRow({required this.line, required this.s});
  final EarningLine line;
  final Strings s;

  @override
  Widget build(BuildContext context) {
    final color = line.isVoided ? AppColors.faint : (line.isPaid ? AppColors.success : (line.isAdjustment ? AppColors.danger : AppColors.accent));
    final when = _when(line.earnedAt, s);
    final detail = [
      '${s.earnBasis(line.basis)} · ${s.earnSignedParcels(line.parcels)}',
      '${line.orderReference} · $when',
    ];
    final status = line.isPaidByMobileMoney ? s.earnPaidMobileMoney : s.earnStatus(line.status);
    final reason = line.adjustReason;
    return Padding(
      key: ValueKey('earn-${line.id}'),
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (line.isAdjustment)
              Padding(
                padding: const EdgeInsets.only(bottom: 3),
                child: Text(
                  [s.earnAdjustment, if (reason != null) s.earnAdjustReason(reason)].join(' · '),
                  key: ValueKey('earn-adjust-${line.id}'),
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: AppColors.danger, fontSize: 12.5, fontWeight: FontWeight.w700),
                ),
              ),
            Text(detail[0], style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
            Text(detail[1], maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
            Text(
              [status, if (line.isPaid && line.paidRef != null) s.earnRef(line.paidRef!)].join(' · '),
              key: ValueKey('earn-status-${line.id}'),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: color, fontSize: 12.5, fontWeight: FontWeight.w600),
            ),
          ]),
        ),
        const SizedBox(width: 8),
        Text(
          s.usd(line.amountUsd),
          style: TextStyle(
              fontWeight: FontWeight.w800,
              fontSize: 14,
              color: line.isVoided ? AppColors.faint : (line.amountUsd < 0 ? AppColors.danger : AppColors.ink),
              decoration: line.isVoided ? TextDecoration.lineThrough : null),
        ),
      ]),
    );
  }
}

/// "14:05" today, "Mar 9, 14:05" before (in the app's language).
String _when(DateTime t, Strings s) {
  final now = DateTime.now();
  final same = t.year == now.year && t.month == now.month && t.day == now.day;
  try {
    final clock = DateFormat.Hm(s.lang).format(t);
    return same ? clock : '${DateFormat.MMMd(s.lang).format(t)}, $clock';
  } catch (_) {
    final clock = '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
    return same ? clock : '${t.toIso8601String().substring(0, 10)}, $clock';
  }
}
