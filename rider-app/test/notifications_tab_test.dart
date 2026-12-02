// The Notifications tab: the 4th tab of the bottom bar with a live unread badge on the bell, the full list grouped
// by day, "Mark all read", the empty / failed states, and the focus a generic notice opens.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:somba_rider/l10n/strings.dart';
import 'package:somba_rider/screens/notifications_screen.dart';
import 'package:somba_rider/screens/rider_shell.dart';
import 'package:somba_rider/services/models.dart';
import 'package:somba_rider/services/rider_focus.dart';
import 'package:somba_rider/services/rider_store.dart';
import 'package:somba_rider/theme/app_theme.dart';

NotificationDto _n(String id, {bool read = false, String type = 'system', DateTime? at, String title = 'Test notification'}) =>
    NotificationDto(id: id, title: title, body: 'Body $id', type: type, read: read, createdAt: at ?? DateTime.now());

void main() {
  final calls = <String>[];
  Object? failWith;
  final overflows = <String>[];
  final others = <String>[];
  void Function(FlutterErrorDetails)? originalOnError;

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    for (final f in const {'Inter': 'assets/fonts/Inter.ttf', 'PlusJakartaSans': 'assets/fonts/PlusJakartaSans.ttf'}.entries) {
      await (FontLoader(f.key)..addFont(rootBundle.load(f.value))).load();
    }
  });

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    calls.clear();
    overflows.clear();
    others.clear();
    failWith = null;
    final store = RiderStore.instance;
    store.user = BackendUser(id: 'r', email: 'rider@somba.app', name: 'Jean', role: 'rider', phone: '+243810000000');
    store.loaded = true;
    store.notifications.clear();
    store.notificationsError = false;
    store.transport = (event, body) async {
      calls.add(event);
      if (event == 'notifications:markAllRead' && failWith != null) throw failWith!;
      if (event == 'notifications:list') return store.notifications.map((n) => {'id': n.id, 'title': n.title, 'body': n.body, 'type': n.type, 'read': n.read, 'createdAt': n.createdAt?.toUtc().toIso8601String()}).toList();
      if (event == 'rider:tasks') return [];
      return {'ok': true};
    };
  });

  tearDown(() {
    final store = RiderStore.instance;
    store.transport = null;
    store.user = null;
    store.notifications.clear();
    store.notificationsError = false;
    store.focus.value = null;
  });

  Future<void> show(WidgetTester t, Widget home, {String lang = 'en', double width = 390, double scale = 1.0}) async {
    await Strings.setLang(lang, persist: false);
    final previous = FlutterError.onError;
    originalOnError = previous;
    FlutterError.onError = (d) {
      if (d.exceptionAsString().contains('overflowed')) {
        overflows.add(d.exception.toString().split('\n').take(40).join(' | '));
      } else {
        others.add(d.exceptionAsString().split('\n').first);
      }
    };
    addTearDown(() => FlutterError.onError = previous);
    t.view.physicalSize = Size(width * 3, 780 * 3);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    await t.pumpWidget(MaterialApp(
      locale: Locale(lang),
      supportedLocales: const [Locale('en'), Locale('fr')],
      localizationsDelegates: const [GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
      theme: AppTheme.light(),
      builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(scale)), child: child!),
      home: home,
    ));
    await t.pump(const Duration(milliseconds: 600));
  }

  Widget shell() => RiderShell(locale: const Locale('en'), onLocaleChanged: (_) {});
  final badge = find.byKey(const ValueKey('nav-notifications-badge'));

  group('the bell badge', () {
    testWidgets('shows the unread count, updates live, and hides at zero', (t) async {
      RiderStore.instance.notifications.addAll([_n('a'), _n('b'), _n('c', read: true)]);
      await show(t, shell());
      expect(badge, findsOneWidget);
      expect(find.descendant(of: badge, matching: find.text('2')), findsOneWidget);
      expect(find.bySemanticsLabel('Notifications, 2 new'), findsOneWidget);

      RiderStore.instance.applyNotificationPush({'id': 'd', 'title': 'Test notification', 'body': 'x', 'type': 'system', 'read': false}); // a live push
      await t.pump();
      expect(find.descendant(of: badge, matching: find.text('3')), findsOneWidget);
      await RiderStore.instance.markRead('a');
      await t.pump();
      expect(find.descendant(of: badge, matching: find.text('2')), findsOneWidget);

      await RiderStore.instance.markAllRead();
      await t.pump();
      expect(badge, findsNothing);
    });

    testWidgets('twelve unread read "9+"', (t) async {
      RiderStore.instance.notifications.addAll([for (var i = 0; i < 12; i++) _n('n$i')]);
      await show(t, shell());
      expect(find.descendant(of: badge, matching: find.text('9+')), findsOneWidget);
    });

    testWidgets('shows on the selected bell too (notifications tab open)', (t) async {
      RiderStore.instance.notifications.add(_n('a'));
      await show(t, shell());
      await t.tap(find.byIcon(Icons.notifications_rounded).first);
      await t.pump(const Duration(milliseconds: 500));
      expect(badge, findsOneWidget);
      expect(find.byKey(const ValueKey('notice-a')), findsOneWidget);
    });
  });

  group('the list', () {
    testWidgets('groups by Today / Yesterday / date, newest first, with typed icons', (t) async {
      final now = DateTime.now();
      RiderStore.instance.notifications.addAll([
        _n('t1', type: 'earnings', at: now),
        _n('y1', type: 'support', read: true, at: DateTime(now.year, now.month, now.day).subtract(const Duration(hours: 5))),
        _n('o1', type: 'run', read: true, at: now.subtract(const Duration(days: 5))),
      ]);
      await show(t, const Scaffold(body: NotificationsScreen()));
      expect(find.text('Today'), findsOneWidget);
      expect(find.text('Yesterday'), findsOneWidget);
      expect(find.byKey(const ValueKey('notice-o1')), findsOneWidget);
      expect(find.byIcon(Icons.payments_rounded), findsOneWidget);
      expect(find.byIcon(Icons.support_agent_rounded), findsOneWidget);
      expect(find.byIcon(Icons.local_shipping_rounded), findsOneWidget);
      expect(find.byKey(const ValueKey('notice-dot-t1')), findsOneWidget, reason: 'unread has a dot');
      expect(find.byKey(const ValueKey('notice-dot-y1')), findsNothing);
      expect(find.text('1 new'), findsOneWidget);
    });

    testWidgets('a tap on a generic unread notice sends markRead and drops its dot', (t) async {
      RiderStore.instance.notifications.add(_n('g1'));
      await show(t, const Scaffold(body: NotificationsScreen()));
      await t.tap(find.byKey(const ValueKey('notice-g1')));
      await t.pump();
      expect(calls, contains('notifications:markRead'));
      expect(find.byKey(const ValueKey('notice-dot-g1')), findsNothing);
      expect(find.text('All caught up'), findsOneWidget);
    });

    testWidgets('"Mark all read" calls the socket, says so in a snackbar, and clears the badge', (t) async {
      RiderStore.instance.notifications.addAll([_n('a'), _n('b')]);
      await show(t, shell());
      await t.tap(find.byIcon(Icons.notifications_rounded).first);
      await t.pump(const Duration(milliseconds: 500));
      await t.tap(find.byKey(const ValueKey('notifications-mark-all')));
      await t.pump();
      await t.pump(const Duration(milliseconds: 300));
      expect(calls, contains('notifications:markAllRead'));
      expect(find.text('All notifications marked as read'), findsOneWidget);
      expect(badge, findsNothing);
      expect(find.byKey(const ValueKey('notifications-mark-all')), findsNothing);
      expect(RiderStore.instance.unreadCount, 0);
    });

    testWidgets('a failed "Mark all read" shows the error and keeps the rows unread', (t) async {
      failWith = Exception('boom');
      RiderStore.instance.notifications.add(_n('a'));
      await show(t, const Scaffold(body: NotificationsScreen()));
      await t.tap(find.byKey(const ValueKey('notifications-mark-all')));
      await t.pump();
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text('All notifications marked as read'), findsNothing);
      expect(find.byType(SnackBar), findsOneWidget);
      expect(RiderStore.instance.unreadCount, 1);
      expect(find.byKey(const ValueKey('notifications-mark-all')), findsOneWidget, reason: 'can retry');
    });

    testWidgets('pull to refresh re-reads the list', (t) async {
      RiderStore.instance.notifications.add(_n('a'));
      await show(t, const Scaffold(body: NotificationsScreen()));
      await t.fling(find.byType(ListView).first, const Offset(0, 400), 1000);
      await t.pump(const Duration(seconds: 1));
      await t.pump(const Duration(seconds: 1));
      expect(calls, contains('notifications:list'));
    });

    testWidgets('empty state', (t) async {
      await show(t, const Scaffold(body: NotificationsScreen()));
      expect(find.byKey(const ValueKey('notifications-empty')), findsOneWidget);
      expect(find.text('No notifications yet'), findsOneWidget);
      expect(find.text('New tasks, payouts and support replies appear here.'), findsOneWidget);
      expect(find.text('All caught up'), findsOneWidget);
      expect(find.byKey(const ValueKey('notifications-mark-all')), findsNothing);
    });

    testWidgets('before the first read it shows a spinner, not "no notifications yet"', (t) async {
      RiderStore.instance.loaded = false;
      addTearDown(() => RiderStore.instance.loaded = true);
      await show(t, const Scaffold(body: NotificationsScreen()));
      expect(find.byKey(const ValueKey('notifications-loading')), findsOneWidget);
      expect(find.byKey(const ValueKey('notifications-empty')), findsNothing);
      await t.runAsync(() => RiderStore.instance.refresh()); // the first read lands (an empty list)
      await t.pump();
      expect(find.byKey(const ValueKey('notifications-loading')), findsNothing);
      expect(find.byKey(const ValueKey('notifications-empty')), findsOneWidget);
    });

    testWidgets('a failed list read during the full refresh offers a retry, and the queue still loads', (t) async {
      final store = RiderStore.instance;
      final base = store.transport!;
      store.transport = (event, body) async {
        if (event == 'notifications:list') throw Exception('rate limited');
        return base(event, body);
      };
      await store.refresh();
      expect(store.notificationsError, isTrue);
      expect(store.loaded, isTrue);
      await show(t, const Scaffold(body: NotificationsScreen()));
      expect(find.byKey(const ValueKey('notifications-retry')), findsOneWidget);
    });

    testWidgets('empty after a failed read offers a retry', (t) async {
      RiderStore.instance.notificationsError = true;
      await show(t, const Scaffold(body: NotificationsScreen()));
      expect(find.text('Could not load notifications.'), findsOneWidget);
      await t.tap(find.byKey(const ValueKey('notifications-retry')));
      await t.pump();
      expect(calls, contains('notifications:list'));
    });

    testWidgets('French strings render', (t) async {
      RiderStore.instance.notifications.addAll([_n('a'), _n('b', read: true, at: DateTime.now().subtract(const Duration(days: 1)))]);
      await show(t, const Scaffold(body: NotificationsScreen()), lang: 'fr');
      expect(find.text('Tout marquer comme lu'), findsOneWidget);
      expect(find.text('1 nouvelles'), findsOneWidget);
      expect(find.text('Aujourd’hui'), findsOneWidget);
      expect(find.text('Hier'), findsOneWidget);
      await t.tap(find.byKey(const ValueKey('notifications-mark-all')));
      await t.pump();
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text('Toutes les notifications sont marquées comme lues'), findsOneWidget);
    });
  });

  group('routing', () {
    test('a generic notice lands on the Notifications tab; support stays on Profile', () {
      expect(riderFocusFor('something'), const RiderFocus.notifications());
      expect(riderFocusFor('something').tab, 2);
      expect(riderFocusFor('support', entityId: 't').tab, RiderFocus.profileIndex);
      expect(RiderFocus.profileIndex, 3);
    });

    testWidgets('the shell follows a Notifications focus', (t) async {
      RiderStore.instance.notifications.add(_n('a'));
      await show(t, shell());
      RiderStore.instance.focus.value = const RiderFocus.notifications();
      await t.pump(const Duration(milliseconds: 500));
      expect(find.byKey(const ValueKey('notice-a')), findsOneWidget);
      expect(RiderStore.instance.focus.value, isNull);
    });
  });

  group('layout', () {
    for (final lang in ['en', 'fr']) {
      testWidgets('the four-tab bar has no overflow at 375pt, text scale 2.0 ($lang), on every tab with a badge', (t) async {
        RiderStore.instance.notifications.addAll([for (var i = 0; i < 12; i++) _n('n$i')]);
        await show(t, RiderShell(locale: Locale(lang), onLocaleChanged: (_) {}), lang: lang, width: 375, scale: 2.0);
        final problems = <String>[];
        void note(String where) => problems.addAll([...overflows.map((o) => '$where: $o'), ...others.map((o) => '$where: $o')]);
        note('initial');
        for (final icon in [Icons.notifications_rounded, Icons.person_rounded, Icons.insights_rounded, Icons.two_wheeler_rounded]) {
          await t.tap(find.byIcon(icon).first, warnIfMissed: false); // the badge sits over the bell's centre; the tap still reaches the item
          await t.pump();
          await t.pump(const Duration(milliseconds: 500));
          note('$lang $icon');
        }
        FlutterError.onError = originalOnError; // restore before expect(), or a failure is masked
        expect(problems, isEmpty);
      });
    }
  });
}
