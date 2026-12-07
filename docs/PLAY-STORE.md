# Phát hành Swipelate Android trên Google Play

Cập nhật 02/12/2026, giai đoạn E2 của [MOBILE-PLAN.md](MOBILE-PLAN.md). Đây là hướng dẫn để **chủ dự án tự thực hiện**. Chưa tạo tài khoản, khóa ký thật, tải AAB lên hay phát hành. Hai bước cấu hình/build đã hoàn tất ở `24a1d61`, `2754692`; AAB đã kiểm tra dùng chứng thư **Android Debug**, chỉ dành cho kiểm thử cục bộ.

## 1. Chốt cấu hình trước lần tải lên đầu tiên

| Mục | Giá trị trong repo |
| --- | --- |
| Tên ứng dụng | Swipelate |
| Application ID | `com.swipelate.swipelate_mobile` — giữ nguyên sau lần phát hành đầu |
| Phiên bản | `mobile/pubspec.yaml`: `0.1.0+1` → versionName `0.1.0`, versionCode `1` |
| Android | minSdk 24 (Android 7), compileSdk/targetSdk 36 (Android 16) |
| Release | R8 + resource shrinking; ký bằng `mobile/android/key.properties` nếu có |
| Icon | Logo Swipelate, legacy + adaptive; Play: `store/play/icon-512.png` |
| Server mặc định | `https://quick-translate-stats.request-desk.workers.dev` |
| Cấu hình server hiện trong repo | `MOBILE_API=on`, `MOBILE_POLISH=off`, provider `desktop-google`, ngân sách chung 20.000 ký tự/ngày UTC |

