import 'dart:async';
import 'dart:convert';
import 'dart:js_interop';

import 'package:flutter/material.dart';
import 'package:web/web.dart' as web;

import '../app/theme.dart';
import '../models/solar.dart';
import '../state/plan_controller.dart';
import 'common.dart';

/// Pronađi adresu (OpenStreetMap Nominatim): naziv i koordinate.
Future<List<(String, double, double)>> geocodeAddress(String q) async {
  final url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&accept-language=hr&q=${Uri.encodeQueryComponent(q)}';
  final resp = await web.window.fetch(url.toJS).toDart;
  if (!resp.ok) throw Exception('HTTP ${resp.status}');
  final text = (await resp.text().toDart).toDart;
  final list = jsonDecode(text) as List;
  return [
    for (final e in list)
      (e['display_name'] as String, double.parse(e['lat'] as String), double.parse(e['lon'] as String)),
  ];
}

/// Trenutni položaj uređaja (preglednik pita za dopuštenje).
Future<(double, double)?> deviceLocation() {
  final done = Completer<(double, double)?>();
  try {
    web.window.navigator.geolocation.getCurrentPosition(
      ((web.GeolocationPosition p) {
        if (!done.isCompleted) done.complete((p.coords.latitude, p.coords.longitude));
      }).toJS,
      ((web.GeolocationPositionError e) {
        if (!done.isCompleted) done.complete(null);
      }).toJS,
    );
  } catch (_) {
    if (!done.isCompleted) done.complete(null);
  }
  return done.future.timeout(const Duration(seconds: 20), onTimeout: () => null);
}

/// Lokacija parcele/stana i strana svijeta: sunce i sjene u 3D-u računaju se za stvarno mjesto i datum.
class LocationEditor extends StatefulWidget {
  const LocationEditor({super.key, required this.c});
  final PlanController c;

  @override
  State<LocationEditor> createState() => _LocationEditorState();
}

