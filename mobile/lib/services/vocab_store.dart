import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:math' as math;

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:path_provider/path_provider.dart';

import '../services.dart';

const _dayMs = 86400000;
const mobileSessionKey = 'swipelate_pro_session';

// Encoding thousands of cards takes longer than a frame, so large lists leave
// the UI isolate. Small ones stay inline: starting an isolate costs more.
const _inlineCards = 200;
const _inlineChars = 60000;

// Top level, so the isolate closures capture only their argument, not the store.
Future<String> _encode(Json data, int cards) async => cards <= _inlineCards
    ? jsonEncode(data)
    : await Isolate.run(() => jsonEncode(data));

Future<Json> _decode(String raw) async => raw.length <= _inlineChars
    ? jsonDecode(raw) as Json
    : await Isolate.run(() => jsonDecode(raw) as Json);

String vocabKey(String front, String target) =>
    '${target.trim().toLowerCase()}|${front.trim().toLowerCase()}';

String studyDay(DateTime date) =>
    '${date.year.toString().padLeft(4, '0')}-'
    '${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}';

class VocabCard {
  VocabCard.fromJson(this.json);

  final Json json;
  String get key => vocabKey(front, to);
  String get front => json['front'] as String;
  String get back => json['back'] as String;
  String get from => json['from'] as String;
  String get to => json['to'] as String;
  int get updatedAt => json['updated_at'] as int;
  int get createdAt => json['created_at'] as int;
  int? get deletedAt => json['deleted_at'] as int?;
  Json? get review => json['srs'] as Json?;

  static bool canSave(String text, Translation result) =>
      text.trim().isNotEmpty &&
      text.trim().length <= 1000 &&
      result.text.trim().isNotEmpty &&
      result.text.length <= 2000;

  VocabCard merge(VocabCard remote) {
    final deletionWins =
        remote.deletedAt != null &&
        (deletedAt == null || remote.deletedAt! > deletedAt!);
    final text =
        remote.updatedAt > updatedAt ||
            (remote.updatedAt == updatedAt && deletionWins)
        ? remote
        : this;
    final a = review;
    final b = remote.review;
    final remoteReviewWins =
        b != null && (a == null || _compareReview(a, b) < 0);
    return VocabCard.fromJson({
      ...text.json,
      'created_at': math.min(createdAt, remote.createdAt),
      'updated_at': math.max(updatedAt, remote.updatedAt),
      'srs': remoteReviewWins ? b : a,
    });
  }

  static int _compareReview(Json a, Json b) {
    for (final key in ['last_reviewed_at', 'reps', 'lapses']) {
      final cmp = (a[key] as int).compareTo(b[key] as int);
      if (cmp != 0) return cmp;
    }
    return 0;
  }

  Json grade(int grade, int now) {
    final srs = review;
    final previousReps = (srs?['reps'] as int?) ?? 0;
    final previousInterval = (srs?['ivl'] as num?)?.toDouble() ?? 0;
    var ease = (srs?['ease'] as num?)?.toDouble() ?? 2.5;
    final interval = switch (grade) {
      0 => 0.0,
      1 => math.max(1.0, previousInterval * 1.2),
      2 =>
        previousReps == 0
            ? 1.0
            : previousReps == 1
            ? 3.0
            : previousInterval * ease,
      3 =>
        previousReps == 0 ? 4.0 : math.max(4.0, previousInterval * ease * 1.3),
      _ => throw ArgumentError.value(grade),
    };
    ease += switch (grade) {
      0 => -.2,
      1 => -.15,
      3 => .15,
      _ => 0,
    };
    final days = (interval * 10).round() / 10;
    return {
      'algo': 'sm2',
      'reps': grade == 0 ? 0 : previousReps + 1,
      'ivl': days,
      'ease': (ease.clamp(1.3, 5.0) * 100).round() / 100,
      'due': now + (grade == 0 ? 60000 : (days * _dayMs).round()),
      'lapses': ((srs?['lapses'] as int?) ?? 0) + (grade == 0 ? 1 : 0),
      'last_reviewed_at': now,
    };
  }
}

class VocabStore extends ChangeNotifier {
  VocabStore({Future<File> Function()? file}) : _file = file ?? _defaultFile {
    ready = _restore();
    ready.ignore();
  }

