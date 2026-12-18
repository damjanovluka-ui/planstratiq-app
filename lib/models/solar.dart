import 'dart:math' as math;

/// Položaj sunca (NOAA, točnost ~1°) za zadanu lokaciju, dan u godini i lokalno (zonsko) vrijeme.
/// Vremenska zona i ljetno računanje vremena procjenjuju se iz zemljopisne dužine (za Europu točno).
class SunPos {
  const SunPos(this.elevation, this.azimuth);

  /// Visina iznad obzora u stupnjevima (negativno = ispod obzora).
  final double elevation;

  /// Azimut u stupnjevima, od sjevera u smjeru kazaljke na satu (90 = istok, 180 = jug).
  final double azimuth;
}

int dayOfYear(DateTime d) => d.difference(DateTime(d.year, 1, 1)).inDays + 1;

DateTime dateOfDay(int doy, [int year = 2026]) => DateTime(year, 1, 1).add(Duration(days: doy - 1));

/// Zonski pomak sata (UTC + h) uključujući ljetno vrijeme (zadnja nedjelja ožujka – zadnja listopada, sjeverna polutka).
double zoneOffset(double lon, double lat, int doy) {
  final base = (lon / 15).roundToDouble();
  final dst = lat > 0 && doy >= 88 && doy <= 300 ? 1.0 : 0.0;
  return base + dst;
}

SunPos sunPosition(double lat, double lon, int doy, double hour) {
  final g = 2 * math.pi / 365 * (doy - 1 + (hour - 12) / 24);
  final eq = 229.18 *
      (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g) - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g));
  final decl = 0.006918 -
      0.399912 * math.cos(g) +
      0.070257 * math.sin(g) -
      0.006758 * math.cos(2 * g) +
      0.000907 * math.sin(2 * g) -
      0.002697 * math.cos(3 * g) +
      0.00148 * math.sin(3 * g);
  final off = eq + 4 * lon - 60 * zoneOffset(lon, lat, doy);
  final tst = hour * 60 + off;
  final ha = (tst / 4 - 180) * math.pi / 180;
  final la = lat * math.pi / 180;
  final cz = (math.sin(la) * math.sin(decl) + math.cos(la) * math.cos(decl) * math.cos(ha)).clamp(-1.0, 1.0);
  final zen = math.acos(cz);
  final az = math.atan2(math.sin(ha), math.cos(ha) * math.sin(la) - math.tan(decl) * math.cos(la)) * 180 / math.pi + 180;
  return SunPos(90 - zen * 180 / math.pi, az % 360);
}

/// Izlazak i zalazak sunca (lokalno vrijeme, sati) – null kad sunce ne izlazi/zalazi.
(double, double)? sunriseSunset(double lat, double lon, int doy) {
  double? rise, set;
  var prev = sunPosition(lat, lon, doy, 0).elevation;
  for (var m = 5; m <= 24 * 60; m += 5) {
    final h = m / 60;
    final e = sunPosition(lat, lon, doy, h).elevation;
    // obzor s lomom svjetlosti: −0,83°
    if (prev < -0.83 && e >= -0.83) rise ??= h - 5 / 60 * (e + 0.83) / (e - prev);
    if (prev >= -0.83 && e < -0.83) set = h - 5 / 60 * (e + 0.83) / (e - prev);
    prev = e;
  }
  if (rise == null || set == null) return null;
  return (rise, set);
}

String fmtClock(double h) {
  final m = (h * 60).round();
  return '${(m ~/ 60) % 24}:${(m % 60).toString().padLeft(2, '0')}';
}

const monthNames = ['siječnja', 'veljače', 'ožujka', 'travnja', 'svibnja', 'lipnja', 'srpnja', 'kolovoza', 'rujna', 'listopada', 'studenoga', 'prosinca'];

String fmtDay(int doy) {
  final d = dateOfDay(doy);
  return '${d.day}. ${monthNames[d.month - 1]}';
}
