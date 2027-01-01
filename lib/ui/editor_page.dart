import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app/theme.dart';
import '../editor/plan_editor.dart';
import '../editor/plan_export.dart';
import '../models/plan.dart';
import '../models/templates.dart';
import '../state/plan_controller.dart';
import '../state/plan_detect.dart';
import '../state/project_store.dart';
import '../state/share.dart';
import '../viewer/viewer_3d.dart';
import 'catalog_panel.dart';
import 'common.dart';
import 'detect_flow.dart';
import 'pdf_dialog.dart';
import 'home_page.dart' show LogoMark;
import 'plan_preview.dart';
import 'properties_panel.dart';
import 'summary_panel.dart';
import 'web_files.dart';

enum ViewLayout { plan, split, view3d }

class EditorPage extends StatefulWidget {
  const EditorPage({super.key, required this.projectId, this.initialImage});
  final String projectId;
  final PickedFile? initialImage;

  @override
  State<EditorPage> createState() => _EditorPageState();
}

class _EditorPageState extends State<EditorPage> {
  late final PlanController c;
  final editorKey = GlobalKey<PlanEditorState>();
  final zoom = ValueNotifier<double>(50);
  ViewLayout? _layout;
  int tab = 0; // 0 katalog, 1 svojstva, 2 pregled
  Selection _lastSel = Selection.none;

