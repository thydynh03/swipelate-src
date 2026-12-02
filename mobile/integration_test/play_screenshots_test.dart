// Real emulator UI with local sample responses; never contacts the Worker.
import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:integration_test/integration_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/app.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/widgets/translation_result.dart';

void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  WidgetController.hitTestWarningShouldBeFatal = true;
  const locale = String.fromEnvironment(
    'SCREENSHOT_LOCALE',
    defaultValue: 'vi',
  );
  final vi = locale == 'vi';
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  Json? shared;
  final client = MockClient((request) async {
    if (request.url.path.endsWith('/languages')) {
      return http.Response('{"languages":[]}', 200);
    }
    if (request.method == 'OPTIONS') return http.Response('', 404);
    expectSync(request.url.path, '/v1/mobile/translate');
    final body = jsonDecode(request.body) as Json;
    const samples = {
      'A little practice every day makes a big difference.':
          'Một chút luyện tập mỗi ngày tạo nên sự khác biệt lớn.',
      'Where is the nearest train station?': 'Ga tàu gần nhất ở đâu?',
      'WELCOME\nEnjoy your journey': 'CHÀO MỪNG\nChúc bạn một chuyến đi vui vẻ',
    };
    return http.Response(
      jsonEncode({
        'translations': [
          for (final text in body['items'] as List)
            {
              'text': samples[text] ?? 'Chào mừng',
              'source': 'en',
              'target': 'vi',
            },
        ],
      }),
      200,
      headers: {'content-type': 'application/json; charset=utf-8'},
    );
  });
  final api = SwipelateApi(client: client);

  Future<void> until(WidgetTester tester, bool Function() done) async {
    final deadline = DateTime.now().add(const Duration(seconds: 30));
    while (!done() && DateTime.now().isBefore(deadline)) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(done(), isTrue);
    await tester.pumpAndSettle();
  }

  Future<void> capture(WidgetTester tester, String name) async {
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    expect(
      Theme.of(tester.element(find.byType(Scaffold).first)).brightness,
      Brightness.light,
      reason: 'Set the emulator to light mode before capturing.',
    );
    await binding.takeScreenshot('$locale/$name');
    expect(tester.takeException(), isNull);
  }

  testWidgets('capture six Play phone screens', (tester) async {
    messenger.setMockMethodCallHandler(
      bridge,
      (call) async => call.method == 'takeShared' ? shared : null,
    );
    addTearDown(() {
      messenger.setMockMethodCallHandler(bridge, null);
      client.close();
    });
    SharedPreferences.setMockInitialValues({'ui_locale': locale});
    final preferences = await SharedPreferences.getInstance();
    await tester.pumpWidget(SwipelateApp(preferences: preferences, api: api));
    await tester.pumpAndSettle();
    await binding.convertFlutterSurfaceToImage();
    await tester.pumpAndSettle();
    await capture(tester, '01-welcome');
    await tester.tap(find.text(vi ? 'Bỏ qua' : 'Skip'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byType(TextField).first,
      'A little practice every day makes a big difference.',
    );
    // Dismiss the IME before waiting: on a 1920px phone the lazy result
    // remains outside the ListView's built area while the keyboard is open.
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    await until(
      tester,
      () => find.byType(TranslationResult).evaluate().isNotEmpty,
    );
    await Scrollable.ensureVisible(
      tester.element(find.byType(TranslationResult)),
      alignment: 1,
    );
    await tester.pumpAndSettle();
    await capture(tester, '02-translate');

    await tester.tap(find.byTooltip(vi ? 'Cài đặt' : 'Settings'));
    await tester.pumpAndSettle();
    // This reads the actual installed model state; no download is performed.
    await capture(tester, '03-offline');
    // Settings is a modal bottom sheet, without an app-bar back button.
    await binding.handlePopRoute();
    await tester.pumpAndSettle();

    await tester.tap(find.text(vi ? 'Đọc web' : 'Read web').last);
    await tester.pumpAndSettle();
    await capture(tester, '04-web-reader');

    // Same compact screen used by Android PROCESS_TEXT/SEND; native intent is
    // replaced only at the boundary to avoid interacting with another app.
    await tester.pumpWidget(const SizedBox.shrink());
    shared = {
      'text': 'Where is the nearest train station?',
      'canReplace': 'false',
    };
    await tester.pumpWidget(
      SwipelateApp(preferences: preferences, api: api, quick: true),
    );
    await until(
      tester,
      () => find.byType(TranslationResult).evaluate().isNotEmpty,
    );
    await capture(tester, '05-selected-text');

    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder)
      ..drawColor(const Color(0xfffff8ee), BlendMode.src);
    final painter = TextPainter(
      text: const TextSpan(
        text: 'WELCOME\nEnjoy your journey',
        style: TextStyle(color: Color(0xff262626), fontSize: 58, height: 1.6),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    painter.paint(canvas, const Offset(55, 50));
    final picture = recorder.endRecording();
    final image = await picture.toImage(800, 300);
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    final file = await tempImage(bytes!.buffer.asUint8List());
    image.dispose();
    picture.dispose();
    painter.dispose();
    addTearDown(() => file.parent.delete(recursive: true));
    await tester.pumpWidget(const SizedBox.shrink());
    shared = {'image': file.path};
    await tester.pumpWidget(
      SwipelateApp(preferences: preferences, api: api, quick: true),
    );
    await until(
      tester,
      () =>
          find.text(vi ? 'Vùng chữ 1' : 'Text region 1').evaluate().isNotEmpty,
    );
    expect(
      tester.widget<TextField>(find.byType(TextField)).controller!.text,
      contains('WELCOME'),
    );
    await capture(tester, '06-photo-ocr');
  });
}
