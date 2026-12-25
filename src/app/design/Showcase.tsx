"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import { BarChart, Legend, LineChart } from "@/components/charts/Charts";
import {
  Alert, Badge, Button, Card, CardBody, CardHead, Checkbox, DataTable, EmptyState, Input, KeyValue, Modal, NumberStepper,
  Pagination, SearchField, Select, Skeleton, StatCard, Stepper, StatusBadge, Tabs, Textarea, Timeline, UploadArea,
} from "@/components/ui";
import type { Column } from "@/components/ui";
import { ORDER_LABELS } from "@/lib/status";

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="design-section">
      <h2>{title}</h2>
      <div className="stack-lg" style={{ marginTop: 14 }}>{children}</div>
    </section>
  );
}

type Row = { code: string; name: string; qty: number };
const ROWS: Row[] = [
  { code: "A-001", name: "Áo thun cotton", qty: 6 },
  { code: "A-002", name: "Cà phê rang xay", qty: 4 },
  { code: "A-003", name: "Bộ ấm trà gốm", qty: 1 },
];
const COLUMNS: Column<Row>[] = [
  { key: "code", header: "Mã", render: (r) => <span className="mono">{r.code}</span> },
  { key: "name", header: "Mặt hàng", render: (r) => r.name },
  { key: "qty", header: "Số lượng", align: "right", render: (r) => <span className="num">{r.qty}</span> },
];

const SWATCHES = [
  ["Chính", "--c-primary"], ["Chính nhạt", "--c-primary-soft"], ["Nền", "--c-bg"], ["Bề mặt", "--c-surface"],
  ["Viền", "--c-border"], ["Thành công", "--c-success"], ["Cảnh báo", "--c-warning"], ["Nguy hiểm", "--c-danger"],
];

// Illustrative values for the chart components only; this page is the component gallery.
const DEMO_LABELS = ["01/11", "04/11", "07/11", "10/11", "13/11", "16/11"];
const DEMO_THIS = [31, 34, 33, 36, 40, 37, 41, 45, 44, 47, 50, 49, 53, 56, 55, 59];
const DEMO_LAST = [28, 29, 30, 32, 31, 34, 35, 34, 37, 38, 37, 39, 41, 40, 43, 44];
const DEMO_BARS = [{ label: "Đã tạo", a: 42, b: 38 }, { label: "Đang xử lý", a: 61, b: 56 }, { label: "Chờ giá", a: 18, b: 21 }, { label: "Đã gửi", a: 98, b: 90 }];