  @override
  void initState() {
    super.initState();
    final store = ProjectStore.instance;
    c = PlanController(
      projectId: widget.projectId,
      initial: store.load(widget.projectId) ?? Plan(name: 'Moj dom'),
      onSave: (p) => store.save(widget.projectId, p),
    );
    c.addListener(_onChange);
    // slike nacrta čuvaju se odvojeno (IndexedDB) i učitavaju naknadno
    store.attachImages(widget.projectId, c.plan).then((any) {
      if (any && mounted) c.imagesAttached();
    });
    store.error.addListener(_onStoreError);
    final img = widget.initialImage;
    if (img != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _applyImage(img));
    }
  }

  void _onStoreError() {
    final e = ProjectStore.instance.error.value;
    if (e != null && mounted) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(e), duration: const Duration(seconds: 8)));
    }
  }

  @override
  void dispose() {
    ProjectStore.instance.error.removeListener(_onStoreError);
    c.removeListener(_onChange);
    c.dispose();
    zoom.dispose();
    super.dispose();
  }

  void _onChange() {
    if (c.selection != _lastSel) {
      _lastSel = c.selection;
      if (c.selection.kind != SelKind.none && tab == 0 && c.tool != Tool.place) setState(() => tab = 1);
    }
  }

  bool get _narrow => MediaQuery.of(context).size.width < 900;

  ViewLayout get layout => _layout ?? (_narrow ? ViewLayout.plan : ViewLayout.split);

  void _snack(String msg) => ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(msg)));

  // ---------------------------------------------------------------- akcije
  Future<void> _applyImage(PickedFile f) async {
    try {
      final (bytes, mime, angle, wasPdf) = await prepareImage(f.bytes, f.type, f.name);
      await c.loadImageBytes(bytes, mime);
      if (angle.abs() > 0.01 && mounted) {
        _snack('Sken je bio nagnut ${angle.abs().toStringAsFixed(1).replaceAll('.', ',')}° – izravnao sam ga.');
      } else if (wasPdf && mounted) {
        _snack('Učitana je prva stranica PDF-a.');
      }
      if (layout == ViewLayout.view3d) setState(() => _layout = ViewLayout.split);
      WidgetsBinding.instance.addPostFrameCallback((_) => editorKey.currentState?.fit());
      if (!mounted) return;
      final auto = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Nacrt je učitan'),
          content: const Text('Mogu pokušati sam prepoznati zidove, vrata i prozore s nacrta, a ti ih zatim samo provjeriš i ispraviš. '
              'Najbolje radi s čistim nacrtom (skenom ili PDF-om pretvorenim u sliku) gdje su zidovi ispunjeni ili šrafirani.'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Precrtat ću ručno')),
            FilledButton.icon(
              onPressed: () => Navigator.pop(ctx, true),
              icon: const Icon(Icons.auto_fix_high, size: 18),
              label: const Text('Prepoznaj zidove'),
            ),
          ],
        ),
      );
      if (!mounted) return;
      if (auto == true && await runDetection(context, c)) return;
      c.setTool(Tool.calibrate);
      _snack('Klikni dvije točke čiju stvarnu udaljenost znaš, npr. početak i kraj kotiranog zida.');
    } catch (e) {
      _snack('Nacrt se ne može učitati. Probaj s PDF, JPG ili PNG datotekom.');
    }
  }

  Future<void> _uploadImage() async {
    final f = await pickFile('image/*,application/pdf,.pdf');
    if (f != null) await _applyImage(f);
  }

  Future<void> _exportPlanPng() async {
    final png = await renderPlanPng(c);
    if (png == null) {
      _snack('Tlocrt je prazan, nema što spremiti.');
      return;
    }
    downloadBytes(png, '${c.plan.name} – tlocrt.png', mime: 'image/png');
  }

  void _exportCsv() => downloadText(buildCsv(c), '${c.plan.name} – troškovnik.csv', mime: 'text/csv;charset=utf-8');

  void _exportJson() => downloadText(c.exportJson(), '${c.plan.name}.planstratiq.json');

  Future<void> _share() async {
    String link;
    try {
      link = await shareLink(c.plan);
    } catch (_) {
      _snack('Ovaj preglednik ne podržava dijeljenje poveznicom. Spremi projekt kao datoteku.');
      return;
    }
    var copied = true;
    try {
      await Clipboard.setData(ClipboardData(text: link));
    } catch (_) {
      copied = false;
    }
    if (!mounted) return;
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Podijeli projekt'),
        content: SizedBox(
          width: 480,
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(
              copied
                  ? 'Poveznica je kopirana. Pošalji je bilo kome: otvorit će vlastitu kopiju tlocrta s namještajem i 3D prikazom.'
                  : 'Kopiraj poveznicu i pošalji je: primatelj otvara vlastitu kopiju tlocrta s namještajem i 3D prikazom.',
              style: AppText.ui(size: 13.5, color: Pal.inkSoft, height: 1.4),
            ),
            const SizedBox(height: 12),
            Container(
              padding: const EdgeInsets.all(10),
              constraints: const BoxConstraints(maxHeight: 120),
              decoration: BoxDecoration(color: Pal.paper, borderRadius: BorderRadius.circular(8), border: Border.all(color: Pal.line)),
              child: SingleChildScrollView(child: SelectableText(link, style: AppText.narrow(size: 12, color: Pal.inkSoft))),
            ),
            const SizedBox(height: 8),
            Text('Slika nacrta iz pozadine se ne dijeli. Poveznica ima ${link.length} znakova.',
                style: AppText.ui(size: 12, color: Pal.muted)),
          ]),
        ),
        actions: [
          TextButton(
            onPressed: () => Clipboard.setData(ClipboardData(text: link)),
            child: const Text('Kopiraj ponovno'),
          ),
          FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('Gotovo')),
        ],
      ),
    );
  }

  Future<void> _rename() async {
    final ctrl = TextEditingController(text: c.plan.name);
    final v = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Naziv projekta'),
        content: TextField(controller: ctrl, autofocus: true, onSubmitted: (s) => Navigator.pop(ctx, s)),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Odustani')),
          FilledButton(onPressed: () => Navigator.pop(ctx, ctrl.text), child: const Text('Spremi')),
        ],
      ),
    );
    if (v != null && v.trim().isNotEmpty) c.rename(v.trim());
  }

  Future<void> _chooseTemplate() async {
    final t = await showDialog<PlanTemplate>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Kreni od predloška'),
        content: SizedBox(
          width: 560,
          child: _narrow
              ? SingleChildScrollView(
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    for (final t in templates)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 8),
                        child: Material(
                          color: Colors.white,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10), side: const BorderSide(color: Pal.line)),
                          clipBehavior: Clip.antiAlias,
                          child: InkWell(
                            onTap: () => Navigator.pop(ctx, t),
                            child: Row(children: [
                              SizedBox(width: 96, height: 76, child: ColoredBox(color: const Color(0xFFF6F8F7), child: PlanPreview(plan: buildTemplatePlan(t)))),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                  Text(t.name, style: AppText.ui(size: 14, weight: FontWeight.w600)),
                                  const SizedBox(height: 2),
                                  Text(t.description, maxLines: 2, overflow: TextOverflow.ellipsis, style: AppText.ui(size: 12, color: Pal.muted)),
                                ]),
                              ),
                              const SizedBox(width: 10),
                            ]),
                          ),
                        ),
                      ),
                  ]),
                )
              : Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            for (final t in templates)
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.all(6),
                  child: Material(
                    color: Colors.white,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10), side: const BorderSide(color: Pal.line)),
                    clipBehavior: Clip.antiAlias,
                    child: InkWell(
                      onTap: () => Navigator.pop(ctx, t),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                        AspectRatio(aspectRatio: 1.3, child: PlanPreview(plan: buildTemplatePlan(t))),
                        Padding(
                          padding: const EdgeInsets.all(10),
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text(t.name, style: AppText.ui(size: 14, weight: FontWeight.w600)),
                            Text(t.description, style: AppText.ui(size: 12, color: Pal.muted)),
                          ]),
                        ),
                      ]),
                    ),
                  ),
                ),
              ),
          ]),
        ),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Odustani'))],
      ),
    );
    if (t != null) {
      c.replaceWith(t.build);
      WidgetsBinding.instance.addPostFrameCallback((_) => editorKey.currentState?.fit());
      _snack('Predložak je postavljen. Možeš ga poništiti s Ctrl+Z.');
    }
  }

  void _emptyAction(String a) {
    switch (a) {
      case 'room':
        c.setTool(Tool.room);
      case 'wall':
        c.setTool(Tool.wall);
      case 'image':
        _uploadImage();
      case 'template':
        _chooseTemplate();
    }
  }

  // ---------------------------------------------------------------- izgled
  @override
  Widget build(BuildContext context) {
    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.keyZ, control: true): c.undo,
        const SingleActivator(LogicalKeyboardKey.keyZ, meta: true): c.undo,
        const SingleActivator(LogicalKeyboardKey.keyY, control: true): c.redo,
        const SingleActivator(LogicalKeyboardKey.keyZ, control: true, shift: true): c.redo,
        const SingleActivator(LogicalKeyboardKey.keyZ, meta: true, shift: true): c.redo,
        const SingleActivator(LogicalKeyboardKey.keyS, control: true): _exportJson,
        const SingleActivator(LogicalKeyboardKey.keyP, control: true): () => showPdfDialog(context, c),
      },
      child: Focus(
        autofocus: true,
        child: ListenableBuilder(
          listenable: c,
          builder: (context, _) => Scaffold(
            backgroundColor: Pal.paper,
            body: Column(children: [
              _topBar(),
              Expanded(
                child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Expanded(child: _main()),
                  if (!_narrow) ...[
                    const VerticalDivider(width: 1, color: Pal.line),
                    SizedBox(width: 340, child: _inspector()),
                  ],
                ]),
              ),
            ]),
            bottomNavigationBar: _narrow ? _mobileBar() : null,
          ),
        ),
      ),
    );
  }

  Widget _topBar() {
    final narrow = _narrow;
    final roomy = MediaQuery.sizeOf(context).width >= 600;
    return Container(
      height: 56,
      padding: const EdgeInsets.symmetric(horizontal: 8),
      decoration: const BoxDecoration(color: Colors.white, border: Border(bottom: BorderSide(color: Pal.line))),
      child: Row(children: [
        IconBtn(icon: Icons.arrow_back, tooltip: 'Moji projekti', onTap: () => Navigator.of(context).maybePop()),
        const SizedBox(width: 4),
        if (!narrow) ...[
          SizedBox(width: 20, height: 20, child: CustomPaint(painter: LogoMark())),
          const SizedBox(width: 12),
        ],
        Flexible(
          child: InkWell(
            onTap: _rename,
            borderRadius: BorderRadius.circular(6),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
              child: narrow
                  ? Row(mainAxisSize: MainAxisSize.min, children: [
                      Flexible(
                        child: Text(c.plan.name,
                            maxLines: 1, overflow: TextOverflow.ellipsis, softWrap: false, style: AppText.ui(size: 14, weight: FontWeight.w700)),
                      ),
                      const SizedBox(width: 4),
                      ValueListenableBuilder(
                        valueListenable: c.saveState,
                        builder: (_, s, __) => Tooltip(
                          message: s,
                          child: _saveIcon(s, 15),
                        ),
                      ),
                    ])
                  : Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(c.plan.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.ui(size: 14.5, weight: FontWeight.w700)),
                      ValueListenableBuilder(
                        valueListenable: c.saveState,
                        builder: (_, s, __) => Row(mainAxisSize: MainAxisSize.min, children: [
                          _saveIcon(s, 13),
                          const SizedBox(width: 4),
                          Text(s, maxLines: 1, style: AppText.ui(size: 11.5, color: s.startsWith('Nije') ? Pal.danger : Pal.muted)),
                        ]),
                      ),
                    ]),
            ),
          ),
        ),
        SizedBox(width: narrow ? 2 : 8),
        if (roomy) const Spacer(),
        _layoutSwitch(narrow),
        SizedBox(width: narrow ? 2 : 6),
        _levelButton(narrow),
        if (roomy) const Spacer(),
        IconBtn(icon: Icons.undo, tooltip: 'Poništi (Ctrl+Z)', onTap: c.canUndo ? c.undo : null),
        if (roomy) IconBtn(icon: Icons.redo, tooltip: 'Ponovi (Ctrl+Y)', onTap: c.canRedo ? c.redo : null),
        if (!narrow) ...[
          const SizedBox(width: 6),
          OutlinedButton.icon(
            onPressed: _uploadImage,
            icon: const Icon(Icons.upload_file_outlined, size: 18),
            label: const Text('Nacrt'),
          ),
        ],
        const SizedBox(width: 4),
        PopupMenuButton<String>(
          tooltip: 'Izvoz i projekt',
          icon: const Icon(Icons.ios_share, color: Pal.inkSoft, size: 20),
          onSelected: (v) {
            switch (v) {
              case 'redo':
                c.redo();
              case 'share':
                _share();
              case 'pdf':
                showPdfDialog(context, c);
              case 'png':
                _exportPlanPng();
              case 'csv':
                _exportCsv();
              case 'json':
                _exportJson();
              case 'image':
                _uploadImage();
              case 'template':
                _chooseTemplate();
            }
          },
          itemBuilder: (_) => [
            if (!roomy) ...[
              PopupMenuItem(
                  value: 'redo', enabled: c.canRedo, child: const ListTile(dense: true, leading: Icon(Icons.redo), title: Text('Ponovi'))),
              const PopupMenuDivider(),
            ],
            const PopupMenuItem(value: 'share', child: ListTile(dense: true, leading: Icon(Icons.link), title: Text('Podijeli poveznicom'))),
            const PopupMenuDivider(),
            const PopupMenuItem(value: 'pdf', child: ListTile(dense: true, leading: Icon(Icons.picture_as_pdf_outlined), title: Text('Izvoz u PDF (za ispis)'))),
            const PopupMenuItem(value: 'png', child: ListTile(dense: true, leading: Icon(Icons.image_outlined), title: Text('Tlocrt kao slika (PNG)'))),
            const PopupMenuItem(value: 'csv', child: ListTile(dense: true, leading: Icon(Icons.table_view_outlined), title: Text('Troškovnik (CSV)'))),
            const PopupMenuItem(value: 'json', child: ListTile(dense: true, leading: Icon(Icons.save_alt), title: Text('Projekt kao datoteka'))),
            const PopupMenuDivider(),
            const PopupMenuItem(value: 'image', child: ListTile(dense: true, leading: Icon(Icons.upload_file_outlined), title: Text('Učitaj sliku nacrta'))),
            const PopupMenuItem(value: 'template', child: ListTile(dense: true, leading: Icon(Icons.dashboard_customize_outlined), title: Text('Zamijeni predloškom'))),
          ],
        ),
        const SizedBox(width: 4),
      ]),
    );
  }

  Widget _saveIcon(String s, double size) => Icon(
        s.startsWith('Spremljeno')
            ? Icons.cloud_done_outlined
            : s.startsWith('Nije')
                ? Icons.cloud_off_outlined
                : Icons.cloud_sync_outlined,
        size: size,
        color: s.startsWith('Nije') ? Pal.danger : Pal.muted,
      );

  // ---------------------------------------------------------------- etaže
  Widget _levelButton(bool narrow) {
    final levels = c.plan.levels;
    return PopupMenuButton<String>(
      tooltip: 'Etaže',
      onSelected: (v) {
        if (v.startsWith('L:')) {
          c.switchLevel(int.parse(v.substring(2)));
        } else if (v == 'up') {
          c.addLevel(above: true);
          _snack('Dodan je ${c.plan.level.name}. Vanjski zidovi preuzeti su s etaže ispod – prilagodi ih po potrebi.');
        } else if (v == 'attic') {
          c.addAttic();
          _snack('Dodano je potkrovlje: vanjski zidovi su koljenski zid (1,2 m), a strop je kosi, ispod krova. Nagib i oblik krova mijenjaš u desnom panelu.');
        } else if (v == 'down') {
          c.addLevel(above: false);
          _snack('Dodan je ${c.plan.level.name}.');
        } else if (v == 'edit') {
          _editLevels();
        }
      },
      itemBuilder: (_) => [
        for (var i = levels.length - 1; i >= 0; i--)
          PopupMenuItem(
            value: 'L:$i',
            child: Row(children: [
              Icon(i == c.plan.active ? Icons.radio_button_checked : Icons.radio_button_unchecked,
                  size: 18, color: i == c.plan.active ? Pal.accent : Pal.muted),
              const SizedBox(width: 10),
              Expanded(child: Text(levels[i].name)),
              Text(_elev(levels[i].elevation), style: AppText.narrow(size: 12.5, color: Pal.muted)),
            ]),
          ),
        const PopupMenuDivider(),
        const PopupMenuItem(value: 'up', child: ListTile(dense: true, leading: Icon(Icons.add), title: Text('Dodaj kat iznad'))),
        if (!levels.last.attic)
          const PopupMenuItem(value: 'attic', child: ListTile(dense: true, leading: Icon(Icons.roofing), title: Text('Dodaj potkrovlje'))),
        const PopupMenuItem(value: 'down', child: ListTile(dense: true, leading: Icon(Icons.vertical_align_bottom), title: Text('Dodaj podrum'))),
        const PopupMenuItem(value: 'edit', child: ListTile(dense: true, leading: Icon(Icons.edit_outlined), title: Text('Uredi etaže…'))),
      ],
      child: Container(
        height: 40,
        padding: const EdgeInsets.symmetric(horizontal: 10),
        decoration: BoxDecoration(color: Pal.paper, borderRadius: BorderRadius.circular(11), border: Border.all(color: Pal.lineSoft)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.layers_outlined, size: 18, color: Pal.inkSoft),
          if (!narrow || levels.length > 1) ...[
            const SizedBox(width: 6),
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: narrow ? 70 : 120),
              child: Text(c.plan.level.name,
                  maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.ui(size: 13, weight: FontWeight.w600)),
            ),
          ],
          const Icon(Icons.arrow_drop_down, size: 18, color: Pal.muted),
        ]),
      ),
    );
  }

  static String _elev(double e) => '${e >= 0 ? '+' : '−'}${e.abs().toStringAsFixed(2).replaceAll('.', ',')}';

  Future<void> _editLevels() async {
    await showDialog<void>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setD) {
          final levels = c.plan.levels;
          return AlertDialog(
            title: const Text('Etaže'),
            content: SizedBox(
              width: 460,
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                Text('Visina kote poda računa se sama: svijetla visina etaže + 25 cm međukatne konstrukcije.',
                    style: AppText.ui(size: 12.5, color: Pal.muted)),
                const SizedBox(height: 12),
                for (var i = levels.length - 1; i >= 0; i--)
                  Padding(
                    key: ValueKey(levels[i].id),
                    padding: const EdgeInsets.only(bottom: 10),
                    child: Row(children: [
                      Expanded(
                        flex: 5,
                        child: TextFormField(
                          initialValue: levels[i].name,
                          decoration: InputDecoration(labelText: 'Naziv', helperText: 'kota ${_elev(levels[i].elevation)} m'),
                          onFieldSubmitted: (v) {
                            c.renameLevel(i, v);
                            setD(() {});
                          },
                          onChanged: (v) => c.renameLevel(i, v),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        flex: 3,
                        child: levels[i].attic
                            ? NumField(
                                label: 'Koljenski zid',
                                value: levels[i].kneeWall,
                                onSubmit: (v) {
                                  c.setAttic(i, kneeWall: v);
                                  setD(() {});
                                },
                              )
                            : NumField(
                                label: 'Visina',
                                value: levels[i].height,
                                onSubmit: (v) {
                                  c.setLevelHeight(i, v);
                                  setD(() {});
                                },
                              ),
                      ),
                      if (i == levels.length - 1)
                        Tooltip(
                          message: 'Potkrovlje (kosi strop ispod krova)',
                          child: Checkbox(
                            value: levels[i].attic,
                            onChanged: (v) {
                              c.setAttic(i, attic: v ?? false);
                              setD(() {});
                            },
                          ),
                        ),
                      IconButton(
                        tooltip: 'Obriši etažu',
                        onPressed: levels.length <= 1
                            ? null
                            : () async {
                                final ok = await showDialog<bool>(
                                  context: ctx,
                                  builder: (c2) => AlertDialog(
                                    title: Text('Obrisati „${levels[i].name}”?'),
                                    content: const Text('Obrisat će se zidovi, prostorije i namještaj te etaže. Možeš poništiti s Ctrl+Z.'),
                                    actions: [
                                      TextButton(onPressed: () => Navigator.pop(c2, false), child: const Text('Odustani')),
                                      FilledButton(onPressed: () => Navigator.pop(c2, true), child: const Text('Obriši')),
                                    ],
                                  ),
                                );
                                if (ok == true) {
                                  c.deleteLevel(i);
                                  setD(() {});
                                }
                              },
                        icon: const Icon(Icons.delete_outline),
                      ),
                    ]),
                  ),
              ]),
            ),
            actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: const Text('Gotovo'))],
          );
        },
      ),
    );
  }

  Widget _layoutSwitch(bool narrow) {
    Widget seg(ViewLayout l, IconData icon, String label) => IconBtn(
          icon: icon,
          tooltip: label,
          label: narrow ? null : label,
          active: layout == l,
          onTap: () => setState(() => _layout = l),
          size: 34,
        );
    return Container(
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(color: Pal.paper, borderRadius: BorderRadius.circular(11), border: Border.all(color: Pal.lineSoft)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        seg(ViewLayout.plan, Icons.grid_on, 'Tlocrt'),
        if (!narrow) seg(ViewLayout.split, Icons.vertical_split_outlined, 'Oboje'),
        seg(ViewLayout.view3d, Icons.view_in_ar_outlined, '3D'),
      ]),
    );
  }

  Widget _main() => Stack(children: [
        Positioned.fill(child: _views()),
        // zašto se objekt nije mogao pomaknuti (kosi strop, otvor stubišta, prozor…)
        Positioned(
          top: 14,
          left: 0,
          right: 0,
          child: IgnorePointer(
            child: Center(
              child: ValueListenableBuilder<String?>(
                valueListenable: c.collisionNote,
                builder: (_, msg, __) => AnimatedSwitcher(
                  duration: const Duration(milliseconds: 180),
                  child: msg == null
                      ? const SizedBox.shrink()
                      : Container(
                          key: ValueKey(msg),
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                          decoration: BoxDecoration(color: Pal.ink.withValues(alpha: 0.88), borderRadius: BorderRadius.circular(20)),
                          child: Row(mainAxisSize: MainAxisSize.min, children: [
                            const Icon(Icons.block, size: 15, color: Color(0xFFFFC8A8)),
                            const SizedBox(width: 6),
                            Text(msg, style: AppText.ui(size: 12.5, weight: FontWeight.w600, color: Colors.white)),
                          ]),
                        ),
                ),
              ),
            ),
          ),
        ),
      ]);

  Widget _views() {
    final editor = _editorArea();
    final viewer = Viewer3D(c: c, compact: layout == ViewLayout.split);
    return switch (layout) {
      ViewLayout.plan => editor,
      ViewLayout.view3d => viewer,
      ViewLayout.split => Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Expanded(child: editor),
          const VerticalDivider(width: 1, color: Pal.line),
          Expanded(child: viewer),
        ]),
    };
  }

  Widget _editorArea() => Stack(children: [
        Positioned.fill(child: PlanEditor(key: editorKey, c: c, onEmptyAction: _emptyAction, zoom: zoom)),
        Positioned(left: 12, top: 12, bottom: 64, child: Align(alignment: Alignment.topLeft, child: _ToolDock(c: c, onCancel: () => editorKey.currentState?.cancelTool()))),
        Positioned(left: 12, bottom: 12, child: _ZoomControls(editorKey: editorKey, zoom: zoom, c: c)),
        Positioned(bottom: 64, left: 86, right: 12, child: Center(child: _ToolHint(c: c))),
        Positioned(right: 12, top: 12, child: IgnorePointer(child: _NorthArrow(deg: c.plan.site.north))),
        if (c.plan.isEmpty && c.plan.image == null && c.tool == Tool.select)
          Positioned.fill(
              child: Padding(
                  padding: EdgeInsets.only(left: _narrow ? 60 : 0, right: _narrow ? 4 : 0),
                  child: Center(child: _EmptyState(onAction: _emptyAction)))),
      ]);

  Widget _inspector() => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Container(
          height: 46,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: const BoxDecoration(color: Colors.white, border: Border(bottom: BorderSide(color: Pal.lineSoft))),
          child: Row(children: [
            _tab(0, 'Katalog', Icons.chair_outlined),
            _tab(1, c.selection.kind == SelKind.none ? 'Svojstva' : 'Odabrano', Icons.tune),
            _tab(2, 'Pregled', Icons.receipt_long_outlined),
          ]),
        ),
        Expanded(
          child: ColoredBox(
            color: Colors.white,
            child: IndexedStack(index: tab, children: [
              CatalogPanel(c: c),
              PropertiesPanel(c: c, onCalibrate: () => _snack('Klikni dvije točke na nacrtu čiju udaljenost znaš.')),
              SummaryPanel(c: c, onExportCsv: _exportCsv, onExportPlan: _exportPlanPng),
            ]),
          ),
        ),
      ]);

  Widget _tab(int i, String label, IconData icon) => Expanded(
        child: Semantics(
          selected: tab == i,
          button: true,
          child: InkWell(
            onTap: () => setState(() => tab = i),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 160),
              alignment: Alignment.center,
              decoration: BoxDecoration(border: Border(bottom: BorderSide(color: tab == i ? Pal.accent : Colors.transparent, width: 2))),
              child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                Icon(icon, size: 16, color: tab == i ? Pal.accent : Pal.muted),
                const SizedBox(width: 6),
                Flexible(
                  child: Text(label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppText.ui(size: 12.5, weight: FontWeight.w600, color: tab == i ? Pal.ink : Pal.muted)),
                ),
              ]),
            ),
          ),
        ),
      );

  Widget _mobileBar() => Container(
        decoration: const BoxDecoration(color: Colors.white, border: Border(top: BorderSide(color: Pal.line))),
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
        child: SafeArea(
          top: false,
          child: Row(children: [
            Expanded(child: _mobileBtn(Icons.chair_outlined, 'Katalog', 0)),
            Expanded(child: _mobileBtn(Icons.tune, c.selection.kind == SelKind.none ? 'Svojstva' : 'Odabrano', 1)),
            Expanded(child: _mobileBtn(Icons.receipt_long_outlined, 'Pregled', 2)),
          ]),
        ),
      );

  Widget _mobileBtn(IconData icon, String label, int i) => InkWell(
        borderRadius: BorderRadius.circular(8),
        onTap: () => _openSheet(i),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Icon(icon, size: 20, color: Pal.inkSoft),
            const SizedBox(height: 2),
            Text(label, style: AppText.ui(size: 11.5, weight: FontWeight.w600, color: Pal.inkSoft)),
          ]),
        ),
      );

  void _openSheet(int i) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.6,
        maxChildSize: 0.92,
        minChildSize: 0.3,
        builder: (ctx, scroll) => ListenableBuilder(
          listenable: c,
          builder: (ctx, _) => Column(children: [
            const SizedBox(height: 8),
            Container(width: 36, height: 4, decoration: BoxDecoration(color: Pal.line, borderRadius: BorderRadius.circular(2))),
            Expanded(
              child: switch (i) {
                0 => CatalogPanel(c: c, onPicked: () => Navigator.pop(ctx)),
                1 => PropertiesPanel(c: c),
                _ => SummaryPanel(c: c, onExportCsv: _exportCsv, onExportPlan: _exportPlanPng),
              },
            ),
          ]),
        ),
      ),
    );
  }
}