class _LocationEditorState extends State<LocationEditor> {
  late final TextEditingController _q = TextEditingController(text: widget.c.plan.site.address ?? '');
  List<(String, double, double)> _results = const [];
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  Future<void> _search() async {
    final q = _q.text.trim();
    if (q.isEmpty) return;
    setState(() {
      _busy = true;
      _error = null;
      _results = const [];
    });
    try {
      final r = await geocodeAddress(q);
      if (!mounted) return;
      setState(() {
        _results = r;
        if (r.isEmpty) _error = 'Adresa nije pronađena. Probaj s mjestom, npr. „Ilica 10, Zagreb”.';
      });
      if (r.length == 1) _pick(r.first);
    } catch (_) {
      if (mounted) setState(() => _error = 'Traženje adrese trenutno ne radi. Provjeri internetsku vezu.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _pick((String, double, double) r) {
    final name = r.$1.split(', ').take(3).join(', ');
    widget.c.updateSite((s) {
      s.address = name;
      s.lat = r.$2;
      s.lon = r.$3;
    });
    setState(() {
      _results = const [];
      _q.text = name;
    });
  }

  Future<void> _mine() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final p = await deviceLocation();
    if (!mounted) return;
    setState(() => _busy = false);
    if (p == null) {
      setState(() => _error = 'Preglednik nije dao lokaciju. Upiši adresu.');
      return;
    }
    widget.c.updateSite((s) {
      s.address = 'Moja lokacija (${p.$1.toStringAsFixed(4)}, ${p.$2.toStringAsFixed(4)})';
      s.lat = p.$1;
      s.lon = p.$2;
    });
    _q.text = widget.c.plan.site.address!;
  }

  @override
  Widget build(BuildContext context) {
    final st = widget.c.plan.site;
    final today = dayOfYear(DateTime.now());
    String sunLine(int doy, String label) {
      final rs = st.hasLocation ? sunriseSunset(st.lat!, st.lon!, doy) : null;
      if (rs == null) return '$label: –';
      final noon = sunPosition(st.lat!, st.lon!, doy, (rs.$1 + rs.$2) / 2).elevation;
      return '$label: ${fmtClock(rs.$1)}–${fmtClock(rs.$2)}, u podne ${noon.round()}°';
    }

    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const SectionTitle('Lokacija i sunce'),
      Text('Upiši adresu i sjene u 3D-u bit će točne za tvoje mjesto i bilo koji dan u godini (ikona sunca u 3D prikazu).',
          style: AppText.ui(size: 12, color: Pal.muted, height: 1.35)),
      const SizedBox(height: 8),
      Row(children: [
        Expanded(
          child: TextField(
            controller: _q,
            onSubmitted: (_) => _search(),
            style: AppText.ui(size: 13),
            decoration: const InputDecoration(isDense: true, hintText: 'Ulica i broj, mjesto', border: OutlineInputBorder()),
          ),
        ),
        const SizedBox(width: 6),
        IconButton.filledTonal(
          tooltip: 'Pronađi adresu',
          onPressed: _busy ? null : _search,
          icon: _busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.search, size: 18),
        ),
      ]),
      TextButton.icon(
        onPressed: _busy ? null : _mine,
        icon: const Icon(Icons.my_location, size: 16),
        label: const Text('Koristi moju trenutnu lokaciju'),
      ),
      if (_error != null) Text(_error!, style: AppText.ui(size: 12, color: Pal.danger)),
      for (final r in _results)
        InkWell(
          onTap: () => _pick(r),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Row(children: [
              const Icon(Icons.place_outlined, size: 16, color: Pal.muted),
              const SizedBox(width: 6),
              Expanded(child: Text(r.$1, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppText.ui(size: 12.5))),
            ]),
          ),
        ),
      if (st.hasLocation) ...[
        const SizedBox(height: 4),
        Row(children: [
          const Icon(Icons.place, size: 16, color: Pal.accent),
          const SizedBox(width: 6),
          Expanded(
            child: Text('${st.address ?? ''}\n${st.lat!.toStringAsFixed(4)}° N, ${st.lon!.toStringAsFixed(4)}° E',
                style: AppText.ui(size: 12, height: 1.35)),
          ),
          IconButton(
            tooltip: 'Ukloni lokaciju',
            icon: const Icon(Icons.close, size: 16),
            onPressed: () => widget.c.updateSite((s) {
              s.address = null;
              s.lat = null;
              s.lon = null;
            }),
          ),
        ]),
        const SizedBox(height: 4),
        for (final (doy, label) in [(355, 'Zima (21. 12.)'), (79, 'Proljeće (20. 3.)'), (172, 'Ljeto (21. 6.)'), (today, 'Danas')])
          Text(sunLine(doy, label), style: AppText.ui(size: 11.5, color: Pal.muted, height: 1.4)),
      ],
      const SizedBox(height: 10),
      Text('Sjever na tlocrtu', style: AppText.ui(size: 12, color: Pal.muted)),
      const SizedBox(height: 6),
      Wrap(spacing: 6, runSpacing: 6, children: [
        for (final (deg, label) in const [(0.0, 'Gore'), (90.0, 'Desno'), (180.0, 'Dolje'), (270.0, 'Lijevo')])
          ChoiceChip(
            label: Text(label),
            visualDensity: VisualDensity.compact,
            selected: (st.north - deg).abs() < 0.5,
            onSelected: (_) => widget.c.updateSite((s) => s.north = deg),
          ),
      ]),
      Row(children: [
        Expanded(
          child: Slider(
            value: st.north.clamp(0, 359),
            min: 0,
            max: 359,
            onChangeStart: (_) => widget.c.beginChange(),
            onChanged: (v) {
              st.north = v.roundToDouble();
              widget.c.liveUpdate();
            },
            onChangeEnd: (_) => widget.c.endChange(),
          ),
        ),
        SizedBox(width: 40, child: Text('${st.north.round()}°', textAlign: TextAlign.right, style: AppText.narrow(size: 12.5))),
      ]),
      Text('Strelica sjevera vidi se u kutu tlocrta. Okreni je kao na geodetskoj podlozi ili karti.',
          style: AppText.ui(size: 11.5, color: Pal.muted, height: 1.35)),
    ]);
  }
}
