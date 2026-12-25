import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../services.dart';

class RecentTranslation {
  const RecentTranslation(this.input, this.result);
  final String input;
  final Translation result;
  Json toJson() => {
    'input': input,
    'text': result.text,
    'source': result.source,
    'target': result.target,
    'offline': result.offline,
  };
}

/// Shared by the app and the transparent Android activity. No network logging.
class TranslationSession extends ChangeNotifier {
  TranslationSession(this.api, this.preferences) {
    _readHistory();
  }
  final SwipelateApi api;
  final SharedPreferences preferences;
  String input = '', source = 'auto', target = 'auto';
  Translation? result;
  String? error;
  bool busy = false, _disposed = false;
  int _generation = 0;
  Timer? _debounce;
  List<RecentTranslation> history = [];

  /// Last text saved by this session. Typing on from it replaces the entry, so
  /// pauses mid-sentence do not fill the history with fragments.
  String? _lastSaved;
  List<String> get recentLanguages =>
      preferences.getStringList('recent_languages') ?? [];

  void _readHistory() {
    history = [];
    for (final raw
        in preferences.getStringList('translation_history') ?? <String>[]) {
      try {
        final data = jsonDecode(raw) as Json;
        history.add(
          RecentTranslation(
            data['input'] as String,
            Translation(
              data['text'] as String,
              data['source'] as String,
              data['target'] as String,
              offline: data['offline'] == true,
            ),
          ),
        );
      } on Object {
        /* Ignore a corrupt local entry. */
      }
    }
  }

  Future<void> reloadHistory() async {
    await preferences.reload();
    if (_disposed) return;
    _readHistory();
    notifyListeners();
  }

  void edit(String value, {bool composing = false}) {
    input = value;
    _generation++;
    _debounce?.cancel();
    busy = false;
    result = null;
    error = input.runes.length > maxTranslationChars
        ? api.messages.translationTooLong
        : null;
    notifyListeners();
    if (!composing && input.trim().isNotEmpty && error == null) {
      _debounce = Timer(const Duration(milliseconds: 450), translate);
    }
  }

  void language({String? from, String? to}) {
    source = from ?? source;
    target = to ?? target;
    unawaited(_rememberLanguages([?from, ?to]));
    edit(input);
  }

  Future<void> _rememberLanguages(List<String> codes) async {
    await preferences.setStringList(
      'recent_languages',
      {
        ...codes.where((s) => s != 'auto' && s.isNotEmpty),
        ...recentLanguages,
      }.take(6).toList(),
    );
  }

  bool get canSwap =>
      (result?.source ?? source) != 'auto' &&
      (result?.source ?? source).isNotEmpty &&
      (result?.target ?? target) != 'auto';

  void swap() {
    if (!canSwap) return;
    final from = result?.source ?? source, to = result?.target ?? target;
    final text = result?.text ?? input;
    source = to;
    target = from;
    unawaited(_rememberLanguages([to, from]));
    edit(text);
    unawaited(translate());
  }

  void restore(RecentTranslation entry) {
    _debounce?.cancel();
    _generation++;
    input = entry.input;
    _lastSaved = null;
    source = entry.result.source;
    target = entry.result.target;
    result = entry.result;
    error = null;
    busy = false;
    notifyListeners();
  }

  Future<void> clearHistory() async {
    await preferences.remove('translation_history');
    if (_disposed) return;
    history = [];
    notifyListeners();
  }

  Future<void> translate() async {
    _debounce?.cancel();
    final text = input.trim();
    if (text.isEmpty || text.runes.length > maxTranslationChars) return;
    final generation = ++_generation;
    busy = true;
    error = null;
    notifyListeners();
    try {
      final output = await api.translate(
        [text],
        source: source,
        target: target,
      );
      if (_disposed || generation != _generation) return;
      result = output.single;
      // Reload first: the compact activity has its own Flutter engine/cache.
      await preferences.reload();
      if (_disposed || generation != _generation) return;
      _readHistory();
      final entry = RecentTranslation(text, result!);
      final draft = _lastSaved;
      final continues = draft != null && text.startsWith(draft);
      _lastSaved = text;
      history = [
        entry,
        ...history.where(
          (e) =>
              !(continues && e.input == draft) &&
              !(e.input == text &&
                  e.result.source == entry.result.source &&
                  e.result.target == entry.result.target),
        ),
      ].take(20).toList();
      await preferences.setStringList(
        'translation_history',
        history.map((e) => jsonEncode(e.toJson())).toList(),
      );
      await _rememberLanguages([entry.result.source, entry.result.target]);
    } on ApiError catch (e) {
      if (!_disposed && generation == _generation) error = e.message;
    } on Exception {
      if (!_disposed && generation == _generation) {
        error = api.messages.translationError;
      }
    } finally {
      if (!_disposed && generation == _generation) {
        busy = false;
        notifyListeners();
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _generation++;
    _debounce?.cancel();
    super.dispose();
  }
}