// -------------------------------------------------------------------- alati

class _ToolDock extends StatelessWidget {
  const _ToolDock({required this.c, required this.onCancel});
  final PlanController c;
  final VoidCallback onCancel;

  @override
  Widget build(BuildContext context) {
    // alat = ikona + kratki natpis ispod (da se odmah vidi što je što); puni opis u oblačiću
    Widget t(Tool tool, IconData icon, String label, String tip) {
      final on = c.tool == tool;
      return Tooltip(
        message: tip,
        waitDuration: const Duration(milliseconds: 400),
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: () {
            onCancel();
            c.setTool(tool);
          },
          child: Container(
            width: 62,
            padding: const EdgeInsets.symmetric(vertical: 6),
            decoration: BoxDecoration(color: on ? Pal.accent : null, borderRadius: BorderRadius.circular(8)),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Icon(icon, size: 20, color: on ? Colors.white : Pal.inkSoft),
              const SizedBox(height: 2),
              Text(label, textAlign: TextAlign.center, style: AppText.ui(size: 10.5, weight: FontWeight.w600, color: on ? Colors.white : Pal.inkSoft)),
            ]),
          ),
        ),
      );
    }

    Widget cap(String text) => Padding(
          padding: const EdgeInsets.only(top: 8, bottom: 2),
          child: Text(text, style: AppText.ui(size: 9.5, weight: FontWeight.w700, color: Pal.muted)),
        );
    // na niskom prozoru se traka alata lista (kotačić ili povlačenje)
    return FloatPanel(
      child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
        t(Tool.select, Icons.near_me_outlined, 'Odaberi', 'Odabir i pomicanje: klikni zid, prostoriju ili namještaj  V'),
        cap('Crtaj'),
        t(Tool.room, Icons.crop_square, 'Soba', 'Prostorija: povuci pravokutnik, zidovi se naprave sami  R'),
        t(Tool.wall, Icons.polyline_outlined, 'Zid', 'Zidovi: klik po klik, upiši duljinu i Enter  W'),
        cap('Dodaj'),
        t(Tool.door, Icons.door_front_door_outlined, 'Vrata', 'Vrata: klikni na zid  D'),
        t(Tool.window, Icons.window_outlined, 'Prozor', 'Prozor: klikni na zid  P'),
        t(Tool.balcony, Icons.balcony_outlined, 'Balkonska\nvrata', 'Balkonska vrata: klikni na vanjski zid'),
        t(Tool.passage, Icons.space_bar, 'Prolaz', 'Prolaz bez vrata: klikni na zid'),
        cap('Alati'),
        t(Tool.measure, Icons.straighten, 'Mjeri', 'Mjerenje udaljenosti između dvije točke  M'),
        t(Tool.note, Icons.sticky_note_2_outlined, 'Bilješka', 'Bilješka (papirić s tekstom) na tlocrtu  N'),
        t(Tool.section, Icons.vertical_split_outlined, 'Presjek', 'Presjek kuće: klikni dvije točke kroz kuću  S'),
        if (c.plan.image != null) t(Tool.calibrate, Icons.photo_size_select_small, 'Mjerilo', 'Mjerilo nacrta: dvije točke poznate udaljenosti'),
      ])),
    );
  }
}