  static const maxCards = 5000;
  final Future<File> Function() _file;
  late final Future<void> ready;
  Future<void> _writes = Future.value();
  Map<String, VocabCard> _cards = {};
  Set<String> _dirty = {};
  Map<String, Json> _stats = {};
  Set<String> _dirtyStats = {};
  Json _prefs = {'new_per_day': 20, 'reverse': false, 'updated_at': 0};
  bool _dirtyPrefs = false;
  String? _account;
  bool _syncEnabled = false;
  int _lastSync = 0;
  int? _syncCursorAt;
  String? _syncCursorKey;
  bool _disposed = false;

  bool get syncEnabled => _syncEnabled;
  bool get reverse => _prefs['reverse'] == true;
  int get newPerDay => _prefs['new_per_day'] as int;
  int get lastSync => _lastSync;
  int? get syncCursorAt => _syncCursorAt;
  String? get syncCursorKey => _syncCursorKey;
  List<VocabCard> get cards =>
      _cards.values.where((card) => card.deletedAt == null).toList();
  bool saved(String front, String target) {
    final card = _cards[vocabKey(front, target)];
    return card != null && card.deletedAt == null;
  }

  List<VocabCard> due(DateTime now) {
    final seen = _stats[studyDay(now)]?['new_learned'] as int? ?? 0;
    final active = cards;
    return [
      ...active.where(
        (card) =>
            card.review != null &&
            (card.review!['due'] as int) <= now.millisecondsSinceEpoch,
      ),
      ...active
          .where((card) => card.review == null)
          .take(math.max(0, newPerDay - seen)),
    ];
  }

  int streak(DateTime now) {
    // Walk calendar days at local noon so DST changes don't skip a day.
    var date = DateTime(now.year, now.month, now.day, 12);
    if ((_stats[studyDay(date)]?['reviewed'] as int? ?? 0) == 0) {
      date = DateTime(date.year, date.month, date.day - 1, 12);
    }
    var count = 0;
    while ((_stats[studyDay(date)]?['reviewed'] as int? ?? 0) > 0) {
      count++;
      date = DateTime(date.year, date.month, date.day - 1, 12);
    }
    return count;
  }

  static Future<File> _defaultFile() async {
    final directory = await getApplicationSupportDirectory();
    return File('${directory.path}${Platform.pathSeparator}vocab.json');
  }

  Future<void> _restore() async {
    final file = await _file();
    if (!await file.exists()) return;
    final data = await _decode(await file.readAsString());
    _cards = {
      for (final card in (data['cards'] as List).cast<Json>())
        vocabKey(card['front'] as String, card['to'] as String):
            VocabCard.fromJson(card),
    };
    _dirty = (data['dirty'] as List).cast<String>().toSet();
    _stats = {
      for (final row in (data['stats'] as List).cast<Json>())
        row['day'] as String: row,
    };
    _dirtyStats = (data['dirty_stats'] as List).cast<String>().toSet();
    _prefs = data['prefs'] as Json;
    _dirtyPrefs = data['dirty_prefs'] == true;
    _account = data['account'] as String?;
    _syncEnabled = data['sync_enabled'] == true;
    _lastSync = data['last_sync'] as int;
    final cursorAt = data['sync_cursor_at'];
    final cursorKey = data['sync_cursor_key'];
    if (cursorAt is int && cursorKey is String) {
      _syncCursorAt = cursorAt;
      _syncCursorKey = cursorKey;
    } else {
      _syncCursorAt = null;
      _syncCursorKey = null;
    }
    if (!_disposed) notifyListeners();
  }

  Future<void> _change(void Function() update) {
    final result = _writes.then((_) async {
      await ready;
      final backup = (
        _cards,
        _dirty,
        _stats,
        _dirtyStats,
        _prefs,
        _dirtyPrefs,
        _account,
        _lastSync,
        _syncEnabled,
        _syncCursorAt,
        _syncCursorKey,
      );
      _cards = {..._cards};
      _dirty = {..._dirty};
      _stats = {..._stats};
      _dirtyStats = {..._dirtyStats};
      try {
        update();
        final file = await _file();
        await file.parent.create(recursive: true);
        final next = File('${file.path}.pending');
        await next.writeAsString(
          await _encode({
            'cards': _cards.values.map((card) => card.json).toList(),
            'dirty': _dirty.toList(),
            'stats': _stats.values.toList(),
            'dirty_stats': _dirtyStats.toList(),
            'prefs': _prefs,
            'dirty_prefs': _dirtyPrefs,
            'account': _account,
            'last_sync': _lastSync,
            'sync_enabled': _syncEnabled,
            'sync_cursor_at': _syncCursorAt,
            'sync_cursor_key': _syncCursorKey,
          }, _cards.length),
          flush: true,
        );
        await next.rename(file.path);
      } on Object {
        _cards = backup.$1;
        _dirty = backup.$2;
        _stats = backup.$3;
        _dirtyStats = backup.$4;
        _prefs = backup.$5;
        _dirtyPrefs = backup.$6;
        _account = backup.$7;
        _lastSync = backup.$8;
        _syncEnabled = backup.$9;
        _syncCursorAt = backup.$10;
        _syncCursorKey = backup.$11;
        rethrow;
      }
      if (!_disposed) notifyListeners();
    });
    _writes = result.then((_) {}, onError: (Object _, StackTrace _) {});
    return result;
  }

