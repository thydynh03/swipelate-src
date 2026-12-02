import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'reader.dart';
import 'services.dart';
import 'translate.dart';
import 'writing.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final preferences = await SharedPreferences.getInstance();
  runApp(SwipelateApp(preferences: preferences, api: SwipelateApi()));
}

const paper = Color(0xfffaf7f2);
const coral = Color(0xffa93742);
const ink = Color(0xff28221f);

ThemeData swipelateTheme({Brightness brightness = Brightness.light}) {
  final dark = brightness == Brightness.dark;
  final scheme = ColorScheme.fromSeed(
    seedColor: coral,
    brightness: brightness,
    primary: dark ? const Color(0xffffb2b8) : coral,
    surface: dark ? const Color(0xff211b1a) : Colors.white,
    onSurface: dark ? const Color(0xfff2e5df) : ink,
  );
  final theme = ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: dark ? const Color(0xff181312) : paper,
  );
  final border = OutlineInputBorder(
    borderRadius: BorderRadius.circular(12),
    borderSide: BorderSide(
      color: dark ? scheme.outline : const Color(0xffe2d9d1),
    ),
  );
  return theme.copyWith(
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: scheme.surface,
      border: border,
      enabledBorder: border,
      contentPadding: const EdgeInsets.all(14),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(48, 48),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(48, 48),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
    ),
    textTheme: theme.textTheme.copyWith(
      displaySmall: TextStyle(
        fontFamily: 'serif',
        fontSize: 40,
        height: 1.03,
        color: scheme.onSurface,
        letterSpacing: -1.3,
      ),
      titleLarge: TextStyle(
        fontSize: 21,
        fontWeight: FontWeight.w700,
        color: scheme.onSurface,
      ),
      bodyMedium: TextStyle(
        fontSize: 15,
        height: 1.45,
        color: scheme.onSurface,
      ),
    ),
  );
}

class SwipelateApp extends StatelessWidget {
  const SwipelateApp({super.key, required this.preferences, required this.api});
  final SharedPreferences preferences;
  final SwipelateApi api;

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Swipelate',
    debugShowCheckedModeBanner: false,
    locale: const Locale('vi'),
    supportedLocales: const [Locale('vi')],
    localizationsDelegates: GlobalMaterialLocalizations.delegates,
    theme: swipelateTheme(),
    darkTheme: swipelateTheme(brightness: Brightness.dark),
    themeMode: ThemeMode.system,
    home: _Home(api: api, preferences: preferences),
  );
}

class _Home extends StatefulWidget {
  const _Home({required this.api, required this.preferences});
  final SwipelateApi api;
  final SharedPreferences preferences;

  @override
  State<_Home> createState() => _HomeState();
}

class _HomeState extends State<_Home> {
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
        backgroundColor: Theme.of(context).scaffoldBackgroundColor,
        title: shared == null
            ? const Row(
                children: [
                  DecoratedBox(
                    decoration: BoxDecoration(
                      color: coral,
                      borderRadius: BorderRadius.all(Radius.circular(9)),
                    ),
                    child: Padding(
                      padding: EdgeInsets.all(7),
                      child: Icon(
                        Icons.translate,
                        color: Colors.white,
                        size: 20,
                      ),
                    ),
                  ),
                  SizedBox(width: 9),
                  Text(
                    'Swipelate',
                    style: TextStyle(
                      fontSize: 23,
                      fontWeight: FontWeight.w800,
                      letterSpacing: -.8,
                    ),
                  ),
                ],
              )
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
          const SizedBox(width: 8),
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
              backgroundColor: Theme.of(context).colorScheme.surface,
              indicatorColor: Theme.of(context).brightness == Brightness.dark
                  ? Theme.of(context).colorScheme.secondaryContainer
                  : const Color(0xfff5ddd6),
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

class OfflineSettings extends StatefulWidget {
  const OfflineSettings({super.key, required this.api});
  final SwipelateApi api;

  @override
  State<OfflineSettings> createState() => _OfflineSettingsState();
}

class _OfflineSettingsState extends State<OfflineSettings> {
  bool _ready = false, _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_check());
  }

  Future<void> _check({bool download = false}) async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      if (download) await widget.api.downloadModels();
      final ready = await widget.api.modelsReady();
      if (mounted) setState(() => _ready = ready);
    } on Exception {
      if (mounted) {
        setState(() => _error = 'Không tìm được gói offline. Hãy thử lại.');
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Dịch ngoại tuyến',
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: 6),
          const Text(
            'Tải gói Anh ↔ Việt để dịch trong app khi mất mạng. Bản dịch sử dụng công nghệ Google.',
          ),
          if (_error != null) Text(_error!),
          const SizedBox(height: 16),
          if (_loading)
            const LinearProgressIndicator()
          else if (_ready)
            const Text('Gói Anh ↔ Việt đã sẵn sàng.')
          else
            FilledButton.icon(
              onPressed: () => _check(download: true),
              icon: const Icon(Icons.download),
              label: const Text('Tải gói Anh ↔ Việt'),
            ),
        ],
      ),
    ),
  );
}
