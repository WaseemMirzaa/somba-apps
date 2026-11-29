import 'dart:async';
import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:google_maps_flutter/google_maps_flutter.dart';
import '../l10n/round_strings.dart';
import '../l10n/strings.dart';
import '../services/location_reporter.dart';
import '../services/maps_config.dart';
import '../services/models.dart';
import '../services/navigation_link.dart';
import '../services/rider_store.dart';
import '../services/round.dart';
import '../services/parcels.dart';
import '../services/route_line.dart';
import '../theme/app_theme.dart';
import '../widgets/ui.dart';

/// One open stop on the round map: where it is, what to call it and whether the rider collects or delivers there.
class RoundMarker {
  const RoundMarker({required this.id, required this.label, required this.pin, required this.pickUp});
  final String id;
  final String label;
  final LatLngPair pin;
  final bool pickUp;
}

/// What the map draws: the rider, the next stop and the line between them. The round map (all open stops) uses [stops] instead.
class RouteMapData {
  const RouteMapData({this.me, this.stop, this.line = const [], this.approximate = true, this.stops = const []});
  final LatLngPair? me;
  final LatLngPair? stop;
  final List<LatLngPair> line;

  /// Every open stop of the round (the round map only): green = to pick up, red = to deliver.
  final List<RoundMarker> stops;

  /// True when [line] is the straight fallback, not a road route.
  final bool approximate;
}

/// Replaces the Google map in tests (the real one needs the platform view).
typedef RouteMapBuilder = Widget Function(BuildContext context, RouteMapData data);

LatLng _ll(LatLngPair p) => LatLng(p.lat, p.lng);

/// The markers and the polyline for [data]. A straight fallback line is dashed so it is never mistaken for a road.
({Set<Marker> markers, Set<Polyline> lines}) buildRouteOverlay(RouteMapData data, {required String youLabel, required String stopLabel}) {
  final markers = <Marker>{
    if (data.me != null)
      Marker(markerId: const MarkerId('me'), position: _ll(data.me!), infoWindow: InfoWindow(title: youLabel), icon: BitmapDescriptor.defaultMarkerWithHue(BitmapDescriptor.hueAzure)),
    if (data.stop != null)
      Marker(markerId: const MarkerId('stop'), position: _ll(data.stop!), infoWindow: InfoWindow(title: stopLabel), icon: BitmapDescriptor.defaultMarkerWithHue(BitmapDescriptor.hueRed)),
    for (final m in data.stops)
      Marker(
        markerId: MarkerId('stop-${m.id}'),
        position: _ll(m.pin),
        infoWindow: InfoWindow(title: m.label),
        icon: BitmapDescriptor.defaultMarkerWithHue(m.pickUp ? BitmapDescriptor.hueGreen : BitmapDescriptor.hueRed),
      ),
  };
  final lines = <Polyline>{
    if (data.line.length >= 2)
      Polyline(
        polylineId: const PolylineId('route'),
        points: [for (final p in data.line) _ll(p)],
        color: AppColors.primary,
        width: 5,
        patterns: data.approximate ? [PatternItem.dash(18), PatternItem.gap(12)] : const [],
      ),
  };
  return (markers: markers, lines: lines);
}

/// The in-app route map of a task: where the rider is, the next stop (the same one Navigate leads to) and the route line.
/// Navigate stays the way to drive: it opens Google Maps (or Apple Maps on an iPhone). Without a Maps key the map is not
/// offered at all (see [MapsConfig]); with a key but without Routes API the line is straight and dashed, and says so.
class TaskRouteScreen extends StatefulWidget {
  const TaskRouteScreen({
    super.key,
    required this.task,
    this.launcher,
    this.isIPhone,
    this.googleInstalled,
    this.mapBuilder,
    this.routes,
    this.positionOnce,
  });

  final DeliveryTaskDto task;

  /// Same test seams as the Navigate button of the list.
  final Future<bool> Function(Uri uri)? launcher;
  final bool? isIPhone;
  final Future<bool> Function()? googleInstalled;

