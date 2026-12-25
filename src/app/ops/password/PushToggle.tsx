"use client";

import { useEffect, useState } from "react";
import { cPushStatus, cPushSubscribe, cPushUnsubscribe } from "@/app/actions/push";
import { Alert, Button, Card, CardBody, CardHead } from "@/components/ui";
import { useServerAction } from "@/components/useServerAction";

type State = "loading" | "unsupported" | "off" | "on";

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

// Unit 07: Web Push on/off for this device only. In-app notifications stay the main channel.
export function PushToggle({ publicKey }: { publicKey: string }) {
  const { busy, error, setError, notice, setNotice, run } = useServerAction();
  const [state, setState] = useState<State>("loading");

  useEffect(() => {
    const check = async (): Promise<State> => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
      const sub = await currentSubscription();
      if (!sub) return "off";
      const r = await cPushStatus(sub.endpoint);
      return r.ok && r.data ? "on" : "off";
    };
    void check().then(setState, () => setState("unsupported"));
  }, []);

  async function turnOn() {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") {
      setError("Trình duyệt đang chặn thông báo. Mở cài đặt trang web của trình duyệt, cho phép Thông báo rồi thử lại.");
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey }));
    await run(() => cPushSubscribe(sub.toJSON()), () => { setState("on"); setNotice("Đã bật thông báo đẩy trên máy này."); }, false);
  }

  async function turnOff() {
    const sub = await currentSubscription();
    if (!sub) return setState("off");
    await run(() => cPushUnsubscribe(sub.endpoint), () => { setState("off"); setNotice("Đã tắt thông báo đẩy trên máy này."); }, false);
    await sub.unsubscribe().catch(() => false);
  }

  return (
    <Card>
      <CardHead title="Thông báo đẩy" icon="bell" as="h2" />
      <CardBody>
        <div className="stack" data-testid="push-toggle">
          {error ? <Alert tone="danger">{error}</Alert> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <p className="small">Báo đơn bị chặn, quá hạn, chờ lấy, trên máy này.</p>
          {state === "unsupported" ? (
            <p className="small muted">Máy này chưa hỗ trợ. iPhone: Chia sẻ → Thêm vào MH chính.</p>
          ) : state === "loading" ? null : state === "on" ? (
            <div><Button variant="outline" icon="x" loading={busy} onClick={() => void turnOff()}>Tắt trên máy này</Button></div>
          ) : (
            <div><Button icon="bell" loading={busy} onClick={() => void turnOn().catch(() => setError("Không bật được thông báo trên máy này."))}>Bật trên máy này</Button></div>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