export function Showcase() {
  const [modal, setModal] = useState(false);
  const [qty, setQty] = useState(2);
  const [choice, setChoice] = useState<string>("ok");
  const [page, setPage] = useState(1);

  return (
    <div className="stack-lg">
      <p className="muted" style={{ maxWidth: 720 }}>
        Mọi màn hình dùng chung các thành phần dưới đây. Màu trạng thái luôn đi kèm biểu tượng và chữ, không dựa vào màu một mình.
      </p>

      <Section id="colors" title="Màu">
        <div className="swatches">
          {SWATCHES.map(([name, v]) => (
            <div key={v} className="swatch">
              <span className="swatch-color" style={{ background: `var(${v})` }} />
              <span className="small strong">{name}</span>
              <span className="tiny muted mono">{v}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section id="buttons" title="Nút">
        <div className="row-wrap">
          <Button>Chính</Button>
          <Button variant="secondary">Phụ</Button>
          <Button variant="outline">Viền</Button>
          <Button variant="ghost">Chữ</Button>
          <Button variant="danger">Nguy hiểm</Button>
          <Button disabled>Vô hiệu</Button>
          <Button loading>Đang tải</Button>
          <Button icon="plus">Có biểu tượng</Button>
          <Button variant="outline" icon="camera" aria-label="Chụp ảnh" />
        </div>
        <div className="row-wrap">
          <Button size="sm">Nhỏ</Button>
          <Button>Vừa</Button>
          <Button size="lg">Lớn (kho, ≥ 52px)</Button>
        </div>
      </Section>

      <Section id="forms" title="Ô nhập liệu">
        <div className="grid-2">
          <Input label="Họ và tên" placeholder="Nguyễn Văn A" required />
          <Input label="Có lỗi" defaultValue="abc" error="Nhập số lớn hơn 0." />
          <Input label="Đơn vị gắn kèm" affix="kg" defaultValue="2.5" hint="Cân nặng ước tính" />
          <Input label="Vô hiệu" defaultValue="Không sửa được" disabled />
          <Select label="Nước nhận" defaultValue="">
            <option value="">Chọn nước</option>
            <option>Hoa Kỳ</option>
            <option>Nhật Bản</option>
          </Select>
          <SearchField label="Tìm kiếm" placeholder="Tìm mã đơn…" />
        </div>
        <Textarea label="Ghi chú" hint="Tối đa vài dòng." />
        <div className="row-wrap">
          <Checkbox defaultChecked>Tôi đồng ý điều khoản</Checkbox>
          <NumberStepper label="Số lượng" value={qty} onChange={setQty} min={0} max={10} />
          <NumberStepper label="Số lượng lớn" value={qty} onChange={setQty} min={0} max={10} large />
        </div>
        <div className="choice-group" role="group" aria-label="Kết quả kiểm">
          {[["ok", "Đúng", "is-ok"], ["missing", "Thiếu", "is-bad"], ["wrong", "Sai", "is-bad"], ["damaged", "Hỏng", "is-warn"]].map(([k, l, c]) => (
            <button key={k} type="button" className={`choice ${c}`} aria-pressed={choice === k} onClick={() => setChoice(k)}>{l}</button>
          ))}
        </div>
      </Section>

      <Section id="status" title="Trạng thái đơn">
        <div className="row-wrap">
          {ORDER_LABELS.map((l) => <StatusBadge key={l} label={l} />)}
        </div>
        <div className="row-wrap">
          <Badge>Mặc định</Badge>
          <Badge tone="success">Thành công</Badge>
          <Badge tone="warning">Cảnh báo</Badge>
          <Badge tone="danger">Lỗi</Badge>
          <Badge tone="info">Thông tin</Badge>
        </div>
      </Section>

      <Section id="alerts" title="Thông báo">
        <div className="stack">
          <Alert tone="success" title="Thành công">Đã ghi nhận đơn hàng.</Alert>
          <Alert tone="warning" title="Cảnh báo">Lệch số kiện so với khai báo.</Alert>
          <Alert tone="danger" title="Lỗi">Không thể lưu. Thử lại.</Alert>
          <Alert tone="info" title="Thông tin">Đơn của bạn đang trên đường.</Alert>
        </div>
      </Section>

      <Section id="cards" title="Thẻ và chỉ số">
        <div className="grid-4">
          <StatCard label="Tổng đơn" value="12.480" icon="package" trend={12.5} trendLabel="so với kỳ trước" />
          <StatCard label="Đã gửi đi" value="11.920" icon="plane" tone="success" trend={11.8} />
          <StatCard label="Đang xử lý" value="430" icon="clock" tone="warning" trend={8.7} />
          <StatCard label="Có vấn đề" value="130" icon="alert" tone="danger" trend={-2.1} />
        </div>
        <Card>
          <CardHead title="Tiêu đề thẻ" action={<Button size="sm" variant="outline">Hành động</Button>} />
          <CardBody>Nội dung thẻ.</CardBody>
        </Card>
      </Section>

      <Section id="navigation" title="Điều hướng">
        <Card pad>
          <Stepper steps={["Hàng & kiện", "Người gửi & nhận", "Xem lại & gửi"]} current={1} />
        </Card>
        <Tabs
          label="Ví dụ tab"
          items={[
            { id: "a", label: "Tổng quan", content: <p>Nội dung tab tổng quan.</p> },
            { id: "b", label: "Hàng & kiểm", content: <p>Nội dung tab hàng và kiểm.</p> },
            { id: "c", label: "Lịch sử", content: <p>Nội dung tab lịch sử.</p> },
          ]}
        />
        <Card pad>
          <Timeline
            items={[
              { title: "Đã tạo", time: "01/11/2026 10:00", state: "done" },
              { title: "Đã nhận tại kho", time: "02/11/2026 11:30", state: "done" },
              { title: "Đang kiểm & đóng gói", time: "03/11/2026 14:00", state: "current" },
              { title: "Đã gửi đi", state: "todo" },
            ]}
          />
        </Card>
      </Section>

      <Section id="table" title="Bảng dữ liệu">
        <Card>
          <DataTable caption="Ví dụ bảng" columns={COLUMNS} rows={ROWS} rowKey={(r) => r.code} mobileCard={(r) => (<><strong>{r.name}</strong><span className="small muted">{r.code} · SL {r.qty}</span></>)} />
          <Pagination page={page} pageCount={3} total={24} pageSize={8} onPage={setPage} />
        </Card>
        <KeyValue rows={[["Khách hàng", "Nguyễn Minh Anh"], ["Nước", "Hoa Kỳ"]]} />
      </Section>

      <Section id="upload" title="Tải lên và hộp thoại">
        <UploadArea title="Chọn hoặc kéo thả ảnh, video" hint="JPG, PNG, MP4. Giao diện minh họa, không gửi đi đâu." />
        <div className="row-wrap">
          <Button onClick={() => setModal(true)}>Mở hộp thoại xác nhận</Button>
        </div>
        <Modal open={modal} onClose={() => setModal(false)} title="Xác nhận thao tác" confirmLabel="Xác nhận" onConfirm={() => setModal(false)}>
          <p>Bạn có chắc muốn tiếp tục? Thao tác này được ghi vào nhật ký.</p>
        </Modal>
      </Section>

      <Section id="charts" title="Biểu đồ">
        <div className="grid-2">
          <Card>
            <CardHead title="Xu hướng" action={<Legend items={[{ name: "Kỳ này", color: "#00716f" }, { name: "Kỳ trước", color: "#ffc75c" }]} />} />
            <CardBody>
              <LineChart title="Xu hướng đơn hàng" xLabels={DEMO_LABELS} series={[{ name: "Kỳ này", color: "#00716f", values: DEMO_THIS }, { name: "Kỳ trước", color: "#ffc75c", values: DEMO_LAST }]} />
            </CardBody>
          </Card>
          <Card>
            <CardHead title="Theo trạng thái" action={<Legend items={[{ name: "Tháng này", color: "#00716f" }, { name: "Tháng trước", color: "#9eddd3" }]} />} />
            <CardBody>
              <BarChart title="Đơn theo trạng thái" groups={DEMO_BARS.map((b) => b.label)} series={[{ name: "Tháng này", color: "#00716f", values: DEMO_BARS.map((b) => b.a) }, { name: "Tháng trước", color: "#9eddd3", values: DEMO_BARS.map((b) => b.b) }]} />
            </CardBody>
          </Card>
        </div>
      </Section>

      <Section id="states" title="Trạng thái rỗng và đang tải">
        <div className="grid-2">
          <Card><EmptyState title="Chưa có đơn nào" action={<Button>Tạo đơn</Button>}>Tạo yêu cầu gửi hàng đầu tiên để bắt đầu.</EmptyState></Card>
          <Card pad>
            <div className="stack-sm"><Skeleton height={20} width="60%" /><Skeleton height={14} /><Skeleton height={14} width="80%" /><Skeleton height={80} /></div>
          </Card>
        </div>
      </Section>
    </div>
  );
}
