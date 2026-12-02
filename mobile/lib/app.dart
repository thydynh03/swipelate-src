import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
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
  late bool _onboarded =
      widget.preferences.getBool(onboardingCompletedKey) ?? false;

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
    // Consume the native route here; do not let Navigator build a Home route below it.
    initialRoute: '/',
    home: widget.quick
        ? QuickTranslateScreen(api: widget.api, preferences: widget.preferences)
        : !_onboarded
        ? OnboardingScreen(
            preferences: widget.preferences,
            onDone: () => setState(() => _onboarded = true),
          )
        : HomeScreen(api: widget.api, preferences: widget.preferences),
  );
}
