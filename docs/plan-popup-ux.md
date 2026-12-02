# Plan: popup dịch giữ định dạng

## Yêu cầu
1. Bản dịch giữ xuống dòng, dòng trống, gạch đầu dòng như bản gốc.
2. Chữ đậm (và nghiêng, gạch chân nếu đọc được) ở bản gốc thì phần tương ứng ở bản dịch cũng vậy. Ứng dụng không cho đọc định dạng thì hiện chữ thường, không đoán.
3. Bản gốc dài: hiện khoảng 3 dòng rồi "... xem thêm" / "thu gọn". Bản dịch luôn hiện đủ (cuộn trong popup), cùng font với bản gốc.
4. Không hiện vật thể không dịch được: U+FFFC (ô "OBJ"), ký tự thay thế, điều khiển, zero-width vô nghĩa. Giữ ZWJ/VS16 của emoji và ZWNJ/ZWJ của chữ viết cần nó. Vùng chọn chỉ có vật thể: không hiện icon.
5. Dịch từ theo ngữ cảnh: từ gốc trong câu và từ tương ứng trong câu dịch đều được gạch chân. Không xác định chắc thì không gạch ở câu dịch.

## Hợp đồng Rust -> React (trường tùy chọn, camelCase không đổi tên)
- Translation.rich?: { source: Run[], result: Run[] }; Run = { text, bold, italic, underline }. Nối text của Run phải bằng đúng source / result.text; lệch thì Rust bỏ rich.
- Translation.context (Rust `Context`, TypeScript `TranslationContext`).highlight?: string | null: đoạn con đúng nguyên văn của context.translation.
- Văn bản thuần vẫn là nguồn cho copy, lưu từ, lịch sử, đọc.

## Không làm
Không gửi HTML thô lên máy chủ dịch, không chèn HTML thô vào React, không thêm lần Ctrl+C trước khi người dùng bấm icon.