class _ToolHint extends StatelessWidget {
  const _ToolHint({required this.c});
  final PlanController c;

  @override
  Widget build(BuildContext context) {
    final text = switch (c.tool) {
      Tool.select => null,
      Tool.wall => 'Klikni početak zida, pa svaki sljedeći kut. Upiši duljinu i pritisni Enter za točnu mjeru. Esc završava.',
      Tool.room => 'Povuci pravokutnik. Zidovi se spajaju sa susjednim prostorijama, a površina se računa sama.',
      Tool.door => 'Klikni na zid gdje želiš vrata. Poslije ih možeš povući duž zida.',
      Tool.window => 'Klikni na zid gdje želiš prozor.',
      Tool.balcony => 'Klikni na vanjski zid gdje želiš balkonska vrata.',
      Tool.passage => 'Klikni na zid gdje želiš prolaz bez vrata.',
      Tool.measure => 'Klikni dvije točke da izmjeriš udaljenost. Treći klik počinje novo mjerenje.',
      Tool.calibrate => 'Klikni dvije točke na nacrtu čiju stvarnu udaljenost znaš, npr. početak i kraj kotiranog zida.',
      Tool.note => 'Klikni na tlocrt gdje želiš bilješku i upiši tekst. Bilješku poslije možeš povući.',
      Tool.section => 'Klikni dvije točke kroz kuću – nastane crta presjeka A–A i otvori se presjek. Poslije ga otvaraš klikom na oznaku A.',
      Tool.place => 'Klikni gdje želiš postaviti: ${c.placing?.name ?? ''}. Uz zid se sam okrene. Shift+klik postavlja više komada.',
    };
    if (text == null) return const SizedBox.shrink();
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 560),
      child: Container(
        padding: const EdgeInsets.fromLTRB(14, 9, 8, 9),
        decoration: BoxDecoration(color: Pal.ink.withAlpha(235), borderRadius: BorderRadius.circular(10)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Flexible(child: Text(text, style: AppText.ui(size: 12.5, color: Colors.white, height: 1.35))),
          const SizedBox(width: 8),
          InkWell(
            onTap: () => c.setTool(Tool.select),
            borderRadius: BorderRadius.circular(6),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              child: Text('Gotovo', style: AppText.ui(size: 12.5, weight: FontWeight.w700, color: const Color(0xFF8FD3CC))),
            ),
          ),
        ]),
      ),
    );
  }
}

