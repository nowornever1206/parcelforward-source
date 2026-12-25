"use client";

import { useTransition } from "react";
import { logoutAction } from "@/app/actions/auth";
import { Icon } from "@/components/icons/Icon";
import { forgetOfflinePins, listOfflineQueue, setOfflineQueueOwner } from "@/lib/c/offlineQueue";
import { listOfflinePhotos, setOfflinePhotoOwner } from "@/lib/c/offlinePhotoStore";

export function LogoutButton({ light }: { light?: boolean }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      className="icon-btn"
      style={light ? { color: "var(--c-text)" } : undefined}
      aria-label="Đăng xuất"
      title="Đăng xuất"
      disabled={pending}
      onClick={() =>
        start(async () => {
          // Unit 08: ops still on this phone stay with this account (nobody else can send them); say so first.
          const left = listOfflineQueue().length + (await listOfflinePhotos()).length;
          if (left && !window.confirm(`Còn ${left} thao tác chưa gửi lên máy chủ. Chúng vẫn được giữ trên máy này và chỉ gửi khi bạn đăng nhập lại. Vẫn đăng xuất?`)) return;
          forgetOfflinePins(); // unit 10a: no customer pickup code left on a shared phone
          setOfflineQueueOwner(undefined);
          setOfflinePhotoOwner(undefined);
          await logoutAction();
          window.location.replace("/login");
        })
      }
    >
      <Icon name="logout" size={18} />
    </button>
  );
}
