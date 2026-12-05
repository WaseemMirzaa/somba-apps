// The Deliveries header shows the rider's shift (what the warehouse desk sees) while the socket is up, and the
// connection otherwise; an off-shift notice offers "Start shift". English and French.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:somba_rider/l10n/strings.dart';
import 'package:somba_rider/screens/deliveries_screen.dart';
import 'package:somba_rider/screens/shift_screen.dart';
import 'package:somba_rider/services/models.dart';
import 'package:somba_rider/services/rider_store.dart';
import 'package:somba_rider/services/shift_store.dart';
import 'package:somba_rider/theme/app_theme.dart';

Map<String, dynamic> _summary(String status) => {
      'status': status,
      'current': status == 'off'
          ? null
          : {'id': 'o1', 'startedAt': DateTime.now().toUtc().toIso8601String(), 'endedAt': null, 'breakMinutes': 0, 'onBreak': status == 'break', 'breakStartedAt': null, 'workedMinutes': 5, 'endReason': null},
      'lastShift': null,
      'minutesLast7Days': 0,
      'shiftsLast7Days': 0,
      'shifts': <Map<String, dynamic>>[],
      'now': DateTime.now().toUtc().toIso8601String(),
    };

void main() {
  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    for (final f in const {'Inter': 'assets/fonts/Inter.ttf', 'PlusJakartaSans': 'assets/fonts/PlusJakartaSans.ttf'}.entries) {
      await (FontLoader(f.key)..addFont(rootBundle.load(f.value))).load();
    }
  });

  var serverShift = 'off';

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await Strings.setLang('en', persist: false);
    serverShift = 'off';
    ShiftStore.instance.clear();
    final store = RiderStore.instance;
    store.user = BackendUser(id: 'r', email: 'rider@somba.app', name: 'Jean', role: 'rider');
    store.loaded = true;
    store.status = ConnStatus.connected;
    store.transport = (event, body) async {
      if (event == 'shift:mine') return _summary(serverShift);
      if (event == 'rider:tasks') return [];
      return {'ok': true};
    };
  });

  tearDown(() {
    final store = RiderStore.instance;
    store.transport = null;
    store.user = null;
    store.status = ConnStatus.disconnected;
    ShiftStore.instance.clear();
  });

  Future<void> show(WidgetTester t, {String lang = 'en'}) async {
    await Strings.setLang(lang, persist: false);
    t.view.physicalSize = const Size(390 * 3, 780 * 3);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    await t.pumpWidget(MaterialApp(
      locale: Locale(lang),
      supportedLocales: const [Locale('en'), Locale('fr')],
      localizationsDelegates: const [GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
      theme: AppTheme.light(),
      home: const DeliveriesScreen(),
    ));
    await t.pump(const Duration(milliseconds: 600));
  }

  final label = find.byKey(const ValueKey('conn-status'));
  final notice = find.byKey(const ValueKey('off-shift-notice'));

  void setShift(String status) {
    ShiftStore.instance.applyPush(_summary(status));
  }

  testWidgets('connected and off shift: "Off shift" with the notice', (t) async {
    setShift('off');
    await show(t);
    expect(tester(t, label), 'Off shift');
    expect(find.byKey(const ValueKey('shift-status-off')), findsOneWidget);
    expect(notice, findsOneWidget);
    expect(find.text("You're off shift. The warehouse can't see you or send you work until you start your shift."), findsOneWidget);
    expect(find.byKey(const ValueKey('off-shift-start')), findsOneWidget);
  });

  testWidgets('Start shift opens the shift screen', (t) async {
    setShift('off');
    await show(t);
    await t.ensureVisible(find.byKey(const ValueKey('off-shift-start')));
    await t.tap(find.byKey(const ValueKey('off-shift-start')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 600));
    expect(find.byType(ShiftScreen), findsOneWidget);
    final route = ModalRoute.of(t.element(find.byType(ShiftScreen)));
    expect(route?.settings.name, kShiftRoute);
  });

  testWidgets('connected and on shift: "On shift", no notice', (t) async {
    setShift('on');
    await show(t);
    expect(tester(t, label), 'On shift');
    expect(find.byKey(const ValueKey('shift-status-on')), findsOneWidget);
    expect(notice, findsNothing);
  });

  testWidgets('connected and on a break: "On break", no notice', (t) async {
    setShift('break');
    await show(t);
    expect(tester(t, label), 'On break');
    expect(find.byKey(const ValueKey('shift-status-break')), findsOneWidget);
    expect(notice, findsNothing);
  });

  testWidgets('disconnected: "Offline" and no notice, even when the summary says off', (t) async {
    setShift('off');
    RiderStore.instance.status = ConnStatus.disconnected;
    await show(t);
    expect(tester(t, label), 'Offline');
    expect(find.byKey(const ValueKey('shift-status-off')), findsNothing);
    expect(notice, findsNothing);
  });

  testWidgets('connected but the shift is not known yet: "Online", no notice', (t) async {
    await show(t);
    expect(ShiftStore.instance.summary, isNull);
    expect(tester(t, label), 'Online');
    expect(notice, findsNothing);
  });

  testWidgets('a shift:updated push flips the header and the notice live', (t) async {
    setShift('off');
    await show(t);
    expect(tester(t, label), 'Off shift');
    expect(notice, findsOneWidget);

    setShift('on');
    await t.pump();
    expect(tester(t, label), 'On shift');
    expect(notice, findsNothing);

    setShift('break');
    await t.pump();
    expect(tester(t, label), 'On break');
    expect(notice, findsNothing);

    setShift('off');
    await t.pump();
    expect(tester(t, label), 'Off shift');
    expect(notice, findsOneWidget);
  });

  testWidgets('French: "Hors service" and the French notice', (t) async {
    setShift('off');
    await show(t, lang: 'fr');
    expect(tester(t, label), 'Hors service');
    expect(notice, findsOneWidget);
    expect(find.text('Vous êtes hors service. L’entrepôt ne vous voit pas et ne peut pas vous confier de travail tant que vous n’avez pas commencé votre service.'), findsOneWidget);
    expect(find.text('Commencer le service'), findsOneWidget);
  });
}

String tester(WidgetTester t, Finder f) => t.widget<Text>(f).data ?? '';
