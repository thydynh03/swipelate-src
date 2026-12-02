import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../services.dart';
import '../services/reader_cache.dart';
import '../theme/tokens.dart';
import '../widgets/brand_wordmark.dart';
import '../widgets/offline_settings.dart';
import 'reader_screen.dart';
import 'translate_screen.dart';
import 'writing_screen.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.api, required this.preferences});
  final SwipelateApi api;
  final SharedPreferences preferences;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  late final _cache = ReaderCache(widget.preferences);
  int _tab = 0;
  bool _readerOpened = false;
  Json? _shared;
  String? _replyLanguage;
  int _replyRequest = 0;
  Map<String, String> _languages = fallbackLanguages;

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
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final shared = _shared;
    return Scaffold(
      appBar: AppBar(
        title: shared == null
            ? const BrandWordmark()
            : const Text('Dịch với Swipelate'),
        actions: [
          if (shared == null)
            IconButton(
              tooltip: 'Cài đặt',
              onPressed: () => showModalBottomSheet<void>(
                context: context,
                builder: (_) => OfflineSettings(api: widget.api),
              ),
              icon: const Icon(Icons.settings_outlined),
            )
          else
            IconButton(
              tooltip: 'Đóng và quay lại',
              onPressed: () async {
                setState(() => _shared = null);
                await bridge.invokeMethod<void>('closeShared');
              },
              icon: const Icon(Icons.close),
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
              ReaderView(active: _tab == 1, api: widget.api, cache: _cache)
            else
              const SizedBox.shrink(),
            WritingView(
              api: widget.api,
              languages: _languages,
              requestedLanguage: _replyLanguage,
              replyRequest: _replyRequest,
              active: _tab == 2,
            ),
          ],
        ),
      ),
      bottomNavigationBar: shared == null
          ? NavigationBar(
              selectedIndex: _tab,
              onDestinationSelected: (tab) => setState(() {
                _tab = tab;
                _readerOpened = _readerOpened || tab == 1;
              }),
              destinations: const [
                NavigationDestination(
                  icon: Icon(Icons.translate),
                  label: 'Dịch',
                ),
                NavigationDestination(
                  icon: Icon(Icons.auto_stories_outlined),
                  label: 'Đọc web',
                ),
                NavigationDestination(
                  icon: Icon(Icons.edit_note),
                  label: 'Trau chuốt',
                ),
              ],
            )
          : null,
    );
  }
}
