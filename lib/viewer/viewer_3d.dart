import 'dart:async';

import 'package:flutter/material.dart';
import 'package:web/web.dart' as web;

import '../app/theme.dart';
import '../models/catalog.dart';
import '../models/geometry.dart';
import '../models/solar.dart';
import '../state/plan_controller.dart';
import '../ui/common.dart';
import '../ui/web_files.dart';
import 'engine_bridge.dart';

/// Izvana (orbit), treće lice (lik) i prvo lice (šetnja).
enum ViewMode3D { orbit, third, walk }

class Viewer3D extends StatefulWidget {
  const Viewer3D({super.key, required this.c, this.compact = false});
  final PlanController c;
  final bool compact;

  @override
  State<Viewer3D> createState() => _Viewer3DState();
}

class _Viewer3DState extends State<Viewer3D> {
  static ViewMode3D _mode = ViewMode3D.orbit;
  static double _hour = 15;
  static int _doy = dayOfYear(DateTime.now());
  static int _gsDoy = 0;
  // klik na plutajuću ploču ne smije označiti objekt u 3D prikazu ispod nje
  DateTime _panelDown = DateTime(2000);
  Timer? _play;
  final engine = Engine3D.instance;
  int _sentRevision = -1;
  Selection _sentSel = Selection.none;
  Timer? _debounce;
  bool _timeOpen = false;
  bool _measure = false;
  static bool _showAll = false;

  PlanController get c => widget.c;

  @override
  void initState() {
    super.initState();
    c.addListener(_onPlanChanged);
    engine.addListener(_onEngine);
  }

  @override
  void dispose() {
    c.removeListener(_onPlanChanged);
    engine.removeListener(_onEngine);
    _debounce?.cancel();
    _play?.cancel();
    c.walker.value = null;
    super.dispose();
  }

