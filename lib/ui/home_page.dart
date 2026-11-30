import 'dart:convert';

import 'package:flutter/material.dart';

import '../app/theme.dart';
import '../models/geometry.dart';
import '../models/plan.dart';
import '../models/templates.dart';
import '../state/project_store.dart';
import '../state/share.dart';
import 'editor_page.dart';
import 'plan_preview.dart';
import 'web_files.dart';

class HomePage extends StatefulWidget {
  const HomePage({super.key});

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> with SingleTickerProviderStateMixin {
  final store = ProjectStore.instance;
  late List<ProjectMeta> projects;
  final Map<String, Plan?> _plans = {};
  late final Map<String, Plan> _templatePlans = {for (final t in templates) t.id: buildTemplatePlan(t)};
  late final AnimationController _draw = AnimationController(vsync: this, duration: const Duration(milliseconds: 1600));

  @override
  void initState() {
    onInstallAvailable(() {
      if (mounted) setState(() {});
    });
    super.initState();
    _reload();
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final shared = await planFromLocation();
      if (shared != null && mounted) {
        final id = store.create(shared);
        setState(_reload);
        ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('Otvoren je podijeljeni projekt „${shared.name}”. Ovo je tvoja kopija.')));
        _open(id);
      }
      if (!mounted) return;
      if (MediaQuery.of(context).disableAnimations) {
        _draw.value = 1;
      } else {
        _draw.forward();
      }
    });
  }

  @override
  void dispose() {
    _draw.dispose();
    _search.dispose();
    super.dispose();
  }

  void _reload() {
    projects = store.list();
    _plans.clear();
    for (final p in projects) {
      _plans[p.id] = store.load(p.id);
    }
  }

  Future<void> _open(String id, {PickedFile? image}) async {
    await Navigator.of(context).push(PageRouteBuilder(
      pageBuilder: (_, __, ___) => EditorPage(projectId: id, initialImage: image),
      transitionDuration: const Duration(milliseconds: 220),
      transitionsBuilder: (_, a, __, child) => FadeTransition(opacity: a, child: child),
    ));
    if (mounted) setState(_reload);
  }

  void _newEmpty() {
    final names = {for (final p in projects) p.name};
    var name = 'Moj dom';
    for (var i = 2; names.contains(name); i++) {
      name = 'Moj dom $i';
    }
    _open(store.create(Plan(name: name)));
  }

  void _fromTemplate(PlanTemplate t) => _open(store.create(buildTemplatePlan(t)));

  Future<void> _fromImage() async {
    final f = await pickFile('image/*,application/pdf,.pdf');
    if (f == null) return;
    final name = f.name.contains('.') ? f.name.substring(0, f.name.lastIndexOf('.')) : f.name;
    _open(store.create(Plan(name: name.isEmpty ? 'Iz nacrta' : name)), image: f);
  }

  Future<void> _import() async {
    final f = await pickFile('.json,application/json');
    if (f == null) return;
    try {
      final plan = Plan.fromJson(jsonDecode(utf8.decode(f.bytes)) as Map<String, dynamic>);
      _open(store.create(plan));
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Datoteka nije Planstratiq projekt (.json).')));
      }
    }
  }

  Future<void> _rename(ProjectMeta m) async {
    final ctrl = TextEditingController(text: m.name);
    final v = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Preimenuj projekt'),
        content: TextField(controller: ctrl, autofocus: true, onSubmitted: (s) => Navigator.pop(ctx, s)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Odustani')),
          FilledButton(onPressed: () => Navigator.pop(ctx, ctrl.text), child: const Text('Preimenuj')),
        ],
      ),
    );
    if (v != null && v.trim().isNotEmpty) setState(() {
      store.rename(m.id, v.trim());
      _reload();
    });
  }

  Future<void> _delete(ProjectMeta m) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Obrisati „${m.name}”?'),
        content: const Text('Projekt će se trajno ukloniti iz ovog preglednika. Ako ga želiš sačuvati, prvo ga izvezi.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Odustani')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Pal.danger),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Obriši projekt'),
          ),
        ],
      ),
    );
    if (ok == true) setState(() {
      store.delete(m.id);
      _reload();
    });
  }

  String _ago(int ms) {
    final d = DateTime.now().difference(DateTime.fromMillisecondsSinceEpoch(ms));
    if (d.inMinutes < 1) return 'upravo sada';
    if (d.inMinutes < 60) return 'prije ${d.inMinutes} min';
    if (d.inHours < 24) return 'prije ${d.inHours} h';
    if (d.inDays < 30) return 'prije ${d.inDays} ${d.inDays == 1 ? 'dan' : 'dana'}';
    final t = DateTime.fromMillisecondsSinceEpoch(ms);
    return '${t.day}. ${t.month}. ${t.year}.';
  }

  // ------------------------------------------------------------ pretraga
  final _search = TextEditingController();
  String _query = '';
  String _sort = 'recent';
  final _templatesKey = GlobalKey();

  List<ProjectMeta> get _visible {
    final q = _fold(_query.trim());
    final l = [for (final p in projects) if (q.isEmpty || _fold(p.name).contains(q)) p];
    switch (_sort) {
      case 'name':
        l.sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
      case 'area':
        l.sort((a, b) => b.area.compareTo(a.area));
      default:
        l.sort((a, b) => b.updated.compareTo(a.updated));
    }
    return l;
  }

  /// Pretraga ne ovisi o velikim slovima ni o kvačicama (kuca = kuća).
  static String _fold(String s) {
    const from = 'čćšžđ';
    const to = 'ccszd';
    final b = StringBuffer();
    for (final ch in s.toLowerCase().split('')) {
      final i = from.indexOf(ch);
      b.write(i < 0 ? ch : to[i]);
    }
    return b.toString();
  }

  void _scrollToTemplates() {
    final ctx = _templatesKey.currentContext;
    if (ctx != null) Scrollable.ensureVisible(ctx, duration: const Duration(milliseconds: 420), curve: Curves.easeOutCubic);
  }

  @override
  Widget build(BuildContext context) {
    final w = MediaQuery.of(context).size.width;
    final wide = w >= 980;
    final compact = w < 600;
    final visible = _visible;
    return Scaffold(
      backgroundColor: Pal.paper,
      body: Column(children: [
        _topBar(compact),
        Expanded(
          child: CustomScrollView(slivers: [
            SliverToBoxAdapter(child: _hero(wide, compact)),
            SliverToBoxAdapter(child: _steps(compact)),
            SliverToBoxAdapter(child: _projectsHeader(compact)),
            if (projects.isEmpty)
              SliverToBoxAdapter(child: _emptyProjects())
            else if (visible.isEmpty)
              SliverToBoxAdapter(child: _noResults())
            else
              _grid([for (final m in visible) _projectCard(m)]),
            SliverToBoxAdapter(child: KeyedSubtree(key: _templatesKey, child: _section('Kreni od predloška', null))),
            _grid([
              for (final t in templates) _templateCard(t),
              _blankCard(),
            ]),
            SliverToBoxAdapter(child: _footer()),
          ]),
        ),
      ]),
    );
  }

  Widget _constrained(Widget child) => Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 1200),
          child: Padding(padding: EdgeInsets.symmetric(horizontal: MediaQuery.of(context).size.width < 600 ? 16 : 28), child: child),
        ),
      );

  Widget _topBar(bool compact) => Container(
        decoration: const BoxDecoration(color: Colors.white, border: Border(bottom: BorderSide(color: Pal.line))),
        child: SafeArea(
          bottom: false,
          child: _constrained(SizedBox(
            height: 60,
            child: Row(children: [
              const _Logo(),
              const Spacer(),
              if (canInstallApp())
                Padding(
                  padding: const EdgeInsets.only(right: 4),
                  child: compact
                      ? IconButton(tooltip: 'Instaliraj kao aplikaciju', onPressed: _install, icon: const Icon(Icons.install_desktop_outlined, size: 20))
                      : TextButton.icon(
                          onPressed: _install,
                          icon: const Icon(Icons.install_desktop_outlined, size: 18),
                          label: const Text('Instaliraj'),
                        ),
                ),
              compact
                  ? IconButton(tooltip: 'Otvori datoteku projekta', onPressed: _import, icon: const Icon(Icons.file_open_outlined, size: 20))
                  : TextButton.icon(onPressed: _import, icon: const Icon(Icons.file_open_outlined, size: 18), label: const Text('Otvori datoteku')),
              const SizedBox(width: 6),
              FilledButton.icon(
                onPressed: _newEmpty,
                icon: const Icon(Icons.add, size: 18),
                label: Text(compact ? 'Novi' : 'Novi projekt'),
              ),
            ]),
          )),
        ),
      );

  Future<void> _install() async {
    final r = await installApp();
    if (!mounted) return;
    setState(() {});
    if (r == 'accepted') {
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('Planstratiq je instaliran – ikona je na radnoj površini i u izborniku Start.')));
    }
  }

  Widget _hero(bool wide, bool compact) {
    final copy = Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
      Text('Nacrtaj dom\nprije nego ga sagradiš.',
          style: AppText.ui(size: wide ? 46 : (compact ? 30 : 38), weight: FontWeight.w800, height: 1.06, spacing: wide ? -1.1 : -0.7)),
      SizedBox(height: compact ? 12 : 16),
      ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 470),
        child: Text(
          'Precrtaj postojeći nacrt ili crtaj od nule, pomiči zidove dok mjere ne sjednu, opremi prostorije namještajem stvarnih '
          'dimenzija i prošeći kroz kuću u 3D-u. Projekti ostaju na tvom računalu.',
          style: AppText.ui(size: compact ? 14.5 : 16, color: Pal.inkSoft, height: 1.5),
        ),
      ),
      SizedBox(height: compact ? 18 : 24),
      Wrap(spacing: 10, runSpacing: 10, children: [
        FilledButton.icon(
          onPressed: _newEmpty,
          icon: const Icon(Icons.add, size: 18),
          label: const Text('Novi projekt'),
          style: FilledButton.styleFrom(minimumSize: const Size(0, 46), padding: const EdgeInsets.symmetric(horizontal: 20)),
        ),
        OutlinedButton.icon(
          onPressed: _fromImage,
          icon: const Icon(Icons.upload_file_outlined, size: 18),
          label: const Text('Učitaj sliku nacrta'),
          style: OutlinedButton.styleFrom(minimumSize: const Size(0, 46), padding: const EdgeInsets.symmetric(horizontal: 18)),
        ),
        TextButton.icon(
          onPressed: _scrollToTemplates,
          icon: const Icon(Icons.dashboard_customize_outlined, size: 18),
          label: const Text('Predlošci'),
          style: TextButton.styleFrom(minimumSize: const Size(0, 46), padding: const EdgeInsets.symmetric(horizontal: 14)),
        ),
      ]),
    ]);
    final drawing = AspectRatio(
      aspectRatio: compact ? 1.35 : (wide ? 1.2 : 1.6),
      child: Container(
        decoration: BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.circular(Radii.m),
          border: Border.all(color: Pal.line),
          boxShadow: Shadows.raised,
        ),
        clipBehavior: Clip.antiAlias,
        child: Stack(children: [
          Positioned.fill(
            child: AnimatedBuilder(
              animation: _draw,
              builder: (_, __) => PlanPreview(
                plan: _templatePlans['house']!,
                detailed: true,
                reveal: Curves.easeInOutCubic.transform(_draw.value),
                padding: 0.1,
              ),
            ),
          ),
          Positioned(
            right: 14,
            bottom: 12,
            child: Text('Predložak: obiteljska kuća, 120 m²', style: AppText.narrow(size: 12, color: Pal.muted)),
          ),
        ]),
      ),
    );
    return _constrained(Padding(
      padding: EdgeInsets.only(top: wide ? 44 : (compact ? 20 : 32), bottom: compact ? 28 : 40),
      child: wide
          ? Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
              Expanded(flex: 5, child: copy),
              const SizedBox(width: 48),
              Expanded(flex: 6, child: ConstrainedBox(constraints: const BoxConstraints(maxHeight: 440), child: drawing)),
            ])
          : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [copy, SizedBox(height: compact ? 24 : 32), drawing]),
    ));
  }

  /// Kratki vodič: stvarni redoslijed rada u aplikaciji.
  Widget _steps(bool compact) {
    const items = [
      (Icons.upload_file_outlined, 'Podloga', 'Učitaj sliku ili PDF nacrta i postavi mjerilo – ili kreni od praznog papira ili predloška.'),
      (Icons.space_dashboard_outlined, 'Tlocrt', 'Crtaj prostorije i zidove, dodaj vrata, prozore i namještaj stvarnih mjera.'),
      (Icons.view_in_ar_outlined, '3D i izvoz', 'Prošeći kroz kuću, promijeni materijale i izvezi PDF, sliku ili troškovnik.'),
    ];
    Widget step(int i) {
      final (icon, title, text) = items[i];
      return Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(Radii.m), border: Border.all(color: Pal.line)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(color: Pal.accentSoft, borderRadius: BorderRadius.circular(Radii.s)),
            child: Icon(icon, size: 19, color: Pal.accentDeep),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${i + 1}. $title', style: AppText.ui(size: 14, weight: FontWeight.w700)),
              const SizedBox(height: 3),
              Text(text, style: AppText.ui(size: 12.5, color: Pal.muted, height: 1.4)),
            ]),
          ),
        ]),
      );
    }

    return _constrained(Padding(
      padding: const EdgeInsets.only(bottom: 40),
      child: LayoutBuilder(builder: (_, box) {
        if (box.maxWidth < 760) {
          return Column(children: [
            for (var i = 0; i < items.length; i++) Padding(padding: const EdgeInsets.only(bottom: 10), child: step(i)),
          ]);
        }
        return IntrinsicHeight(
          child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            for (var i = 0; i < items.length; i++) ...[
              if (i > 0) const SizedBox(width: 16),
              Expanded(child: step(i)),
            ],
          ]),
        );
      }),
    ));
  }

  Widget _projectsHeader(bool compact) {
    final title = Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
      Text('Moji projekti', style: AppText.ui(size: 20, weight: FontWeight.w700, spacing: -0.3)),
      if (projects.isNotEmpty) ...[
        const SizedBox(width: 8),
        Text('${projects.length}', style: AppText.narrow(size: 16, color: Pal.muted)),
      ],
    ]);
    if (projects.isEmpty) return _constrained(Padding(padding: const EdgeInsets.only(bottom: 14), child: title));
    final search = SizedBox(
      height: 40,
      child: TextField(
        controller: _search,
        onChanged: (v) => setState(() => _query = v),
        style: AppText.ui(size: 13.5),
        decoration: InputDecoration(
          hintText: 'Traži projekt po nazivu',
          fillColor: Colors.white,
          prefixIcon: const Icon(Icons.search, size: 18, color: Pal.muted),
          prefixIconConstraints: const BoxConstraints(minWidth: 38),
          suffixIcon: _query.isEmpty
              ? null
              : IconButton(
                  tooltip: 'Očisti pretragu',
                  icon: const Icon(Icons.close, size: 16),
                  onPressed: () => setState(() {
                    _search.clear();
                    _query = '';
                  }),
                ),
        ),
      ),
    );
    final sort = PopupMenuButton<String>(
      tooltip: 'Poredaj',
      initialValue: _sort,
      onSelected: (v) => setState(() => _sort = v),
      itemBuilder: (_) => const [
        PopupMenuItem(value: 'recent', child: Text('Zadnje uređeni')),
        PopupMenuItem(value: 'name', child: Text('Po nazivu')),
        PopupMenuItem(value: 'area', child: Text('Po površini')),
      ],
      child: Container(
        height: 40,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(8), border: Border.all(color: Pal.line)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.sort, size: 18, color: Pal.inkSoft),
          const SizedBox(width: 6),
          Text({'recent': 'Zadnje uređeni', 'name': 'Po nazivu', 'area': 'Po površini'}[_sort]!,
              style: AppText.ui(size: 13, weight: FontWeight.w600)),
          const Icon(Icons.expand_more, size: 18, color: Pal.muted),
        ]),
      ),
    );
    return _constrained(Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: compact
          ? Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              title,
              const SizedBox(height: 12),
              Row(children: [Expanded(child: search), const SizedBox(width: 8), sort]),
            ])
          : Row(children: [
              title,
              const Spacer(),
              SizedBox(width: 280, child: search),
              const SizedBox(width: 8),
              sort,
            ]),
    ));
  }

  Widget _emptyProjects() => _constrained(Padding(
        padding: const EdgeInsets.only(bottom: 40),
        child: Container(
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 28),
          decoration: BoxDecoration(
            color: Colors.white.withValues(alpha: 0.6),
            borderRadius: BorderRadius.circular(Radii.m),
            border: Border.all(color: Pal.line),
          ),
          child: Column(children: [
            const Icon(Icons.home_work_outlined, size: 30, color: Pal.muted),
            const SizedBox(height: 10),
            Text('Još nemaš projekata', style: AppText.ui(size: 15, weight: FontWeight.w700)),
            const SizedBox(height: 4),
            Text('Kreni od praznog papira, slike postojećeg nacrta ili jednog od predložaka ispod.',
                textAlign: TextAlign.center, style: AppText.ui(size: 13, color: Pal.muted, height: 1.4)),
            const SizedBox(height: 16),
            Wrap(alignment: WrapAlignment.center, spacing: 8, runSpacing: 8, children: [
              FilledButton.icon(onPressed: _newEmpty, icon: const Icon(Icons.add, size: 18), label: const Text('Novi projekt')),
              OutlinedButton.icon(onPressed: _import, icon: const Icon(Icons.file_open_outlined, size: 18), label: const Text('Otvori datoteku')),
            ]),
          ]),
        ),
      ));

  Widget _noResults() => _constrained(Padding(
        padding: const EdgeInsets.only(bottom: 40),
        child: Container(
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
          decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(Radii.m), border: Border.all(color: Pal.line)),
          child: Column(children: [
            const Icon(Icons.search_off, size: 26, color: Pal.muted),
            const SizedBox(height: 8),
            Text('Nijedan projekt ne sadrži „${_query.trim()}”', textAlign: TextAlign.center, style: AppText.ui(size: 14, weight: FontWeight.w600)),
            const SizedBox(height: 10),
            TextButton(
              onPressed: () => setState(() {
                _search.clear();
                _query = '';
              }),
              child: const Text('Prikaži sve projekte'),
            ),
          ]),
        ),
      ));

  Widget _section(String title, String? count) => _constrained(Padding(
        padding: const EdgeInsets.only(top: 4, bottom: 16),
        child: Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
          Text(title, style: AppText.ui(size: 20, weight: FontWeight.w700, spacing: -0.3)),
          if (count != null) ...[
            const SizedBox(width: 8),
            Text(count, style: AppText.narrow(size: 16, color: Pal.muted)),
          ],
        ]),
      ));

  Widget _grid(List<Widget> children) => SliverToBoxAdapter(
        child: _constrained(Padding(
          padding: const EdgeInsets.only(bottom: 40),
          child: LayoutBuilder(builder: (context, box) {
            final cols = (box.maxWidth / 260).floor().clamp(1, 4);
            final w = (box.maxWidth - (cols - 1) * 16) / cols;
            return SizedBox(
              width: box.maxWidth,
              child: Wrap(spacing: 16, runSpacing: 16, children: [for (final c in children) SizedBox(width: w, child: c)]),
            );
          }),
        )),
      );

  Widget _card({required Widget preview, required String title, required String subtitle, required VoidCallback onTap, Widget? menu}) =>
      _HoverCard(
        onTap: onTap,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          AspectRatio(
            aspectRatio: 1.5,
            child: Container(
              decoration: const BoxDecoration(color: Color(0xFFF6F8F7), border: Border(bottom: BorderSide(color: Pal.lineSoft))),
              child: preview,
            ),
          ),
          Padding(
            padding: EdgeInsets.fromLTRB(14, 12, menu == null ? 14 : 4, 12),
            child: Row(children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.ui(size: 14.5, weight: FontWeight.w600)),
                  const SizedBox(height: 3),
                  Text(subtitle, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppText.ui(size: 12.5, color: Pal.muted, height: 1.35)),
                ]),
              ),
              if (menu != null) menu,
            ]),
          ),
        ]),
      );

  Widget _projectCard(ProjectMeta m) {
    final plan = _plans[m.id];
    return _card(
      preview: plan == null || plan.isEmpty
          ? Center(child: Text('Prazan tlocrt', style: AppText.ui(size: 12.5, color: Pal.muted)))
          : PlanPreview(plan: plan),
      title: m.name,
      subtitle: '${m.area > 0 ? '${fmtM2(m.area)} · ' : ''}${m.rooms} ${m.rooms == 1 ? 'prostorija' : 'prostorija'}\nUređeno ${_ago(m.updated)}',
      onTap: () => _open(m.id),
      menu: PopupMenuButton<String>(
        tooltip: 'Više',
        icon: const Icon(Icons.more_horiz, color: Pal.muted),
        onSelected: (v) {
          switch (v) {
            case 'open':
              _open(m.id);
            case 'rename':
              _rename(m);
            case 'dup':
              store.duplicate(m.id).then((_) {
                if (!mounted) return;
                setState(_reload);
                ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Napravljena je kopija projekta „${m.name}”.')));
              });
            case 'export':
              final p = store.load(m.id);
              if (p != null) {
                store.attachImages(m.id, p).then((_) =>
                    downloadText(const JsonEncoder.withIndent('  ').convert(p.toJson()), '${m.name}.planstratiq.json'));
              }
            case 'delete':
              _delete(m);
          }
        },
        itemBuilder: (_) => const [
          PopupMenuItem(value: 'open', child: ListTile(dense: true, leading: Icon(Icons.open_in_new, size: 18), title: Text('Otvori'))),
          PopupMenuItem(value: 'rename', child: ListTile(dense: true, leading: Icon(Icons.edit_outlined, size: 18), title: Text('Preimenuj'))),
          PopupMenuItem(value: 'dup', child: ListTile(dense: true, leading: Icon(Icons.copy_outlined, size: 18), title: Text('Napravi kopiju'))),
          PopupMenuItem(value: 'export', child: ListTile(dense: true, leading: Icon(Icons.save_alt, size: 18), title: Text('Spremi kao datoteku'))),
          PopupMenuDivider(),
          PopupMenuItem(
              value: 'delete',
              child: ListTile(
                  dense: true,
                  leading: Icon(Icons.delete_outline, size: 18, color: Pal.danger),
                  title: Text('Obriši', style: TextStyle(color: Pal.danger)))),
        ],
      ),
    );
  }

  Widget _templateCard(PlanTemplate t) =>
      _card(preview: PlanPreview(plan: _templatePlans[t.id]!), title: t.name, subtitle: t.description, onTap: () => _fromTemplate(t));

  Widget _blankCard() => _card(
        preview: CustomPaint(painter: _BlankPaper()),
        title: 'Prazan papir',
        subtitle: 'Nacrtaj prostorije od nule, zid po zid ili pravokutnicima',
        onTap: _newEmpty,
      );

  Widget _footer() => _constrained(Padding(
        padding: const EdgeInsets.only(top: 8, bottom: 40),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Divider(),
          const SizedBox(height: 16),
          Text(
            'Projekti se spremaju automatski u ovaj preglednik. Za prijenos na drugo računalo spremi projekt kao datoteku i otvori je tamo.',
            style: AppText.ui(size: 12.5, color: Pal.muted, height: 1.4),
          ),
        ]),
      ));
}

