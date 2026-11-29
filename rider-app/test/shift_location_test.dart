// Background position while on shift: when the one location stream starts and stops, that a delivery on the road and the shift
// share it (never two subscriptions), the 30 m filter, the one-send-per-30-s throttle and the quiet failure of rider:position.
import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:somba_rider/services/location_reporter.dart';
import 'package:somba_rider/services/models.dart';
import 'package:somba_rider/services/rider_store.dart';
import 'package:somba_rider/services/shift_store.dart';

import 'task_fixtures.dart';

Position _pos(double lat, double lng) => Position(latitude: lat, longitude: lng, timestamp: DateTime.now(), accuracy: 5, altitude: 0, altitudeAccuracy: 0, heading: 0, headingAccuracy: 0, speed: 0, speedAccuracy: 0);

/// A fake sensor: counts the subscriptions it opens and lets the test push fixes.
class _Rig {
  _Rig(LocationAccess access) {
    reporter = FakeLocationReporter(access, source: _source, currentFix: () async => _pos(-4.3, 15.3));
  }
  late final FakeLocationReporter reporter;
  final settings = <LocationSettings>[];
  var opened = 0;
  var open = 0;
  StreamController<Position>? ctl;

  Stream<Position> _source(LocationSettings s) {
    settings.add(s);
    opened++;
    final c = StreamController<Position>(
      onListen: () => open++,
      onCancel: () => open--,
    );
    ctl = c;
    return c.stream;
  }

  void push(Position p) => ctl!.add(p);
}

const _notice = TrackingNotice(title: 'On shift', text: 'sharing', channel: 'c');

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  Map<String, dynamic> sum(String status) => {'status': status, 'current': null, 'lastShift': null, 'minutesLast7Days': 0, 'shifts': [], 'now': DateTime.now().toIso8601String()};

  late List<(String, Map<String, dynamic>?)> calls;
  late _Rig rig;

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    calls = [];
    rig = _Rig(LocationAccess.granted);
    final store = RiderStore.instance;
    store.user = BackendUser(id: 'r', email: 'rider@somba.app', name: 'Jean', role: 'rider');
    store.status = ConnStatus.connected;
    store.location = rig.reporter;
    store.transport = (e, b) async {
      calls.add((e, b));
      return {'recorded': true};
    };
  });

  tearDown(() {
    final store = RiderStore.instance;
    store.location.stopShift();
    unawaited(store.location.stop());
    store.transport = null;
    store.user = null;
    store.status = ConnStatus.disconnected;
    store.myTasks.clear();
    store.location = LocationReporter();
    ShiftStore.instance.clear();
  });

  Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 20));

  test('starts on clock-in, stops on a break, on clock-out and at sign-out; a break ends and it starts again', () async {
    final store = RiderStore.instance;
    ShiftStore.instance.applyPush(sum('on'));
    await settle();
    expect(rig.reporter.shiftRunning, isTrue);
    ShiftStore.instance.applyPush(sum('break'));
    expect(rig.reporter.shiftRunning, isFalse);
    expect(rig.reporter.streaming, isFalse, reason: 'nothing needs the sensor: the stream (and the Android notification) is gone');
    ShiftStore.instance.applyPush(sum('on'));
    await settle();
    expect(rig.reporter.shiftRunning, isTrue);
    ShiftStore.instance.applyPush(sum('off'));
    expect(rig.reporter.streaming, isFalse);
    ShiftStore.instance.applyPush(sum('on'));
    await settle();
    expect(rig.reporter.streaming, isTrue);
    await store.logout();
    expect(rig.reporter.streaming, isFalse);
  });

  test('does not start without the permission (never prompts) and does not start while disconnected', () async {
    rig.reporter.access = LocationAccess.denied;
    ShiftStore.instance.applyPush(sum('on'));
    await settle();
    expect(rig.reporter.streaming, isFalse);
    expect(rig.reporter.prompts, 0);
    rig.reporter.access = LocationAccess.granted;
    RiderStore.instance.status = ConnStatus.disconnected;
    RiderStore.instance.syncBeacon();
    await settle();
    expect(rig.reporter.streaming, isFalse);
  });

  test('one location source: a delivery on the road and the shift share ONE subscription, which is replaced, never doubled', () async {
    final store = RiderStore.instance;
    ShiftStore.instance.applyPush(sum('on'));
    await settle();
    expect(rig.open, 1);
    expect(rig.settings.last.distanceFilter, kShiftDistanceFilter);
    // A delivery goes on the road: the task's stream takes over (tight filter); the shift reports step aside.
    store.myTasks.add(DeliveryTaskDto.fromJson({'id': 't', 'orderId': 'o', 'orderReference': 'KOM-1', 'kind': 'delivery', 'status': 'in_transit'}));
    store.syncLocationNow();
    await settle();
    expect(rig.reporter.running, isTrue);
    expect(rig.reporter.shiftRunning, isFalse);
    expect(rig.open, 1, reason: 'the old subscription was cancelled when the new one opened');
    expect(rig.settings.last.distanceFilter, kRideDistanceFilter);
    // Delivered: the one stream goes back to the shift filter and shift reports resume.
    store.myTasks.clear();
    store.syncLocationNow();
    await settle();
    await settle();
    expect(rig.reporter.running, isFalse);
    expect(rig.reporter.shiftRunning, isTrue);
    expect(rig.open, 1);
    expect(rig.opened, 3);
    expect(rig.settings.last.distanceFilter, kShiftDistanceFilter);
  });

  test('at most one rider:position per 30 seconds, whatever the sensor delivers', () async {
    ShiftStore.instance.applyPush(sum('on'));
    await settle();
    final before = calls.where((c) => c.$1 == 'rider:position').length;
    for (var i = 0; i < 5; i++) {
      rig.push(_pos(-4.3 + i * 0.001, 15.3));
      await settle();
    }
    final sent = calls.where((c) => c.$1 == 'rider:position').length - before;
    expect(sent, lessThanOrEqualTo(1), reason: 'the first fix after the start already went out; the rest wait for 30 s');
  });

  test('a refused rider:position (off_shift, throttled) is swallowed and the stream keeps going', () async {
    final store = RiderStore.instance;
    store.transport = (e, b) async => throw StateError('off_shift');
    await store.sendPosition(-4.3, 15.3);
    ShiftStore.instance.applyPush(sum('on'));
    await settle();
    expect(rig.reporter.shiftRunning, isTrue);
  });

  test('the shift notification and the stream settings: Android foreground service, iOS background updates, 30 m', () {
    final android = trackingSettings(_notice, platform: TargetPlatform.android, web: false, distanceFilter: kShiftDistanceFilter) as AndroidSettings;
    expect(android.distanceFilter, 30);
    expect(android.foregroundNotificationConfig?.notificationTitle, 'On shift');
    expect(android.foregroundNotificationConfig?.setOngoing, isTrue);
    final ios = trackingSettings(_notice, platform: TargetPlatform.iOS, web: false, distanceFilter: kShiftDistanceFilter) as AppleSettings;
    expect(ios.allowBackgroundLocationUpdates, isTrue);
    expect(ios.showBackgroundLocationIndicator, isTrue);
    expect(ios.distanceFilter, 30);
  });
}
