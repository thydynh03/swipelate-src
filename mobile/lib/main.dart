import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'app.dart';
import 'services.dart';

export 'app.dart' show SwipelateApp;

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final preferences = await SharedPreferences.getInstance();
  runApp(
    SwipelateApp(
      preferences: preferences,
      api: SwipelateApi(),
      quick:
          WidgetsBinding.instance.platformDispatcher.defaultRouteName ==
          '/quick',
    ),
  );
}
