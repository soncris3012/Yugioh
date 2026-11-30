# Duel Arena · Classic Duels

Web chơi một người với CPU, bộ bài khởi đầu 40 lá từ 16 lá Yu-Gi-Oh thật. Ảnh và metadata tải ở build rồi phục vụ từ cùng hosting. Không còn lá tự chế trong chế độ Classic.

## Chơi

Mở trang → Đấu ngay. Chọn bài trên tay để triệu hồi, đặt úp hoặc kích hoạt phép. Chọn vật hiến tế trên sân trước khi triệu hồi quái cấp cao. Trong Battle Phase, chọn quái tấn công rồi chọn mục tiêu. End Phase yêu cầu bỏ xuống 6 lá. Người đi trước không rút/tấn công ở lượt 1; CPU là người đi sau, rút và tấn công từ lượt 2.

Deck Studio cho phép tạo/lưu bộ bài Classic 40–60 lá, tối đa 3 bản mỗi lá. Dùng deck đã lưu ở trang chủ để vào trận. Bộ bài lưu trong localStorage; có xuất YDK.

## Phạm vi

Engine tự viết hỗ trợ quái thú thường, ATK/DEF, đặt úp/lật, vật hiến tế, một lần triệu hồi thường, đổi thế, chiến đấu, mộ bài, rút bài, hết bài, LP, và 4 phép: Dian Keto the Cure Master, Ookazi, Fissure, Dark Hole. Đây là chế độ luyện tập cơ bản, chưa phải OCG/TCG đầy đủ: chưa có chain, trap, triệu hồi Extra Deck, hiệu ứng quái thú, banlist và PvP. Không dùng engine YgoMaster hoặc ocgcore.

## Build

Node 20+; `npm run build`. Build cần kết nối YGOPRODeck để lấy metadata và 16 ảnh. Nếu một nguồn không tải được, build thất bại thay vì phát hành trang thiếu ảnh. Vercel output `dist`.

`node --test duel-core.test.js` kiểm tra 13 tình huống: lượt đầu, người đi sau, hiến tế khi sân đầy, vật hiến tế trùng, đổi thế, ATK/DEF, mộ, LP, hiệu ứng phép, bỏ bài và CPU.

## Nguồn

Dữ liệu và ảnh: https://ygoprodeck.com/api-guide/ . Ảnh tải về hosting của dự án, không hotlink trong ván đấu. Tên, hình và thương hiệu Yu-Gi-Oh thuộc chủ sở hữu tương ứng. Dự án fan-made, không liên kết với Konami. YgoMaster được nghiên cứu làm tham khảo bố cục; không sao chép mã hay game client từ repo đó.
