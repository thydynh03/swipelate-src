import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:swipelate_mobile/app.dart';
import 'package:swipelate_mobile/screens/onboarding_screen.dart';
import 'mobile_ux_test.dart' show TestApi;

void main() {
  for (final skip in [true, false]) {
    testWidgets('onboarding skip=$skip persists across launch', (tester) async {
      SharedPreferences.setMockInitialValues({'ui_locale': 'vi'});
      final prefs = await SharedPreferences.getInstance();
      await tester.pumpWidget(SwipelateApp(preferences: prefs, api: TestApi()));
      await tester.pumpAndSettle();
      expect(find.text('Hiểu ngay, ở mọi nơi'), findsOneWidget);
      if (!skip) {
        await tester.tap(find.text('Tiếp tục'));
        await tester.pumpAndSettle();
        expect(find.text('Chọn chữ là dịch'), findsOneWidget);
        await tester.tap(find.text('Tiếp tục'));
        await tester.pumpAndSettle();
        expect(find.text('Sẵn sàng khi mất mạng'), findsOneWidget);
      }
      await tester.tap(find.text(skip ? 'Bỏ qua' : 'Bắt đầu'));
      await tester.pumpAndSettle();
      expect(prefs.getBool(onboardingCompletedKey), isTrue);
      expect(find.byType(NavigationBar), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      await tester.pumpWidget(SwipelateApp(preferences: prefs, api: TestApi()));
      await tester.pumpAndSettle();
      expect(find.byType(OnboardingScreen), findsNothing);
      expect(find.byType(NavigationBar), findsOneWidget);
    });
  }
}
