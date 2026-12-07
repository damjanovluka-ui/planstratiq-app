import 'dart:math' as math;
import 'dart:ui' show Offset;

import 'catalog.dart';
import 'geometry.dart';
import 'plan.dart';
import 'stairs.dart';

/// Sudaranje objekata na tlocrtu: namještaj ne ulazi u zidove ni u drugi namještaj.
///
/// Objekti su orijentirani pravokutnici (OBB). Preklapanje se razrješava
/// najmanjim pomakom (SAT – teorem razdvajajuće osi).

/// Oblici balkona (podloga s ogradom, prislonjena uz vanjski zid).
const balconyShapes = {'balcony', 'balcony_rail', 'balcony_wall'};

/// Terase i nadstrešnice: prislanjaju se uz vanjsku stranu zida (kao balkon).
const terraceShapes = {'terrace', 'terrace_wood', 'terrace_tile'};
const terraceRoofShapes = {'terrace_roof', 'terrace_glass', 'pergola'};

/// Oblici na koje se smije staviti namještaj (ne sudaraju se s drugim objektima).
bool isFloorLike(String shape) => floorShapes.contains(shape);

/// Rasvjeta koja visi sa stropa – ne sudara se s namještajem na podu.
const ceilingShapes = {'chandelier', 'chandelier_ring', 'pendant', 'pendant_row', 'ceiling_light', 'light_point', 'roof_window', 'dormer', 'terrace_roof', 'terrace_glass', 'pergola'};

/// Električne instalacije na zidu (utičnice, prekidači…) i njihova visina od poda (m).
const electricWall = {'socket': 0.3, 'socket_double': 0.3, 'socket_high': 1.1, 'switch': 1.1, 'tv_socket': 0.3, 'lan_socket': 0.3};
const electricShapes = {'socket', 'socket_double', 'socket_high', 'switch', 'tv_socket', 'lan_socket', 'light_point'};

/// Svjetla koja se mogu spojiti na prekidač.
bool isSwitchable(String shape) => switchableShapes.contains(shape);
const switchableShapes = {
  'light_point', 'ceiling_light', 'chandelier', 'chandelier_ring', 'pendant', 'pendant_row', 'wall_lamp', 'lamp', 'lamp_arc', 'table_lamp', 'garden_light'
};

/// Površine na koje se može staviti stolna lampa.
const surfaceShapes = {'table', 'table_round', 'dresser', 'tv_stand', 'kitchen', 'island', 'vanity', 'shelf', 'bench'};

/// Zidna dekoracija i elementi na zidu (ogledala, slike, zavjese, gornji elementi, napa).
const wallDecorShapes = {'mirror', 'mirror_round', 'mirror_cabinet', 'wall_art', 'wall_shelf', 'curtain', 'curtain_sheer', 'wall_clock', 'wall_cabinet', 'hood'};

/// Sitni predmeti koji stoje na stolu, komodi ili radnoj ploči.
const topShapes = {'table_lamp', 'vase', 'decor_set', 'small_appliances'};

/// „Sloj” objekta: pod, strop, zid (zidna lampa na ~1,8 m) ili na površini (stolna lampa).
String collisionLayer(String shape) {
  if (ceilingShapes.contains(shape)) return 'ceiling';
  if (shape == 'wall_lamp' || shape == 'ac_indoor' || shape == 'boiler') return 'wall';
  if (electricWall.containsKey(shape)) return 'electric';
  if (wallDecorShapes.contains(shape)) return 'decor';
  if (topShapes.contains(shape)) return 'top';
  return 'floor';
}

/// Visina donjeg ruba objekta od poda etaže (m): zidni i stropni objekti ne stoje na podu.
double mountBase(String shape, double h, {double ceil = 2.6}) {
  if (ceilingShapes.contains(shape)) return math.max(0, ceil - h);
  final e = electricWall[shape];
  if (e != null) return e - 0.04;
  switch (shape) {
    case 'wall_lamp' || 'ac_indoor' || 'boiler':
      return 1.4;
    case 'water_manifold':
      return 0.35;
    case 'curtain' || 'curtain_sheer':
      return math.max(0.0, ceil - 0.06 - h);
    case 'wall_cabinet':
      return 1.45;
    case 'hood':
      return 1.55;
    case 'mirror_cabinet':
      return 1.15;
    case 'wall_shelf':
      return 1.35;
    case 'wall_clock':
      return 1.9 - h / 2;
    case 'wall_art':
      return 1.5 - h / 2;
    case 'mirror_round':
      return math.max(1.0, 1.55 - h / 2);
    case 'mirror':
      return math.max(0.95, 1.55 - h / 2);
  }
  return 0;
}

