// The rider's per-parcel incentive (`rider:earnings`) on the Work screen: the Earnings card is hidden while the platform pays
// nothing and follows the public switch live (`settings:updated`); amounts and statuses in both languages; the old work-stats
// fields still read; a paid notice opens the Work tab.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:somba_rider/l10n/incentive_strings.dart';
import 'package:somba_rider/l10n/messages.dart';
import 'package:somba_rider/l10n/strings.dart';
import 'package:somba_rider/screens/work_screen.dart';
import 'package:somba_rider/services/auth_service.dart';
import 'package:somba_rider/services/earnings_models.dart';
import 'package:somba_rider/services/earnings_store.dart';
import 'package:somba_rider/services/models.dart';
import 'package:somba_rider/services/rider_focus.dart';
import 'package:somba_rider/services/rider_store.dart';
import 'package:somba_rider/services/trace_store.dart';
import 'package:somba_rider/theme/app_theme.dart';

Map<String, dynamic> _totals({int p = 0, int d = 0, double amount = 0, double pending = 0, double approved = 0, double paid = 0}) =>
    {'pickups': p, 'deliveries': d, 'parcels': p + d, 'amountUsd': amount, 'pendingUsd': pending, 'approvedUsd': approved, 'paidUsd': paid, 'lines': 1};

Map<String, dynamic> _line(String id, String basis, int parcels, double amount, String status, {String? ref, String? why, String at = '2026-11-29T10:05:00.000Z'}) => {
      'id': id, 'riderId': 'r', 'orderReference': 'KOM-$id', 'kind': basis == 'pickup' ? 'pickup' : 'delivery', 'basis': basis, 'parcels': parcels, 'rateUsd': 0.5, 'amountUsd': amount,
      'status': status, 'earnedAt': at, 'paidRef': ref, 'voidReason': why,
    };