class _Logo extends StatelessWidget {
  const _Logo();

  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
        SizedBox(width: 26, height: 26, child: CustomPaint(painter: LogoMark())),
        const SizedBox(width: 10),
        Text('Planstratiq', style: AppText.ui(size: 18, weight: FontWeight.w800, spacing: -0.4)),
      ]);
}

/// Znak: tlocrt s jednim otvorom vrata.
class LogoMark extends CustomPainter {
  LogoMark({this.color = Pal.ink});
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width;
    final p = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = s * 0.13
      ..strokeCap = StrokeCap.square;
    final path = Path()
      ..moveTo(s * 0.42, s * 0.08)
      ..lineTo(s * 0.92, s * 0.08)
      ..lineTo(s * 0.92, s * 0.92)
      ..lineTo(s * 0.08, s * 0.92)
      ..lineTo(s * 0.08, s * 0.45);
    canvas.drawPath(path, p);
    canvas.drawLine(Offset(s * 0.5, s * 0.08), Offset(s * 0.5, s * 0.55), p..strokeWidth = s * 0.08);
    canvas.drawArc(Rect.fromCircle(center: Offset(s * 0.08, s * 0.08), radius: s * 0.34), 0, 1.5708, false,
        Paint()
          ..color = Pal.accent
          ..style = PaintingStyle.stroke
          ..strokeWidth = s * 0.07);
  }

  @override
  bool shouldRepaint(covariant LogoMark old) => old.color != color;
}

