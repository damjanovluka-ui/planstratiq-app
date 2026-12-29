import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';

import '../app/theme.dart';
import '../models/plumbing.dart';
import '../models/catalog.dart';
import '../models/clearance.dart';
import '../models/collision.dart';
import '../models/geometry.dart';
import '../models/materials.dart';
import '../models/plan.dart';
import '../models/stairs.dart';
import '../models/topology.dart';
import '../state/plan_controller.dart';

/// Sve što je potrebno za crtanje tlocrta – iz uređivača ili za pregled.
class PlanPaintState {
  PlanPaintState({
    required this.plan,
    required this.scale,
    required this.pan,
    this.bgImage,
    this.selection = Selection.none,
    this.hover = Selection.none,
    this.tool = Tool.select,
    this.preview = false,
    this.printMode = false,
    this.cursor,
    this.wallStart,
    this.wallEnd,
    this.typedLength,
    this.roomStart,
    this.roomEnd,
    this.measureA,
    this.sectionA,
    this.measureB,
    this.calibA,
    this.placing,
    this.guides = const [],
    this.walker,
    this.dropGhost,
    this.site,
    this.issues = const [],
    this.ceilingAt,
    this.usableArea,
    this.dims = true,
    this.electric = false,
    this.sunHours,
  });

  /// Osunčanost: sati izravnog sunca po prostoriji (null = ne prikazuj).
  final Map<String, double>? sunHours;

  /// Elektro-nacrt: samo instalacije i svjetla (namještaj se ne crta), veze prekidač → svjetlo uvijek vidljive.
  final bool electric;

  /// Detaljne kote: unutarnje mjere prostorija, lanci otvora i oznake širina/visina otvora.
  final bool dims;

  /// Potkrovlje: svijetla visina kosog stropa u točki (null = nije potkrovlje).
  final double? Function(Offset)? ceilingAt;

  /// Potkrovlje: korisna površina prostorije.
  final double? Function(Room)? usableArea;

  /// Upozorenja provjere prolaza (crtaju se iznad namještaja).
  final List<ClearanceIssue> issues;

  /// Parcela (pravokutnik) za prikaz ruba i ulice.
  final Rect? site;

  final Plan plan;
  final double scale;
  final Offset pan;
  final ui.Image? bgImage;
  final Selection selection;
  final Selection hover;
  final Tool tool;
  final bool preview;

  /// Za izvoz slike: bijela podloga, bez mreže i oznaka uređivanja.
  final bool printMode;
  final Offset? cursor;
  final Offset? wallStart;
  final Offset? wallEnd;
  final String? typedLength;
  final Offset? roomStart;
  final Offset? roomEnd;
  final Offset? measureA;
  final Offset? sectionA;
  final Offset? measureB;
  final Offset? calibA;
  final CatalogItem? placing;
  final List<(Offset, Offset)> guides;
  final (Offset, double)? walker;
  final (CatalogItem, Offset)? dropGhost;
}

/// Za svaki zid: broj prostorija uz njega i normala prema unutra.
class _WallInfo {
  int sides = 0;
  Offset? inward;
}

class PlanPainter extends CustomPainter {
  PlanPainter(this.st);
  final PlanPaintState st;

  Plan get plan => st.plan;
  double get scale => st.scale;
  Offset s(Offset w) => w * scale + st.pan;

  late Map<String, _WallInfo> _info;

  @override
  void paint(Canvas canvas, Size size) {
    _info = _wallInfo();
    if (!st.preview && !st.printMode) {
      canvas.drawRect(Offset.zero & size, Paint()..color = Pal.paper);
      _grid(canvas, size);
      _image(canvas);
      _site(canvas);
      _ghostBelow(canvas);
    }
    _rooms(canvas);
    _ceilingZones(canvas);
    _items(canvas, floor: true);
    if (!st.electric) _drains(canvas);
    _items(canvas, floor: false);
    _walls(canvas);
    _openings(canvas);
    if (!st.preview) {
      _exteriorDimensions(canvas);
      if (st.dims) {
        _roomDimensions(canvas);
        _openingDimensions(canvas);
      }
      _selectedWallDimension(canvas);
    }
    _roomLabels(canvas);
    _sunLabels(canvas);
    if (!st.preview && !st.printMode) _issues(canvas);
    if (!st.preview && !st.electric) _notes(canvas);
    if (st.electric) _switchLinks(canvas, all: true);
    if (!st.preview && !st.printMode) {
      _switchLinks(canvas);
      _selectionOverlay(canvas);
      _nodes(canvas);
      _previews(canvas);
      _walker(canvas);
    }
  }

  // rub parcele (isprekidano), ulica i mjere parcele
  void _site(Canvas canvas) {
    final r = st.site;
    if (r == null) return;
    final tl = s(r.topLeft), br = s(r.bottomRight);
    final rect = Rect.fromPoints(tl, br);
    canvas.drawRect(rect, Paint()..color = const Color(0x1A5E8C3A));
    final dash = Paint()
      ..color = const Color(0xFF4E7A35)
      ..strokeWidth = 1.4
      ..style = PaintingStyle.stroke;
    final corners = [rect.topLeft, rect.topRight, rect.bottomRight, rect.bottomLeft];
    for (var i = 0; i < 4; i++) {
      final a = corners[i], b = corners[(i + 1) % 4];
      final len = (b - a).distance;
      final d = (b - a) / len;
      for (var t = 0.0; t < len; t += 14) {
        canvas.drawLine(a + d * t, a + d * math.min(t + 8, len), dash);
      }
    }
    // ulica
    final street = plan.site.street;
    final band = st.scale * 9;
    final sr = switch (street) {
      'N' => Rect.fromLTRB(rect.left - 400, rect.top - band - st.scale * 2, rect.right + 400, rect.top - st.scale * 2),
      'E' => Rect.fromLTRB(rect.right + st.scale * 2, rect.top - 400, rect.right + st.scale * 2 + band, rect.bottom + 400),
      'W' => Rect.fromLTRB(rect.left - st.scale * 2 - band, rect.top - 400, rect.left - st.scale * 2, rect.bottom + 400),
      _ => Rect.fromLTRB(rect.left - 400, rect.bottom + st.scale * 2, rect.right + 400, rect.bottom + st.scale * 2 + band),
    };
    canvas.drawRect(sr, Paint()..color = const Color(0x22303A40));
    final tp = TextPainter(
      text: TextSpan(text: 'ULICA', style: AppText.narrow(size: 11, weight: FontWeight.w700, color: const Color(0x99303A40))),
      textDirection: TextDirection.ltr,
    )..layout();
    canvas.save();
    canvas.translate(sr.center.dx, sr.center.dy);
    if (street == 'E' || street == 'W') canvas.rotate(-math.pi / 2);
    tp.paint(canvas, Offset(-tp.width / 2, -tp.height / 2));
    canvas.restore();
    // mjere parcele
    final lbl = TextPainter(
      text: TextSpan(
          text: 'Parcela ${fmtM(r.width, 1)} × ${fmtM(r.height, 1)} m · ${fmtM(r.width * r.height, 0)} m²',
          style: AppText.ui(size: 11, weight: FontWeight.w600, color: const Color(0xFF4E7A35))),
      textDirection: TextDirection.ltr,
    )..layout();
    lbl.paint(canvas, rect.topLeft + const Offset(6, 5));
  }

  Map<String, _WallInfo> _wallInfo() {
    final info = <String, _WallInfo>{for (final w in plan.walls) w.id: _WallInfo()};
    final byKey = <String, Wall>{};
    for (final w in plan.walls) {
      byKey['${w.a}|${w.b}'] = w;
      byKey['${w.b}|${w.a}'] = w;
    }
    for (final r in plan.rooms) {
      final ids = r.nodeIds;
      for (var i = 0; i < ids.length; i++) {
        final a = ids[i], b = ids[(i + 1) % ids.length];
        final w = byKey['$a|$b'];
        if (w == null) continue;
        final inf = info[w.id]!;
        inf.sides++;
        final d = plan.nodePos(b) - plan.nodePos(a);
        final len = d.distance;
        if (len > 0) inf.inward = Offset(-d.dy, d.dx) / len;
      }
    }
    return info;
  }

  // ---------------------------------------------------------------- mreža
  void _grid(Canvas canvas, Size size) {
    final tl = (Offset.zero - st.pan) / scale;
    final br = (Offset(size.width, size.height) - st.pan) / scale;
    void lines(double step, Color c, [double w = 1]) {
      final p = Paint()
        ..color = c
        ..strokeWidth = w;
      for (var x = (tl.dx / step).floorToDouble() * step; x <= br.dx; x += step) {
        canvas.drawLine(s(Offset(x, tl.dy)), s(Offset(x, br.dy)), p);
      }
      for (var y = (tl.dy / step).floorToDouble() * step; y <= br.dy; y += step) {
        canvas.drawLine(s(Offset(tl.dx, y)), s(Offset(br.dx, y)), p);
      }
    }

    if (scale > 110) lines(0.1, const Color(0xFFE8ECEA));
    if (scale > 28) lines(0.5, const Color(0xFFE2E7E4));
    lines(1, const Color(0xFFD7DDDA));
    lines(5, const Color(0xFFC8D0CC), 1.2);
  }

  /// Prozirni obris etaže ispod – pomaže poravnati nosive zidove kata.
  void _ghostBelow(Canvas canvas) {
    final below = plan.levelBelow;
    if (below == null || below.walls.isEmpty) return;
    final p = Paint()
      ..color = const Color(0x553A6EA5)
      ..strokeCap = StrokeCap.butt
      ..style = PaintingStyle.stroke;
    for (final w in below.walls) {
      final a = below.nodes[w.a]?.pos, b = below.nodes[w.b]?.pos;
      if (a == null || b == null) continue;
      p.strokeWidth = math.max(1.0, w.thickness * scale);
      canvas.drawLine(s(a), s(b), p);
    }
    final dash = Paint()
      ..color = const Color(0x993A6EA5)
      ..strokeWidth = 1;
    for (final o in below.openings) {
      Wall? w;
      for (final x in below.walls) {
        if (x.id == o.wallId) w = x;
      }
      if (w == null) continue;
      final a = below.nodes[w.a]?.pos, b = below.nodes[w.b]?.pos;
      if (a == null || b == null) continue;
      final d = b - a;
      final len = d.distance;
      if (len < 0.01) continue;
      final u = d / len;
      final c = a + u * (o.t * len);
      canvas.drawLine(s(c - u * (o.width / 2)), s(c + u * (o.width / 2)), dash);
    }
    // stubište s etaže ispod = otvor u podu ove etaže
    for (final it in below.items.where((i) => stairShapes.contains(i.shape))) {
      final pts = [for (final p in stairOutline(it, inset: 0)) s(p)];
      final path = Path()..addPolygon(pts, true);
      canvas.drawPath(path, Paint()..color = const Color(0x183A6EA5));
      canvas.drawPath(path, dash..style = PaintingStyle.stroke);
      final b = path.getBounds();
      canvas.save();
      canvas.clipPath(path);
      canvas.drawLine(b.topLeft, b.bottomRight, dash);
      canvas.drawLine(b.topRight, b.bottomLeft, dash);
      canvas.restore();
    }
  }

  void _image(Canvas canvas) {
    final im = plan.image, img = st.bgImage;
    if (im == null || img == null) return;
    final o = s(im.origin);
    final dst = Rect.fromLTWH(o.dx, o.dy, im.widthPx * im.metersPerPixel * scale, im.heightPx * im.metersPerPixel * scale);
    canvas.drawImageRect(img, Rect.fromLTWH(0, 0, img.width.toDouble(), img.height.toDouble()), dst,
        Paint()
          ..color = Color.fromRGBO(255, 255, 255, im.opacity)
          ..filterQuality = FilterQuality.medium);
  }

  // ---------------------------------------------------------------- prostorije
  void _rooms(Canvas canvas) {
    for (final r in plan.rooms) {
      final poly = plan.roomPolygon(r);
      if (poly.length < 3) continue;
      final path = Path()..addPolygon([for (final p in poly) s(p)], true);
      final mat = floorById(r.floor);
      final sel = st.selection == Selection(SelKind.room, r.id);
      final hov = st.hover == Selection(SelKind.room, r.id);
      canvas.drawPath(path, Paint()..color = Color.lerp(Colors.white, Color(mat.color), st.preview ? 0.35 : 0.22)!);
      if (!st.preview && scale > 30) _floorPattern(canvas, path, poly, mat);
      if (st.sunHours != null && !st.preview) canvas.drawPath(path, Paint()..color = sunColor(st.sunHours![r.id] ?? 0).withAlpha(120));
      if (sel || hov) canvas.drawPath(path, Paint()..color = Pal.accent.withAlpha(sel ? 34 : 18));
    }
  }

