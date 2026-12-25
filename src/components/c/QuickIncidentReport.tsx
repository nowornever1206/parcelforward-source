"use client";

import { useState } from "react";
import { cReportIncident } from "@/app/actions/c";
import { PhotoUpload } from "@/components/c/PhotoUpload";
import { Alert, Button, Card, CardBody, CardHead, Input, Select } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import { QUEUED_MESSAGE, queuedResult, sendOrQueueWithPhoto } from "@/lib/c/offlineQueue";

export type IncidentSubjectOption = { value: string; label: string };

// Reusable mandatory-photo Incident Report widget mounted on EVERY operational screen
// (Orders, Boxes, Handovers, Trips, Pickup, Partner Portal — Spec 3.B).
export function QuickIncidentReport({
  subjects,
  title = "Báo sự cố tại khâu này",
  compact = false,
}: {
  subjects: IncidentSubjectOption[];
  title?: string;
  compact?: boolean;
}) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [open, setOpen] = useState(!compact);
  const [subject, setSubject] = useState(subjects[0]?.value ?? "");
  const [type, setType] = useState("damaged");
  const [note, setNote] = useState("");
  const [mediaId, setMediaId] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);

  if (!subjects.length) return null;
  const activeSubject = subjects.some((s) => s.value === subject) ? subject : subjects[0].value;
  const url = `/api/c-media?owner=${encodeURIComponent(activeSubject)}&purpose=incident`;

  if (!open) {
    return (
      <div>
        <Button variant="outline" icon="alert" onClick={() => setOpen(true)}>
          {title}
        </Button>
      </div>
    );
  }

  return (
    <Card>
      <CardHead title={title} as="h2" />
      <CardBody>
        <div className="stack">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          {subjects.length > 1 ? (
            <Select
              label="Đối tượng gặp sự cố"
              value={activeSubject}
              onChange={(e) => { setSubject(e.target.value); setMediaId(""); setPhoto(null); }}
            >
              {subjects.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </Select>
          ) : null}
          <Select
            label="Loại sự cố"
            value={type}
            onChange={(e) => setType(e.target.value)}
          >
            <option value="damaged">Hư hỏng</option>
            <option value="missing">Thiếu hàng</option>
            <option value="wrong">Nhầm đơn / nhầm kiện</option>
            <option value="other">Khác</option>
          </Select>
          <Input
            label="Mô tả chi tiết sự cố"
            placeholder="Ghi rõ tình trạng rách, móp, thiếu hoặc nhầm..."
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <PhotoUpload
            key={activeSubject}
            url={url}
            label="Chụp ảnh thực tế (bắt buộc)"
            onUploaded={(id) => { setMediaId(id); setPhoto(null); }}
            onOffline={(f) => { setMediaId(""); setPhoto(f); }}
          />
          <div className="row-wrap">
            <Button
              variant="danger"
              icon="alert"
              loading={busy}
              disabled={(!mediaId && !photo) || !note.trim()}
              onClick={() =>
                run(
                  () => queuedResult(sendOrQueueWithPhoto(
                    { kind: "incident", subject: activeSubject, incidentType: type, note, ...(mediaId ? { mediaId } : {}) },
                    !mediaId && photo ? { file: photo, name: photo.name, url } : null,
                    (opId) => cReportIncident({ subject: activeSubject, type, note, mediaId }, opId, new Date().toISOString()),
                  )),
                  (d) => {
                    setNotice(d.queued ? QUEUED_MESSAGE : "Đã lập phiếu sự cố và khóa dấu vết người giữ hàng (PIC).");
                    setNote("");
                    setMediaId("");
                    setPhoto(null);
                  },
                )
              }
            >
              Gửi báo sự cố
            </Button>
            {compact ? (
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Đóng
              </Button>
            ) : null}
          </div>
        </div>
      </CardBody>
    </Card>
  );
}
