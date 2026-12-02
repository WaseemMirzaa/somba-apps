// A tapped "new task" notice (Notifications tab or push) opens Deliveries, scrolls the task's card into view and outlines it
// briefly. The list is lazy, so the card may be far off screen, or not in the list yet when the focus arrives.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:somba_rider/l10n/strings.dart';
import 'package:somba_rider/screens/deliveries_screen.dart';
import 'package:somba_rider/screens/rider_shell.dart';
import 'package:somba_rider/services/models.dart';
import 'package:somba_rider/services/rider_focus.dart';
import 'package:somba_rider/services/rider_store.dart';
import 'package:somba_rider/theme/app_theme.dart';

DeliveryTaskDto _task(String id, {String kind = LegKind.pickup, String? orderId}) => DeliveryTaskDto(
      id: id,
      orderId: orderId ?? 'o-$id',
      orderReference: 'KOM-$id',
      status: 'assigned',
      kind: kind,
      customerName: 'Marie',
      addressRaw: 'Gombe $id',
      pickupAddress: 'Seller $id',
    );

Map<String, dynamic> _push(String id) => {'id': id, 'riderId': 'r', 'status': 'assigned', 'kind': LegKind.delivery, 'orderId': 'o-$id', 'orderReference': 'KOM-$id'};

void main() {
  const lastId = 'tz-last';
  final focusKey = find.byKey(const ValueKey('task-focus-$lastId'));

  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    for (final f in const {'Inter': 'assets/fonts/Inter.ttf', 'PlusJakartaSans': 'assets/fonts/PlusJakartaSans.ttf'}.entries) {
      await (FontLoader(f.key)..addFont(rootBundle.load(f.value))).load();
    }
  });

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    final store = RiderStore.instance;
    store.user = BackendUser(id: 'r', email: 'rider@somba.app', name: 'Jean', role: 'rider', phone: '+243810000000');
    store.loaded = true;
    store.myTasks
      ..clear()
      ..addAll([for (var i = 0; i < 25; i++) _task('tp$i'), _task(lastId, kind: LegKind.delivery)]);
    store.notifications.clear();
    store.transport = (event, body) async {
      if (event == 'notifications:list') return [];
      if (event == 'rider:tasks') return [];
      return {'ok': true};
    };
  });

  tearDown(() {
    final store = RiderStore.instance;
    store.transport = null;
    store.user = null;
    store.myTasks.clear();
    store.notifications.clear();
    store.focus.value = null;
  });

  Future<void> show(WidgetTester t, Widget home) async {
    await Strings.setLang('en', persist: false);
    t.view.physicalSize = const Size(390 * 3, 780 * 3);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    await t.pumpWidget(MaterialApp(
      locale: const Locale('en'),
      supportedLocales: const [Locale('en'), Locale('fr')],
      localizationsDelegates: const [GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
      theme: AppTheme.light(),
      home: home,
    ));
    await t.pump(const Duration(milliseconds: 600));
  }

  Widget deliveries() => const Scaffold(body: DeliveriesScreen());
  Finder card(String id) => find.byKey(ValueKey('task-$id'));

  bool onScreen(WidgetTester t, Finder f) {
    if (f.evaluate().isEmpty) return false;
    final r = t.getRect(f);
    return r.top >= 0 && r.bottom <= 780;
  }

  /// Enough frames for the jumps and the 350 ms scroll, but well inside the outline's 2 s.
  Future<void> frames(WidgetTester t) async {
    for (var i = 0; i < 40; i++) {
      await t.pump(const Duration(milliseconds: 16));
    }
  }

  Future<void> settle(WidgetTester t, {int ms = 3000}) async {
    for (var i = 0; i < ms ~/ 100; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
  }

  testWidgets('the last of many tasks is scrolled into view and outlined, then the outline goes', (t) async {
    await show(t, deliveries());
    expect(card(lastId), findsNothing); // far below the first screen
    RiderStore.instance.focus.value = RiderFocus.deliveries(RiderFocus.active, taskId: lastId);
    await frames(t);
    expect(card(lastId), findsOneWidget);
    expect(onScreen(t, card(lastId)), isTrue);
    expect(focusKey, findsOneWidget);
    expect(RiderStore.instance.focus.value, isNull);
    await settle(t);
    expect(focusKey, findsNothing);
    expect(onScreen(t, card(lastId)), isTrue);
  });

  testWidgets('a task that arrives after the focus is still scrolled to', (t) async {
    final store = RiderStore.instance;
    store.myTasks.removeLast();
    await show(t, deliveries());
    store.focus.value = RiderFocus.deliveries(RiderFocus.active, taskId: 'tz-late');
    await t.pump(const Duration(milliseconds: 300));
    expect(card('tz-late'), findsNothing);
    store.applyTaskPush(_push('tz-late')); // the socket refresh lands
    await frames(t);
    expect(card('tz-late'), findsOneWidget);
    expect(onScreen(t, card('tz-late')), isTrue);
    await settle(t);
  });

  testWidgets('an unknown id changes nothing and does not crash', (t) async {
    await show(t, deliveries());
    final before = t.getRect(card('tp0'));
    RiderStore.instance.focus.value = RiderFocus.deliveries(RiderFocus.active, taskId: 'nope');
    await settle(t, ms: 1000);
    expect(t.getRect(card('tp0')), before);
    expect(find.byWidgetPredicate((w) => w.key is ValueKey && '${(w.key as ValueKey).value}'.startsWith('task-focus-')), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('an order id falls back to the leg of that order', (t) async {
    RiderStore.instance.myTasks.last = _task(lastId, kind: LegKind.delivery, orderId: 'order-xyz');
    await show(t, deliveries());
    RiderStore.instance.focus.value = RiderFocus.deliveries(RiderFocus.active, taskId: 'order-xyz');
    await frames(t);
    expect(onScreen(t, card(lastId)), isTrue);
    expect(focusKey, findsOneWidget);
    await settle(t);
  });

  testWidgets('tapping the notice on the Notifications tab lands on the card', (t) async {
    final store = RiderStore.instance;
    store.notifications.add(NotificationDto(id: 'n1', title: 'New task assigned to you', body: 'Pick up', type: 'task', read: false, entityId: lastId, createdAt: DateTime.now()));
    await show(t, RiderShell(locale: const Locale('en'), onLocaleChanged: (_) {}));
    await t.tap(find.byIcon(Icons.notifications_rounded).first);
    await t.pump(const Duration(milliseconds: 500));
    await t.tap(find.byKey(const ValueKey('notice-n1')));
    await t.pump();
    await frames(t);
    expect(onScreen(t, card(lastId)), isTrue);
    expect(focusKey, findsOneWidget);
    await settle(t);
  });
}