  /// Boja osunčanosti: sjenovito (plavo) → malo sunca (zelenkasto) → sunčano (žuto).
  static Color sunColor(double h) {
    const stops = [(0.0, Color(0xFF6F8FB8)), (2.0, Color(0xFFA9C7C9)), (4.5, Color(0xFFE9DC93)), (7.0, Color(0xFFF2B53C))];
    if (h <= stops.first.$1) return stops.first.$2;
    for (var i = 1; i < stops.length; i++) {
      if (h <= stops[i].$1) {
        final (h0, c0) = stops[i - 1];
        final (h1, c1) = stops[i];
        return Color.lerp(c0, c1, (h - h0) / (h1 - h0))!;
      }
    }
    return stops.last.$2;
  }

  void _sunLabels(Canvas canvas) {
    final m = st.sunHours;
    if (m == null || st.preview) return;
    for (final r in plan.rooms) {
      final poly = plan.roomPolygon(r);
      if (poly.length < 3) continue;
      final h = m[r.id] ?? 0;
      final c = s(labelPoint(poly)) + const Offset(0, 46);
      final tp = TextPainter(
        text: TextSpan(
          text: st.printMode ? '${h.toStringAsFixed(1).replaceAll('.', ',')} h sunca' : '☀ ${h.toStringAsFixed(1).replaceAll('.', ',')} h',
          style: AppText.narrow(size: 12, weight: FontWeight.w700, color: const Color(0xFF5A4410)),
        ),
        textDirection: TextDirection.ltr,
      )..layout();
      final rect = Rect.fromCenter(center: c, width: tp.width + 12, height: tp.height + 4);
      canvas.drawRRect(RRect.fromRectAndRadius(rect, const Radius.circular(9)), Paint()..color = Colors.white.withAlpha(215));
      tp.paint(canvas, c - Offset(tp.width / 2, tp.height / 2));
    }
  }

  void _floorPattern(Canvas canvas, Path clip, List<Offset> poly, FloorMaterial mat) {
    var minX = poly.first.dx, maxX = minX, minY = poly.first.dy, maxY = minY;
    for (final p in poly) {
      minX = math.min(minX, p.dx);
      maxX = math.max(maxX, p.dx);
      minY = math.min(minY, p.dy);
      maxY = math.max(maxY, p.dy);
    }
    final paint = Paint()
      ..color = Color(mat.color).withAlpha(55)
      ..strokeWidth = 0.8;
    canvas.save();
    canvas.clipPath(clip);
    switch (mat.texture) {
      case 'wood':
        const step = 0.2;
        for (var y = (minY / step).floorToDouble() * step; y <= maxY; y += step) {
          canvas.drawLine(s(Offset(minX, y)), s(Offset(maxX, y)), paint);
        }
      case 'tile':
      case 'largeTile':
      case 'stone':
        final step = mat.texture == 'tile' ? 0.3 : 0.6;
        for (var y = (minY / step).floorToDouble() * step; y <= maxY; y += step) {
          canvas.drawLine(s(Offset(minX, y)), s(Offset(maxX, y)), paint);
        }
        for (var x = (minX / step).floorToDouble() * step; x <= maxX; x += step) {
          canvas.drawLine(s(Offset(x, minY)), s(Offset(x, maxY)), paint);
        }
      default:
        break;
    }
    canvas.restore();
  }

  // potkrovlje: šrafura gdje je strop niži od 1 m (tamnije) i od 2 m (svjetlije) + crta na 2 m
  void _ceilingZones(Canvas canvas) {
    final f = st.ceilingAt;
    if (f == null || st.preview) return;
    final low = Paint()..color = const Color(0x33604A2E);
    final mid = Paint()..color = const Color(0x16604A2E);
    final step = math.max(0.1, 6 / scale);
    for (final r in plan.rooms) {
      final poly = plan.roomPolygon(r);
      if (poly.length < 3) continue;
      var minX = double.infinity, maxX = -double.infinity, minY = double.infinity, maxY = -double.infinity;
      for (final p in poly) {
        minX = math.min(minX, p.dx);
        maxX = math.max(maxX, p.dx);
        minY = math.min(minY, p.dy);
        maxY = math.max(maxY, p.dy);
      }
      canvas.save();
      canvas.clipPath(Path()..addPolygon([for (final p in poly) s(p)], true));
      for (var x = minX; x < maxX; x += step) {
        for (var y = minY; y < maxY; y += step) {
          final h = f(Offset(x + step / 2, y + step / 2));
          if (h == null || h >= 2.0) continue;
          canvas.drawRect(Rect.fromPoints(s(Offset(x, y)), s(Offset(x + step, y + step))), h < 1.0 ? low : mid);
        }
      }
      canvas.restore();
    }
  }

  void _roomLabels(Canvas canvas) {
    for (final r in plan.rooms) {
      final poly = plan.roomPolygon(r);
      if (poly.length < 3) continue;
      final area = roomNetArea(plan, r);
      final at = s(labelPoint(poly));
      final pxArea = area * scale * scale;
      if (pxArea < (st.preview ? 900 : 2600)) continue;
      final sel = st.selection == Selection(SelKind.room, r.id);
      final color = sel ? Pal.accentDeep : Pal.ink;
      if (st.preview) {
        _text(canvas, r.name, at, AppText.ui(size: 9, weight: FontWeight.w600, color: Pal.inkSoft), halo: true);
        continue;
      }
      final big = pxArea > 12000 && scale > 30;
      final fs = (scale * 0.26).clamp(9.0, 13.0);
      _text(canvas, r.name, at - Offset(0, fs * 0.75), AppText.ui(size: fs, weight: FontWeight.w600, color: color),
          halo: true, maxWidth: math.sqrt(pxArea) * 1.4);
      _text(canvas, 'P = ${fmtM2(area)}', at + Offset(0, fs * 0.55), AppText.narrow(size: fs - 1, color: color), halo: true);
      final ua = st.usableArea?.call(r);
      if (ua != null) {
        _text(canvas, 'korisno ${fmtM2(ua)}', at + Offset(0, big ? 35 : fs * 1.75), AppText.narrow(size: big ? 10.5 : fs - 2, color: const Color(0xFF7A5A2E)), halo: true);
      }
      if (big) {
        _text(canvas, floorById(r.floor).name, at + const Offset(0, 22), AppText.narrow(size: 10, color: Pal.muted), halo: true);
      }
    }
  }

  // ---------------------------------------------------------------- zidovi
  List<Offset> _wallQuad(Wall w, Map<String, int> degree) {
    final a = plan.nodePos(w.a), b = plan.nodePos(w.b);
    final len = (b - a).distance;
    if (len == 0) return [a, a, a, a];
    final dir = (b - a) / len;
    final n = Offset(-dir.dy, dir.dx) * (w.thickness / 2);
    final ea = (degree[w.a] ?? 0) > 1 ? dir * (w.thickness / 2) : Offset.zero;
    final eb = (degree[w.b] ?? 0) > 1 ? dir * (w.thickness / 2) : Offset.zero;
    return [a - ea + n, b + eb + n, b + eb - n, a - ea - n];
  }

  void _walls(Canvas canvas) {
    final degree = <String, int>{};
    for (final w in plan.walls) {
      degree[w.a] = (degree[w.a] ?? 0) + 1;
      degree[w.b] = (degree[w.b] ?? 0) + 1;
    }
    final outer = Path(), inner = Path();
    for (final w in plan.walls) {
      final q = [for (final p in _wallQuad(w, degree)) s(p)];
      final isOuter = (_info[w.id]?.sides ?? 0) <= 1 && w.thickness >= 0.2;
      (isOuter ? outer : inner).addPolygon(q, true);
    }
    canvas.drawPath(inner, Paint()..color = Pal.inkSoft);
    canvas.drawPath(outer, Paint()..color = Pal.wall);
    if (!st.preview && scale > 25) {
      final b = outer.getBounds();
      canvas.save();
      canvas.clipPath(outer);
      final hatch = Paint()
        ..color = Colors.white.withAlpha(40)
        ..strokeWidth = 1;
      const gap = 7.0;
      for (var x = b.left - b.height; x < b.right; x += gap) {
        canvas.drawLine(Offset(x, b.bottom), Offset(x + b.height, b.top), hatch);
      }
      canvas.restore();
    }
    for (final w in plan.walls) {
      final sel = st.selection == Selection(SelKind.wall, w.id);
      final hov = st.hover == Selection(SelKind.wall, w.id);
      if (!sel && !hov) continue;
      final q = [for (final p in _wallQuad(w, degree)) s(p)];
      canvas.drawPath(Path()..addPolygon(q, true), Paint()..color = sel ? Pal.accent : Pal.accent.withAlpha(120));
    }
  }

  void _openings(Canvas canvas) {
    for (final o in plan.openings) {
      final w = plan.wallById(o.wallId);
      if (w == null) continue;
      final a = plan.nodePos(w.a), b = plan.nodePos(w.b);
      final len = (b - a).distance;
      if (len == 0) continue;
      final dir = (b - a) / len;
      var n = Offset(-dir.dy, dir.dx);
      final info = _info[w.id];
      if (info?.inward != null && info!.sides == 1 && dot(info.inward!, n) < 0) n = -n;
      if (o.swingOut) n = -n;
      final center = a + dir * (o.t * len);
      final hw = o.width / 2;
      final ht = w.thickness / 2 + 0.006;
      final p0 = center - dir * hw, p1 = center + dir * hw;
      final gap = [p0 + n * ht, p1 + n * ht, p1 - n * ht, p0 - n * ht];
      final sel = st.selection == Selection(SelKind.opening, o.id);
      final hov = st.hover == Selection(SelKind.opening, o.id);
      final col = sel ? Pal.accent : (hov ? Pal.accent.withAlpha(170) : Pal.ink);
      final glassy = o.type == OpeningType.window || o.type == OpeningType.balcony;
      canvas.drawPath(Path()..addPolygon([for (final p in gap) s(p)], true),
          Paint()..color = glassy ? const Color(0xFFF7FAFA) : Pal.paper);
      final line = Paint()
        ..color = col
        ..strokeWidth = sel ? 1.8 : 1.1
        ..style = PaintingStyle.stroke;
      canvas.drawLine(s(p0 + n * ht), s(p0 - n * ht), line);
      canvas.drawLine(s(p1 + n * ht), s(p1 - n * ht), line);
      switch (o.type) {
        case OpeningType.door:
          final leaf = Paint()
            ..color = col
            ..strokeWidth = sel ? 2.4 : 1.8;
          final arcP = Paint()
            ..color = col.withAlpha(150)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 0.8;
          void swing(Offset hinge, Offset other, double r) {
            final h0 = hinge + n * ht;
            canvas.drawLine(s(h0), s(h0 + n * r), leaf);
            final a0 = math.atan2(n.dy, n.dx);
            final d2 = other - hinge;
            var sweep = math.atan2(d2.dy, d2.dx) - a0;
            while (sweep > math.pi) {
              sweep -= 2 * math.pi;
            }
            while (sweep < -math.pi) {
              sweep += 2 * math.pi;
            }
            canvas.drawArc(Rect.fromCircle(center: s(h0), radius: r * scale), a0, sweep, false, arcP);
          }

          switch (o.style) {
            case 'double':
              swing(p0, center, hw);
              swing(p1, center, hw);
            case 'sliding':
              // krilo klizi po licu zida
              final off = n * (ht + 0.03);
              final from = o.flip ? p1 : p0, to = o.flip ? p0 : p1;
              final shift = (to - from) / (to - from).distance * -o.width * 0.9;
              canvas.drawLine(s(from + off), s(to + off), leaf);
              canvas.drawLine(s(from + off + shift * 0.2), s(from + off + shift * 0.9), arcP);
              final tip = from + off + shift * 0.9, dd = shift / shift.distance;
              canvas.drawLine(s(tip), s(tip - dd * 0.12 + n * 0.06), arcP);
              canvas.drawLine(s(tip), s(tip - dd * 0.12 - n * 0.06), arcP);
            case 'pocket':
              // krilo ulazi u zid
              final from = o.flip ? p1 : p0, to = o.flip ? p0 : p1;
              final dd = (from - to) / (from - to).distance;
              canvas.drawLine(s(from), s(to), leaf);
              _dashed(canvas, s(from), s(from + dd * o.width * 0.95), arcP);
            case 'folding':
              final hinge = o.flip ? p1 : p0;
              final along = (center - hinge) / (center - hinge).distance;
              final k = o.width / 4;
              var q = hinge + n * ht;
              for (var i = 0; i < 4; i++) {
                final nq = q + along * k + n * (i.isEven ? k * 0.8 : -k * 0.8);
                canvas.drawLine(s(q), s(nq), leaf);
                q = nq;
              }
            default:
              swing(o.flip ? p1 : p0, o.flip ? p0 : p1, o.width);
          }
        case OpeningType.window:
          final g = Paint()
            ..color = col
            ..strokeWidth = 0.9;
          canvas.drawLine(s(p0 + n * ht), s(p1 + n * ht), g);
          canvas.drawLine(s(p0 - n * ht), s(p1 - n * ht), g);
          if (o.style == 'sliding') {
            canvas.drawLine(s(p0 + n * (ht * 0.3)), s(center + dir * 0.05 + n * (ht * 0.3)), g..strokeWidth = 1.3);
            canvas.drawLine(s(center - dir * 0.05 - n * (ht * 0.3)), s(p1 - n * (ht * 0.3)), g);
          } else {
            canvas.drawLine(s(p0), s(p1), Paint()
              ..color = col
              ..strokeWidth = o.style == 'fixed' ? 2.2 : 1.4);
          }
        case OpeningType.balcony:
          if (o.style == 'sliding') {
            final g = Paint()
              ..color = col
              ..strokeWidth = 1.2;
            canvas.drawLine(s(p0 + n * (ht * 0.35)), s(center + dir * 0.05 + n * (ht * 0.35)), g);
            canvas.drawLine(s(center - dir * 0.05 - n * (ht * 0.35)), s(p1 - n * (ht * 0.35)), g);
          } else {
            // dva krila koja se otvaraju prema unutra
            final arcP = Paint()
              ..color = col.withAlpha(150)
              ..style = PaintingStyle.stroke
              ..strokeWidth = 0.8;
            for (final (h, other) in [(p0, center), (p1, center)]) {
              final h0 = h + n * ht;
              canvas.drawLine(s(h0), s(h0 + n * hw), Paint()
                ..color = col
                ..strokeWidth = 1.4);
              final a0 = math.atan2(n.dy, n.dx);
              final d2 = other - h;
              var sweep = math.atan2(d2.dy, d2.dx) - a0;
              while (sweep > math.pi) {
                sweep -= 2 * math.pi;
              }
              while (sweep < -math.pi) {
                sweep += 2 * math.pi;
              }
              canvas.drawArc(Rect.fromCircle(center: s(h0), radius: hw * scale), a0, sweep, false, arcP);
            }
          }
          final t = Paint()
            ..color = col
            ..strokeWidth = 0.7;
          canvas.drawLine(s(p0 + n * ht), s(p1 + n * ht), t);
          canvas.drawLine(s(p0 - n * ht), s(p1 - n * ht), t);
        case OpeningType.passage:
          _dashed(canvas, s(p0), s(p1), Paint()
            ..color = col.withAlpha(140)
            ..strokeWidth = 1);
      }
    }
  }