/// Visinski raspon objekta [od, do] u m od poda etaže.
(double, double) itemSpan(PlacedItem it, {double ceil = 2.6}) {
  final b = mountBase(it.shape, it.h, ceil: ceil);
  return (b, b + math.max(it.h, 0.005));
}

/// Pričvršćen na zid (provjerava se i preklapanje s prozorima i vratima u zidu).
bool isWallMounted(String shape) =>
    wallDecorShapes.contains(shape) || electricWall.containsKey(shape) || const {'wall_lamp', 'ac_indoor', 'boiler'}.contains(shape);

const _tuckable = {'chair', 'stool', 'pouf'};
const _tuckInto = {'table', 'table_round', 'island', 'kitchen', 'vanity'};

class Obb {
  Obb(this.c, this.hw, this.hd, double rot)
      : ux = Offset(math.cos(rot), math.sin(rot)),
        uz = Offset(-math.sin(rot), math.cos(rot));
  Obb.axes(this.c, this.hw, this.hd, this.ux, this.uz);

  final Offset c;
  final double hw, hd;
  final Offset ux, uz;

  double radius(Offset n) => hw * dot(ux, n).abs() + hd * dot(uz, n).abs();
}

/// Tlocrtni otisak objekta za sudaranje (krošnje i suncobrani – samo deblo/stup).
Obb? itemObb(PlacedItem it, [Offset? pos, double? rot]) {
  final p = pos ?? it.pos;
  final r = rot ?? it.rotation;
  switch (it.shape) {
    case 'tree':
    case 'umbrella':
      return Obb(p, 0.15, 0.15, r);
    case 'carport':
      return null;
    case 'lamp_arc':
      // luk prolazi iznad sjedala; sudara se samo teška baza straga
      final cs = math.cos(r), sn = math.sin(r);
      final bz = -it.d / 2 + 0.18;
      return Obb(p + Offset(-sn * bz, cs * bz), 0.19, 0.19, r);
  }
  return Obb(p, it.w / 2, it.d / 2, r);
}

Obb wallObb(Plan plan, Wall w) {
  final a = plan.nodePos(w.a), b = plan.nodePos(w.b);
  final v = b - a;
  final len = v.distance;
  final ux = len > 1e-9 ? v / len : const Offset(1, 0);
  return Obb.axes((a + b) / 2, len / 2, w.thickness / 2, ux, Offset(-ux.dy, ux.dx));
}

/// Pomak koji odmiče [a] od [b], ili null ako se ne preklapaju (dodir je dopušten).
Offset? separation(Obb a, Obb b, {double eps = 0.004}) {
  var best = double.infinity;
  Offset? mtv;
  for (final n in [a.ux, a.uz, b.ux, b.uz]) {
    final d = dot(b.c - a.c, n);
    final o = a.radius(n) + b.radius(n) - d.abs();
    if (o <= eps) return null;
    if (o < best) {
      best = o;
      mtv = n * (d > 0 ? -(o + 0.002) : (o + 0.002));
    }
  }
  return mtv;
}

