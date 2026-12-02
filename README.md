# Mỗi ngày

Ứng dụng web (PWA) gồm thói quen, việc cần làm và ghi chú. Cài được lên màn hình chính iPhone và dùng được khi không có mạng.

## Cài lên iPhone
1. Mở địa chỉ GitHub Pages của kho này bằng **Safari**.
2. Bấm nút **Chia sẻ**, chọn **Thêm vào MH chính**.

## Dữ liệu
- Dữ liệu chỉ lưu trên máy (localStorage, còn tập tin đính kèm lưu trong IndexedDB) và không gửi đi đâu.
- Vào **Cài đặt → Sao lưu dữ liệu** để xuất file `.json`. Muốn khôi phục thì vào **Khôi phục từ file sao lưu**.

## Cập nhật
Khi sửa `app.js` hoặc `index.html`, hãy tăng hằng số `C` trong `sw.js` để điện thoại tải bản mới.
