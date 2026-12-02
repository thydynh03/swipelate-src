import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:swipelate_mobile/theme/tokens.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/widgets/language_button.dart';
import 'package:swipelate_mobile/screens/writing_screen.dart';

void main() {
  for (final brightness in Brightness.values) {
    test(
      '$brightness surfaces, labels and accents retain readable contrast',
      () {
        final theme = swipelateTheme(brightness: brightness);
        final scheme = theme.colorScheme;
        double contrast(Color a, Color b) {
          final values = [a.computeLuminance(), b.computeLuminance()]..sort();
          return (values.last + .05) / (values.first + .05);
        }

        expect(theme.brightness, brightness);
        for (final surface in [scheme.surface, scheme.surfaceContainer]) {
          expect(
            contrast(scheme.onSurface, surface),
            greaterThanOrEqualTo(4.5),
          );
          expect(
            contrast(scheme.onSurfaceVariant, surface),
            greaterThanOrEqualTo(4.5),
          );
          expect(contrast(scheme.primary, surface), greaterThanOrEqualTo(4.5));
          expect(contrast(scheme.error, surface), greaterThanOrEqualTo(4.5));
        }
        expect(
          contrast(scheme.primary, scheme.onPrimary),
          greaterThanOrEqualTo(4.5),
        );
        expect(
          theme.scaffoldBackgroundColor,
          brightness == Brightness.dark
              ? AppColors.darkCanvas
              : AppColors.canvas,
        );
        expect(scheme.surfaceTint, Colors.transparent);
      },
    );
  }

  test('disabled mobile routes explain JSON and non-JSON 404s', () async {
    for (final body in ['{"error":"Not found"}', 'Not found']) {
      final api = SwipelateApi(
        client: MockClient((request) async {
          if (request.method == 'OPTIONS') return http.Response('', 200);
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
          if (request.method == 'OPTIONS') return http.Response('', 200);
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
