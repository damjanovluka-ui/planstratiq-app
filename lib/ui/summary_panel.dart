import 'package:flutter/material.dart';
import 'package:web/web.dart' as web;

import '../app/theme.dart';
import '../models/geometry.dart';
import '../models/heating.dart';
import '../models/materials.dart';
import '../models/plumbing.dart';
import '../models/shopping.dart';
import '../models/solar.dart';
import '../models/sunlight.dart';
import '../state/plan_controller.dart';
import 'common.dart';
import 'catalog_panel.dart' show storeColor;
import 'pdf_dialog.dart';
import 'web_files.dart';

/// Pregled projekta: površine po prostorijama i okvirni troškovnik.
class SummaryPanel extends StatelessWidget {
  const SummaryPanel({super.key, required this.c, required this.onExportCsv, required this.onExportPlan});
  final PlanController c;
  final VoidCallback onExportCsv;
  final VoidCallback onExportPlan;

  @override
  Widget build(BuildContext context) {
    final st = c.stats;
    final floorsByMat = <String, double>{};
    for (final r in st.rooms) {
      floorsByMat[r.material.id] = (floorsByMat[r.material.id] ?? 0) + r.area;
    }
    final items = [for (final l in c.plan.levels) ...l.items];
    final furniture = items.fold<double>(0, (a, i) => a + (i.price ?? 0));
    final fhCost = roomClimate(c.plan).where((r) => r.room.floorHeating).fold<double>(0, (a, r) => a + r.area) * floorHeatingPricePerM2;
    final total = st.floorCost + st.paintCost + st.finishCost + furniture + fhCost;

    return ListView(padding: const EdgeInsets.fromLTRB(16, 14, 16, 24), children: [
      // glavna brojka
      Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: Pal.paper, borderRadius: BorderRadius.circular(12), border: Border.all(color: Pal.lineSoft)),
        child: Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Neto površina', style: AppText.ui(size: 12, color: Pal.muted)),
              Text(fmtM2(st.netArea), style: AppText.narrow(size: 28, weight: FontWeight.w700, height: 1.1)),
            ]),
          ),
          Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Text('Bruto tlocrt', style: AppText.ui(size: 12, color: Pal.muted)),
            Text(fmtM2(st.footprint), style: AppText.narrow(size: 16, weight: FontWeight.w600)),
          ]),
        ]),
      ),
      ..._issuesSection(),
      const SectionTitle('Prostorije'),
      if (st.rooms.isEmpty)
        Text('Zatvori zidove u prostoriju pa će se ovdje pojaviti njena površina.', style: AppText.ui(size: 12.5, color: Pal.muted))
      else
        for (final r in st.rooms)
          InkWell(
            onTap: () {
              c.switchLevel(r.levelIndex);
              c.select(Selection(SelKind.room, r.room.id));
            },
            borderRadius: BorderRadius.circular(6),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 5),
              child: Row(children: [
                Container(width: 10, height: 10, decoration: BoxDecoration(color: Color(r.material.color), borderRadius: BorderRadius.circular(2))),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(r.level.isEmpty ? r.room.name : '${r.room.name}  ·  ${r.level}', style: AppText.ui(size: 13, weight: FontWeight.w500)),
                    Text(r.material.name, style: AppText.ui(size: 11.5, color: Pal.muted)),
                  ]),
                ),
                Text(fmtM2(r.area), style: AppText.narrow(size: 13.5, weight: FontWeight.w600)),
              ]),
            ),
          ),
      ..._sunSection(),
      const SectionTitle('Okvirni troškovnik'),
      for (final e in floorsByMat.entries)
        StatRow('${floorById(e.key).name}, ${fmtM2(e.value)}', fmtEur(e.value * floorById(e.key).pricePerM2)),
      StatRow('Bojanje zidova, ${fmtM2(st.paintArea)}', fmtEur(st.paintCost)),
      for (final e in st.finishAreas.entries)
        StatRow('${finishById(e.key).name}, ${fmtM2(e.value)}', fmtEur(e.value * finishById(e.key).pricePerM2)),
      StatRow('Namještaj i oprema, ${items.where((i) => i.price != null).length} kom.', fmtEur(furniture)),
      if (fhCost > 0) StatRow('Podno grijanje', fmtEur(fhCost)),
      const Padding(padding: EdgeInsets.symmetric(vertical: 6), child: Divider()),
      StatRow('Ukupno okvirno', fmtEur(total), strong: true),
      const SizedBox(height: 6),
      Text(
        'Za bojanje treba oko ${st.paintLiters.ceil()} L boje (dva sloja). Cijene su okvirne, uključuju materijal i ugradnju '
        'za podove i boju, a ne uključuju gradnju, instalacije ni stolariju.',
        style: AppText.ui(size: 11.5, color: Pal.muted, height: 1.4),
      ),
      ..._climate(),
      ..._electric(),
      ..._plumbing(),
      ..._shopping(context),
      const SectionTitle('Gradnja'),
      StatRow('Ukupna duljina zidova', '${fmtM(st.wallLength)} m'),
      StatRow('Vrata (uklj. balkonska)', '${st.doors}'),
      StatRow('Prozori', '${st.windows}'),
      const SizedBox(height: 18),
      FilledButton.icon(
          onPressed: () => showPdfDialog(context, c),
          icon: const Icon(Icons.picture_as_pdf_outlined, size: 18),
          label: const Text('Izvoz u PDF (tlocrti, površine, troškovnik)')),
      const SizedBox(height: 8),
      OutlinedButton.icon(onPressed: onExportPlan, icon: const Icon(Icons.image_outlined, size: 18), label: const Text('Spremi tlocrt kao sliku')),
      const SizedBox(height: 8),
      OutlinedButton.icon(onPressed: onExportCsv, icon: const Icon(Icons.table_view_outlined, size: 18), label: const Text('Izvezi troškovnik (CSV)')),
    ]);
  }
  List<Widget> _climate() {
    final list = roomClimate(c.plan);
    if (list.isEmpty) return const [];
    final need = list.fold<double>(0, (a, r) => a + r.heatNeed);
    final have = list.fold<double>(0, (a, r) => a + r.heat);
    final fhArea = list.where((r) => r.room.floorHeating).fold<double>(0, (a, r) => a + r.area);
    final missing = list.where((r) => !r.heatOk).toList();
    return [
      const SectionTitle('Grijanje i hlađenje'),
      DropdownButtonFormField<String>(
        value: c.plan.insulation,
        isExpanded: true,
        decoration: const InputDecoration(labelText: 'Izolacija kuće', isDense: true),
        items: [
          for (final e in insulationLevels.entries) DropdownMenuItem(value: e.key, child: Text('${e.value.$1} – ${e.value.$2.round()} W/m²')),
        ],
        onChanged: (v) {
          if (v != null) c.setInsulation(v);
        },
      ),
      const SizedBox(height: 8),
      StatRow('Potrebno grijanje (cijela kuća)', fmtKw(need)),
      StatRow('Ugrađeno', fmtKw(have), strong: have >= need * 0.95),
      if (fhArea > 0) StatRow('Podno grijanje, ${fmtM2(fhArea)}', fmtEur(fhArea * floorHeatingPricePerM2)),
      ..._energy(),
      if (missing.isNotEmpty) ...[
        const SizedBox(height: 6),
        for (final r in missing.take(8))
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 2),
            child: Row(children: [
              const Icon(Icons.thermostat, size: 15, color: Color(0xFFD08A1E)),
              const SizedBox(width: 6),
              Expanded(
                child: Text('${r.room.name}${r.level.isEmpty ? '' : ' (${r.level})'}: nedostaje ${fmtKw(r.heatNeed - r.heat)}',
                    style: AppText.ui(size: 12.5)),
              ),
            ]),
          ),
      ],
    ];
  }

  List<Widget> _energy() {
    final e = energyEstimate(c.plan);
    if (e == null) return const [];
    final src = heatSources[c.plan.heatSource] ?? heatSources['gas']!;
    final mine = e.costs[c.plan.heatSource] ?? 0;
    final sorted = e.costs.entries.toList()..sort((a, b) => a.value.compareTo(b.value));
    return [
      const SizedBox(height: 14),
      Text('Godišnja potrošnja (okvirno)', style: AppText.ui(size: 13, weight: FontWeight.w700)),
      const SizedBox(height: 6),
      Row(children: [
        Expanded(
          child: DropdownButtonFormField<String>(
            value: c.plan.climate,
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'Područje', isDense: true),
            items: [for (final k in climates.entries) DropdownMenuItem(value: k.key, child: Text(k.value.$1))],
            onChanged: (v) {
              if (v != null) c.setClimate(v);
            },
          ),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: DropdownButtonFormField<String>(
            value: c.plan.heatSource,
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'Grijanje', isDense: true),
            items: [for (final k in heatSources.entries) DropdownMenuItem(value: k.key, child: Text(k.value.$1, overflow: TextOverflow.ellipsis))],
            onChanged: (v) {
              if (v != null) c.setHeatSource(v);
            },
          ),
        ),
      ]),
      const SizedBox(height: 10),
      Row(children: [
        Container(
          width: 46,
          height: 34,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: Color(e.clsColor), borderRadius: BorderRadius.circular(4)),
          child: Text(e.cls, style: AppText.ui(size: 18, weight: FontWeight.w800, color: Colors.white)),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Text('Okvirni energetski razred: ${e.perM2.round()} kWh/m² godišnje za grijanje (${fmtM2(e.area)} grijane površine).',
              style: AppText.ui(size: 12.5, height: 1.35)),
        ),
      ]),
      const SizedBox(height: 8),
      StatRow('Grijanje', fmtKwh(e.heatKwh)),
      StatRow('Topla voda', fmtKwh(e.waterKwh)),
      StatRow('${src.$1} – godišnje', fmtEur(mine), strong: true),
      StatRow('… mjesečno (prosjek)', fmtEur(mine / 12)),
      if (e.coolKwh > 0) StatRow('Klima ljeti (struja)', fmtEur(e.coolCost)),
      StatRow('CO₂ godišnje', '${(e.co2 / 1000).toStringAsFixed(1).replaceAll('.', ',')} t'),
      const SizedBox(height: 6),
      Text('Usporedba izvora topline (grijanje + topla voda):', style: AppText.ui(size: 12, color: Pal.muted)),
      for (final s in sorted)
        StatRow(heatSources[s.key]!.$1, fmtEur(s.value), strong: s.key == c.plan.heatSource),
      const SizedBox(height: 4),
      Text('Procjena iz projektnog opterećenja i stupanj-dana, s prosječnim cijenama energenata. '
          'Nije energetski certifikat – za njega treba ovlašteni certifikator.',
          style: AppText.ui(size: 11.5, color: Pal.muted, height: 1.35)),
    ];
  }

  List<Widget> _plumbing() {
    final (n, len, cost) = plumbingTotals(c.plan);
    final stacks = c.plan.levels.expand((l) => l.items).where((it) => it.shape == 'drain_stack').length;
    if (n == 0 && stacks == 0) return const [];
    return [
      const SectionTitle('Vodovod i odvodnja'),
      StatRow('Vertikale odvoda', '$stacks'),
      StatRow('Priključci sanitarija', '$n'),
      StatRow('Odvodne cijevi (okvirno)', '${len.toStringAsFixed(1).replaceAll('.', ',')} m'),
      StatRow('Okvirno (cijevi i priključci)', fmtEur(cost), strong: true),
      const SizedBox(height: 4),
      Text('Trase se crtaju na tlocrtu od svakog potrošača do najbliže vertikale; crveno je predaleko.',
          style: AppText.ui(size: 11.5, color: Pal.muted, height: 1.35)),
    ];
  }

  List<Widget> _electric() {
    const names = {
      'socket': 'Utičnice',
      'socket_double': 'Dvostruke utičnice',
      'socket_high': 'Utičnice iznad radne ploče',
      'switch': 'Prekidači',
      'tv_socket': 'TV / antenske utičnice',
      'lan_socket': 'Mrežne utičnice (LAN)',
      'light_point': 'Rasvjetna mjesta',
    };
    final counts = <String, int>{};
    var cost = 0.0;
    var lights = 0;
    for (final l in c.plan.levels) {
      for (final it in l.items) {
        if (names.containsKey(it.shape)) {
          counts[it.shape] = (counts[it.shape] ?? 0) + 1;
          cost += it.price ?? 0;
        } else if (const {'chandelier', 'chandelier_ring', 'pendant', 'pendant_row', 'ceiling_light', 'wall_lamp'}.contains(it.shape)) {
          lights++;
        }
      }
    }
    if (counts.isEmpty) return const [];
    return [
      const SectionTitle('Električne instalacije'),
      for (final k in names.keys)
        if (counts[k] != null) StatRow(names[k]!, '${counts[k]} kom.'),
      if (lights > 0) StatRow('Stropna i zidna rasvjeta (iz kataloga)', '$lights kom.'),
      const SizedBox(height: 4),
      StatRow('Okvirno (točke s ugradnjom)', fmtEur(cost), strong: true),
    ];
  }

  List<Widget> _shopping(BuildContext context) {
    final list = shoppingList(c.plan);
    if (list.isEmpty) return const [];
    final all = list.values.expand((l) => l).fold<double>(0, (a, l) => a + l.total);
    return [
      const SectionTitle('Popis za kupnju po trgovinama'),
      for (final e in list.entries)
        Theme(
          data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
          child: ExpansionTile(
            tilePadding: EdgeInsets.zero,
            childrenPadding: const EdgeInsets.only(bottom: 6),
            dense: true,
            leading: Container(width: 10, height: 10, decoration: BoxDecoration(color: storeColor(e.key == genericStore ? null : e.key), shape: BoxShape.circle)),
            title: Text(e.key, style: AppText.ui(size: 13, weight: FontWeight.w600)),
            subtitle: Text('${e.value.fold<int>(0, (a, l) => a + l.qty)} kom.', style: AppText.ui(size: 11.5, color: Pal.muted)),
            trailing: Text(fmtEur(e.value.fold<double>(0, (a, l) => a + l.total)), style: AppText.narrow(size: 13.5, weight: FontWeight.w700)),
            children: [
              for (final l in e.value)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 3),
                  child: Row(children: [
                    SizedBox(width: 26, child: Text('${l.qty}×', style: AppText.narrow(size: 12.5, weight: FontWeight.w600))),
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text(l.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppText.ui(size: 12.5)),
                        Text('${(l.w * 100).round()}×${(l.d * 100).round()}×${(l.h * 100).round()} cm', style: AppText.ui(size: 11, color: Pal.muted)),
                      ]),
                    ),
                    Text(l.price == null ? '—' : fmtEur(l.total), style: AppText.narrow(size: 12.5)),
                    if (l.url != null)
                      IconButton(
                        tooltip: 'Otvori proizvod',
                        visualDensity: VisualDensity.compact,
                        icon: const Icon(Icons.open_in_new, size: 16),
                        onPressed: () => web.window.open(l.url!, '_blank'),
                      ),
                  ]),
                ),
            ],
          ),
        ),
      StatRow('Sve trgovine', fmtEur(all), strong: true),
      const SizedBox(height: 6),
      OutlinedButton.icon(
        onPressed: () => downloadText(shoppingCsv(c.plan), '${c.plan.name} - popis za kupnju.csv', mime: 'text/csv;charset=utf-8'),
        icon: const Icon(Icons.shopping_cart_outlined, size: 18),
        label: const Text('Preuzmi popis za kupnju (CSV)'),
      ),
    ];
  }

  /// Osunčanost prostorija: sati izravnog sunca kroz prozore zimi i ljeti (i danas), strana svijeta.
  List<Widget> _sunSection() {
    if (c.plan.rooms.isEmpty) return const [];
    final today = dayOfYear(DateTime.now());
    final win = c.roomSun(355), sum = c.roomSun(172), now = c.roomSun(today);
    final site = c.plan.site;
    String h(double v) => v < 0.05 ? '–' : '${v.toStringAsFixed(1).replaceAll('.', ',')} h';
    Widget bar(double v, Color col) => Container(
          height: 6,
          margin: const EdgeInsets.only(top: 3),
          alignment: Alignment.centerLeft,
          decoration: BoxDecoration(color: Pal.lineSoft, borderRadius: BorderRadius.circular(3)),
          child: FractionallySizedBox(
            widthFactor: (v / 12).clamp(0.0, 1.0),
            child: Container(decoration: BoxDecoration(color: col, borderRadius: BorderRadius.circular(3))),
          ),
        );
    return [
      const SectionTitle('Osunčanost prostorija'),
      Text(
        site.hasLocation
            ? 'Sati izravnog sunca kroz prozore za ${site.address ?? 'tvoju lokaciju'} – uračunate su sjene strehe krova, susjednih zgrada, drveća i visokih objekata u dvorištu.'
            : 'Okvirno za Zagreb (sa sjenama strehe, susjeda i drveća). Upiši adresu i sjever u Svojstvima (Lokacija i sunce) za točan izračun.',
        style: AppText.ui(size: 11.5, color: Pal.muted, height: 1.35),
      ),
      const SizedBox(height: 8),
      Wrap(crossAxisAlignment: WrapCrossAlignment.center, runSpacing: 4, children: [
        Padding(padding: const EdgeInsets.only(right: 8), child: Text('Na tlocrtu', style: AppText.ui(size: 12, color: Pal.muted))),
        for (final (doy, label) in [(null, 'Ne'), (355, 'Zima'), (172, 'Ljeto'), (today, 'Danas')])
          Padding(
            padding: const EdgeInsets.only(right: 4),
            child: ChoiceChip(
              label: Text(label, style: AppText.ui(size: 11.5)),
              visualDensity: VisualDensity.compact,
              selected: c.sunOverlay == doy,
              onSelected: (_) => c.setSunOverlay(doy),
            ),
          ),
      ]),
      const SizedBox(height: 6),
      Row(children: [
        const Expanded(child: SizedBox()),
        SizedBox(width: 58, child: Text('Zima', textAlign: TextAlign.right, style: AppText.ui(size: 11, color: Pal.muted))),
        SizedBox(width: 58, child: Text('Ljeto', textAlign: TextAlign.right, style: AppText.ui(size: 11, color: Pal.muted))),
        SizedBox(width: 58, child: Text('Danas', textAlign: TextAlign.right, style: AppText.ui(size: 11, color: Pal.muted))),
      ]),
      for (var i = 0; i < win.length; i++)
        InkWell(
          onTap: () => c.select(Selection(SelKind.room, win[i].room.id)),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 5),
            child: Row(children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(win[i].room.name, style: AppText.ui(size: 12.5, weight: FontWeight.w500)),
                  Text(
                    win[i].sides.isEmpty
                        ? 'bez prozora prema van'
                        : 'prozori: ${win[i].sides.join(', ')}${now[i].ranges.isEmpty ? '' : ' · danas ${now[i].ranges.map((r) => '${fmtClock(r.$1)}–${fmtClock(r.$2)}').join(', ')}'}',
                    style: AppText.ui(size: 11, color: Pal.muted),
                  ),
                  bar(sum[i].hours, const Color(0xFFE8B84A)),
                ]),
              ),
              SizedBox(width: 58, child: Text(h(win[i].hours), textAlign: TextAlign.right, style: AppText.narrow(size: 13, weight: FontWeight.w600))),
              SizedBox(width: 58, child: Text(h(sum[i].hours), textAlign: TextAlign.right, style: AppText.narrow(size: 13, weight: FontWeight.w600))),
              SizedBox(width: 58, child: Text(h(now[i].hours), textAlign: TextAlign.right, style: AppText.narrow(size: 13))),
            ]),
          ),
        ),
    ];
  }

  List<Widget> _issuesSection() {
    final issues = c.issues;
    return [
      SectionTitle(issues.isEmpty ? 'Provjera prolaza' : 'Provjera prolaza (${issues.length})'),
      if (issues.isEmpty)
        Text('Na ovoj etaži sva vrata, ladice i ormari imaju mjesta za otvaranje, a prolazi su dovoljno široki.',
            style: AppText.ui(size: 12.5, color: Pal.muted, height: 1.35))
      else
        for (final i in issues)
          InkWell(
            onTap: i.itemId == null ? null : () => c.select(Selection(SelKind.item, i.itemId!)),
            borderRadius: BorderRadius.circular(6),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 5),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(Icons.warning_amber_rounded, size: 17, color: i.serious ? const Color(0xFFC0392B) : const Color(0xFFD08A1E)),
                const SizedBox(width: 8),
                Expanded(child: Text(i.message, style: AppText.ui(size: 12.5, height: 1.35))),
              ]),
            ),
          ),
      SwitchListTile(
        dense: true,
        contentPadding: EdgeInsets.zero,
        value: c.showIssues,
        onChanged: c.setShowIssues,
        title: Text('Prikaži upozorenja na tlocrtu', style: AppText.ui(size: 12.5)),
      ),
    ];
  }

}

