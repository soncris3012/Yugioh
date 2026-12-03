# Yu-Gi-Oh! · Duel Arena

Ứng dụng đấu bài Yu-Gi-Oh! nền Web (`https://yugioh-rouge.vercel.app/`), hỗ trợ chơi đơn với CPU, bộ dữ liệu 14.747 lá bài (481 bộ bài YgoMaster Structure & Solo Gate), dựng ảnh hologram 3D, tài khoản Cloud và **PvP Online** chạy trực tiếp qua Vercel Serverless `/api/pvp` + Supabase.

## Tính năng chính
- **Đấu với CPU & Deck Studio**: Hỗ trợ bộ bài Khởi đầu (40 lá), 481 bộ bài YgoMaster dựng sẵn hoặc bộ bài tự build (40–60 lá Main, Extra Deck tối đa 15 lá, tối đa 3 bản mỗi lá, xuất/nhập YDK).
- **Hiệu ứng chiến đấu 3D & Artwork Proxy**: Tải artwork tự host (977 ảnh build sẵn) kèm proxy đồng nguồn `/api/card-art` cho toàn bộ 14.747 lá trong [catalog-data.json](./catalog-data.json).
- **Tài khoản Duelist & Cloud Decks**: Đăng ký/Đăng nhập Email+Mật khẩu qua Supabase (`ygo_profiles`, `ygo_decks`, `ygo_matches`) với phân quyền RLS chặt chẽ.
- **PvP Online (Phòng riêng 6 ký tự & Ranked ELO)**: Xử lý luật bài phía server tại `/api/pvp` (hoặc máy chủ Node.js + Socket.IO tùy chọn tại `server/`), lọc trạng thái ẩn bài đối thủ (`sanitizeStateForPlayer`), hỗ trợ kết nối lại trận (F5 reconnect), đếm ngược lượt 60 giây và cập nhật BXH ELO.

## Kiến trúc & Thư mục
- `duel-core.js`, `duel-app.js`: Engine đấu bài và giao diện bàn đấu Web.
- `api/pvp.js`, `api/card-art.js`: Vercel Serverless Functions cho PvP Online và artwork proxy.
- `transports/`: Tầng giao tiếp thống nhất (`IGameTransport`) gồm `LocalBotAdapter`, `SupabasePvpAdapter` và `OnlineSocketAdapter`.
- `services/`: Kết nối Supabase Auth/Cloud (`supabase-client.js`) và cấu hình runtime (`config.js`).
- `supabase/`: Các migration schema `ygo_*` cô lập và tài liệu vận hành ([supabase/README.md](./supabase/README.md)).

## Phát triển & Kiểm thử
- Yêu cầu Node.js `>= 20`.
- Build bản production ra `dist/`: `npm run build`
- Chạy local kèm `/api/pvp` và `/api/card-art`: `npm run preview`
- Chạy toàn bộ test (engine, shared contracts, PvP server & serverless API, client/proxy):
  ```bash
  npm test
  ```

## Quy trình đóng góp
Mọi thay đổi vào `main` đi qua GitHub Actions CI ([.github/workflows/ci.yml](./.github/workflows/ci.yml)):
1. Mở Issue mô tả mục tiêu/bug.
2. Tạo nhánh riêng từ `main`, viết code + test và chạy `npm test`.
3. Mở Pull Request gắn `Closes #<số-issue>`, chờ CI pass, tự thực hiện Code Review trên diff rồi **Squash and merge**.

## Nguồn tham khảo
- Dữ liệu lá bài & preset: Project Ignis / BabelCDB, YgoMaster và YGOPRODeck API. Dự án fan-made phục vụ học tập & giải trí, không liên kết thương mại với Konami.
