import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

enum LocationAccess { granted, denied, deniedForever, serviceOff }

/// Text of the Android foreground-service notification shown while the position
/// is shared in the background (already in the rider's language).
class TrackingNotice {
  final String title;
  final String text;
  final String channel;
  const TrackingNotice({required this.title, required this.text, required this.channel});
}

/// Metres the phone must move before a fix is delivered: tight while a delivery is on the road, looser on shift only.
const kRideDistanceFilter = 10;
const kShiftDistanceFilter = 30;

/// At most one `rider:position` per this long, whatever the sensor delivers.
const kShiftSendEvery = Duration(seconds: 30);

/// Where fixes come from (tests swap in a fake so no sensor is touched).
typedef PositionSource = Stream<Position> Function(LocationSettings settings);

/// The settings that keep the position stream alive when the screen is off or
/// the app is in the background:
///  * Android: a foreground service of type `location` with an ongoing
///    notification (geolocator's [ForegroundNotificationConfig]);
///  * iOS: `allowBackgroundLocationUpdates` (needs the `location` background
///    mode in Info.plist) with the blue "location in use" indicator;
///  * anything else (web, desktop, tests): a plain foreground stream.
LocationSettings trackingSettings(TrackingNotice notice, {TargetPlatform? platform, bool web = kIsWeb, int distanceFilter = kRideDistanceFilter}) {
  if (web) return LocationSettings(accuracy: LocationAccuracy.high, distanceFilter: distanceFilter);
  switch (platform ?? defaultTargetPlatform) {
    case TargetPlatform.android:
      return AndroidSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: distanceFilter,
        intervalDuration: const Duration(seconds: 5),
        foregroundNotificationConfig: ForegroundNotificationConfig(
          notificationTitle: notice.title,
          notificationText: notice.text,
          notificationChannelName: notice.channel,
          enableWakeLock: true,
          setOngoing: true,
        ),
      );
    case TargetPlatform.iOS:
    case TargetPlatform.macOS:
      return AppleSettings(
        accuracy: LocationAccuracy.high,
        distanceFilter: distanceFilter,
        activityType: ActivityType.automotiveNavigation,
        pauseLocationUpdatesAutomatically: false,
        showBackgroundLocationIndicator: true,
        allowBackgroundLocationUpdates: true,
      );
    default:
      return LocationSettings(accuracy: LocationAccuracy.high, distanceFilter: distanceFilter);
  }
}

/// The rider's REAL position, from ONE location stream shared by two consumers, also with the screen off:
///  * the delivery on the road (`delivery:location`, the customer sees it live), started when the rider sets off;
///  * the shift (`rider:position`, the warehouse sees who is near what): on while the rider is clocked in and not on a break.
/// The stream lives while either consumer wants it and is cancelled when none does. Never two subscriptions at once: when the
/// distance filter has to change (10 m on the road, 30 m on shift only) the one subscription is replaced.
class LocationReporter {
  LocationReporter({PositionSource? source, Future<Position?> Function()? currentFix})
      : _source = source ?? ((settings) => Geolocator.getPositionStream(locationSettings: settings)),
        _currentFix = currentFix ?? _defaultCurrentFix;

  final PositionSource _source;
  final Future<Position?> Function() _currentFix;

  static Future<Position?> _defaultCurrentFix() async {
    try {
      return await Geolocator.getCurrentPosition(locationSettings: const LocationSettings(accuracy: LocationAccuracy.high)).timeout(const Duration(seconds: 8));
    } catch (_) {
      return null;
    }
  }

  StreamSubscription<Position>? _sub;
  int? _subFilter;
  TrackingNotice? _subNotice;
  TrackingNotice? _taskNotice;
  TrackingNotice? _shiftNotice;

  // The delivery consumer.
  String? _taskId;
  Future<void> Function(double lat, double lng)? _taskSend;
  DateTime _lastSent = DateTime.fromMillisecondsSinceEpoch(0);

  // The shift consumer.
  Future<void> Function(double lat, double lng)? _shiftSend;
  DateTime _lastShiftSent = DateTime.fromMillisecondsSinceEpoch(0);
  Timer? _heartbeat;
  Position? _lastFix;
  bool _shiftSending = false;

  /// Where the rider currently is (last fix), for the UI.
  final ValueNotifier<Position?> last = ValueNotifier(null);

  /// A delivery is being followed.
  bool get running => _sub != null && _taskId != null;

  /// The shift position is being reported.
  bool get shiftRunning => _sub != null && _shiftSend != null;

  /// There is a live location subscription (for either consumer). Never more than one.
  bool get streaming => _sub != null;

  String? get taskId => _taskId;

  /// False once the rider declined the explanation screen: the system prompt is then not raised again by [start]; the
  /// card says location is off and offers "Open settings" instead. Set back to true at sign-out.
  bool promptsAllowed = true;