  /// Tests: draw something else than the Google map.
  final RouteMapBuilder? mapBuilder;

  /// Tests: the road route service.
  final RouteService? routes;

  /// Tests: where the rider is when no position is being shared (default: one GPS read when allowed).
  final Future<LatLngPair?> Function()? positionOnce;

  @override
  State<TaskRouteScreen> createState() => _TaskRouteScreenState();
}

class _TaskRouteScreenState extends State<TaskRouteScreen> {
  final store = RiderStore.instance;
  late final RouteService _routes = widget.routes ?? RouteService();
  GoogleMapController? _map;
  LatLngPair? _me;
  RouteLine? _line;
  LatLngPair? _lastOrigin;
  DateTime _lastFetch = DateTime.fromMillisecondsSinceEpoch(0);
  bool _locating = true;

  NavTarget? get _nav => navTargetFor(widget.task);
  LatLngPair? get _stop => _nav?.pin;

  @override
  void initState() {
    super.initState();
    store.location.last.addListener(_onFix);
    unawaited(_start());
  }

  @override
  void dispose() {
    store.location.last.removeListener(_onFix);
    _map?.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    final shared = store.location.last.value;
    if (shared != null) {
      _me = (lat: shared.latitude, lng: shared.longitude);
    } else {
      _me = await (widget.positionOnce ?? _readOnce)();
    }
    if (!mounted) return;
    setState(() => _locating = false);
    await _refreshLine();
    _fit();
  }

  /// One GPS read, only when location is already allowed (this screen never raises the phone's prompt).
  Future<LatLngPair?> _readOnce() async {
    try {
      if (await store.location.checkAccess() != LocationAccess.granted) return null;
      final p = await Geolocator.getCurrentPosition(locationSettings: const LocationSettings(accuracy: LocationAccuracy.high)).timeout(const Duration(seconds: 8));
      return (lat: p.latitude, lng: p.longitude);
    } catch (_) {
      return null;
    }
  }

  /// A new fix while the position is shared: move the marker, and redraw the route when the rider has gone far enough.
  void _onFix() {
    final p = store.location.last.value;
    if (p == null || !mounted) return;
    setState(() => _me = (lat: p.latitude, lng: p.longitude));
    final from = _lastOrigin;
    if (from == null || haversineMeters(from, _me!) > 150 || DateTime.now().difference(_lastFetch) > const Duration(minutes: 2)) {
      unawaited(_refreshLine());
    }
  }

  Future<void> _refreshLine() async {
    final me = _me, stop = _stop;
    if (me == null || stop == null) return;
    _lastOrigin = me;
    _lastFetch = DateTime.now();
    final road = await _routes.fetch(me, stop);
    if (!mounted) return;
    setState(() => _line = road ?? RouteLine.straight(me, stop));
  }

  void _fit() {
    final me = _me, stop = _stop, c = _map;
    if (c == null || me == null || stop == null) return;
    final south = me.lat < stop.lat ? me.lat : stop.lat, north = me.lat > stop.lat ? me.lat : stop.lat;
    final west = me.lng < stop.lng ? me.lng : stop.lng, east = me.lng > stop.lng ? me.lng : stop.lng;
    // The map may not have a size yet on the first frame: try again once if the first fit is refused.
    c.animateCamera(CameraUpdate.newLatLngBounds(LatLngBounds(southwest: LatLng(south, west), northeast: LatLng(north, east)), 70)).catchError((_) {
      Future<void>.delayed(const Duration(milliseconds: 400), () {
        if (mounted) c.animateCamera(CameraUpdate.newLatLngBounds(LatLngBounds(southwest: LatLng(south, west), northeast: LatLng(north, east)), 70)).catchError((_) {});
      });
    });
  }

