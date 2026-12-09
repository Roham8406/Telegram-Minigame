(function () {
  const tg = window.Telegram?.WebApp;
  if (tg) {
    tg.ready();
    tg.expand();
  }

  const user = tg?.initDataUnsafe?.user || { id: 999999, first_name: "Guest" };
  const startParam = tg?.initDataUnsafe?.start_param || "";

  // Extract sessionKey from Telegram's ?tgWebAppStartParam=<sessionKey> or URL path
  const urlParams = new URLSearchParams(window.location.search);
  const pathParts = window.location.pathname.split("/").filter(Boolean);
  const fallbackGame = pathParts[1] || "default";
  const sessionKey = startParam || urlParams.get("session") || `preview__${fallbackGame}`;

  let updateListener = null;
  let lastSerial = 0;
  let polling = false;

  function extractScore(update, descr) {
    const payload = update?.payload ?? update;
    if (payload && typeof payload === "object") {
      for (const key of ["score", "points", "highScore", "best", "value"]) {
        if (typeof payload[key] === "number" && !Number.isNaN(payload[key])) {
          return payload[key];
        }
      }
    }
    if (typeof descr === "string") {
      const match = descr.match(/(?:score|points|scored|got|best)[:\s]+(\d+(?:\.\d+)?)/i);
      if (match) return Number(match[1]);
    }
    return null;
  }

  async function pollUpdates() {
    if (polling || !updateListener) return;
    polling = true;
    try {
      const res = await fetch(
        `/api/updates?session=${encodeURIComponent(sessionKey)}&since=${lastSerial}`,
        {
          headers: {
            "X-Telegram-Init-Data": tg?.initData || "",
          },
        }
      );
      if (!res.ok) return;
      const updates = await res.json();
      for (const item of updates) {
        lastSerial = item.serial;
        updateListener({
          payload: item.payload,
          serial: item.serial,
          max_serial: item.max_serial,
          descr: item.descr || "",
        });
      }
    } catch (err) {
      console.error("[webxdc-shim] poll error:", err);
    } finally {
      polling = false;
    }
  }

  window.webxdc = {
    selfAddr: String(user.id),
    selfName: [user.first_name, user.last_name].filter(Boolean).join(" ") || "Player",

    setUpdateListener(cb, serial = 0) {
      updateListener = cb;
      lastSerial = serial || 0;
      pollUpdates();
      setInterval(pollUpdates, 1200);
      return Promise.resolve();
    },

    async sendUpdate(update, descr = "") {
      const detectedScore = extractScore(update, descr);
      await fetch(`/api/updates?session=${encodeURIComponent(sessionKey)}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Telegram-Init-Data": tg?.initData || "",
        },
        body: JSON.stringify({
          payload: update?.payload !== undefined ? update.payload : update,
          descr,
          score: detectedScore,
        }),
      });
      await pollUpdates();
    },

    importFiles() {
      return Promise.resolve([]);
    },

    sendToChat() {
      return Promise.resolve();
    },
  };
})();