  // ---------------------------------------------------------------- kote
  void _dimLine(Canvas canvas, Offset a, Offset b, Offset outward, double offsetPx, String label,
      {Color color = Pal.inkSoft, bool extension = true, double faceOffsetPx = 0}) {
    final sa = s(a), sb = s(b);
    final o = outward * offsetPx;
    final la = sa + o, lb = sb + o;
    final p = Paint()
      ..color = color
      ..strokeWidth = 0.8;
    if (extension) {
      final f = outward * (faceOffsetPx + 3);
      canvas.drawLine(sa + f, la + outward * 4, p);
      canvas.drawLine(sb + f, lb + outward * 4, p);
    }
    canvas.drawLine(la, lb, p);
    final d = lb - la;
    final len = d.distance;
    if (len < 1) return;
    final u = d / len;
    final tick = Offset(u.dx + u.dy, u.dy - u.dx) * 3.6;
    final tp2 = Paint()
      ..color = color
      ..strokeWidth = 1.3;
    canvas.drawLine(la - tick, la + tick, tp2);
    canvas.drawLine(lb - tick, lb + tick, tp2);
    var ang = math.atan2(u.dy, u.dx);
    if (ang > math.pi / 2 + 0.01) ang -= math.pi;
    if (ang < -math.pi / 2 - 0.01) ang += math.pi;
    final tp = _layout(label, AppText.narrow(size: 10.5, color: color));
    if (tp.width + 8 > len) return;
    final side = outward.dy.abs() > 0.5 ? outward * 7 : outward * 9;
    _paintText(canvas, tp, (la + lb) / 2 + side, angle: ang, halo: true);
  }

  void _exteriorDimensions(Canvas canvas) {
    if (scale < 16) return;
    for (final w in plan.walls) {
      final info = _info[w.id]!;
      if (info.sides != 1 || info.inward == null) continue;
      final a = plan.nodePos(w.a), b = plan.nodePos(w.b);
      final len = (b - a).distance;
      if (len * scale < 26) continue;
      _dimLine(canvas, a, b, -info.inward!, w.thickness / 2 * scale + 22, fmtM(len), faceOffsetPx: w.thickness / 2 * scale);
    }
    if (plan.walls.isEmpty) return;
    var minX = double.infinity, maxX = -double.infinity, minY = double.infinity, maxY = -double.infinity;
    var maxT = 0.0;
    for (final w in plan.walls) {
      for (final id in [w.a, w.b]) {
        final p = plan.nodePos(id);
        minX = math.min(minX, p.dx);
        maxX = math.max(maxX, p.dx);
        minY = math.min(minY, p.dy);
        maxY = math.max(maxY, p.dy);
      }
      maxT = math.max(maxT, w.thickness);
    }
    final off = maxT / 2 * scale + 48;
    if ((maxX - minX) * scale > 60) {
      _dimLine(canvas, Offset(minX, minY), Offset(maxX, minY), const Offset(0, -1), off, fmtM(maxX - minX),
          color: Pal.ink, extension: false);
    }
    if ((maxY - minY) * scale > 60) {
      _dimLine(canvas, Offset(minX, minY), Offset(minX, maxY), const Offset(-1, 0), off, fmtM(maxY - minY),
          color: Pal.ink, extension: false);
    }
  }

  /// Položaji oznaka „A” na krajevima crte presjeka (u px).
  static List<Offset> sectionMarks(SectionLine sec, double scale, Offset pan) {
    final a = sec.a * scale + pan, b = sec.b * scale + pan;
    final d = b - a;
    final l = d.distance;
    if (l < 1) return [a, b];
    final u = d / l;
    return [a - u * 14, b + u * 14];
  }

  // crta presjeka A–A: debela na krajevima, crta-točka između, strelice u smjeru pogleda
  void _sectionLine(Canvas canvas) {
    if (st.preview) return;
    if (st.tool == Tool.section && st.sectionA != null && st.cursor != null) {
      final p = Paint()
        ..color = Pal.accent
        ..strokeWidth = 1.6;
      canvas.drawLine(s(st.sectionA!), s(st.cursor!), p);
      canvas.drawCircle(s(st.sectionA!), 4, p);
    }
    final sec = plan.section;
    if (sec == null) return;
    final a = s(sec.a), b = s(sec.b);
    final d = b - a;
    final l = d.distance;
    if (l < 4) return;
    final u = d / l;
    final heavy = Paint()
      ..color = Pal.ink
      ..strokeWidth = 3
      ..strokeCap = StrokeCap.butt;
    final thin = Paint()
      ..color = Pal.ink
      ..strokeWidth = 0.9;
    final end = math.min(22.0, l / 4);
    canvas.drawLine(a, a + u * end, heavy);
    canvas.drawLine(b - u * end, b, heavy);
    // crta-točka
    var t = end + 4;
    while (t < l - end - 4) {
      final t2 = math.min(t + 14, l - end - 4);
      canvas.drawLine(a + u * t, a + u * t2, thin);
      t = t2 + 4;
      if (t < l - end - 4) canvas.drawCircle(a + u * t, 0.9, Paint()..color = Pal.ink);
      t += 4;
    }
    // strelice pogleda
    final v = sec.view;
    for (final p in [a + u * (end / 2), b - u * (end / 2)]) {
      final tip = p + v * 16;
      canvas.drawLine(p, tip, Paint()
        ..color = Pal.ink
        ..strokeWidth = 1.4);
      final side = Offset(-v.dy, v.dx);
      final path = Path()
        ..moveTo(tip.dx + v.dx * 4, tip.dy + v.dy * 4)
        ..lineTo(tip.dx - v.dx * 4 + side.dx * 4, tip.dy - v.dy * 4 + side.dy * 4)
        ..lineTo(tip.dx - v.dx * 4 - side.dx * 4, tip.dy - v.dy * 4 - side.dy * 4)
        ..close();
      canvas.drawPath(path, Paint()..color = Pal.ink);
    }
    for (final m in sectionMarks(sec, scale, st.pan)) {
      canvas.drawCircle(m, 10, Paint()..color = Colors.white);
      canvas.drawCircle(m, 10, Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.2
        ..color = Pal.ink);
      _text(canvas, 'A', m, AppText.narrow(size: 12, weight: FontWeight.w700), halo: false);
    }
  }

  // unutarnje mjere prostorija (po licima zidova), malo uvučeno od zida
  void _roomDimensions(Canvas canvas) {
    if (scale < 30) return;
    const col = Color(0xFF5B6B7A);
    for (final r in plan.rooms) {
      final poly = roomInnerPolygon(plan, r);
      final n = poly.length;
      if (n < 3) continue;
      for (var i = 0; i < n; i++) {
        final a = poly[i], b = poly[(i + 1) % n];
        final len = (b - a).distance;
        if (len * scale < 55 || len < 0.3) continue;
        final u = (b - a) / len;
        var nrm = Offset(-u.dy, u.dx);
        if (!pointInPolygon((a + b) / 2 + nrm * 0.02, poly)) nrm = -nrm;
        // _dimLine crta prema „outward” – ovdje je to prema unutra
        _dimLine(canvas, a, b, nrm, 11, fmtM(len), color: col, extension: false);
      }
    }
  }

  // lanac kota uz vanjske zidove (zid – otvor – zid) i oznake otvora š/v (cm), kod prozora i parapet
  void _openingDimensions(Canvas canvas) {
    if (scale < 30) return;
    for (final w in plan.walls) {
      final ops = plan.openings.where((o) => o.wallId == w.id).toList();
      if (ops.isEmpty) continue;
      final a = plan.nodePos(w.a), b = plan.nodePos(w.b);
      final len = (b - a).distance;
      if (len < 0.1) continue;
      final u = (b - a) / len;
      final info = _info[w.id];
      final inward = info?.inward ?? Offset(-u.dy, u.dx);
      if (info != null && info.sides == 1 && info.inward != null) {
        final cuts = <double>[0, len];
        for (final o in ops) {
          cuts.add((o.t * len - o.width / 2).clamp(0, len).toDouble());
          cuts.add((o.t * len + o.width / 2).clamp(0, len).toDouble());
        }
        cuts.sort();
        for (var i = 0; i + 1 < cuts.length; i++) {
          final s0 = cuts[i], s1 = cuts[i + 1];
          if ((s1 - s0) < 0.05) continue;
          _dimLine(canvas, a + u * s0, a + u * s1, -inward, w.thickness / 2 * scale + 9, fmtM(s1 - s0),
              color: const Color(0xFF5B6B7A), extension: false);
        }
      }
      for (final o in ops) {
        if (o.type == OpeningType.passage) continue;
        final c = a + u * (o.t * len);
        final at = s(c) + inward * (w.thickness / 2 * scale + 12);
        final txt = '${(o.width * 100).round()}/${(o.height * 100).round()}'
            '${o.type == OpeningType.window ? '  p ${(o.sill * 100).round()}' : ''}';
        var ang = math.atan2(u.dy, u.dx);
        if (ang > math.pi / 2 + 0.01) ang -= math.pi;
        if (ang < -math.pi / 2 - 0.01) ang += math.pi;
        final tp = _layout(txt, AppText.narrow(size: 10, color: const Color(0xFF2F6FA8), weight: FontWeight.w600));
        if (tp.width > o.width * scale * 1.9) continue;
        _paintText(canvas, tp, at, angle: ang, halo: true);
      }
    }
  }

  void _selectedWallDimension(Canvas canvas) {
    for (final w in plan.walls) {
      final sel = st.selection == Selection(SelKind.wall, w.id) || st.hover == Selection(SelKind.wall, w.id);
      if (!sel) continue;
      final a = plan.nodePos(w.a), b = plan.nodePos(w.b);
      final len = (b - a).distance;
      if (len == 0) continue;
      final dir = (b - a) / len;
      final n = _info[w.id]?.inward ?? Offset(-dir.dy, dir.dx);
      _dimLine(canvas, a, b, n, w.thickness / 2 * scale + 16, '${fmtM(len)} m',
          color: Pal.accent, faceOffsetPx: w.thickness / 2 * scale);
    }
  }