  Widget _buildMap(BuildContext context, RouteMapData data) {
    final b = widget.mapBuilder;
    if (b != null) return b(context, data);
    final s = Strings.of(context);
    final overlay = buildRouteOverlay(data, youLabel: s.routeYouMarker, stopLabel: s.routeStop);
    final center = data.stop ?? data.me ?? (lat: MapsConfig.defaultLat, lng: MapsConfig.defaultLng);
    return GoogleMap(
      key: const ValueKey('route-map'),
      initialCameraPosition: CameraPosition(target: _ll(center), zoom: 14),
      onMapCreated: (c) {
        _map = c;
        _fit();
      },
      markers: overlay.markers,
      polylines: overlay.lines,
      myLocationEnabled: false,
      myLocationButtonEnabled: false,
      mapToolbarEnabled: false,
      zoomControlsEnabled: true,
      compassEnabled: false,
    );
  }

  Future<void> _navigate(Strings s) async {
    final nav = _nav;
    if (nav == null) return;
    final opened = await openNavigation(
      pin: nav.pin,
      addressText: nav.addressText,
      launcher: widget.launcher,
      isIPhone: widget.isIPhone,
      googleInstalled: widget.googleInstalled,
    );
    if (!opened && mounted) showSnack(context, s.navFailed);
  }

  String _distance(int meters) => meters >= 1000 ? '${(meters / 1000).toStringAsFixed(1)} km' : '$meters m';

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    final nav = _nav;
    final data = RouteMapData(me: _me, stop: _stop, line: _line?.points ?? const [], approximate: _line?.approximate ?? true);
    final notes = <String>[
      if (_stop == null) s.routeNoPin,
      if (_me == null && !_locating) s.routeNoPosition,
    ];
    final line = _line;
    return Scaffold(
      appBar: backAppBar(context, widget.task.orderReference),
      body: Column(children: [
        Expanded(child: ClipRect(child: _buildMap(context, data))),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (line?.distanceMeters != null)
                Wrap(spacing: 8, runSpacing: 6, children: [
                  Pill(s.routeDistance(_distance(line!.distanceMeters!)), key: const ValueKey('route-distance'), color: AppColors.primary.withValues(alpha: 0.12), textColor: AppColors.primary),
                  if (!line.approximate && line.durationSeconds != null)
                    Pill(s.routeEta((line.durationSeconds! / 60).ceil()), key: const ValueKey('route-eta'), color: AppColors.success.withValues(alpha: 0.14), textColor: AppColors.success),
                ]),
              if (line != null && line.approximate)
                Padding(padding: const EdgeInsets.only(top: 8), child: Text(s.routeStraight, key: const ValueKey('route-straight'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.35))),
              for (final n in notes)
                Padding(padding: const EdgeInsets.only(top: 8), child: Text(n, key: ValueKey('route-note-$n'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.35))),
              if (nav != null) ...[
                const SizedBox(height: 12),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    key: const ValueKey('route-navigate'),
                    onPressed: () => _navigate(s),
                    child: ButtonLabel(switch (nav.kind) {
                      NavKind.seller => s.navigateSeller,
                      NavKind.hub => s.navigateHub,
                      NavKind.pickup => s.navigatePickup,
                      NavKind.customer => s.navigateCustomer,
                    }),
                  ),
                ),
              ],
            ]),
          ),
        ),
      ]),
    );
  }
}

/// The round map: the rider and every open stop at once (green = to pick up, red = to deliver), with the stops listed under it,
/// nearest first. Nothing is enforced: it is a picture of the round so the rider can choose their own route; Navigate on a stop
/// opens the maps app as it does everywhere else. Like the route map it is only offered with a Maps key (see [MapsConfig]).
class RoundMapScreen extends StatefulWidget {
  const RoundMapScreen({super.key, this.launcher, this.isIPhone, this.googleInstalled, this.mapBuilder, this.positionOnce});

  final Future<bool> Function(Uri uri)? launcher;
  final bool? isIPhone;
  final Future<bool> Function()? googleInstalled;

  /// Tests: draw something else than the Google map.
  final RouteMapBuilder? mapBuilder;

