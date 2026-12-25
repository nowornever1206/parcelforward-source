"use client";

import { useState } from "react";
import { saveSettingsAction } from "@/app/actions/admin";
import { Alert, Button, Card, CardBody, CardHead, Input, Textarea } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import type { IconName } from "@/components/icons/Icon";

type Field = { key: string; label: string; hint?: string; affix?: string; long?: boolean };

const GROUPS: { title: string; icon: IconName; note?: string; fields: Field[] }[] = [
  {
    title: "Thông tin kho (khách thấy sau khi tạo đơn)",
    icon: "warehouse",
    fields: [
      { key: "warehouse_address", label: "Địa chỉ kho nhận hàng", long: true },
      { key: "warehouse_instructions_vi", label: "Hướng dẫn gửi hàng (tiếng Việt)", long: true },
      { key: "warehouse_instructions_en", label: "Hướng dẫn gửi hàng (tiếng Anh)", long: true },
    ],
  },
  {
    title: "Thanh toán & liên hệ (khách thấy khi tra cứu)",
    icon: "credit-card",
    fields: [
      { key: "payment_instructions_vi", label: "Hướng dẫn thanh toán (tiếng Việt)", long: true, hint: "Số tài khoản, nội dung chuyển khoản." },
      { key: "payment_instructions_en", label: "Hướng dẫn thanh toán (tiếng Anh)", long: true },
      { key: "contact_phone", label: "Số điện thoại liên hệ" },
      { key: "contact_email", label: "Email liên hệ" },
    ],
  },
  {
    title: "Bằng chứng ảnh / video",
    icon: "camera",
    fields: [
      { key: "min_receive_photos", label: "Số ảnh tối thiểu khi nhận hàng", hint: "0 = không bắt buộc." },
      { key: "min_pack_videos", label: "Số video đóng gói tối thiểu mỗi đơn", hint: "Ít nhất 1." },
      { key: "max_upload_mb", label: "Dung lượng tối đa mỗi tệp", affix: "MB" },
      { key: "max_video_seconds", label: "Độ dài tối đa khi quay trên app", affix: "giây" },
    ],
  },
  {
    title: "Bảo mật & nhắc việc",
    icon: "shield",
    fields: [
      { key: "lookup_max_failures", label: "Số lần tra cứu sai trước khi tạm khóa" },
      { key: "lookup_lock_minutes", label: "Thời gian tạm khóa tra cứu", affix: "phút" },
      { key: "session_hours", label: "Thời gian giữ đăng nhập nhân viên", affix: "giờ" },
      { key: "attention_awaiting_hours", label: "Nhắc khi khách chưa xác nhận giá sau", affix: "giờ" },
      { key: "attention_received_hours", label: "Nhắc khi đã nhận mà chưa kiểm sau", affix: "giờ" },
    ],
  },
];

export function SettingsForm({ initial }: { initial: Record<string, string> }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [values, setValues] = useState(initial);
  const changed = Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== initial[k]));

  return (
    <div className="stack-lg">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {GROUPS.map((g) => (
        <Card key={g.title}>
          <CardHead title={g.title} icon={g.icon} as="h2" />
          <CardBody>
            <div className="grid-2">
              {g.fields.map((f) =>
                f.long ? (
                  <Textarea key={f.key} label={f.label} hint={f.hint} value={values[f.key] ?? ""} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                ) : (
                  <Input key={f.key} label={f.label} hint={f.hint} affix={f.affix} value={values[f.key] ?? ""} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                ),
              )}
            </div>
          </CardBody>
        </Card>
      ))}
      <div className="row-wrap">
        <Button size="lg" icon="check" loading={busy} disabled={Object.keys(changed).length === 0} onClick={() => run(() => saveSettingsAction(changed), () => setNotice("Đã lưu cài đặt."))}>
          Lưu thay đổi
        </Button>
      </div>
    </div>
  );
}