  // ---------------------------------------------------------------- namještaj
  // odvodnja: trase od sanitarija do vertikale (isprekidano) i vertikale s drugih etaža
  void _drains(Canvas canvas) {
    if (st.preview) return;
    final here = {for (final it in plan.items) if (it.shape == 'drain_stack') it.id};
    final ghost = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.2
      ..color = const Color(0xFF8A6A3A);
    for (final l in plan.levels) {
      for (final it in l.items) {
        if (it.shape != 'drain_stack' || here.contains(it.id)) continue;
        final c = s(it.pos);
        canvas.drawCircle(c, math.max(4, 0.06 * scale), ghost);
        canvas.drawCircle(c, math.max(1.5, 0.02 * scale), Paint()..color = const Color(0xFF8A6A3A));
      }
    }
    final runs = drainRuns(plan);
    if (runs.isEmpty) return;
    final over = {for (final i in st.issues) i.itemId};
    for (final r in runs) {
      final bad = over.contains(r.item.id);
      final p = Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = r.dn >= 110 ? 2.4 : 1.5
        ..color = bad ? const Color(0xFFC0392B) : const Color(0xFF8A6A3A);
      for (final (a, b) in [(r.from, r.corner), (r.corner, r.to)]) {
        final pa = s(a), pb = s(b);
        final len = (pb - pa).distance;
        if (len < 1) continue;
        final n = (len / 5).floor();
        for (var i = 0; i < n; i += 2) {
          canvas.drawLine(Offset.lerp(pa, pb, i / n)!, Offset.lerp(pa, pb, math.min(1.0, (i + 1) / n))!, p);
        }
      }
      if (r.length > 0.6 && scale > 40) {
        final m = s(Offset.lerp(r.from, r.corner, 0.5)!);
        _text(canvas, 'Ø${r.dn} · ${r.length.toStringAsFixed(1).replaceAll('.', ',')} m', m + const Offset(0, -8),
            AppText.narrow(size: 10, color: p.color), halo: true);
      }
    }
  }

  void _items(Canvas canvas, {required bool floor}) {
    for (final it in plan.items) {
      if (floorShapes.contains(it.shape) != floor) continue;
      if (st.electric && !(electricShapes.contains(it.shape) || isSwitchable(it.shape))) continue;
      _drawItem(canvas, it.pos, it.rotation, it.w, it.d, it.shape, Color(it.color),
          hovered: st.hover == Selection(SelKind.item, it.id));
    }
  }

  void _drawItem(Canvas canvas, Offset pos, double rot, double w, double d, String shape, Color color,
      {bool hovered = false, bool ghost = false}) {
    canvas.save();
    final c = s(pos);
    canvas.translate(c.dx, c.dy);
    canvas.rotate(rot);
    if (ghost) canvas.saveLayer(null, Paint()..color = Colors.white.withAlpha(160));
    ItemSymbols(canvas, w * scale, d * scale, scale, color, shape, preview: st.preview).draw();
    if (hovered) {
      canvas.drawRect(Rect.fromCenter(center: Offset.zero, width: w * scale + 4, height: d * scale + 4),
          Paint()
            ..color = Pal.accent.withAlpha(150)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.2);
    }
    if (ghost) canvas.restore();
    canvas.restore();
  }

  // ---------------------------------------------------------------- odabir
  static const _noteMaxW = 190.0;

  static TextPainter _noteText(Note n) => TextPainter(
        text: TextSpan(text: n.text, style: AppText.ui(size: 11.5, weight: FontWeight.w500, color: const Color(0xFF3B3320), height: 1.25)),
        textDirection: TextDirection.ltr,
        maxLines: 5,
        ellipsis: '…',
      )..layout(maxWidth: _noteMaxW);

  /// Pravokutnik bilješke na zaslonu (bilješka je uvijek iste veličine, neovisno o zoomu).
  static Rect noteRect(Note n, double scale, Offset pan) {
    final tp = _noteText(n);
    final p = n.pos * scale + pan;
    return Rect.fromLTWH(p.dx + 6, p.dy - tp.height - 16, tp.width + 16, tp.height + 12);
  }

  void _notes(Canvas canvas) {
    for (final n in plan.notes) {
      final r = noteRect(n, scale, st.pan);
      final p = s(n.pos);
      final sel = st.selection == Selection(SelKind.note, n.id);
      canvas.drawLine(p, Offset(r.left + 6, r.bottom), Paint()
        ..color = const Color(0xFF8A7A3A)
        ..strokeWidth = 1);
      canvas.drawCircle(p, 3.5, Paint()..color = const Color(0xFFB8402E));
      final rr = RRect.fromRectAndRadius(r, const Radius.circular(5));
      canvas.drawRRect(rr.shift(const Offset(1, 2)), Paint()..color = const Color(0x22000000));
      canvas.drawRRect(rr, Paint()..color = Color(n.color));
      canvas.drawRRect(
          rr,
          Paint()
            ..color = sel ? Pal.accent : const Color(0x55000000)
            ..style = PaintingStyle.stroke
            ..strokeWidth = sel ? 2 : 0.8);
      _noteText(n).paint(canvas, r.topLeft + const Offset(8, 6));
    }
  }

  void _issues(Canvas canvas) {
    for (final i in st.issues) {
      final col = i.serious ? const Color(0xFFC0392B) : const Color(0xFFD08A1E);
      if (i.zone != null) {
        final path = Path()..addPolygon([for (final p in i.zone!) s(p)], true);
        canvas.drawPath(path, Paint()..color = col.withAlpha(40));
        canvas.drawPath(
            path,
            Paint()
              ..color = col.withAlpha(160)
              ..style = PaintingStyle.stroke
              ..strokeWidth = 1.2);
      }
      // znak upozorenja
      final c = s(i.at);
      final tri = Path()
        ..moveTo(c.dx, c.dy - 9)
        ..lineTo(c.dx + 8, c.dy + 6)
        ..lineTo(c.dx - 8, c.dy + 6)
        ..close();
      canvas.drawPath(tri, Paint()..color = col);
      canvas.drawPath(
          tri,
          Paint()
            ..color = Colors.white
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.2);
      final tp = TextPainter(
        text: TextSpan(text: '!', style: AppText.ui(size: 10, weight: FontWeight.w800, color: Colors.white)),
        textDirection: TextDirection.ltr,
      )..layout();
      tp.paint(canvas, c + Offset(-tp.width / 2, -5));
    }
  }

  // razmaci odabranog objekta do zidova i namještaja (kote u cm)
  void _gaps(Canvas canvas, PlacedItem it) {
    if (isFloorLike(it.shape) && !balconyShapes.contains(it.shape)) return;
    final line = Paint()
      ..color = const Color(0xFFB0562B)
      ..strokeWidth = 1.2;
    for (final g in itemGaps(plan, it, maxDist: 4)) {
      if (g.distance < 0.005) continue;
      final a = s(g.from), b = s(g.to);
      canvas.drawLine(a, b, line);
      final d = (b - a);
      final n = d.distance < 1e-6 ? const Offset(1, 0) : Offset(-d.dy, d.dx) / d.distance;
      for (final q in [a, b]) {
        canvas.drawLine(q - n * 4, q + n * 4, line);
      }
      final label = '${(g.distance * 100).round()}';
      final tp = TextPainter(
        text: TextSpan(text: label, style: AppText.narrow(size: 11, weight: FontWeight.w700, color: Colors.white)),
        textDirection: TextDirection.ltr,
      )..layout();
      final mid = (a + b) / 2;
      final box = Rect.fromCenter(center: mid, width: tp.width + 8, height: tp.height + 2);
      canvas.drawRRect(RRect.fromRectAndRadius(box, const Radius.circular(4)), Paint()..color = const Color(0xFFB0562B));
      tp.paint(canvas, box.topLeft + const Offset(4, 1));
    }
  }

  /// Elektro-nacrt: isprekidani luk od prekidača do svjetala koja pali.
  /// Vidi se kad je odabran prekidač, svjetlo ili drugi element instalacija.
  void _switchLinks(Canvas canvas, {bool all = false}) {
    PlacedItem? selIt;
    if (!all) {
      if (st.selection.kind != SelKind.item) return;
      selIt = plan.itemById(st.selection.id);
      if (selIt == null || !(electricShapes.contains(selIt.shape) || isSwitchable(selIt.shape))) return;
    }
    for (final sw in plan.items) {
      if (sw.shape != 'switch' || sw.links.isEmpty) continue;
      final hot = all || sw.id == selIt!.id || sw.links.contains(selIt.id);
      final paint = Paint()
        ..color = hot ? const Color(0xFF1F6FB2) : const Color(0x991F6FB2)
        ..style = PaintingStyle.stroke
        ..strokeWidth = hot ? 1.6 : 1.0;
      for (final id in sw.links) {
        final l = plan.itemById(id);
        if (l == null) continue;
        final a = s(sw.pos), b = s(l.pos);
        final d = b - a;
        if (d.distance < 2) continue;
        final mid = (a + b) / 2 + Offset(-d.dy, d.dx) * 0.18;
        final path = Path()
          ..moveTo(a.dx, a.dy)
          ..quadraticBezierTo(mid.dx, mid.dy, b.dx, b.dy);
        for (final m in path.computeMetrics()) {
          for (var t = 0.0; t < m.length; t += 9) {
            canvas.drawPath(m.extractPath(t, math.min(m.length, t + 5)), paint);
          }
        }
        canvas.drawCircle(b, hot ? 3.2 : 2.4, Paint()..color = paint.color);
      }
    }
  }

  void _selectionOverlay(Canvas canvas) {
    if (st.selection.kind != SelKind.item) return;
    final it = plan.itemById(st.selection.id);
    if (it == null) return;
    _gaps(canvas, it);
    canvas.save();
    final c = s(it.pos);
    canvas.translate(c.dx, c.dy);
    canvas.rotate(it.rotation);
    final r = Rect.fromCenter(center: Offset.zero, width: it.w * scale + 6, height: it.d * scale + 6);
    final p = Paint()
      ..color = Pal.accent
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6;
    canvas.drawRect(r, p);
    final hy = r.top - 22;
    canvas.drawLine(Offset(0, r.top), Offset(0, hy + 6), p);
    canvas.drawCircle(Offset(0, hy), 6.5, Paint()..color = Colors.white);
    canvas.drawCircle(Offset(0, hy), 6.5, p);
    canvas.drawCircle(Offset(0, hy), 2, Paint()..color = Pal.accent);
    for (final k in [r.topLeft, r.topRight, r.bottomLeft, r.bottomRight]) {
      final kr = Rect.fromCenter(center: k, width: 6, height: 6);
      canvas.drawRect(kr, Paint()..color = Colors.white);
      canvas.drawRect(kr, p);
    }
    canvas.restore();
    _text(canvas, '${(it.w * 100).round()} × ${(it.d * 100).round()} cm', c + rotate(Offset(0, it.d * scale / 2 + 16), 0),
        AppText.narrow(size: 10.5, color: Pal.accentDeep, weight: FontWeight.w600),
        halo: true);
  }

  /// Položaj ručice za rotaciju odabranog objekta (u koordinatama ekrana).
  static Offset rotationHandle(PlacedItem it, double scale, Offset pan) {
    final c = it.pos * scale + pan;
    return c + rotate(Offset(0, -(it.d * scale + 6) / 2 - 22), it.rotation);
  }

  void _nodes(Canvas canvas) {
    if (st.tool != Tool.select && st.tool != Tool.wall) return;
    final selWall = st.selection.kind == SelKind.wall ? plan.wallById(st.selection.id) : null;
    for (final n in plan.nodes.values) {
      final sel = st.selection == Selection(SelKind.node, n.id) || (selWall != null && (selWall.a == n.id || selWall.b == n.id));
      final hov = st.hover == Selection(SelKind.node, n.id);
      if (!sel && !hov && (st.tool != Tool.wall || scale < 25)) continue;
      final p = s(n.pos);
      final r = sel || hov ? 5.0 : 2.6;
      canvas.drawCircle(p, r, Paint()..color = Colors.white);
      canvas.drawCircle(
          p,
          r,
          Paint()
            ..color = sel || hov ? Pal.accent : Pal.muted
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.4);
    }
  }