bool _pairExempt(PlacedItem a, PlacedItem b, double ceil) {
  if (isFloorLike(a.shape) || isFloorLike(b.shape)) return true;
  if (a.shape == 'carport' || b.shape == 'carport') return true;
  final la = collisionLayer(a.shape), lb = collisionLayer(b.shape);
  // stropna rasvjeta i instalacije sudaraju se samo međusobno
  for (final l in const ['ceiling', 'electric']) {
    if (la == l || lb == l) return la != lb;
  }
  // stolna lampa i ukrasi smiju na stol/komodu, ali ne u kauč ili krevet
  if (la == 'top' && lb != 'top') return surfaceShapes.contains(b.shape);
  if (lb == 'top' && la != 'top') return surfaceShapes.contains(a.shape);
  // zavjese su od tkanine: smetaju samo drugim zidnim stvarima, ne namještaju
  final ca = a.shape.startsWith('curtain'), cb = b.shape.startsWith('curtain');
  if ((ca && lb == 'floor') || (cb && la == 'floor')) return true;
  if (_tuckable.contains(a.shape) && _tuckInto.contains(b.shape)) return true;
  if (_tuckable.contains(b.shape) && _tuckInto.contains(a.shape)) return true;
  // pod, zid i zidna dekoracija: sudar samo ako se preklapaju i po visini
  // (ogledalo iznad umivaonika, gornji element iznad radne ploče, slika iznad kauča – može)
  if (la != 'top') {
    final (a0, a1) = itemSpan(a, ceil: ceil);
    final (b0, b1) = itemSpan(b, ceil: ceil);
    if (a1 <= b0 + 0.01 || b1 <= a0 + 0.01) return true;
  }
  return false;
}

/// Što je zaustavilo objekt (za poruku korisniku).
enum Blocker { wall, item, opening, door, stairwell, slope }

/// Prepreka s vrstom.
class Obstacle {
  Obstacle(this.obb, this.kind, [this.name]);
  final Obb obb;
  final Blocker kind;
  final String? name;
}

/// Prepreke s kojima se objekt sudara na aktivnoj etaži.
List<Obb> obstaclesFor(Plan plan, PlacedItem it, {double? ceil}) => [for (final o in obstaclesOf(plan, it, ceil: ceil)) o.obb];

List<Obstacle> obstaclesOf(Plan plan, PlacedItem it, {double? ceil}) {
  final hc = ceil ?? plan.level.height;
  final out = <Obstacle>[];
  for (final w in plan.walls) {
    out.add(Obstacle(wallObb(plan, w), Blocker.wall));
  }
  for (final o in plan.items) {
    if (o.id == it.id || _pairExempt(it, o, hc)) continue;
    final ob = itemObb(o);
    if (ob != null) out.add(Obstacle(ob, Blocker.item, o.name));
  }
  final layer = collisionLayer(it.shape);
  // zidni predmeti ne smiju preko prozora i vrata (zavjese smiju – zato i postoje)
  if (isWallMounted(it.shape) && !it.shape.startsWith('curtain')) {
    final (z0, z1) = itemSpan(it, ceil: hc);
    for (final op in plan.openings) {
      final w = plan.wallById(op.wallId);
      if (w == null) continue;
      if (z1 <= op.sill + 0.02 || z0 >= op.sill + op.height - 0.02) continue;
      final a = plan.nodePos(w.a), b = plan.nodePos(w.b);
      final v = b - a;
      final len = v.distance;
      if (len < 1e-6) continue;
      final ux = v / len;
      out.add(Obstacle(
        Obb.axes(a + ux * (op.t * len), op.width / 2 + 0.03, w.thickness / 2 + 1.0, ux, Offset(-ux.dy, ux.dx)),
        Blocker.opening,
        op.type == OpeningType.window ? 'prozor' : 'vrata',
      ));
    }
  }
  // vrata i prolazi: s obje strane mora ostati mjesta za otvaranje krila / prolaz
  if (layer == 'floor' && !isFloorLike(it.shape) && it.h > 0.04) {
    for (final op in plan.openings) {
      if (op.type == OpeningType.window || op.sill > 0.3) continue;
      final w = plan.wallById(op.wallId);
      if (w == null) continue;
      final a = plan.nodePos(w.a), b = plan.nodePos(w.b);
      final len = (b - a).distance;
      if (len < 1e-6) continue;
      final ux = (b - a) / len, n = Offset(-ux.dy, ux.dx);
      final c = a + (b - a) * op.t;
      final swing = op.type == OpeningType.door && !const {'sliding', 'pocket', 'folding'}.contains(op.style);
      final depth = swing ? math.min(op.width, 0.9) : 0.6;
      for (final side in const [1.0, -1.0]) {
        final zc = c + n * side * (w.thickness / 2 + depth / 2);
        out.add(Obstacle(Obb.axes(zc, op.width / 2 - 0.02, depth / 2 - 0.02, ux, n), Blocker.door, 'vrata'));
      }
    }
  }
  // na katu: otvor stubišta s etaže ispod (namještaj ne može stajati iznad praznine)
  if (layer == 'floor' && !isFloorLike(it.shape) && !stairShapes.contains(it.shape)) {
    final i = plan.levels.indexOf(plan.level);
    if (i > 0) {
      final below = plan.levels[i - 1];
      for (final s in below.items) {
        if (!stairShapes.contains(s.shape)) continue;
        out.add(Obstacle(Obb(s.pos, s.w / 2 - 0.02, s.d / 2 - 0.02, s.rotation), Blocker.stairwell, 'otvor stubišta'));
      }
    }
  }
  return out;
}

