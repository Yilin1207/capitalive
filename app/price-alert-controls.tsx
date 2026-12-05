"use client";

import { useEffect, useRef, useState } from "react";

type Action = "subscribe" | "unsubscribe" | "test" | "status";
type Device = {
  manager: PushManager;
  key: Uint8Array<ArrayBuffer>;
  subscription: PushSubscription | null;
  enabled: boolean;
};

async function alertRequest(token: string, action?: Action, subscription?: PushSubscription) {
  const response = await fetch("/api/price-alerts", {
    method: action ? "POST" : "GET",
    headers: { Authorization: "Bearer " + token, ...(action && { "Content-Type": "application/json" }) },
    body: action ? JSON.stringify({ action, subscription: subscription?.toJSON() }) : undefined,
    cache: "no-store",
    redirect: "error",
  });
  if (response.status === 401) throw new Error("Доступ владельца истёк. Войдите снова.");
  if (response.status === 404 && action === "test") return { ok: false, subscribed: false };
  if (!response.ok) throw new Error("Сервис уведомлений временно недоступен. Повторите попытку.");
  const result = await response.json();
  if (action && result.ok !== true) throw new Error("Сервер не подтвердил операцию. Повторите попытку.");
  if (action === "status" && typeof result.subscribed !== "boolean") throw new Error("Не удалось проверить состояние подписки. Повторите попытку.");
  return result;
}

function describeError(reason: unknown) {
  if (reason instanceof TypeError || (reason instanceof DOMException && reason.name === "NetworkError")) {
    return "Не удалось подключиться к сервису уведомлений. Проверьте соединение и повторите попытку.";
  }
  if (reason instanceof DOMException && reason.name === "NotAllowedError") {
    return "Браузер не разрешил подписку. Проверьте разрешение на уведомления в настройках.";
  }
  return reason instanceof Error && reason.name === "Error" ? reason.message : "Не удалось завершить операцию. Повторите попытку.";
}

function deviceSupport() {
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone ||
    window.matchMedia("(display-mode: standalone)").matches;
  if (ios && !standalone) return "install";
  if (!window.isSecureContext || !("serviceWorker" in navigator) ||
      !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  return "supported";
}

async function loadDevice(token: string): Promise<Device> {
  const [config] = await Promise.all([
    alertRequest(token),
    navigator.serviceWorker.register("/price-alerts-sw.js", { scope: "/", updateViaCache: "none" }),
  ]);
  if (typeof config.publicKey !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(config.publicKey)) {
    throw new Error("Сервис уведомлений ещё не настроен.");
  }
  const key = Uint8Array.from(atob(config.publicKey.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));
  if (key.length !== 65 || key[0] !== 4) throw new Error("Сервис уведомлений ещё не настроен.");
  const { pushManager: manager } = await navigator.serviceWorker.ready;
  const subscription = await manager.getSubscription();
  const enabled = Notification.permission === "granted" && !!subscription &&
    (await alertRequest(token, "status", subscription)).subscribed === true;
  return { manager, key, subscription, enabled };
}

async function enroll(token: string, device: Device) {
  const previous = await device.manager.getSubscription();
  if (previous) {
    // A previous request may have committed before its response was lost.
    if ((await alertRequest(token, "status", previous)).subscribed) return previous;
    await previous.unsubscribe();
  }
  const subscription = await device.manager.subscribe({ userVisibleOnly: true, applicationServerKey: device.key });
  if (subscription.endpoint === previous?.endpoint) {
    throw new Error("Браузер не обновил истёкшую подписку. Повторите попытку.");
  }
  await alertRequest(token, "subscribe", subscription);
  return subscription;
}

function AlertSettings({ token }: { token: string }) {
  const [support, setSupport] = useState(deviceSupport);
  const [device, setDevice] = useState<Device | null>(null);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    if (!token || support !== "supported") return;
    let current = true;
    setDevice(null);
    setError("");
    loadDevice(token).then(value => { if (current) setDevice(value); })
      .catch(reason => { if (current) setError(describeError(reason)); });
    return () => { current = false; };
  }, [token, support, revision]);

  async function update(action: Exclude<Action, "status">) {
    if (!device || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const subscription = device.subscription;
      if (action === "subscribe") {
        // iOS requires the permission prompt to be initiated directly by the tap.
        const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
        if (permission !== "granted") {
          if (permission === "denied") setSupport("denied");
          else setNotice("Для включения уведомлений разрешите их показ.");
          return;
        }
        const active = await enroll(token, device);
        setDevice({ ...device, subscription: active, enabled: true });
      } else if (subscription) {
        const result = await alertRequest(token, action, subscription);
        if (action === "test" && result.subscribed === false) {
          setDevice({ ...device, enabled: false });
          setNotice("Подписка на сервере истекла. Включите уведомления снова.");
          return;
        }
        if (action === "unsubscribe") {
          setDevice({ ...device, enabled: false });
          await subscription.unsubscribe();
          setDevice({ ...device, subscription: null, enabled: false });
        } else {
          setNotice("Тест отправлен. Проверьте уведомления на устройстве.");
        }
      }
    } catch (reason) {
      setSupport(deviceSupport());
      setError(describeError(reason));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  let status = "Проверяем подписку…";
  if (error) status = "";
  if (device) status = device.enabled ? "Уведомления на этом устройстве включены." : "Уведомления на этом устройстве выключены.";
  return <>
    <p>Когда BID коснётся уровня Claude, вы получите уведомление. A — вход, C — стоп, B — цель.</p>
    <p>Сервер проверяет цену примерно раз в минуту, даже когда график закрыт. Уведомление может прийти позже.</p>
    {support === "install" && <p>На iPhone с iOS 16.4 или новее откройте сайт в Safari и нажмите «Поделиться» → <strong>На экран «Домой»</strong>. Запустите Capitalive с экрана «Домой».</p>}
    {support === "unsupported" && <p>Для уведомлений нужен браузер с поддержкой Web Push и подключение по HTTPS. На iPhone используйте iOS 16.4 или новее и откройте Capitalive с экрана «Домой».</p>}
    {support === "denied" && <p>Уведомления заблокированы. Разрешите их в настройках уведомлений устройства для Capitalive, затем снова откройте это окно.</p>}
    {!token && <p>Откройте «Режим владельца» на графике, чтобы управлять уведомлениями этого устройства.</p>}
    {token && support === "supported" && <>
      <p role="status">{notice || status}</p>
      {error && <p role="alert">{error}</p>}
      <div className="price-alert-actions">
        {device?.enabled && <>
          <button disabled={busy} onClick={() => void update("test")}>Отправить тест</button>
          <button disabled={busy} onClick={() => void update("unsubscribe")}>Отключить уведомления</button>
        </>}
        {device && !device.enabled && <button disabled={busy} onClick={() => void update("subscribe")}>Включить уведомления</button>}
        {!device && error && <button onClick={() => setRevision(value => value + 1)}>Повторить проверку</button>}
      </div>
    </>}
  </>;
}

export default function PriceAlertControls({ token }: { token: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-haspopup="dialog" onClick={() => { setOpen(true); dialog.current?.showModal(); }}>Уведомления</button>
    <dialog ref={dialog} className="claude-dialog" aria-labelledby="price-alert-title" onClose={() => setOpen(false)}>
      <h2 id="price-alert-title">Уведомления об уровнях Claude</h2>
      {open && <AlertSettings key={token} token={token} />}
      <div className="claude-dialog-actions"><button type="button" onClick={() => dialog.current?.close()}>Закрыть</button></div>
    </dialog>
  </>;
}
