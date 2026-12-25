"use client";

import { useState } from "react";
import { cSaveSettings } from "@/app/actions/cAdmin";
import { Alert, Button, Card, CardBody, CardHead, Checkbox, Input } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";
import type { CSettingDef } from "@/server/c/settings";

type Setting = CSettingDef & { value: number; defaultValue: number };

export function SettingsForm({ settings }: { settings: Setting[] }) {
  const { busy, error, notice, setNotice, run } = useServerAction();
  const [form, setForm] = useState<Record<string, string>>(Object.fromEntries(settings.map((s) => [s.key, String(s.value)])));
  const groups = [...new Set(settings.map((s) => s.group))];
  const changed = Object.fromEntries(settings.filter((s) => form[s.key] !== String(s.value)).map((s) => [s.key, form[s.key]]));

  return (
    <div className="stack">
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}
      {groups.map((g) => (
        <Card key={g}>
          <CardHead title={g} icon="settings" as="h2" />
          <CardBody>
            <div className="grid-2">
              {settings.filter((s) => s.group === g).map((s) => s.bool ? (
                <div key={s.key} className="stack-sm">
                  <Checkbox checked={form[s.key] === "1"} onChange={(e) => setForm({ ...form, [s.key]: e.target.checked ? "1" : "0" })}>{s.label}</Checkbox>
                  <p className="small muted">{s.description}</p>
                </div>
              ) : (
                <Input
                  key={s.key}
                  label={`${s.label} (${s.unit})`}
                  hint={`${s.description} Mặc định: ${s.defaultValue.toLocaleString("vi-VN")} ${s.unit}.`}
                  inputMode="numeric"
                  value={form[s.key]}
                  onChange={(e) => setForm({ ...form, [s.key]: e.target.value })}
                />
              ))}
            </div>
          </CardBody>
        </Card>
      ))}
      <div className="row-wrap">
        <Button icon="check" loading={busy} disabled={!Object.keys(changed).length} onClick={() => run(() => cSaveSettings(changed), () => setNotice("Đã lưu cài đặt. Áp dụng ngay."))}>Lưu cài đặt</Button>
        <Button variant="ghost" icon="refresh" onClick={() => setForm(Object.fromEntries(settings.map((s) => [s.key, String(s.defaultValue)])))}>Điền giá trị mặc định</Button>
      </div>
    </div>
  );
}