class _ZoomControls extends StatelessWidget {
  const _ZoomControls({required this.editorKey, required this.zoom, required this.c});
  final GlobalKey<PlanEditorState> editorKey;
  final PlanController c;
  final ValueNotifier<double> zoom;

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<double>(valueListenable: zoom, builder: (context, scale, _) => _build(scale));

  Widget _build(double scale) {
    final ed = editorKey.currentState;
    // mjerilo: odaberi lijepu duljinu oko 80 px
    const nice = [0.5, 1.0, 2.0, 5.0, 10.0, 20.0];
    final meters = nice.firstWhere((m) => m * scale >= 60, orElse: () => 20);
    return FloatPanel(
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        IconBtn(icon: Icons.remove, tooltip: 'Udalji  −', size: 32, onTap: () => ed?.zoomBy(1 / 1.25)),
        IconBtn(icon: Icons.add, tooltip: 'Približi  +', size: 32, onTap: () => ed?.zoomBy(1.25)),
        IconBtn(icon: Icons.fit_screen_outlined, tooltip: 'Cijeli tlocrt  0', size: 32, onTap: () => ed?.fit()),
        IconBtn(
            icon: Icons.straighten,
            tooltip: c.showDims ? 'Sakrij detaljne kote' : 'Prikaži detaljne kote (prostorije, otvori)',
            size: 32,
            active: c.showDims,
            onTap: () => c.setShowDims(!c.showDims)),
        const SizedBox(width: 8),
        Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Container(
            width: meters * scale,
            height: 6,
            decoration: const BoxDecoration(
              border: Border(left: BorderSide(color: Pal.ink), right: BorderSide(color: Pal.ink), bottom: BorderSide(color: Pal.ink)),
            ),
          ),
          Text(meters < 1 ? '50 cm' : '${meters.round()} m', style: AppText.narrow(size: 10.5, color: Pal.inkSoft)),
        ]),
        const SizedBox(width: 8),
      ]),
    );
  }
}

