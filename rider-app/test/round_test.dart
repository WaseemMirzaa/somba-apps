// The rider's round (R6 / T3): the Active list grouped into "To pick up" / "To deliver", the optional nearest-first sort from the
// phone's position (nothing enforced), the bag "7/12", and the round map with every open stop.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:somba_rider/l10n/messages.dart';
import 'package:somba_rider/l10n/notification_text.dart';
import 'package:somba_rider/l10n/round_messages.dart';
import 'package:somba_rider/l10n/round_strings.dart';
import 'package:somba_rider/l10n/strings.dart';
import 'package:somba_rider/screens/deliveries_screen.dart';
import 'package:somba_rider/screens/task_route_screen.dart';
import 'package:somba_rider/services/maps_config.dart';
import 'package:somba_rider/services/models.dart';
import 'package:somba_rider/services/parcels.dart';
import 'package:somba_rider/services/rider_store.dart';
import 'package:somba_rider/services/round.dart';
import 'package:somba_rider/services/route_line.dart' show LatLngPair;
import 'package:somba_rider/theme/app_theme.dart';

import 'button_rules.dart';
import 'task_fixtures.dart';

/// A customer delivery ending at [pin], with [boxes] labelled boxes (none = an unlabelled leg).
Map<String, dynamic> _delivery(String id, String ref, ({double lat, double lng}) pin, {String status = 'in_transit', List<String> boxes = const []}) {
  final j = legJson('delivery', id: id, status: status);
  final address = '{"line1":"1 Rue","commune":"Gombe","city":"Kinshasa","phone":"+243812345678","geo":{"lat":${pin.lat},"lng":${pin.lng}}}';
  return {
    ...j,
    'orderReference': ref,
    'address': address,
    'order': {...(j['order'] as Map<String, dynamic>), 'shippingAddress': address},
    'to': {...customerEp, 'lat': pin.lat, 'lng': pin.lng},
    'parcels': [for (final (i, c) in boxes.indexed) {'code': c, 'boxNo': i + 1, 'boxCount': boxes.length}],
  };
}

/// A customer delivery whose address has no map pin (typed by hand).
Map<String, dynamic> _noPin(String id, String ref) {
  final j = legJson('delivery', id: id, status: 'in_transit');
  const address = 'Gombe, near the market';
  return {
    ...j,
    'orderReference': ref,
    'address': address,
    'order': {...(j['order'] as Map<String, dynamic>), 'shippingAddress': address},
    'to': {...customerEp}..remove('lat')..remove('lng'),
  };
}

/// A seller pickup at [pin] (assigned: not collected yet), with [boxes] boxes.
Map<String, dynamic> _pickup(String id, String ref, ({double lat, double lng}) pin, {List<String> boxes = const []}) {
  final j = legJson('pickup', id: id, status: 'assigned');
  return {
    ...j,
    'orderReference': ref,
    'from': {...sellerEp, 'lat': pin.lat, 'lng': pin.lng},
    'parcels': [for (final (i, c) in boxes.indexed) {'code': c, 'boxNo': i + 1, 'boxCount': boxes.length}],
  };
}

const _near = (lat: -4.3100, lng: 15.3100);
const _mid = (lat: -4.3300, lng: 15.3200);
const _far = (lat: -4.3900, lng: 15.4000);
const _rider = (lat: -4.3090, lng: 15.3090);

