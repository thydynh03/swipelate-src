import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:swipelate_mobile/screens/writing_screen.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/theme/tokens.dart';

void main() {
  for (final disabled in [false, true]) {
    testWidgets('polish comparison, copy/apply and late 404: $disabled', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(600, 2400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      FlutterSecureStorage.setMockInitialValues({
        'swipelate_pro_session': 'test',
      });
      String? clipboard;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            clipboard = (call.arguments as Map)['text'] as String;
          }
          return null;
        },
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          null,
        ),
      );
      var off = disabled;
      final bodies = <Json>[];
      final api = SwipelateApi(
        client: MockClient((request) async {
          if (request.method == 'OPTIONS') return http.Response('', 200);
          if (request.url.path == '/me') {
            return http.Response('{"remaining":10}', 200);
          }
          expect(request.url.path, '/v1/mobile/polish');
          bodies.add(jsonDecode(request.body) as Json);
          if (off) return http.Response('Not found', 404);
          return http.Response(
            jsonEncode({'text': 'Câu đã sửa', 'changes': []}),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }),
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: swipelateTheme(),
          home: Scaffold(
            body: WritingView(
              api: api,
              languages: fallbackLanguages,
              requestedLanguage: 'vi',
              active: true,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.enterText(
        find.widgetWithText(TextField, 'Bản nháp'),
        'Câu ban đầu',
      );
      await tester.tap(find.text('Ngắn gọn'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Trau chuốt câu'));
      await tester.pumpAndSettle();
      expect(bodies.single['tone'], 'concise');
      if (disabled) {
        expect(
          find.textContaining('Trau chuốt trên điện thoại chưa được bật'),
          findsOneWidget,
        );
        expect(find.text('Not found'), findsNothing);
        expect(find.text('Gửi mã đăng nhập'), findsNothing);
        off = false;
        await tester.tap(find.text('Thử lại'));
        await tester.pumpAndSettle();
        expect(find.text('Câu ban đầu'), findsOneWidget);
      } else {
        expect(find.text('Trước khi trau chuốt'), findsOneWidget);
        expect(find.text('Sau khi trau chuốt'), findsOneWidget);
        expect(find.text('Câu ban đầu'), findsNWidgets(2));
        await tester.ensureVisible(find.text('Sao chép'));
        await tester.tap(find.text('Sao chép'));
        await tester.pumpAndSettle();
        expect(clipboard, 'Câu đã sửa');
        await tester.tap(find.text('Áp dụng vào bản nháp'));
        await tester.pumpAndSettle();
        expect(find.text('Sau khi trau chuốt'), findsNothing);
        await tester.ensureVisible(find.widgetWithText(TextField, 'Bản nháp'));
        expect(
          tester
              .widget<TextField>(find.widgetWithText(TextField, 'Bản nháp'))
              .controller!
              .text,
          'Câu đã sửa',
        );
      }
      expect(tester.takeException(), isNull);
    });
  }
}