  // ---------------------------------------------------------------- pregledi
  void _previews(Canvas canvas) {
    final accent = Paint()
      ..color = Pal.accent
      ..strokeWidth = 1.2
      ..style = PaintingStyle.stroke;
    for (final g in st.guides) {
      _dashed(canvas, s(g.$1), s(g.$2), Paint()
        ..color = Pal.accent.withAlpha(150)
        ..strokeWidth = 1);
    }
    if (st.tool == Tool.wall && st.wallStart != null && st.wallEnd != null) {
      final a = st.wallStart!, b = st.wallEnd!;
      final len = (b - a).distance;
      if (len > 0) {
        final dir = (b - a) / len;
        final n = Offset(-dir.dy, dir.dx) * 0.1;
        final q = [s(a + n), s(b + n), s(b - n), s(a - n)];
        canvas.drawPath(Path()..addPolygon(q, true), Paint()..color = Pal.accent.withAlpha(90));
        canvas.drawPath(Path()..addPolygon(q, true), accent);
        _dimLine(canvas, a, b, Offset(-dir.dy, dir.dx), 18, '${fmtM(len)} m', color: Pal.accent, extension: false);
        final ang = (math.atan2(-dir.dy, dir.dx) * 180 / math.pi).round();
        _text(canvas, '${(ang + 360) % 360}°', s(b) + const Offset(18, 18), AppText.narrow(size: 10, color: Pal.accent), halo: true);
      }
    }
    if ((st.tool == Tool.wall || st.tool == Tool.room) && st.cursor != null) {
      final p = s(st.wallEnd ?? st.roomEnd ?? st.cursor!);
      canvas.drawLine(p - const Offset(9, 0), p + const Offset(9, 0), accent);
      canvas.drawLine(p - const Offset(0, 9), p + const Offset(0, 9), accent);
    }
    if (st.typedLength != null && st.cursor != null) {
      final at = s(st.wallEnd ?? st.cursor!) + const Offset(30, -26);
      final tp = _layout('${st.typedLength!.replaceAll('.', ',')} m   Enter', AppText.narrow(size: 13, weight: FontWeight.w700, color: Colors.white));
      final r = Rect.fromCenter(center: at, width: tp.width + 16, height: tp.height + 8);
      canvas.drawRRect(RRect.fromRectAndRadius(r, const Radius.circular(6)), Paint()..color = Pal.accent);
      _paintText(canvas, tp, at);
    }
    if (st.tool == Tool.room && st.roomStart != null && st.roomEnd != null) {
      final r = Rect.fromPoints(s(st.roomStart!), s(st.roomEnd!));
      canvas.drawRect(r, Paint()..color = Pal.accent.withAlpha(30));
      canvas.drawRect(
          r,
          Paint()
            ..color = Pal.accent.withAlpha(140)
            ..style = PaintingStyle.stroke
            ..strokeWidth = math.max(2, 0.2 * scale));
      final wm = (st.roomEnd!.dx - st.roomStart!.dx).abs(), hm = (st.roomEnd!.dy - st.roomStart!.dy).abs();
      _text(canvas, '${fmtM(wm)} × ${fmtM(hm)} m', r.center - const Offset(0, 8),
          AppText.narrow(size: 13, weight: FontWeight.w700, color: Pal.accentDeep),
          halo: true);
      _text(canvas, fmtM2(wm * hm), r.center + const Offset(0, 9), AppText.narrow(size: 12, color: Pal.accentDeep), halo: true);
    }
    _sectionLine(canvas);
    if (st.tool == Tool.measure && st.measureA != null) {
      final b = st.measureB ?? st.cursor;
      if (b != null) {
        final a = st.measureA!;
        final d = b - a;
        final len = d.distance;
        if (len > 0) {
          final u = d / len;
          _dimLine(canvas, a, b, Offset(-u.dy, u.dx), 0, '${fmtM(len)} m', color: Pal.accent, extension: false);
          canvas.drawCircle(s(a), 3.5, Paint()..color = Pal.accent);
          canvas.drawCircle(s(b), 3.5, Paint()..color = Pal.accent);
        }
      }
    }
    if (st.tool == Tool.calibrate && st.calibA != null && st.cursor != null) {
      final p = Paint()
        ..color = Pal.danger
        ..strokeWidth = 1.6;
      canvas.drawLine(s(st.calibA!), s(st.cursor!), p);
      canvas.drawCircle(s(st.calibA!), 4, p);
    }
    if (st.tool == Tool.place && st.placing != null && st.cursor != null) {
      final it = st.placing!;
      _drawItem(canvas, st.cursor!, 0, it.w, it.d, it.shape, Color(it.color), ghost: true);
    }
    if (st.dropGhost != null) {
      final (it, p) = st.dropGhost!;
      _drawItem(canvas, p, 0, it.w, it.d, it.shape, Color(it.color), ghost: true);
    }
  }

  void _walker(Canvas canvas) {
    final w = st.walker;
    if (w == null) return;
    final (pos, yaw) = w;
    final c = s(pos);
    final dir = Offset(math.sin(yaw), -math.cos(yaw));
    final l = rotate(dir, -0.55) * 52, r = rotate(dir, 0.55) * 52;
    final cone = Path()
      ..moveTo(c.dx, c.dy)
      ..lineTo(c.dx + l.dx, c.dy + l.dy)
      ..lineTo(c.dx + r.dx, c.dy + r.dy)
      ..close();
    canvas.drawPath(cone, Paint()..shader = ui.Gradient.radial(c, 52, [Pal.accent.withAlpha(120), Pal.accent.withAlpha(0)]));
    canvas.drawCircle(c, 8, Paint()..color = Colors.white);
    canvas.drawCircle(c, 6, Paint()..color = Pal.accent);
  }

  // ---------------------------------------------------------------- pomoćno
  void _dashed(Canvas canvas, Offset a, Offset b, Paint p, {double dash = 5, double gap = 4}) {
    final d = b - a;
    final len = d.distance;
    if (len == 0) return;
    final u = d / len;
    for (var t = 0.0; t < len; t += dash + gap) {
      canvas.drawLine(a + u * t, a + u * math.min(t + dash, len), p);
    }
  }

  TextPainter _layout(String t, TextStyle style, {double? maxWidth}) => TextPainter(
        text: TextSpan(text: t, style: style),
        textAlign: TextAlign.center,
        textDirection: TextDirection.ltr,
        maxLines: 2,
        ellipsis: '…',
      )..layout(maxWidth: maxWidth ?? double.infinity);

  void _paintText(Canvas canvas, TextPainter tp, Offset at, {double angle = 0, bool halo = false}) {
    canvas.save();
    canvas.translate(at.dx, at.dy);
    if (angle != 0) canvas.rotate(angle);
    final o = Offset(-tp.width / 2, -tp.height / 2);
    if (halo) {
      canvas.drawRRect(RRect.fromRectAndRadius((o & tp.size).inflate(2), const Radius.circular(3)),
          Paint()..color = Colors.white.withAlpha(205));
    }
    tp.paint(canvas, o);
    canvas.restore();
  }

  void _text(Canvas canvas, String t, Offset at, TextStyle style, {bool halo = false, double? maxWidth}) =>
      _paintText(canvas, _layout(t, style, maxWidth: maxWidth), at, halo: halo);

  @override
  bool shouldRepaint(covariant PlanPainter oldDelegate) => true;
}

/// Simboli namještaja u tlocrtu (pogled odozgo), u stilu arhitektonskih blokova.
/// Koordinate su lokalne, u pikselima; stražnja strana objekta je gore (-y).
class ItemSymbols {
  ItemSymbols(this.c, this.w, this.d, this.ppm, this.color, this.shape, {this.preview = false});

  final Canvas c;
  final double w, d;
  final double ppm;
  final Color color;
  final String shape;
  final bool preview;

  late final Rect r = Rect.fromCenter(center: Offset.zero, width: w, height: d);
  late final Paint line = Paint()
    ..color = Pal.inkSoft
    ..style = PaintingStyle.stroke
    ..strokeWidth = preview ? 0.6 : (ppm > 60 ? 1.0 : 0.8);
  late final Paint thin = Paint()
    ..color = Pal.inkSoft.withAlpha(140)
    ..style = PaintingStyle.stroke
    ..strokeWidth = 0.7;
  Paint fillOf(Color col, [double t = 0.2]) => Paint()..color = Color.lerp(Colors.white, col, t)!;
  Paint get fill => fillOf(color);
  double m(double meters) => meters * ppm;

  void box([Rect? rr, double radius = 1.5, Paint? f]) {
    final rect = RRect.fromRectAndRadius(rr ?? r, Radius.circular(radius));
    c.drawRRect(rect, f ?? fill);
    c.drawRRect(rect, line);
  }

  void oval([Rect? rr, Paint? f]) {
    c.drawOval(rr ?? r, f ?? fill);
    c.drawOval(rr ?? r, line);
  }

  void ln(Offset a, Offset b, [Paint? p]) => c.drawLine(a, b, p ?? line);