void main() {
  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    for (final f in const {'Inter': 'assets/fonts/Inter.ttf', 'PlusJakartaSans': 'assets/fonts/PlusJakartaSans.ttf'}.entries) {
      await (FontLoader(f.key)..addFont(rootBundle.load(f.value))).load();
    }
  });

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await Strings.setLang('en', persist: false);
    final store = RiderStore.instance;
    store.user = BackendUser(id: 'r', email: 'rider@somba.app', name: 'Jean', role: 'rider', phone: '+243810000000');
    store.loaded = true;
    store.requireDeliveryCode = false;
    store.myTasks.clear();
    store.assignment = const RiderAssignment(hubId: 'h2', hubName: 'Entrepôt de Gombe', bagCapacity: 12);
    store.location.last.value = null;
  });

  tearDown(() {
    MapsConfig.debugEnabledOverride = null;
    final store = RiderStore.instance;
    store.myTasks.clear();
    store.assignment = null;
    store.user = null;
  });

  group('the rules', () {
    test('a leg not collected yet that starts at a seller or a customer is "to pick up"; everything else is "to deliver"', () {
      DeliveryTaskDto of(String kind, String status) => leg(kind, status: status, id: '$kind-$status');
      expect(roundGroupOf(of('pickup', 'assigned')), RoundGroup.pickUp);
      expect(roundGroupOf(of('return_pickup', 'assigned')), RoundGroup.pickUp);
      expect(roundGroupOf(of('express', 'assigned')), RoundGroup.pickUp);
      expect(roundGroupOf(of('pickup', 'picked_up')), RoundGroup.deliver, reason: 'collected: it is on its way to the warehouse');
      expect(roundGroupOf(of('express', 'in_transit')), RoundGroup.deliver);
      expect(roundGroupOf(of('delivery', 'assigned')), RoundGroup.deliver);
      expect(roundGroupOf(of('return_to_seller', 'assigned')), RoundGroup.deliver);
      expect(roundGroupOf(of('transfer', 'assigned')), RoundGroup.deliver);
    });

    test('the bag counts a shared box once and an unlabelled leg as one box; finished legs are out of the bag', () {
      final a = DeliveryTaskDto.fromJson(_delivery('a', 'KOM-1', _near, boxes: ['P1', 'P2']));
      final sibling = DeliveryTaskDto.fromJson(_delivery('b', 'KOM-2', _near, boxes: ['P1', 'P2']));
      final other = DeliveryTaskDto.fromJson(_delivery('c', 'KOM-3', _mid, boxes: ['P3']));
      final plain = DeliveryTaskDto.fromJson(_delivery('d', 'KOM-4', _far));
      final done = DeliveryTaskDto.fromJson(_delivery('e', 'KOM-5', _far, status: 'delivered', boxes: ['P9', 'P8']));
      expect(bagLoad([a, sibling, other, plain, done]), 4);
      expect(bagLoad(const []), 0);
      expect(bagIsFull(12, 12), isTrue);
      expect(bagIsFull(11, 12), isFalse);
      expect(bagIsFull(50, null), isFalse);
      expect(bagIsFull(5, 0), isFalse);
    });

    test('nearest first sorts by distance from the phone, stops with no pin last, ties keep their order; without a position nothing moves', () {
      final tasks = [
        DeliveryTaskDto.fromJson(_delivery('far', 'KOM-F', _far)),
        DeliveryTaskDto.fromJson(_delivery('near', 'KOM-N', _near)),
        DeliveryTaskDto.fromJson(_noPin('nopin', 'KOM-X')),
        DeliveryTaskDto.fromJson(_delivery('mid', 'KOM-M', _mid)),
      ];
      final stops = groupStops(tasks);
      expect(roundStops(stops, from: _rider, nearestFirst: true).map((s) => s.id), ['near', 'mid', 'far', 'nopin']);
      expect(roundStops(stops, from: _rider).map((s) => s.id), ['far', 'near', 'nopin', 'mid'], reason: 'not asked: the list order');
      expect(roundStops(stops, nearestFirst: true).map((s) => s.id), ['far', 'near', 'nopin', 'mid'], reason: 'no position: the list order');
      final near = roundStops(stops, from: _rider, nearestFirst: true).first;
      expect(near.meters, inInclusiveRange(100, 400));
      expect(distanceLabel(near.meters!), endsWith(' m'));
      expect(distanceLabel(1234), '1.2 km');
    });

    test('rider:assignment carries the bag; an older server without it leaves it unknown', () {
      final a = RiderAssignment.fromJson({'hub': {'id': 'h', 'name': 'H'}, 'bag': {'load': 7, 'capacity': 12, 'label': '7/12', 'vehicleType': 'bicycle'}});
      expect((a.bagLoad, a.bagCapacity), (7, 12));
      expect(a.withCoverage(const []).bagCapacity, 12);
      final old = RiderAssignment.fromJson({'hub': {'id': 'h', 'name': 'H'}});
      expect((old.bagLoad, old.bagCapacity), (null, null));
    });

    test('the notice "pickups near you were added to your round" reads in French on the phone too (the server also sends its own)', () {
      const fr = Strings('fr');
      expect(localizeNotification(fr, 'Pickups near you', '2 pickups near you were added to your round'), ('Enlèvements près de vous', '2 enlèvements près de vous ont été ajoutés à votre tournée'));
      expect(localizeNotification(fr, 'Pickups near you', '1 pickup near you was added to your round').$2, '1 enlèvement près de vous a été ajouté à votre tournée');
      expect(localizeNotification(const Strings('en'), 'Pickups near you', '2 pickups near you were added to your round').$2, '2 pickups near you were added to your round');
      expect(displayNotice(fr, title: 'Pickups near you', body: '2 pickups near you were added to your round', titleFr: 'Enlèvements près de vous', bodyFr: '2 enlèvements près de vous ont été ajoutés à votre tournée').$2, '2 enlèvements près de vous ont été ajoutés à votre tournée');
    });

    test('every round text exists in English and French with the same placeholders', () {
      for (final e in kRoundMessages.entries) {
        expect(kMessages[e.key], isNotNull, reason: e.key);
        final ph = RegExp(r'\{(\w+)\}');
        expect(ph.allMatches(e.value.$1).map((m) => m[1]).toSet(), ph.allMatches(e.value.$2).map((m) => m[1]).toSet(), reason: e.key);
        expect(e.value.$1, isNotEmpty);
        expect(e.value.$2, isNotEmpty);
      }
    });
  });

  group('the Active list', () {
    Future<void> show(WidgetTester t, List<Map<String, dynamic>> tasks, {String lang = 'en', double scale = 1, Future<LatLngPair?> Function()? where, List<Uri>? opened, RouteMapBuilder? mapBuilder}) async {
      await Strings.setLang(lang, persist: false);
      RiderStore.instance.myTasks
        ..clear()
        ..addAll(tasks.map(DeliveryTaskDto.fromJson));
      t.view.physicalSize = const Size(360 * 3, 3600 * 3); // tall: every card of the list is built
      t.view.devicePixelRatio = 3;
      addTearDown(t.view.reset);
      await t.pumpWidget(MaterialApp(
        locale: Locale(lang),
        supportedLocales: const [Locale('en'), Locale('fr')],
        localizationsDelegates: const [GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
        theme: AppTheme.light(),
        builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(scale)), child: child!),
        home: Scaffold(
          body: DeliveriesScreen(
            positionOnce: where ?? () async => _rider,
            routeMapBuilder: mapBuilder,
            launcher: (u) async {
              opened?.add(u);
              return true;
            },
            isIPhone: false,
          ),
        ),
      ));
      await t.pump(const Duration(milliseconds: 400));
    }

    double top(WidgetTester t, String key) => t.getTopLeft(find.byKey(ValueKey(key))).dy;

    final mixed = [
      _delivery('d-far', 'KOM-0003', _far, boxes: ['P3']),
      _pickup('p-mid', 'KOM-0002', _mid, boxes: ['P2', 'P2b']),
      _delivery('d-near', 'KOM-0001', _near, boxes: ['P1']),
      _pickup('p-near', 'KOM-0004', _near, boxes: ['P4']),
    ];

    testWidgets('pickups are listed under "To pick up", deliveries under "To deliver", each with its own heading', (t) async {
      await show(t, mixed);
      expect(find.byKey(const ValueKey('round-group-To pick up')), findsOneWidget);
      expect(find.byKey(const ValueKey('round-group-To deliver')), findsOneWidget);
      expect(top(t, 'round-group-To pick up'), lessThan(top(t, 'task-p-mid')));
      expect(top(t, 'task-p-mid'), lessThan(top(t, 'round-group-To deliver')));
      expect(top(t, 'round-group-To deliver'), lessThan(top(t, 'task-d-far')));
      expect(top(t, 'task-p-near'), lessThan(top(t, 'round-group-To deliver')));
    });

    testWidgets('a heading appears only for a group that has stops; the list order is the server\'s until the rider asks otherwise', (t) async {
      await show(t, [_delivery('d1', 'KOM-1', _near)]);
      expect(find.byKey(const ValueKey('round-group-To pick up')), findsNothing);
      expect(find.byKey(const ValueKey('round-group-To deliver')), findsOneWidget);
      await show(t, mixed);
      expect(top(t, 'task-p-mid'), lessThan(top(t, 'task-p-near')), reason: 'list order inside the group');
      expect(top(t, 'task-d-far'), lessThan(top(t, 'task-d-near')));
    });

    testWidgets('"Nearest first" sorts each group by distance from the phone, and turning it off puts the list back', (t) async {
      await show(t, mixed);
      expect(tester(t).selected, isFalse);
      await t.tap(find.byKey(const ValueKey('nearest-first')));
      await t.pump(const Duration(milliseconds: 300));
      expect(tester(t).selected, isTrue);
      expect(top(t, 'task-p-near'), lessThan(top(t, 'task-p-mid')));
      expect(top(t, 'task-d-near'), lessThan(top(t, 'task-d-far')));
      expect(top(t, 'round-group-To pick up'), lessThan(top(t, 'task-p-near')), reason: 'still grouped');
      await t.tap(find.byKey(const ValueKey('nearest-first')));
      await t.pump(const Duration(milliseconds: 300));
      expect(tester(t).selected, isFalse);
      expect(top(t, 'task-p-mid'), lessThan(top(t, 'task-p-near')));
    });

    testWidgets('without a position the sort says so in a snackbar and stays off; nothing else changes', (t) async {
      await show(t, mixed, where: () async => null);
      await t.tap(find.byKey(const ValueKey('nearest-first')));
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text(const Strings('en').roundNoPosition), findsOneWidget);
      expect(tester(t).selected, isFalse);
      expect(top(t, 'task-p-mid'), lessThan(top(t, 'task-p-near')));
    });

    testWidgets('the bag shows boxes carried over what the vehicle holds, shared boxes once, and warns when it is full', (t) async {
      await show(t, mixed);
      // P3, P2, P2b, P1, P4: five boxes of twelve
      expect(find.text('Bag 5/12'), findsOneWidget);
      expect(find.byKey(const ValueKey('bag-full')), findsNothing);
      RiderStore.instance.assignment = const RiderAssignment(hubId: 'h2', hubName: 'Entrepôt de Gombe', bagCapacity: 5);
      RiderStore.instance.notifyListeners();
      await t.pump(const Duration(milliseconds: 300));
      expect(find.text('Bag 5/5'), findsOneWidget);
      expect(find.byKey(const ValueKey('bag-full')), findsOneWidget);
      expect(find.text('Bag full'), findsOneWidget);
    });

    testWidgets('an older server that sends no bag size shows no bag pill', (t) async {
      RiderStore.instance.assignment = const RiderAssignment(hubId: 'h2', hubName: 'Entrepôt de Gombe');
      await show(t, mixed);
      expect(find.byKey(const ValueKey('bag-pill')), findsNothing);
    });

    testWidgets('the Done tab and an empty list have no round bar', (t) async {
      await show(t, []);
      expect(find.byKey(const ValueKey('nearest-first')), findsNothing);
      await show(t, [_delivery('d1', 'KOM-1', _near, status: 'delivered')]);
      expect(find.byKey(const ValueKey('nearest-first')), findsNothing);
    });

    testWidgets('French: headings, chip and bag; and at 200% text nothing overflows', (t) async {
      await show(t, mixed, lang: 'fr', scale: 2);
      expect(find.byKey(const ValueKey('round-group-À enlever')), findsOneWidget);
      expect(find.byKey(const ValueKey('round-group-À livrer')), findsOneWidget);
      expect(find.text('Les plus proches d’abord'), findsOneWidget);
      expect(find.text('Sac 5/12'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('the round map button needs a Maps key, like the route map', (t) async {
      MapsConfig.debugEnabledOverride = false;
      await show(t, mixed);
      expect(find.byKey(const ValueKey('round-map')), findsNothing);
      MapsConfig.debugEnabledOverride = true;
      await show(t, mixed);
      expect(find.byKey(const ValueKey('round-map')), findsOneWidget);
      expectButtonRules(t);
    });

    testWidgets('the round map draws every open stop (green = pick up, red = deliver) and lists them nearest first; tapping one opens Navigate', (t) async {
      MapsConfig.debugEnabledOverride = true;
      RouteMapData? drawn;
      final opened = <Uri>[];
      await show(t, mixed, opened: opened, mapBuilder: (c, d) {
        drawn = d;
        return const ColoredBox(key: ValueKey('fake-round-map'), color: Color(0xFFDDE6F5));
      });
      await t.tap(find.byKey(const ValueKey('round-map')));
      await t.pump(const Duration(milliseconds: 400));
      await t.pump(const Duration(milliseconds: 400));
      expect(find.byKey(const ValueKey('fake-round-map')), findsOneWidget);
      expect(drawn!.me, _rider);
      expect(drawn!.stops, hasLength(4));
      expect(drawn!.stops.where((m) => m.pickUp).map((m) => m.id), unorderedEquals(['p-mid', 'p-near']));
      expect(drawn!.stops.where((m) => !m.pickUp).map((m) => m.id), unorderedEquals(['d-far', 'd-near']));
      final onMap = find.byType(RoundMapScreen);
      expect(find.descendant(of: onMap, matching: find.text('Bag 5/12')), findsOneWidget);
      expect(find.descendant(of: onMap, matching: find.text(const Strings('en').roundFreeRoute)), findsOneWidget);
      // nearest first in the list under the map
      final y = [for (final id in ['p-near', 'd-near', 'p-mid', 'd-far']) t.getTopLeft(find.byKey(ValueKey('round-stop-$id'))).dy];
      expect(y[0] < y[2] && y[1] < y[3], isTrue, reason: '$y');
      await t.tap(find.byKey(const ValueKey('round-stop-p-near')));
      await t.pump(const Duration(milliseconds: 300));
      expect(opened, hasLength(1));
      expect(opened.single.queryParameters['destination'], '-4.31,15.31');
    });

    testWidgets('the overlay marks the rider and every stop, and the round map says when a stop has no pin', (t) async {
      final overlay = buildRouteOverlay(
        const RouteMapData(me: _rider, stops: [RoundMarker(id: 'a', label: 'A', pin: _near, pickUp: true), RoundMarker(id: 'b', label: 'B', pin: _far, pickUp: false)]),
        youLabel: 'You',
        stopLabel: 'Stop',
      );
      expect(overlay.markers.map((m) => m.markerId.value), unorderedEquals(['me', 'stop-a', 'stop-b']));
      expect(overlay.lines, isEmpty);
      MapsConfig.debugEnabledOverride = true;
      await show(t, [
        _delivery('d1', 'KOM-1', _near),
        _noPin('nopin', 'KOM-X'),
      ], mapBuilder: (c, d) => const ColoredBox(color: Color(0xFFDDE6F5)));
      await t.tap(find.byKey(const ValueKey('round-map')));
      await t.pump(const Duration(milliseconds: 400));
      await t.pump(const Duration(milliseconds: 400));
      expect(find.text('1 stop has no exact pin on the map.'), findsOneWidget);
    });
  });
}

FilterChip tester(WidgetTester t) => t.widget<FilterChip>(find.byKey(const ValueKey('nearest-first')));