Google yêu cầu app điện thoại mới/bản cập nhật target API 36 từ 31/08/2026. minSdk là quyết định hỗ trợ thiết bị của app, không phải mức target Play yêu cầu. Kiểm tra lại [yêu cầu target API](https://support.google.com/googleplay/android-developer/answer/11926878) ngay trước khi gửi.

Mỗi AAB mới tải lên phải có versionCode lớn hơn bản trước (ví dụ `0.1.1+2` trong `mobile/pubspec.yaml`). Phiên bản desktop ở các file gốc độc lập với bản mobile. Không đổi applicationId chỉ để thử tải lại. Bản debug đã cài có chữ ký khác bản Play; dùng thiết bị thử riêng hoặc gỡ bản debug trước khi cài bản Play (mất dữ liệu cục bộ).

## 2. Chủ dự án tạo và giữ upload key

Chạy PowerShell, ngoài repo; thay đường dẫn nếu cần. Lệnh sẽ hỏi mật khẩu và thông tin chứng thư trực tiếp; không đặt mật khẩu trên dòng lệnh, không gửi cho AI. Nếu `keytool` chưa ở PATH, dùng `keytool.exe` trong thư mục `bin` của JDK mà `flutter doctor -v` hiển thị.

```powershell
$keyDirectory = Join-Path $env:USERPROFILE 'swipelate-keys'
New-Item -ItemType Directory -Force -Path $keyDirectory
keytool -genkeypair -v -keystore "$keyDirectory/upload-keystore.jks" -storetype JKS -keyalg RSA -keysize 2048 -validity 10000 -alias upload
```

Không chạy lệnh tạo nếu đường dẫn đó đã chứa khóa cần giữ. Sao lưu mã hóa keystore và mật khẩu ở hai nơi an toàn, giữ alias `upload`. Theo [hướng dẫn ký Android của Flutter](https://docs.flutter.dev/deployment/android), upload key dùng để gửi bundle; Play App Signing quản lý khóa ký APK được phân phối.

Từ thư mục repo:

```powershell
Copy-Item mobile/android/key.properties.example mobile/android/key.properties
```

Chủ dự án tự sửa bốn giá trị `storeFile`, `storePassword`, `keyAlias`, `keyPassword`. Dùng đường dẫn tuyệt đối với `/`, ví dụ `C:/Users/TEN_CUA_BAN/swipelate-keys/upload-keystore.jks`; đường dẫn tương đối tính từ `mobile/android/`. File là Java properties: ký tự đặc biệt như dấu `\` trong mật khẩu phải được escape đúng. File và keystore đã được gitignore; kiểm tra trước mọi commit:

```powershell
git check-ignore mobile/android/key.properties
git status --short
Set-Location mobile
flutter pub get
flutter analyze
flutter test
flutter build appbundle --release
keytool -printcert -jarfile build/app/outputs/bundle/release/app-release.aab
```

Đối chiếu SHA-256 của chứng thư bundle với `keytool -list -v -keystore <đường-dẫn-keystore> -alias upload` (nhập mật khẩu khi được hỏi). **Không tải lên nếu chứng thư là Android Debug.** Thiếu `key.properties` sẽ cố ý fallback sang debug để kiểm tra build; file có nhưng thiếu giá trị sẽ làm build thất bại.

AAB cần dùng: `mobile/build/app/outputs/bundle/release/app-release.aab`. Kiểm tra release thật trên thiết bị, đặc biệt OCR Latin/Trung/Nhật/Hàn, mất mạng và tải gói Anh–Việt. ELF đã kiểm tra alignment 16 KB; vẫn cần chạy thiết bị/emulator 16 KB và đọc báo cáo Play trước Production. Không dùng AAB của integration test làm bản phát hành.

## 3. Tạo ứng dụng trong Play Console

1. Chủ dự án tự đăng ký/đăng nhập [Play Console](https://play.google.com/console), chọn đúng loại tài khoản, thanh toán và hoàn thành xác minh danh tính/liên hệ/thiết bị nếu Console yêu cầu. Không dùng tài khoản thử do người khác tạo thay.
2. **Create app**: tên Swipelate, ngôn ngữ mặc định Vietnamese (`vi`), App, Free; package `com.swipelate.swipelate_mobile` khi được hỏi. Nhập email hỗ trợ do chủ dự án quản lý; chấp nhận điều khoản sau khi đọc.
3. **Store presence → Main store listing**: lấy title/short/full từ `store/play/vi/`, thêm English (`en-US`) từ `store/play/en-US/`; chọn ảnh đúng ngôn ngữ. Giới hạn lần lượt 30/80/4.000 ký tự. Chọn danh mục phù hợp như Tools; website `https://swipelate.com/`, hỗ trợ `https://swipelate.com/contact.html`.
4. Graphics: icon 512×512, ảnh điện thoại trong `store/play/screenshots/`. Chủ dự án còn cần chuẩn bị **feature graphic 1024×500** (JPEG hoặc PNG 24-bit không alpha) trước khi hoàn thành listing; không lấy ảnh màn hình kéo giãn. Không cần video để hoàn tất bộ này.
5. **App content**: điền Data safety bên dưới, privacy URL `https://swipelate.com/privacy.html`, Ads = No (không có SDK quảng cáo), App access = mọi tính năng hiện bật không cần đăng nhập; ghi rõ tab Trau chuốt tạm tắt. Chọn đối tượng tuổi theo sản phẩm thực tế; chưa có cơ sở khai ứng dụng dành cho trẻ em/Families. Hoàn thành bảng content rating, các khai báo khác mà Console yêu cầu; không tự nhận kiểm toán bảo mật độc lập.
6. Với release đầu, bật **Play App Signing**, chọn Google tạo app signing key; gửi bundle ký bằng upload key của chủ dự án. Lưu dấu vân tay upload certificate và app signing certificate để phân biệt.

Tham khảo [tạo ứng dụng](https://support.google.com/googleplay/android-developer/answer/9859152) và [quy cách tài sản](https://support.google.com/googleplay/android-developer/answer/9866151). Các file mô tả không quảng cáo desktop overlay, dịch mọi website hoặc Trau chuốt đang hoạt động trên mobile.

## 4. Internal → Closed → Production

1. **Test and release → Testing → Internal testing**: tạo release, tải AAB đã ký thật, nhập release notes, kiểm tra cảnh báo và rollout nội bộ. Thêm email/Google Group của người thử, tự gửi link opt-in. Internal là bước kiểm tra nhanh; không thay thế thời gian Closed.
2. Nhờ nhóm E1 thử chọn chữ ở app khác → Swipelate, chia sẻ văn bản/ảnh, camera → chọn vùng → dịch, đổi ngôn ngữ, lịch sử, mất mạng với/không có gói offline, lỗi hạn mức và cỡ chữ 200%. Ghi thiết bị/Android, bản build, phản hồi, lỗi và cách sửa; không thu thập nội dung riêng tư để làm mẫu.
3. Hoàn thành App content/listing, **Testing → Closed testing → Create/Manage track**; chọn quốc gia, thêm danh sách người thử, tạo release (có thể promote bundle Internal), gửi duyệt và phát hành track. Người thử phải vào link opt-in bằng đúng Google account rồi cài từ Play.
4. Tài khoản cá nhân tạo **sau 13/11/2023**: giữ ít nhất **12 người đã opt-in liên tục đủ 14 ngày** và vẫn opt-in khi xin quyền Production. Mời dư người để tránh thiếu khi có người rời. Theo dõi điều kiện trong Dashboard; đừng tính từ lúc tải AAB hay từ ngày thêm email. Yêu cầu không tự động áp dụng cho mọi tài khoản; theo trạng thái Console của chủ dự án.
5. Khi đủ điều kiện, **Dashboard → Apply for production access**: mô tả người thử, cách sử dụng, phản hồi, thay đổi đã thực hiện và lý do app sẵn sàng. Google có thể yêu cầu thử thêm; đủ ngày không tự phát hành.
6. Khi được cấp quyền, **Production → Create release**, chọn bundle đã kiểm chứng hoặc build versionCode mới, chọn quốc gia, đọc Pre-launch report/Android vitals và cảnh báo policy, nhập release notes, gửi duyệt. Chủ dự án tự quyết định thời điểm rollout; sau phát hành theo dõi crash, ANR, phản hồi và ngân sách dịch chung.

Nguồn: [điều kiện tài khoản cá nhân](https://support.google.com/googleplay/android-developer/answer/14151465), [cấu hình các track](https://support.google.com/googleplay/android-developer/answer/9845334). Bộ chuẩn bị trong repo chưa chứng minh đã hoàn thành E1, Closed testing hay quyền Production.

## 5. Dữ liệu thực tế của bản hiện tại

Đối chiếu `mobile/lib/services.dart`, `screens/{translate,quick_translate,reader,writing}_screen.dart`, `services/{translation_session,reader_cache}.dart`, mã Android, `server/src/{mobile,desktop-google,util,retention}.js` và `server/wrangler.toml`. Bảng này mô tả code/cấu hình trong repo, không xác nhận chính sách lưu trữ tại các nhà cung cấp hoặc cấu hình dashboard đang chạy.

| Luồng | Dữ liệu rời thiết bị và nơi nhận | Lưu trữ trong code |
| --- | --- | --- |
| Dịch gõ/dán, PROCESS_TEXT, share-in | HTTPS POST `/v1/mobile/translate`: `items` (văn bản), `source`, `target`; header ngôn ngữ giao diện. Worker chuyển chữ/ngôn ngữ tới Google (`clients5.google.com` hiện tại; Google Cloud Translation nếu đổi provider). Có debounce nên bản nháp có thể được gửi khi người dùng ngừng gõ. | Worker không ghi chữ/bản dịch vào D1 hoặc log trong handler. Máy giữ tối đa 20 mục lịch sử; người dùng có nút xóa lịch sử. |
| Chống lạm dụng/hạn mức | Cloudflare nhận IP; Worker dùng IPv4 hoặc tiền tố IPv6 /64, băm với muối đổi mỗi ngày. | D1 giữ ngày UTC, bucket băm, số ký tự và tổng chung. Cleanup xóa usage trước ngày hiện tại; muối cũ được dọn khi khởi tạo muối ngày mới. Đây là dữ liệu giả danh, không nên gọi là hoàn toàn vô danh. Không suy vị trí trong handler mobile. |
| Camera/thư viện/ảnh chia sẻ | Ảnh và vùng cắt được ML Kit OCR xử lý trên máy; chữ nhận ra được gửi khi dịch online. Không có upload ảnh tới Worker; metadata SDK là luồng riêng ở hàng ML Kit/Firebase bên dưới. | File tạm/cache cục bộ; gỡ app/xóa dữ liệu app để dọn toàn bộ. Không hứa mọi ảnh tạm được xóa tức thì. |
| Offline Anh–Việt | Tải model từ Google khi người dùng yêu cầu, sau đó nhận diện ngôn ngữ/dịch chạy trên máy. Online vẫn được thử trước; chưa có công tắc ép offline. | Model tiếng Việt tải về, có nút xóa; tiếng Anh tích hợp. Không có fallback Claude/DeepL trong app mobile hiện tại. |
| Đọc web | WebView kết nối website người dùng mở; khi bật dịch ở host được cho phép, đoạn chữ (kể cả OCR ảnh) đi qua API dịch. Không gửi URL trang trong JSON dịch. | Cache bản dịch và khóa băm cục bộ. Mặc định danh sách host build rỗng: mẫu tích hợp hoạt động, không hứa tự dịch mọi website. |
| Đọc thành tiếng/chia sẻ kết quả | Android TTS nhận chữ khi bấm nghe; engine TTS do máy/người dùng chọn có thể dùng mạng. Share sheet chuyển chữ tới app người dùng chọn. | Không ghi âm, không có luồng microphone. Không hứa TTS luôn offline. |
| ML Kit/Firebase SDK (Android) | Google nhận qua HTTPS thông tin thiết bị/app, định danh theo lần cài, hiệu năng, cấu hình, kích thước đầu vào/ra, sự kiện, lỗi và ngôn ngữ; Firebase Installations/Remote Config phục vụ định danh và cấu hình từ xa. | Không upload ảnh/chữ OCR hoặc nội dung dịch offline qua telemetry. Không có opt-out riêng trong UI; tắt thống kê desktop không tắt SDK mobile. Xóa dữ liệu cục bộ/gỡ app không xóa telemetry đã gửi; retention/xóa theo Google, không có công cụ xóa toàn bộ trong app. |

Mobile không gọi `/ping` thống kê desktop, không gửi tên máy hay ID cài đặt desktop. Không sao chép phần thống kê 30 ngày của desktop vào khai báo mobile. Kiểm tra cấu hình Cloudflare/Google thực tế về log và retention trước khi khẳng định dữ liệu chỉ tồn tại trong RAM.

## 6. Điền Data safety

Ở **App content → Data safety**, bản hiện tại phải trả lời **Yes** cho thu thập/chia sẻ dữ liệu. Mã hóa khi truyền: **Yes** với endpoint HTTPS mặc định và SDK; kiểm tra lại nếu đổi endpoint/build. Không chọn “không thu thập gì” chỉ vì OCR offline. Theo [hướng dẫn Data safety](https://support.google.com/googleplay/android-developer/answer/10787469), dữ liệu gửi ra ngoài thiết bị tính là thu thập, kể cả SDK; xử lý thuần cục bộ được loại trừ. Ngoại lệ service provider/ephemeral chỉ dùng khi có căn cứ về toàn bộ đường xử lý.

Các lựa chọn dưới đây là ánh xạ thận trọng từ code, cần chủ dự án đối chiếu điều khoản nhà cung cấp trước khi nộp:

| Loại trong Console | Collected / Shared | Required / Optional; mục đích | Ephemeral |
| --- | --- | --- | --- |
| App activity → Other user-generated content (chữ dịch, OCR được yêu cầu dịch) | Collected: Yes. Shared: Yes cho provider Google hiện tại nếu chưa chứng minh ngoại lệ áp dụng. | Required cho chức năng dịch online mặc định; App functionality. | Chọn No khi chưa xác minh retention ở Google/Cloudflare; code Worker không lưu chữ không đủ chứng minh toàn tuyến ephemeral. |
| Device or other IDs (bucket mạng, định danh SDK/Firebase installation) | Collected: Yes. Bucket chỉ ở Cloudflare/D1 với vai trò xử lý hộ; telemetry ML Kit theo công bố Google không chia sẻ tiếp. Chỉ khai Shared: No sau khi xác nhận vai trò nhà cung cấp. | Required; Fraud prevention, security and compliance cho bucket; Analytics/App functionality theo SDK. | No: bucket tồn tại trong ngày, SDK có retention riêng. |
| App activity → App interactions (lần dịch/số ký tự, sự kiện SDK) | Collected: Yes; đánh giá Shared như hàng SDK/bucket. | Required; App functionality, Fraud prevention cho quota; Analytics cho SDK. | No. |
| App info and performance → Diagnostics (lỗi/thiết bị/cấu hình SDK) và Other app performance data (độ trễ) | Collected: Yes; Shared theo điều khoản SDK, không suy ra Yes chỉ vì Google nhận dữ liệu. | Required khi SDK hoạt động; Analytics và App functionality. | No khi chưa có bằng chứng khác. |
| Photos and videos | No đối với ảnh OCR của app: ảnh chỉ trên máy. | Không chọn chỉ vì có nút camera. Chữ trích từ ảnh nằm ở hàng content. | Không áp dụng. |
| Location, Contacts, Audio, Files/documents | Không thấy app thu thập các loại này như một tính năng riêng; riêng mã quốc gia của Firebase Remote Config cần đánh giá theo hướng dẫn Location trong Console. | Handler mobile không suy vị trí từ IP; không dùng kết luận đó để bỏ qua metadata SDK. TTS không phải thu microphone. Cần kiểm tra lại khi thay SDK. | Đánh giá riêng metadata SDK; không mặc định ephemeral. |
| Email, User IDs, Purchase history | Không thu qua UI hiện tại khi `MOBILE_POLISH=off`. | Xem điều kiện bật tài khoản bên dưới; không dùng kết luận này cho bản bật Pro. | Không áp dụng hiện tại. |

ML Kit công bố thu thông tin thiết bị/app, định danh cài đặt, độ trễ, cấu hình, kích thước đầu vào/ra, sự kiện và lỗi; language ID/translation có thông tin ngôn ngữ. Dữ liệu SDK dùng chẩn đoán/phân tích, truyền HTTPS. Translation còn dùng Firebase Installations/Remote Config; đối chiếu định danh cài đặt và metadata cấu hình với dependency release thực tế. Nguồn: [ML Kit disclosure](https://developers.google.com/ml-kit/android-data-disclosure), [Firebase disclosure](https://firebase.google.com/docs/android/play-data-disclosure). Không khai Crash logs chỉ vì có mã lỗi SDK; chỉ thêm nếu dependency thực tế gửi crash log.

Đối chiếu ngày 06/12/2026: `mobile/pubspec.lock` khóa `google_mlkit_language_id` 0.13.1, `google_mlkit_text_recognition` 0.15.1 và `google_mlkit_translation` 0.13.1. File Gradle của các plugin này lần lượt khai `com.google.mlkit:language-id:17.0.6`, `com.google.mlkit:text-recognition:16.0.1` và `com.google.mlkit:translate:17.0.3`. `mobile/android/app/build.gradle.kts` còn đóng gói `text-recognition-chinese`, `text-recognition-japanese`, `text-recognition-korean` cùng phiên bản 16.0.1. Đây là dependency khai báo đã kiểm tra, không phải kết quả phân tích mạng hoặc dependency graph của một AAB mới.

Firebase Installations thu FID theo lần cài và thông tin user agent; Remote Config thu mã quốc gia, ngôn ngữ, múi giờ, phiên bản hệ điều hành/nền tảng, app ID/package và phiên bản SDK để chọn cấu hình, duy trì/cải thiện dịch vụ. Bổ sung các metadata này vào đánh giá Diagnostics/Device or other IDs; rà soát cách ánh xạ mã quốc gia vào Location theo hướng dẫn Console, không gọi đó là GPS hay chỉ dựa vào việc app không yêu cầu quyền vị trí. Không suy ra có Firebase Analytics/Crashlytics chỉ vì translation dùng Firebase. Trước mỗi lần phát hành, kiểm tra `:app:dependencies --configuration releaseRuntimeClasspath`, kể cả phiên bản Firebase bắc cầu, rồi đối chiếu lại bảng Data safety và [privacy công khai](https://swipelate.com/privacy.html#mobile); chưa xác nhận AAB phát hành mới trong lần sửa tài liệu này.

**Xóa dữ liệu:** người dùng xóa lịch sử trong app, xóa gói offline trong Cài đặt; Android Settings → Apps → Swipelate → Storage → Clear storage hoặc gỡ app để xóa cache/preferences. Quota có lịch dọn tự động. Chưa có cơ chế truy tìm/xóa toàn bộ telemetry Google từ app, nên không hứa xóa mọi dữ liệu server và không chọn Yes cho cơ chế yêu cầu xóa chỉ dựa trên nút xóa lịch sử. Chủ dự án cần thiết lập/quy định quy trình tại `https://swipelate.com/contact.html` trước khi khai hỗ trợ yêu cầu xóa dữ liệu server.

**Khi bật `MOBILE_POLISH`:** code có thể tạo tài khoản qua email OTP (`/auth/start`, `/auth/verify`), giữ token ở secure storage, đọc `/me`, gửi câu/ngôn ngữ/giọng văn kèm Bearer token tới `/v1/mobile/polish`; server chuyển tới Anthropic và lưu metadata tài khoản/hạn mức. Phải khai email/user ID, nội dung, metadata sử dụng và dữ liệu mua hàng nếu mở thanh toán; Resend nhận email để gửi OTP. Hiện chưa có đường xóa tài khoản trong UI. Trước khi bật cho bất kỳ track nào: thêm xóa tài khoản trong app và qua web theo [yêu cầu xóa tài khoản](https://support.google.com/googleplay/android-developer/answer/13327111), cập nhật privacy/Data safety/App access và kiểm tra chính sách Play Billing cho nút giá/nạp mã/Pro. Không bật cờ server âm thầm sau khi nộp khai báo bản không tài khoản.

## 7. Quyền và content rating

Manifest release đã merge ở E2.2 có:

| Quyền/thành phần | Lý do |
| --- | --- |
| `android.permission.INTERNET` | Dịch online, tải model, WebView. Quyền thường, không có hộp thoại runtime. |
| `android.permission.ACCESS_NETWORK_STATE` | Dependency kiểm tra mạng/tải model; quyền thường. |
| `com.swipelate.swipelate_mobile.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` | AndroidX bảo vệ receiver nội bộ bằng signature; không truy cập dữ liệu người dùng. |
| Camera/ảnh | Không khai `CAMERA`, `READ_MEDIA_IMAGES` hay storage rộng trong release hiện tại. `image_picker` mở ứng dụng camera hệ thống hoặc picker/URI người dùng chọn. Camera là thao tác tự chọn, không quay nền; nếu camera bị từ chối vẫn có chọn ảnh. |
| PROCESS_TEXT / SEND / FileProvider | Chỉ nhận chữ/ảnh người dùng chủ động chọn/chia sẻ; không đọc toàn màn hình. Không có AccessibilityService, overlay permission, notification, vị trí hay microphone. TTS query tìm engine đọc chữ, không ghi âm. |

Chạy lại kiểm tra merged release manifest nếu nâng dependency. Không giải trình quyền CAMERA như thể app đang yêu cầu quyền đó.

Content rating: chọn nhóm ứng dụng tiện ích phù hợp trong IARC, mô tả công cụ dịch chữ/ảnh, không có nội dung bạo lực/tình dục/cờ bạc được biên tập sẵn, không chat cộng đồng hoặc đăng công khai từ app. Tuy nhiên **Đọc web cho nhập URL HTTPS và xem Internet**: khai khả năng truy cập web không giới hạn khi bảng hỏi yêu cầu; allowlist chỉ giới hạn dịch tự động, không phải bộ lọc nội dung website. Chữ/ảnh do người dùng đưa vào có thể chứa nội dung nhạy cảm. Không tự điền “không có Internet/không bao giờ có nội dung người dùng” hoặc cam kết trước mức Everyone/3+. Kết quả tuổi do IARC/Console xác định; đối tượng hướng tới và content rating là hai khai báo riêng.

## 8. Việc còn phải làm trước khi gửi

- Privacy trong repo đã có luồng dịch mobile, quota và disclosure ML Kit/Firebase bằng VI/EN cùng tóm tắt mobile, gồm giới hạn opt-out/xóa. Trước khi nộp, chủ dự án cần xác nhận bản đang phục vụ tại URL công khai khớp bản release, rà soát TTS/quyền và điều kiện Pro; lần sửa #230 không deploy web.
- Xác minh điều khoản/retention của provider `desktop-google`; không tự coi endpoint không-key là Google Cloud Translation có hợp đồng xử lý dữ liệu. Chốt các hàng Shared/Ephemeral bằng bằng chứng vận hành, kiểm tra mọi bản còn phân phối.
- Bổ sung feature graphic, email hỗ trợ thật, quyết định tuổi/quốc gia; đọc bộ ảnh và mô tả để duyệt nội dung trước khi tự tải lên.
- Build lại bằng upload key thật, kiểm tra bản release qua Play Internal và thiết bị 16 KB; hoàn thành E1 và quy trình Closed nếu tài khoản thuộc diện yêu cầu.

Không có bước nào ở tài liệu này cho phép tự tạo tài khoản, nhập bí mật thay chủ dự án hoặc tải dữ liệu lên dịch vụ.
