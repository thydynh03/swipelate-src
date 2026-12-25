import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/app.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/services/translation_session.dart';
import 'package:swipelate_mobile/theme/tokens.dart';
import 'package:swipelate_mobile/widgets/language_button.dart';
import 'package:swipelate_mobile/widgets/offline_settings.dart';
import 'package:swipelate_mobile/widgets/translation_result.dart';
import 'package:swipelate_mobile/screens/translate_screen.dart';
import 'package:swipelate_mobile/screens/writing_screen.dart';

class TestApi extends SwipelateApi {
  final calls = <({String text, String source, String target})>[];
  final pending = <Completer<List<Translation>>>[];
  bool hold = false, fail = false;
  @override
  Future<Map<String, String>> languages() async => fallbackLanguages;
  @override
  Future<bool> modelsReady() async => false;
  @override
  Future<bool> mobilePolishAvailable() async => false;
  @override
  Future<List<Translation>> translate(
    List<String> items, {
    String source = 'auto',
    String target = 'auto',
  }) async {
    calls.add((text: items.single, source: source, target: target));
    if (fail) throw const ApiError('Mất kết nối');
    if (hold) {
      final c = Completer<List<Translation>>();
      pending.add(c);
      return c.future;
    }
    return [
      Translation(
        'Bản dịch ${items.single}',
        source == 'auto' ? 'en' : source,
        target == 'auto' ? 'vi' : target,
      ),
    ];
  }
}

