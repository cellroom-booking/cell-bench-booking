const pendingBookingChanges = new Set();
const UNDO_WINDOW_MS = 15000;

async function deleteBooking(id) {
  const target = bookings.find((item) => item.id === id && item.date === selectedDate);
  if (!target || pendingBookingChanges.has(id)) return;

  const bench = benches.find((item) => item.id === target.benchId);
  const place = bench ? `${bench.room} ${bench.position}` : target.benchId;
  const label = `${target.person} · ${place} · ${target.date} ${target.start}–${target.end}`;
  const local = dataMode === "local";
  const warning = local
    ? "共享库未连接，仅删除本机记录，其他人看不到这次变化。"
    : sharingWarning() ? "共享同步异常，请联网后核对删除结果。" : "";
  const confirmation = [`确认删除这条预约吗？\n${label}`, warning,
    "删除后 15 秒内可以撤销。原时段若被占用，将无法恢复。"].filter(Boolean).join("\n\n");
  if (!window.confirm(confirmation)) return;

  pendingBookingChanges.add(id);
  try {
    let deleted;
    if (local) {
      bookings = loadLocalBookings();
      deleted = bookings.find((item) => item.id === id && item.date === target.date &&
        item.benchId === target.benchId && item.person === target.person &&
        item.start === target.start && item.end === target.end);
      if (deleted) {
        const remaining = bookings.filter((item) => item.id !== id);
        saveLocalBookings(remaining);
        bookings = remaining;
      }
      render();
    } else {
      const revision = bookingRevision;
      const { data, error } = await supabaseClient.from(TABLE_NAME).delete()
        .eq("id", id).eq("start_time", target.start).eq("end_time", target.end)
        .select("id,bench_id,booking_date,start_time,end_time,person,created_at").maybeSingle();
      if (error) throw error;
      deleted = data;
      if (deleted) reflectBookingChange(target, revision, false);
      else refreshAfterBookingChange(target.date);
    }
    if (!deleted) {
      showScheduleNotice("预约已被修改或删除，请核对最新预约表。");
      return;
    }
    offerBookingUndo(deleted, label, local);
    if (!local && typeof markSynced === "function") markSynced();
    if (typeof reminderChanged === "function") reminderChanged({ eventType: "DELETE", old: { id } });
  } catch (error) {
    reportBookingChangeError(error, local, "删除");
  } finally {
    pendingBookingChanges.delete(id);
  }
}

function offerBookingUndo(deleted, label, local) {
  const entry = document.createElement("div");
  entry.className = "undo-item";
  const text = document.createElement("span");
  text.textContent = `${local ? "本机已删除" : "已删除"} ${label}，15 秒内可撤销`;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "undo-button";
  button.textContent = "撤销";
  entry.append(text, button);
  document.querySelector("#undoStack").append(entry);

  const expires = Date.now() + UNDO_WINDOW_MS;
  const timer = window.setTimeout(() => entry.remove(), UNDO_WINDOW_MS);
  button.addEventListener("click", async () => {
    if (button.disabled || pendingBookingChanges.has(deleted.id)) return;
    if (!entry.isConnected || Date.now() >= expires) {
      entry.remove();
      return;
    }
    if (local !== (dataMode === "local")) {
      showScheduleNotice("预约库连接状态已变化，请核对原预约表。");
      return;
    }
    button.disabled = true;
    button.textContent = "恢复中…";
    pendingBookingChanges.add(deleted.id);
    try {
      if (local) {
        bookings = loadLocalBookings();
        if (bookings.some((item) => item.id === deleted.id) || findConflict(deleted)) {
          render();
          showScheduleNotice("原预约已存在或时段已被占用，未覆盖任何记录。");
          return;
        }
        const restored = [...bookings, deleted];
        saveLocalBookings(restored);
        bookings = restored;
        render();
      } else {
        const revision = bookingRevision;
        // Insert the exact deleted row. Never overwrite a newer booking.
        const { data, error } = await supabaseClient.from(TABLE_NAME).insert(deleted).select().single();
        if (error) throw error;
        reflectBookingChange(fromSupabaseRow(data), revision, true);
      }
      showScheduleNotice(`${local ? "已恢复本机预约" : "已恢复预约"} · ${label}`);
      if (!local && typeof markSynced === "function") markSynced();
      if (typeof reminderChanged === "function") {
        const row = local ? { ...toSupabaseRow(deleted), id: deleted.id, created_at: deleted.createdAt } : deleted;
        reminderChanged({ new: row });
      }
    } catch (error) {
      if (error.code === "23P01" || error.code === "23505") {
        showScheduleNotice("原预约已存在或时段已被占用，未覆盖任何记录。");
        refreshAfterBookingChange(deleted.booking_date);
      } else {
        reportBookingChangeError(error, local, "恢复");
        if (Date.now() < expires) {
          button.disabled = false;
          button.textContent = "撤销";
        }
      }
    } finally {
      pendingBookingChanges.delete(deleted.id);
      if (button.disabled) {
        clearTimeout(timer);
        entry.remove();
      }
    }
  });
}

function reflectBookingChange(item, revision, restored) {
  if (dataMode !== "supabase" || selectedDate !== item.date) return;
  if (revision !== bookingRevision) {
    // The user may have changed dates or a newer realtime event may have arrived.
    refreshAfterBookingChange(item.date);
    return;
  }
  bookingRevision++;
  if (restored) upsertBooking(item);
  else bookings = bookings.filter((current) => current.id !== item.id);
  render();
}

async function refreshAfterBookingChange(date) {
  if (dataMode !== "supabase" || selectedDate !== date) return;
  try {
    await fetchRemoteBookings();
    render();
  } catch {
    scheduleRealtimeReconnect();
  }
}

function reportBookingChangeError(error, local, action) {
  if (local) {
    showScheduleNotice(`本机${action}失败，请检查浏览器存储空间。`);
  } else if (error.code) {
    showScheduleNotice(`${action}失败，${mapDatabaseError(error)}`);
  } else {
    unconfirmedSave(true);
    showScheduleNotice(`未能确认${action}结果，请联网后刷新预约表核对。`);
  }
}