/// Rezultat razrješavanja: mjesto (ili null ako nema slobodnog) i što je objekt guralo.
class Resolved {
  Resolved(this.pos, this.blockers);
  final Offset? pos;
  final Set<Blocker> blockers;
}

/// Točke otiska objekta za provjeru kosog stropa (kutovi, sredine stranica, središte).
List<Offset> _samples(Obb o) => [
      for (final kx in const [-1.0, 0.0, 1.0])
        for (final kz in const [-1.0, 0.0, 1.0]) o.c + o.ux * (o.hw * kx * 0.98) + o.uz * (o.hd * kz * 0.98)
    ];

/// Najbliže slobodno mjesto uz razloge; [ceilingAt] (potkrovlje) gura visoke objekte od niskog kosog stropa.
Resolved resolveItem(Plan plan, PlacedItem it, Offset want, {double? rot, double? Function(Offset)? ceilingAt}) {
  final obstacles = obstaclesOf(plan, it);
  final hits = <Blocker>{};
  final slopeCheck = ceilingAt != null && collisionLayer(it.shape) == 'floor' && !isFloorLike(it.shape) && !stairShapes.contains(it.shape);
  final top = itemSpan(it).$2;
  var p = want;
  for (var iter = 0; iter < 14; iter++) {
    final me = itemObb(it, p, rot);
    if (me == null) return Resolved(p, hits);
    Offset? push;
    var pushLen = 0.0;
    Blocker? by;
    for (final ob in obstacles) {
      final s = separation(me, ob.obb);
      if (s != null && s.distance > pushLen) {
        push = s;
        pushLen = s.distance;
        by = ob.kind;
      }
    }
    if (push == null && slopeCheck) {
      // najniža točka ispod kosog stropa: gurni objekt prema višem dijelu (smjer porasta visine)
      double worst = 0;
      Offset? at;
      for (final q in _samples(me)) {
        final c = ceilingAt(q);
        if (c != null && top - c > worst + 1e-4) {
          worst = top - c;
          at = q;
        }
      }
      if (at != null) {
        const e = 0.05;
        final gx = (ceilingAt(at + const Offset(e, 0)) ?? 9) - (ceilingAt(at - const Offset(e, 0)) ?? 9);
        final gy = (ceilingAt(at + const Offset(0, e)) ?? 9) - (ceilingAt(at - const Offset(0, e)) ?? 9);
        final g = Offset(gx, gy) / (2 * e);
        final gl = g.distance;
        if (gl > 0.05) {
          push = g / gl * math.min(0.5, worst / gl + 0.01);
          by = Blocker.slope;
        }
      }
    }
    if (push == null) return Resolved(p, hits);
    hits.add(by!);
    p += push;
  }
  // zapelo između dvije prepreke (npr. prozor s jedne, TV s druge strane): traži najbliže slobodno mjesto.
  // Zidni predmeti ostaju na zidu – traže samo lijevo/desno uz zid.
  final me0 = itemObb(it, want, rot)!;
  bool slopeOk(Obb o) {
    if (!slopeCheck) return true;
    for (final q in _samples(o)) {
      final c = ceilingAt(q);
      if (c != null && c < top - 1e-3) return false;
    }
    return true;
  }

  final dirs = isWallMounted(it.shape)
      ? [me0.ux, -me0.ux]
      : [for (var k = 0; k < 16; k++) Offset(math.cos(k * math.pi / 8), math.sin(k * math.pi / 8))];
  for (var d = 0.05; d <= 3.0; d += 0.05) {
    for (final dir in dirs) {
      final q = want + dir * d;
      final o = itemObb(it, q, rot)!;
      if (obstacles.every((ob) => separation(o, ob.obb) == null) && slopeOk(o)) return Resolved(q, hits);
    }
  }
  return Resolved(null, hits);
}

