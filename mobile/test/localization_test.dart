import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/app.dart';
import 'package:swipelate_mobile/l10n/app_localizations_en.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/widgets/offline_settings.dart';

import 'mobile_ux_test.dart' show TestApi;

void main() {
  test('both ARB catalogs contain all messages and placeholder metadata', () {
    final en =
        jsonDecode(File('lib/l10n/app_en.arb').readAsStringSync()) as Map;
    final vi =
        jsonDecode(File('lib/l10n/app_vi.arb').readAsStringSync()) as Map;
    final keys = en.keys.where((key) => !key.startsWith('@')).toSet();
    expect(vi.keys.where((key) => !key.startsWith('@')).toSet(), keys);
    for (final key in keys) {
      expect(vi[key], isNotEmpty, reason: key);
      final placeholders = RegExp(r'\{(\w+)\}');
      expect(
        placeholders.allMatches(vi[key]).map((m) => m[1]).toSet(),
        placeholders.allMatches(en[key]).map((m) => m[1]).toSet(),
        reason: key,
      );
    }
  });

  testWidgets(
    'system locale, settings override, draft and restart persistence',
    (tester) async {
      tester.platformDispatcher.localesTestValue = [const Locale('en', 'US')];
      addTearDown(tester.platformDispatcher.clearLocalesTestValue);
      SharedPreferences.setMockInitialValues({'onboarding_completed_v1': true});
      final prefs = await SharedPreferences.getInstance();
      final api = TestApi();
      await tester.pumpWidget(SwipelateApp(preferences: prefs, api: api));
      await tester.pumpAndSettle();
      expect(find.text('Quick translation'), findsOneWidget);
      await tester.enterText(find.byType(TextField).first, 'My draft');
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Settings'));
      await tester.pumpAndSettle();
      await tester.tap(find.byType(DropdownButtonFormField<String>));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Tiếng Việt').last);
      await tester.pumpAndSettle();
      expect(find.text('Ngôn ngữ giao diện'), findsOneWidget);
      expect(api.messages.localeName, 'vi');
      expect(prefs.getString('ui_locale'), 'vi');
      // System changes do not override an explicit choice.
      tester.platformDispatcher.localesTestValue = [const Locale('en', 'GB')];
      await tester.pumpAndSettle();
      expect(find.text('Ngôn ngữ giao diện'), findsOneWidget);
      Navigator.of(
        tester.element(find.byType(DropdownButtonFormField<String>)),
      ).pop();
      await tester.pumpAndSettle();
      expect(find.text('Dịch nhanh'), findsOneWidget);
      expect(
        tester.widget<TextField>(find.byType(TextField).first).controller!.text,
        'My draft',
      );
      await tester.pumpWidget(const SizedBox());
      await tester.pumpWidget(SwipelateApp(preferences: prefs, api: api));
      await tester.pumpAndSettle();
      expect(find.text('Dịch nhanh'), findsOneWidget);
      await tester.tap(find.byTooltip('Cài đặt'));
      await tester.pumpAndSettle();
      await tester.tap(find.byType(DropdownButtonFormField<String>));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Theo hệ thống').last);
      await tester.pumpAndSettle();
      expect(find.text('Interface language'), findsOneWidget);
      tester.platformDispatcher.localesTestValue = [const Locale('vi', 'VN')];
      await tester.pumpAndSettle();
      expect(find.text('Ngôn ngữ giao diện'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets('unsupported system locale falls back to English onboarding', (
    tester,
  ) async {
    tester.platformDispatcher.localesTestValue = [const Locale('fr')];
    addTearDown(tester.platformDispatcher.clearLocalesTestValue);
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(
      SwipelateApp(
        preferences: await SharedPreferences.getInstance(),
        api: TestApi(),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Understand anywhere'), findsOneWidget);
    expect(find.text('Skip'), findsOneWidget);
    expect(find.text('Step 1 / 3'), findsOneWidget);
  });

  test('API errors and request language follow English selection', () async {
    final api = SwipelateApi(
      client: MockClient((request) async {
        expect(request.headers['Accept-Language'], 'en');
        return http.Response('', 429);
      }),
    )..messages = AppLocalizationsEn();
    await expectLater(
      api.request('/v1/mobile/translate', body: {}),
      throwsA(
        isA<ApiError>().having(
          (e) => e.message,
          'quota recovery',
          allOf(
            contains('online limit'),
            contains('offline'),
            contains('Settings'),
          ),
        ),
      ),
    );
  });

  for (final locale in ['en', 'vi']) {
    for (final brightness in Brightness.values) {
      testWidgets('$locale settings at 200% in $brightness', (tester) async {
        tester.view.physicalSize = const Size(390, 844);
        tester.view.devicePixelRatio = 1;
        tester.platformDispatcher.textScaleFactorTestValue = 2;
        tester.platformDispatcher.platformBrightnessTestValue = brightness;
        addTearDown(tester.view.reset);
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
        SharedPreferences.setMockInitialValues({
          'onboarding_completed_v1': true,
          'ui_locale': locale,
        });
        await tester.pumpWidget(
          SwipelateApp(
            preferences: await SharedPreferences.getInstance(),
            api: TestApi(),
          ),
        );
        await tester.pumpAndSettle();
        await tester.tap(
          find.byTooltip(locale == 'en' ? 'Settings' : 'Cài đặt'),
        );
        await tester.pumpAndSettle();
        expect(find.byType(OfflineSettings), findsOneWidget);
        final download = find.text(
          locale == 'en'
              ? 'Download English–Vietnamese pack'
              : 'Tải gói Anh – Việt',
        );
        await tester.ensureVisible(download);
        await tester.pumpAndSettle();
        expect(download.hitTestable(), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }
  }
}
