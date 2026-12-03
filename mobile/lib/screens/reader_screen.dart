import '../l10n/localization.dart';
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data' show BytesBuilder;
import 'dart:ui' as ui;

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../services.dart';
import '../services/reader_cache.dart';
import '../services/vocab_store.dart';
import '../theme/tokens.dart';
import '../widgets/translation_attribution.dart';
import '../widgets/offline_notice.dart';
import '../widgets/app_components.dart';
import '../widgets/vocab_bookmark.dart';

const _storyPath = 'assets/story/index.html';
const _panelPath = 'assets/story/panel.png';
const _verified = String.fromEnvironment('SWIPELATE_READER_HOSTS');
const _images = String.fromEnvironment('SWIPELATE_READER_IMAGE_HOSTS');
final _verifiedHosts = _verified
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .where((s) => s.isNotEmpty)
    .toSet();
final _imageHosts = _images
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .where((s) => s.isNotEmpty)
    .toSet();

bool _https(Uri uri) =>
    uri.scheme == 'https' &&
    uri.host.isNotEmpty &&
    uri.userInfo.isEmpty &&
    uri.port == 443;
bool _fixture(Uri uri) =>
    uri.scheme == 'file' && uri.path.endsWith('/$_storyPath');
String _cacheKey(Uri chapter, Json item, OcrScript script) => sha256
    .convert(
      utf8.encode(
        jsonEncode([
          1,
          chapter.removeFragment().toString(),
          item['id'],
          item['value'],
          'vi',
          if (item['image'] == true) script.name,
        ]),
      ),
    )
    .toString();

class ReaderView extends StatefulWidget {
  const ReaderView({
    super.key,
    required this.active,
    required this.api,
    required this.cache,
    this.vocab,
  });
  final bool active;
  final SwipelateApi api;
  final ReaderCache cache;
  final VocabStore? vocab;

  @override
  State<ReaderView> createState() => _ReaderViewState();
}

class _ReaderViewState extends State<ReaderView> {
  final _imageAttempts = ImageAttempts();
  final _address = TextEditingController();
  final _http = HttpClient()..connectionTimeout = const Duration(seconds: 8);
  late final WebViewController _web;
  late final Timer _timer;
  Uri? _chapter;
  bool _opened = false;
  bool _pendingFixture = false;
  bool _busy = false;
  bool _enabled = false;
  bool _bilingual = true;
  bool _loaded = false;
  String? _error;
  int _revision = 0;
  int _pageProgress = 0;
  bool _configuring = false, _translating = false;
  bool _openingSelection = false;
  final _translatedIds = <String>{};
  bool _hasOffline = false;
  OcrScript _script = OcrScript.japanese;

  bool get _supported =>
      _chapter != null &&
      (_fixture(_chapter!) || _verifiedHosts.contains(_chapter!.host));

