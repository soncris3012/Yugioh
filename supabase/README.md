# Hướng dẫn Supabase & PvP Online cho Yu-Gi-Oh! Duel Arena

## 1. Kiến trúc dữ liệu cô lập (`ygo_*` + Vercel `/api/pvp`)
Ứng dụng chạy **trực tiếp trên Vercel** qua `/api/pvp` (không cần server Render riêng) và dùng tiền tố `ygo_*` để an toàn khi dùng chung project Supabase với ứng dụng khác:
- **Public tables (có RLS + least-privilege grants)**:
  - `public.ygo_profiles`: hồ sơ Duelist, ELO, số trận thắng/thua.
  - `public.ygo_decks`: bộ bài lưu cloud của từng người chơi.
  - `public.ygo_matches`: lịch sử trận đấu & biến động ELO.
  - `public.ygo_room_signals`: tín hiệu Supabase Realtime đồng bộ lượt đấu.
- **Private authoritative tables**: `private.ygo_config`, `private.ygo_rooms`, `private.ygo_queue`, chỉ truy cập qua server RPC có xác thực (`ygo_rpc_room_read`, `ygo_rpc_room_write`, `ygo_rpc_queue_sync`).

## 2. Chạy Migration
1. Chạy lần lượt các migration trong `supabase/migrations/`:
   - `202612020002_ygo_isolated_schema.sql`
   - `202612020003_ygo_tighten_grants.sql`
2. Trong **Supabase Dashboard → Authentication → Providers → Email**:
   - Đảm bảo **Email** đang bật.
   - Nếu muốn người chơi tạo tài khoản và đấu PvP ngay không cần chờ xác nhận email (tránh giới hạn SMTP miễn phí 2 email/giờ), có thể tắt **Confirm email**.
3. Khai báo biến môi trường trên Vercel:
   - `SUPABASE_URL`
   - `SUPABASE_PUBLISHABLE_KEY`
   - `YGO_PVP_API_SECRET` (khớp với giá trị trong `private.ygo_config`)

## 3. Tùy chọn tăng cường RLS cho `private.ygo_*`
Schema `private` đã thu hồi toàn bộ quyền từ `anon`/`authenticated`. Nếu muốn loại bỏ cảnh báo `rls_enabled = false` từ Supabase Advisor, kiểm tra owner các hàm `SECURITY DEFINER` là `postgres` (`rolbypassrls = true`) rồi chạy:

```sql
alter table private.ygo_config enable row level security;
alter table private.ygo_rooms enable row level security;
alter table private.ygo_queue enable row level security;
```

## 4. Chạy local & chế độ Node.js + Socket.IO (tùy chọn)
- Chạy local kèm `/api/pvp` và `/api/card-art`: `npm run build && npm run preview`
- Chạy test tự động: `npm test`
- Nếu muốn chạy server Socket.IO riêng (Render/Railway): dùng `npm run server` và điền `PVP_SERVER_URL` trong `runtime-config.json`.
