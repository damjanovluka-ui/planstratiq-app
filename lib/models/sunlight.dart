import 'dart:convert';
import 'dart:math' as math;
import 'dart:ui';

import 'geometry.dart';
import 'plan.dart';
import 'solar.dart';

/// Osunčanost prostorije za jedan dan: sati izravnog sunca kroz prozore (bez zaklanjanja susjednim zgradama),
/// razdoblja kad sunce ulazi i strane svijeta prozora.
class RoomSun {
  RoomSun(this.room, this.hours, this.ranges, this.sides);
  final Room room;
  final double hours;
  final List<(double, double)> ranges;
  final List<String> sides;
}

const _sideNames = ['S', 'SI', 'I', 'JI', 'J', 'JZ', 'Z', 'SZ'];

String sideName(double az) => _sideNames[((az % 360 + 22.5) % 360) ~/ 45];

/// Lokacija za izračun: upisana adresa, inače središte Hrvatske (Zagreb).
(double, double) sunLocation(Site s) => s.hasLocation ? (s.lat!, s.lon!) : (45.81, 15.98);

/// Prozori i balkonska vrata na vanjskim zidovima: prostorija u koju gledaju i azimut vanjske strane.
List<(Room, double)> _exteriorWindows(Plan plan) => [for (final w in exteriorWindowGeo(plan)) (w.room, w.az)];

/// Vanjski prozor: prostorija, azimut, središte u tlocrtu, vanjska normala (tlocrt) i visine (m).
class WinGeo {
  WinGeo(this.room, this.az, this.p, this.n, this.y0, this.y1);
  final Room room;
  final double az;
  final Offset p, n;
  final double y0, y1;
}

List<WinGeo> exteriorWindowGeo(Plan plan) {
  final out = <WinGeo>[];
  final polys = {for (final r in plan.rooms) r.id: plan.roomPolygon(r)};
  Room? roomAt(Offset p) {
    for (final r in plan.rooms) {
      final poly = polys[r.id]!;
      if (poly.length >= 3 && pointInPolygon(p, poly)) return r;
    }
    return null;
  }

  for (final o in plan.openings) {
    if (o.type != OpeningType.window && o.type != OpeningType.balcony) continue;
    final w = plan.wallById(o.wallId);
    if (w == null) continue;
    final a = plan.nodePos(w.a), b = plan.nodePos(w.b);
    final d = b - a;
    final len = d.distance;
    if (len < 0.01) continue;
    final u = d / len;
    final n = Offset(-u.dy, u.dx);
    final p = a + d * o.t;
    final off = w.thickness / 2 + 0.25;
    final r1 = roomAt(p + n * off), r2 = roomAt(p - n * off);
    if ((r1 == null) == (r2 == null)) continue; // unutarnji otvor ili izvan prostorija
    final room = r1 ?? r2!;
    final out_ = r1 == null ? n : -n; // prema van
    // kut od vrha tlocrta u smjeru kazaljke, pa u stvarni azimut (sjever je zakrenut za `north`)
    final planAng = math.atan2(out_.dx, -out_.dy) * 180 / math.pi;
    final elev = plan.level.elevation;
    out.add(WinGeo(room, (planAng - plan.site.north) % 360, p, out_, elev + o.sill, elev + o.sill + o.height));
  }
  return out;
}

/// Sati izravnog sunca po prostoriji za zadani dan (korak 10 min).
List<RoomSun> roomSunlight(Plan plan, int doy) {
  final (lat, lon) = sunLocation(plan.site);
  final wins = _exteriorWindows(plan);
  final steps = <(double, SunPos)>[];
  for (var m = 0; m < 24 * 60; m += 10) {
    final h = m / 60;
    final s = sunPosition(lat, lon, doy, h);
    if (s.elevation > 4) steps.add((h, s));
  }
  final res = <RoomSun>[];
  for (final r in plan.rooms) {
    final azs = [for (final (room, az) in wins) if (room.id == r.id) az];
    if (azs.isEmpty) {
      res.add(RoomSun(r, 0, const [], const []));
      continue;
    }
    final ranges = <(double, double)>[];
    var count = 0;
    double? start;
    double last = 0;
    for (final (h, s) in steps) {
      // sunce ulazi kad je unutar ±80° od smjera prozora
      final lit = azs.any((az) {
        var diff = (s.azimuth - az).abs() % 360;
        if (diff > 180) diff = 360 - diff;
        return diff < 80;
      });
      if (lit) {
        count++;
        start ??= h;
        last = h;
      } else if (start != null) {
        ranges.add((start, last + 1 / 6));
        start = null;
      }
    }
    if (start != null) ranges.add((start, last + 1 / 6));
    final sides = <String>{for (final az in azs) sideName(az)}.toList();
    res.add(RoomSun(r, count / 6, ranges, sides));
  }
  return res;
}


/// Upit za 3D izračun sa zaklanjanjem (strehe, susjedi, drveće) – JSON za engine.sunStudy.
String sunStudyQuery(Plan plan, int doy) => jsonEncode({
      'doy': doy,
      'windows': [
        for (final w in exteriorWindowGeo(plan))
          {'room': w.room.id, 'x': w.p.dx, 'z': w.p.dy, 'nx': w.n.dx, 'nz': w.n.dy, 'y0': w.y0, 'y1': w.y1},
      ],
    });

/// Spoji rezultat 3D izračuna u osnovni (bez zaklanjanja); prostorije bez prozora ostaju na 0.
List<RoomSun> applyStudy(List<RoomSun> base, Map<String, dynamic>? study) {
  if (study == null) return base;
  return [
    for (final r in base)
      if (study[r.room.id] is List)
        RoomSun(
          r.room,
          ((study[r.room.id] as List)[0] as num).toDouble(),
          [for (final g in (study[r.room.id] as List)[1] as List) (((g as List)[0] as num).toDouble(), (g[1] as num).toDouble())],
          r.sides,
        )
      else
        r,
  ];
}
