import 'package:flutter/material.dart';
import 'l10n/localization.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'screens/home_screen.dart';
import 'screens/onboarding_screen.dart';
import 'screens/quick_translate_screen.dart';
import 'services.dart';
import 'theme/tokens.dart';

class SwipelateApp extends StatefulWidget {
  const SwipelateApp({
    super.key,
    required this.preferences,
    required this.api,
    this.quick = false,
  });
  final SharedPreferences preferences;
  final SwipelateApi api;
  final bool quick;

  @override
  State<SwipelateApp> createState() => _SwipelateAppState();
}

class _SwipelateAppState extends State<SwipelateApp> {
  late String _locale = widget.preferences.getString('ui_locale') ?? 'system';

  Future<void> _setLocale(String value) async {
    if (!{'system', 'vi', 'en'}.contains(value)) return;
    try {
      if (!await widget.preferences.setString('ui_locale', value)) return;
      if (mounted) setState(() => _locale = value);
    } catch (_) {
      // Retain the current selection if preferences cannot be saved.
    }
  }

  late bool _onboarded =
      widget.preferences.getBool(onboardingCompletedKey) ?? false;

  @override
  Widget build(BuildContext context) => LocaleSettings(
    value: _locale,
    onChanged: _setLocale,
    child: MaterialApp(
      title: 'Swipelate',
      debugShowCheckedModeBanner: false,
      locale: {'vi', 'en'}.contains(_locale) ? Locale(_locale) : null,
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      localeListResolutionCallback: (locales, supported) {
        for (final locale in locales ?? <Locale>[]) {
          if (locale.languageCode == 'vi') return const Locale('vi');
          if (locale.languageCode == 'en') return const Locale('en');
        }
        return const Locale('en');
      },
      builder: (context, child) {
        widget.api.messages = context.l10n;
        return child!;
      },
      theme: swipelateTheme(),
      darkTheme: swipelateTheme(brightness: Brightness.dark),
      themeMode: ThemeMode.system,
      // Consume the native route here; do not let Navigator build a Home route below it.
      initialRoute: '/',
      home: widget.quick
          ? QuickTranslateScreen(
              api: widget.api,
              preferences: widget.preferences,
            )
          : !_onboarded
          ? OnboardingScreen(
              preferences: widget.preferences,
              onDone: () => setState(() => _onboarded = true),
            )
          : HomeScreen(api: widget.api, preferences: widget.preferences),
    ),
  );
}