  /// Where the permission stands, WITHOUT asking (no system prompt).
  Future<LocationAccess> checkAccess() async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) return LocationAccess.serviceOff;
      return _access(await Geolocator.checkPermission());
    } catch (_) {
      // No location plugin on this platform (tests, unsupported desktop): treat as off.
      return LocationAccess.serviceOff;
    }
  }

  /// Where the permission stands after asking once if it can still be asked (the system prompt).
  Future<LocationAccess> ensureAccess() async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) return LocationAccess.serviceOff;
      var p = await Geolocator.checkPermission();
      if (p == LocationPermission.denied) p = await Geolocator.requestPermission();
      return _access(p);
    } catch (_) {
      return LocationAccess.serviceOff;
    }
  }

  /// "While using the app" is enough on both platforms: the Android foreground service and the iOS background-location
  /// mode both keep a stream that was started in the foreground alive with the screen off. `ACCESS_BACKGROUND_LOCATION` /
  /// "Always" is never requested (see rider-app/docs/BACKGROUND-LOCATION.md).
  static LocationAccess _access(LocationPermission p) => switch (p) {
        LocationPermission.deniedForever => LocationAccess.deniedForever,
        LocationPermission.denied || LocationPermission.unableToDetermine => LocationAccess.denied,
        _ => LocationAccess.granted,
      };

  int get _wantedFilter => _taskId != null ? kRideDistanceFilter : kShiftDistanceFilter;

  /// Keep exactly one subscription, with the filter the current consumers need.
  void _ensureStream() {
    final notice = _taskId != null ? _taskNotice : _shiftNotice;
    if (notice == null || (_taskId == null && _shiftSend == null)) {
      _cancelStream();
      return;
    }
    if (_sub != null && _subFilter == _wantedFilter && _subNotice == notice) return;
    _sub?.cancel();
    _subFilter = _wantedFilter;
    _subNotice = notice;
    _sub = _source(trackingSettings(notice, distanceFilter: _subFilter!)).listen(_onFix, onError: (_) {});
  }

  void _cancelStream() {
    _sub?.cancel();
    _sub = null;
    _subFilter = null;
    _subNotice = null;
    _heartbeat?.cancel();
    _heartbeat = null;
  }

  void _onFix(Position pos) {
    last.value = pos;
    _lastFix = pos;
    final now = DateTime.now();
    final taskSend = _taskSend;
    if (taskSend != null && now.difference(_lastSent) >= const Duration(seconds: 4)) {
      _lastSent = now;
      unawaited(taskSend(pos.latitude, pos.longitude).catchError((_) {}));
    }
    _sendShift(pos, now);
  }

  /// One `rider:position` at most every [kShiftSendEvery]; quiet on any failure (the server answers `off_shift` or throttles).
  void _sendShift(Position pos, DateTime now) {
    final send = _shiftSend;
    if (send == null || _shiftSending || now.difference(_lastShiftSent) < kShiftSendEvery) return;
    _shiftSending = true;
    _lastShiftSent = now;
    unawaited(send(pos.latitude, pos.longitude).catchError((_) {}).whenComplete(() => _shiftSending = false));
  }

  /// Start reporting for [taskId]. [send] pushes one fix to the server. Fixes are
  /// throttled to one every 4 s and only when the rider moved at least 10 m.
  Future<LocationAccess> start(String taskId, Future<void> Function(double lat, double lng) send, {required TrackingNotice notice}) async {
    final access = promptsAllowed ? await ensureAccess() : await checkAccess();
    if (access != LocationAccess.granted) return access;
    if (_taskId == taskId && _sub != null) return access;
    _taskId = taskId;
    _taskSend = send;
    _taskNotice = notice;
    _lastSent = DateTime.fromMillisecondsSinceEpoch(0);
    _ensureStream();
    // Send an immediate first fix so the customer sees the rider straight away.
    final pos = await _currentFix();
    if (pos != null && _taskId == taskId) {
      last.value = pos;
      _lastFix = pos;
      _lastSent = DateTime.now();
      unawaited(send(pos.latitude, pos.longitude).catchError((_) {}));
    }
    return access;
  }

  /// Start (or keep) reporting the position of a rider who is on shift, with the screen off too. Never asks for a permission:
  /// it starts only when the rider already allowed location ([checkAccess]); returns where the permission stands.
  Future<LocationAccess> startShift(Future<void> Function(double lat, double lng) send, {required TrackingNotice notice}) async {
    final access = await checkAccess();
    if (access != LocationAccess.granted) return access;
    if (_shiftSend != null && _sub != null) {
      _shiftSend = send;
      return access;
    }
    _shiftSend = send;
    _shiftNotice = notice;
    _lastShiftSent = DateTime.fromMillisecondsSinceEpoch(0);
    _ensureStream();
    // A rider who stands still (or whose fix was held back by the 30 s limit) gets no new event from the phone: the last fix is
    // repeated as soon as 30 s have passed, so the desk still sees them. The 5 s tick only checks the clock.
    _heartbeat?.cancel();
    _heartbeat = Timer.periodic(const Duration(seconds: 5), (_) {
      final fix = _lastFix;
      if (fix != null) _sendShift(fix, DateTime.now());
    });
    final pos = await _currentFix();
    if (pos != null && _shiftSend != null) {
      last.value = pos;
      _lastFix = pos;
      _sendShift(pos, DateTime.now());
    }
    return access;
  }

  /// Clock-out, break, sign-out, or a delivery taking over: the shift reports stop. The stream stays only if a delivery needs it.
  void stopShift() {
    _shiftSend = null;
    _heartbeat?.cancel();
    _heartbeat = null;
    _ensureStream();
  }

  /// Opens the system page where the rider can fix the problem. Returns false
  /// when the platform has no such page (tests, desktop).
  Future<bool> openSettings(LocationAccess access) async {
    try {
      return access == LocationAccess.serviceOff ? await Geolocator.openLocationSettings() : await Geolocator.openAppSettings();
    } catch (_) {
      return false;
    }
  }

  /// The delivery ended (or sign-out): the delivery follow stops. The stream stays only if the shift still needs it.
  Future<void> stop() async {
    _taskId = null;
    _taskSend = null;
    _ensureStream();
  }
}
