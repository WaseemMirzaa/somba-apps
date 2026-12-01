import 'dart:async';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../l10n/notification_text.dart' show translateReason;
import '../l10n/strings.dart';
import '../l10n/trace_strings.dart';
import '../services/earnings_store.dart';
import '../services/rider_store.dart';
import '../services/trace_models.dart';
import '../services/trace_store.dart';
import '../theme/app_theme.dart';
import '../widgets/language_switcher.dart';
import '../widgets/ui.dart';
import 'earnings_card.dart';

/// The rider's work (tasks done today, this week, all time; completed, in progress, failed, success rate, completed by type)
/// all computed by the server, and their history: each pick-up, hand-over and failed attempt with its time and parcels
/// (`rider:history`). The salary is not here; the per-parcel incentive is the Earnings card (`rider:earnings`), shown only while the
/// platform pays it (`riderIncentivesEnabled`, live).
class WorkScreen extends StatefulWidget {
  const WorkScreen({super.key});

  @override
  State<WorkScreen> createState() => _WorkScreenState();
}

class _WorkScreenState extends State<WorkScreen> {
  @override
  void initState() {
    super.initState();
    // The history is read when the screen opens (and again on pull-to-refresh); an earlier read stays on screen meanwhile.
    if (!TraceStore.instance.loaded) unawaited(TraceStore.instance.load());
    if (RiderStore.instance.incentivesEnabled) unawaited(EarningsStore.instance.load());
  }

  Future<void> _refresh() => Future.wait([RiderStore.instance.refresh(), TraceStore.instance.load(), if (RiderStore.instance.incentivesEnabled) EarningsStore.instance.load()]);

  @override
  Widget build(BuildContext context) {
    final store = RiderStore.instance;
    final top = MediaQuery.of(context).padding.top;
    return ListenableBuilder(
      listenable: Listenable.merge([store, TraceStore.instance, EarningsStore.instance]),
      builder: (context, _) {
        final s = Strings.of(context);
        final e = store.stats;
        return RefreshIndicator(
          onRefresh: _refresh,
          child: ListView(padding: EdgeInsets.zero, children: [
            Container(
              padding: EdgeInsets.fromLTRB(20, top + 22, 20, 26),
              decoration: const BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.vertical(bottom: Radius.circular(26))),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Expanded(child: Text(s.navWork, style: TextStyle(color: Colors.white.withValues(alpha: 0.9), fontSize: 14))),
                  // Large text must not push the switcher out of the row: it shrinks instead.
                  const Flexible(child: Align(alignment: Alignment.centerRight, child: FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerRight, child: LanguageSwitcher(tone: LanguageSwitcherTone.onBrand)))),
                ]),
                const SizedBox(height: 6),
                Text('${e.completedToday}', key: const ValueKey('work-today'), style: const TextStyle(color: Colors.white, fontSize: 38, fontWeight: FontWeight.w800)),
                Text(s.workTodaySub, key: const ValueKey('work-today-sub'), style: const TextStyle(color: Colors.white, fontSize: 14, fontWeight: FontWeight.w600)),
                const SizedBox(height: 4),
                Text(s.workWeekAll(e.completedLast7Days, e.completed), key: const ValueKey('work-week-all'), style: TextStyle(color: Colors.white.withValues(alpha: 0.85), fontSize: 13)),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 110),
              child: Column(children: [
                Row(children: [
                  Expanded(child: _tile(Icons.check_circle_rounded, AppColors.success, '${e.completed}', s.workCompleted, key: const ValueKey('work-completed'))),
                  const SizedBox(width: 12),
                  Expanded(child: _tile(Icons.two_wheeler_rounded, AppColors.primary, '${e.active}', s.inProgress, key: const ValueKey('work-active'))),
                ]),
                const SizedBox(height: 12),
                Row(children: [
                  Expanded(child: _tile(Icons.cancel_rounded, AppColors.danger, '${e.failed}', s.workFailed, key: const ValueKey('work-failed'))),
                  const SizedBox(width: 12),
                  Expanded(child: _tile(Icons.percent_rounded, AppColors.info, e.successRate == null ? '—' : '${e.successRate}%', s.workSuccessRate, key: const ValueKey('work-success-rate'))),
                ]),
                const SizedBox(height: 12),
                if (e.byKind.isNotEmpty) ...[
                  SurfaceCard(
                    key: const ValueKey('work-by-kind'),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(s.workByKind, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14.5)),
                      const SizedBox(height: 10),
                      for (final k in e.byKind)
                        Padding(
                          key: ValueKey('work-kind-${k.kind}'),
                          padding: const EdgeInsets.symmetric(vertical: 5),
                          child: Row(children: [
                            Expanded(child: Text(_kindLabel(s, k.kind), style: const TextStyle(fontSize: 13.5))),
                            const SizedBox(width: 12),
                            Text('${k.count}', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
                          ]),
                        ),
                    ]),
                  ),
                  const SizedBox(height: 12),
                ],
                if (store.incentivesEnabled) ...[
                  EarningsCard(s: s),
                  const SizedBox(height: 12),
                ],
                _HistoryCard(s: s),
                const SizedBox(height: 12),
                SurfaceCard(
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Icon(Icons.info_outline_rounded, color: AppColors.muted, size: 20),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        store.incentivesEnabled ? s.workSalaryNoteBonus : s.workSalaryNote,
                        key: const ValueKey('work-salary-note'),
                        style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.4),
                      ),
                    ),
                  ]),
                ),
              ]),
            ),
          ]),
        );
      },
    );
  }

  Widget _tile(IconData icon, Color color, String value, String label, {Key? key}) => SurfaceCard(
        key: key,
        child: Row(children: [
          Container(height: 42, width: 42, decoration: BoxDecoration(color: color.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(12)), child: Icon(icon, color: color)),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(value, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 20)),
              Text(label, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
            ]),
          ),
        ]),
      );
}

