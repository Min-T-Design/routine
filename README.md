# Daily Routine

Ứng dụng web (PWA) gồm thói quen, việc cần làm và ghi chú. Cài được lên màn hình chính iPhone và dùng được khi không có mạng.

## Cài lên iPhone
1. Mở địa chỉ GitHub Pages của kho này bằng **Safari**.
2. Bấm nút **Chia sẻ**, chọn **Thêm vào MH chính**.

## Lịch
Tab **Lịch** hiện sự kiện từ link iCal (.ics hoặc webcal://) của Google Calendar, lịch iCloud (iPhone/Mac) hoặc Outlook, cùng các công việc có hạn hay giờ nhắc. Chỉ đọc; app tải lại mỗi 15 phút khi mở tab. Thêm lịch trong tab Lịch → **Quản lý lịch**, app có hướng dẫn lấy link cho từng loại.

## Dữ liệu
- Dữ liệu chỉ lưu trên máy (localStorage, còn tập tin đính kèm lưu trong IndexedDB) và không gửi đi đâu.
- Vào **Cài đặt → Sao lưu dữ liệu** để xuất file `.json`. Muốn khôi phục thì vào **Khôi phục từ file sao lưu**.

## Cập nhật
Khi sửa `app.js` hoặc `index.html`, hãy tăng hằng số `C` trong `sw.js` để điện thoại tải bản mới.

## Máy chủ (thông báo nhắc giờ và đồng bộ)
Thư mục `server/` là một Cloudflare Worker (`routine-api`) dùng cơ sở dữ liệu D1 và có lịch chạy mỗi phút.
- `worker.js`: API đồng bộ, lưu đăng ký Web Push và gửi nhắc nhở (VAPID tự sinh, không cần secret). Đường `/ics?u=<link>` tải hộ file lịch iCal cho tab Lịch (trình duyệt không tự tải được vì CORS); không lưu link hay nội dung lịch.
- `schema.sql`: các bảng trong D1.
- `deploy.sh`: triển khai bằng Cloudflare REST API (`CF_ACCOUNT=<account id> CF_TOKEN=<token> ./server/deploy.sh`).

Mỗi người dùng được nhận diện bằng một mã đồng bộ ngẫu nhiên tạo trên máy. Máy chủ chỉ lưu giá trị băm SHA-256 của mã này.
