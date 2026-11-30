# Duel Arena · Yugioh

Bản game đấu AI một người chơi trên trình duyệt, giao diện tiếng Việt. Chạy `npm run build` để tạo `dist/`, hoặc `python3 -m http.server 8080` tại thư mục gốc để chơi tại `http://localhost:8080`.

## Luật đã triển khai

8000 LP; bộ bài 40 lá; 5 ô quái thú; rút 5 lá đầu trận; người đi trước không rút bài và không có Battle Phase ở lượt đầu; triệu hồi thường một lần mỗi lượt; vật hiến tế 1 lá cho cấp 5–6 và 2 lá cho cấp 7 trở lên; Main/Battle Phase; mỗi quái thú tấn công một lần mỗi lượt; tấn công trực tiếp khi sân đối thủ trống; tính chênh lệch ATK và LP; bốn loại phép đơn giản; AI tự chọn phép, triệu hồi và tấn công; thắng/thua khi LP về 0 hoặc hết bài lúc rút.

Đây là bản luật rút gọn với lá bài và hình minh họa tự tạo, không sử dụng engine OCG/TCG, card art chính thức, PvP, chain, trap, extra deck hay hiệu ứng của hàng nghìn lá bài. Các repo được nêu trong yêu cầu là tài liệu tham khảo kiến trúc, không sao chép mã nguồn hoặc tài sản từ đó. Muốn đấu chuẩn OCG/TCG cần tích hợp ocgcore và script lá bài; PvP cần một backend WebSocket chạy liên tục ngoài Vercel Functions.

## Triển khai

Import repo vào Vercel, Framework Preset: Other, Build Command: `npm run build`, Output Directory: `dist`. File `vercel.json` đã định cấu hình các giá trị này.

## Kiểm tra

`npm test` chạy các ca về vật hiến tế, một lần triệu hồi, tấn công và phép thuật.

## Kho dữ liệu bài thật

Nút “Kho bài thật” tải metadata từ YGOPRODeck API khi được mở, cho phép tìm theo tên hoặc passcode, đọc loại bài, ATK/DEF và văn bản hiệu ứng. Cần kết nối mạng. Dữ liệu tra cứu chưa tham gia trận đấu và không tự động biến bản demo thành game chuẩn luật. Ảnh cần tự lưu và phục vụ từ hosting của dự án theo chính sách API; không hotlink ảnh liên tục.
