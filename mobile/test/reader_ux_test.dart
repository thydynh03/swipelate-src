import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/screens/reader_screen.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/services/reader_cache.dart';
import 'package:swipelate_mobile/theme/tokens.dart';
import 'package:webview_flutter_platform_interface/webview_flutter_platform_interface.dart';

class FakeWeb extends WebViewPlatform {
  late FakeController controller;
  late FakeNavigation navigation;
  @override
  PlatformWebViewController createPlatformWebViewController(
    PlatformWebViewControllerCreationParams params,
  ) => controller = FakeController(params);
  @override
  PlatformNavigationDelegate createPlatformNavigationDelegate(
    PlatformNavigationDelegateCreationParams params,
  ) => navigation = FakeNavigation(params);
  @override
  PlatformWebViewWidget createPlatformWebViewWidget(
    PlatformWebViewWidgetCreationParams params,
  ) => FakeWidget(params);
}

class FakeWidget extends PlatformWebViewWidget {
  FakeWidget(super.params) : super.implementation();
  @override
  Widget build(BuildContext context) => const SizedBox.expand();
}

class FakeNavigation extends PlatformNavigationDelegate {
  FakeNavigation(super.params) : super.implementation();
  late PageEventCallback start, finish;
  late ProgressCallback progress;
  late NavigationRequestCallback navigate;
  late WebResourceErrorCallback error;
  @override
  Future<void> setOnPageStarted(PageEventCallback callback) async {
    start = callback;
  }

  @override
  Future<void> setOnPageFinished(PageEventCallback callback) async {
    finish = callback;
  }

  @override
  Future<void> setOnProgress(ProgressCallback callback) async {
    progress = callback;
  }

  @override
  Future<void> setOnNavigationRequest(
    NavigationRequestCallback callback,
  ) async {
    navigate = callback;
  }

  @override
  Future<void> setOnWebResourceError(WebResourceErrorCallback callback) async {
    error = callback;
  }
}

class FakeController extends PlatformWebViewController {
  FakeController(super.params) : super.implementation();
  String? url;
  final scripts = <String>[];
  @override
  Future<void> setJavaScriptMode(JavaScriptMode mode) async {}
  @override
  Future<void> setPlatformNavigationDelegate(
    PlatformNavigationDelegate handler,
  ) async {}
  @override
  Future<void> loadRequest(LoadRequestParams params) async {
    url = params.uri.toString();
  }

  @override
  Future<void> loadFlutterAsset(String key) async {
    url = 'file:///android_asset/flutter_assets/$key';
  }

  @override
  Future<String?> currentUrl() async => url;
  @override
  Future<void> runJavaScript(String script) async {
    scripts.add(script);
  }

  @override
  Future<Object> runJavaScriptReturningResult(String script) async =>
      jsonEncode([
        {'id': 'p1', 'value': 'hello'},
      ]);
}

void main() {
  testWidgets(
    'reader URL, progress, restricted hosts, toggle and bilingual view',
    (tester) async {
      tester.view.physicalSize = const Size(420, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final web = FakeWeb();
      final previous = WebViewPlatform.instance;
      WebViewPlatform.instance = web;
      addTearDown(() {
        if (previous != null) WebViewPlatform.instance = previous;
      });
      SharedPreferences.setMockInitialValues({});
      final cache = ReaderCache(await SharedPreferences.getInstance());
      final pending = Completer<http.Response>();
      final api = SwipelateApi(client: MockClient((_) => pending.future));
      await tester.pumpWidget(
        MaterialApp(
          theme: swipelateTheme(),
          home: Scaffold(
            body: ReaderView(active: true, api: api, cache: cache),
          ),
        ),
      );
      await tester.tap(find.text('Mở chương mẫu'));
      await tester.pump();
      web.navigation.start(web.controller.url!);
      web.navigation.progress(42);
      await tester.pump();
      expect(
        tester
            .widget<LinearProgressIndicator>(
              find.byType(LinearProgressIndicator),
            )
            .value,
        .42,
      );
      expect(
        tester.widget<SwitchListTile>(find.byType(SwitchListTile)).onChanged,
        isNull,
      );
      web.navigation.finish(web.controller.url!);
      await tester.pumpAndSettle();
      await tester.tap(find.byType(SwitchListTile));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('Đang dịch nội dung…'), findsOneWidget);
      pending.complete(
        http.Response(
          jsonEncode({
            'translations': [
              {'text': 'Xin chao', 'source': 'en', 'target': 'vi'},
            ],
          }),
          200,
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Đã dịch 1 đoạn / vùng ảnh'), findsOneWidget);
      await tester.tap(find.text('Bản gốc'));
      await tester.pumpAndSettle();
      expect(
        web.controller.scripts
            .where((s) => s.startsWith('window.swipelateReader?.show('))
            .last,
        'window.swipelateReader?.show(false)',
      );
      await tester.tap(find.text('Song ngữ'));
      await tester.pumpAndSettle();
      expect(
        web.controller.scripts
            .where((s) => s.startsWith('window.swipelateReader?.show('))
            .last,
        'window.swipelateReader?.show(true)',
      );
      await tester.tap(find.byType(SwitchListTile));
      await tester.pumpAndSettle();
      expect(
        tester.widget<SwitchListTile>(find.byType(SwitchListTile)).value,
        isFalse,
      );
      await tester.enterText(find.byType(TextField), 'example.com/chapter');
      await tester.tap(find.byTooltip('Mở liên kết'));
      await tester.pump();
      expect(web.controller.url, 'https://example.com/chapter');
      web.navigation.start(web.controller.url!);
      web.navigation.finish(web.controller.url!);
      await tester.pumpAndSettle();
      expect(
        tester.widget<SwitchListTile>(find.byType(SwitchListTile)).onChanged,
        isNull,
      );
      expect(find.text('Trang này chưa hỗ trợ dịch khi cuộn'), findsOneWidget);
      expect(
        await web.navigation.navigate(
          const NavigationRequest(url: 'http://unsafe.test', isMainFrame: true),
        ),
        NavigationDecision.prevent,
      );
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
