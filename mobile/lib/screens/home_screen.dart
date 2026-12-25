import '../l10n/localization.dart';
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../services.dart';
import '../services/reader_cache.dart';
import '../services/vocab_store.dart';
import '../theme/tokens.dart';
import '../widgets/app_components.dart';
import '../widgets/brand_wordmark.dart';
import '../widgets/offline_settings.dart';
import 'reader_screen.dart';
import 'translate_screen.dart';
import 'writing_screen.dart';
import 'vocab_screen.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.api, required this.preferences});
  final SwipelateApi api;
  final SharedPreferences preferences;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  late final _cache = ReaderCache(widget.preferences);
  late final _vocab = VocabStore();
  late final _vocabSync = VocabSyncService(_vocab, widget.api);
  int _tab = 0;
  bool _readerOpened = false;
  bool _vocabOpened = false;
  Json? _shared;
  String? _replyLanguage;
  int _replyRequest = 0;
  Map<String, String> _languages = fallbackLanguages;
  late String _preferredTarget =
      widget.preferences.getString('preferred_target') ?? 'auto';

  Future<void> _savePreferredTarget(String language) async {
    if (!await widget.preferences.setString('preferred_target', language)) {
      throw ApiError(widget.api.messages.operationError);
    }
    if (mounted) setState(() => _preferredTarget = language);
  }

  @override
  void initState() {
    super.initState();
    if (Platform.isAndroid) {
      bridge.setMethodCallHandler((call) async {
        if (call.method == 'sharedContent') _receive(call.arguments);
      });
      unawaited(_initialShare());
    }
    unawaited(_loadLanguages());
  }

  Future<void> _initialShare() async {
    try {
      _receive(await bridge.invokeMethod<Object?>('takeShared'));
    } on MissingPluginException {
      // Flutter widget tests have no Android host.
    }
  }

  void _receive(Object? value) {
    if (!mounted || value is! Map) return;
    setState(() {
      _shared = Map<String, dynamic>.from(value);
      _tab = 0;
    });
  }

  Future<void> _loadLanguages() async {
    try {
      final fetched = await widget.api.languages();
      if (mounted && fetched.isNotEmpty) {
        setState(
          () => _languages = {
            for (final entry in fetched.entries)
              entry.key: fallbackLanguages[entry.key] ?? entry.value,
          },
        );
      }
    } on Exception {
      // The core options are available when the Worker is unreachable.
    }
  }

  @override
  void dispose() {
    if (Platform.isAndroid) bridge.setMethodCallHandler(null);
    _vocab.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final shared = _shared;
    return Scaffold(
      appBar: AppBar(
        title: const BrandWordmark(),
        actions: [
          IconButton(
            tooltip: context.l10n.settings,
            onPressed: () => showModalBottomSheet<void>(
              context: context,
              isScrollControlled: true,
              useSafeArea: true,
              builder: (_) => OfflineSettings(api: widget.api),
            ),
            icon: const Icon(Icons.settings_outlined),
          ),
          const SizedBox(width: AppSpacing.sm),
        ],
      ),
      body: SafeArea(
        bottom: shared != null,
        child: IndexedStack(
          index: _tab,
          children: [
            TranslateView(
              api: widget.api,
              languages: _languages,
              shared: shared,
              vocab: _vocab,
              preferredTarget: _preferredTarget,
              onPreferredTargetChanged: (language) {
                unawaited(
                  _savePreferredTarget(language).catchError((Object _) {
                    if (mounted) {
                      showAppToast(
                        this.context,
                        widget.api.messages.operationError,
                      );
                    }
                  }),
                );
              },
              preferences: widget.preferences,
              onReply: (language) {
                setState(() {
                  _tab = 2;
                  _shared = null;
                  _replyLanguage = language;
                  _replyRequest++;
                });
              },
            ),
            if (_readerOpened)
              ReaderView(
                active: _tab == 1,
                api: widget.api,
                cache: _cache,
                vocab: _vocab,
              )
            else
              const SizedBox.shrink(),
            WritingView(
              api: widget.api,
              languages: _languages,
              requestedLanguage: _replyLanguage,
              replyRequest: _replyRequest,
              active: _tab == 2,
              preferredTarget: _preferredTarget,
              onApplyTarget: _savePreferredTarget,
            ),
            if (_vocabOpened)
              VocabScreen(store: _vocab, sync: _vocabSync, embedded: true)
            else
              const SizedBox.shrink(),
          ],
        ),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (tab) => setState(() {
          _tab = tab;
          _readerOpened = _readerOpened || tab == 1;
          _vocabOpened = _vocabOpened || tab == 3;
        }),
        destinations: [
          NavigationDestination(
            icon: Icon(Icons.translate),
            label: context.l10n.translate,
          ),
          NavigationDestination(
            icon: Icon(Icons.auto_stories_outlined),
            label: context.l10n.reader,
          ),
          NavigationDestination(
            icon: Icon(Icons.edit_note),
            label: context.l10n.polish,
          ),
          NavigationDestination(
            icon: ListenableBuilder(
              listenable: _vocab,
              builder: (_, _) {
                final due = _vocab.due(DateTime.now()).length;
                return Badge.count(
                  count: due,
                  isLabelVisible: due > 0,
                  child: const Icon(Icons.style_outlined),
                );
              },
            ),
            label: context.l10n.vocabTitle,
          ),
        ],
      ),
    );
  }
}
