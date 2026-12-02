import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/theme/tokens.dart';
import 'package:swipelate_mobile/widgets/photo_sheet.dart';
import 'package:swipelate_mobile/widgets/translation_result.dart';

void main() {
  testWidgets('crop pixels, translate in sheet, reselect and retry', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(500, 1300);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    late File file;
    await tester.runAsync(() async {
      final recorder = ui.PictureRecorder();
      Canvas(recorder).drawColor(Colors.white, BlendMode.src);
      final picture = recorder.endRecording();
      final image = await picture.toImage(400, 200);
      final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
      file = await tempImage(bytes!.buffer.asUint8List());
      image.dispose();
      picture.dispose();
    });
    addTearDown(() => file.parent.delete(recursive: true));
    final sizes = <Size>[];
    var fail = false;
    final api = SwipelateApi(
      client: MockClient((request) async {
        expect((jsonDecode(request.body) as Json)['items'], ['Selected text']);
        return fail
            ? http.Response('{"error":"Try again"}', 400)
            : http.Response(
                jsonEncode({
                  'translations': [
                    {
                      'text': 'Translated region',
                      'source': 'en',
                      'target': 'vi',
                    },
                  ],
                }),
                200,
              );
      }),
    );
    await tester.runAsync(() async {
      await tester.pumpWidget(
        MaterialApp(
          theme: swipelateTheme(),
          home: Scaffold(
            body: PhotoSheet(
              path: file.path,
              api: api,
              recognizer: (path, w, h, script) async {
                final codec = await ui.instantiateImageCodec(
                  await File(path).readAsBytes(),
                );
                final frame = await codec.getNextFrame();
                expect(frame.image.width, w);
                expect(frame.image.height, h);
                sizes.add(Size(w.toDouble(), h.toDouble()));
                frame.image.dispose();
                codec.dispose();
                return [const TextRegion('Selected text', .1, .1, .7, .7)];
              },
            ),
          ),
        ),
      );
      // Drain real image decoding and file IO outside the fake test clock.
      for (var i = 0; i < 100 && sizes.isEmpty; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }
      await Future<void>.delayed(const Duration(milliseconds: 100));
    });
    await tester.pumpAndSettle();
    expect(sizes.single, const Size(400, 200));
    final crop = find.byKey(const ValueKey('photo-crop'));
    final rect = tester.getRect(crop);
    final gesture = await tester.startGesture(
      rect.topLeft + const Offset(30, 20),
    );
    await gesture.moveBy(const Offset(30, 20));
    await gesture.moveBy(const Offset(120, 50));
    await gesture.up();
    await tester.pump();
    expect(find.text('Selected text'), findsNothing);
    await tester.runAsync(() async {
      await tester.tap(find.text('Đọc vùng đã chọn'));
      for (var i = 0; i < 100 && sizes.length < 2; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
      }
      await Future<void>.delayed(const Duration(milliseconds: 100));
    });
    await tester.pumpAndSettle();
    expect(sizes.last.width, lessThan(400));
    expect(sizes.last.height, lessThan(200));
    await tester.tap(find.text('Dịch chữ đã chọn'));
    await tester.pumpAndSettle();
    expect(find.byType(TranslationResult), findsOneWidget);
    expect(find.text('Translated region'), findsOneWidget);
    await tester.ensureVisible(find.text('Chọn lại vùng'));
    await tester.tap(find.text('Chọn lại vùng'));
    await tester.pumpAndSettle();
    expect(find.byType(TranslationResult), findsNothing);
    await tester.tap(find.text('Vùng chữ 1'));
    await tester.pumpAndSettle();
    fail = true;
    await tester.tap(find.text('Dịch chữ đã chọn'));
    await tester.pumpAndSettle();
    expect(find.text('Try again'), findsOneWidget);
    expect(find.text('Selected text'), findsOneWidget);
    fail = false;
    await tester.tap(find.text('Dịch chữ đã chọn'));
    await tester.pumpAndSettle();
    expect(find.byType(TranslationResult), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