class _EmptyState extends StatelessWidget {
  const _EmptyState({required this.onAction});
  final void Function(String) onAction;

  @override
  Widget build(BuildContext context) {
    Widget action(IconData icon, String title, String sub, String id) => Material(
          color: Colors.white,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10), side: const BorderSide(color: Pal.line)),
          child: InkWell(
            borderRadius: BorderRadius.circular(10),
            onTap: () => onAction(id),
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Row(children: [
                Icon(icon, color: Pal.accent),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(title, style: AppText.ui(size: 13.5, weight: FontWeight.w600)),
                    Text(sub, style: AppText.ui(size: 12, color: Pal.muted)),
                  ]),
                ),
              ]),
            ),
          ),
        );
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 380),
      child: FloatPanel(
        radius: 14,
        padding: const EdgeInsets.all(18),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('Papir je prazan', style: AppText.ui(size: 18, weight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text('Odaberi kako želiš početi. Sve mjere možeš kasnije mijenjati.', style: AppText.ui(size: 13, color: Pal.muted)),
          const SizedBox(height: 14),
          action(Icons.crop_square, 'Nacrtaj prostoriju', 'Povuci pravokutnik, pa dodaj sljedeću uz nju', 'room'),
          const SizedBox(height: 8),
          action(Icons.polyline_outlined, 'Crtaj zid po zid', 'Za prostorije nepravilnog oblika', 'wall'),
          const SizedBox(height: 8),
          action(Icons.upload_file_outlined, 'Precrtaj nacrt', 'Učitaj sliku ili sken tlocrta kao podlogu', 'image'),
          const SizedBox(height: 8),
          action(Icons.dashboard_customize_outlined, 'Kreni od predloška', 'Kuća ili stan s rasporedom namještaja', 'template'),
        ]),
      ),
    );
  }
}