/// Troškovnik u CSV obliku (otvara se u Excelu i Google Sheetsu).
String buildCsv(PlanController c) {
  final st = c.stats;
  final b = StringBuffer('﻿'); // BOM da Excel ispravno prikaže dijakritike
  String q(String s) => '"${s.replaceAll('"', '""')}"';
  String n(double v) => v.toStringAsFixed(2).replaceAll('.', ',');
  b.writeln('${q('Projekt')};${q(c.plan.name)}');
  b.writeln();
  b.writeln('${q('Prostorija')};${q('Površina (m²)')};${q('Opseg (m)')};${q('Pod')};${q('Cijena poda (€)')}');
  for (final r in st.rooms) {
    b.writeln('${q(r.level.isEmpty ? r.room.name : '${r.room.name} (${r.level})')};${n(r.area)};${n(r.perimeter)};${q(r.material.name)};${n(r.floorCost)}');
  }
  b.writeln('${q('Ukupno')};${n(st.netArea)};;;${n(st.floorCost)}');
  b.writeln();
  b.writeln('${q('Bojanje zidova (m²)')};${n(st.paintArea)};${q('Boja (L)')};${n(st.paintLiters)};${n(st.paintCost)}');
  for (final e in st.finishAreas.entries) {
    final f = finishById(e.key);
    b.writeln('${q('Zidna obloga: ${f.name} (m²)')};${n(e.value)};;;${n(e.value * f.pricePerM2)}');
  }
  b.writeln();
  b.writeln('${q('Namještaj')};${q('Širina (cm)')};${q('Dubina (cm)')};${q('Visina (cm)')};${q('Okvirna cijena (€)')}');
  var furniture = 0.0;
  for (final i in [for (final l in c.plan.levels) ...l.items]) {
    furniture += i.price ?? 0;
    b.writeln('${q(i.name)};${(i.w * 100).round()};${(i.d * 100).round()};${(i.h * 100).round()};${i.price == null ? '' : n(i.price!)}');
  }
  b.writeln('${q('Ukupno namještaj')};;;;${n(furniture)}');
  b.writeln();
  b.writeln('${q('Sveukupno okvirno (€)')};;;;${n(st.floorCost + st.paintCost + st.finishCost + furniture)}');
  return b.toString();
}