void main() {
  late SharedPreferences prefs;
  setUp(() async {
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({
      'ui_locale': 'vi',
      'onboarding_completed_v1': true,
    });
    prefs = await SharedPreferences.getInstance();
  });
  Future<void> show(
    WidgetTester tester,
    TestApi api, {
    double scale = 1,
    Brightness brightness = Brightness.light,
  }) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: swipelateTheme(brightness: brightness),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: TextScaler.linear(scale)),
          child: child!,
        ),
        home: Scaffold(
          body: TranslateView(
            api: api,
            languages: fallbackLanguages,
            shared: null,
            onReply: (_) {},
            preferences: prefs,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  test('typing on replaces the unfinished history entry', () async {
    final session = TranslationSession(TestApi(), prefs);
    addTearDown(session.dispose);
    Future<void> say(String text) async {
      session.edit(text);
      await session.translate();
    }

    await say('Good night');
    await say('See');
    await say('See you');
    await say('See you at three');
    expect(session.history.map((e) => e.input), [
      'See you at three',
      'Good night',
    ]);
    // Reusing a saved entry must keep it when the text is then extended.
    session.restore(session.history.last);
    await say('Good night all');
    expect(session.history.map((e) => e.input), [
      'Good night all',
      'See you at three',
      'Good night',
    ]);
  });

  testWidgets(
    'typing debounces, retains keyboard focus, ignores stale results and clear cancels',
    (tester) async {
      final api = TestApi()..hold = true;
      await show(tester, api);
      await tester.enterText(find.byType(TextField), 'first');
      await tester.pump(const Duration(milliseconds: 300));
      expect(api.calls, isEmpty);
      await tester.enterText(find.byType(TextField), 'second');
      await tester.pump(const Duration(milliseconds: 450));
      expect(api.calls.single.text, 'second');
      expect(tester.testTextInput.isVisible, isTrue);
      await tester.enterText(find.byType(TextField), 'third');
      await tester.pump(const Duration(milliseconds: 450));
      api.pending[1].complete([const Translation('new result', 'en', 'vi')]);
      await tester.pumpAndSettle();
      api.pending[0].complete([const Translation('stale result', 'en', 'vi')]);
      await tester.pumpAndSettle();
      expect(
        prefs.getStringList('translation_history')!.single,
        contains('new result'),
      );
      expect(find.text('stale result'), findsNothing);
      await tester.enterText(find.byType(TextField), '');
      await tester.pump(const Duration(milliseconds: 600));
      expect(api.calls.length, 2);
      await tester.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'IME composition commits translate once even when the text does not change',
    (tester) async {
      final api = TestApi();
      await show(tester, api);
      await tester.showKeyboard(find.byType(TextField));
      tester.testTextInput.updateEditingValue(
        const TextEditingValue(
          text: 'hello',
          selection: TextSelection.collapsed(offset: 5),
          composing: TextRange(start: 0, end: 5),
        ),
      );
      await tester.pump(const Duration(milliseconds: 600));
      expect(api.calls, isEmpty);
      tester.testTextInput.updateEditingValue(
        const TextEditingValue(
          text: 'hello',
          selection: TextSelection.collapsed(offset: 5),
        ),
      );
      await tester.pump(const Duration(milliseconds: 450));
      await tester.pumpAndSettle();
      expect(api.calls.single.text, 'hello');
    },
  );
  testWidgets(
    'paste auto translates and swap uses detected language and translated text',
    (tester) async {
      final api = TestApi();
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.getData') return {'text': 'Hello'};
          return null;
        },
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          null,
        ),
      );
      await show(tester, api);
      await tester.tap(find.text('Dán'));
      await tester.pump(const Duration(milliseconds: 450));
      await tester.pumpAndSettle();
      expect(api.calls.single.text, 'Hello');
      await tester.tap(find.byTooltip('Đổi chiều ngôn ngữ'));
      await tester.pumpAndSettle();
      expect(api.calls.last, (
        text: 'Bản dịch Hello',
        source: 'vi',
        target: 'en',
      ));
      final session = TranslationSession(api, prefs);
      expect(session.history.length, 2);
      session.restore(session.history.last);
      expect(session.input, 'Hello');
      expect(session.result!.text, 'Bản dịch Hello');
      await session.clearHistory();
      expect(prefs.getStringList('translation_history'), isNull);
      session.dispose();
    },
  );
  testWidgets(
    'input limit counts supplementary Unicode and clears pending work on disposal',
    (tester) async {
      final api = TestApi();
      await show(tester, api);
      final text = String.fromCharCode(0x20000) * 5001;
      await tester.enterText(find.byType(TextField), text);
      final field = tester.widget<TextField>(find.byType(TextField));
      expect(field.controller!.text.runes.length, 5000);
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 1));
      expect(api.calls, isEmpty);
    },
  );
  for (final brightness in Brightness.values) {
    testWidgets('200% $brightness layout, labels and touch targets', (
      tester,
    ) async {
      final api = TestApi();
      await show(tester, api, scale: 2, brightness: brightness);
      final handle = tester.ensureSemantics();
      await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
      expect(
        find.bySemanticsLabel('Ngôn ngữ nguồn: Tự nhận diện'),
        findsOneWidget,
      );
      await tester.enterText(find.byType(TextField), 'Hello');
      await tester.pump(const Duration(milliseconds: 450));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.byType(TranslationResult),
        180,
        scrollable: find.byType(Scrollable).first,
      );
      expect(tester.takeException(), isNull);
      await tester.ensureVisible(find.text('Chia sẻ'));
      await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
      handle.dispose();
    });
    testWidgets(
      '200% $brightness settings and language search with keyboard do not overflow',
      (tester) async {
        tester.view.physicalSize = const Size(360, 640);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(
          MaterialApp(
            theme: swipelateTheme(brightness: brightness),
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(
                context,
              ).copyWith(textScaler: const TextScaler.linear(2)),
              child: child!,
            ),
            home: Scaffold(
              body: Column(
                children: [
                  LanguageButton(
                    value: 'vi',
                    options: fallbackLanguages,
                    recent: const ['ja', 'vi'],
                    onChanged: (_) {},
                  ),
                  Expanded(child: OfflineSettings(api: TestApi())),
                ],
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        await tester.tap(find.byType(LanguageButton));
        await tester.pumpAndSettle();
        final tiles = tester.widgetList<ListTile>(find.byType(ListTile));
        expect((tiles.first.title as Text).data, fallbackLanguages['ja']);
        tester.view.viewInsets = const FakeViewPadding(bottom: 250);
        await tester.enterText(find.byType(TextField), 'no such language');
        await tester.pumpAndSettle();
        expect(find.text('Không tìm thấy ngôn ngữ.'), findsOneWidget);
        expect(tester.takeException(), isNull);
      },
    );
  }
  for (final replace in [true, false]) {
    testWidgets(
      'compact entry replace=$replace has no home and sends correct native result',
      (tester) async {
        final calls = <MethodCall>[];
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(bridge, (
          call,
        ) async {
          calls.add(call);
          if (call.method == 'takeShared') {
            return {'text': 'Hello', 'canReplace': '$replace'};
          }
          return null;
        });
        addTearDown(
          () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
            bridge,
            null,
          ),
        );
        await tester.pumpWidget(
          SwipelateApp(preferences: prefs, api: TestApi(), quick: true),
        );
        await tester.pumpAndSettle();
        expect(find.byType(NavigationBar), findsNothing);
        expect(find.byType(TranslateView), findsNothing);
        expect(find.text('Bản dịch Hello'), findsOneWidget);
        expect(find.text('Thay thế'), replace ? findsOneWidget : findsNothing);
        if (replace) {
          await tester.tap(find.text('Thay thế'));
          expect(calls.last.method, 'replaceText');
          expect(calls.last.arguments, {'text': 'Bản dịch Hello'});
        }
        await tester.tap(find.text('Mở trong ứng dụng'));
        expect(calls.last.method, 'openInApp');
        expect(calls.last.arguments, {'text': 'Hello'});
        await tester.tap(find.byTooltip('Đóng và quay lại'));
        expect(calls.last.method, 'closeShared');
      },
    );
  }
  for (final brightness in Brightness.values) {
    testWidgets('compact sheet at 200% $brightness scrolls to its actions', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 640);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      tester.platformDispatcher.platformBrightnessTestValue = brightness;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        bridge,
        (call) async => call.method == 'takeShared'
            ? {'text': 'Hello', 'canReplace': 'true'}
            : null,
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          bridge,
          null,
        ),
      );
      await tester.pumpWidget(
        SwipelateApp(preferences: prefs, api: TestApi(), quick: true),
      );
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.text('Mở trong ứng dụng'),
        150,
        scrollable: find.byType(Scrollable).first,
      );
      expect(tester.takeException(), isNull);
      final semantics = tester.ensureSemantics();
      await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
      semantics.dispose();
    });
  }
  testWidgets(
    'translation errors offer retry, and the AI switch leaves sign-in available',
    (tester) async {
      final api = TestApi()..fail = true;
      await show(tester, api);
      await tester.enterText(find.byType(TextField), 'Hello');
      await tester.pump(const Duration(milliseconds: 450));
      await tester.pumpAndSettle();
      await tester.scrollUntilVisible(
        find.text('Thử lại'),
        160,
        scrollable: find.byType(Scrollable).first,
      );
      api.fail = false;
      await tester.tap(find.text('Thử lại'));
      await tester.pumpAndSettle();
      expect(api.calls.length, 2);
      expect(
        jsonDecode(prefs.getStringList('translation_history')!.single)['text'],
        'Bản dịch Hello',
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: swipelateTheme(),
          home: Scaffold(
            body: WritingView(
              api: api,
              languages: fallbackLanguages,
              requestedLanguage: null,
              active: true,
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Các giọng AI hiện chưa khả dụng'),
        findsOneWidget,
      );
      await tester.tap(find.text('Đăng nhập'));
      await tester.pumpAndSettle();
      expect(find.text('Gửi mã đăng nhập'), findsOneWidget);
    },
  );
}