  void _onPlanChanged() {
    if (c.selection != _sentSel) {
      _sentSel = c.selection;
      engine.setSelection(c.selection);
    }
    if (c.revision == _sentRevision) return;
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 30), _push);
  }

  Widget _panel({required Widget child, EdgeInsets padding = const EdgeInsets.all(4), double radius = 12}) => Listener(
        onPointerDown: (_) => _panelDown = DateTime.now(),
        child: FloatPanel(padding: padding, radius: radius, child: child),
      );

  void _setSun(double h, [int? doy]) {
    setState(() {
      _hour = h;
      if (doy != null) _doy = doy;
    });
    engine.setTime(_hour, _doy);
  }

  /// Dan u pokretu: sunce od izlaska do zalaska u ~20 sekundi (sjene se pomiču).
  void _togglePlay() {
    if (_play != null) {
      _play!.cancel();
      setState(() => _play = null);
      return;
    }
    final st = c.plan.site;
    final rs = st.hasLocation ? sunriseSunset(st.lat!, st.lon!, _doy) : null;
    final from = rs?.$1 ?? 6.0, to = rs?.$2 ?? 20.0;
    var h = (_hour < from || _hour >= to - 0.1) ? from : _hour;
    _play = Timer.periodic(const Duration(milliseconds: 50), (t) {
      h += (to - from) / 400;
      if (h >= to) {
        t.cancel();
        if (mounted) setState(() => _play = null);
        return;
      }
      if (mounted) _setSun(h);
    });
    setState(() {});
  }

  Widget _sunPanel() {
    final st = c.plan.site;
    final rs = st.hasLocation ? sunriseSunset(st.lat!, st.lon!, _doy) : null;
    final sp = st.hasLocation ? sunPosition(st.lat!, st.lon!, _doy, _hour) : null;
    Widget season(String label, int doy) => Padding(
          padding: const EdgeInsets.only(right: 4, bottom: 4),
          child: ChoiceChip(
            label: Text(label, style: AppText.ui(size: 11.5)),
            visualDensity: VisualDensity.compact,
            selected: (_doy - doy).abs() <= 2,
            onSelected: (_) => _setSun(_hour, doy),
          ),
        );
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Text('Sunce i sjene', style: AppText.ui(size: 12, weight: FontWeight.w600, color: Pal.muted)),
        const Spacer(),
        Text('${fmtClock(_hour)} h', style: AppText.narrow(size: 14, weight: FontWeight.w700)),
        IconButton(
          tooltip: _play == null ? 'Pusti dan: sjene od izlaska do zalaska' : 'Zaustavi',
          visualDensity: VisualDensity.compact,
          icon: Icon(_play == null ? Icons.play_circle_outline : Icons.pause_circle_outline, size: 22),
          onPressed: _togglePlay,
        ),
      ]),
      Slider(value: _hour, min: 0, max: 24, divisions: 96, onChanged: (v) => _setSun(v)),
      Row(children: [
        Text('Datum', style: AppText.ui(size: 12, color: Pal.muted)),
        const Spacer(),
        Text(fmtDay(_doy), style: AppText.ui(size: 12.5, weight: FontWeight.w600)),
      ]),
      Slider(value: _doy.toDouble(), min: 1, max: 365, onChanged: (v) => _setSun(_hour, v.round())),
      Wrap(children: [
        season('Zima', 355),
        season('Proljeće', 79),
        season('Ljeto', 172),
        season('Jesen', 265),
        season('Danas', dayOfYear(DateTime.now())),
      ]),
      if (!st.isApartment) ...[
        const SizedBox(height: 6),
        Text('Sunce na parceli (sati sunca na tlu)', style: AppText.ui(size: 12, color: Pal.muted)),
        const SizedBox(height: 4),
        Wrap(children: [
          for (final (doy, label) in [(0, 'Ne'), (355, 'Zima'), (79, 'Proljeće'), (172, 'Ljeto')])
            Padding(
              padding: const EdgeInsets.only(right: 4, bottom: 4),
              child: ChoiceChip(
                label: Text(label, style: AppText.ui(size: 11.5)),
                visualDensity: VisualDensity.compact,
                selected: _gsDoy == doy,
                onSelected: (_) {
                  setState(() => _gsDoy = doy);
                  engine.groundSun(doy);
                },
              ),
            ),
        ]),
        if (_gsDoy != 0) ...[
          Container(
            height: 8,
            margin: const EdgeInsets.only(top: 2),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(4),
              gradient: const LinearGradient(colors: [Color(0xFF46629A), Color(0xFF6EA0BE), Color(0xFFC8D28C), Color(0xFFF2C450), Color(0xFFF69628)]),
            ),
          ),
          const SizedBox(height: 2),
          Row(children: [
            Text('sjena cijeli dan', style: AppText.ui(size: 10.5, color: Pal.muted)),
            const Spacer(),
            Text('sunce cijeli dan', style: AppText.ui(size: 10.5, color: Pal.muted)),
          ]),
          Text('Dobro za terasu i vrt su žuta i narančasta mjesta; za sjenu ljeti plava.', style: AppText.ui(size: 11, color: Pal.muted, height: 1.3)),
        ],
      ],
      const SizedBox(height: 4),
      if (st.hasLocation) ...[
        Text(st.address ?? '${st.lat!.toStringAsFixed(3)}, ${st.lon!.toStringAsFixed(3)}',
            maxLines: 2, overflow: TextOverflow.ellipsis, style: AppText.ui(size: 11.5, weight: FontWeight.w600)),
        const SizedBox(height: 2),
        Text(
          rs == null
              ? 'Sunce danas ne izlazi ili ne zalazi.'
              : 'Izlazak ${fmtClock(rs.$1)} · zalazak ${fmtClock(rs.$2)} · ${fmtClock(rs.$2 - rs.$1).replaceFirst(':', ' h ')} min dana',
          style: AppText.ui(size: 11.5, color: Pal.muted, height: 1.3),
        ),
        if (sp != null)
          Text(
            sp.elevation > 0
                ? 'Sunce je ${sp.elevation.round()}° iznad obzora, ${_compass(sp.azimuth)} (${sp.azimuth.round()}°).'
                : 'Sunce je ispod obzora.',
            style: AppText.ui(size: 11.5, color: Pal.muted, height: 1.3),
          ),
      ] else
        Text('Upiši adresu u Svojstvima (Lokacija i sunce) i sjene će biti točne za tvoju parcelu.',
            style: AppText.ui(size: 11.5, color: Pal.muted, height: 1.35)),
    ]);
  }

  static String _compass(double az) {
    const n = ['sjeveru', 'sjeveroistoku', 'istoku', 'jugoistoku', 'jugu', 'jugozapadu', 'zapadu', 'sjeverozapadu'];
    return 'na ${n[((az + 22.5) % 360 ~/ 45)]}';
  }

  void _push() {
    _sentRevision = c.revision;
    engine.setPlan(c);
    engine.setSelection(c.selection);
  }

  void _onEngine(String type, Object? data) {
    if (!mounted) return;
    switch (type) {
      case 'level':
        // hodanje stubištem: prijeđi na etažu iznad/ispod
        final dir = ((data as Map)['dir'] as num).toInt();
        c.switchLevel(c.plan.active + dir);
      case 'select':
        if (DateTime.now().difference(_panelDown).inMilliseconds < 700) break;
        final m = data as Map;
        final kind = switch (m['kind']) {
          'item' => SelKind.item,
          'wall' => SelKind.wall,
          'room' => SelKind.room,
          _ => SelKind.none,
        };
        c.select(kind == SelKind.none ? Selection.none : Selection(kind, m['id'] as String));
      case 'move':
        final m = data as Map;
        final it = c.plan.itemById(m['id'] as String);
        if (it != null) {
          c.mutate(() => c.setItemPos(it.id, Offset((m['x'] as num).toDouble(), (m['y'] as num).toDouble())));
          _push(); // i kad se objekt nije pomaknuo (sudar), vrati ga na pravo mjesto u 3D-u
        }
      case 'pose':
        if (data == null) {
          c.walker.value = null;
        } else {
          final m = data as Map;
          c.walker.value = (Offset((m['x'] as num).toDouble(), (m['y'] as num).toDouble()), (m['yaw'] as num).toDouble());
        }
    }
  }

  void _setMode(ViewMode3D m) {
    setState(() => _mode = m);
    engine.setMode(m.name);
  }

  void _snapshot() {
    final png = engine.screenshotPng();
    if (png == null) return;
    downloadBytes(png, '${c.plan.name.isEmpty ? 'planstratiq' : c.plan.name} – 3D.png', mime: 'image/png');
  }

  @override
  Widget build(BuildContext context) {
    final rooms = c.stats.rooms.where((r) => r.levelIndex == c.plan.active).toList();
    return DragTarget<CatalogItem>(
      onAcceptWithDetails: (d) {
        final rb = context.findRenderObject() as RenderBox?;
        if (rb == null) return;
        final p = engine.groundPoint(rb.globalToLocal(d.offset));
        if (p != null) c.mutate(() => c.placeItemSmart(d.data, Offset(roundTo(p.dx, 0.01), roundTo(p.dy, 0.01))));
      },
      builder: (context, cand, rej) => Stack(children: [
        Positioned.fill(
          child: HtmlElementView.fromTagName(
            tagName: 'div',
            onElementCreated: (Object element) {
              final el = element as web.HTMLElement;
              el.style.width = '100%';
              el.style.height = '100%';
              engine.mount(el);
              engine.setMode(_mode.name);
              engine.setTime(_hour, _doy);
              engine.setShowAll(_showAll);
              _push();
            },
          ),
        ),
        if (cand.isNotEmpty)
          Positioned.fill(
            child: IgnorePointer(
              child: Container(
                decoration: BoxDecoration(border: Border.all(color: Pal.accent, width: 3), color: Pal.accent.withAlpha(20)),
              ),
            ),
          ),
        Positioned(
          top: 12,
          left: 12,
          child: _panel(
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              IconBtn(
                icon: Icons.threed_rotation,
                tooltip: 'Pogled izvana: okretanje, zoom, odabir i pomicanje namještaja',
                label: widget.compact ? null : 'Izvana',
                active: _mode == ViewMode3D.orbit,
                onTap: () => _setMode(ViewMode3D.orbit),
              ),
              const SizedBox(width: 2),
              IconBtn(
                icon: Icons.person_outline,
                tooltip: 'Treće lice: lik hoda kućom, kamera ga prati',
                label: widget.compact ? null : 'Treće lice',
                active: _mode == ViewMode3D.third,
                onTap: () => _setMode(ViewMode3D.third),
              ),
              const SizedBox(width: 2),
              IconBtn(
                icon: Icons.visibility_outlined,
                tooltip: 'Prvo lice: gledaš kroz oči osobe',
                label: widget.compact ? null : 'Prvo lice',
                active: _mode == ViewMode3D.walk,
                onTap: () => _setMode(ViewMode3D.walk),
              ),
            ]),
          ),
        ),
        Positioned(
          top: 12,
          right: 12,
          child: Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            _panel(
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                IconBtn(
                  icon: _hour < 7.5 || _hour > 18.5 ? Icons.wb_twilight : Icons.wb_sunny_outlined,
                  tooltip: 'Doba dana i sjene',
                  active: _timeOpen,
                  onTap: () => setState(() => _timeOpen = !_timeOpen),
                ),
                IconBtn(
                  icon: Icons.roofing,
                  tooltip: c.plan.roof ? 'Sakrij krov' : 'Prikaži krov',
                  active: c.plan.roof,
                  onTap: () {
                    final on = !c.plan.roof;
                    c.setRoof(on);
                    if (on) {
                      ScaffoldMessenger.maybeOf(context)?.showSnackBar(const SnackBar(
                        content: Text('Oblik, nagib i boju krova mijenjaš u desnom panelu kad ništa nije odabrano.'),
                        duration: Duration(seconds: 3),
                      ));
                    }
                  },
                ),
                IconBtn(
                  icon: Icons.straighten,
                  tooltip: _measure ? 'Završi mjerenje' : 'Izmjeri udaljenost: klikni dvije točke',
                  active: _measure,
                  onTap: () {
                    setState(() => _measure = !_measure);
                    engine.setMeasure(_measure);
                  },
                ),
                if (_mode == ViewMode3D.orbit && c.plan.levels.length > 1)
                  IconBtn(
                    icon: Icons.layers_outlined,
                    tooltip: _showAll ? 'Prikaži samo do odabrane etaže' : 'Prikaži sve etaže',
                    active: _showAll,
                    onTap: () {
                      setState(() => _showAll = !_showAll);
                      engine.setShowAll(_showAll);
                    },
                  ),
                IconBtn(icon: Icons.photo_camera_outlined, tooltip: 'Spremi sliku ovog prikaza', onTap: _snapshot),
                if (_mode == ViewMode3D.orbit)
                  IconBtn(icon: Icons.center_focus_strong_outlined, tooltip: 'Centriraj pogled na kuću', onTap: engine.frame),
              ]),
            ),
            if (_timeOpen) ...[
              const SizedBox(height: 8),
              _panel(
                padding: const EdgeInsets.fromLTRB(14, 10, 8, 8),
                child: SizedBox(width: 270, child: _sunPanel()),
              ),
            ],
          ]),
        ),
        if (_mode != ViewMode3D.orbit && rooms.isNotEmpty)
          Positioned(
            left: 12,
            right: 12,
            bottom: 56,
            child: Center(
              child: _panel(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                child: HStrip(builder: (ctl) => SingleChildScrollView(
                  controller: ctl,
                  scrollDirection: Axis.horizontal,
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 8),
                      child: Text('Idi u', style: AppText.ui(size: 12, color: Pal.muted)),
                    ),
                    for (final r in rooms)
                      Padding(
                        padding: const EdgeInsets.all(2),
                        child: ActionChip(
                          label: Text(r.room.name, style: AppText.ui(size: 12, weight: FontWeight.w500)),
                          visualDensity: VisualDensity.compact,
                          side: const BorderSide(color: Pal.line),
                          backgroundColor: Colors.white,
                          onPressed: () => engine.walkTo(labelPoint(c.plan.roomPolygon(r.room))),
                        ),
                      ),
                  ]),
                )),
              ),
            ),
          ),
        if (c.plan.levels.length > 1)
          Positioned(
            right: 12,
            top: 64,
            child: _panel(
              padding: const EdgeInsets.all(4),
              child: IntrinsicWidth(
                child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                for (var i = c.plan.levels.length - 1; i >= 0; i--)
                  InkWell(
                    borderRadius: BorderRadius.circular(7),
                    onTap: () => c.switchLevel(i),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                      decoration: BoxDecoration(
                        color: i == c.plan.active ? Pal.accentSoft : Colors.transparent,
                        borderRadius: BorderRadius.circular(7),
                      ),
                      child: Text(c.plan.levels[i].name,
                          style: AppText.ui(
                              size: 12,
                              weight: FontWeight.w600,
                              color: i == c.plan.active ? Pal.accentDeep : Pal.inkSoft)),
                    ),
                  ),
                ]),
              ),
            ),
          ),
      ]),
    );
  }
}