Map<String, dynamic> _view({bool enabled = true, List<Object?> lines = const [], String? next}) => {
      'enabled': enabled,
      'today': _totals(p: 2, d: 3, amount: 2.25, pending: 1.25, paid: 1),
      'week': _totals(p: 4, d: 6, amount: 4.5, pending: 1.5, approved: 1, paid: 2),
      'periodTotals': _totals(p: 4, d: 6, amount: 4.5),
      'lines': lines,
      'nextCursor': next,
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
    answer = (e, b) async => e == 'rider:earnings' ? _view() : {'items': [], 'nextCursor': null};
    TraceStore.instance.clear();
    EarningsStore.instance.clear();
    final store = RiderStore.instance;
    store.user = BackendUser(id: 'r', email: 'rider@somba.app', name: 'Jean', role: 'rider');
    store.incentivesEnabled = false;
    store.stats = const WorkStatsDto(completed: 5);
    store.transport = (e, b) {
      calls.add((e, b));
      return answer(e, b);
    };
  });
  tearDown(() {
    RiderStore.instance.transport = null;
    RiderStore.instance.user = null;
    RiderStore.instance.incentivesEnabled = false;
    RiderStore.instance.status = ConnStatus.disconnected;
    RiderStore.instance.myTasks.clear();
    TraceStore.instance.clear();
    EarningsStore.instance.clear();
  });

  group('models', () {
    test('the answer is read: totals, lines, the cursor; a line with no id or time is dropped', () {
      final v = EarningsView.fromJson(_view(lines: [_line('a', 'delivery', 2, 1, 'pending'), {'id': 'b'}, 'x', _line('c', 'pickup', 1, 0.25, 'paid', ref: ' MP-1 ')], next: 'abc'));
      expect(v.enabled, isTrue);
      expect(v.today.parcels, 5);
      expect(v.today.amountUsd, 2.25);
      expect(v.week.unpaidUsd, 2.5);
      expect(v.week.paidUsd, 2);
      expect(v.period.pickups, 4);
      expect(v.lines.map((l) => l.id), ['a', 'c']);
      expect(v.lines[1].paidRef, 'MP-1');
      expect(v.lines[1].isPaid, isTrue);
      expect(v.nextCursor, 'abc');
    });

    test('a count below one reads as one parcel; missing numbers read as zero; a junk answer is refused', () {
      final l = EarningLine.tryParse({..._line('a', 'delivery', 0, 1, 'voided', why: 'Wrong box'), 'parcels': 0})!;
      expect(l.parcels, 1);
      expect(l.isVoided, isTrue);
      expect(l.voidReason, 'Wrong box');
      expect(EarningsTotals.parse(null).amountUsd, 0);
      expect(EarningsTotals.parse({'amountUsd': 'x'}).amountUsd, 0);
      expect(EarningsView.fromJson({'enabled': false}).lines, isEmpty);
      expect(() => EarningsView.fromJson('x'), throwsFormatException);
    });

    test('the work stats keep every old field and add pickups, deliveries and parcels (zero from an older server)', () {
      final s = WorkStatsDto.fromJson({'totalTasks': 3, 'completed': 2, 'active': 1, 'failed': 0, 'completedToday': 1, 'completedLast7Days': 2, 'successRate': 100, 'byKind': [], 'delivered': 2, 'pickups': 3, 'deliveries': 4, 'parcels': 7});
      expect([s.completed, s.completedToday, s.successRate, s.pickups, s.deliveries, s.parcels], [2, 1, 100, 3, 4, 7]);
      final old = WorkStatsDto.fromJson({'totalTasks': 1, 'delivered': 1});
      expect([old.completed, old.pickups, old.deliveries, old.parcels], [1, 0, 0, 0]);
    });
  });

  group('the store', () {
    test('reads the first page, then the next without repeating a line; keeps the old answer when a read fails', () async {
      var page = 0;
      answer = (e, b) async {
        if (b?['cursor'] == null) return _view(lines: [_line('a', 'delivery', 1, 0.5, 'pending'), _line('b', 'pickup', 1, 0.25, 'pending')], next: 'c1');
        page++;
        return _view(lines: [_line('b', 'pickup', 1, 0.25, 'pending'), _line('c', 'delivery', 1, 0.5, 'paid')]);
      };
      final st = EarningsStore.instance;
      await st.load();
      expect(st.lines.map((l) => l.id), ['a', 'b']);
      expect(calls.first.$2, {'limit': EarningsStore.pageSize});
      await st.loadMore();
      expect(st.lines.map((l) => l.id), ['a', 'b', 'c']);
      expect(st.nextCursor, isNull);
      expect(page, 1);
      answer = (e, b) async => throw ApiException.local('err_offline');
      await st.load();
      expect(st.loadError, isNotNull);
      expect(st.lines.map((l) => l.id), ['a', 'b', 'c']);
      st.clear();
      expect(st.view, isNull);
      expect(st.lines, isEmpty);
    });

    test('the switch is public and live: on reads the earnings, off clears them; a push without it changes nothing', () async {
      final r = RiderStore.instance;
      r.applySettingsPush({'requireDeliveryCode': 'true'});
      expect(r.incentivesEnabled, isFalse);
      r.applySettingsPush({'riderIncentivesEnabled': 'true'});
      expect(r.incentivesEnabled, isTrue);
      await pumpEventQueue();
      expect(calls.where((c) => c.$1 == 'rider:earnings'), hasLength(1));
      expect(EarningsStore.instance.loaded, isTrue);
      r.applySettingsPush({'riderIncentivesEnabled': 'true'}); // no change: no second read
      await pumpEventQueue();
      expect(calls.where((c) => c.$1 == 'rider:earnings'), hasLength(1));
      r.applySettingsPush({'riderIncentivesEnabled': 'false'});
      expect(r.incentivesEnabled, isFalse);
      expect(EarningsStore.instance.loaded, isFalse);
    });

    test('a paid notice opens the Work tab', () {
      expect(riderFocusFor('earnings').tab, RiderFocus.workIndex);
      expect(riderFocusFor('support').tab, RiderFocus.profileIndex);
      expect(riderFocusFor('task').tab, RiderFocus.deliveriesIndex);
    });
  });

  group('Work screen', () {
    Future<void> show(WidgetTester tester, String lang, {double textScale = 1.0, double width = 402}) async {
      await Strings.setLang(lang, persist: false);
      tester.view.physicalSize = Size(width * 3, 2600 * 3);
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

    testWidgets('hidden while incentives are off: no card, and nothing is read', (tester) async {
      await show(tester, 'en');
      expect(find.byKey(const ValueKey('work-earnings')), findsNothing);
      expect(find.text('Earnings'), findsNothing);
      expect(calls.where((c) => c.$1 == 'rider:earnings'), isEmpty);
      expect(find.byKey(const ValueKey('work-history')), findsOneWidget); // the rest of the screen is as before
    });

    testWidgets('appears live when an admin switches incentives on, and goes when they are switched off', (tester) async {
      await show(tester, 'en');
      expect(find.byKey(const ValueKey('work-earnings')), findsNothing);
      answer = (e, b) async => e == 'rider:earnings' ? _view(lines: [_line('a', 'delivery', 2, 1, 'pending')]) : {'items': [], 'nextCursor': null};
      RiderStore.instance.applySettingsPush({'riderIncentivesEnabled': 'true'});
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byKey(const ValueKey('work-earnings')), findsOneWidget);
      expect(find.text('Earnings'), findsOneWidget);
      RiderStore.instance.applySettingsPush({'riderIncentivesEnabled': 'false'});
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byKey(const ValueKey('work-earnings')), findsNothing);
    });

    testWidgets('English: today, this week, to be paid against paid, and the lines with their status and reference', (tester) async {
      RiderStore.instance.incentivesEnabled = true;
      answer = (e, b) async => e == 'rider:earnings'
          ? _view(lines: [
              _line('1', 'delivery', 3, 1.5, 'pending'),
              _line('2', 'pickup', 1, 0.25, 'approved'),
              _line('3', 'delivery', 1, 0.5, 'paid', ref: 'MP-778'),
              _line('4', 'delivery', 1, 0.5, 'voided', why: 'Wrong box'),
            ], next: 'more')
          : {'items': [], 'nextCursor': null};
      await show(tester, 'en');
      expect(find.text('Earnings'), findsOneWidget);
      expect(find.text('A bonus per parcel, on top of your salary.'), findsOneWidget);
      expect(find.descendant(of: find.byKey(const ValueKey('earn-today')), matching: find.text('\$2.25')), findsOneWidget);
      expect(find.descendant(of: find.byKey(const ValueKey('earn-today')), matching: find.text('2 picked up · 3 delivered')), findsOneWidget);
      expect(find.descendant(of: find.byKey(const ValueKey('earn-week')), matching: find.text('\$4.50')), findsOneWidget);
      expect(find.descendant(of: find.byKey(const ValueKey('earn-pending')), matching: find.text('\$2.50')), findsOneWidget); // pending 1.50 + approved 1.00
      expect(find.descendant(of: find.byKey(const ValueKey('earn-paid')), matching: find.text('\$2.00')), findsOneWidget);
      expect(find.text('Delivery · 3 parcels'), findsOneWidget);
      expect(find.text('Pickup · 1 parcel'), findsOneWidget);
      expect(find.text('Pending'), findsOneWidget);
      expect(find.text('Approved'), findsOneWidget);
      expect(find.text('Paid · ref. MP-778'), findsOneWidget);
      expect(find.text('Cancelled'), findsOneWidget);
      expect(find.text('Show more'), findsWidgets);
      expect(tester.takeException(), isNull);
    });

    testWidgets('French, at 200% text size on a narrow phone, with no overflow', (tester) async {
      RiderStore.instance.incentivesEnabled = true;
      answer = (e, b) async => e == 'rider:earnings'
          ? _view(lines: [_line('1', 'delivery', 3, 1.5, 'pending'), _line('3', 'delivery', 1, 1202.5, 'paid', ref: 'MP-2026-1123-ABCDEF')])
          : {'items': [], 'nextCursor': null};
      await show(tester, 'fr', textScale: 2.0, width: 360);
      expect(find.text('Gains'), findsOneWidget);
      expect(find.text('Une prime par colis, en plus de votre salaire.'), findsOneWidget);
      expect(find.text('2 collectés · 3 livrés'), findsOneWidget);
      expect(find.text(const Strings('fr').usd(1202.5)), findsOneWidget); // 1 202,50 $ with a no-break space
      expect(find.text('Payé · réf. MP-2026-1123-ABCDEF'), findsOneWidget);
      expect(find.text('Livraison · 3 colis'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('says what earns when there is nothing yet, and offers a retry when the read failed', (tester) async {
      RiderStore.instance.incentivesEnabled = true;
      answer = (e, b) async => e == 'rider:earnings' ? _view() : {'items': [], 'nextCursor': null};
      await show(tester, 'en');
      expect(find.byKey(const ValueKey('earn-empty')), findsOneWidget);
      EarningsStore.instance.clear();
      answer = (e, b) async => e == 'rider:earnings' ? throw ApiException.local('err_offline') : {'items': [], 'nextCursor': null};
      await tester.pumpWidget(const SizedBox());
      await show(tester, 'fr');
      expect(find.text('Impossible de charger vos gains.'), findsOneWidget);
      // A retry that fails again says so in a snackbar too (the card keeps its own line).
      await tester.tap(find.byKey(const ValueKey('earn-retry')));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(SnackBar), findsOneWidget);
      expect(find.text('Impossible de charger vos gains.'), findsNWidgets(2));
      answer = (e, b) async => e == 'rider:earnings' ? _view(lines: [_line('1', 'delivery', 1, 0.5, 'pending')]) : {'items': [], 'nextCursor': null};
      await tester.tap(find.byKey(const ValueKey('earn-retry')));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text('Livraison · 1 colis'), findsOneWidget);
    });

    testWidgets('show more adds the next page', (tester) async {
      RiderStore.instance.incentivesEnabled = true;
      answer = (e, b) async {
        if (e != 'rider:earnings') return {'items': [], 'nextCursor': null};
        return b?['cursor'] == null ? _view(lines: [_line('1', 'delivery', 1, 0.5, 'pending')], next: 'p2') : _view(lines: [_line('2', 'pickup', 1, 0.25, 'pending')]);
      };
      await show(tester, 'en');
      expect(find.text('Pickup · 1 parcel'), findsNothing);
      await tester.ensureVisible(find.byKey(const ValueKey('earn-more')));
      await tester.tap(find.byKey(const ValueKey('earn-more')));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text('Pickup · 1 parcel'), findsOneWidget);
      expect(find.byKey(const ValueKey('earn-more')), findsNothing);
    });
  });

  group('texts', () {
    test('every Earnings text has an English and a French version, with the same placeholders', () {
      final keys = kMessages.keys.where((k) => k.startsWith('earn_'));
      expect(keys, isNotEmpty);
      for (final k in keys) {
        final (en, fr) = kMessages[k]!;
        expect(en.trim(), isNotEmpty, reason: k);
        expect(fr.trim(), isNotEmpty, reason: k);
        final ph = RegExp(r'\{(\w+)\}');
        expect(ph.allMatches(fr).map((m) => m[1]).toSet(), ph.allMatches(en).map((m) => m[1]).toSet(), reason: k);
      }
      for (final lang in ['en', 'fr']) {
        final s = Strings(lang);
        expect(s.earnStatus('paid'), isNot('paid'));
        expect(s.earnBasis('pickup'), isNot('pickup'));
        expect(s.earnParcelCount(2), contains('2'));
        expect(s.earnStatus('something_new'), 'something_new');
      }
      expect(const Strings('fr').earnTitle, 'Gains');
      expect(const Strings('en').earnTitle, 'Earnings');
    });
  });
}
