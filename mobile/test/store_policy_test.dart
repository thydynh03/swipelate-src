import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/screens/writing_screen.dart';

void main() {
  for (final platform in [TargetPlatform.iOS, TargetPlatform.android]) {
    testWidgets(
      'purchase surfaces and quota on $platform',
      (tester) async {
        // A tall screen: the list builds its rows lazily.
        tester.view.physicalSize = const Size(1200, 4800);
        tester.view.devicePixelRatio = 2;
        addTearDown(tester.view.reset);
        FlutterSecureStorage.setMockInitialValues({
          'swipelate_pro_session': 'test',
        });
        final paths = <String>[];
        final api = SwipelateApi(
          client: MockClient((request) async {
            if (request.method == 'OPTIONS') return http.Response('', 200);
            paths.add(request.url.path);
            return http.Response(
              jsonEncode(
                request.url.path == '/me'
                    ? {'plan': 'trial', 'remaining': 1}
                    : {'error': 'Purchase Pro now'},
              ),
              request.url.path == '/me' ? 200 : 402,
              headers: {'content-type': 'application/json; charset=utf-8'},
            );
          }),
        );
        Future<void> show(bool active) async {
          await tester.pumpWidget(
            MaterialApp(
              home: Scaffold(
                body: WritingView(
                  api: api,
                  languages: const {'vi': 'Vietnamese'},
                  requestedLanguage: active ? 'vi' : 'en',
                  active: active,
                ),
              ),
            ),
          );
          await tester.pumpAndSettle();
        }

        await show(false);
        await show(true);
        final ios = platform == TargetPlatform.iOS;
        expect(
          find.text('Nâng cấp Swipelate Pro'),
          ios ? findsNothing : findsOneWidget,
        );
        expect(
          find.widgetWithText(TextField, 'Mã khuyến mãi'),
          ios ? findsNothing : findsOneWidget,
        );
        await tester.ensureVisible(find.text('Ngắn gọn'));
        await tester.tap(find.text('Ngắn gọn'));
        await tester.pumpAndSettle();
        await tester.enterText(
          find.widgetWithText(TextField, 'Bản nháp'),
          'Test',
        );
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text('Trau chuốt câu'));
        await tester.tap(find.text('Trau chuốt câu'));
        await tester.pumpAndSettle();
        expect(
          find.text('Hết lượt thử. Xem hướng dẫn nâng cấp Pro'),
          ios ? findsNothing : findsOneWidget,
        );
        expect(
          find.text('Bạn đã dùng hết lượt hiện có.'),
          ios ? findsOneWidget : findsNothing,
        );
        if (ios) expect(find.text('Purchase Pro now'), findsNothing);
        expect(paths, contains('/v1/mobile/polish'));
        expect(paths, isNot(contains('/v1/mobile/translate')));
      },
      variant: TargetPlatformVariant.only(platform),
    );
  }
}
