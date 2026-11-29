import 'models.dart';
import 'navigation_link.dart';
import 'parcels.dart';
import 'route_line.dart';

/// The rider's round (R6 / T3): the open stops grouped into what to pick up and what to deliver, an optional "nearest first" sort
/// from where the phone is, and the bag. Pure: nothing here enforces an order. The rider chooses any route; the warehouse decides
/// what is assigned. The sort is a convenience on this phone only.

/// What the rider does at a stop: collect from a seller or a customer (a leg not collected yet that starts there), or deliver.
enum RoundGroup { pickUp, deliver }

/// A leg not yet collected that starts at a seller or at a customer is "to pick up"; everything else (a delivery, a parcel on the way
/// to a warehouse, a return to a seller) is "to deliver".
RoundGroup roundGroupOf(DeliveryTaskDto t) =>
    t.status == 'assigned' && const {LegKind.pickup, LegKind.returnPickup, LegKind.express}.contains(t.kind) ? RoundGroup.pickUp : RoundGroup.deliver;

/// One open stop of the round, with where it is and how far from the rider (null when unknown).
class RoundStop {
  const RoundStop({required this.stop, required this.group, this.pin, this.meters});
  final LegStop stop;
  final RoundGroup group;
  final LatLngPair? pin;
  final double? meters;

  String get id => stop.id;
}

/// [stops] as round stops, in their order. With [nearestFirst] and a position ([from]), each group is sorted by distance to the
/// rider (stops with no pin last, ties keep their order); without a position the order is untouched.
List<RoundStop> roundStops(Iterable<LegStop> stops, {LatLngPair? from, bool nearestFirst = false}) {
  final out = <RoundStop>[];
  for (final s in stops) {
    final pin = navTargetFor(s.first)?.pin;
    out.add(RoundStop(stop: s, group: roundGroupOf(s.first), pin: pin, meters: from != null && pin != null ? haversineMeters(from, pin) : null));
  }
  if (!nearestFirst || from == null) return out;
  final index = {for (var i = 0; i < out.length; i++) out[i].id: i};
  int byDistance(RoundStop a, RoundStop b) {
    final c = (a.meters ?? double.infinity).compareTo(b.meters ?? double.infinity);
    return c != 0 ? c : index[a.id]!.compareTo(index[b.id]!);
  }

  out.sort(byDistance);
  return out;
}

/// The stops of one group, in list order.
List<RoundStop> inGroup(List<RoundStop> all, RoundGroup g) => [for (final s in all) if (s.group == g) s];

/// Boxes in the bag: the distinct box labels over the open legs (the orders of one box set each have a leg but share the boxes, so
/// a label counts once) plus 1 for every open leg that carries no label. Same rule as the server's `bagLoad`.
int bagLoad(Iterable<DeliveryTaskDto> tasks) {
  final codes = <String>{};
  var unlabelled = 0;
  for (final t in tasks) {
    if (!t.isActive) continue;
    if (t.parcels.isEmpty) {
      unlabelled++;
    } else {
      for (final p in t.parcels) {
        codes.add(p.code);
      }
    }
  }
  return codes.length + unlabelled;
}

/// At or over capacity (a capacity of 0 or less is "unknown": never full).
bool bagIsFull(int load, int? capacity) => capacity != null && capacity > 0 && load >= capacity;

/// "350 m" / "1.2 km".
String distanceLabel(double meters) => meters >= 1000 ? '${(meters / 1000).toStringAsFixed(1)} km' : '${meters.round()} m';
