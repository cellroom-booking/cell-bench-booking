// A reminder follows a booking ID on this browser. It grants no editing rights.
const { initReminders, trackReminder, bindReminderButton, reminderSnapshot, reminderChanged } = (() => {
  const lead = 15;
  const notices = new Map();
  const missingSince = new Map();
  const buttons = new WeakMap();
  let watched = new Map();
  let storageKey = "";
  let generation = 0;
  let pending;
  let verifiedAt = 0;
  let nextDue = Infinity;

  function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "[]");
      watched = new Map(saved.map((entry) => [entry.id, entry]));
    } catch {
      // An open page can still remind the user when browser storage is blocked.
    }
  }

  function persist() {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...watched.values()]));
    } catch {
      // Use this tab's in-memory copy.
    }
  }

  function dismiss(id) {
    notices.get(id)?.remove();
    notices.delete(id);
  }

  function updateButton(button) {
    const item = buttons.get(button);
    if (!item) return;
    const enabled = watched.has(item.id);
    button.setAttribute("aria-pressed", String(enabled));
    button.title = enabled ? "取消结束前 15 分钟提醒" : "结束前 15 分钟提醒我";
    button.setAttribute("aria-label", `${item.person} ${item.start}–${item.end}，${button.title}`);
  }

  function refreshButtons() {
    document.querySelectorAll(".reminder-booking").forEach(updateButton);
  }

  function bindReminderButton(button, item) {
    if (bookingPhase(item) === "ended") {
      button.remove();
      return;
    }
    buttons.set(button, item);
    button.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 5-2.5 6-2.5 8h17c0-2-2.5-3-2.5-8Z"/><path d="M10 20a2.3 2.3 0 0 0 4 0M12 2v1"/></svg>';
    updateButton(button);
    button.addEventListener("click", () => {
      if (watched.has(item.id)) {
        watched.delete(item.id);
        missingSince.delete(item.id);
        dismiss(item.id);
        persist();
        updateButton(button);
        showScheduleNotice("已取消这条预约的提醒。");
      } else {
        trackReminder(item);
        showScheduleNotice("已开启提醒。请保持网页打开，结束前 15 分钟会在此页提示。");
      }
    });
  }

  function trackReminder(item) {
    if (!item?.id || bookingPhase(item) === "ended" || watched.has(item.id)) return;
    watched.set(item.id, { id: item.id, date: item.date });
    persist();
    refreshButtons();
    reminderChanged({ new: item });
  }

  function showReminder(item) {
    const bench = benches.find((entry) => entry.id === item.benchId);
    const node = document.createElement("div");
    node.className = "reminder-item";
    const message = document.createElement("span");
    const place = bench ? `${bench.room} ${bench.position}` : "细胞台";
    const prefix = dataMode === "local" ? "本机记录 · " : "";
    message.textContent = `${prefix}${item.person}，${place} 的预约将在 ${item.end} 结束，请留意时间。`;
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "知道了";
    close.addEventListener("click", () => dismiss(item.id));
    node.append(message, close);
    document.getElementById("reminderList").append(node);
    notices.set(item.id, node);
  }

  // Accept only successfully refreshed data, never a stale schedule from an offline tab.
  function reminderSnapshot(date, rows) {
    const now = new Date();
    if (!storageKey || date !== getBeijingDate(now) || (dataMode === "supabase" && !navigator.onLine)) return;
    generation++;
    verifiedAt = now.getTime();
    nextDue = Infinity;
    const byId = new Map(rows.map((row) => [row.id, row]));
    const minute = timeToMinutes(beijingMinute(now));
    let dirty = false;
    for (const [id, entry] of watched) {
      if (entry.date !== date) continue;
      const item = byId.get(id);
      if (!item || item.end !== entry.sentEnd) dismiss(id);
      // Give the 15-second undo action time to restore the same ID. A later
      // successful read can retire it without polling for it all day.
      if (!item) {
        if (!missingSince.has(id)) missingSince.set(id, verifiedAt);
        else if (verifiedAt - missingSince.get(id) > 60000) {
          missingSince.delete(id);
          watched.delete(id);
          dirty = true;
        }
        continue;
      }
      missingSince.delete(id);
      const end = timeToMinutes(item.end);
      if (end <= minute) {
        dismiss(id);
        watched.delete(id);
        dirty = true;
      } else if (entry.sentEnd !== item.end) {
        const due = Math.max(timeToMinutes(item.start), end - lead);
        if (due <= minute && !document.hidden) {
          showReminder(item);
          entry.sentEnd = item.end;
          dirty = true;
        } else {
          nextDue = Math.min(nextDue, due);
        }
      }
      if (notices.has(id)) nextDue = Math.min(nextDue, end);
    }
    if (dirty) persist();
  }

  async function verify(force = false) {
    const now = new Date();
    const today = getBeijingDate(now);
    const ids = [];
    let dirty = false;
    for (const [id, entry] of watched) {
      if (entry.date < today) {
        dismiss(id);
        missingSince.delete(id);
        watched.delete(id);
        dirty = true;
      } else if (entry.date === today) ids.push(id);
    }
    if (dirty) persist();
    if (!ids.length || document.hidden) return;
    if (dataMode === "local") {
      reminderSnapshot(today, loadLocalBookings());
      return;
    }
    if (!navigator.onLine || !supabaseClient) return;
    // The normal schedule refresh already supplies today's snapshot. Verify again
    // at the deadline, after an edit, or while the user is looking at another day.
    if (!force && selectedDate === today && now - verifiedAt < 75000 &&
        timeToMinutes(beijingMinute(now)) < nextDue) return;
    const ticket = ++generation;
    try {
      let query = supabaseClient.from(TABLE_NAME).select("id,booking_date,bench_id,start_time,end_time,person")
        .eq("booking_date", today);
      if (ids.length <= 60) query = query.in("id", ids);
      const { data, error } = await query;
      if (ticket !== generation) return;
      if (error) throw error;
      reminderSnapshot(today, data.map(fromSupabaseRow));
    } catch {
      if (ticket === generation) notices.forEach((_, id) => dismiss(id));
    }
  }

  function reminderChanged(payload) {
    const id = payload?.new?.id || payload?.old?.id;
    if (!storageKey || !watched.has(id)) return;
    generation++;
    if (payload.eventType === "DELETE") dismiss(id);
    clearTimeout(pending);
    pending = window.setTimeout(() => verify(true), 120);
  }

  function tick() {
    verify();
    window.setTimeout(tick, 60050 - Date.now() % 60000);
  }

  function initReminders() {
    if (storageKey) return;
    storageKey = `cellBenchReminders.v1.${dataMode}`;
    restore();
    refreshButtons();
    if (selectedDate === getBeijingDate() && !syncFailed) reminderSnapshot(selectedDate, bookings);
    tick();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) verify(true);
    });
    window.addEventListener("online", () => verify(true));
    window.addEventListener("offline", () => {
      if (dataMode !== "supabase") return;
      generation++;
      notices.forEach((_, id) => dismiss(id));
    });
    window.addEventListener("storage", (event) => {
      if (event.key !== storageKey && event.key !== null) return;
      restore();
      notices.forEach((_, id) => { if (!watched.has(id)) dismiss(id); });
      refreshButtons();
      verify(true);
    });
  }

  return { initReminders, trackReminder, bindReminderButton, reminderSnapshot, reminderChanged };
})();
