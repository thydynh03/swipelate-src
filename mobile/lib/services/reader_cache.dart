import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

import '../services.dart';

class ImageAttempts {
  final failed = <String>{};
  Future<T?> run<T>(String key, Future<T> Function() action) async {
    if (failed.contains(key)) return null;
    try {
      return await action();
    } on Exception {
      failed.add(key);
      return null;
    }
  }

  void retry() => failed.clear();
}

class ReaderCache {
  ReaderCache(this._preferences) {
    final stored = _preferences.getString('reader_cache');
    if (stored != null) {
      try {
        _entries.addAll((jsonDecode(stored) as Json).cast<String, Json>());
      } on FormatException {
        _entries.clear();
      } on TypeError {
        _entries.clear();
      }
    }
  }

  final SharedPreferences _preferences;
  final _entries = <String, Json>{};

  Json? get(String key) => _entries[key];

  Future<void> putAll(Map<String, Json> values) async {
    _entries.addAll(values);
    while (_entries.length > 350) {
      _entries.remove(_entries.keys.first);
    }
    await _preferences.setString('reader_cache', jsonEncode(_entries));
  }
}