/// Prva pozicija blizu [want] na kojoj se objekt ni s čim ne preklapa, ili null.
Offset? resolveItemPos(Plan plan, PlacedItem it, Offset want, {double? rot, double? Function(Offset)? ceilingAt}) =>
    resolveItem(plan, it, want, rot: rot, ceilingAt: ceilingAt).pos;

/// Preklapa li se objekt na zadanom mjestu s nečim.
bool itemOverlaps(Plan plan, PlacedItem it, {Offset? pos, double? rot}) {
  final me = itemObb(it, pos, rot);
  if (me == null) return false;
  return obstaclesOf(plan, it).any((ob) => separation(me, ob.obb) != null);
}

// ---------------------------------------------------------------- udaljenosti do prepreka

/// Udaljenost uz zraku [o] + t·[d] (d jedinični) do ulaska u [b], ili null.
double? rayObb(Offset o, Offset d, Obb b) {
  final rel = o - b.c;
  final lo = Offset(dot(rel, b.ux), dot(rel, b.uz));
  final ld = Offset(dot(d, b.ux), dot(d, b.uz));
  var tmin = -double.infinity, tmax = double.infinity;
  for (final (p, v, h) in [(lo.dx, ld.dx, b.hw), (lo.dy, ld.dy, b.hd)]) {
    if (v.abs() < 1e-12) {
      if (p < -h || p > h) return null;
      continue;
    }
    var t1 = (-h - p) / v, t2 = (h - p) / v;
    if (t1 > t2) (t1, t2) = (t2, t1);
    tmin = math.max(tmin, t1);
    tmax = math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  return tmin >= 0 ? tmin : null; // počinje unutra => nije razmak
}

/// Razmak od jedne strane objekta do najbliže prepreke.
class Gap {
  Gap(this.side, this.from, this.to, this.distance);

  /// 'back' | 'front' | 'left' | 'right' (u odnosu na objekt; straga je strana uz zid)
  final String side;
  final Offset from, to;
  final double distance;
}

/// Razmaci od četiri strane objekta do zidova i drugog namještaja (do [maxDist] m).
List<Gap> itemGaps(Plan plan, PlacedItem it, {double maxDist = 6}) {
  final me = itemObb(it);
  if (me == null) return const [];
  final obstacles = <Obb>[for (final w in plan.walls) wallObb(plan, w)];
  for (final o in plan.items) {
    if (o.id == it.id || _pairExempt(it, o, plan.level.height)) continue;
    final ob = itemObb(o);
    if (ob != null) obstacles.add(ob);
  }
  final out = <Gap>[];
  for (final (side, dir, half, across) in [
    ('back', -me.uz, me.hd, me.ux),
    ('front', me.uz, me.hd, me.ux),
    ('left', -me.ux, me.hw, me.uz),
    ('right', me.ux, me.hw, me.uz),
  ]) {
    // tri zrake (sredina i blizu rubova) – najkraća vrijedi
    double? best;
    Offset? bestFrom;
    final span = (identical(across, me.ux) ? me.hw : me.hd) * 0.8;
    for (final k in [0.0, -1.0, 1.0]) {
      final from = me.c + dir * half + across * (span * k);
      for (final ob in obstacles) {
        final t = rayObb(from, dir, ob);
        if (t != null && t <= maxDist && (best == null || t < best - 1e-6)) {
          best = t;
          bestFrom = from;
        }
      }
    }
    if (best != null) out.add(Gap(side, bestFrom!, bestFrom + dir * best, best));
  }
  return out;
}
