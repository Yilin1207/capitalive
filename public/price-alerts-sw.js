self.addEventListener("push", event => {
  let alert;
  try { alert = event.data?.json(); } catch { /* Empty or unreadable pushes still need a visible notification. */ }
  event.waitUntil(self.registration.showNotification(alert?.title || "Capitalive", {
    body: alert?.body || "Откройте график, чтобы посмотреть уровни Claude.",
    tag: alert?.tag,
    icon: "/icons/capitalive-192.png",
    data: { symbol: alert?.symbol, timeframe: alert?.timeframe },
  }));
});

async function openChart(data) {
  const url = new URL("/chart", self.location.origin);
  url.searchParams.set("symbol", /^[A-Z0-9]{1,12}$/.test(data?.symbol) ? data.symbol : "NAS100");
  url.searchParams.set("tf", /^(H1|H4|D1|W1|MN1)$/.test(data?.timeframe) ? data.timeframe : "H4");
  url.searchParams.set("side", "bid");
  url.searchParams.set("layers", "claude");
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const chart = windows.find(client => {
    const location = new URL(client.url);
    return location.origin === url.origin && ["/chart", "/"].includes(location.pathname);
  });
  if (chart) {
    try {
      const target = await chart.navigate(url.href);
      if (target) { await target.focus(); return; }
    } catch { /* The chart window may have closed or gone into standby. */ }
  }
  await self.clients.openWindow(url.href);
}

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(openChart(event.notification.data));
});