  /// Tests: where the rider is when no position is being shared (default: one GPS read when allowed).
  final Future<LatLngPair?> Function()? positionOnce;

  @override
  State<RoundMapScreen> createState() => _RoundMapScreenState();
}

class _RoundMapScreenState extends State<RoundMapScreen> {
  final store = RiderStore.instance;
  GoogleMapController? _map;
  LatLngPair? _me;
  bool _locating = true;
  String _fitted = '';

  @override
  void initState() {
    super.initState();
    store.location.last.addListener(_onFix);
    unawaited(_start());
  }

  @override
  void dispose() {
    store.location.last.removeListener(_onFix);
    _map?.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    final shared = store.location.last.value;
    if (shared != null) {
      _me = (lat: shared.latitude, lng: shared.longitude);
    } else {
      _me = await (widget.positionOnce ?? readDeviceFixOnce)();
    }
    if (!mounted) return;
    setState(() => _locating = false);
    _fit(force: true);
  }

  void _onFix() {
    final p = store.location.last.value;
    if (p == null || !mounted) return;
    setState(() => _me = (lat: p.latitude, lng: p.longitude));
  }

  List<RoundStop> _stops() => roundStops(groupStops(store.active), from: _me, nearestFirst: true);

  /// Fit the camera to the rider and every stop (again only when the set of stops changed: the rider moving does not pull the map).
  void _fit({bool force = false}) {
    final c = _map;
    if (c == null) return;
    final me = _me;
    final pts = <LatLngPair>[if (me != null) me, for (final s in _stops()) if (s.pin != null) s.pin!];
    // Only the stops decide whether the camera moves again: the rider walking about does not pull the map.
    final key = [for (final s in _stops()) if (s.pin != null) '${s.pin!.lat},${s.pin!.lng}'].join('|');
    if (!force && key == _fitted) return;
    _fitted = key;
    if (pts.length < 2) {
      if (pts.length == 1) c.animateCamera(CameraUpdate.newLatLngZoom(_ll(pts.first), 14)).catchError((_) {});
      return;
    }
    var south = pts.first.lat, north = pts.first.lat, west = pts.first.lng, east = pts.first.lng;
    for (final p in pts) {
      if (p.lat < south) south = p.lat;
      if (p.lat > north) north = p.lat;
      if (p.lng < west) west = p.lng;
      if (p.lng > east) east = p.lng;
    }
    final bounds = LatLngBounds(southwest: LatLng(south, west), northeast: LatLng(north, east));
    c.animateCamera(CameraUpdate.newLatLngBounds(bounds, 70)).catchError((_) {
      Future<void>.delayed(const Duration(milliseconds: 400), () {
        if (mounted) c.animateCamera(CameraUpdate.newLatLngBounds(bounds, 70)).catchError((_) {});
      });
    });
  }

  Widget _buildMap(BuildContext context, RouteMapData data, Strings s) {
    final b = widget.mapBuilder;
    if (b != null) return b(context, data);
    final overlay = buildRouteOverlay(data, youLabel: s.roundYou, stopLabel: s.routeStop);
    final first = data.stops.isNotEmpty ? data.stops.first.pin : data.me ?? (lat: MapsConfig.defaultLat, lng: MapsConfig.defaultLng);
    return GoogleMap(
      key: const ValueKey('round-map'),
      initialCameraPosition: CameraPosition(target: _ll(first), zoom: 13),
      onMapCreated: (c) {
        _map = c;
        _fit(force: true);
      },
      markers: overlay.markers,
      myLocationEnabled: false,
      myLocationButtonEnabled: false,
      mapToolbarEnabled: false,
      zoomControlsEnabled: true,
      compassEnabled: false,
    );
  }

  Future<void> _navigate(Strings s, RoundStop stop) async {
    final nav = navTargetFor(stop.stop.first);
    if (nav == null) return;
    final opened = await openNavigation(pin: nav.pin, addressText: nav.addressText, launcher: widget.launcher, isIPhone: widget.isIPhone, googleInstalled: widget.googleInstalled);
    if (!opened && mounted) showSnack(context, s.navFailed);
  }

