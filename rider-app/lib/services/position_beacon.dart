import 'dart:async';
import 'package:geolocator/geolocator.dart';
import 'location_reporter.dart';

/// Where the rider is right now, or null when the phone cannot say (tests swap in a fake).
typedef FixProvider = Future<({double lat, double lng})?> Function();

Future<({double lat, double lng})?> _currentFix() async {
  try {
    final p = await Geolocator.getCurrentPosition(locationSettings: const LocationSettings(accuracy: LocationAccuracy.medium)).timeout(const Duration(seconds: 10));
    return (lat: p.latitude, lng: p.longitude);
  } catch (_) {
    return null;
  }
}

/// Tells the server where a CLOCKED-IN rider is while no delivery is on the road (`rider:position`), so the warehouse knows who
/// is near what. It never asks for a permission of its own: it reports only when the location permission the rider already gave
/// (the explanation screen, then the phone's prompt) is in place, and stays silent otherwise. While a delivery is on the road the
/// task's own stream (`delivery:location`) carries the position and this stays off. It runs while the app is open: it does not
/// keep a background service alive. The server keeps at most one position per 15 seconds (or 30 metres), so a report every 30
/// seconds costs almost nothing.
class PositionBeacon {
  PositionBeacon({this.every = const Duration(seconds: 30), FixProvider? fix}) : _fix = fix ?? _currentFix;

  final Duration every;
  final FixProvider _fix;
  Timer? _timer;
  bool _sending = false;

  bool get running => _timer != null;

  /// Start (or keep) reporting. [access] says where the location permission stands WITHOUT asking; [send] pushes one fix.
  void start({required Future<LocationAccess> Function() access, required Future<void> Function(double lat, double lng) send}) {
    if (_timer != null) return;
    unawaited(tick(access: access, send: send));
    _timer = Timer.periodic(every, (_) => unawaited(tick(access: access, send: send)));
  }

  /// One report: nothing when the permission is not there, no fix is available or the last report is still in flight. Never throws.
  Future<void> tick({required Future<LocationAccess> Function() access, required Future<void> Function(double lat, double lng) send}) async {
    if (_sending) return;
    _sending = true;
    try {
      if (await access() != LocationAccess.granted) return;
      final fix = await _fix();
      if (fix == null) return;
      await send(fix.lat, fix.lng);
    } catch (_) {/* quiet: the next tick tries again */} finally {
      _sending = false;
    }
  }

  void stop() {
    _timer?.cancel();
    _timer = null;
  }
}
