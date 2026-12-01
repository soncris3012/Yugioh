# Duel Arena · Classic Duels

Web chơi một người với CPU, bộ bài khởi đầu 40 lá và kho Classic 235 lá Yu-Gi-Oh thật (231 quái thú thường, 4 phép). Ảnh được tải và phục vụ từ cùng hosting. Những bản ghi không có ảnh được loại khỏi bản build.

## Chơi

Mở trang → Đấu ngay. Chọn bài trên tay để triệu hồi, đặt úp hoặc kích hoạt phép. Chọn vật hiến tế trên sân trước khi triệu hồi quái cấp cao. Trong Battle Phase, chọn quái tấn công rồi chọn mục tiêu. End Phase yêu cầu bỏ xuống 6 lá. Người đi trước không rút/tấn công ở lượt 1; CPU là người đi sau, rút và tấn công từ lượt 2.

Deck Studio cho phép tạo/lưu bộ bài Classic 40–60 lá, tối đa 3 bản mỗi lá. Dùng deck đã lưu ở trang chủ để vào trận. Bộ bài lưu trong localStorage; có xuất YDK.

## Phạm vi

Engine tự viết hỗ trợ quái thú thường, ATK/DEF, đặt úp/lật, vật hiến tế, một lần triệu hồi thường, đổi thế, chiến đấu, mộ bài, rút bài, hết bài, LP, và 4 phép: Dian Keto the Cure Master, Ookazi, Fissure, Dark Hole. Đây là chế độ luyện tập cơ bản, chưa phải OCG/TCG đầy đủ: chưa có chain, trap, triệu hồi Extra Deck, hiệu ứng quái thú, banlist và PvP. Không dùng engine YgoMaster hoặc ocgcore.

## Build

Node 20+; `npm run build`. Metadata trong `cards-data.json` được trích từ Project Ignis BabelCDB. Build tải ảnh từ YGOPRODeck CDN, bỏ qua ID có ảnh 404 và yêu cầu ít nhất 200 lá có hình thật trước khi xuất `dist`. Lỗi mạng khác làm build thất bại.

`node --test duel-core.test.js` kiểm tra 14 tình huống: lượt đầu, người đi sau, hiến tế, đổi thế, ATK/DEF, mộ, LP, phép, bỏ bài và CPU.

## Nguồn

Dữ liệu: https://github.com/ProjectIgnis/BabelCDB . Ảnh: https://ygoprodeck.com/api-guide/ . Ảnh tải về hosting của dự án, không hotlink trong ván đấu. Tên, hình và thương hiệu Yu-Gi-Oh thuộc chủ sở hữu tương ứng. Dự án fan-made, không liên kết với Konami. YgoMaster được nghiên cứu làm tham khảo bố cục; không sao chép mã hay game client từ repo đó.