/// Strelica sjevera u kutu tlocrta (prema Svojstva → Lokacija i sunce).
class _NorthArrow extends StatelessWidget {
  const _NorthArrow({required this.deg});
  final double deg;

  @override
  Widget build(BuildContext context) => Tooltip(
        message: 'Sjever',
        child: Container(
          width: 44,
          height: 44,
          decoration: BoxDecoration(
            color: Colors.white.withAlpha(230),
            shape: BoxShape.circle,
            border: Border.all(color: Pal.line),
          ),
          child: Transform.rotate(
            angle: deg * 3.141592653589793 / 180,
            child: CustomPaint(painter: _NorthPainter()),
          ),
        ),
      );
}

class _NorthPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final c = size.center(Offset.zero);
    final up = Path()
      ..moveTo(c.dx, c.dy - 15)
      ..lineTo(c.dx + 6, c.dy + 3)
      ..lineTo(c.dx, c.dy)
      ..lineTo(c.dx - 6, c.dy + 3)
      ..close();
    canvas.drawPath(up, Paint()..color = Pal.ink);
    final tp = TextPainter(
      text: TextSpan(text: 'S', style: AppText.ui(size: 10, weight: FontWeight.w800, color: Pal.ink)),
      textDirection: TextDirection.ltr,
    )..layout();
    tp.paint(canvas, Offset(c.dx - tp.width / 2, c.dy + 4));
  }

  @override
  bool shouldRepaint(covariant CustomPainter old) => false;
}
