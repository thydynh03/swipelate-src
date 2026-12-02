import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/main.dart';
import 'package:swipelate_mobile/reader.dart';
import 'package:swipelate_mobile/services.dart';

void main() {
  testWidgets('dịch nhanh rồi mở soạn phản hồi', (tester) async {
    tester.view.physicalSize = const Size(440, 930);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({});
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
    await tester.tap(find.text('Dịch với Google'));
    await tester.pumpAndSettle();
    expect(find.text('Đơn hàng đã đến.'), findsOneWidget);
    await tester.tap(find.text('Soạn phản hồi'));
    await tester.pumpAndSettle();
    expect(find.text('Gửi mã đăng nhập'), findsOneWidget);
  });

  test(
    'Reader cache survives reconstruction and preserves empty OCR results',
    () async {
      SharedPreferences.setMockInitialValues({});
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
