// Plan 09 R3: goods the customer must know about before sending. Draft list for a domestic road route;
// the business and its lawyer confirm the official list (Luật Bưu chính, Nghị định hướng dẫn) before use.

/** Never accepted. Shown to the customer in the declaration form. */
export const PROHIBITED_GOODS: string[] = [
  "Ma túy, chất gây nghiện, tiền chất",
  "Vũ khí, đạn dược, công cụ hỗ trợ, pháo",
  "Chất nổ, chất dễ cháy (xăng, dầu, gas, bình xịt áp suất)",
  "Chất độc, hóa chất ăn mòn, chất phóng xạ",
  "Tiền mặt, vàng bạc, giấy tờ có giá",
  "Động vật sống, xác động vật",
  "Hàng giả, hàng nhập lậu, văn hóa phẩm bị cấm",
];

export type SpecialGoodsKey = "battery" | "liquid" | "supplement" | "fragile" | "other";

/** Accepted with rules. The customer ticks what is in the parcels; staff see a flag on the order. */
export const SPECIAL_GOODS: { key: SpecialGoodsKey; label: string; rule: string }[] = [
  { key: "battery", label: "Pin, sạc dự phòng, thiết bị có pin lithium", rule: "Pin phải lắp trong máy hoặc bọc cực riêng từng viên, không phồng, không hỏng. Sạc dự phòng ghi rõ dung lượng. Nếu chặng có máy bay: pin lithium-ion sạc từ 30% trở xuống." },
  { key: "liquid", label: "Chất lỏng (nước, mỹ phẩm, dầu ăn…)", rule: "Chai lọ đóng kín, quấn màng, để đứng trong túi kín và có vật liệu thấm hút. Không gửi chất lỏng dễ cháy." },
  { key: "supplement", label: "Thực phẩm, thực phẩm chức năng, thuốc", rule: "Còn hạn, còn nguyên tem nhãn. Thuốc kê đơn và hàng cần giấy phép phải có chứng từ, đại lý có thể từ chối nếu thiếu." },
  { key: "fragile", label: "Hàng dễ vỡ (thủy tinh, gốm, màn hình)", rule: "Chèn xốp hoặc bóng khí đủ dày. Đại lý chỉ nhận trách nhiệm hư vỡ khi đóng gói đạt yêu cầu." },
  { key: "other", label: "Hàng khác cần lưu ý", rule: "Ghi rõ trong phần ghi chú để nhân viên kiểm tra." },
];

export const SPECIAL_KEYS = SPECIAL_GOODS.map((g) => g.key);
export const specialLabel = (k: string) => SPECIAL_GOODS.find((g) => g.key === k)?.label ?? k;
