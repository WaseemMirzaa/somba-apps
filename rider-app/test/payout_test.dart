// F3: the rider's mobile-money payout number (`rider:payoutAccount:get|set`) and the payout / adjustment states of the earnings lines.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:somba_rider/l10n/payout_strings.dart';
import 'package:somba_rider/l10n/strings.dart';
import 'package:somba_rider/screens/profile_screen.dart';
import 'package:somba_rider/screens/work_screen.dart';
import 'package:somba_rider/services/auth_service.dart';
import 'package:somba_rider/services/earnings_models.dart';
import 'package:somba_rider/services/models.dart';
import 'package:somba_rider/services/payout_account_store.dart';
import 'package:somba_rider/services/rider_store.dart';
import 'package:somba_rider/services/trace_store.dart';
import 'package:somba_rider/services/earnings_store.dart';
import 'package:somba_rider/theme/app_theme.dart';

Map<String, dynamic> _account({String? phone, String? op, bool predicts = false}) => {
      'phone': phone,
      'phoneFormatted': phone == null ? null : '+243 81 234 5678',
      'phoneMasked': phone == null ? null : '+243 81 ••• ••78',
      'operator': op,
      'operatorLabel': op == null ? null : 'Vodacom M-Pesa',
      'updatedAt': null,
      'predicts': predicts,
      'operators': [
        {'code': 'AIRTEL_COD', 'label': 'Airtel Money'},
        {'code': 'VODACOM_MPESA_COD', 'label': 'Vodacom M-Pesa'},
      ],
    };

Map<String, dynamic> _line(String id, double amount, String status, {int parcels = 1, Map<String, dynamic> extra = const {}}) => {
      'id': id, 'orderReference': 'KOM-$id', 'kind': 'delivery', 'basis': 'delivery', 'parcels': parcels, 'amountUsd': amount,
      'status': status, 'earnedAt': '2026-11-29T10:05:00.000Z', 'paidRef': null, 'voidReason': null, ...extra,
    };

Map<String, dynamic> _totals({double sending = 0}) => {'pickups': 0, 'deliveries': 1, 'parcels': 1, 'amountUsd': 1, 'pendingUsd': 1, 'approvedUsd': 0, 'sendingUsd': sending, 'paidUsd': 0};