  void draw() {
    if (w < 2 || d < 2) {
      c.drawRect(r, line);
      return;
    }
    switch (shape) {
      case 'bed':
      case 'bunk':
        box();
        final pillowH = math.min(m(0.42), d * 0.2);
        final double2 = w > m(1.2);
        final pw = double2 ? (w - m(0.18)) / 2 : w - m(0.12);
        final top = r.top + m(0.08);
        final pf = fillOf(Colors.white, 0);
        box(Rect.fromLTWH(r.left + m(0.06), top, pw, pillowH), m(0.06), pf);
        if (double2) box(Rect.fromLTWH(r.right - m(0.06) - pw, top, pw, pillowH), m(0.06), pf);
        final fold = r.top + d * 0.36;
        ln(Offset(r.left, fold), Offset(r.right, fold));
        ln(Offset(r.right - w * 0.3, r.bottom), Offset(r.right, r.bottom - w * 0.3), thin);
        if (shape == 'bunk') c.drawRect(r.deflate(m(0.05)), thin);
      case 'sofa':
        box(r, m(0.08));
        final back = math.min(m(0.2), d * 0.25);
        final arm = math.min(m(0.18), w * 0.2);
        ln(Offset(r.left + arm, r.top + back), Offset(r.right - arm, r.top + back));
        ln(Offset(r.left + arm, r.top + back), Offset(r.left + arm, r.bottom));
        ln(Offset(r.right - arm, r.top + back), Offset(r.right - arm, r.bottom));
        final seat = w - 2 * arm;
        final n = math.max(1, (seat / m(0.7)).round());
        for (var i = 1; i < n; i++) {
          final x = r.left + arm + seat * i / n;
          ln(Offset(x, r.top + back), Offset(x, r.bottom), thin);
        }
      case 'sofa_corner':
        final sd = math.min(m(0.95), d), cw = math.min(m(0.95), w);
        final p = Path()
          ..moveTo(r.left, r.top)
          ..lineTo(r.right, r.top)
          ..lineTo(r.right, r.bottom)
          ..lineTo(r.right - cw, r.bottom)
          ..lineTo(r.right - cw, r.top + sd)
          ..lineTo(r.left, r.top + sd)
          ..close();
        c.drawPath(p, fill);
        c.drawPath(p, line);
        final b = m(0.2), arm = m(0.18);
        ln(Offset(r.left + arm, r.top + b), Offset(r.right - b, r.top + b));
        ln(Offset(r.right - b, r.top + b), Offset(r.right - b, r.bottom));
        ln(Offset(r.left + arm, r.top + b), Offset(r.left + arm, r.top + sd));
        final seat = w - arm - b;
        final n = math.max(1, (seat / m(0.75)).round());
        for (var i = 1; i < n; i++) {
          final x = r.left + arm + seat * i / n;
          if (x < r.right - cw) ln(Offset(x, r.top + b), Offset(x, r.top + sd), thin);
        }
      case 'table':
      case 'island':
        box(r, m(0.02));
        if (shape == 'island') ln(Offset(r.left, r.top + m(0.6)), Offset(r.right, r.top + m(0.6)), thin);
      case 'table_round':
      case 'trampoline':
        oval();
        if (shape == 'trampoline') c.drawOval(r.deflate(m(0.25)), thin);
      case 'rug_round':
        oval(r, fillOf(color, 0.45));
        c.drawOval(r.deflate(m(0.08)), thin);
      case 'chair':
        box(Rect.fromLTRB(r.left + w * 0.05, r.top + d * 0.12, r.right - w * 0.05, r.bottom), m(0.04));
        box(Rect.fromLTRB(r.left, r.top, r.right, r.top + math.max(2, d * 0.14)), m(0.02), fillOf(color, 0.45));
      case 'stool':
        oval();
      case 'wardrobe':
        box(r, 1);
        final y = r.top + d * 0.5;
        _dash(Offset(r.left + m(0.05), y), Offset(r.right - m(0.05), y), thin);
        final n = math.max(2, (w / m(0.12)).floor());
        for (var i = 1; i < n; i += 2) {
          final x = r.left + w * i / n;
          ln(Offset(x - m(0.05), y - d * 0.3), Offset(x + m(0.05), y + d * 0.3), thin);
        }
      case 'dresser':
      case 'tv_stand':
      case 'tall':
      case 'dishwasher':
        box(r, 1);
        ln(Offset(r.left, r.bottom - m(0.04)), Offset(r.right, r.bottom - m(0.04)), thin);
        if (shape == 'dishwasher') ln(r.topLeft, r.bottomRight, thin);
      case 'pouf':
        if ((w - d).abs() < m(0.05)) {
          oval();
        } else {
          box(r, m(0.06));
        }
      case 'bench':
        box(r, m(0.02));
        for (var i = 1; i < 3; i++) {
          ln(Offset(r.left, r.top + d * i / 3), Offset(r.right, r.top + d * i / 3), thin);
        }
      case 'vitrine':
        box(r, 1);
        c.drawRect(r.deflate(m(0.03)), thin);
        ln(Offset(0, r.bottom - m(0.03)), Offset(0, r.top + m(0.03)), thin);
      case 'crib':
        box(r, 1);
        c.drawRect(r.deflate(m(0.04)), thin);
        final bars = math.max(2, (d / m(0.1)).floor());
        for (var i = 1; i < bars; i++) {
          ln(Offset(r.left, r.top + d * i / bars), Offset(r.left + m(0.04), r.top + d * i / bars), thin);
          ln(Offset(r.right - m(0.04), r.top + d * i / bars), Offset(r.right, r.top + d * i / bars), thin);
        }
      case 'shelf':
      case 'box':
        box(r, 1);
        ln(r.topLeft, r.bottomRight, thin);
      case 'kitchen':
      case 'vanity':
        box(r, 1);
        ln(Offset(r.left, r.bottom - m(0.04)), Offset(r.right, r.bottom - m(0.04)), thin);
        if (shape == 'vanity') {
          c.drawOval(Rect.fromCenter(center: Offset(0, m(0.02)), width: math.min(w * 0.6, m(0.5)), height: d * 0.55), line);
        } else if (w >= m(1.7)) {
          final sink = Rect.fromCenter(center: Offset(-w * 0.18, 0), width: m(0.75), height: d * 0.62);
          c.drawRRect(RRect.fromRectAndRadius(sink, Radius.circular(m(0.04))), line);
          ln(Offset(sink.center.dx, sink.top), Offset(sink.center.dx, sink.bottom), thin);
          _hob(Offset(w * 0.22, 0));
        }
      case 'stove':
        box(r, 1);
        _hob(Offset.zero);
      case 'fridge':
        box(r, 1);
        ln(Offset(r.left, r.bottom - m(0.06)), Offset(r.right, r.bottom - m(0.06)));
        ln(Offset(r.left + w * 0.3, r.top + d * 0.3), Offset(r.right - w * 0.3, r.top + d * 0.3), thin);
      case 'washer':
        box(r, m(0.03));
        c.drawCircle(Offset(0, d * 0.05), math.min(w, d) * 0.32, line);
      case 'toilet':
        box(Rect.fromLTRB(r.left, r.top, r.right, r.top + d * 0.3), m(0.03));
        oval(Rect.fromLTRB(r.left + w * 0.06, r.top + d * 0.26, r.right - w * 0.06, r.bottom));
      case 'bath':
        box(r, m(0.06));
        c.drawRRect(RRect.fromRectAndRadius(r.deflate(m(0.07)), Radius.circular(m(0.25))), line);
        c.drawCircle(Offset(r.left + m(0.25), 0), m(0.03), line);
      case 'shower':
        box(r, 1);
        ln(r.topLeft, r.bottomRight, thin);
        ln(r.topRight, r.bottomLeft, thin);
        c.drawCircle(Offset.zero, m(0.04), line);
      case 'tv':
        box(r, 1);
        final sw = math.min(w * 0.8, m(1.45));
        c.drawRect(Rect.fromCenter(center: Offset(0, r.top + m(0.12)), width: sw, height: math.max(2, m(0.05))),
            Paint()..color = Pal.ink);
      case 'radiator':
        box(r, 1);
        final step = math.max(3.0, m(0.05));
        for (var x = r.left + step; x < r.right - 1; x += step) {
          ln(Offset(x, r.top), Offset(x, r.bottom), thin);
        }
      case 'towel_radiator':
        box(r, 1);
        ln(Offset(r.left + 2, r.center.dy), Offset(r.right - 2, r.center.dy), thin);
      case 'ac_indoor':
      case 'ac_outdoor':
      case 'heat_pump':
        box(r, 2);
        if (shape != 'ac_indoor') c.drawCircle(Offset(-w * 0.12, 0), math.min(w * 0.3, d * 0.4), line);
        final tp = TextPainter(
          text: TextSpan(
              text: shape == 'heat_pump' ? 'DT' : 'AC',
              style: AppText.narrow(size: math.max(8, math.min(d * 0.6, 12)), weight: FontWeight.w700, color: const Color(0xFF1F5FA8))),
          textDirection: TextDirection.ltr,
        )..layout();
        tp.paint(c, Offset(shape == 'ac_indoor' ? -tp.width / 2 : w * 0.18 - tp.width / 2, -tp.height / 2));
      case 'boiler':
        c.drawCircle(Offset.zero, math.min(w, d) / 2, fillOf(color, 0.5));
        c.drawCircle(Offset.zero, math.min(w, d) / 2, line);
        final tb = TextPainter(
          text: TextSpan(text: 'B', style: AppText.narrow(size: math.max(8, math.min(w, d) * 0.45), weight: FontWeight.w700, color: Pal.inkSoft)),
          textDirection: TextDirection.ltr,
        )..layout();
        tb.paint(c, Offset(-tb.width / 2, -tb.height / 2));
      case 'drain_stack':
        box(r, 1);
        c.drawCircle(Offset.zero, math.min(w, d) * 0.3, line);
        c.drawCircle(Offset.zero, math.min(w, d) * 0.12, Paint()..color = const Color(0xFF8A6A3A));
      case 'floor_drain':
        c.drawRect(r, fillOf(const Color(0xFFB9BDC0), 0.6));
        c.drawRect(r, line);
        if (w > d * 2) {
          for (var x = r.left + 3; x < r.right - 2; x += 4) {
            ln(Offset(x, r.top + 1), Offset(x, r.bottom - 1), thin);
          }
        } else {
          ln(r.topLeft, r.bottomRight, thin);
          ln(r.topRight, r.bottomLeft, thin);
          c.drawCircle(Offset.zero, math.min(w, d) * 0.2, line);
        }
      case 'water_manifold':
        box(r, 1);
        final tv = TextPainter(
          text: TextSpan(text: 'V', style: AppText.narrow(size: math.max(8, math.min(w, d * 3) * 0.3), weight: FontWeight.w700, color: const Color(0xFF2F6FA8))),
          textDirection: TextDirection.ltr,
        )..layout();
        tv.paint(c, Offset(-tv.width / 2, -tv.height / 2));
      case 'manhole':
        c.drawRect(r, fillOf(color, 0.55));
        c.drawRect(r, line);
        c.drawCircle(Offset.zero, math.min(w, d) * 0.35, line);
        ln(Offset(-w * 0.2, 0), Offset(w * 0.2, 0), thin);
      case 'wood_stove':
        box(r, 2);
        c.drawCircle(Offset(0, -d * 0.15), math.min(w, d) * 0.16, line);
        ln(Offset(r.left + w * 0.2, r.bottom - 2), Offset(r.right - w * 0.2, r.bottom - 2), line);
      case 'socket':
      case 'socket_double':
      case 'socket_high':
      case 'switch':
      case 'tv_socket':
      case 'lan_socket':
      case 'light_point':
        // simboli elektroinstalacija (uvijek čitljive veličine); stražnja strana je uz zid (gore)
        const el = Color(0xFF1F5FA8);
        final ep = Paint()
          ..color = el
          ..strokeWidth = 1.4
          ..style = PaintingStyle.stroke;
        final ef = Paint()..color = el;
        final rr = math.max(6.0, math.min(w, d) * 0.7);
        final top = r.top;
        switch (shape) {
          case 'light_point':
            c.drawCircle(Offset.zero, rr, Paint()..color = Colors.white);
            c.drawCircle(Offset.zero, rr, ep);
            final k = rr * 0.7;
            ln(Offset(-k, -k), Offset(k, k), ep);
            ln(Offset(k, -k), Offset(-k, k), ep);
          case 'switch':
            final cc = Offset(0, top + rr);
            c.drawCircle(cc, rr * 0.55, ef);
            ln(cc, cc + Offset(rr * 1.2, rr * 1.2), ep);
            ln(cc + Offset(rr * 1.2, rr * 1.2), cc + Offset(rr * 1.6, rr * 0.8), ep);
          case 'tv_socket':
          case 'lan_socket':
            final box2 = Rect.fromCenter(center: Offset(0, top + rr * 0.8), width: rr * 2.2, height: rr * 1.6);
            c.drawRect(box2, Paint()..color = Colors.white);
            c.drawRect(box2, ep);
            final tp = TextPainter(
              text: TextSpan(text: shape == 'tv_socket' ? 'TV' : 'LAN', style: AppText.narrow(size: rr * 0.85, weight: FontWeight.w700, color: el)),
              textDirection: TextDirection.ltr,
            )..layout();
            tp.paint(c, box2.center - Offset(tp.width / 2, tp.height / 2));
          default:
            // utičnica: polukrug s crtom prema zidu (dvostruka: dvije crte, visoka: puni polukrug)
            final cc = Offset(0, top);
            final arc = Rect.fromCircle(center: cc, radius: rr);
            if (shape == 'socket_high') c.drawArc(arc, 0, math.pi, true, ef);
            c.drawArc(arc, 0, math.pi, false, ep);
            ln(Offset(-rr, top), Offset(rr, top), ep);
            if (shape == 'socket_double') {
              ln(Offset(-rr * 0.35, top + rr), Offset(-rr * 0.35, top + rr * 1.7), ep);
              ln(Offset(rr * 0.35, top + rr), Offset(rr * 0.35, top + rr * 1.7), ep);
            } else {
              ln(Offset(0, top + rr), Offset(0, top + rr * 1.7), ep);
            }
        }
      case 'dormer':
        // krovna kućica: obris (isprekidano, iznad presjeka), sljeme i zabat sprijeda (dolje = prednja strana)
        final dr = Rect.fromCenter(center: Offset.zero, width: w, height: d);
        c.drawRect(dr, fillOf(const Color(0xFFE9E1D4), 0.35));
        final dd = Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = Pal.ink;
        for (final (a, b) in [(dr.topLeft, dr.bottomLeft), (dr.topRight, dr.bottomRight), (dr.topLeft, dr.topRight)]) {
          final len = (b - a).distance;
          final nn = math.max(2, (len / 6).floor());
          for (var i = 0; i < nn; i += 2) {
            c.drawLine(Offset.lerp(a, b, i / nn)!, Offset.lerp(a, b, math.min(1.0, (i + 1) / nn))!, dd);
          }
        }
        c.drawLine(dr.bottomLeft, dr.bottomRight, line);
        ln(Offset(0, dr.top), Offset(0, dr.bottom), thin);
        ln(dr.bottomLeft, Offset(0, dr.bottom - math.min(w / 2, d / 3)), thin);
        ln(dr.bottomRight, Offset(0, dr.bottom - math.min(w / 2, d / 3)), thin);
      case 'roof_window':
        // krovni prozor: isprekidani pravokutnik (iznad ravnine presjeka) s dijagonalom
        final rwR = Rect.fromCenter(center: Offset.zero, width: w, height: d);
        c.drawRect(rwR, fillOf(const Color(0xFFCFE3F2), 0.45));
        final rwDash = Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = Pal.ink;
        final rwEdges = [(rwR.topLeft, rwR.topRight), (rwR.topRight, rwR.bottomRight), (rwR.bottomRight, rwR.bottomLeft), (rwR.bottomLeft, rwR.topLeft)];
        for (final (a, b) in rwEdges) {
          final len = (b - a).distance;
          final rwN = math.max(2, (len / 6).floor());
          for (var i = 0; i < rwN; i += 2) {
            c.drawLine(Offset.lerp(a, b, i / rwN)!, Offset.lerp(a, b, math.min(1.0, (i + 1) / rwN))!, rwDash);
          }
        }
        ln(rwR.topLeft, rwR.bottomRight, thin);
        ln(rwR.topRight, rwR.bottomLeft, thin);
      case 'chandelier':
      case 'chandelier_ring':
      case 'ceiling_light':
      case 'pendant':
        // stropna rasvjeta: isprekidani krug (iznad ravnine presjeka) i križ
        final rad = math.min(w, d) / 2;
        c.drawCircle(Offset.zero, rad, fillOf(const Color(0xFFF3E4B8), 0.35));
        final dash = Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = Pal.ink;
        for (var i = 0; i < 16; i += 2) {
          c.drawArc(Rect.fromCircle(center: Offset.zero, radius: rad), i * math.pi / 8, math.pi / 8, false, dash);
        }
        final k = rad * 0.7;
        ln(Offset(-k, -k), Offset(k, k), thin);
        ln(Offset(k, -k), Offset(-k, k), thin);
        if (shape == 'chandelier') {
          for (var i = 0; i < 6; i++) {
            final a = i * math.pi / 3;
            c.drawCircle(Offset(math.sin(a), math.cos(a)) * rad * 0.8, math.max(1.5, rad * 0.08), line);
          }
        }
      case 'pendant_row':
        final dash2 = Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = Pal.ink;
        ln(Offset(r.left + w * 0.05, 0), Offset(r.right - w * 0.05, 0), thin);
        final pr = math.min(d / 2, w / 7);
        for (var i = 0; i < 3; i++) {
          final x = -w * 0.35 + i * w * 0.35;
          c.drawCircle(Offset(x, 0), pr, fillOf(const Color(0xFFF3E4B8), 0.35));
          c.drawCircle(Offset(x, 0), pr, dash2);
        }
      case 'wall_lamp':
        c.drawArc(Rect.fromCenter(center: Offset(0, r.top), width: w, height: d * 2), 0, math.pi, true, fillOf(const Color(0xFFF3E4B8), 0.6));
        c.drawArc(Rect.fromCenter(center: Offset(0, r.top), width: w, height: d * 2), 0, math.pi, true, line);
      case 'table_lamp':
        oval(r, fillOf(const Color(0xFFF3E4B8), 0.6));
        c.drawCircle(Offset.zero, math.min(w, d) * 0.15, line);
      case 'lamp_arc':
        // baza straga, luk do kupole naprijed
        final base = Offset(0, r.top + m(0.18));
        c.drawCircle(base, m(0.18), fillOf(color, 0.5));
        c.drawCircle(base, m(0.18), line);
        final tip = Offset(0, r.bottom - m(0.2));
        ln(base, tip, line);
        c.drawCircle(tip, m(0.2), fillOf(const Color(0xFFF3E4B8), 0.6));
        c.drawCircle(tip, m(0.2), line);
      case 'lamp':
        oval(r, fillOf(const Color(0xFFF3E4B8), 0.6));
        ln(Offset(r.left, 0), Offset(r.right, 0), thin);
        ln(Offset(0, r.top), Offset(0, r.bottom), thin);
      case 'plant':
        oval(r, fillOf(color, 0.35));
        for (var i = 0; i < 6; i++) {
          final a = i * math.pi / 3;
          ln(Offset.zero, Offset(math.cos(a), math.sin(a)) * (math.min(w, d) * 0.42), thin);
        }
      case 'rug':
        c.drawRect(r, fillOf(color, 0.45));
        c.drawRect(r.deflate(m(0.06)), thin);
      case 'terrace':
      case 'terrace_wood':
      case 'terrace_tile':
        c.drawRect(r, fillOf(color, 0.35));
        c.drawRect(r, line);
        // fuge ploča / daske
        final step = shape == 'terrace_wood' ? math.max(3.0, w / 20) : math.max(6.0, w / 8);
        for (var x = r.left + step; x < r.right - 1; x += step) {
          ln(Offset(x, r.top), Offset(x, r.bottom), thin);
        }
        if (shape != 'terrace_wood') {
          for (var y = r.top + step; y < r.bottom - 1; y += step) {
            ln(Offset(r.left, y), Offset(r.right, y), thin);
          }
        }
      case 'terrace_roof':
      case 'terrace_glass':
      case 'pergola':
        // nadstrešnica je iznad presjeka: isprekidani obris, stupovi sprijeda
        final tp = Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1
          ..color = Pal.ink;
        for (final (a, b) in [(r.topLeft, r.topRight), (r.topRight, r.bottomRight), (r.bottomRight, r.bottomLeft), (r.bottomLeft, r.topLeft)]) {
          final len = (b - a).distance;
          final nn = math.max(2, (len / 6).floor());
          for (var i = 0; i < nn; i += 2) {
            c.drawLine(Offset.lerp(a, b, i / nn)!, Offset.lerp(a, b, math.min(1.0, (i + 1) / nn))!, tp);
          }
        }
        final ps = math.max(3.0, math.min(w, d) * 0.05);
        for (final x in [r.left + ps, r.right - ps]) {
          c.drawRect(Rect.fromCenter(center: Offset(x, r.bottom - ps), width: ps * 1.6, height: ps * 1.6), Paint()..color = Pal.ink);
        }
        if (shape == 'pergola') {
          for (var x = r.left + 6; x < r.right; x += math.max(6.0, w / 10)) {
            ln(Offset(x, r.top), Offset(x, r.bottom), thin);
          }
        }
      case 'chimney':
        // zidani dimnjak: puni okvir i šrafirana dimovodna cijev
        box(r, 1);
        final inner = r.deflate(math.min(w, d) * 0.22);
        c.drawRect(inner, line);
        c.save();
        c.clipRect(inner);
        for (var x = inner.left - inner.height; x < inner.right; x += 3) {
          c.drawLine(Offset(x, inner.bottom), Offset(x + inner.height, inner.top), thin);
        }
        c.restore();
      case 'fireplace_modern':
        box(r, 1);
        c.drawRect(Rect.fromLTRB(r.left + w * 0.1, r.bottom - d * 0.45, r.right - w * 0.1, r.bottom), line);
        ln(Offset(r.left + w * 0.1, r.bottom - d * 0.2), Offset(r.right - w * 0.1, r.bottom - d * 0.2), thin);
      case 'fireplace':
        box(r, 1);
        final p = Path()
          ..moveTo(r.left + w * 0.2, r.bottom)
          ..lineTo(r.left + w * 0.3, r.top + d * 0.3)
          ..lineTo(r.right - w * 0.3, r.top + d * 0.3)
          ..lineTo(r.right - w * 0.2, r.bottom);
        c.drawPath(p, line);
      case 'stairs_l':
        // prvi krak uz desni rub (odozdo prema gore), podest gore desno, drugi krak ulijevo
        final fw = m(stairLFlight(w / ppm, d / ppm));
        final p = Path()
          ..moveTo(r.right - fw, r.bottom)
          ..lineTo(r.right, r.bottom)
          ..lineTo(r.right, r.top)
          ..lineTo(r.left, r.top)
          ..lineTo(r.left, r.top + fw)
          ..lineTo(r.right - fw, r.top + fw)
          ..close();
        c.drawPath(p, fillOf(color, 0.25));
        c.drawPath(p, line);
        final st = m(0.27);
        for (var y = r.bottom - st; y > r.top + fw + 2; y -= st) {
          ln(Offset(r.right - fw, y), Offset(r.right, y), thin);
        }
        ln(Offset(r.right - fw, r.top + fw), Offset(r.right - fw, r.top), thin); // podest
        for (var x = r.right - fw - st; x > r.left + 2; x -= st) {
          ln(Offset(x, r.top), Offset(x, r.top + fw), thin);
        }
        final ax = r.right - fw / 2, ay = r.top + fw / 2;
        ln(Offset(ax, r.bottom - m(0.15)), Offset(ax, ay));
        ln(Offset(ax, ay), Offset(r.left + m(0.2), ay));
        ln(Offset(r.left + m(0.2), ay), Offset(r.left + m(0.4), ay - m(0.12)));
        ln(Offset(r.left + m(0.2), ay), Offset(r.left + m(0.4), ay + m(0.12)));
      case 'stairs_spiral':
        final rad = math.min(w, d) / 2;
        c.drawCircle(Offset.zero, rad, fillOf(color, 0.25));
        c.drawCircle(Offset.zero, rad, line);
        c.drawCircle(Offset.zero, m(0.06), line);
        const n = 15;
        const sweep = math.pi * 1.5;
        // kut u engineu mjeri se od +z (dolje na tlocrtu) prema +x
        Offset at(double a, double rr) => Offset(rr * math.sin(a), rr * math.cos(a));
        for (var i = 0; i <= n; i++) {
          final a = sweep * i / n;
          ln(at(a, m(0.06)), at(a, rad), thin);
        }
        final arc = Path();
        for (var i = 0; i <= 24; i++) {
          final q = at(sweep * i / 24, rad * 0.62);
          if (i == 0) {
            arc.moveTo(q.dx, q.dy);
          } else {
            arc.lineTo(q.dx, q.dy);
          }
        }
        c.drawPath(arc, line);
        final tip = at(sweep, rad * 0.62), back = at(sweep - 0.25, rad * 0.62);
        final dir = (tip - back) / (tip - back).distance;
        final nrm = Offset(-dir.dy, dir.dx);
        ln(tip, tip - dir * m(0.2) + nrm * m(0.1));
        ln(tip, tip - dir * m(0.2) - nrm * m(0.1));
      case 'stairs':
        box(r, 1);
        final steps = math.max(2, (d / m(0.28)).floor());
        for (var i = 1; i < steps; i++) {
          final y = r.top + d * i / steps;
          ln(Offset(r.left, y), Offset(r.right, y), thin);
        }
        ln(Offset(0, r.bottom - m(0.15)), Offset(0, r.top + m(0.2)));
        ln(Offset(0, r.top + m(0.2)), Offset(-m(0.12), r.top + m(0.4)));
        ln(Offset(0, r.top + m(0.2)), Offset(m(0.12), r.top + m(0.4)));
      case 'tree':
      case 'cypress':
        final rad = math.min(w, d) / 2;
        final p = Path();
        final n = shape == 'tree' ? 11 : 7;
        for (var i = 0; i <= n; i++) {
          final a = i * 2 * math.pi / n;
          final pt = Offset(math.cos(a), math.sin(a)) * rad;
          if (i == 0) {
            p.moveTo(pt.dx, pt.dy);
          } else {
            p.arcToPoint(pt, radius: Radius.circular(rad * 0.35), clockwise: true);
          }
        }
        c.drawPath(p, fillOf(color, 0.4));
        c.drawPath(
            p,
            Paint()
              ..color = Color.lerp(color, Pal.ink, 0.3)!
              ..style = PaintingStyle.stroke
              ..strokeWidth = 0.9);
        c.drawCircle(Offset.zero, math.max(1.5, rad * 0.08), Paint()..color = Color.lerp(color, Pal.ink, 0.4)!);
      case 'hedge':
        box(r, math.min(w, d) / 2, fillOf(color, 0.42));
      case 'flowerbed':
        box(r, 2, fillOf(color, 0.35));
        final rnd = math.Random(7);
        final count = (w * d / 140).clamp(3, 40).toInt();
        const petals = [Color(0xFFD9667A), Color(0xFFE8C04A), Color(0xFF8E6BC6)];
        for (var i = 0; i < count; i++) {
          c.drawCircle(Offset((rnd.nextDouble() - .5) * w * .85, (rnd.nextDouble() - .5) * d * .7), math.max(1.5, m(0.05)),
              Paint()..color = petals[i % 3]);
        }
      case 'fence':
        ln(Offset(r.left, 0), Offset(r.right, 0), Paint()
          ..color = Pal.inkSoft
          ..strokeWidth = 1.6);
        final n = math.max(1, (w / m(1)).round());
        for (var i = 0; i <= n; i++) {
          c.drawRect(Rect.fromCenter(center: Offset(r.left + w * i / n, 0), width: math.max(3, m(0.08)), height: math.max(3, m(0.08))),
              Paint()..color = Pal.inkSoft);
        }
      case 'pool':
        box(r, m(0.1), Paint()..color = Pal.water);
        c.drawRRect(RRect.fromRectAndRadius(r.deflate(m(0.12)), Radius.circular(m(0.08))), thin);
        final stp = Rect.fromLTWH(r.right - m(1.2), r.top + m(0.12), m(1.0), m(0.6));
        for (var i = 1; i < 3; i++) {
          ln(Offset(stp.left, stp.top + stp.height * i / 3), Offset(stp.right, stp.top + stp.height * i / 3), thin);
        }
      case 'deck':
        box(r, 0, fillOf(color, 0.35));
        final n = math.max(2, (d / m(0.15)).floor());
        for (var i = 1; i < n; i++) {
          ln(Offset(r.left, r.top + d * i / n), Offset(r.right, r.top + d * i / n), thin);
        }
      case 'balcony':
      case 'balcony_rail':
      case 'balcony_wall':
        // ploča balkona; ograda na tri strane (stražnja strana je uz zid)
        box(r, 0, fillOf(color, 0.45));
        final step = m(0.4);
        if (step > 5) {
          for (var x = r.left + step; x < r.right; x += step) {
            ln(Offset(x, r.top), Offset(x, r.bottom), thin);
          }
        }
        final rt = math.max(2.0, m(shape == 'balcony_wall' ? 0.12 : 0.05));
        final rail = Paint()
          ..color = Pal.ink
          ..strokeWidth = rt
          ..strokeCap = StrokeCap.square;
        ln(r.topLeft, r.bottomLeft, rail);
        ln(r.bottomLeft, r.bottomRight, rail);
        ln(r.bottomRight, r.topRight, rail);
      case 'path':
        box(r, 0, fillOf(color, 0.5));
        final step = m(0.5);
        if (step > 4) {
          for (var y = r.top + step; y < r.bottom; y += step) {
            ln(Offset(r.left, y), Offset(r.right, y), thin);
          }
          for (var x = r.left + step; x < r.right; x += step) {
            ln(Offset(x, r.top), Offset(x, r.bottom), thin);
          }
        }
      case 'carport':
        _dash(r.topLeft, r.topRight, line);
        _dash(r.topRight, r.bottomRight, line);
        _dash(r.bottomRight, r.bottomLeft, line);
        _dash(r.bottomLeft, r.topLeft, line);
        for (final k in [r.topLeft, r.topRight, r.bottomLeft, r.bottomRight]) {
          c.drawRect(Rect.fromCenter(center: k, width: math.max(3, m(0.14)), height: math.max(3, m(0.14))),
              Paint()..color = Pal.inkSoft);
        }
      case 'shed':
        box(r, 0, fillOf(color, 0.3));
        ln(Offset(r.left, 0), Offset(r.right, 0));
      case 'swing':
        ln(Offset(r.left, r.top), Offset(r.left, r.bottom));
        ln(Offset(r.right, r.top), Offset(r.right, r.bottom));
        ln(Offset(r.left, 0), Offset(r.right, 0), Paint()
          ..color = Pal.inkSoft
          ..strokeWidth = 1.6);
        box(Rect.fromCenter(center: Offset(-w * 0.2, 0), width: m(0.45), height: m(0.2)));
        box(Rect.fromCenter(center: Offset(w * 0.2, 0), width: m(0.45), height: m(0.2)));
      case 'grill':
        box(r, m(0.04));
        c.drawCircle(Offset(-w * 0.15, 0), math.min(w, d) * 0.35, line);
      case 'lounger':
        box(r, m(0.04));
        ln(Offset(r.left, r.top + d * 0.32), Offset(r.right, r.top + d * 0.32));
      case 'umbrella':
        final rad = math.min(w, d) / 2;
        final p = Path();
        for (var i = 0; i < 8; i++) {
          final a = i * math.pi / 4 + math.pi / 8;
          final pt = Offset(math.cos(a), math.sin(a)) * rad;
          if (i == 0) {
            p.moveTo(pt.dx, pt.dy);
          } else {
            p.lineTo(pt.dx, pt.dy);
          }
        }
        p.close();
        c.drawPath(p, fillOf(color, 0.5));
        c.drawPath(p, line);
        for (var i = 0; i < 8; i++) {
          final a = i * math.pi / 4 + math.pi / 8;
          ln(Offset.zero, Offset(math.cos(a), math.sin(a)) * rad, thin);
        }
      // ---------------------------------------------------------------- dekoracija i dodatna oprema
      case 'mirror':
      case 'mirror_round':
      case 'wall_art':
      case 'wall_clock':
      case 'wall_shelf':
        // zidni predmet: tanka traka uz zid
        c.drawRect(r, fillOf(color, shape == 'mirror' ? 0.25 : 0.5));
        c.drawRect(r, line);
        if (shape == 'mirror') ln(Offset(r.left + w * 0.2, r.bottom), Offset(r.left + w * 0.35, r.top), thin);
      case 'mirror_cabinet':
      case 'wall_cabinet':
      case 'hood':
        // iznad visine očišta – isprekidano
        for (final e in [(r.topLeft, r.topRight), (r.topRight, r.bottomRight), (r.bottomRight, r.bottomLeft), (r.bottomLeft, r.topLeft)]) {
          _dash(e.$1, e.$2, line);
        }
        if (shape == 'hood') {
          _dash(r.topLeft, r.bottomRight, thin);
          _dash(r.topRight, r.bottomLeft, thin);
        } else {
          _dash(Offset(r.left, r.bottom - m(0.03)), Offset(r.right, r.bottom - m(0.03)), thin);
        }
      case 'curtain':
      case 'curtain_sheer':
        ln(Offset(r.left, r.top + m(0.02)), Offset(r.right, r.top + m(0.02)), thin);
        final wave = Path()..moveTo(r.left, r.center.dy);
        final n = math.max(4, (w / m(0.08)).round());
        for (var i = 0; i < n; i++) {
          final x0 = r.left + w * i / n, x1 = r.left + w * (i + 1) / n;
          wave.quadraticBezierTo((x0 + x1) / 2, r.center.dy + (i.isEven ? -1 : 1) * d * 0.35, x1, r.center.dy);
        }
        c.drawPath(wave, Paint()
          ..color = Color.lerp(Pal.inkSoft, color, 0.4)!
          ..style = PaintingStyle.stroke
          ..strokeWidth = shape == 'curtain' ? 1.4 : 0.8);
      case 'mirror_floor':
        box(Rect.fromLTRB(r.left, r.top, r.right, r.top + math.max(3, d * 0.25)), 1, fillOf(color, 0.3));
        ln(Offset(r.left, r.top), Offset(r.left + w * 0.1, r.bottom), thin);
        ln(Offset(r.right, r.top), Offset(r.right - w * 0.1, r.bottom), thin);
      case 'vase':
      case 'basket':
        oval(r, fillOf(color, 0.4));
        c.drawCircle(Offset.zero, math.min(w, d) * 0.2, thin);
      case 'decor_set':
      case 'small_appliances':
        for (var i = 0; i < 3; i++) {
          final cw = w / 3;
          final rr = Rect.fromLTWH(r.left + i * cw + cw * 0.12, r.top + d * 0.15, cw * 0.76, d * 0.7);
          i == 1 ? box(rr, 1, fillOf(color, 0.4)) : oval(rr, fillOf(color, 0.3));
        }
      case 'screen':
        final p = Path()..moveTo(r.left, r.top + d * 0.25);
        for (var i = 1; i <= 3; i++) {
          p.lineTo(r.left + w * i / 3, i.isOdd ? r.bottom - d * 0.25 : r.top + d * 0.25);
        }
        c.drawPath(p, Paint()
          ..color = Pal.inkSoft
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.2);
      case 'coat_rack':
        oval(r.deflate(w * 0.1), fillOf(color, 0.3));
        for (var i = 0; i < 6; i++) {
          final a = i * math.pi / 3;
          ln(Offset.zero, Offset(math.cos(a), math.sin(a)) * (w * 0.45), thin);
        }
      case 'shower_walkin':
        c.drawRect(r, fillOf(const Color(0xFFDDE9EC), 0.6));
        c.drawRect(r, line);
        ln(Offset(r.right - 1.5, r.top), Offset(r.right - 1.5, r.top + d * 0.75), Paint()
          ..color = const Color(0xFF6FA8BC)
          ..strokeWidth = 2.5);
        c.drawCircle(Offset(0, r.top + m(0.25)), m(0.1), thin);
        c.drawRect(Rect.fromCenter(center: Offset.zero, width: m(0.14), height: m(0.1)), thin);
      case 'bath_free':
        oval(r, fillOf(Colors.white, 0));
        c.drawOval(r.deflate(m(0.07)), thin);
        c.drawCircle(Offset(r.left - m(0.12), 0), m(0.03), line);
      case 'bidet':
        box(Rect.fromLTRB(r.left, r.top, r.right, r.top + d * 0.22), 1);
        oval(Rect.fromLTRB(r.left + w * 0.05, r.top + d * 0.18, r.right - w * 0.05, r.bottom), fillOf(Colors.white, 0));
        c.drawCircle(Offset(0, r.top + d * 0.45), math.min(w, d) * 0.06, thin);
      case 'oven_tall':
        box(r, 1);
        ln(Offset(r.left, r.bottom - m(0.04)), Offset(r.right, r.bottom - m(0.04)), thin);
        c.drawRect(Rect.fromLTRB(r.left + w * 0.15, r.top + d * 0.25, r.right - w * 0.15, r.bottom - d * 0.2), thin);
      case 'garden_light':
        c.drawCircle(Offset.zero, math.min(w, d) * 0.45, fillOf(const Color(0xFFF3E4B8), 0.7));
        c.drawCircle(Offset.zero, math.min(w, d) * 0.45, line);
        ln(Offset(-w * 0.3, 0), Offset(w * 0.3, 0), thin);
        ln(Offset(0, -d * 0.3), Offset(0, d * 0.3), thin);
      case 'gazebo':
        c.drawRect(r, fillOf(color, 0.18));
        c.drawRect(r, line);
        ln(r.topLeft, r.bottomRight, thin);
        ln(r.topRight, r.bottomLeft, thin);
        for (final o in [r.topLeft, r.topRight, r.bottomLeft, r.bottomRight]) {
          c.drawRect(Rect.fromCenter(center: o + Offset(o.dx < 0 ? m(0.1) : -m(0.1), o.dy < 0 ? m(0.1) : -m(0.1)), width: m(0.12), height: m(0.12)), fillOf(color, 0.7));
        }
      case 'hot_tub':
        box(r, m(0.1), fillOf(color, 0.4));
        box(r.deflate(m(0.12)), m(0.25), fillOf(const Color(0xFF6FC6E0), 0.6));
      case 'garden_shower':
        c.drawRect(r, fillOf(color, 0.2));
        c.drawRect(r, line);
        c.drawCircle(Offset.zero, math.min(w, d) * 0.14, line);
      case 'fire_pit':
      case 'fountain':
        oval(r, fillOf(color, 0.45));
        c.drawOval(r.deflate(math.min(w, d) * 0.14), fillOf(shape == 'fire_pit' ? const Color(0xFFFF8A3D) : const Color(0xFF6FB6CC), 0.5));
        c.drawOval(r.deflate(math.min(w, d) * 0.14), thin);
      case 'sandbox':
      case 'raised_bed':
        c.drawRect(r, fillOf(color, 0.45));
        c.drawRect(r, line);
        c.drawRect(r.deflate(math.max(2, m(0.06))), fillOf(shape == 'sandbox' ? const Color(0xFFE6D2A0) : const Color(0xFF5E8A4A), 0.6));
      case 'planter':
        c.drawRect(r, fillOf(color, 0.4));
        c.drawRect(r, line);
        c.drawCircle(Offset.zero, math.min(w, d) * 0.4, fillOf(const Color(0xFF5F7F4A), 0.55));
      case 'shrub':
      case 'shrub_flower':
        final p = Path();
        const k = 9;
        for (var i = 0; i <= k; i++) {
          final a = i * 2 * math.pi / k;
          final pt = Offset(math.cos(a) * w / 2, math.sin(a) * d / 2);
          if (i == 0) {
            p.moveTo(pt.dx, pt.dy);
          } else {
            final a0 = (i - 0.5) * 2 * math.pi / k;
            p.quadraticBezierTo(math.cos(a0) * w * 0.62, math.sin(a0) * d * 0.62, pt.dx, pt.dy);
          }
        }
        c.drawPath(p, fillOf(color, 0.5));
        c.drawPath(p, line);
        if (shape == 'shrub_flower') {
          for (var i = 0; i < 5; i++) {
            final a = i * 1.3;
            c.drawCircle(Offset(math.cos(a) * w * 0.22, math.sin(a) * d * 0.22), math.max(1.2, m(0.04)), fillOf(const Color(0xFFD94F8C), 0.8));
          }
        }
      case 'hammock':
        for (final y in [r.top + m(0.05), r.bottom - m(0.05)]) {
          c.drawCircle(Offset(0, y), math.max(2, m(0.05)), fillOf(Pal.inkSoft, 0.6));
        }
        final hp = Path()
          ..moveTo(0, r.top + m(0.15))
          ..quadraticBezierTo(w * 0.5, 0, 0, r.bottom - m(0.15))
          ..quadraticBezierTo(-w * 0.5, 0, 0, r.top + m(0.15));
        c.drawPath(hp, fillOf(color, 0.45));
        c.drawPath(hp, line);
      case 'bins':
        final n = math.max(1, (w / m(0.62)).round());
        for (var i = 0; i < n; i++) {
          final cw = w / n;
          box(Rect.fromLTWH(r.left + i * cw + 1, r.top, cw - 2, d), 1,
              fillOf(const [Color(0xFF3F6B3A), Color(0xFF2F5A8A), Color(0xFFD9B25A), Color(0xFF5A5A5A)][i % 4], 0.45));
        }
      case 'mailbox':
        box(r, 1, fillOf(color, 0.5));
      case 'car':
        box(r, m(0.35), fillOf(color, 0.45));
        final ws = r.top + d * 0.3, rs = r.bottom - d * 0.22;
        box(Rect.fromLTRB(r.left + w * 0.12, ws, r.right - w * 0.12, rs), m(0.15), fillOf(Pal.ink, 0.15));
      default:
        box();
    }
  }

  void _hob(Offset center) {
    final rr = math.min(m(0.075), math.min(w, d) * 0.15);
    for (final o in const [Offset(-1, -1), Offset(1, -1), Offset(-1, 1), Offset(1, 1)]) {
      c.drawCircle(center + o * m(0.13), rr, line);
    }
  }

  void _dash(Offset a, Offset b, Paint p) {
    final dv = b - a;
    final len = dv.distance;
    if (len == 0) return;
    final u = dv / len;
    for (var t = 0.0; t < len; t += 7) {
      c.drawLine(a + u * t, a + u * math.min(t + 4, len), p);
    }
  }
}
