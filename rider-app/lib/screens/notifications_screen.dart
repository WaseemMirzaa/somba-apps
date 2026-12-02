import 'dart:async';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import '../l10n/incentive_strings.dart' show IncentiveStrings;
import '../l10n/notification_text.dart';
import '../l10n/strings.dart';
import '../services/models.dart';
import '../services/rider_store.dart';
import '../theme/app_theme.dart';
import '../widgets/ui.dart';

/// The Notifications tab: every notification the server returned (latest 100), grouped by day, newest first. A tap opens
/// what the notice is about (a task or a support ticket) or just marks it read; "Mark all read" clears the badge.
class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  bool _busy = false;

  Future<void> _markAll() async {
    if (_busy) return;
    setState(() => _busy = true);
    String? message;
    try {
      await RiderStore.instance.markAllRead();
      message = Strings.current.notificationsMarkedAll;
    } catch (e) {
      message = Strings.current.errorText(e);
    }
    if (!mounted) return;
    setState(() => _busy = false);
    showSnack(context, message);
  }

  @override
  Widget build(BuildContext context) {
    final store = RiderStore.instance;
    final top = MediaQuery.of(context).padding.top;
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final s = Strings.of(context);
        final unread = store.unreadCount;
        final rows = store.notifications;
        final now = DateTime.now();
        return RefreshIndicator(
          onRefresh: store.refreshNotifications,
          child: ListView(
              padding: EdgeInsets.zero,
              physics: const AlwaysScrollableScrollPhysics(),
              children: [
                Container(
                  padding: EdgeInsets.fromLTRB(20, top + 22, 20, 22),
                  decoration: const BoxDecoration(
                      gradient: AppColors.brandGradient,
                      borderRadius:
                          BorderRadius.vertical(bottom: Radius.circular(26))),
                  child: Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          flex: 3,
                          child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(s.notifications,
                                    style: const TextStyle(
                                        color: Colors.white,
                                        fontSize: 24,
                                        fontWeight: FontWeight.w800)),
                                const SizedBox(height: 2),
                                Text(
                                    unread > 0
                                        ? s.notificationsUnreadSub(unread)
                                        : s.notificationsAllRead,
                                    key: const ValueKey('notifications-sub'),
                                    style: TextStyle(
                                        color:
                                            Colors.white.withValues(alpha: 0.9),
                                        fontSize: 14)),
                              ]),
                        ),
                        if (unread > 0) ...[
                          const SizedBox(width: 12),
                          // A capsule on the header, one line; a long label (French, large text) shrinks instead of wrapping.
                          Flexible(
                            flex: 2,
                            child: Align(
                              alignment: Alignment.centerRight,
                              child: Material(
                                color: Colors.white.withValues(alpha: 0.18),
                                shape: StadiumBorder(side: BorderSide(color: Colors.white.withValues(alpha: 0.35))),
                                child: InkWell(
                                  key: const ValueKey('notifications-mark-all'),
                                  customBorder: const StadiumBorder(),
                                  onTap: _busy ? null : _markAll,
                                  child: ConstrainedBox(
                                    constraints: const BoxConstraints(minHeight: 44),
                                    child: Padding(
                                      padding: const EdgeInsets.symmetric(horizontal: 14),
                                      child: Center(
                                        widthFactor: 1,
                                        child: _busy
                                            ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                                            : FittedBox(
                                                fit: BoxFit.scaleDown,
                                                child: Text(s.notificationsMarkAll,
                                                    maxLines: 1, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13)),
                                              ),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ]),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 110),
                  child: rows.isEmpty && !store.loaded
                      // The first read is still on its way: a spinner (as on Deliveries), not "no notifications yet".
                      ? const Padding(
                          key: ValueKey('notifications-loading'),
                          padding: EdgeInsets.only(top: 48),
                          child: Center(child: CircularProgressIndicator()))
                      : rows.isEmpty
                      ? _empty(s, store)
                      : Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: _groups(s, rows, now, store)),
                ),
              ]),
        );
      },
    );
  }

  Widget _empty(Strings s, RiderStore store) {
    final failed = store.notificationsError;
    return SurfaceCard(
      key: const ValueKey('notifications-empty'),
      child: Column(children: [
        Icon(
            failed ? Icons.cloud_off_rounded : Icons.notifications_none_rounded,
            size: 40,
            color: AppColors.faint),
        const SizedBox(height: 10),
        Text(failed ? s.notificationsLoadFailed : s.notificationsNone,
            textAlign: TextAlign.center,
            style:
                const TextStyle(fontWeight: FontWeight.w700, fontSize: 14.5)),
        const SizedBox(height: 4),
        if (!failed)
          Text(s.notificationsEmptyHint,
              textAlign: TextAlign.center,
              style: const TextStyle(
                  color: AppColors.muted, fontSize: 12.5, height: 1.3)),
        if (failed)
          TextButton(
              key: const ValueKey('notifications-retry'),
              onPressed: () => unawaited(store.refreshNotifications()),
              child: Text(s.earnRetry)),
      ]),
    );
  }

  List<Widget> _groups(
      Strings s, List<NotificationDto> rows, DateTime now, RiderStore store) {
    final out = <Widget>[];
    String? last;
    for (final n in rows) {
      final label = _dayLabel(n.createdAt, now, s);
      if (label != last) {
        last = label;
        out.add(Padding(
          padding: EdgeInsets.only(top: out.isEmpty ? 0 : 8, bottom: 10),
          child: Text(label,
              style:
                  const TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
        ));
      }
      out.add(Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: _NoticeCard(n: n, now: now, store: store)));
    }
    return out;
  }

  static String _dayLabel(DateTime? t, DateTime now, Strings s) {
    if (t == null) return s.notificationsToday;
    final day = DateTime(t.year, t.month, t.day);
    final today = DateTime(now.year, now.month, now.day);
    final diff = today.difference(day).inDays;
    if (diff <= 0) return s.notificationsToday;
    if (diff == 1) return s.notificationsYesterday;
    try {
      return DateFormat.MMMd(s.lang).format(t);
    } catch (_) {
      return t.toIso8601String().substring(0, 10);
    }
  }
}

