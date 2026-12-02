# Hướng dẫn kết nối Supabase & Server PvP cho Yu-Gi-Oh! Duel Arena

## 1. Tạo Database Supabase (`profiles`, `decks`, `matches`)
1. Vào [Supabase Dashboard](https://supabase.com/dashboard), tạm dừng (Pause) 1 project cũ rồi tạo project mới (ví dụ `yugioh-duel-arena`).
2. Mở **SQL Editor** và chạy toàn bộ file [`202612020001_pvp_auth_schema.sql`](./migrations/202612020001_pvp_auth_schema.sql) (hoặc chạy `supabase db push` / nhờ AI chạy `apply_migration`).
3. Vào **Authentication → Providers → Email**: bật **Email** (nếu muốn test đăng nhập ngay không cần mở Gmail xác thực, tắt **Confirm email** khi test dev).
4. Lấy 3 thông số trong **Project Settings → API**:
   - `SUPABASE_URL`
   - `Publishable key` (`sb_publishable_...`) hoặc `anon` key (dán cho Frontend & Server)
   - `Secret / service_role key` (chỉ đặt ở Server Node.js PvP, tuyệt đối không đưa lên Frontend!)

## 2. Chạy Server PvP Realtime (`Node.js + Socket.IO`)
Chạy tại máy để test hoặc deploy lên Render / Railway / Fly.io:

```bash
export PORT=3001
export SUPABASE_URL="https://<your-ref>.supabase.co"
export SUPABASE_SERVICE_ROLE_KEY="<your-secret-key>"
export CORS_ORIGIN="http://localhost:4173,https://yugioh-rouge.vercel.app"
npm run server
```

> Ghi chú test cục bộ không cần Supabase: chỉ dùng biến môi trường `ALLOW_DEV_GUEST_AUTH=1` ở local dev/test; không bao giờ bật khi deploy production.

## 3. Kết nối Frontend với Supabase & Server PvP
- Trên Web (`https://yugioh-rouge.vercel.app/` hoặc `localhost`), bấm **Đăng nhập / Tài khoản → ⚙ Cấu hình Cloud & PvP** để nhập `Supabase URL`, `Publishable Key` và `PvP Server URL` (hoặc điền sẵn trong `public/runtime-config.json` / `runtime-config.json` trước khi `npm run build`).
