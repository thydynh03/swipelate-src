import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/main.dart';
import 'package:swipelate_mobile/services/reader_cache.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/theme/tokens.dart';

void main() {
  testWidgets('system theme changes preserve the draft and selected tab', (
    tester,
  ) async {
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({
      'ui_locale': 'vi',
      'onboarding_completed_v1': true,
    });
    final preferences = await SharedPreferences.getInstance();
    final dispatcher = tester.binding.platformDispatcher;
    dispatcher.platformBrightnessTestValue = Brightness.light;
    addTearDown(dispatcher.clearPlatformBrightnessTestValue);
    final api = SwipelateApi(
      client: MockClient(
        (request) async => http.Response(
          jsonEncode(
            request.url.path.endsWith('translate')
                ? {
                    'translations': [
                      {'text': 'Draft', 'source': 'en', 'target': 'vi'},
                    ],
                  }
                : {'languages': []},
          ),
          200,
        ),
      ),
    );
    await tester.pumpWidget(SwipelateApp(preferences: preferences, api: api));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Keep this draft.');
    await tester.tap(find.text('Trau chuốt'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Đăng nhập'));
    await tester.pumpAndSettle();

    for (final brightness in [Brightness.dark, Brightness.light]) {
      dispatcher.platformBrightnessTestValue = brightness;
      await tester.pumpAndSettle();
      final context = tester.element(find.byType(NavigationBar));
      expect(Theme.of(context).brightness, brightness);
      expect(
        Theme.of(context).scaffoldBackgroundColor,
        brightness == Brightness.dark ? AppColors.darkCanvas : AppColors.canvas,
      );
      expect(
        tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex,
        2,
      );
      expect(find.text('Gửi mã đăng nhập'), findsOneWidget);
    }

    await tester.tap(find.text('Dịch'));
    await tester.pumpAndSettle();
    expect(find.text('Keep this draft.'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('dịch nhanh rồi mở soạn phản hồi', (tester) async {
    tester.view.physicalSize = const Size(440, 930);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({
      'ui_locale': 'vi',
      'onboarding_completed_v1': true,
    });
    final preferences = await SharedPreferences.getInstance();
    final client = MockClient((request) async {
      final body = request.url.path == '/v1/mobile/languages'
          ? {
              'languages': [
                {'language': 'en', 'name': 'Tiếng Anh'},
                {'language': 'vi', 'name': 'Tiếng Việt'},
              ],
            }
          : {
              'translations': [
                {'text': 'Đơn hàng đã đến.', 'source': 'en', 'target': 'vi'},
              ],
            };
      return http.Response(
        jsonEncode(body),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    });

    await tester.pumpWidget(
      SwipelateApp(
        preferences: preferences,
        api: SwipelateApi(client: client),
      ),
    );
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'The order has arrived.');
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('Đơn hàng đã đến.'),
      180,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('Đơn hàng đã đến.'), findsOneWidget);
    await tester.ensureVisible(find.text('Soạn phản hồi'));
    await tester.tap(find.text('Soạn phản hồi'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Đăng nhập'));
    await tester.pumpAndSettle();
    expect(find.text('Gửi mã đăng nhập'), findsOneWidget);
  });

  test(
    'Reader cache survives reconstruction and preserves empty OCR results',
    () async {
      SharedPreferences.setMockInitialValues({
        'ui_locale': 'vi',
        'onboarding_completed_v1': true,
      });
      final preferences = await SharedPreferences.getInstance();
      final cache = ReaderCache(preferences);
      await cache.putAll({
        'text-key': {'text': 'Đoạn đã dịch'},
        'image-key': {'regions': []},
      });
      final resumed = ReaderCache(preferences);
      expect(resumed.get('text-key'), {'text': 'Đoạn đã dịch'});
      expect(resumed.get('image-key'), {'regions': []});
      expect(resumed.get('new-content-key'), isNull);
    },
  );
}