class _BlankPaper extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final p = Paint()..color = const Color(0xFFE3E8E5);
    for (var x = 0.0; x < size.width; x += 16) {
      canvas.drawLine(Offset(x, 0), Offset(x, size.height), p);
    }
    for (var y = 0.0; y < size.height; y += 16) {
      canvas.drawLine(Offset(0, y), Offset(size.width, y), p);
    }
    final c = size.center(Offset.zero);
    final plus = Paint()
      ..color = Pal.accent
      ..strokeWidth = 2.5
      ..strokeCap = StrokeCap.round;
    canvas.drawLine(c - const Offset(14, 0), c + const Offset(14, 0), plus);
    canvas.drawLine(c - const Offset(0, 14), c + const Offset(0, 14), plus);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

/// Kartica s tihim podizanjem na prelazak mišem i jasnim fokusom tipkovnice.
class _HoverCard extends StatefulWidget {
  const _HoverCard({required this.child, required this.onTap});
  final Widget child;
  final VoidCallback onTap;

  @override
  State<_HoverCard> createState() => _HoverCardState();
}

class _HoverCardState extends State<_HoverCard> {
  bool _hover = false;
  bool _focus = false;

  @override
  Widget build(BuildContext context) {
    final on = _hover || _focus;
    return AnimatedContainer(
      duration: const Duration(milliseconds: 160),
      curve: Curves.easeOut,
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(Radii.m),
        border: Border.all(color: _focus ? Pal.accent : (on ? const Color(0xFFBFC8C4) : Pal.line), width: _focus ? 1.5 : 1),
        boxShadow: on ? Shadows.raised : Shadows.card,
      ),
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(Radii.m),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: widget.onTap,
          onHover: (v) => setState(() => _hover = v),
          onFocusChange: (v) => setState(() => _focus = v),
          child: widget.child,
        ),
      ),
    );
  }
}
