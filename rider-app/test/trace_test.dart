// The rider's history (`rider:history`) on the Work screen, and the position reports of a clocked-in rider (`rider:position`).
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:somba_rider/l10n/strings.dart';
import 'package:somba_rider/screens/work_screen.dart';
import 'package:somba_rider/services/auth_service.dart';
import 'package:somba_rider/services/location_reporter.dart';
import 'package:somba_rider/services/models.dart';
import 'package:somba_rider/services/position_beacon.dart';
import 'package:somba_rider/services/rider_store.dart';
import 'package:somba_rider/services/shift_store.dart';
import 'package:somba_rider/services/trace_models.dart';
import 'package:somba_rider/services/trace_store.dart';
import 'package:somba_rider/theme/app_theme.dart';

Map<String, dynamic> _row(String id, String type, {String kind = 'delivery', int parcels = 1, String? reason, String at = '2026-11-29T10:05:00.000Z'}) => {
      'id': id, 'taskId': 't-$id', 'orderReference': 'KOM-$id', 'kind': kind, 'type': type, 'at': at, 'parcelCount': parcels, 'parcelIds': <String>[], 'reason': reason,
    };

void main() {
  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    for (final f in const {'Inter': 'assets/fonts/Inter.ttf', 'PlusJakartaSans': 'assets/fonts/PlusJakartaSans.ttf'}.entries) {
      await (FontLoader(f.key)..addFont(rootBundle.load(f.value))).load();
    }
  });

  late List<(String, Map<String, dynamic>?)> calls;
  late Future<dynamic> Function(String, Map<String, dynamic>?) answer;

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    calls = [];
    answer = (e, b) async => {'items': [], 'nextCursor': null};
    TraceStore.instance.clear();
    final store = RiderStore.instance;
    store.user = BackendUser(id: 'r', email: 'rider@somba.app', name: 'Jean', role: 'rider');
    store.transport = (e, b) {
      calls.add((e, b));
      return answer(e, b);
    };
  });
  tearDown(() {
    RiderStore.instance.transport = null;
    RiderStore.instance.user = null;
    RiderStore.instance.status = ConnStatus.disconnected;
    RiderStore.instance.beacon.stop();
    RiderStore.instance.beacon = PositionBeacon();
    RiderStore.instance.myTasks.clear();
    ShiftStore.instance.clear();
    TraceStore.instance.clear();
  });

  group('models', () {
    test('a row is read; a row with no id or time is dropped; a missing count is 1', () {
      final page = TracePage.fromJson({
        'items': [_row('a', 'delivered', parcels: 3, reason: ' '), {'id': 'b'}, 'x', {..._row('c', 'failed', reason: 'Customer not reachable'), 'parcelCount': null}],
        'nextCursor': 'abc',
      });
      expect(page.items.map((e) => e.id), ['a', 'c']);
      expect(page.items[0].parcelCount, 3);
      expect(page.items[0].reason, isNull);
      expect(page.items[1].parcelCount, 1);
      expect(page.items[1].isFailure, isTrue);
      expect(page.nextCursor, 'abc');
      expect(() => TracePage.fromJson('garbage'), throwsFormatException);
    });
  });

  group('store', () {
    test('asks for the rider\'s own work rows, pages with the cursor, never repeats a row, keeps the list when a read fails', () async {
      final st = TraceStore.instance;
      answer = (e, b) async => b!.containsKey('cursor')
          ? {'items': [_row('2', 'picked_up'), _row('3', 'delivered')], 'nextCursor': null}
          : {'items': [_row('1', 'delivered'), _row('2', 'picked_up')], 'nextCursor': 'c1'};
      await st.load();
      expect(calls.first.$1, 'rider:history');
      expect(calls.first.$2!['types'], ['picked_up', 'delivered', 'scanned_in', 'failed']);
      expect(st.entries.map((e) => e.id), ['1', '2']);
      await st.loadMore();
      expect(calls.last.$2!['cursor'], 'c1');
      expect(st.entries.map((e) => e.id), ['1', '2', '3']);
      expect(st.nextCursor, isNull);
      await st.loadMore();
      expect(calls.length, 2, reason: 'no cursor: nothing is asked');
      answer = (e, b) async => throw ApiException.local('err_offline');
      await st.load();
      expect(st.entries.length, 3);
      expect(st.loadError, isNotNull);
    });

    test('a read asked for before the socket is ready is held, not sent (the server refuses it as "Riders only.") and not an error; `ready` makes it', () async {
      final st = TraceStore.instance;
      RiderStore.instance.transport = null; // the real socket: not connected yet
      RiderStore.instance.status = ConnStatus.connecting;
      var sent = 0;
      await st.load();
      expect(sent, 0);
      expect(st.waiting, isTrue);
      expect(st.loadError, isNull);
      expect(st.loaded, isFalse);
      // The socket is verified: the held read goes out (a test transport stands in for the socket).
      RiderStore.instance.transport = (e, b) async {
        sent++;
        return {'items': [_row('1', 'delivered')], 'nextCursor': null};
      };
      st.onSocketReady();
      await Future<void>.delayed(Duration.zero);
      expect(sent, 1);
      expect(st.waiting, isFalse);
      expect(st.entries.map((e) => e.id), ['1']);
      expect(st.loadError, isNull);
      st.onSocketReady();
      expect(sent, 1, reason: 'nothing is held any more');
    });
  });

  group('Work screen', () {
    Future<void> show(WidgetTester tester, String lang, {double textScale = 1.0}) async {
      await Strings.setLang(lang, persist: false);
      tester.view.physicalSize = const Size(402 * 3, 1800 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(
        locale: Locale(lang),
        supportedLocales: const [Locale('en'), Locale('fr')],
        localizationsDelegates: const [GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
        theme: AppTheme.light(),
        builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(textScale)), child: child!),
        home: const Scaffold(body: WorkScreen()),
      ));
      await tester.pump(const Duration(milliseconds: 400));
    }

    testWidgets('lists each pick-up, hand-over and failed attempt with its parcels, in English', (tester) async {
      answer = (e, b) async => {
            'items': [_row('1', 'delivered', parcels: 3), _row('2', 'picked_up', kind: 'pickup'), _row('3', 'failed', reason: 'Customer not reachable'), _row('4', 'scanned_in', kind: 'pickup', parcels: 2)],
            'nextCursor': 'more',
          };
      await show(tester, 'en');
      expect(find.text('History'), findsOneWidget);
      expect(find.text('Handed over · 3 parcels'), findsOneWidget);
      expect(find.text('Picked up · 1 parcel'), findsOneWidget);
      expect(find.text('Failed attempt · 1 parcel'), findsOneWidget);
      expect(find.text('Dropped at the warehouse · 2 parcels'), findsOneWidget);
      expect(find.text('Delivery · KOM-1'), findsOneWidget);
      expect(find.text('Customer not reachable'), findsOneWidget);
      expect(find.text('Show more'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('in French, at 200% text size, with no overflow', (tester) async {
      answer = (e, b) async => {'items': [_row('1', 'delivered', parcels: 3), _row('3', 'failed', reason: 'Customer not reachable')], 'nextCursor': null};
      await show(tester, 'fr', textScale: 2.0);
      expect(find.text('Historique'), findsOneWidget);
      expect(find.text('Remise · 3 colis'), findsOneWidget);
      expect(find.text('Client injoignable'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('says so when there is nothing yet, and offers a retry when the read failed', (tester) async {
      await show(tester, 'en');
      expect(find.byKey(const ValueKey('work-history-empty')), findsOneWidget);
      TraceStore.instance.clear();
      answer = (e, b) async => throw ApiException.local('err_offline');
      await tester.pumpWidget(const SizedBox());
      await show(tester, 'fr');
      expect(find.text('Impossible de charger votre historique.'), findsOneWidget);
      answer = (e, b) async => {'items': [_row('1', 'delivered')], 'nextCursor': null};
      await tester.tap(find.byKey(const ValueKey('work-history-retry')));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text('Remise · 1 colis'), findsOneWidget);
    });
  });

  group('position beacon', () {
    test('reports a fix only when the permission is in place and a fix exists; never two at once; never throws', () async {
      final sent = <(double, double)>[];
      var access = LocationAccess.denied;
      ({double lat, double lng})? fix = (lat: -4.3, lng: 15.3);
      final b = PositionBeacon(fix: () async => fix);
      Future<void> tick() => b.tick(access: () async => access, send: (la, ln) async => sent.add((la, ln)));
      await tick();
      expect(sent, isEmpty);
      access = LocationAccess.granted;
      fix = null;
      await tick();
      expect(sent, isEmpty);
      fix = (lat: -4.3, lng: 15.3);
      await tick();
      expect(sent, [(-4.3, 15.3)]);
      await b.tick(access: () async => access, send: (_, __) async => throw StateError('offline'));
      await tick();
      expect(sent.length, 2);
    });

    test('runs while clocked in with no delivery on the road, and stops on a break, on the road, off shift and at sign-out', () async {
      final store = RiderStore.instance;
      store.status = ConnStatus.connected;
      store.beacon = PositionBeacon(every: const Duration(hours: 1), fix: () async => null);
      Map<String, dynamic> sum(String status) => {'status': status, 'current': null, 'lastShift': null, 'minutesLast7Days': 0, 'shifts': [], 'now': DateTime.now().toIso8601String()};
      ShiftStore.instance.applyPush(sum('on'));
      expect(store.beacon.running, isTrue);
      ShiftStore.instance.applyPush(sum('break'));
      expect(store.beacon.running, isFalse);
      ShiftStore.instance.applyPush(sum('on'));
      expect(store.beacon.running, isTrue);
      store.myTasks.add(DeliveryTaskDto.fromJson({'id': 't', 'orderId': 'o', 'orderReference': 'KOM-1', 'kind': 'delivery', 'status': 'in_transit'}));
      store.syncBeacon();
      expect(store.beacon.running, isFalse, reason: 'the delivery\'s own stream carries the position');
      store.myTasks.clear();
      store.syncBeacon();
      expect(store.beacon.running, isTrue);
      ShiftStore.instance.applyPush(sum('off'));
      expect(store.beacon.running, isFalse);
    });

    test('sendPosition goes over the socket as rider:position', () async {
      await RiderStore.instance.sendPosition(-4.3, 15.3);
      expect(calls.single.$1, 'rider:position');
      expect(calls.single.$2, <String, dynamic>{'lat': -4.3, 'lng': 15.3});
    });
  });
}
