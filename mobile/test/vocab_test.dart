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

List<Json> buildServerCards(
  int count, {
  required String prefix,
  required int baseUpdatedAt,
  int? deletedIndex,
}) => List<Json>.generate(count, (i) {
  final padded = i.toString().padLeft(4, '0');
  // Group by 17 so 200-card page boundaries fall inside timestamp ties.
  final updatedAt = baseUpdatedAt + (i ~/ 17);
  final isDeleted = i == deletedIndex;
  return {
    'key': 'vi|$prefix-$padded',
    'front': '$prefix-$padded',
    'back': 'nghĩa-$padded',
    'detail': '',
    'from': 'en',
    'to': 'vi',
    'created_at': baseUpdatedAt,
    'updated_at': updatedAt,
    'deleted_at': isDeleted ? updatedAt : null,
    'srs': null,
  };
});

SwipelateApi pagedSyncApi({
  required List<Json> serverCards,
  required int Function() serverNow,
  required void Function(Json payload) onSyncRequest,
  bool Function(int callCount)? shouldFail,
}) {
  var syncCalls = 0;
  return SwipelateApi(
    client: MockClient((request) async {
      if (request.url.path == '/me') {
        return response({'email': 'owner@example.test'});
      }
      expect(request.url.path, '/v1/vocab/sync');
      syncCalls++;
      if (shouldFail != null && shouldFail(syncCalls)) {
        return http.Response('', 503);
      }
      final payload = jsonDecode(request.body) as Json;
      onSyncRequest(payload);
      final since = payload['since'] as int;
      final sinceKey = payload['since_key'] as String?;
      final matching = serverCards.where((card) {
        final updatedAt = card['updated_at'] as int;
        final key = card['key'] as String;
        if (updatedAt > since) return true;
        if (updatedAt == since && sinceKey != null) {
          return key.compareTo(sinceKey) > 0;
        }
        return false;
      }).toList();
      final page = matching.take(200).toList();
      return response({
        'server_now': serverNow(),
        'has_more': matching.length > 200,
        'cards': page,
        'stats': <Json>[],
        'prefs': {'new_per_day': 20, 'reverse': false, 'updated_at': 0},
      });
    }),
  );
}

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

  test('a large list survives background encoding and reopening', () async {
    await file.writeAsString(
      jsonEncode({
        'cards': [
          for (var i = 0; i < 3000; i++)
            {
              'key': 'vi|word $i',
              'front': 'word $i',
              'back': 'nghĩa $i',
              'detail': '',
              'from': 'en',
              'to': 'vi',
              'created_at': i,
              'updated_at': i,
              'deleted_at': null,
              'srs': null,
            },
        ],
        'dirty': <String>[],
        'stats': <Json>[],
        'dirty_stats': <String>[],
        'prefs': <String, Object?>{},
        'dirty_prefs': false,
        'account': null,
        'last_sync': 0,
        'sync_enabled': false,
      }),
    );
    final large = VocabStore(file: () async => file);
    addTearDown(large.dispose);
    await large.ready;
    expect(large.cards, hasLength(3000));
    // Overlapping writes must still land in order.
    await Future.wait([
      large.record(large.cards[0], 2),
      large.record(large.cards[1], 2),
    ]);
    final reopened = VocabStore(file: () async => file);
    addTearDown(reopened.dispose);
    await reopened.ready;
    expect(reopened.cards, hasLength(3000));
    expect(reopened.cards.where((card) => card.review != null), hasLength(2));
    expect(reopened.cards[7].back, 'nghĩa 7');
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

  test(
    'sync completes across multiple batches for 5,001 records and preserves concurrent-edit safety',
    () async {
      FlutterSecureStorage.setMockInitialValues({
        mobileSessionKey: 'session-token',
      });
      final serverCards = buildServerCards(
        5001,
        prefix: 'word',
        baseUpdatedAt: 1000,
        deletedIndex: 5000,
      );
      var serverNow = 5000;
      final requests = <Json>[];
      final api = pagedSyncApi(
        serverCards: serverCards,
        serverNow: () => serverNow,
        onSyncRequest: requests.add,
      );

      final sync = VocabSyncService(store, api);
      await expectLater(
        sync.sync(enable: true),
        throwsA(
          isA<ApiError>().having(
            (e) => e.message,
            'message',
            api.messages.vocabSyncMore,
          ),
        ),
      );

      expect(requests.length, 25);
      expect(requests.first['since'], 0);
      expect(requests.first.containsKey('since_key'), isFalse);
      final page25Last = serverCards[4999];
      expect(store.cards.length, 5000);
      expect(store.lastSync, 0);
      expect(store.syncCursorAt, page25Last['updated_at']);
      expect(store.syncCursorKey, page25Last['key']);

      final midDisk = jsonDecode(await file.readAsString()) as Json;
      expect((midDisk['cards'] as List).length, 5000);
      expect(midDisk['sync_cursor_at'], page25Last['updated_at']);
      expect(midDisk['sync_cursor_key'], page25Last['key']);

      // Second sync resumes from the persisted cursor and fetches the 5,001st record.
      await sync.sync();
      expect(requests.length, 26);
      expect(requests[25]['since'], page25Last['updated_at']);
      expect(requests[25]['since_key'], page25Last['key']);

      expect(store.syncCursorAt, isNull);
      expect(store.syncCursorKey, isNull);
      expect(store.lastSync, serverNow);
      expect(store.cards.length, 5000);

      final finalDisk = jsonDecode(await file.readAsString()) as Json;
      final persistedCards = (finalDisk['cards'] as List).cast<Json>();
      expect(persistedCards.length, 5001);
      final lastPersisted = persistedCards.singleWhere(
        (card) => card['key'] == 'vi|word-5000',
      );
      expect(lastPersisted['deleted_at'], serverCards[5000]['deleted_at']);
      expect(finalDisk['sync_cursor_at'], isNull);
      expect(finalDisk['sync_cursor_key'], isNull);

      // Concurrent edit at the exact server_now timestamp must not be lost.
      serverCards.add({
        'key': 'vi|concurrent-same-ms',
        'front': 'concurrent-same-ms',
        'back': 'đồng thời',
        'detail': '',
        'from': 'en',
        'to': 'vi',
        'created_at': serverNow,
        'updated_at': serverNow,
        'deleted_at': null,
        'srs': null,
      });
      serverNow += 1;
      await sync.sync();
      expect(requests.length, 27);
      expect(requests[26]['since'], serverNow - 2);
      expect(requests[26].containsKey('since_key'), isFalse);
      expect(store.saved('concurrent-same-ms', 'vi'), isTrue);
    },
  );

  test(
    'restart after page 25 resumes from page 26 without restarting from page 1',
    () async {
      FlutterSecureStorage.setMockInitialValues({
        mobileSessionKey: 'session-token',
      });
      final restartFile = File('${directory.path}/vocab-restart.json');
      final firstStore = VocabStore(file: () async => restartFile);
      await firstStore.ready;

      final serverCards = buildServerCards(
        5001,
        prefix: 'item',
        baseUpdatedAt: 2000,
        deletedIndex: 100,
      );
      const serverNow = 9000;
      final beforeRestartRequests = <Json>[];
      final afterRestartRequests = <Json>[];
      var restarted = false;

      final api = pagedSyncApi(
        serverCards: serverCards,
        serverNow: () => serverNow,
        onSyncRequest: (payload) =>
            (restarted ? afterRestartRequests : beforeRestartRequests).add(
              payload,
            ),
      );

      await expectLater(
        VocabSyncService(firstStore, api).sync(enable: true),
        throwsA(
          isA<ApiError>().having(
            (e) => e.message,
            'message',
            api.messages.vocabSyncMore,
          ),
        ),
      );
      expect(beforeRestartRequests.length, 25);
      firstStore.dispose();

      // Simulate app restart with a fresh VocabStore reading from disk.
      restarted = true;
      final restartedStore = VocabStore(file: () async => restartFile);
      addTearDown(restartedStore.dispose);
      await restartedStore.ready;

      final page25Last = serverCards[4999];
      expect(restartedStore.syncEnabled, isTrue);
      expect(restartedStore.lastSync, 0);
      expect(restartedStore.syncCursorAt, page25Last['updated_at']);
      expect(restartedStore.syncCursorKey, page25Last['key']);

      await VocabSyncService(restartedStore, api).sync();

      expect(afterRestartRequests.length, 1);
      expect(afterRestartRequests.single['since'], page25Last['updated_at']);
      expect(afterRestartRequests.single['since_key'], page25Last['key']);
      expect(restartedStore.saved('item-5000', 'vi'), isTrue);
      expect(restartedStore.cards.length, 5000);
      expect(restartedStore.syncCursorAt, isNull);
      expect(restartedStore.syncCursorKey, isNull);
      expect(restartedStore.lastSync, serverNow);
    },
  );

  test(
    'mid-sync network failure persists page cursor and resumes from next page on restart',
    () async {
      FlutterSecureStorage.setMockInitialValues({
        mobileSessionKey: 'session-token',
      });
      final restartFile = File('${directory.path}/vocab-mid-fail.json');
      final firstStore = VocabStore(file: () async => restartFile);
      await firstStore.ready;

      final serverCards = buildServerCards(
        601,
        prefix: 'mid',
        baseUpdatedAt: 3000,
      );
      const serverNow = 7000;
      final afterRestartRequests = <Json>[];
      var failOnThird = true;

      final api = pagedSyncApi(
        serverCards: serverCards,
        serverNow: () => serverNow,
        shouldFail: (calls) => failOnThird && calls == 3,
        onSyncRequest: (payload) {
          if (!failOnThird) afterRestartRequests.add(payload);
        },
      );

      await expectLater(
        VocabSyncService(firstStore, api).sync(enable: true),
        throwsA(isA<ApiError>()),
      );
      expect(firstStore.cards.length, 400);
      final page2Last = serverCards[399];
      expect(firstStore.syncCursorAt, page2Last['updated_at']);
      expect(firstStore.syncCursorKey, page2Last['key']);
      firstStore.dispose();

      failOnThird = false;
      final restartedStore = VocabStore(file: () async => restartFile);
      addTearDown(restartedStore.dispose);
      await restartedStore.ready;

      await VocabSyncService(restartedStore, api).sync();
      expect(afterRestartRequests.length, 2);
      expect(afterRestartRequests.first['since'], page2Last['updated_at']);
      expect(afterRestartRequests.first['since_key'], page2Last['key']);
      expect(restartedStore.cards.length, 601);
      expect(restartedStore.syncCursorAt, isNull);
      expect(restartedStore.syncCursorKey, isNull);
      expect(restartedStore.lastSync, serverNow);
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
      expect(find.textContaining('.0'), findsNothing);
      for (final grade in ['Quên', 'Khó', 'Nhớ', 'Dễ']) {
        final button = find.ancestor(
          of: find.text(grade),
          matching: find.byType(OutlinedButton),
        );
        expect(button, findsOneWidget);
        expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
        // Labels must really be drawn at 200%, not shrunk to fit.
        final label = find.text(grade);
        expect(
          tester.getRect(label).height,
          closeTo(tester.getSize(label).height, .5),
        );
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
