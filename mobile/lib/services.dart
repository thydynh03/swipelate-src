import 'l10n/localization.dart';
import 'l10n/app_localizations_vi.dart';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:google_mlkit_language_id/google_mlkit_language_id.dart';
import 'package:google_mlkit_text_recognition/google_mlkit_text_recognition.dart';
import 'package:google_mlkit_translation/google_mlkit_translation.dart';
import 'package:http/http.dart' as http;

const bridge = MethodChannel('com.swipelate/mobile');
const maxTranslationChars = 5000;
const apiEndpoint = String.fromEnvironment(
  'SWIPELATE_API',
  defaultValue: 'https://quick-translate-stats.request-desk.workers.dev',
);

class ApiError implements Exception {
  const ApiError(this.message, [this.status]);
  final String message;
  final int? status;

  @override
  String toString() => message;
}

typedef Json = Map<String, dynamic>;

class Translation {
  const Translation(
    this.text,
    this.source,
    this.target, {
    this.offline = false,
  });
  factory Translation.fromJson(Json data) => Translation(
    data['text'] as String,
    data['source'] as String? ?? '',
    data['target'] as String,
  );
  final String text;
  final String source;
  final String target;
  final bool offline;
}

class SwipelateApi {
  SwipelateApi({http.Client? client}) : _client = client ?? http.Client();
  final http.Client _client;
  AppLocalizations messages = AppLocalizationsVi();

  Future<Json> request(String path, {Json? body, String? token}) async {
    final url = Uri.parse('$apiEndpoint$path');
    final headers = {
      'Content-Type': 'application/json',
      'Accept-Language': messages.localeName,
      if (token != null) 'Authorization': 'Bearer $token',
    };
    try {
      final response =
          await (body == null
                  ? _client.get(url, headers: headers)
                  : _client.post(url, headers: headers, body: jsonEncode(body)))
              .timeout(const Duration(seconds: 24));
      if (response.statusCode == 404 && path.startsWith('/v1/mobile/')) {
        throw ApiError(messages.serviceDisabled, 404);
      }
      // Classify status before decoding: proxies can return HTML or an empty body.
      if (response.statusCode == 429) {
        if (path == '/v1/mobile/translate') {
          try {
            final body = jsonDecode(utf8.decode(response.bodyBytes));
            if (body is Json &&
                (body['code'] == 'mobile_network_quota' ||
                    body['code'] == 'mobile_global_quota') &&
                body['error'] is String) {
              throw ApiError(body['error'] as String, 429);
            }
          } on FormatException {
            // Keep the generic message for empty and non-JSON responses.
          }
        }
        throw ApiError(messages.quotaExceeded, 429);
      }
      if (response.statusCode >= 500) {
        throw ApiError(messages.serverUnavailable, response.statusCode);
      }
      final decoded = jsonDecode(utf8.decode(response.bodyBytes)) as Json;
      if (response.statusCode >= 400) {
        throw ApiError(
          decoded['error'] as String? ?? messages.serviceUnavailable,
          response.statusCode,
        );
      }
      return decoded;
    } on ApiError {
      rethrow;
    } on Exception {
      throw ApiError(messages.networkError);
    }
  }

  Future<Map<String, String>> languages() async {
    final api = await request('/v1/mobile/languages');
    return {
      for (final language in api['languages'] as List)
        if (language['language'] is String && language['name'] is String)
          language['language'] as String: language['name'] as String,
    };
  }

  /// Worker checks MOBILE_POLISH before OPTIONS; this probe sends no text,
  /// credentials or OTP and does not invoke the polish provider.
  Future<bool> mobilePolishAvailable() async {
    try {
      final response = await _client
          .send(
            http.Request('OPTIONS', Uri.parse('$apiEndpoint/v1/mobile/polish')),
          )
          .timeout(const Duration(seconds: 8));
      await response.stream.drain<void>();
      if (response.statusCode == 404) return false;
      if (response.statusCode >= 200 && response.statusCode < 300) return true;
      throw ApiError(messages.polishCheckError);
    } on ApiError {
      rethrow;
    } on Exception {
      throw ApiError(messages.polishCheckError);
    }
  }