IconData _iconFor(String type) => switch (type) {
      'task' || 'delivery' => Icons.two_wheeler_rounded,
      'run' => Icons.local_shipping_rounded,
      'earnings' => Icons.payments_rounded,
      'support' => Icons.support_agent_rounded,
      _ => Icons.notifications_rounded,
    };

String _when(DateTime t, DateTime now, Strings s) {
  final same = t.year == now.year && t.month == now.month && t.day == now.day;
  try {
    final clock = DateFormat.Hm(s.lang).format(t);
    return same ? clock : '${DateFormat.MMMd(s.lang).format(t)}, $clock';
  } catch (_) {
    final clock =
        '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
    return same ? clock : '${t.toIso8601String().substring(0, 10)}, $clock';
  }
}

class _NoticeCard extends StatelessWidget {
  const _NoticeCard({required this.n, required this.now, required this.store});
  final NotificationDto n;
  final DateTime now;
  final RiderStore store;

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    final (title, body) = displayNotice(s,
        title: n.title, body: n.body, titleFr: n.titleFr, bodyFr: n.bodyFr);
    final at = n.createdAt;
    return SurfaceCard(
      key: ValueKey('notice-${n.id}'),
      // A task notice opens the task, a support notice its ticket; the rest just mark it read.
      onTap: n.type == 'task' || n.type == 'delivery' || n.type == 'support'
          ? () => store.openNotice(
              type: n.type, entityId: n.entityId, notificationId: n.id)
          : n.read
              ? null
              : () => store.markRead(n.id).catchError((Object e) {
                    if (context.mounted) {
                      showSnack(context, Strings.current.errorText(e));
                    }
                  }),
      padding: EdgeInsets.zero,
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
            color: n.read ? null : AppColors.primary.withValues(alpha: 0.05),
            borderRadius: BorderRadius.circular(20)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Container(
            height: 36,
            width: 36,
            decoration: BoxDecoration(
                color:
                    AppColors.primary.withValues(alpha: n.read ? 0.08 : 0.14),
                shape: BoxShape.circle),
            child: Icon(_iconFor(n.type), size: 19, color: AppColors.primary),
          ),
          const SizedBox(width: 12),
          Expanded(
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title,
                  style: TextStyle(
                      fontWeight: n.read ? FontWeight.w600 : FontWeight.w800,
                      fontSize: 13.5)),
              const SizedBox(height: 2),
              Text(body,
                  style: const TextStyle(
                      color: AppColors.muted, fontSize: 12.5, height: 1.3)),
              if (at != null) ...[
                const SizedBox(height: 6),
                Text(_when(at, now, s),
                    style:
                        const TextStyle(color: AppColors.faint, fontSize: 12)),
              ],
            ]),
          ),
          if (!n.read)
            Container(
                key: ValueKey('notice-dot-${n.id}'),
                margin: const EdgeInsets.only(left: 8, top: 4),
                height: 8,
                width: 8,
                decoration: const BoxDecoration(
                    color: AppColors.primary, shape: BoxShape.circle)),
        ]),
      ),
    );
  }
}
