import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:swipelate_mobile/main.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/translate.dart';
import 'package:swipelate_mobile/writing.dart';

void main() {
  test('dark surfaces and text retain readable contrast', () {
    final dark = swipelateTheme(brightness: Brightness.dark);
    expect(dark.brightness, Brightness.dark);
    expect(dark.scaffoldBackgroundColor.computeLuminance(), lessThan(.05));
    final contrast =
        (dark.colorScheme.onSurface.computeLuminance() + .05) /
        (dark.colorScheme.surface.computeLuminance() + .05);
    expect(contrast, greaterThan(4.5));
    expect(swipelateTheme().scaffoldBackgroundColor, paper);
  });

  test('disabled mobile routes explain JSON and non-JSON 404s', () async {
    for (final body in ['{"error":"Not found"}', 'Not found']) {
      final api = SwipelateApi(
        client: MockClient((request) async {
          expect(request.headers['Accept-Language'], 'vi');
          return http.Response(body, 404);
        }),
      );
      await expectLater(
        api.translate(['hello']),
        throwsA(
          isA<ApiError>()
              .having((e) => e.status, 'status', 404)
              .having((e) => e.message, 'message', contains('chưa được bật')),
        ),
      );
    }
  });

  testWidgets(
    'writing refresh, Vietnamese, alternatives, promo and reply events',
    (tester) async {
      tester.view.physicalSize = const Size(700, 2000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      FlutterSecureStorage.setMockInitialValues({
        'swipelate_pro_session': 'test',
      });
      var accountLoads = 0;
      final polishBodies = <Json>[];
      final promoBodies = <Json>[];
      final api = SwipelateApi(
        client: MockClient((request) async {
          Json body;
          switch (request.url.path) {
            case '/me':
              accountLoads++;
              body = {
                'plan': accountLoads > 1 ? 'pro' : 'trial',
                'remaining': 10,
                'pro_until': '2027-01-02T00:00:00Z',
              };
            case '/redeem':
              promoBodies.add(jsonDecode(request.body) as Json);
              body = {};
            case '/v1/mobile/polish':
              polishBodies.add(jsonDecode(request.body) as Json);
              body = {
                'text': 'Câu đã sửa',
                'changes': [
                  {'from': 'sai', 'to': 'đúng', 'why': 'Ngữ pháp'},
                ],
              };
            default:
              fail('Unexpected request: ${request.url.path}');
          }
          return http.Response(
            jsonEncode(body),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }),
      );
      Future<void> show(bool active, int request, String language) async {
        await tester.pumpWidget(
          MaterialApp(
            theme: swipelateTheme(),
            home: Scaffold(
              body: WritingView(
                api: api,
                languages: fallbackLanguages,
                requestedLanguage: language,
                replyRequest: request,
                active: active,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
      }

      await show(false, 0, 'en');
      await show(true, 1, 'vi');
      expect(accountLoads, 1);
      await tester.tap(find.text('Làm mới tài khoản'));
      await tester.pumpAndSettle();
      expect(accountLoads, 2);
      expect(find.text('Swipelate Pro'), findsOneWidget);
      await tester.enterText(
        find.widgetWithText(TextField, 'Mã khuyến mãi'),
        'demo',
      );
      await tester.tap(find.text('Áp dụng mã'));
      await tester.pumpAndSettle();
      expect(promoBodies.single['code'], 'demo');
      expect(accountLoads, 3);
      await tester.enterText(
        find.widgetWithText(TextField, 'Bản nháp'),
        'Câu sai',
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Sửa lỗi'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Trau chuốt câu'));
      await tester.pumpAndSettle();
      expect(find.text('sai → đúng: Ngữ pháp'), findsOneWidget);
      expect(find.text('Đối chiếu tiếng Việt'), findsNothing);
      await tester.ensureVisible(find.text('Viết kiểu khác'));
      await tester.tap(find.text('Viết kiểu khác'));
      await tester.pumpAndSettle();
      expect(polishBodies.last['previous'], 'Câu đã sửa');
      expect(polishBodies.last['lang'], 'vi');
      await show(true, 2, 'en');
      tester
          .widget<LanguageButton>(find.byType(LanguageButton))
          .onChanged('ja');
      await tester.pumpAndSettle();
      expect(
        tester.widget<LanguageButton>(find.byType(LanguageButton)).value,
        'ja',
      );
      await show(true, 3, 'en');
      expect(
        tester.widget<LanguageButton>(find.byType(LanguageButton)).value,
        'en',
      );
    },
  );
}