void main() {
  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    for (final f in const {'Inter': 'assets/fonts/Inter.ttf', 'PlusJakartaSans': 'assets/fonts/PlusJakartaSans.ttf'}.entries) {
      await (FontLoader(f.key)..addFont(rootBundle.load(f.value))).load();
    }
  });

  late List<(String, Map<String, dynamic>?)> calls;
  late Future<dynamic> Function(String, Map<String, dynamic>?) answer;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await Strings.setLang('en', persist: false);
    calls = [];
    answer = (e, b) async => _account();
    TraceStore.instance.clear();
    EarningsStore.instance.clear();
    PayoutAccountStore.instance.clear();
    final r = RiderStore.instance;
    r.user = BackendUser(id: 'r', email: 'rider@somba.app', name: 'Jean', role: 'rider');
    r.transport = (e, b) {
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
    PayoutAccountStore.instance.clear();
    EarningsStore.instance.clear();
    TraceStore.instance.clear();
  });

  group('phone rules', () {
    test('every usual form is accepted and stored as E.164; anything else is refused', () {
      for (final p in ['0812345678', '+243 81 234 5678', '243812345678', '00243812345678', '081-234-5678']) {
        expect(normalizeDrcPhone(p), '+243812345678', reason: p);
      }
      expect(normalizeDrcPhone('+243 91 234 5678'), '+243912345678');
      for (final p in ['', '081234567', '0712345678', '+243712345678', '+33 6 12 34 56 78', '08123456789', 'abc']) {
        expect(normalizeDrcPhone(p), isNull, reason: p);
      }
    });

    test('the network is suggested from the prefix', () {
      expect(guessPayoutOperator('0812345678'), 'VODACOM_MPESA_COD');
      expect(guessPayoutOperator('0832345678'), 'VODACOM_MPESA_COD');
      expect(guessPayoutOperator('0842345678'), 'ORANGE_COD');
      expect(guessPayoutOperator('0892345678'), 'ORANGE_COD');
      expect(guessPayoutOperator('0902345678'), 'AFRICELL_COD');
      expect(guessPayoutOperator('+243 97 234 5678'), 'AIRTEL_COD');
      expect(guessPayoutOperator('0862345678'), isNull);
      expect(guessPayoutOperator('12'), isNull);
    });
  });

  group('the payout account store', () {
    test('get reads the view, defensively (an old or odd answer still reads)', () async {
      answer = (e, b) async => _account(phone: '+243812345678', op: 'VODACOM_MPESA_COD', predicts: true);
      final st = PayoutAccountStore.instance;
      await st.load();
      expect(calls.single.$1, 'rider:payoutAccount:get');
      expect(st.account!.phone, '+243812345678');
      expect(st.account!.shown, '+243 81 234 5678');
      expect(st.account!.operatorLabel, 'Vodacom M-Pesa');
      expect(st.account!.predicts, isTrue);
      expect(st.account!.operators, hasLength(2));
      final bare = PayoutAccount.fromJson({'phone': null});
      expect(bare.hasNumber, isFalse);
      expect(bare.operators, kDefaultPayoutOperators);
      expect(() => PayoutAccount.fromJson('x'), throwsFormatException);
    });

    test('set sends E.164 and the network, and keeps the answer', () async {
      answer = (e, b) async => _account(phone: '+243812345678', op: 'VODACOM_MPESA_COD');
      final st = PayoutAccountStore.instance;
      final r = await st.save('0812345678', 'VODACOM_MPESA_COD');
      expect(r.ok, isTrue);
      expect(r.message, 'Payout number saved.');
      expect(calls.single.$1, 'rider:payoutAccount:set');
      expect(calls.single.$2, {'phone': '+243812345678', 'operator': 'VODACOM_MPESA_COD'});
      expect(st.account!.hasNumber, isTrue);
    });

    test('a bad number or a missing network never reaches the server, and says why', () async {
      final st = PayoutAccountStore.instance;
      final bad = await st.save('12345', 'AIRTEL_COD');
      expect(bad.ok, isFalse);
      expect(bad.phoneError, 'Enter a valid DRC mobile number, like +243 81 234 5678.');
      final noNet = await st.save('0812345678', null);
      expect(noNet.operatorError, 'Choose the mobile-money network of this number.');
      expect(calls, isEmpty);
    });

    test('with prediction on, the network may be left out', () async {
      answer = (e, b) async => _account(phone: '+243812345678', predicts: true);
      final st = PayoutAccountStore.instance;
      await st.load();
      final r = await st.save('0812345678', null);
      expect(r.ok, isTrue);
      expect(calls.last.$2, {'phone': '+243812345678'});
    });

    test('a server refusal comes back in the rider\'s language, and the old number stays', () async {
      final st = PayoutAccountStore.instance;
      answer = (e, b) async => _account(phone: '+243812345678', op: 'VODACOM_MPESA_COD');
      await st.load();
      answer = (e, b) async => throw ApiException('Choose a valid mobile-money network.');
      var r = await st.save('0812345678', 'AIRTEL_COD');
      expect(r.ok, isFalse);
      expect(r.message, 'Choose a valid mobile-money network.');
      expect(st.account!.phone, '+243812345678');
      await Strings.setLang('fr', persist: false);
      r = await st.save('0812345678', 'AIRTEL_COD');
      expect(r.message, 'Choisissez un réseau mobile money valide.');
      answer = (e, b) async => throw ApiException('Enter a valid DRC mobile number, like +243 81 234 5678.');
      r = await st.save('0812345678', 'AIRTEL_COD');
      expect(r.phoneError, 'Saisissez un numéro mobile congolais valide, par exemple +243 81 234 5678.');
    });

    test('remove sends an empty phone and shows Not set after', () async {
      final st = PayoutAccountStore.instance;
      answer = (e, b) async => _account();
      final r = await st.remove();
      expect(r.ok, isTrue);
      expect(r.message, 'Payout number removed.');
      expect(calls.single.$2, {'phone': ''});
      expect(st.account!.hasNumber, isFalse);
    });

    test('a failed read keeps the error; another rider never sees the previous number', () async {
      final st = PayoutAccountStore.instance;
      answer = (e, b) async => _account(phone: '+243812345678');
      await st.load();
      expect(st.account, isNotNull);
      RiderStore.instance.user = BackendUser(id: 'other', email: 'o@somba.app', name: 'O', role: 'rider');
      expect(st.account, isNull);
      answer = (e, b) async => throw ApiException.local('err_offline');
      await st.load();
      expect(st.loadError, isNotNull);
    });

    test('the form suggests the network from the prefix until the rider picks one', () {
      final f = PayoutFormController(PayoutAccountStore.instance);
      f.phoneChanged('0842345678');
      expect(f.operator, 'ORANGE_COD');
      f.pickOperator('AIRTEL_COD');
      f.phoneChanged('0812345678');
      expect(f.operator, 'AIRTEL_COD');
    });
  });

  group('earnings lines, F3 fields', () {
    test('new fields parse; negative adjustment amounts and parcels survive; an older line reads as before', () {
      final adj = EarningLine.tryParse(_line('a', -1.5, 'pending', parcels: -3, extra: {'adjustsId': 'orig', 'adjustReason': 'Delivery not received (dispute D-9)'}))!;
      expect(adj.isAdjustment, isTrue);
      expect(adj.amountUsd, -1.5);
      expect(adj.parcels, -3);
      expect(adj.adjustReason, 'Delivery not received (dispute D-9)');
      final sending = EarningLine.tryParse(_line('s', 1, 'sending', extra: {'payoutId': 'p1'}))!;
      expect(sending.isSending, isTrue);
      expect(sending.payoutId, 'p1');
      final paid = EarningLine.tryParse(_line('p', 1, 'paid', extra: {'payoutId': 'p1', 'paidRef': 'R1', 'payoutNote': ' retry '}))!;
      expect(paid.isPaidByMobileMoney, isTrue);
      expect(paid.payoutNote, 'retry');
      final old = EarningLine.tryParse(_line('o', 1, 'paid'))!;
      expect([old.adjustsId, old.payoutId, old.isPaidByMobileMoney, old.isAdjustment], [null, null, false, false]);
      expect(EarningLine.tryParse(_line('z', 1, 'pending', parcels: 0))!.parcels, 1);
    });

    test('to be paid includes what is being sent', () {
      final t = EarningsTotals.parse({'pendingUsd': 1, 'approvedUsd': 2, 'sendingUsd': 4, 'paidUsd': 8});
      expect(t.sendingUsd, 4);
      expect(t.unpaidUsd, 7);
      expect(EarningsTotals.parse({'pendingUsd': 1}).unpaidUsd, 1);
    });

    test('the dispute reason is put in French; another reason passes through', () {
      const fr = Strings('fr'), en = Strings('en');
      expect(fr.earnAdjustReason('Delivery not received (dispute D-9)'), 'Livraison non reçue (litige D-9)');
      expect(en.earnAdjustReason('Delivery not received (dispute D-9)'), 'Delivery not received (dispute D-9)');
      expect(fr.earnAdjustReason('Something else'), 'Something else');
      expect(fr.earnSignedParcels(-1), '−1 colis');
      expect(en.earnSignedParcels(-3), '−3 parcels');
    });
  });

  group('screens', () {
    Future<void> pump(WidgetTester tester, String lang, Widget home) async {
      await Strings.setLang(lang, persist: false);
      tester.view.physicalSize = const Size(402 * 3, 2600 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MaterialApp(
        locale: Locale(lang),
        supportedLocales: const [Locale('en'), Locale('fr')],
        localizationsDelegates: const [GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
        theme: AppTheme.light(),
        home: home,
      ));
      await tester.pump(const Duration(milliseconds: 400));
    }

    testWidgets('earnings lines: Sending…, Paid by mobile money with its reference, Adjustment with a French reason', (tester) async {
      RiderStore.instance.incentivesEnabled = true;
      answer = (e, b) async => e == 'rider:earnings'
          ? {
              'enabled': true, 'today': _totals(sending: 2), 'week': _totals(sending: 2), 'periodTotals': _totals(), 'nextCursor': null,
              'lines': [
                _line('1', 1, 'sending', extra: {'payoutId': 'p1'}),
                _line('2', 0.5, 'paid', extra: {'payoutId': 'p1', 'paidRef': 'MP-1'}),
                _line('3', 0.5, 'paid', extra: {'paidRef': 'HAND-1'}),
                _line('4', -1.5, 'pending', parcels: -3, extra: {'adjustsId': '2', 'adjustReason': 'Delivery not received (dispute D-9)'}),
              ],
            }
          : {'items': [], 'nextCursor': null};
      await pump(tester, 'en', const Scaffold(body: WorkScreen()));
      expect(find.text('Sending…'), findsOneWidget);
      expect(find.text('Paid by mobile money · ref. MP-1'), findsOneWidget);
      expect(find.text('Paid · ref. HAND-1'), findsOneWidget);
      expect(find.text('Adjustment · Delivery not received (dispute D-9)'), findsOneWidget);
      expect(find.text('−3 parcels'), findsNothing); // shown after the basis
      expect(find.text('Delivery · −3 parcels'), findsOneWidget);
      expect(find.text(const Strings('en').usd(-1.5)), findsOneWidget);
      expect(tester.takeException(), isNull);
      await pump(tester, 'fr', const Scaffold(body: WorkScreen()));
      expect(find.text('Envoi en cours…'), findsOneWidget);
      expect(find.text('Payé par mobile money · réf. MP-1'), findsOneWidget);
      expect(find.text('Ajustement · Livraison non reçue (litige D-9)'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('the payout screen: validates, shows the error and a snackbar, saves, and closes', (tester) async {
      answer = (e, b) async => e == 'rider:payoutAccount:set' ? _account(phone: '+243812345678', op: 'VODACOM_MPESA_COD') : _account();
      await PayoutAccountStore.instance.load();
      await pump(tester, 'en', const PayoutNumberScreen());
      expect(find.text('Detected automatically when possible'), findsNothing);
      await tester.enterText(find.byKey(const ValueKey('payout-phone')), '123');
      await tester.tap(find.byKey(const ValueKey('payout-save')));
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.text('Enter a valid DRC mobile number, like +243 81 234 5678.'), findsNWidgets(2)); // field + snackbar
      expect(calls.where((c) => c.$1 == 'rider:payoutAccount:set'), isEmpty);
      await tester.enterText(find.byKey(const ValueKey('payout-phone')), '0812345678');
      await tester.pump();
      await tester.tap(find.byKey(const ValueKey('payout-save')));
      await tester.pump(const Duration(milliseconds: 400));
      expect(calls.last.$1, 'rider:payoutAccount:set');
      expect(calls.last.$2, {'phone': '+243812345678', 'operator': 'VODACOM_MPESA_COD'});
    });

    testWidgets('the profile row shows Not set, then the masked/formatted number and the network', (tester) async {
      RiderStore.instance.status = ConnStatus.connected; // the row reads once the socket is ready
      await pump(tester, 'en', Scaffold(body: ProfileScreen(locale: const Locale('en'), onLocaleChanged: (_) {})));
      expect(find.text('Payout number'), findsOneWidget);
      expect(find.text('Not set'), findsOneWidget);
      answer = (e, b) async => _account(phone: '+243812345678', op: 'VODACOM_MPESA_COD');
      await PayoutAccountStore.instance.load();
      await tester.pump(const Duration(milliseconds: 400));
      expect(calls.where((c) => c.$1 == 'rider:payoutAccount:get'), hasLength(2));
      expect(find.text('+243 81 234 5678'), findsOneWidget);
      expect(find.text('Vodacom M-Pesa'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });
}
