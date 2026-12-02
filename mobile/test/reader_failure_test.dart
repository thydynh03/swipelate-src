import 'package:flutter_test/flutter_test.dart';
import 'package:swipelate_mobile/services/reader_cache.dart';

void main() {
  test('failed images do not block others or retry until requested', () async {
    final attempts = ImageAttempts();
    var calls = 0;
    Future<String> fail() async {
      calls++;
      throw Exception('image');
    }

    expect(await attempts.run('bad', fail), isNull);
    expect(await attempts.run('next', () async => 'translated'), 'translated');
    for (var i = 0; i < 10; i++) {
      expect(await attempts.run('bad', fail), isNull);
    }
    expect(calls, 1);
    attempts.retry();
    expect(await attempts.run('bad', () async => 'recovered'), 'recovered');
    expect(attempts.failed, isEmpty);
  });
}
