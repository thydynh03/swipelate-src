import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/screens/translate_screen.dart';
import 'package:swipelate_mobile/screens/reader_screen.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/services/reader_cache.dart';
import 'package:swipelate_mobile/theme/tokens.dart';
import 'package:swipelate_mobile/widgets/offline_notice.dart';
import 'package:swipelate_mobile/widgets/offline_settings.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

import 'reader_ux_test.dart' show FakeWeb;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const models = MethodChannel('google_mlkit_on_device_translator');
  const identifier = MethodChannel('google_mlkit_language_identifier');
  late bool installed, failDownload, failDelete;
  late List<String> events;
  Completer<void>? download;

  setUp(() {
    installed = false;
    failDownload = false;
    failDelete = false;
    download = null;
    events = [];
    SharedPreferences.setMockInitialValues({});
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(models, (call) async {
      final args = call.arguments as Map;
      if (call.method == 'nlp#manageLanguageModelModels') {
        expect(
          args['model'],
          'vi',
          reason: 'English is bundled, never managed',
        );
        final task = args['task'] as String;
        events.add(task);
        switch (task) {
          case 'check':
            return installed;
          case 'download':
            if (failDownload) throw PlatformException(code: 'no-network');
            if (download != null) await download!.future;
            installed = true;
            return 'success';
          case 'delete':
            if (failDelete) throw PlatformException(code: 'delete-failed');
            installed = false;
            return 'success';
        }
      }
      if (call.method == 'nlp#startLanguageTranslator') {
        events.add('translate');
        expect(installed, isTrue);
        return 'Xin chào ngoại tuyến';
      }
      return null;
    });
    messenger.setMockMethodCallHandler(
      identifier,
      (call) async =>
          call.method == 'nlp#startLanguageIdentifier' ? 'en' : null,
    );
  });

  tearDown(() {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(models, null);
    messenger.setMockMethodCallHandler(identifier, null);
  });

  Future<void> tap(WidgetTester tester, String text) async {
    await tester.ensureVisible(find.text(text));
    await tester.tap(find.text(text));
    await tester.pumpAndSettle();
  }

  for (final brightness in Brightness.values) {
    testWidgets('pack download, retry, delete and 200% layout: $brightness', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          theme: swipelateTheme(brightness: brightness),
          home: Scaffold(
            body: MediaQuery(
              data: const MediaQueryData(textScaler: TextScaler.linear(2)),
              child: OfflineSettings(api: SwipelateApi()),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Khoảng 30 MB · Dịch hai chiều'), findsOneWidget);
      expect(find.text('Chưa tải'), findsOneWidget);
      failDownload = true;
      await tap(tester, 'Tải gói Anh – Việt');
      expect(find.textContaining('Chưa tải được gói.'), findsOneWidget);
      failDownload = false;
      download = Completer<void>();
      await tester.ensureVisible(find.text('Thử lại'));
      await tester.tap(find.text('Thử lại'));
      await tester.pump();
      expect(find.text('Đang tải gói Anh – Việt…'), findsOneWidget);
      expect(find.byType(LinearProgressIndicator), findsOneWidget);
      expect(find.text('Tải gói Anh – Việt'), findsNothing);
      download!.complete();
      await tester.pumpAndSettle();
      expect(find.text('Đã tải · Sẵn sàng ngoại tuyến'), findsOneWidget);
      await tap(tester, 'Xóa gói Anh – Việt');
      await tap(tester, 'Giữ lại');
      expect(events.where((e) => e == 'delete'), isEmpty);
      await tap(tester, 'Xóa gói Anh – Việt');
      failDelete = true;
      await tap(tester, 'Xóa gói');
      expect(find.text('Chưa xóa được gói. Hãy thử lại.'), findsOneWidget);
      failDelete = false;
      await tap(tester, 'Thử lại');
      expect(find.text('Chưa tải'), findsOneWidget);
      expect(installed, isFalse);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets(
    'network failure uses installed pack with notice, then online recovers',
    (tester) async {
      installed = true;
      var online = false;
      final api = SwipelateApi(
        client: MockClient((_) async {
          events.add('online');
          if (!online) throw http.ClientException('disconnected');
          return http.Response(
            jsonEncode({
              'translations': [
                {'text': 'Online result', 'source': 'en', 'target': 'vi'},
              ],
            }),
            200,
          );
        }),
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: swipelateTheme(),
          home: Scaffold(
            body: TranslateView(
              api: api,
              languages: fallbackLanguages,
              shared: null,
              onReply: (_) {},
              preferences: await SharedPreferences.getInstance(),
            ),
          ),
        ),
      );
      await tester.enterText(find.byType(TextField), 'hello');
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();
      expect(find.text('Xin chào ngoại tuyến'), findsWidgets);
      expect(find.byType(OfflineNotice), findsOneWidget);
      expect(events, ['online', 'check', 'translate']);
      online = true;
      await tester.enterText(find.byType(TextField), 'hello again');
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();
      expect(find.byType(OfflineNotice), findsNothing);
      expect(find.text('Online result'), findsWidgets);
      expect(events.last, 'online');
      expect(events.where((e) => e == 'translate').length, 1);
      expect(tester.takeException(), isNull);
    },
  );

  test(
    'fallback handles quota/outage, missing pack and unsupported language',
    () async {
      for (final status in [429, 503]) {
        installed = true;
        final api = SwipelateApi(
          client: MockClient(
            (_) async => http.Response('{"error":"unavailable"}', status),
          ),
        );
        expect(
          (await api.translate(
            ['hello'],
            source: 'en',
            target: 'vi',
          )).single.offline,
          isTrue,
        );
        await expectLater(
          api.translate(['bonjour'], source: 'fr', target: 'vi'),
          throwsA(
            isA<ApiError>().having(
              (e) => e.message,
              'message',
              contains('hai chiều'),
            ),
          ),
        );
        await api.deleteModels();
        await expectLater(
          api.translate(['hello']),
          throwsA(
            isA<ApiError>().having(
              (e) => e.message,
              'message',
              contains('Mở Cài đặt'),
            ),
          ),
        );
      }
      installed = true;
      events.clear();
      final invalid = SwipelateApi(
        client: MockClient(
          (_) async => http.Response('{"error":"invalid"}', 400),
        ),
      );
      await expectLater(
        invalid.translate(['hello']),
        throwsA(isA<ApiError>().having((e) => e.status, 'status', 400)),
      );
      expect(events, isEmpty);
    },
  );

  testWidgets(
    'reader retains offline notice for cached translations and hides in original view',
    (tester) async {
      tester.view.physicalSize = const Size(420, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final previous = WebViewPlatform.instance;
      final web = FakeWeb();
      WebViewPlatform.instance = web;
      addTearDown(() {
        if (previous != null) WebViewPlatform.instance = previous;
      });
      installed = true;
      final api = SwipelateApi(
        client: MockClient((_) async => throw http.ClientException('offline')),
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: swipelateTheme(),
          home: Scaffold(
            body: ReaderView(
              active: true,
              api: api,
              cache: ReaderCache(await SharedPreferences.getInstance()),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Mở chương mẫu'));
      await tester.pump();
      web.navigation.start(web.controller.url!);
      web.navigation.finish(web.controller.url!);
      await tester.pumpAndSettle();
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      expect(find.byType(OfflineNotice), findsOneWidget);
      await tap(tester, 'Bản gốc');
      expect(find.byType(OfflineNotice), findsNothing);
      await tap(tester, 'Song ngữ');
      expect(find.byType(OfflineNotice), findsOneWidget);
      // Opening the bundled fixture must go through the explicit demo entry.
      // A raw file navigation is intentionally rejected by the reader.
      await tester.pumpWidget(const SizedBox());
      await tester.pumpWidget(
        MaterialApp(
          theme: swipelateTheme(),
          home: Scaffold(
            body: ReaderView(
              active: true,
              api: api,
              cache: ReaderCache(await SharedPreferences.getInstance()),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Mở chương mẫu'));
      await tester.pump();
      web.navigation.start(web.controller.url!);
      web.navigation.finish(web.controller.url!);
      await tester.pumpAndSettle();
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      expect(find.byType(OfflineNotice), findsOneWidget);
      expect(events.where((e) => e == 'translate').length, 1);
      await tester.pumpWidget(const SizedBox());
      expect(tester.takeException(), isNull);
    },
  );
}