  Future<Json> checkGrammar(String text, String language) async {
    try {
      final response = await _client
          .post(
            Uri.https('api.languagetool.org', '/v2/check'),
            body: {
              'text': text,
              'language': switch (language) {
                'en' => 'en-US',
                'de' => 'de-DE',
                'pt' => 'pt-PT',
                _ => language,
              },
            },
          )
          .timeout(const Duration(seconds: 15));
      if (response.statusCode == 400) {
        throw ApiError(messages.grammarLanguageUnavailable, 400);
      }
      if (response.statusCode != 200) {
        throw ApiError(messages.grammarUnavailable);
      }
      final data = jsonDecode(utf8.decode(response.bodyBytes));
      if (data is! Json || data['matches'] is! List) {
        throw ApiError(messages.grammarUnavailable);
      }
      final matches =
          <({int start, int end, String replacement, String why})>[];
      for (final match in (data['matches'] as List).whereType<Json>()) {
        final offset = match['offset'];
        final length = match['length'];
        final replacements = match['replacements'];
        if (offset is! int ||
            length is! int ||
            offset < 0 ||
            length < 0 ||
            offset + length > text.length ||
            replacements is! List ||
            replacements.isEmpty) {
          continue;
        }
        final suggestion = replacements.first;
        if (suggestion is! Json || suggestion['value'] is! String) continue;
        final shortMessage = match['shortMessage'];
        final message = match['message'];
        matches.add((
          start: offset,
          end: offset + length,
          replacement: suggestion['value'] as String,
          why: shortMessage is String && shortMessage.isNotEmpty
              ? shortMessage
              : message is String
              ? message
              : '',
        ));
      }
      matches.sort((a, b) => a.start.compareTo(b.start));
      final result = StringBuffer();
      final changes = <Json>[];
      var cursor = 0;
      for (final match in matches) {
        if (match.start < cursor) continue;
        final original = text.substring(match.start, match.end);
        if (original == match.replacement) continue;
        result.write(text.substring(cursor, match.start));
        result.write(match.replacement);
        changes.add({
          'from': original,
          'to': match.replacement,
          'why': match.why,
        });
        cursor = match.end;
      }
      result.write(text.substring(cursor));
      return {'text': result.toString(), 'changes': changes};
    } on ApiError {
      rethrow;
    } on Exception {
      throw ApiError(messages.grammarUnavailable);
    }
  }

  Future<List<Translation>> translate(
    List<String> items, {
    String source = 'auto',
    String target = 'auto',
  }) async {
    try {
      final data = await request(
        '/v1/mobile/translate',
        body: {'items': items, 'source': source, 'target': target},
      );
      if (data['translations'] is! List) {
        throw ApiError(messages.invalidResponse, 502);
      }
      final results = (data['translations'] as List)
          .cast<Json>()
          .map(Translation.fromJson)
          .toList();
      if (results.length != items.length) {
        throw ApiError(messages.incompleteResponse);
      }
      return results;
    } on ApiError catch (error) {
      if (error.status != null &&
          error.status! < 500 &&
          error.status != 429 &&
          error.status != 404) {
        rethrow;
      }
      try {
        return await _offline(items, source, target);
      } on ApiError catch (offlineError) {
        if (error.status == 404) throw error;
        throw ApiError(
          '${error.message}\n${offlineError.message}',
          error.status,
        );
      } on Exception {
        throw error;
      }
    }
  }

