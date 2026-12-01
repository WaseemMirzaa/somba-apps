import 'package:flutter/material.dart';
import '../l10n/strings.dart';
import '../services/rider_focus.dart';
import '../services/rider_store.dart';
import '../theme/app_theme.dart';
import 'deliveries_screen.dart';
import 'work_screen.dart';
import 'notifications_screen.dart';
import 'profile_screen.dart';
import 'support_screen.dart';

class RiderShell extends StatefulWidget {
  final Locale locale;
  final ValueChanged<Locale> onLocaleChanged;
  final VoidCallback? onLogout;

  const RiderShell({super.key, required this.locale, required this.onLocaleChanged, this.onLogout});

  @override
  State<RiderShell> createState() => _RiderShellState();
}

class _RiderShellState extends State<RiderShell> {
  int _index = 0;

  @override
  void initState() {
    super.initState();
    RiderStore.instance.focus.addListener(_onFocus);
    _onFocus();
  }

  @override
  void dispose() {
    RiderStore.instance.focus.removeListener(_onFocus);
    super.dispose();
  }

  /// A tapped notification: show its tab (Deliveries clears the focus once it has picked Active/Done). A support
  /// notice opens the support screen (the ticket, when it names one) on top of Profile.
  void _onFocus() {
    final f = RiderStore.instance.focus.value;
    if (f == null) return;
    if (f.tab != _index) setState(() => _index = f.tab);
    if (f.tab != RiderFocus.deliveriesIndex) RiderStore.instance.focus.value = null;
    if (f.supportOpen) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        final nav = Navigator.of(context);
        // Support screens already open make way for the one the notice asks for.
        nav.popUntil((r) => r.settings.name != kSupportRoute && r.settings.name != kSupportThreadRoute && r.settings.name != kSupportNewRoute);
        nav.push(MaterialPageRoute<void>(settings: const RouteSettings(name: kSupportRoute), builder: (_) => SupportScreen(openTicketId: f.supportId)));
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    final screens = [
      const DeliveriesScreen(),
      const WorkScreen(),
      const NotificationsScreen(),
      ProfileScreen(locale: widget.locale, onLocaleChanged: widget.onLocaleChanged, onLogout: widget.onLogout),
    ];
    final items = <_NavItem>[
      _NavItem(Icons.two_wheeler_rounded, s.navDeliveries),
      _NavItem(Icons.insights_rounded, s.navWork),
      _NavItem(Icons.notifications_rounded, s.navNotifications, badgeKey: const ValueKey('nav-notifications-badge')),
      _NavItem(Icons.person_rounded, s.navProfile),
    ];

    return Scaffold(
      extendBody: true,
      body: IndexedStack(index: _index, children: screens),
      // The bell's badge follows the unread count live.
      bottomNavigationBar: ListenableBuilder(
        listenable: RiderStore.instance,
        builder: (context, _) => _FloatingNav(
          items: items,
          index: _index,
          onTap: (i) => setState(() => _index = i),
          badge: {RiderFocus.notificationsIndex: RiderStore.instance.unreadCount},
        ),
      ),
    );
  }
}

class _NavItem {
  final IconData icon;
  final String label;
  final Key? badgeKey;
  _NavItem(this.icon, this.label, {this.badgeKey});
}

class _FloatingNav extends StatelessWidget {
  final List<_NavItem> items;
  final int index;
  final ValueChanged<int> onTap;

  /// Unread counts by tab index (a count above zero shows a badge on the icon).
  final Map<int, int> badge;
  const _FloatingNav({required this.items, required this.index, required this.onTap, this.badge = const {}});

  static const _minSlot = 44.0;

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.of(context).padding.bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(18, 0, 18, 12 + (bottom > 0 ? bottom - 6 : 6)),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8),
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(100),
          boxShadow: AppShadow.floating,
          border: Border.all(color: AppColors.line),
        ),
        child: LayoutBuilder(builder: (context, box) {
          // The selected pill may not squeeze the others below a tap target; a long label shrinks to fit.
          final maxSelected = (box.maxWidth - (items.length - 1) * _minSlot).clamp(_minSlot, double.infinity);
          return Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: List.generate(items.length, (i) {
              final selected = i == index;
              final count = badge[i] ?? 0;
              final icon = Icon(items[i].icon, size: 22, color: selected ? Colors.white : AppColors.faint);
              Widget item = GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => onTap(i),
                child: AnimatedContainer(
                  duration: const Duration(milliseconds: 280),
                  curve: Curves.easeOutCubic,
                  height: 48,
                  constraints: selected ? BoxConstraints(maxWidth: maxSelected) : null,
                  padding: EdgeInsets.symmetric(horizontal: selected ? 16 : 0),
                  decoration: BoxDecoration(
                    gradient: selected ? AppColors.brandGradient : null,
                    borderRadius: BorderRadius.circular(100),
                    boxShadow: selected ? AppShadow.lifted : null,
                  ),
                  child: Row(
                    // Content width when selected (the cap only limits it); an unselected slot is tight, so this still centres.
                    mainAxisSize: MainAxisSize.min,
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      count > 0 ? Stack(clipBehavior: Clip.none, children: [icon, Positioned(top: -6, right: -12, child: _Badge(count, key: items[i].badgeKey))]) : icon,
                      Flexible(
                        child: AnimatedSize(
                          duration: const Duration(milliseconds: 240),
                          curve: Curves.easeOutCubic,
                          child: selected
                              ? Padding(
                                  padding: EdgeInsets.only(left: count > 0 ? 14 : 8), // room for the badge that overhangs the icon
                                  child: FittedBox(
                                    fit: BoxFit.scaleDown,
                                    child: Text(items[i].label,
                                        maxLines: 1,
                                        style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13, letterSpacing: -0.2)),
                                  ),
                                )
                              : const SizedBox.shrink(),
                        ),
                      ),
                    ],
                  ),
                ),
              );
              if (count > 0) item = Semantics(label: Strings.of(context).navNotificationsBadge(count), button: true, selected: selected, excludeSemantics: true, child: item);
              return selected ? item : Expanded(child: item);
            }),
          );
        }),
      ),
    );
  }
}

/// The unread count on the bell: red with a white ring (reads on the white bar and on the blue selected pill); `9+` above 9.
class _Badge extends StatelessWidget {
  final int count;
  const _Badge(this.count, {super.key});

  @override
  Widget build(BuildContext context) => MediaQuery.withClampedTextScaling(
        maxScaleFactor: 1.0,
        child: Container(
          constraints: const BoxConstraints(minWidth: 17, minHeight: 17),
          padding: const EdgeInsets.symmetric(horizontal: 4),
          alignment: Alignment.center,
          decoration: BoxDecoration(color: AppColors.danger, borderRadius: BorderRadius.circular(100), border: Border.all(color: Colors.white, width: 1.5)),
          child: Text(count > 9 ? '9+' : '$count', style: const TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w800, height: 1.1)),
        ),
      );
}
