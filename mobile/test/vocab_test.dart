import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/screens/translate_screen.dart';
import 'package:swipelate_mobile/screens/vocab_screen.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/services/vocab_store.dart';
import 'package:swipelate_mobile/theme/tokens.dart';

http.Response response(Json json) => http.Response(
  jsonEncode(json),
  200,
  headers: {'content-type': 'application/json; charset=utf-8'},
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Directory directory;
  late File file;
  late VocabStore store;

  setUp(() async {
    directory = await Directory.systemTemp.createTemp('swipelate-vocab-test-');
    file = File('${directory.path}/vocab.json');
    store = VocabStore(file: () async => file);
    await store.ready;
  });

  tearDown(() async {
    store.dispose();
    await directory.delete(recursive: true);
  });

  test('offline edits, deletion, undo and reviews survive reopening', () async {
    const translation = Translation('quả táo', 'en', 'vi', offline: true);
    await store.toggle(' Apple ', translation, 'full');
    expect(store.saved(' apple ', 'VI'), isTrue);
    final card = store.cards.single;
    expect(card.key, 'vi|apple');
    await store.toggle('Apple', translation, 'full');
    expect(store.cards, isEmpty);
    final deleted = jsonDecode(await file.readAsString()) as Json;
    expect(deleted['dirty'], ['vi|apple']);
    expect((deleted['cards'] as List).single['deleted_at'], isA<int>());
    await store.restoreRemoved(card);
    await store.record(card, 2);
    await store.setReverse(true);
    final restored = VocabStore(file: () async => file);
    addTearDown(restored.dispose);
    await restored.ready;
    expect(restored.cards.single.review!['ivl'], 1);
    expect(restored.reverse, isTrue);
    expect(restored.streak(DateTime.now()), 1);
    expect(restored.due(DateTime.now()), isEmpty);
  });

  testWidgets('a translation can be bookmarked and opened for review', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(520, 1300);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    SharedPreferences.setMockInitialValues({});
    final preferences = await SharedPreferences.getInstance();
    final api = SwipelateApi(
      client: MockClient((request) async {
        expect(request.url.path, '/v1/mobile/translate');
        return response({
          'translations': [
            {'text': 'Táo', 'source': 'en', 'target': 'vi'},
          ],
        });
      }),
    );
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TranslateView(
            api: api,
            languages: fallbackLanguages,
            shared: null,
            onReply: (_) {},
            preferences: preferences,
            vocab: store,
          ),
        ),
      ),
    );
    await tester.enterText(find.byType(TextField), 'Apple');
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pumpAndSettle();
    final bookmark = find.text('Lưu từ vựng');
    await tester.ensureVisible(bookmark);
    await tester.runAsync(() async {
      final saved = Completer<void>();
      void onSaved() {
        if (!saved.isCompleted && store.saved('Apple', 'vi')) saved.complete();
      }

      store.addListener(onSaved);
      try {
        await tester.tap(bookmark);
        await saved.future.timeout(const Duration(seconds: 5));
      } finally {
        store.removeListener(onSaved);
      }
    });
    await tester.pumpAndSettle();
    expect(find.text('Bỏ lưu thẻ'), findsOneWidget);
    await tester.pumpWidget(
      MaterialApp(
        home: VocabScreen(store: store, sync: VocabSyncService(store, api)),
      ),
    );
    await tester.runAsync(() => store.ready);
    await tester.pumpAndSettle();
    expect(find.text('Apple'), findsOneWidget);
    await tester.tap(find.text('Ôn tập'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Apple'));
    await tester.pumpAndSettle();
    expect(find.text('Táo'), findsOneWidget);
  });

  test(
    'conflicts honor tombstones and advance review history independently',
    () {
      final vectors =
          jsonDecode(
                File('../shared/flashcard-vectors.json').readAsStringSync(),
              )
              as Json;
      for (final vector in (vectors['merge'] as List).cast<Json>()) {
        final a = VocabCard.fromJson(vector['local'] as Json);
        final b = VocabCard.fromJson(vector['remote'] as Json);
        expect(
          a.merge(b).json,
          vector['expected'],
          reason: vector['name'] as String,
        );
      }
    },
  );

  test(
    'sync retries a failed outbox, merges remote cards and protects account boundaries',
    () async {
      FlutterSecureStorage.setMockInitialValues({
        mobileSessionKey: 'original-token',
      });
      await store.toggle(
        'Apple',
        const Translation('quả táo', 'en', 'vi'),
        'full',
      );
      var offline = true;
      var sent = 0;
      final api = SwipelateApi(
        client: MockClient((request) async {
          if (request.url.path == '/me') {
            return response({
              'email':
                  request.headers['Authorization'] == 'Bearer original-token'
                  ? 'owner@example.test'
                  : 'other@example.test',
            });
          }
          expect(request.url.path, '/v1/vocab/sync');
          final payload = jsonDecode(request.body) as Json;
          final pushed = (payload['cards'] as List).cast<Json>();
          sent += pushed.length;
          if (offline) return http.Response('', 503);
          final stamp = DateTime.now().millisecondsSinceEpoch;
          return response({
            'server_now': stamp,
            'has_more': false,
            'cards': [
              ...pushed,
              {
                'key': 'vi|pear',
                'front': 'Pear',
                'back': 'quả lê',
                'detail': '',
                'from': 'en',
                'to': 'vi',
                'created_at': stamp,
                'updated_at': stamp,
                'deleted_at': null,
                'srs': null,
              },
            ],
            'stats': [],
            'prefs': {'new_per_day': 20, 'reverse': false, 'updated_at': 0},
          });
        }),
      );
      final sync = VocabSyncService(store, api);
      await sync.sync();
      expect(sent, 0);
      await expectLater(sync.sync(enable: true), throwsA(isA<ApiError>()));
      expect(store.saved('Apple', 'vi'), isTrue);
      offline = false;
      await sync.sync();
      expect(sent, 2);
      expect(store.saved('Pear', 'vi'), isTrue);
      await sync.sync();
      expect(sent, 2);
      await const FlutterSecureStorage().write(
        key: mobileSessionKey,
        value: 'new-token',
      );
      await expectLater(sync.sync(), throwsA(isA<ApiError>()));
      expect(sent, 2);
    },
  );

  for (final brightness in Brightness.values) {
    testWidgets('review and quiz remain usable at 200% in $brightness', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(390, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.runAsync(() async {
        for (final (front, back) in [
          ('Apple', 'Táo'),
          ('Pear', 'Lê'),
          ('Plum', 'Mận'),
          ('Peach', 'Đào'),
        ]) {
          await store.toggle(
            front,
            Translation(back, 'en', 'vi', offline: true),
            'full',
          );
        }
      });
      Widget app(Widget content) => MaterialApp(
        theme: swipelateTheme(brightness: brightness),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: const TextScaler.linear(2)),
          child: child!,
        ),
        home: content,
      );
      final cards = store.cards;
      await tester.pumpWidget(
        app(VocabStudy(store: store, cards: cards, quiz: false)),
      );
      await tester.pumpAndSettle();
      expect(find.text('Apple'), findsOneWidget);
      await tester.tap(find.text('Apple'));
      await tester.pumpAndSettle();
      expect(find.text('Táo'), findsOneWidget);
      for (final grade in ['Quên', 'Khó', 'Nhớ', 'Dễ']) {
        final button = find.ancestor(
          of: find.textContaining(RegExp('^$grade ·')),
          matching: find.byType(OutlinedButton),
        );
        expect(button, findsOneWidget);
        expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
      }
      expect(tester.takeException(), isNull);

      await tester.pumpWidget(
        app(
          VocabStudy(
            key: const ValueKey('quiz'),
            store: store,
            cards: cards,
            quiz: true,
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.byType(OutlinedButton, skipOffstage: false),
        findsNWidgets(4),
      );
      expect(tester.takeException(), isNull);
    });
  }
}
