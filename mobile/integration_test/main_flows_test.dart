import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:integration_test/integration_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/app.dart';
import 'package:swipelate_mobile/screens/translate_screen.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/widgets/photo_sheet.dart';
import 'package:swipelate_mobile/widgets/translation_result.dart';

// Run on Android: flutter test integration_test/main_flows_test.dart -d <device>
// HTTP, preferences and the external-intent boundary are fixtures. Rendering,
// file IO, image decoding/cropping, ML Kit OCR and clipboard run on the device.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  WidgetController.hitTestWarningShouldBeFatal = true;
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  late SharedPreferences preferences;
  late SwipelateApi api;
  late MockClient client;
  late List<Json> requests;
  late List<MethodCall> nativeCalls;
  Json? shared;

  setUp(() async {
    SharedPreferences.setMockInitialValues({
      'ui_locale': 'en',
      'onboarding_completed_v1': true,
    });
    preferences = await SharedPreferences.getInstance();
    requests = [];
    nativeCalls = [];
    shared = null;
    messenger.setMockMethodCallHandler(bridge, (call) async {
      nativeCalls.add(call);
      return call.method == 'takeShared' ? shared : null;
    });
    client = MockClient((request) async {
      if (request.url.path.endsWith('/languages')) {
        return http.Response('{"languages":[]}', 200);
      }
      if (request.method == 'OPTIONS') return http.Response('', 404);
      expectSync(request.url.path, '/v1/mobile/translate');
      expectSync(request.headers['Accept-Language'], 'en');
      final body = jsonDecode(request.body) as Json;
      requests.add(body);
      return http.Response(
        jsonEncode({
          'translations': [
            for (final text in body['items'] as List)
              {
                'text': 'Translated: $text',
                'source': body['source'] == 'auto' ? 'en' : body['source'],
                'target': body['target'] == 'auto' ? 'vi' : body['target'],
              },
          ],
        }),
        200,
      );
    });
    api = SwipelateApi(client: client);
  });

  tearDown(() {
    messenger.setMockMethodCallHandler(bridge, null);
    client.close();
  });

  Future<void> until(WidgetTester tester, bool Function() done) async {
    final deadline = DateTime.now().add(const Duration(seconds: 30));
    while (!done() && DateTime.now().isBefore(deadline)) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(
      done(),
      isTrue,
      reason: 'Device operation did not complete within 30s',
    );
    await tester.pumpAndSettle();
  }

  Future<void> tap(WidgetTester tester, Finder finder) async {
    // Copy feedback overlays bottom actions even after animations have settled.
    await until(tester, () => find.byType(SnackBar).evaluate().isEmpty);
    expect(finder, findsOneWidget);
    await Scrollable.ensureVisible(tester.element(finder), alignment: .5);
    await tester.pumpAndSettle();
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  testWidgets('translate: debounce, real clipboard, swap and local history', (
    tester,
  ) async {
    await tester.pumpWidget(SwipelateApp(preferences: preferences, api: api));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).first, 'Hello world');
    await until(
      tester,
      () => find.byType(TranslationResult).evaluate().isNotEmpty,
    );
    expect(requests.single['items'], ['Hello world']);
    expect(find.text('Translated: Hello world'), findsWidgets);
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pumpAndSettle();
    await tap(tester, find.text('Copy'));
    expect(
      (await Clipboard.getData(Clipboard.kTextPlain))?.text,
      'Translated: Hello world',
    );
    // ListView can dispose the language bar after scrolling down to Copy,
    // especially when the device still has its 200% accessibility setting.
    await tester.scrollUntilVisible(
      find.byTooltip('Swap languages'),
      -180,
      scrollable: find
          .descendant(
            of: find.byType(TranslateView),
            matching: find.byType(Scrollable),
          )
          .first,
    );
    await tap(tester, find.byTooltip('Swap languages'));
    await until(tester, () => requests.length == 2);
    expect(requests.last['source'], 'vi');
    expect(requests.last['target'], 'en');
    expect(preferences.getStringList('translation_history'), hasLength(2));
    expect(tester.takeException(), isNull);
  });

  testWidgets(
    'share-in sheet: compact result, copy, replace and open-in-app payload',
    (tester) async {
      shared = {'text': 'Shared sentence', 'canReplace': 'true'};
      await tester.pumpWidget(
        SwipelateApp(preferences: preferences, api: api, quick: true),
      );
      await until(
        tester,
        () => find.byType(TranslationResult).evaluate().isNotEmpty,
      );
      expect(find.byType(NavigationBar), findsNothing);
      expect(find.text('Understand anywhere'), findsNothing);
      await tap(tester, find.text('Copy'));
      expect(
        (await Clipboard.getData(Clipboard.kTextPlain))?.text,
        'Translated: Shared sentence',
      );
      await tap(tester, find.text('Replace'));
      expect(nativeCalls.last.method, 'replaceText');
      expect(nativeCalls.last.arguments, {
        'text': 'Translated: Shared sentence',
      });
      await tap(tester, find.text('Open in app'));
      expect(nativeCalls.last.method, 'openInApp');
      expect(nativeCalls.last.arguments, {'text': 'Shared sentence'});
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'photo: real ML Kit OCR, region selection, translation and use text',
    (tester) async {
      // Create a deterministic high-contrast photo locally, without a gallery or download.
      final recorder = ui.PictureRecorder();
      final canvas = Canvas(recorder)..drawColor(Colors.white, BlendMode.src);
      final painter = TextPainter(
        text: const TextSpan(
          text: 'HELLO WORLD',
          style: TextStyle(color: Colors.black, fontSize: 64),
        ),
        textDirection: TextDirection.ltr,
      )..layout();
      painter.paint(canvas, const Offset(40, 60));
      final picture = recorder.endRecording();
      final image = await picture.toImage(800, 220);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      final file = await tempImage(bytes!.buffer.asUint8List());
      image.dispose();
      picture.dispose();
      painter.dispose();
      addTearDown(() => file.parent.delete(recursive: true));
      shared = {'image': file.path};
      await tester.pumpWidget(
        SwipelateApp(preferences: preferences, api: api, quick: true),
      );
      await until(
        tester,
        () => find.text('Text region 1').evaluate().isNotEmpty,
      );
      expect(find.byType(PhotoSheet), findsOneWidget);
      await tap(tester, find.text('Text region 1'));
      expect(
        tester.widget<TextField>(find.byType(TextField)).controller!.text,
        contains('HELLO WORLD'),
      );
      await tap(tester, find.text('Translate selected text'));
      expect(requests.single['items'], ['HELLO WORLD']);
      expect(find.text('Translated: HELLO WORLD'), findsOneWidget);
      await tap(tester, find.text('Select region again'));
      expect(find.byType(TranslationResult), findsNothing);
      await tap(tester, find.text('Text region 1'));
      await tap(tester, find.text('Translate selected text'));
      await tap(tester, find.text('Use text in Translate'));
      await until(
        tester,
        () =>
            find.byType(PhotoSheet).evaluate().isEmpty && requests.length == 3,
      );
      expect(find.text('Translated: HELLO WORLD'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );
}