  @override
  Widget build(BuildContext context) {
    final s = Strings.of(context);
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final stops = _stops();
        final markers = [
          for (final st in stops)
            if (st.pin != null) RoundMarker(id: st.id, label: '${st.stop.references.join(' · ')} — ${st.group == RoundGroup.pickUp ? s.roundStopPickUp : s.roundStopDeliver}', pin: st.pin!, pickUp: st.group == RoundGroup.pickUp),
        ];
        final noPin = stops.where((x) => x.pin == null).length;
        final bag = store.bag;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _fit();
        });
        return Scaffold(
          appBar: backAppBar(context, s.roundMapTitle),
          body: Column(children: [
            Expanded(child: ClipRect(child: _buildMap(context, RouteMapData(me: _me, stops: markers), s))),
            SafeArea(
              top: false,
              child: ConstrainedBox(
                constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.38),
                child: ListView(
                  shrinkWrap: true,
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
                  children: [
                    Wrap(spacing: 8, runSpacing: 6, children: [
                      if (bag.capacity != null)
                        Pill(s.roundBag(bag.load, bag.capacity!), key: const ValueKey('round-bag'), color: (bagIsFull(bag.load, bag.capacity) ? AppColors.danger : AppColors.primary).withValues(alpha: 0.12), textColor: bagIsFull(bag.load, bag.capacity) ? AppColors.danger : AppColors.primary),
                      Pill(s.roundToPickUp, color: AppColors.success.withValues(alpha: 0.14), textColor: AppColors.success),
                      Pill(s.roundToDeliver, color: AppColors.danger.withValues(alpha: 0.12), textColor: AppColors.danger),
                    ]),
                    Padding(padding: const EdgeInsets.only(top: 8), child: Text(s.roundFreeRoute, style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.35))),
                    if (stops.isEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text(s.roundNoStops, key: const ValueKey('round-empty'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5))),
                    if (noPin > 0) Padding(padding: const EdgeInsets.only(top: 8), child: Text(s.roundNoPin(noPin), key: const ValueKey('round-no-pin'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.35))),
                    if (_me == null && !_locating) Padding(padding: const EdgeInsets.only(top: 8), child: Text(s.routeNoPosition, key: const ValueKey('round-no-position'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5, height: 1.35))),
                    for (final st in stops)
                      ListTile(
                        key: ValueKey('round-stop-${st.id}'),
                        contentPadding: EdgeInsets.zero,
                        dense: true,
                        leading: Icon(Icons.circle, size: 14, color: st.group == RoundGroup.pickUp ? AppColors.success : AppColors.danger),
                        title: Text(st.stop.references.join(' · '), style: const TextStyle(fontWeight: FontWeight.w700)),
                        subtitle: Text(st.group == RoundGroup.pickUp ? s.roundStopPickUp : s.roundStopDeliver),
                        trailing: st.meters != null ? Text(s.roundAway(distanceLabel(st.meters!)), style: const TextStyle(color: AppColors.muted, fontSize: 12.5)) : null,
                        onTap: () => unawaited(_navigate(s, st)),
                      ),
                  ],
                ),
              ),
            ),
          ]),
        );
      },
    );
  }
}

/// One GPS read, only when location is already allowed (the round map and the nearest-first sort never raise the phone's prompt).
/// Null when it is not allowed, or the phone cannot say.
Future<LatLngPair?> readDeviceFixOnce() async {
  try {
    if (await RiderStore.instance.location.checkAccess() != LocationAccess.granted) return null;
    final p = await Geolocator.getCurrentPosition(locationSettings: const LocationSettings(accuracy: LocationAccuracy.high)).timeout(const Duration(seconds: 8));
    return (lat: p.latitude, lng: p.longitude);
  } catch (_) {
    return null;
  }
}