  Future<void> restoreRemoved(VocabCard card) => _change(() {
    final removed = _cards[card.key];
    if (removed == null || removed.deletedAt == null) return;
    if (cards.length >= maxCards) return;
    _cards[card.key] = VocabCard.fromJson({
      ...removed.json,
      'deleted_at': null,
      'updated_at': math.max(
        DateTime.now().millisecondsSinceEpoch,
        removed.updatedAt + 1,
      ),
    });
    _dirty.add(card.key);
  });

  Future<void> toggle(String front, Translation result, String fullMessage) {
    return _change(() {
      final key = vocabKey(front, result.target);
      final old = _cards[key];
      final now = math.max(
        DateTime.now().millisecondsSinceEpoch,
        (old?.updatedAt ?? 0) + 1,
      );
      if (old != null && old.deletedAt == null) {
        _cards[key] = VocabCard.fromJson({
          ...old.json,
          'updated_at': now,
          'deleted_at': now,
        });
      } else {
        if (!VocabCard.canSave(front, result) || cards.length >= maxCards) {
          throw ApiError(fullMessage);
        }
        _cards[key] = VocabCard.fromJson({
          'key': key,
          'front': front.trim(),
          'back': result.text,
          'detail': '',
          'from': result.source,
          'to': result.target,
          'created_at': old?.createdAt ?? now,
          'updated_at': now,
          'deleted_at': null,
          'srs': old?.review,
        });
      }
      _dirty.add(key);
    });
  }

  Future<void> record(VocabCard card, int grade, {DateTime? time}) {
    return _change(() {
      final current = _cards[card.key];
      if (current == null || current.deletedAt != null) return;
      final date = time ?? DateTime.now();
      final now = math.max(date.millisecondsSinceEpoch, current.updatedAt + 1);
      _cards[card.key] = VocabCard.fromJson({
        ...current.json,
        'updated_at': now,
        'srs': current.grade(grade, now),
      });
      _dirty.add(card.key);
      _recordStat(date, grade >= 1, current.review == null);
    });
  }

  Future<void> recordQuiz(bool correct) =>
      _change(() => _recordStat(DateTime.now(), correct, false));

  void _recordStat(DateTime date, bool correct, bool newCard) {
    final day = studyDay(date);
    final stat = _stats[day];
    _stats[day] = {
      'day': day,
      'reviewed': (stat?['reviewed'] as int? ?? 0) + 1,
      'correct': (stat?['correct'] as int? ?? 0) + (correct ? 1 : 0),
      'new_learned': (stat?['new_learned'] as int? ?? 0) + (newCard ? 1 : 0),
      'updated_at': math.max(
        date.millisecondsSinceEpoch,
        (stat?['updated_at'] as int? ?? 0) + 1,
      ),
    };
    _dirtyStats.add(day);
  }

  Future<void> stopSync() => _change(() => _syncEnabled = false);

  Future<void> setReverse(bool value) => _change(() {
    _prefs = {
      ..._prefs,
      'reverse': value,
      'updated_at': math.max(
        DateTime.now().millisecondsSinceEpoch,
        (_prefs['updated_at'] as int) + 1,
      ),
    };
    _dirtyPrefs = true;
  });

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

class VocabSyncService {
  VocabSyncService(this.store, this.api);

  final VocabStore store;
  final SwipelateApi api;
  final _keychain = const FlutterSecureStorage();
  Future<void>? _running;

  Future<void> sync({bool enable = false}) {
    return _running ??= _sync(enable).whenComplete(() => _running = null);
  }