  Future<void> _bookmarkSelection() async {
    final store = widget.vocab;
    if (store == null || !_supported || _openingSelection) return;
    setState(() => _openingSelection = true);
    final revision = _revision;
    try {
      final raw = await _web.runJavaScriptReturningResult(
        'String(window.getSelection() || "").slice(0, 1001)',
      );
      if (!mounted || revision != _revision || !widget.active) return;
      var selection = raw.toString();
      if (selection.startsWith('"')) {
        selection = jsonDecode(selection) as String;
      }
      selection = selection.trim();
      if (selection.isEmpty || selection.length > 1000) {
        showAppToast(context, context.l10n.vocabSelectText);
        return;
      }
      final result = (await widget.api.translate([
        selection,
      ], target: 'vi')).single;
      if (!mounted || revision != _revision || !widget.active) return;
      await showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(context.l10n.translation),
          scrollable: true,
          content: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              SelectableText(selection),
              const SizedBox(height: 8),
              SelectableText(result.text),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text(context.l10n.vocabClose),
            ),
            VocabBookmark(store: store, front: selection, translation: result),
          ],
        ),
      );
    } on Object catch (error) {
      if (!mounted) return;
      showAppToast(
        context,
        error is ApiError ? error.message : context.l10n.vocabLocalError,
      );
    } finally {
      if (mounted) setState(() => _openingSelection = false);
    }
  }

  @override
  void initState() {
    super.initState();
    _web = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (request) {
            if (!request.isMainFrame) return NavigationDecision.navigate;
            final uri = Uri.tryParse(request.url);
            return uri != null &&
                    (_https(uri) || (_pendingFixture && _fixture(uri)))
                ? NavigationDecision.navigate
                : NavigationDecision.prevent;
          },
          onPageStarted: (_) {
            if (!mounted) return;
            _revision++;
            _imageAttempts.retry();
            setState(() {
              _loaded = false;
              _pageProgress = 0;
              _translatedIds.clear();
              _hasOffline = false;
              _chapter = null;
              _enabled = false;
              _error = null;
            });
          },
          onProgress: (progress) {
            if (mounted) setState(() => _pageProgress = progress.clamp(0, 100));
          },
          onPageFinished: (url) {
            unawaited(_finish(url));
          },
          onWebResourceError: (error) {
            if (error.isForMainFrame == true && mounted) {
              setState(() {
                _error = context.l10n.pageOpenError;
                _loaded = false;
              });
            }
          },
        ),
      );
    _timer = Timer.periodic(
      const Duration(milliseconds: 500),
      (_) => unawaited(_tick()),
    );
  }

  Future<void> _finish(String url) async {
    if (!mounted || await _web.currentUrl() != url || !mounted) return;
    final uri = Uri.tryParse(url);
    if (uri == null || !(_https(uri) || (_pendingFixture && _fixture(uri)))) {
      return;
    }
    setState(() {
      _chapter = uri;
      _loaded = true;
      _pageProgress = 100;
      _pendingFixture = false;
      if (_https(uri)) _address.text = url;
    });
  }

  void _open({bool demo = false}) {
    final address = _address.text.trim();
    final uri = Uri.tryParse(
      address.contains('://') ? address : 'https://$address',
    );
    if (!demo && (uri == null || !_https(uri))) {
      setState(() => _error = context.l10n.invalidUrl);
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      _opened = true;
      _loaded = false;
      _pageProgress = 0;
      _enabled = false;
      _pendingFixture = demo;
      _error = null;
    });
    unawaited(
      demo ? _web.loadFlutterAsset(_storyPath) : _web.loadRequest(uri!),
    );
  }

  Future<void> _toggleTranslation() async {
    if (_configuring) return;
    setState(() => _configuring = true);
    try {
      await _enable();
    } on Exception {
      if (mounted) {
        setState(() => _error = context.l10n.translationModeError);
      }
    } finally {
      if (mounted) setState(() => _configuring = false);
    }
  }

  Future<void> _enable() async {
    if (!_supported || !_loaded) return;
    if (_enabled) {
      setState(() {
        _enabled = false;
        _revision++;
        _bilingual = false;
      });
      await _web.runJavaScript('window.swipelateReader?.show(false)');
      return;
    }
    final revision = _revision;
    final js = await rootBundle.loadString('assets/reader.js');
    if (!mounted || revision != _revision) return;
    await _web.runJavaScript(
      'window.swipelateReaderTranslationLabel = ${jsonEncode(widget.api.messages.translation)};\n'
      'window.swipelateReaderTheme = ${jsonEncode(readerOverlayThemeCss())};\n$js',
    );
    if (!mounted || revision != _revision) return;
    await _web.runJavaScript('window.swipelateReader?.show(true)');
    if (!mounted || revision != _revision) return;
    setState(() {
      _enabled = true;
      _bilingual = true;
      _error = null;
    });
    await _tick();
  }

  Future<void> _showBilingual(bool show) async {
    try {
      await _web.runJavaScript('window.swipelateReader?.show($show)');
      if (mounted) setState(() => _bilingual = show);
    } on Exception {
      if (mounted) {
        setState(() => _error = context.l10n.viewModeError);
      }
    }
  }

  Future<void> _tick() async {
    if (!_enabled || !_loaded || !widget.active || _busy || _error != null) {
      return;
    }
    final chapter = _chapter!;
    final revision = _revision;
    final script = _script;
    _busy = true;
    try {
      if (await _web.currentUrl() != chapter.toString()) return;
      final raw = await _web.runJavaScriptReturningResult(
        'JSON.stringify(window.swipelateReader?.collect() ?? [])',
      );
      final first = jsonDecode(raw.toString());
      final items = (first is String ? jsonDecode(first) : first) as List;
      final updates = <String, Json>{};
      final results = <Json>[];
      final texts = <(String, Json)>[];
      (String, Json)? image;
      var characters = 0;
      for (final item in items.whereType<Json>()) {
        final value = item['value'];
        if (item['id'] is! String || value is! String) continue;
        final key = _cacheKey(chapter, item, script);
        final cached = widget.cache.get(key);
        if (cached != null) {
          results.add({...item, ...cached});
        } else if (item['image'] == true) {
          if (!_imageAttempts.failed.contains(key)) image ??= (key, item);
        } else {
          final count = value.runes.length;
          if (count > maxTranslationChars) {
            updates[key] = {'text': widget.api.messages.paragraphTooLong};
            results.add({...item, ...updates[key]!});
          } else if (characters + count <= maxTranslationChars) {
            texts.add((key, item));
            characters += count;
          }
        }
      }
      // Paint hits immediately, even when new content needs a network round trip.
      await _render(results, revision, chapter);
      results.clear();
      if (texts.isNotEmpty) {
        if (mounted) setState(() => _translating = true);
        final translations = await widget.api.translate(
          texts.map((entry) => entry.$2['value'] as String).toList(),
          target: 'vi',
        );
        for (final (index, translation) in translations.indexed) {
          final (key, item) = texts[index];
          updates[key] = {
            'text': translation.text,
            'offline': translation.offline,
          };
          results.add({...item, ...updates[key]!});
        }
      }
      if (updates.isNotEmpty) await widget.cache.putAll(updates);
      await _render(results, revision, chapter);
      if (image != null &&
          mounted &&
          revision == _revision &&
          _enabled &&
          widget.active) {
        setState(() => _translating = true);
        final (key, item) = image;
        final translated = await _imageAttempts.run(
          key,
          () => _translateImage(chapter, item['value'] as String, script),
        );
        if (translated == null) {
          await _render(
            [
              {...item, 'regions': <Json>[]},
            ],
            revision,
            chapter,
          );
          if (mounted) setState(() {});
          return;
        }
        await widget.cache.putAll({key: translated});
        await _render(
          [
            {...item, ...translated},
          ],
          revision,
          chapter,
        );
      }
    } on Exception catch (failure) {
      if (mounted && _enabled && revision == _revision) {
        setState(
          () => _error = failure is ApiError
              ? failure.message
              : context.l10n.pageReadError,
        );
      }
    } finally {
      _busy = false;
      if (mounted && _translating) setState(() => _translating = false);
    }
  }

  Future<void> _render(List<Json> results, int revision, Uri chapter) async {
    if (results.isNotEmpty &&
        mounted &&
        revision == _revision &&
        _enabled &&
        widget.active &&
        await _web.currentUrl() == chapter.toString() &&
        mounted &&
        revision == _revision) {
      await _web.runJavaScript(
        'window.swipelateReader?.render(${jsonEncode(results)})',
      );
      if (mounted && revision == _revision) {
        setState(() {
          _hasOffline |= results.any((r) => r['offline'] == true);
          _translatedIds.addAll(
            results.map((r) => r['id']).whereType<String>(),
          );
        });
      }
    }
  }

  Future<Uint8List?> _imageBytes(Uri chapter, String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return null;
    if (_fixture(chapter) &&
        uri.scheme == 'file' &&
        uri.path.endsWith('/$_panelPath')) {
      return (await rootBundle.load(_panelPath)).buffer.asUint8List();
    }
    if (!_https(uri) ||
        !(uri.host == chapter.host || _imageHosts.contains(uri.host))) {
      return null;
    }
    final request = await _http.getUrl(uri);
    request.followRedirects = false;
    final response = await request.close().timeout(const Duration(seconds: 8));
    const limit = 8 * 1024 * 1024;
    if (response.statusCode != 200 ||
        response.contentLength > limit ||
        response.headers.contentType?.primaryType != 'image') {
      await response.listen((_) {}).cancel();
      return null;
    }
    final buffer = BytesBuilder(copy: false);
    await for (final chunk in response.timeout(const Duration(seconds: 8))) {
      buffer.add(chunk);
      if (buffer.length > limit) return null;
    }
    return buffer.takeBytes();
  }

  Future<Json> _translateImage(
    Uri chapter,
    String url,
    OcrScript script,
  ) async {
    final bytes = await _imageBytes(chapter, url);
    if (bytes == null) throw ApiError(widget.api.messages.imageDownloadError);
    final codec = await ui.instantiateImageCodec(
      bytes,
      targetWidth: 1280,
      allowUpscaling: false,
    );
    try {
      final frame = await codec.getNextFrame();
      try {
        final png = await frame.image.toByteData(
          format: ui.ImageByteFormat.png,
        );
        if (png == null) {
          throw ApiError(widget.api.messages.imageDecodeError);
        }
        final image = await tempImage(png.buffer.asUint8List());
        try {
          final regions = await recognize(
            image.path,
            frame.image.width,
            frame.image.height,
            script,
          );
          final selected = <TextRegion>[];
          var chars = 0;
          for (final region in regions.take(20)) {
            chars += region.text.runes.length;
            if (chars > maxTranslationChars) break;
            selected.add(region);
          }
          if (selected.isEmpty) return {'regions': []};
          final translated = await widget.api.translate(
            selected.map((r) => r.text).toList(),
            target: 'vi',
          );
          return {
            'offline': translated.any((result) => result.offline),
            'regions': [
              for (final (index, region) in selected.indexed)
                region.toJson(translated[index].text),
            ],
          };
        } finally {
          await image.parent.delete(recursive: true);
        }
      } finally {
        frame.image.dispose();
      }
    } finally {
      codec.dispose();
    }
  }

  @override
  void dispose() {
    _timer.cancel();
    _http.close(force: true);
    _address.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(
            AppSpacing.xl,
            AppSpacing.compact,
            AppSpacing.xl,
            AppSpacing.md,
          ),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _address,
                  decoration: InputDecoration(
                    hintText: context.l10n.urlExample,
                    labelText: context.l10n.webAddress,
                    isDense: true,
                    contentPadding: EdgeInsets.symmetric(
                      horizontal: AppSpacing.md,
                      vertical: AppSpacing.md,
                    ),
                    prefixIcon: Icon(Icons.link),
                  ),
                  keyboardType: TextInputType.url,
                  textInputAction: TextInputAction.go,
                  onSubmitted: (_) => _open(),
                ),
              ),
              const SizedBox(width: AppSpacing.sm),
              IconButton.filled(
                onPressed: _open,
                tooltip: context.l10n.openLink,
                icon: const Icon(Icons.arrow_forward),
              ),
            ],
          ),
        ),
        if (_opened && !_loaded && _error == null)
          LinearProgressIndicator(
            value: _pageProgress / 100,
            semanticsLabel: context.l10n.loadingPageLabel,
            semanticsValue: '$_pageProgress%',
          ),
        if (_opened)
          SwitchListTile.adaptive(
            contentPadding: const EdgeInsets.symmetric(
              horizontal: AppSpacing.xl,
            ),
            title: Text(context.l10n.translateOnScroll),
            subtitle: Text(
              !_loaded
                  ? context.l10n.loadingPage
                  : !_supported
                  ? context.l10n.unsupportedPage
                  : _enabled
                  ? context.l10n.scrollTranslationOn
                  : context.l10n.scrollTranslationOff,
            ),
            value: _enabled,
            onChanged: _supported && _loaded && !_configuring
                ? (_) => unawaited(_toggleTranslation())
                : null,
          ),
        if (_enabled && _translating)
          LinearProgressIndicator(
            semanticsLabel: context.l10n.translatingContentLabel,
          ),
        if (_enabled)
          Semantics(
            liveRegion: true,
            child: Text(
              _translating
                  ? context.l10n.translatingContent
                  : context.l10n.translatedRegions(_translatedIds.length),
            ),
          ),
        if (_opened)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.lg),
            child: Wrap(
              spacing: AppSpacing.xs,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                ChoiceChip(
                  label: Text(context.l10n.bilingual),
                  selected: _enabled && _bilingual,
                  onSelected: _enabled ? (_) => _showBilingual(true) : null,
                ),
                ChoiceChip(
                  label: Text(context.l10n.original),
                  selected: !_enabled || !_bilingual,
                  onSelected: _enabled ? (_) => _showBilingual(false) : null,
                ),
                if (widget.vocab != null && _supported && _loaded)
                  IconButton(
                    onPressed: _openingSelection ? null : _bookmarkSelection,
                    tooltip: context.l10n.vocabReaderButton,
                    icon: const Icon(Icons.bookmark_add_outlined),
                  ),
                PopupMenuButton<OcrScript>(
                  tooltip: context.l10n.imageText,
                  initialValue: _script,
                  onSelected: (script) {
                    if (script == _script) return;
                    setState(() {
                      _script = script;
                      _revision++;
                      _error = null;
                    });
                    if (_enabled) {
                      unawaited(
                        _web.runJavaScript('window.swipelateReader?.reset()'),
                      );
                    }
                  },
                  itemBuilder: (_) => OcrScript.values
                      .map(
                        (s) => PopupMenuItem(
                          value: s,
                          child: Text(s.label(context.l10n)),
                        ),
                      )
                      .toList(),
                  child: Padding(
                    padding: const EdgeInsets.all(AppSpacing.controlGap),
                    child: Text(
                      context.l10n.imageScript(_script.label(context.l10n)),
                    ),
                  ),
                ),
              ],
            ),
          ),
        if (_enabled && _bilingual) const TranslationAttribution(),
        if (_enabled && _bilingual && _hasOffline) const OfflineNotice(),
        if (_imageAttempts.failed.isNotEmpty)
          TextButton(
            onPressed: () async {
              await _web.runJavaScript('window.swipelateReader?.reset()');
              if (mounted) setState(_imageAttempts.retry);
            },
            child: Text(context.l10n.retryImages),
          ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    _error!,
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
                TextButton(
                  onPressed: () {
                    setState(() => _error = null);
                    if (!_loaded) unawaited(_web.reload());
                  },
                  child: Text(context.l10n.retry),
                ),
              ],
            ),
          ),
        if (_opened && _loaded && !_supported)
          Padding(
            padding: EdgeInsets.all(AppSpacing.md),
            child: Text(context.l10n.untestedPage),
          ),
        if (!_opened)
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(
                AppSpacing.xxl,
                AppSpacing.xxxl,
                AppSpacing.xxl,
                AppSpacing.xxl,
              ),
              children: [
                Text(
                  context.l10n.readerTitle,
                  style: Theme.of(context).textTheme.displaySmall,
                ),
                const SizedBox(height: AppSpacing.md),
                Text(context.l10n.readerDescription),
                const SizedBox(height: AppSpacing.xxxl),
                OutlinedButton.icon(
                  onPressed: () => _open(demo: true),
                  icon: const Icon(Icons.auto_stories_outlined),
                  label: Text(context.l10n.openSample),
                ),
              ],
            ),
          )
        else
          Expanded(child: WebViewWidget(controller: _web)),
      ],
    );
  }
}
