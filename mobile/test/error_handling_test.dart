import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/services.dart';
import 'package:swipelate_mobile/screens/translate_screen.dart';
import 'package:swipelate_mobile/theme/tokens.dart';

class NoPackApi extends SwipelateApi {
  NoPackApi(http.Client client) : super(client: client);
  @override
  Future<bool> modelsReady() async => false;
}

class DeniedCamera extends ImagePicker {
  @override
  Future<XFile?> pickImage({
    required ImageSource source,
    double? maxWidth,
    double? maxHeight,
    int? imageQuality,
    CameraDevice preferredCameraDevice = CameraDevice.rear,
    bool requestFullMetadata = true,
  }) async {
    if (source == ImageSource.camera) {
      throw PlatformException(code: 'camera_access_denied');
    }
    return null;
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('429 survives non-JSON response and missing offline pack', () async {
    final api = NoPackApi(
      MockClient((_) async => http.Response('<html>limited</html>', 429)),
    );
    await expectLater(
      api.translate(['hello']),
      throwsA(
        isA<ApiError>()
            .having((e) => e.status, 'status', 429)
            .having(
              (e) => e.message,
              'quota and recovery',
              allOf(
                contains('hạn mức trực tuyến'),
                contains('offline'),
                contains('Cài đặt'),
              ),
            ),
      ),
    );
  });
  test('translation quota preserves the specific server message', () async {
    final api = NoPackApi(
      MockClient(
        (_) async => http.Response(
          '{"code":"mobile_network_quota","error":"Your network has reached its daily limit."}',
          429,
        ),
      ),
    );
    await expectLater(
      api.translate(['hello']),
      throwsA(
        isA<ApiError>().having(
          (error) => error.message,
          'network quota message',
          startsWith('Your network has reached its daily limit.'),
        ),
      ),
    );
  });
  test('network cause survives missing offline pack', () async {
    final api = NoPackApi(
      MockClient((_) async => throw http.ClientException('disconnected')),
    );
    await expectLater(
      api.translate(['hello']),
      throwsA(
        isA<ApiError>().having(
          (e) => e.message,
          'recovery',
          allOf(contains('kết nối mạng'), contains('Cài đặt')),
        ),
      ),
    );
  });
  testWidgets('denied camera explains settings and gallery remains usable', (
    tester,
  ) async {
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(
      MaterialApp(
        theme: swipelateTheme(),
        home: Scaffold(
          body: TranslateView(
            api: NoPackApi(MockClient((_) async => http.Response('{}', 200))),
            languages: fallbackLanguages,
            shared: null,
            onReply: (_) {},
            preferences: await SharedPreferences.getInstance(),
            imagePicker: DeniedCamera(),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Chụp ảnh'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Chưa có quyền camera.'), findsOneWidget);
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Chọn ảnh'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Chưa có quyền camera.'), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
