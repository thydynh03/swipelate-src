import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'screens/home_screen.dart';
import 'services.dart';
import 'theme/tokens.dart';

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
    home: HomeScreen(api: api, preferences: preferences),
  );
}