String _kindLabel(Strings s, String kind) => s.has('kind_$kind') ? s.t('kind_$kind') : kind.replaceAll('_', ' ');

/// "14:05" today, "Mar 9, 14:05" before (in the app's language).
String _when(DateTime t, DateTime now, Strings s) {
  final same = t.year == now.year && t.month == now.month && t.day == now.day;
  try {
    final clock = DateFormat.Hm(s.lang).format(t);
    return same ? clock : '${DateFormat.MMMd(s.lang).format(t)}, $clock';
  } catch (_) {
    final clock = '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
    return same ? clock : '${t.toIso8601String().substring(0, 10)}, $clock';
  }
}

/// The rider's history: newest first, each row says what happened to which order, when, and how many parcels.
class _HistoryCard extends StatelessWidget {
  const _HistoryCard({required this.s});
  final Strings s;

  @override
  Widget build(BuildContext context) {
    final h = TraceStore.instance;
    final now = DateTime.now();
    return SurfaceCard(
      key: const ValueKey('work-history'),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(s.historyTitle, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14.5)),
        const SizedBox(height: 10),
        if (h.entries.isEmpty && (h.loading || h.waiting))
          const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Center(child: SizedBox(height: 20, width: 20, child: CircularProgressIndicator(strokeWidth: 2.4))))
        else if (h.entries.isEmpty && h.loadError != null)
          Row(children: [
            Expanded(child: Text(s.historyLoadFailed, key: const ValueKey('work-history-error'), style: const TextStyle(color: AppColors.danger, fontSize: 13))),
            TextButton(key: const ValueKey('work-history-retry'), onPressed: () => unawaited(h.load()), child: Text(s.historyRetry)),
          ])
        else if (h.entries.isEmpty)
          Text(s.historyEmpty, key: const ValueKey('work-history-empty'), style: const TextStyle(color: AppColors.muted, fontSize: 13, height: 1.4))
        else ...[
          for (final e in h.entries) _HistoryRow(entry: e, s: s, now: now),
          if (h.nextCursor != null)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton(key: const ValueKey('work-history-more'), onPressed: h.loadingMore ? null : () => unawaited(h.loadMore()), child: Text(h.loadingMore ? '…' : s.historyMore)),
            ),
        ],
      ]),
    );
  }
}

class _HistoryRow extends StatelessWidget {
  const _HistoryRow({required this.entry, required this.s, required this.now});
  final TraceEntry entry;
  final Strings s;
  final DateTime now;

  @override
  Widget build(BuildContext context) {
    final color = entry.isFailure ? AppColors.danger : (entry.type == 'picked_up' ? AppColors.violet : AppColors.success);
    final icon = switch (entry.type) {
      'picked_up' => Icons.inventory_2_rounded,
      'failed' => Icons.cancel_rounded,
      'scanned_in' => Icons.warehouse_rounded,
      _ => Icons.check_circle_rounded,
    };
    final kind = _kindLabel(s, entry.kind);
    final reason = entry.reason == null ? null : (s.isFr ? translateReason(entry.reason!) : entry.reason);
    return Padding(
      key: ValueKey('history-${entry.id}'),
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Container(height: 34, width: 34, decoration: BoxDecoration(color: color.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(10)), child: Icon(icon, color: color, size: 19)),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${s.historyType(entry.type)} · ${s.historyParcels(entry.parcelCount)}', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
            Text('$kind · ${entry.orderReference}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
            if (reason != null) Text(reason, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: color, fontSize: 12.5)),
          ]),
        ),
        const SizedBox(width: 8),
        Text(_when(entry.at, now, s), style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
      ]),
    );
  }
}