  Future<List<Translation>> _offline(
    List<String> items,
    String source,
    String target,
  ) async {
    if (!await modelsReady()) {
      throw ApiError(messages.missingOfflinePack);
    }
    final identifier = LanguageIdentifier(confidenceThreshold: 0.4);
    final translators = <String, OnDeviceTranslator>{};
    try {
      final output = <Translation>[];
      for (final value in items) {
        final from = source == 'auto'
            ? await identifier.identifyLanguage(value)
            : source;
        final to = target == 'auto' ? (from == 'vi' ? 'en' : 'vi') : target;
        if (!{'en', 'vi'}.contains(from) || !{'en', 'vi'}.contains(to)) {
          throw ApiError(messages.unsupportedOffline);
        }
        final text = from == to
            ? value
            : await translators
                  .putIfAbsent(
                    from,
                    () => OnDeviceTranslator(
                      sourceLanguage: from == 'vi'
                          ? TranslateLanguage.vietnamese
                          : TranslateLanguage.english,
                      targetLanguage: to == 'vi'
                          ? TranslateLanguage.vietnamese
                          : TranslateLanguage.english,
                    ),
                  )
                  .translateText(value);
        output.add(Translation(text, from, to, offline: true));
      }
      return output;
    } finally {
      await identifier.close();
      for (final translator in translators.values) {
        await translator.close();
      }
    }
  }

  Future<bool> modelsReady() async {
    // English is built into ML Kit and cannot be downloaded or deleted.
    return OnDeviceTranslatorModelManager().isModelDownloaded('vi');
  }

  Future<void> downloadModels() async {
    final models = OnDeviceTranslatorModelManager();
    if (!await models.isModelDownloaded('vi') &&
        !await models.downloadModel('vi', isWifiRequired: false)) {
      throw ApiError(messages.packDownloadError);
    }
  }

  Future<void> deleteModels() async {
    if (!await OnDeviceTranslatorModelManager().deleteModel('vi')) {
      throw ApiError(messages.packDeleteError);
    }
  }
}

class TextRegion {
  const TextRegion(this.text, this.x, this.y, this.w, this.h);
  final String text;
  final double x, y, w, h;

  Json toJson(String translated) => {
    'text': translated,
    'x': x,
    'y': y,
    'w': w,
    'h': h,
  };
}

enum OcrScript {
  latin,
  chinese,
  japanese,
  korean;

  String label(AppLocalizations messages) => switch (this) {
    latin => messages.scriptLatin,
    chinese => messages.scriptChinese,
    japanese => messages.scriptJapanese,
    korean => messages.scriptKorean,
  };
}

Future<List<TextRegion>> recognize(
  String path,
  int width,
  int height,
  OcrScript script,
) async {
  final recognizer = TextRecognizer(
    script: TextRecognitionScript.values.byName(script.name),
  );
  try {
    final output = await recognizer.processImage(InputImage.fromFilePath(path));
    return [
      for (final block in output.blocks)
        if (block.text.trim().isNotEmpty)
          TextRegion(
            block.text,
            block.boundingBox.left / width,
            block.boundingBox.top / height,
            block.boundingBox.width / width,
            block.boundingBox.height / height,
          ),
    ];
  } finally {
    await recognizer.close();
  }
}

Future<File> tempImage(Uint8List bytes) async {
  final dir = await Directory.systemTemp.createTemp('swipelate_image_');
  return File('${dir.path}/image.png').writeAsBytes(bytes);
}

Map<String, String> localizedLanguages(AppLocalizations messages) => {
  'vi': messages.languageVietnamese,
  'en': messages.languageEnglish,
  'ja': messages.languageJapanese,
  'zh-CN': messages.languageChineseSimplified,
  'zh-TW': messages.languageChineseTraditional,
  'ko': messages.languageKorean,
  'fr': messages.languageFrench,
  'de': messages.languageGerman,
  'th': messages.languageThai,
  'es': messages.languageSpanish,
  'pt': messages.languagePortuguese,
  'it': messages.languageItalian,
  'ru': messages.languageRussian,
  'id': messages.languageIndonesian,
  'ms': messages.languageMalay,
  'hi': messages.languageHindi,
  'ar': messages.languageArabic,
  'tr': messages.languageTurkish,
  'nl': messages.languageDutch,
  'pl': messages.languagePolish,
  'uk': messages.languageUkrainian,
};

final fallbackLanguages = localizedLanguages(AppLocalizationsVi());