  Future<void> _sync(bool enable) async {
    await store.ready;
    if (!enable && !store.syncEnabled) return;
    final token = await _keychain.read(key: mobileSessionKey);
    if (token == null) throw ApiError(api.messages.vocabSignIn);
    final account = await api.request('/me', token: token);
    final email = account['email'];
    if (email is! String || email.trim().isEmpty) {
      throw ApiError(api.messages.vocabSignIn);
    }
    final owner = sha256
        .convert(utf8.encode(email.trim().toLowerCase()))
        .toString();
    if (store._account != null && store._account != owner) {
      throw ApiError(api.messages.vocabDifferentAccount);
    }
    if (!store.syncEnabled) {
      await store._change(() {
        store._account = owner;
        store._syncEnabled = true;
      });
    }

    var since = store._syncCursorAt ?? math.max(0, store.lastSync - 1);
    var sinceKey = store._syncCursorKey;
    var more = true;
    for (var page = 0; page < 25 && more; page++) {
      await store._writes;
      if (await _keychain.read(key: mobileSessionKey) != token) {
        throw ApiError(api.messages.vocabSignIn);
      }
      final outgoing = <VocabCard>[];
      var bytes = 0;
      for (final key in store._dirty) {
        final card = store._cards[key]!;
        bytes += utf8.encode(jsonEncode(card.json)).length + 1;
        if (bytes > 400000 || outgoing.length == 200) break;
        outgoing.add(card);
      }
      final stats = store._dirtyStats
          .take(90)
          .map((day) => store._stats[day]!)
          .toList();
      final prefs = store._dirtyPrefs ? store._prefs : null;
      final response = await api.request(
        '/v1/vocab/sync',
        token: token,
        body: {
          'since': since,
          'since_key': ?sinceKey,
          'cards': outgoing.map((card) => card.json).toList(),
          'stats': stats,
          'prefs': ?prefs,
        },
      );
      final incoming = (response['cards'] as List)
          .cast<Json>()
          .map(VocabCard.fromJson)
          .toList();
      final remoteStats = (response['stats'] as List).cast<Json>();
      final remotePrefs = response['prefs'] as Json;
      final hasMore = response['has_more'] == true && incoming.isNotEmpty;
      final stamp = response['server_now'] as int;
      await store._change(() {
        final changedWhileSending = <String>{};
        for (final card in outgoing) {
          if (identical(store._cards[card.key], card)) {
            store._dirty.remove(card.key);
          } else {
            changedWhileSending.add(card.key);
          }
        }
        for (final stat in stats) {
          if (identical(store._stats[stat['day']], stat)) {
            store._dirtyStats.remove(stat['day']);
          }
        }
        if (identical(store._prefs, prefs)) store._dirtyPrefs = false;
        for (final card in incoming) {
          final local = store._cards[card.key];
          if (local == null) {
            store._cards[card.key] = card;
          } else if (changedWhileSending.contains(card.key)) {
            store._cards[card.key] = VocabCard.fromJson({
              ...local.json,
              'updated_at': math.max(local.updatedAt, card.updatedAt + 1),
            });
          } else {
            store._cards[card.key] = local.merge(card);
          }
        }
        for (final row in remoteStats) {
          final key = row['day'] as String;
          final current = store._stats[key];
          if (current == null) {
            store._stats[key] = row;
          } else {
            store._stats[key] = {
              'day': key,
              for (final field in [
                'reviewed',
                'correct',
                'new_learned',
                'updated_at',
              ])
                field: math.max(current[field] as int, row[field] as int),
            };
          }
        }
        if ((remotePrefs['updated_at'] as int) >
            (store._prefs['updated_at'] as int)) {
          store._prefs = remotePrefs;
          store._dirtyPrefs = false;
        }
        if (hasMore) {
          store._syncCursorAt = incoming.last.updatedAt;
          store._syncCursorKey = incoming.last.key;
        } else {
          store._syncCursorAt = null;
          store._syncCursorKey = null;
          store._lastSync = math.max(store._lastSync, stamp);
        }
      });
      since = store._syncCursorAt ?? math.max(0, store.lastSync - 1);
      sinceKey = store._syncCursorKey;
      more =
          hasMore ||
          store._dirty.isNotEmpty ||
          store._dirtyStats.isNotEmpty ||
          store._dirtyPrefs;
    }
    if (more) throw ApiError(api.messages.vocabSyncMore);
  }
}
