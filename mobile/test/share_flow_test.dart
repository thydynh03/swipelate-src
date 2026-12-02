import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/app.dart';
import 'package:swipelate_mobile/services.dart';

import 'mobile_ux_test.dart' show TestApi;

void main() {
  testWidgets(
    'new share replaces pending text without stale result or replace permission',
    (tester) async {
      SharedPreferences.setMockInitialValues({'ui_locale': 'en'});
      final prefs = await SharedPreferences.getInstance();
      final api = TestApi()..hold = true;
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(
        bridge,
        (call) async => call.method == 'takeShared'
            ? {'text': 'Old selection', 'canReplace': 'true'}
            : null,
      );
      addTearDown(() => messenger.setMockMethodCallHandler(bridge, null));
      await tester.pumpWidget(
        SwipelateApp(preferences: prefs, api: api, quick: true),
      );
      await tester.pump();
      expect(api.calls.single.text, 'Old selection');
      unawaited(
        messenger.handlePlatformMessage(
          bridge.name,
          const StandardMethodCodec().encodeMethodCall(
            const MethodCall('sharedContent', {
              'text': 'New share',
              'canReplace': 'false',
            }),
          ),
          (_) {},
        ),
      );
      await tester.pump();
      api.pending.last.complete([
        const Translation('Current result', 'en', 'vi'),
      ]);
      await tester.pumpAndSettle();
      api.pending.first.complete([
        const Translation('Stale result', 'en', 'vi'),
      ]);
      await tester.pumpAndSettle();
      expect(find.text('Current result'), findsOneWidget);
      expect(find.text('Stale result'), findsNothing);
      expect(find.text('Replace'), findsNothing);
      expect(find.byType(NavigationBar), findsNothing);
      expect(
        prefs.getStringList('translation_history')!.single,
        contains('New share'),
      );
      expect(prefs.getBool('onboarding_completed_v1'), isNull);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'invalid shared image is localized and a new text share recovers',
    (tester) async {
      SharedPreferences.setMockInitialValues({'ui_locale': 'en'});
      final prefs = await SharedPreferences.getInstance();
      final api = TestApi();
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(
        bridge,
        (call) async =>
            call.method == 'takeShared' ? {'error': 'invalid_image'} : null,
      );
      addTearDown(() => messenger.setMockMethodCallHandler(bridge, null));
      await tester.pumpWidget(
        SwipelateApp(preferences: prefs, api: api, quick: true),
      );
      await tester.pumpAndSettle();
      expect(
        find.text('The source app did not send a valid image.'),
        findsOneWidget,
      );
      expect(api.calls, isEmpty);
      unawaited(
        messenger.handlePlatformMessage(
          bridge.name,
          const StandardMethodCodec().encodeMethodCall(
            const MethodCall('sharedContent', {'text': 'Hello'}),
          ),
          (_) {},
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.text('The source app did not send a valid image.'),
        findsNothing,
      );
      expect(api.calls.single.text, 'Hello');
      expect(find.text('Replace'), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );
}
