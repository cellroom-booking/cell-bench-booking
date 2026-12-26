const STORAGE_KEY = "cellBenchBookings.v2";
const NAME_KEY = "cellBenchLastName.v1";
const ZONE_KEY = "cellBenchZone.v1";
const zoneLabels = { east: "东区", west: "西区", all: "东西两区" };
const expandedBenches = new Set();
const TABLE_NAME = "bookings";
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DEFAULT_DATE = getBeijingDate();
const DAY_START = 0;
const DAY_END = 24 * 60;
const DAY_RANGE = DAY_END - DAY_START;
const REFRESH_INTERVAL_MS = 60 * 1000;
const RECONNECT_DELAY_MS = 5 * 1000;
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const CSV_MIME = "text/csv;charset=utf-8";
const XLSX_STYLE = {
  DEFAULT: 0,
  HEADER: 1,
  NUMBER: 2,
  PERCENT: 3,
};

const benches = [
  { id: "east-window", room: "东区细胞房", position: "靠窗", color: "#2d7f89" },
  { id: "east-wall", room: "东区细胞房", position: "靠墙", color: "#986330" },
  { id: "west-1-inside", room: "西区细胞房1", position: "里面", color: "#1f7a5c" },
  { id: "west-1-outside", room: "西区细胞房1", position: "外面", color: "#315c9d" },
  { id: "west-2-inside", room: "西区细胞房2", position: "里面", color: "#8a5a12" },
  { id: "west-2-outside", room: "西区细胞房2", position: "外面", color: "#7b3f98" },
];

let bookings = [];
let selectedDate = DEFAULT_DATE;
let lastKnownBeijingDate = DEFAULT_DATE;
let autoFollowToday = true;
let selectedZone = "east";
let selectedBenchFilter = "all";
let dataMode = "loading";
let supabaseClient = null;
let realtimeChannel = null;
let refreshTimer = null;
let reconnectTimer = null;
let noticeTimer = null;
let editingBooking = null;
let finishOnSave = false;
let editSaving = false;
let bookingRevision = 0;
let loadedDate = "";
let remoteEditingAvailable = false;
let realtimeStatus = "connecting";
let syncFailed = false;

const elements = {
  form: document.querySelector("#bookingForm"),
  bookingDate: document.querySelector("#bookingDate"),
  viewDate: document.querySelector("#viewDate"),
  benchSelect: document.querySelector("#benchSelect"),
  benchFilter: document.querySelector("#benchFilter"),
  zoneButtons: document.querySelectorAll("#zoneSwitch button"),
  benchTotal: document.querySelector("#benchTotal"),
  formTitle: document.querySelector("#formTitle"),
  goToForm: document.querySelector("#goToForm"),
  personInput: document.querySelector("#personInput"),
  startTime: document.querySelector("#startTime"),
  durationSelect: document.querySelector("#durationSelect"),
  formMessage: document.querySelector("#formMessage"),
  submitButton: document.querySelector("#submitButton"),
  scheduleGrid: document.querySelector("#scheduleGrid"),
  currentCounts: document.querySelector("#currentCounts"),
  lastSync: document.querySelector("#lastSync"),
  refreshButton: document.querySelector("#refreshButton"),
  dayShortcuts: document.querySelector("#dayShortcuts"),
  expandAll: document.querySelector("#expandAll"),
  statsDialog: document.querySelector("#statsDialog"),
  slotPreview: document.querySelector("#slotPreview"),
  freeCount: document.querySelector("#freeCount"),
  freeBenchList: document.querySelector("#freeBenchList"),
  daySummary: document.querySelector("#daySummary"),
  copyDayButton: document.querySelector("#copyDayButton"),
  exportZone: document.querySelector("#exportZone"),
  exportStartDate: document.querySelector("#exportStartDate"),
  exportEndDate: document.querySelector("#exportEndDate"),
  exportStartTime: document.querySelector("#exportStartTime"),
  exportEndTime: document.querySelector("#exportEndTime"),
  exportButton: document.querySelector("#exportButton"),
  exportCsvButton: document.querySelector("#exportCsvButton"),
  exportMessage: document.querySelector("#exportMessage"),
  storageState: document.querySelector("#storageState"),
  sharingNotice: document.querySelector("#sharingNotice"),
  benchTemplate: document.querySelector("#benchTemplate"),
  bookingTemplate: document.querySelector("#bookingTemplate"),
  editDialog: document.querySelector("#editDialog"),
  editForm: document.querySelector("#editForm"),
  editBench: document.querySelector("#editBench"),
  editOriginal: document.querySelector("#editOriginal"),
  editStart: document.querySelector("#editStart"),
  editEnd: document.querySelector("#editEnd"),
  finishNow: document.querySelector("#finishNow"),
  extendBooking: document.querySelector("#extendBooking"),
  editMessage: document.querySelector("#editMessage"),
  cancelEdit: document.querySelector("#cancelEdit"),
  saveEdit: document.querySelector("#saveEdit"),
  scheduleNotice: document.querySelector("#scheduleNotice"),
};

init();

async function init() {
  try {
    elements.personInput.value = (localStorage.getItem(NAME_KEY) || "").slice(0, 40);
    if (localStorage.getItem(ZONE_KEY) === "west") selectedZone = "west";
  } catch {
    // The shared schedule can still be used with browser storage disabled.
  }
  fillBenchOptions();
  elements.zoneButtons.forEach((button) => {
    button.addEventListener("click", () => changeZone(button.dataset.zone));
  });
  fillStartTimeOptions();
  setActiveDate(selectedDate, { syncExport: true, forceStart: true });
  elements.form.addEventListener("submit", handleSubmit);
  elements.viewDate.addEventListener("change", handleDateChange);
  elements.bookingDate.addEventListener("change", handleDateChange);
  elements.form.addEventListener("input", clearMessage);
  [elements.benchSelect, elements.startTime, elements.durationSelect].forEach((field) => {
    field.addEventListener("change", () => {
      clearQuickDuration();
      render();
    });
  });
  elements.benchFilter.addEventListener("change", handleBenchFilterChange);
  elements.copyDayButton.addEventListener("click", copyCurrentDay);
  elements.dayShortcuts.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => changeDate(dayFromToday(Number(button.dataset.dayOffset))));
  });
  elements.refreshButton.addEventListener("click", refreshSchedule);
  elements.expandAll.addEventListener("click", () => {
    const visible = getVisibleBenches();
    const close = visible.every((bench) => expandedBenches.has(bench.id));
    visible.forEach((bench) => close ? expandedBenches.delete(bench.id) : expandedBenches.add(bench.id));
    render();
  });
  document.querySelector("#statsButton").addEventListener("click", () => {
    clearExportMessage();
    elements.exportZone.value = selectedZone;
    elements.statsDialog.showModal();
  });
  document.querySelector("#closeStats").addEventListener("click", () => elements.statsDialog.close());
  elements.goToForm.addEventListener("click", focusBookingForm);
  document.querySelector("#backToSchedule").addEventListener("click", () => {
    document.querySelector(".schedule-panel").scrollIntoView({ block: "start" });
  });
  elements.exportButton.addEventListener("click", handleExport);
  elements.exportCsvButton.addEventListener("click", handleCsvExport);
  elements.editForm.addEventListener("submit", handleEditSubmit);
  elements.cancelEdit.addEventListener("click", () => elements.editDialog.close());
  elements.editDialog.addEventListener("cancel", (event) => {
    if (editSaving) event.preventDefault();
  });
  elements.editDialog.addEventListener("close", () => { editingBooking = null; });
  elements.editForm.addEventListener("input", () => {
    finishOnSave = false;
    updateEditPreview();
  });
  elements.finishNow.addEventListener("click", () => {
    elements.editEnd.value = beijingMinute();
    finishOnSave = true;
    updateEditPreview();
  });
  elements.extendBooking.addEventListener("click", () => {
    if (!editingBooking || editSaving) return;
    const proposed = timeToMinutes(editingBooking.end) + 30;
    if (proposed > DAY_END) {
      showEditMessage("延长 30 分钟会跨天，请手动调整结束时间。", "error");
      return;
    }
    finishOnSave = false;
    elements.editEnd.value = proposed === DAY_END ? "00:00" : minutesToTime(proposed);
    updateEditPreview();
  });
  window.addEventListener("storage", (event) => {
    if (dataMode === "local" && event.key === STORAGE_KEY) {
      bookings = loadLocalBookings();
      render();
    }
  });
  window.addEventListener("offline", updateSharedState);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      handleBeijingDateRollover();
      syncStartTimeForActiveDate();
      render();
      if (dataMode === "supabase") refreshOnReturn();
    }
  });
  window.addEventListener("online", () => {
    if (dataMode === "supabase") {
      syncFailed = true;
      updateSharedState();
      scheduleRealtimeReconnect();
    }
  });

  render();
  await startDataLayer();
  initReminders();
  startPeriodicRefresh();
  render();
}

function dayFromToday(offset) {
  return getBeijingDate(new Date(Date.now() + offset * 86400000));
}

function markSynced() {
  const stamp = new Date(Date.now() + BEIJING_OFFSET_MS).toISOString();
  elements.lastSync.textContent = `上次同步 ${stamp.slice(11, 19)}`;
  elements.lastSync.title = `北京时间 ${stamp.slice(0, 10)} ${stamp.slice(11, 19)}`;
}

async function refreshSchedule() {
  if (dataMode === "local" && hasSupabaseConfig()) {
    window.location.reload();
    return;
  }
  elements.refreshButton.disabled = true;
  try {
    handleBeijingDateRollover();
    syncStartTimeForActiveDate();
    if (dataMode === "supabase") {
      await fetchRemoteBookings();
      if (realtimeStatus === "disconnected") scheduleRealtimeReconnect();
      showScheduleNotice("已刷新共享预约表。");
    } else {
      bookings = loadLocalBookings();
      showScheduleNotice("仅刷新了本机记录。");
    }
    render();
  } catch {
    showScheduleNotice("刷新失败，请检查网络后重试。");
    scheduleRealtimeReconnect();
  } finally {
    elements.refreshButton.disabled = false;
  }
}

function getBeijingDate(now = new Date()) {
  return new Date(now.getTime() + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

function beijingMinute(now = new Date()) {
  return new Date(now.getTime() + BEIJING_OFFSET_MS).toISOString().slice(11, 16);
}

function bookingPhase(item, now = new Date()) {
  const today = getBeijingDate(now);
  const time = beijingMinute(now);
  if (item.date < today || (item.date === today && item.end <= time)) return "ended";
  if (item.date > today || item.start > time) return "future";
  return "active";
}

function setActiveDate(nextDate, options = {}) {
  const previousDate = selectedDate;
  selectedDate = nextDate || getBeijingDate();
  if (previousDate !== selectedDate) {
    expandedBenches.clear();
    clearQuickDuration(true);
    elements.scheduleNotice.textContent = "";
  }
  elements.bookingDate.min = getBeijingDate();
  elements.bookingDate.value = selectedDate;
  elements.viewDate.value = selectedDate;
  updateDayShortcuts();

  if (options.syncExport || (elements.exportStartDate.value === previousDate && elements.exportEndDate.value === previousDate)) {
    elements.exportStartDate.value = selectedDate;
    elements.exportEndDate.value = selectedDate;
  }

  syncStartTimeForActiveDate(options);
}

function updateDayShortcuts() {
  elements.dayShortcuts.querySelectorAll("button").forEach((button) => {
    button.setAttribute("aria-pressed", String(dayFromToday(Number(button.dataset.dayOffset)) === selectedDate));
  });
}

function syncStartTimeForActiveDate(options = {}) {
  const latestStart = DAY_END - 30;
  const currentValue = elements.startTime.value;
  const nextBookableStart = getNextBookableStartMinutes();
  const now = beijingMinute();
  const hasBookableSlotToday = selectedDate !== getBeijingDate() || timeToMinutes(now) <= latestStart;
  const minimumStart = selectedDate === getBeijingDate() ? nextBookableStart : 0;

  if (!hasBookableSlotToday) {
    elements.startTime.innerHTML = "";
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "今天已无可预约时段";
    elements.startTime.append(option);
    return;
  }

  fillStartTimeOptions(minimumStart, latestStart);
  if (selectedDate === getBeijingDate()) {
    elements.startTime.prepend(new Option("现在开始", "now"));
  }

  if (options.forceStart || !currentValue || !Array.from(elements.startTime.options).some((option) => option.value === currentValue)) {
    elements.startTime.value = minimumStart > latestStart ? "now" : minutesToTime(minimumStart);
  } else {
    elements.startTime.value = currentValue;
  }
}

function selectedStartTime() {
  return elements.startTime.value === "now" ? beijingMinute() : elements.startTime.value;
}

function getNextBookableStartMinutes(now = new Date()) {
  const shifted = new Date(now.getTime() + BEIJING_OFFSET_MS);
  const totalSeconds =
    shifted.getUTCHours() * 3600 +
    shifted.getUTCMinutes() * 60 +
    shifted.getUTCSeconds() +
    shifted.getUTCMilliseconds() / 1000;
  return Math.ceil(totalSeconds / (30 * 60)) * 30;
}

function createId() {
  if (window.crypto && window.crypto.randomUUID) {
    return window.crypto.randomUUID();
  }

  return `booking-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function startDataLayer() {
  setBusy(true);

  if (hasSupabaseConfig()) {
    try {
      await startSupabaseMode();
      return;
    } catch (error) {
      console.error("Supabase setup failed", error);
      showMessage("共享库连接失败，当前仅显示本机记录。请联网后刷新页面，核对共享预约表。", "error");
    } finally {
      setBusy(false);
    }
  }

  startLocalMode();
  setBusy(false);
}

function hasSupabaseConfig() {
  const config = window.CELL_BOOKING_CONFIG || {};
  const url = String(config.supabaseUrl || "").trim();
  const anonKey = String(config.supabaseAnonKey || "").trim();
  return url.startsWith("https://") && anonKey.length > 40 && !url.includes("your-project");
}

async function startSupabaseMode() {
  if (!window.supabase || !window.supabase.createClient) {
    throw new Error("Supabase JS client is not loaded.");
  }

  const config = window.CELL_BOOKING_CONFIG;
  supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  dataMode = "supabase";
  setStorageState("连接共享库", "loading");

  await fetchRemoteBookings();
  await subscribeToRealtime();
  checkRemoteEditing();
  updateSharedState();
}

async function checkRemoteEditing() {
  // Older databases only support creation and deletion. A null ID cannot match a booking.
  const { error } = await supabaseClient.rpc("edit_booking_time", {
    p_id: null, p_old_start: null, p_old_end: null, p_start: null, p_end: null, p_finish_now: false,
  }).maybeSingle();
  if (!error && !remoteEditingAvailable) {
    remoteEditingAvailable = true;
    render();
  }
}

function startLocalMode() {
  stopRemoteTimers();
  dataMode = "local";
  supabaseClient = null;
  bookings = loadLocalBookings();
  elements.lastSync.textContent = "未同步到共享库";
  setStorageState("本机模式", "local");

  if (!hasSupabaseConfig()) {
    showMessage("共享配置未加载，当前仅显示本机记录。请刷新后检查连接。", "error");
  }
}

function updateSharedState() {
  if (dataMode !== "supabase") return;
  if (!navigator.onLine) setStorageState("网络断开", "error");
  else if (syncFailed) setStorageState("同步异常", "error");
  else if (realtimeStatus === "disconnected") setStorageState("实时断开", "error");
  else if (realtimeStatus === "connecting") setStorageState("连接中", "loading");
  else setStorageState("多人实时", "online");
}

function sharingWarning() {
  if (dataMode === "local") {
    return "共享预约库未连接。\n\n这次操作只保存在本机，其他人看不到，也不会自动同步。请联网后刷新页面，重新提交到共享预约表。\n\n仍要仅保存在本机吗？";
  }
  if (!navigator.onLine || syncFailed || realtimeStatus !== "connected") {
    return "共享同步异常，当前预约表可能不是最新的。\n\n可以尝试提交到共享库，请以保存结果为准。其他人可能需要刷新才能看到。\n\n继续提交吗？";
  }
  return "";
}

function unconfirmedSave(alreadyWarned) {
  const message = "未能确认共享库是否已保存。请联网后刷新预约表核对，避免重复提交。";
  syncFailed = true;
  updateSharedState();
  scheduleRealtimeReconnect();
  if (!alreadyWarned) window.alert(message);
  return message;
}

async function fetchRemoteBookings() {
  const date = selectedDate;
  const revision = ++bookingRevision;
  const { data, error } = await supabaseClient
    .from(TABLE_NAME)
    .select("id,bench_id,booking_date,start_time,end_time,person,created_at")
    .eq("booking_date", date)
    .order("start_time", { ascending: true });

  if (date !== selectedDate) return;
  if (error) {
    syncFailed = true;
    updateSharedState();
    throw error;
  }

  // A newer request or a live change must win over an older snapshot.
  if (revision === bookingRevision && date === selectedDate) {
    bookings = data.map(fromSupabaseRow);
    loadedDate = date;
    syncFailed = false;
    markSynced();
    reminderSnapshot(date, bookings);
    updateSharedState();
  }
}

async function subscribeToRealtime() {
  realtimeStatus = "connecting";
  updateSharedState();
  if (realtimeChannel) {
    const previous = realtimeChannel;
    realtimeChannel = null;
    await supabaseClient.removeChannel(previous);
  }

  const channel = supabaseClient
    .channel("bookings-realtime")
    .on("postgres_changes", { event: "*", schema: "public", table: TABLE_NAME }, handleRealtimePayload);
  realtimeChannel = channel;
  channel.subscribe((status) => {
    if (channel !== realtimeChannel) return;
    if (status === "SUBSCRIBED") {
      const resumed = realtimeStatus === "disconnected";
      realtimeStatus = "connected";
      clearReconnectTimer();
      // An automatic channel rejoin can miss bookings made during the outage.
      if (resumed) {
        syncFailed = true;
        setStorageState("同步中", "loading");
        refreshOnReturn();
        return;
      }
      updateSharedState();
    } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
      realtimeStatus = "disconnected";
      updateSharedState();
      scheduleRealtimeReconnect();
    }
  });
}

async function refreshOnReturn() {
  try {
    await fetchRemoteBookings();
    if (!remoteEditingAvailable) checkRemoteEditing();
    render();
  } catch (error) {
    console.warn("Schedule refresh failed", error);
    setStorageState("同步异常", "error");
    scheduleRealtimeReconnect();
  }
}

function startPeriodicRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => {
    startPeriodicRefresh();
    handleBeijingDateRollover();
    syncStartTimeForActiveDate();
    render();
    if (dataMode === "supabase" && supabaseClient) refreshOnReturn();
  }, REFRESH_INTERVAL_MS - Date.now() % REFRESH_INTERVAL_MS + 100);
}

function handleBeijingDateRollover() {
  const today = getBeijingDate();
  if (today === lastKnownBeijingDate) {
    return false;
  }

  lastKnownBeijingDate = today;
  updateDayShortcuts();
  if (!autoFollowToday) {
    return false;
  }

  const shouldSyncExport = elements.exportStartDate.value === selectedDate && elements.exportEndDate.value === selectedDate;
  setActiveDate(today, { syncExport: shouldSyncExport });
  showMessage(`已按北京时间切换到 ${today}。`, "success");
  return true;
}

function stopRemoteTimers() {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }

  clearReconnectTimer();
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleRealtimeReconnect() {
  if (reconnectTimer) {
    return;
  }

  reconnectTimer = window.setTimeout(async () => {
    reconnectTimer = null;

    if (dataMode !== "supabase" || !supabaseClient) {
      return;
    }

    try {
      setStorageState("重连中", "loading");
      await fetchRemoteBookings();
      await subscribeToRealtime();
      render();
    } catch (error) {
      console.warn("Realtime reconnect failed", error);
      setStorageState("实时断开", "error");
      scheduleRealtimeReconnect();
    }
  }, RECONNECT_DELAY_MS);
}

function handleRealtimePayload(payload) {
  reminderChanged(payload);
  if (payload.eventType === "DELETE") {
    const deletedDate = payload.old.booking_date;
    if (deletedDate && deletedDate !== selectedDate) {
      return;
    }
    bookings = bookings.filter((item) => item.id !== payload.old.id);
  } else if (payload.new) {
    const nextBooking = fromSupabaseRow(payload.new);
    if (nextBooking.date !== selectedDate) {
      return;
    }
    const original = bookings.find((item) => item.id === nextBooking.id);
    upsertBooking(nextBooking);
    if (original && original.end > nextBooking.end && original.start === nextBooking.start) {
      const bench = getZoneBenches().find((item) => item.id === nextBooking.benchId);
      if (bench) {
        showScheduleNotice(`${bench.room} ${bench.position} · ${nextBooking.end}–${original.end} 已释放`);
      }
    }
  }

  bookingRevision++;
  markSynced();
  render();
}

function loadLocalBookings() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    saveLocalBookings([]);
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed;
    }
  } catch (error) {
    console.warn("Failed to parse saved bookings", error);
  }

  saveLocalBookings([]);
  return [];
}

function saveLocalBookings(nextBookings = bookings) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(nextBookings));
}

// Keep both zones in the shared snapshot so switching is immediate and subscribed reminders stay active.
function getZoneBenches(zone = selectedZone) {
  return zone === "all" ? benches : benches.filter((bench) => bench.id.startsWith(zone + "-"));
}

function getDayBookings() {
  const ids = new Set(getZoneBenches().map((bench) => bench.id));
  return bookings.filter((item) => item.date === selectedDate && ids.has(item.benchId)).sort(compareBookings);
}

function changeZone(zone) {
  if (zone === selectedZone) return;
  selectedZone = zone;
  try {
    localStorage.setItem(ZONE_KEY, zone);
  } catch {
    // A blocked storage preference should not prevent switching.
  }
  selectedBenchFilter = "all";
  expandedBenches.clear();
  clearQuickDuration(true);
  clearMessage();
  elements.scheduleNotice.textContent = "";
  fillBenchOptions();
  render();
}

function fillBenchOptions() {
  const zoneBenches = getZoneBenches();
  const label = zoneLabels[selectedZone];
  elements.zoneButtons.forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.zone === selectedZone));
  });
  elements.formTitle.textContent = `新增预约 · ${label}`;
  elements.goToForm.textContent = `预约${label}细胞台`;
  elements.benchTotal.textContent = zoneBenches.length;
  elements.copyDayButton.title = `复制${label}当天预约`;
  elements.benchSelect.innerHTML = "";
  elements.benchFilter.innerHTML = "";

  const allOption = document.createElement("option");
  allOption.value = "all";
  allOption.textContent = "全部细胞台";
  elements.benchFilter.append(allOption);

  zoneBenches.forEach((bench) => {
    const option = document.createElement("option");
    option.value = bench.id;
    option.textContent = `${bench.room} ${bench.position}`;
    elements.benchSelect.append(option);

    const filterOption = option.cloneNode(true);
    elements.benchFilter.append(filterOption);
  });
}

function fillStartTimeOptions(startMinutes = 0, endMinutes = DAY_END - 30) {
  elements.startTime.innerHTML = "";
  const safeStart = Math.max(0, startMinutes);

  for (let minutes = safeStart; minutes <= endMinutes; minutes += 30) {
    const option = document.createElement("option");
    option.value = minutesToTime(minutes);
    option.textContent = minutesToTime(minutes);
    elements.startTime.append(option);
  }
}

async function handleSubmit(event) {
  event.preventDefault();
  if (elements.submitButton.disabled) return;
  updateQuickDuration();

  const nextBooking = {
    id: createId(),
    benchId: elements.benchSelect.value,
    date: elements.bookingDate.value,
    person: elements.personInput.value.trim(),
    start: selectedStartTime(),
    createdAt: new Date().toISOString(),
  };

  nextBooking.end = calculateEndTime(nextBooking.start, elements.durationSelect.value);
  const validation = validateBooking(nextBooking, elements.startTime.value === "now");
  if (!validation.ok) {
    showMessage(validation.message, "error");
    return;
  }

  const warning = sharingWarning();
  if (warning && !window.confirm(warning)) return;
  setBusy(true);
  elements.zoneButtons.forEach((button) => { button.disabled = true; });
  try {
    const result = await saveNewBooking(nextBooking, Boolean(warning));
    if (!result.ok) {
      showMessage(result.message, "error");
      return;
    }
    try {
      localStorage.setItem(NAME_KEY, nextBooking.person);
    } catch {
      // Remembering a name is optional.
    }
    trackReminder(result.item);
  } catch (error) {
    showMessage(dataMode === "local" ? "本机保存失败，请检查浏览器存储空间。" : unconfirmedSave(warning), "error");
    return;
  } finally {
    setBusy(false);
    elements.zoneButtons.forEach((button) => { button.disabled = false; });
  }

  if (selectedDate === nextBooking.date) {
    expandedBenches.add(nextBooking.benchId);
    clearQuickDuration(true);
    setActiveDate(selectedDate);
  }
  elements.personInput.value = nextBooking.person;
  if (dataMode === "supabase") {
    showMessage(`${nextBooking.start}–${nextBooking.end} 已保存到共享预约表。`, "success");
  } else {
    showMessage("仅保存在本机，其他人看不到。请联网后刷新，再提交共享预约。", "error");
  }
  render();
}

async function saveNewBooking(nextBooking, alreadyWarned) {
  if (dataMode === "supabase") {
    const { data, error } = await supabaseClient
      .from(TABLE_NAME)
      .insert(toSupabaseRow(nextBooking))
      .select()
      .single();

    if (error) {
      return { ok: false, message: error.code ? mapDatabaseError(error) : unconfirmedSave(alreadyWarned) };
    }

    bookingRevision++;
    const item = fromSupabaseRow(data);
    if (item.date === selectedDate) upsertBooking(item);
    markSynced();
    return { ok: true, item };
  }

  const nextBookings = [...bookings, nextBooking];
  saveLocalBookings(nextBookings);
  bookings = nextBookings;
  return { ok: true, item: nextBooking };
}

function validateBooking(nextBooking, startNow = false) {
  if (!nextBooking.date || !nextBooking.benchId || !nextBooking.person || !nextBooking.start || !nextBooking.end) {
    return { ok: false, message: "请把日期、细胞台、姓名、开始时间和使用时长填写完整。" };
  }

  if (nextBooking.person.length > 40) {
    return { ok: false, message: "预约人姓名请控制在 40 个字符以内。" };
  }

  const start = timeToMinutes(nextBooking.start);
  const end = timeToMinutes(nextBooking.end);
  const today = getBeijingDate();
  if (nextBooking.date < today) {
    return { ok: false, message: "不能预约已经过去的日期。" };
  }

  const nextBookableStart = startNow ? timeToMinutes(beijingMinute()) : getNextBookableStartMinutes();
  if (nextBooking.date === today && nextBookableStart > DAY_END - 30) {
    return { ok: false, message: "今天已无可预约时段，请预约明天。" };
  }

  if (nextBooking.date === today && start < nextBookableStart) {
    return { ok: false, message: `不能预约已经过去的时间，请选择 ${minutesToTime(nextBookableStart)} 之后。` };
  }

  if (!startNow && start % 30 !== 0) {
    return { ok: false, message: "开始时间请按半小时选择，例如 09:00 或 09:30。" };
  }

  if (end <= start) {
    return { ok: false, message: "使用时长至少需要 30 分钟。" };
  }

  if (end - start < 30) {
    return { ok: false, message: "一次预约最少 30 分钟。" };
  }

  if (end > DAY_END) {
    return { ok: false, message: "预约不能跨到第二天，请缩短使用时长或提前开始。" };
  }

  const conflict = findConflict(nextBooking);
  if (conflict) {
    return {
      ok: false,
      message: `与 ${conflict.person} 的 ${conflict.start}-${conflict.end} 预约冲突。`,
    };
  }

  return { ok: true };
}

function findConflict(nextBooking) {
  const start = timeToMinutes(nextBooking.start);
  const end = timeToMinutes(nextBooking.end);

  return bookings.find((existing) => {
    if (existing.id === nextBooking.id || existing.date !== nextBooking.date || existing.benchId !== nextBooking.benchId) {
      return false;
    }

    const existingStart = timeToMinutes(existing.start);
    const existingEnd = timeToMinutes(existing.end);
    return start < existingEnd && end > existingStart;
  });
}

async function handleDateChange(event) {
  await changeDate(event.target.value || getBeijingDate());
}

async function changeDate(nextDate) {
  autoFollowToday = nextDate === getBeijingDate();
  setActiveDate(nextDate);
  clearMessage();

  if (dataMode === "supabase" && supabaseClient) {
    try {
      setStorageState("同步中", "loading");
      render();
      await fetchRemoteBookings();
      updateSharedState();
    } catch (error) {
      console.warn("Date refresh failed", error);
      setStorageState("同步异常", "error");
      showMessage("当前日期数据刷新失败，请检查网络后重试。", "error");
    }
  }

  render();
}

function handleBenchFilterChange(event) {
  selectedBenchFilter = event.target.value || "all";
  if (selectedBenchFilter !== "all" && selectedBenchFilter !== elements.benchSelect.value) {
    clearQuickDuration(true);
    elements.benchSelect.value = selectedBenchFilter;
    clearMessage();
  }
  render();
}

function render() {
  const dayBookings = getDayBookings();
  const visibleBenches = getVisibleBenches();
  const today = selectedDate === getBeijingDate();
  const waiting = dataMode === "loading" || (dataMode === "supabase" && loadedDate !== selectedDate);
  const now = timeToMinutes(beijingMinute());
  updateQuickDuration();
  const chosenStart = selectedStartTime();
  const chosenEnd = calculateEndTime(chosenStart, elements.durationSelect.value);
  const slotAvailability = getSlotAvailability(chosenStart, chosenEnd);

  updateZoneAvailability();
  elements.copyDayButton.disabled = waiting;
  elements.daySummary.textContent = waiting ? "共享数据待同步" : `共 ${dayBookings.length} 条预约`;
  elements.freeCount.textContent = waiting ? "–" : slotAvailability.countText;
  elements.freeBenchList.textContent = waiting ? "尚未获取这一天的共享预约。" : slotAvailability.message;
  elements.slotPreview.textContent = !chosenStart ? "今天已无可预约时段" :
    timeToMinutes(chosenEnd) > DAY_END ? "所选时长已超出当天" : `预约时段　${chosenStart} – ${chosenEnd}`;
  elements.scheduleGrid.replaceChildren(...visibleBenches.map((bench) => {
    const rows = dayBookings.filter((item) => item.benchId === bench.id);
    return renderBench(bench, rows, today, now, waiting);
  }));
  updateExpandLabel();
  if (elements.editDialog.open && !editSaving) updateEditPreview();
}

function updateExpandLabel() {
  const allOpen = getVisibleBenches().every((bench) => expandedBenches.has(bench.id));
  elements.expandAll.textContent = allOpen ? "收起全部" : "展开全部";
}

function getVisibleBenches() {
  return getZoneBenches().filter((bench) => selectedBenchFilter === "all" || bench.id === selectedBenchFilter);
}

function occupiedBenchIds(startMinutes, endMinutes) {
  return new Set(bookings.filter((item) =>
    item.date === selectedDate && startMinutes < timeToMinutes(item.end) && endMinutes > timeToMinutes(item.start)
  ).map((item) => item.benchId));
}

function nextZoneOpening(zoneBenches, from, duration, step) {
  let earliest = null;
  for (const bench of zoneBenches) {
    const rows = bookings
      .filter((item) => item.date === selectedDate && item.benchId === bench.id)
      .sort(compareBookings);
    let candidate = from;
    let until = DAY_END;
    for (const row of rows) {
      const end = timeToMinutes(row.end);
      if (end <= candidate) continue;
      const start = timeToMinutes(row.start);
      if (candidate + duration <= start) {
        until = start;
        break;
      }
      // Advance past each conflict, including back-to-back bookings on this bench.
      candidate = Math.ceil(end / step) * step;
    }
    if (candidate + duration > DAY_END) continue;
    if (!earliest || candidate < earliest.start || (candidate === earliest.start && until > earliest.until)) {
      earliest = { start: candidate, until };
    }
  }
  return earliest;
}

function nextOpeningLabel(zoneBenches, current, now, start, end) {
  // Today shows actual downtime to the minute. Advance bookings use the form's half-hour grid.
  const opening = current
    ? nextZoneOpening(zoneBenches, timeToMinutes(beijingMinute(now)), 1, 1)
    : nextZoneOpening(zoneBenches, timeToMinutes(start), timeToMinutes(end) - timeToMinutes(start), 30);
  if (!opening) return current ? "今日已满" : "无后续时段";
  const time = minutesToTime(opening.start);
  if (!current) return `${time} 可约`;
  const minutes = opening.until - opening.start;
  return minutes < 30 ? `${time} 空 ${minutes} 分钟` : `${time} 起空闲`;
}

function updateZoneAvailability() {
  const state = elements.scheduleGrid.dataset.connection;
  const synced = state === "online" && loadedDate === selectedDate;
  elements.currentCounts.hidden = !synced;
  const now = new Date();
  const today = getBeijingDate(now);
  const current = selectedDate === today;
  const start = selectedStartTime();
  const end = calculateEndTime(start, elements.durationSelect.value);
  const futureSlot = selectedDate > today && start && end && end > start && timeToMinutes(end) <= DAY_END;

  // Count both zones from the same snapshot, even when the list is filtered to one bench.
  let occupied;
  if (current) {
    occupied = new Set(bookings.filter((item) => bookingPhase(item, now) === "active").map((item) => item.benchId));
  } else if (futureSlot) {
    occupied = occupiedBenchIds(timeToMinutes(start), timeToMinutes(end));
  }

  elements.currentCounts.textContent = futureSlot ? `所选时段 ${start}–${end}` : "";
  elements.zoneButtons.forEach((button) => {
    const zone = button.dataset.zone;
    const zoneBenches = getZoneBenches(zone);
    const total = zoneBenches.length;
    const status = button.querySelector(".zone-count");
    let availability = "unknown";
    let label = `共 ${total} 台`;
    if (!synced) {
      label = state === "error" || state === "local" ? "未同步" : "待同步";
    } else if (selectedDate > today && !futureSlot) {
      label = "时段无效";
    }
    if (occupied) {
      const free = zoneBenches.filter((bench) => !occupied.has(bench.id)).length;
      if (synced) {
        label = `${current ? "空闲" : "可约"} ${free}/${total}`;
        availability = free === 0 ? "full" : "free";
      }
      if (current && zone === selectedZone) {
        elements.currentCounts.textContent = `空闲 ${free} 台 · 使用中 ${total - free} 台`;
      }
    }
    button.dataset.availability = availability;
    status.textContent = label;
    button.querySelector(".zone-opening").textContent = availability === "full"
      ? nextOpeningLabel(zoneBenches, current, now, start, end)
      : "";
  });
}

function getSlotAvailability(start, end) {
  if (!start || !end) {
    return { countText: "-", message: selectedDate === getBeijingDate() ? "今天已无可预约时段" : "选择开始时间和使用时长后显示" };
  }

  const startMinutes = timeToMinutes(start);
  const endMinutes = timeToMinutes(end);
  const startNow = elements.startTime.value === "now";
  if (!startNow && selectedDate === getBeijingDate() && startMinutes < getNextBookableStartMinutes()) {
    return { countText: "-", message: `请选择 ${minutesToTime(getNextBookableStartMinutes())} 之后的时段` };
  }

  if (!startNow && startMinutes % 30 !== 0) {
    return { countText: "-", message: "开始时间请按半小时选择" };
  }

  if (endMinutes <= startMinutes || endMinutes > DAY_END) {
    return { countText: "0", message: "所选时长超出当天，请缩短时长" };
  }

  const occupied = occupiedBenchIds(startMinutes, endMinutes);
  const freeBenches = getZoneBenches().filter((bench) => !occupied.has(bench.id));

  if (freeBenches.length === 0) {
    return { countText: "0", message: `${start}-${end} 全部已占用` };
  }

  const selectedBench = benches.find((bench) => bench.id === elements.benchSelect.value);
  const selectedIsFree = selectedBench ? freeBenches.some((bench) => bench.id === selectedBench.id) : false;
  const statusText = selectedBench && !selectedIsFree ? "当前选择已占用；空闲：" : "当前选择可用；空闲：";

  return {
    countText: String(freeBenches.length),
    message: `${start}-${end} ${statusText}${freeBenches.map((bench) => `${bench.room} ${bench.position}`).join("、")}`,
  };
}

function formatMinutes(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours && `${hours}小时`, rest && `${rest}分钟`].filter(Boolean).join("") || "0分钟";
}

// Each interval is half-open. The next booking may begin at exactly our chosen end.
function freeUntil(benchBookings, from) {
  let until = DAY_END;
  for (const item of benchBookings) {
    if (timeToMinutes(item.end) <= from) continue;
    const start = timeToMinutes(item.start);
    if (start <= from) return from;
    until = Math.min(until, start);
  }
  return until;
}

function focusBookingForm() {
  if (!elements.personInput.value) elements.personInput.focus({ preventScroll: true });
  document.querySelector("#bookingPanel").scrollIntoView({ block: "start" });
}

function clearQuickDuration(reset = false) {
  const select = elements.durationSelect;
  const custom = select.querySelector("[data-quick]");
  if (custom && (reset || !custom.selected)) {
    const selected = custom.selected;
    custom.remove();
    if (selected) select.value = "60";
  }
  delete select.dataset.quickEnd;
}

function updateQuickDuration() {
  const select = elements.durationSelect;
  if (!select.dataset.quickEnd) return;
  const minutes = Number(select.dataset.quickEnd) - timeToMinutes(selectedStartTime());
  if (!Number.isFinite(minutes) || minutes < 30) {
    clearQuickDuration(true);
    return;
  }
  const value = String(Math.min(60, minutes));
  const old = select.querySelector("[data-quick]");
  if (old && old.value !== value) old.remove();
  if (!Array.from(select.options).some((option) => option.value === value)) {
    const custom = new Option(formatMinutes(Number(value)), value);
    custom.dataset.quick = "true";
    select.add(custom, select.options[1]);
  }
  select.value = value;
}

function quickBook(bench) {
  const today = getBeijingDate();
  if (selectedDate < today) return;
  const rows = bookings.filter((item) => item.date === selectedDate && item.benchId === bench.id);
  const now = selectedDate === today;
  const start = now ? timeToMinutes(beijingMinute()) : timeToMinutes(selectedStartTime() || "00:00");
  const end = freeUntil(rows, start);
  if (end - start < 30) {
    showScheduleNotice("这一时段已不足 30 分钟，请重新选择。");
    render();
    return;
  }
  clearMessage();
  clearQuickDuration(true);
  elements.benchSelect.value = bench.id;
  if (now) {
    syncStartTimeForActiveDate();
    elements.startTime.value = "now";
  }
  elements.durationSelect.dataset.quickEnd = String(end);
  render();
  focusBookingForm();
}

function renderBench(bench, rows, today, now, waiting) {
  const node = elements.benchTemplate.content.firstElementChild.cloneNode(true);
  const toggle = node.querySelector(".bench-toggle");
  const action = node.querySelector(".quick-book");
  const list = node.querySelector(".booking-list");
  const title = node.querySelector(".bench-title");
  const status = node.querySelector(".bench-status");
  const detail = node.querySelector(".bench-detail");
  const fullName = `${bench.room} ${bench.position}`;
  title.textContent = bench.room.replace("细胞房", "") + " · " + bench.position;
  title.title = fullName;
  node.querySelector(".bench-count").textContent = `${rows.length} 条预约`;
  const active = rows.find((item) => bookingPhase(item) === "active");
  const past = selectedDate < getBeijingDate();
  const from = today ? now : timeToMinutes(selectedStartTime() || "00:00");
  const until = freeUntil(rows, from);
  const minutes = until - from;
  const available = !waiting && !past && minutes >= 30;
  if (waiting) {
    node.querySelector(".bench-count").textContent = "待同步";
    status.textContent = "空闲情况未知";
    action.disabled = true;
    toggle.disabled = true;
  } else if (past) {
    status.textContent = "历史预约";
    detail.textContent = rows.length ? "查看使用记录" : "当日无预约";
  } else if (active) {
    status.classList.add("in-use");
    status.textContent = `使用中 · 至 ${active.end}`;
    detail.textContent = active.person;
    detail.title = active.person;
  } else if (today) {
    status.classList.add("free");
    status.textContent = `空闲至 ${minutesToTime(until)}`;
    detail.textContent = minutes >= 30 ? `还可用 ${formatMinutes(minutes)}` : `仅剩 ${minutes} 分钟`;
  } else {
    status.classList.add(available ? "free" : "in-use");
    status.textContent = available ? (rows.length ? "可预约" : "全天空闲") : "当前选择不可约";
    detail.textContent = available ? `${minutesToTime(from)}–${minutesToTime(until)}` : "请查看其他时段";
  }
  const timeline = node.querySelector(".timeline");
  if (today) timeline.style.setProperty("--now", `${now / DAY_END * 100}%`);
  rows.forEach((item) => {
    timeline.append(renderTimelineBlock(item, bench));
    list.append(renderBookingItem(item));
  });
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = waiting ? "尚未获取这一天的预约。" : "当前日期暂无预约";
    list.append(empty);
  }
  list.id = "bookings-" + bench.id;
  toggle.setAttribute("aria-controls", list.id);
  toggle.setAttribute("aria-label", `${fullName}，${status.textContent}，${detail.textContent}，${rows.length} 条预约，展开或收起`);
  function applyExpanded() {
    const open = expandedBenches.has(bench.id);
    toggle.setAttribute("aria-expanded", String(open));
    node.classList.toggle("expanded", open);
    list.hidden = !open;
    action.textContent = available ? (today ? "立即预约" : "预约此台") : (open ? "收起明细" : "查看预约");
  }
  function toggleList() {
    if (expandedBenches.has(bench.id)) expandedBenches.delete(bench.id);
    else expandedBenches.add(bench.id);
    applyExpanded();
    updateExpandLabel();
  }
  applyExpanded();
  action.classList.add(available ? "book-now" : "view-bookings");
  action.addEventListener("click", available ? () => quickBook(bench) : toggleList);
  toggle.addEventListener("click", toggleList);
  return node;
}

function renderTimelineBlock(item, bench) {
  const block = document.createElement("div");
  const start = clamp(timeToMinutes(item.start), DAY_START, DAY_END);
  const end = clamp(timeToMinutes(item.end), DAY_START, DAY_END);
  const left = ((start - DAY_START) / DAY_RANGE) * 100;
  const width = ((end - start) / DAY_RANGE) * 100;
  block.className = "timeline-block";
  block.style.left = `${left.toFixed(3)}%`;
  block.style.width = `max(1px, ${width.toFixed(3)}%)`;
  block.style.setProperty("--block-color", bench.color);
  block.title = `${item.person} ${item.start}-${item.end}`;
  return block;
}

function renderBookingItem(item) {
  const node = elements.bookingTemplate.content.firstElementChild.cloneNode(true);
  node.querySelector(".booking-time").textContent = `${item.start}-${item.end}`;
  node.querySelector(".booking-person").textContent = item.person;
  bindReminderButton(node.querySelector(".reminder-booking"), item);
  const editButton = node.querySelector(".edit-booking");
  if (bookingPhase(item) === "ended" || (dataMode === "supabase" && !remoteEditingAvailable)) {
    editButton.remove();
  } else {
    editButton.setAttribute("aria-label", `修改时间，${item.person} ${item.start}–${item.end}`);
    editButton.addEventListener("click", () => openBookingEditor(item));
  }
  node.querySelector(".delete-booking").addEventListener("click", () => deleteBooking(item.id));
  return node;
}

function showScheduleNotice(text) {
  clearTimeout(noticeTimer);
  elements.scheduleNotice.textContent = text;
  noticeTimer = window.setTimeout(() => { elements.scheduleNotice.textContent = ""; }, 5500);
}

function openBookingEditor(item) {
  const bench = benches.find((entry) => entry.id === item.benchId);
  if (!bench || bookingPhase(item) === "ended") {
    render();
    showScheduleNotice("这条预约已结束。");
    return;
  }

  elements.scheduleNotice.textContent = "";
  editingBooking = item;
  finishOnSave = false;
  elements.editBench.textContent = `${bench.room} ${bench.position} · ${item.person}`;
  elements.editOriginal.textContent = `${item.date}　原时段 ${item.start}–${item.end}`;
  elements.editStart.value = item.start;
  // A native time picker represents midnight as 00:00.
  elements.editEnd.value = item.end === "24:00" ? "00:00" : item.end;
  updateEditPreview();
  elements.editDialog.showModal();
}

function showEditMessage(message, type = "") {
  elements.editMessage.className = `form-message ${type}`;
  elements.editMessage.textContent = message;
}

function updateEditPreview() {
  const item = editingBooking;
  elements.saveEdit.disabled = true;
  const phase = bookingPhase(item);
  elements.editStart.disabled = phase !== "future";
  elements.finishNow.hidden = phase !== "active";
  const current = bookings.find((entry) => entry.id === item.id);
  if (!current || current.start !== item.start || current.end !== item.end) {
    showEditMessage("这条预约已被修改或删除，请关闭窗口查看最新预约。", "error");
    return null;
  }
  if (phase === "ended") {
    showEditMessage("这条预约已结束，无法修改。", "error");
    return null;
  }
  if (finishOnSave) elements.editEnd.value = beijingMinute();
  const start = elements.editStart.value;
  const end = elements.editEnd.value === "00:00" && !finishOnSave ? "24:00" : elements.editEnd.value;
  const updated = { ...item, start, end };
  const duration = timeToMinutes(end) - timeToMinutes(start);
  const conflict = findConflict(updated);
  let error;
  if (!start || !end) {
    error = "请填写完整的起止时间。";
  } else if (phase === "active" && start !== item.start) {
    error = "预约已开始，请关闭窗口重新打开，只调整结束时间。";
  } else if (phase === "future" && item.date === getBeijingDate() && start < beijingMinute()) {
    error = "开始时间不能早于当前北京时间。";
  } else if (duration <= 0) {
    error = finishOnSave ? "预约刚开始，请满 1 分钟后再结束。" : "结束时间必须晚于开始时间。";
  } else if (phase === "future" && duration < 30) {
    error = "未开始的预约至少需要 30 分钟。";
  } else if (conflict) {
    error = `与 ${conflict.person} 的 ${conflict.start}–${conflict.end} 预约冲突，请换个时间。`;
  }
  if (error) {
    showEditMessage(error, "error");
    return null;
  }

  if (start === item.start && end === item.end) {
    const hint = phase === "active" ? "已开始，可调整结束时间或点「现在结束」。" : "可调整开始和结束时间，最少预约 30 分钟。";
    showEditMessage(`请只修改自己的预约。${hint}${end === "24:00" ? "结束时间 00:00 表示当天 24:00。" : ""}`);
    return null;
  }
  const release = end < item.end && start === item.start ? `，将释放 ${end}–${item.end}` : "";
  elements.saveEdit.disabled = false;
  showEditMessage(`保存后为 ${start}–${end}${release}。`, "success");
  return updated;
}

async function handleEditSubmit(event) {
  event.preventDefault();
  if (!editingBooking || editSaving) return;
  if (dataMode === "local") bookings = loadLocalBookings();
  const original = editingBooking;
  const updated = updateEditPreview();
  if (!updated) return;
  const warning = sharingWarning();
  if (warning && !window.confirm(warning)) return;

  editSaving = true;
  elements.saveEdit.disabled = elements.cancelEdit.disabled = elements.finishNow.disabled = elements.extendBooking.disabled = true;
  elements.editStart.disabled = elements.editEnd.disabled = true;
  elements.saveEdit.textContent = "保存中…";
  try {
    let saved = updated;
    if (dataMode === "supabase") {
      const { data, error } = await supabaseClient.rpc("edit_booking_time", {
        p_id: original.id,
        p_old_start: original.start,
        p_old_end: original.end,
        p_start: updated.start,
        p_end: updated.end,
        p_finish_now: finishOnSave,
      }).maybeSingle();
      if (error) {
        const message = error.code === "PGRST202"
          ? "共享库还未开通修改时间，原预约已保留。"
          : error.code ? mapDatabaseError(error) : unconfirmedSave(warning);
        showEditMessage(message, "error");
        return;
      }
      if (!data) {
        await fetchRemoteBookings();
        render();
        showEditMessage("预约已结束、被修改或被删除。请关闭窗口查看最新预约。", "error");
        return;
      }
      saved = fromSupabaseRow(data);
      markSynced();
    } else {
      saveLocalBookings(bookings.map((item) => item.id === original.id ? updated : item));
    }

    // A newer live change can arrive before the response to this request.
    const current = bookings.find((item) => item.id === original.id);
    if (current && current.start === original.start && current.end === original.end) {
      bookingRevision++;
      upsertBooking(saved);
    }
    reminderChanged({ new: { ...toSupabaseRow(saved), id: saved.id, created_at: saved.createdAt } });
    elements.editDialog.close();
    render();
    const confirmation = dataMode === "supabase" ? "已保存到共享预约表" : "仅保存在本机，其他人看不到";
    const released = dataMode === "supabase" && saved.end < original.end && saved.start === original.start
      ? `，${saved.end}–${original.end} 已释放` : "";
    showScheduleNotice(`${confirmation} · ${saved.start}–${saved.end}${released}`);
  } catch (error) {
    console.warn("Unable to confirm booking edit", error);
    showEditMessage(dataMode === "local" ? "本机保存失败，请检查浏览器存储空间。" : unconfirmedSave(warning), "error");
  } finally {
    editSaving = false;
    elements.saveEdit.disabled = elements.cancelEdit.disabled = elements.finishNow.disabled = elements.extendBooking.disabled = false;
    elements.editEnd.disabled = false;
    elements.editStart.disabled = bookingPhase(original) !== "future";
    elements.saveEdit.textContent = "保存修改";
  }
}

async function copyCurrentDay() {
  const dayBookings = getDayBookings();
  const label = zoneLabels[selectedZone];
  const lines = [`${label}细胞房超净台预约`, formatDate(selectedDate), ""];
  getZoneBenches().forEach((bench) => {
    const items = dayBookings.filter((item) => item.benchId === bench.id);
    lines.push(`${bench.room} ${bench.position}`);
    if (items.length === 0) {
      lines.push("暂无预约");
    } else {
      items.forEach((item) => lines.push(`${item.start}-${item.end} ${item.person}`));
    }
    lines.push("");
  });

  const text = lines.join("\n").trim();
  try {
    await navigator.clipboard.writeText(text);
    showScheduleNotice(`已复制${label}当天预约表。`);
  } catch (error) {
    console.warn("Clipboard failed", error);
    showScheduleNotice("浏览器未允许复制，请手动选中页面内容复制。");
  }
}

async function handleExport() {
  const range = getExportRange();
  if (!range.ok) {
    showExportMessage(range.message, "error");
    return;
  }

  setExportBusy(true);
  clearExportMessage();

  try {
    const exportBookings = await fetchExportBookings(range);
    const sheets = buildExportWorkbookSheets(exportBookings, range);
    const fileName = buildExportFileName(range);
    downloadXlsx(sheets, fileName);

    if (exportBookings.length === 0) {
      showExportMessage("Excel 已导出；所选范围内没有预约记录，使用率为 0%。", "success");
    } else {
      showExportMessage(`已导出 Excel：${exportBookings.length} 条预约记录，并包含区间使用率柱状图。`, "success");
    }
  } catch (error) {
    console.error("Export failed", error);
    showExportMessage("导出失败，请检查网络后重试。", "error");
  } finally {
    setExportBusy(false);
  }
}

async function handleCsvExport() {
  const range = getExportRange();
  if (!range.ok) {
    showExportMessage(range.message, "error");
    return;
  }

  setExportBusy(true);
  clearExportMessage();

  try {
    const exportBookings = await fetchExportBookings(range);
    const rows = buildCsvRows(exportBookings, range);
    const fileName = buildCsvFileName(range);
    downloadCsv(rows, fileName);

    if (exportBookings.length === 0) {
      showExportMessage("CSV 已导出；所选范围内没有预约记录，使用率为 0%。", "success");
    } else {
      showExportMessage(`已导出 CSV：${exportBookings.length} 条预约记录，并统计每日每台使用率。`, "success");
    }
  } catch (error) {
    console.error("CSV export failed", error);
    showExportMessage("CSV 导出失败，请检查网络后重试。", "error");
  } finally {
    setExportBusy(false);
  }
}

function getExportRange() {
  const startDate = elements.exportStartDate.value;
  const endDate = elements.exportEndDate.value;
  const startTime = elements.exportStartTime.value;
  const endTime = elements.exportEndTime.value;

  if (!startDate || !endDate || !startTime || !endTime) {
    return { ok: false, message: "请填写完整的导出日期和时间范围。" };
  }

  if (endDate < startDate) {
    return { ok: false, message: "结束日期不能早于开始日期。" };
  }

  if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
    return { ok: false, message: "结束时间必须晚于开始时间。" };
  }

  return { ok: true, zone: elements.exportZone.value, startDate, endDate, startTime, endTime };
}

async function fetchExportBookings(range) {
  let sourceBookings = [];
  const benchIds = getZoneBenches(range.zone).map((bench) => bench.id);

  if (dataMode === "supabase" && supabaseClient) {
    const { data, error } = await supabaseClient
      .from(TABLE_NAME)
      .select("id,bench_id,booking_date,start_time,end_time,person,created_at")
      .in("bench_id", benchIds)
      .gte("booking_date", range.startDate)
      .lte("booking_date", range.endDate)
      .order("booking_date", { ascending: true })
      .order("start_time", { ascending: true })
      .limit(5000);

    if (error) {
      throw error;
    }

    sourceBookings = data.map(fromSupabaseRow);
  } else {
    sourceBookings = loadLocalBookings();
  }

  return sourceBookings
    .filter((item) => {
      return benchIds.includes(item.benchId) && item.date >= range.startDate && item.date <= range.endDate && bookingOverlapsTimeRange(item, range);
    })
    .sort(compareBookings);
}

function bookingOverlapsTimeRange(item, range) {
  const bookingStart = timeToMinutes(item.start);
  const bookingEnd = timeToMinutes(item.end);
  const rangeStart = getExportStartMinutes(range);
  const rangeEnd = getExportEndMinutes(range);
  return bookingStart < rangeEnd && bookingEnd > rangeStart;
}

function getExportStartMinutes(range) {
  return timeToMinutes(range.startTime);
}

function getExportEndMinutes(range) {
  return range.endTime === "23:59" ? DAY_END : timeToMinutes(range.endTime);
}

function compareBookings(a, b) {
  if (a.date !== b.date) {
    return a.date.localeCompare(b.date);
  }

  if (a.benchId !== b.benchId) {
    return benches.findIndex((bench) => bench.id === a.benchId) - benches.findIndex((bench) => bench.id === b.benchId);
  }

  return timeToMinutes(a.start) - timeToMinutes(b.start);
}

function buildExportRows(exportBookings) {
  const rows = [["日期", "细胞房", "位置", "细胞台", "开始时间", "结束时间", "预约人", "创建时间"]];

  exportBookings.forEach((item) => {
    const bench = benches.find((candidate) => candidate.id === item.benchId);
    const room = bench ? bench.room : item.benchId;
    const position = bench ? bench.position : "";
    rows.push([
      item.date,
      room,
      position,
      `${room} ${position}`.trim(),
      item.start,
      item.end,
      item.person,
      formatCreatedAt(item.createdAt),
    ]);
  });

  return rows;
}

function buildExportWorkbookSheets(exportBookings, range) {
  const summaryRows = buildPeriodUtilizationRows(exportBookings, range, { format: "workbook" });
  const summaryDataStartRow = 4;
  const summaryDataEndRow = summaryRows.length;

  return [
    {
      name: "区间汇总",
      rows: summaryRows,
      headerRows: [3],
      autoFilterRow: 3,
      columnWidths: [16, 10, 22, 12, 12, 18, 18, 14],
      chart: {
        title: `${zoneLabels[range.zone]}细胞台使用率`,
        seriesName: "统计窗口使用率",
        categoryColumn: 3,
        valueColumn: 7,
        startRow: summaryDataStartRow,
        endRow: summaryDataEndRow,
      },
    },
    {
      name: "每日使用率",
      rows: buildUtilizationRows(exportBookings, range, { format: "workbook" }),
      headerRows: [1],
      autoFilterRow: 1,
      columnWidths: [14, 16, 10, 22, 12, 12, 16, 16, 14],
    },
    {
      name: "预约明细",
      rows: buildExportRows(exportBookings),
      headerRows: [1],
      autoFilterRow: 1,
      columnWidths: [14, 16, 10, 22, 12, 12, 14, 24],
    },
  ];
}

function buildCsvRows(exportBookings, range) {
  return [
    ["预约明细"],
    ...buildExportRows(exportBookings),
    [],
    ["所选区间每台使用率"],
    ...buildPeriodUtilizationRows(exportBookings, range),
    [],
    ["每日每台使用率"],
    ...buildUtilizationRows(exportBookings, range),
  ];
}

function buildPeriodUtilizationRows(exportBookings, range, options = {}) {
  const workbookMode = options.format === "workbook";
  const dateCount = getDateRange(range.startDate, range.endDate).length;
  const windowMinutes = getExportEndMinutes(range) - getExportStartMinutes(range);
  const totalWindowMinutes = windowMinutes * dateCount;
  const totalDayMinutes = DAY_RANGE * dateCount;
  const usageMap = buildBenchUsageMap(exportBookings, range);
  const rows = [];

  if (workbookMode) {
    rows.push(["日期范围", `${range.startDate} 至 ${range.endDate}`, "每天统计时间", `${range.startTime}-${range.endTime}`, "统计天数", numberCell(dateCount)]);
    rows.push([]);
  }

  rows.push(["细胞房", "位置", "细胞台", "使用分钟", "使用小时", "统计窗口可用分钟", "统计窗口使用率", "全天使用率"]);

  getZoneBenches(range.zone).forEach((bench) => {
    const usedMinutes = usageMap.get(bench.id) || 0;
    rows.push(
      buildUtilizationDataRow({
        date: null,
        bench,
        usedMinutes,
        windowMinutes: totalWindowMinutes,
        dayMinutes: totalDayMinutes,
        workbookMode,
      }),
    );
  });

  return rows;
}

function buildUtilizationRows(exportBookings, range, options = {}) {
  const workbookMode = options.format === "workbook";
  const rows = [["日期", "细胞房", "位置", "细胞台", "使用分钟", "使用小时", "统计窗口分钟", "统计窗口使用率", "全天使用率"]];
  const usageMap = buildUsageMap(exportBookings, range);
  const windowMinutes = getExportEndMinutes(range) - getExportStartMinutes(range);

  getDateRange(range.startDate, range.endDate).forEach((date) => {
    getZoneBenches(range.zone).forEach((bench) => {
      const usedMinutes = usageMap.get(buildUsageKey(date, bench.id)) || 0;
      rows.push(
        buildUtilizationDataRow({
          date,
          bench,
          usedMinutes,
          windowMinutes,
          dayMinutes: DAY_RANGE,
          workbookMode,
        }),
      );
    });
  });

  return rows;
}

function buildUtilizationDataRow({ date, bench, usedMinutes, windowMinutes, dayMinutes, workbookMode }) {
  const textCells = [bench.room, bench.position, `${bench.room} ${bench.position}`.trim()];
  const numberCells = workbookMode
    ? [
        numberCell(usedMinutes),
        numberCell(usedMinutes / 60, XLSX_STYLE.NUMBER),
        numberCell(windowMinutes),
        percentCell(usedMinutes / windowMinutes),
        percentCell(usedMinutes / dayMinutes),
      ]
    : [
        usedMinutes,
        (usedMinutes / 60).toFixed(2),
        windowMinutes,
        formatPercent(usedMinutes / windowMinutes),
        formatPercent(usedMinutes / dayMinutes),
      ];

  return date ? [date, ...textCells, ...numberCells] : [...textCells, ...numberCells];
}

function buildUsageMap(exportBookings, range) {
  const usageMap = new Map();

  exportBookings.forEach((item) => {
    const usedMinutes = getBookingMinutesWithinRange(item, range);
    if (usedMinutes <= 0) {
      return;
    }

    const key = buildUsageKey(item.date, item.benchId);
    usageMap.set(key, (usageMap.get(key) || 0) + usedMinutes);
  });

  return usageMap;
}

function buildBenchUsageMap(exportBookings, range) {
  const usageMap = new Map();

  exportBookings.forEach((item) => {
    const usedMinutes = getBookingMinutesWithinRange(item, range);
    if (usedMinutes <= 0) {
      return;
    }

    usageMap.set(item.benchId, (usageMap.get(item.benchId) || 0) + usedMinutes);
  });

  return usageMap;
}

function getBookingMinutesWithinRange(item, range) {
  const bookingStart = clamp(timeToMinutes(item.start), DAY_START, DAY_END);
  const bookingEnd = clamp(timeToMinutes(item.end), DAY_START, DAY_END);
  const rangeStart = getExportStartMinutes(range);
  const rangeEnd = getExportEndMinutes(range);
  return Math.max(0, Math.min(bookingEnd, rangeEnd) - Math.max(bookingStart, rangeStart));
}

function buildUsageKey(date, benchId) {
  return `${date}::${benchId}`;
}

function getDateRange(startDate, endDate) {
  const dates = [];
  const current = new Date(`${startDate}T00:00:00Z`);
  const last = new Date(`${endDate}T00:00:00Z`);

  while (current <= last) {
    dates.push(current.toISOString().slice(0, 10));
    current.setUTCDate(current.getUTCDate() + 1);
  }

  return dates;
}

function formatPercent(value) {
  if (!Number.isFinite(value)) {
    return "0.00%";
  }

  return `${(value * 100).toFixed(2)}%`;
}

function numberCell(value, styleId = XLSX_STYLE.DEFAULT) {
  return {
    type: "number",
    value: Number.isFinite(value) ? value : 0,
    styleId,
  };
}

function percentCell(value) {
  return numberCell(Number.isFinite(value) ? value : 0, XLSX_STYLE.PERCENT);
}

function buildExportFileName(range) {
  return `${buildExportBaseName(range)}.xlsx`;
}

function buildCsvFileName(range) {
  return `${buildExportBaseName(range)}.csv`;
}

function buildExportBaseName(range) {
  const startTime = range.startTime.replace(":", "");
  const endTime = range.endTime.replace(":", "");
  return `cell-bench-bookings_${zoneLabels[range.zone]}_${range.startDate}_${range.endDate}_${startTime}-${endTime}`;
}

function downloadXlsx(sheetNameOrSheets, rowsOrFileName, maybeFileName) {
  const sheets = Array.isArray(sheetNameOrSheets) ? sheetNameOrSheets : [{ name: sheetNameOrSheets, rows: rowsOrFileName }];
  const fileName = Array.isArray(sheetNameOrSheets) ? rowsOrFileName : maybeFileName;
  const files = createXlsxFiles(sheets);
  const zipBytes = createStoredZip(files);
  const blob = new Blob([zipBytes], { type: XLSX_MIME });
  downloadBlob(blob, fileName);
}

function downloadCsv(rows, fileName) {
  const csvText = `\uFEFF${rowsToCsv(rows)}`;
  const blob = new Blob([csvText], { type: CSV_MIME });
  downloadBlob(blob, fileName);
}

function rowsToCsv(rows) {
  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n");
}

function escapeCsvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function createXlsxFiles(inputSheets) {
  const sheets = normalizeWorkbookSheets(inputSheets);
  let chartIndex = 0;

  sheets.forEach((sheet, index) => {
    sheet.sheetIndex = index + 1;
    if (sheet.chart) {
      chartIndex += 1;
      sheet.drawingId = chartIndex;
      sheet.chartId = chartIndex;
      sheet.drawingRelId = "rId1";
    }
  });

  return [
    {
      name: "[Content_Types].xml",
      content: createContentTypesXml(sheets),
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`,
    },
    {
      name: "docProps/app.xml",
      content: createAppPropertiesXml(sheets),
    },
    {
      name: "docProps/core.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>细胞房超净台预约记录</dc:title>
  <dc:creator>Cellroom Booking</dc:creator>
  <cp:lastModifiedBy>Cellroom Booking</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString()}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${new Date().toISOString()}</dcterms:modified>
</cp:coreProperties>`,
    },
    {
      name: "xl/workbook.xml",
      content: createWorkbookXml(sheets),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: createWorkbookRelationshipsXml(sheets),
    },
    {
      name: "xl/styles.xml",
      content: createStylesXml(),
    },
    ...sheets.flatMap((sheet) => {
      const files = [
        {
          name: `xl/worksheets/sheet${sheet.sheetIndex}.xml`,
          content: createWorksheetXml(sheet),
        },
      ];

      if (sheet.chart) {
        files.push(
          {
            name: `xl/worksheets/_rels/sheet${sheet.sheetIndex}.xml.rels`,
            content: createWorksheetRelationshipsXml(sheet),
          },
          {
            name: `xl/drawings/drawing${sheet.drawingId}.xml`,
            content: createDrawingXml(sheet),
          },
          {
            name: `xl/drawings/_rels/drawing${sheet.drawingId}.xml.rels`,
            content: createDrawingRelationshipsXml(sheet),
          },
          {
            name: `xl/charts/chart${sheet.chartId}.xml`,
            content: createChartXml(sheet),
          },
        );
      }

      return files;
    }),
  ];
}

function normalizeWorkbookSheets(inputSheets) {
  const usedNames = new Set();
  return inputSheets.map((sheet, index) => {
    const name = getUniqueSheetName(sheet.name || `Sheet${index + 1}`, usedNames);
    return {
      ...sheet,
      name,
      rows: sheet.rows && sheet.rows.length ? sheet.rows : [[]],
      headerRows: sheet.headerRows || [1],
    };
  });
}

function getUniqueSheetName(name, usedNames) {
  const baseName = sanitizeSheetName(name);
  let nextName = baseName;
  let counter = 2;

  while (usedNames.has(nextName)) {
    const suffix = ` ${counter}`;
    nextName = `${baseName.slice(0, 31 - suffix.length)}${suffix}`;
    counter += 1;
  }

  usedNames.add(nextName);
  return nextName;
}

function createContentTypesXml(sheets) {
  const worksheetOverrides = sheets
    .map((sheet) => `  <Override PartName="/xl/worksheets/sheet${sheet.sheetIndex}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join("\n");
  const drawingOverrides = sheets
    .filter((sheet) => sheet.chart)
    .map(
      (sheet) => `  <Override PartName="/xl/drawings/drawing${sheet.drawingId}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>
  <Override PartName="/xl/charts/chart${sheet.chartId}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${worksheetOverrides}
${drawingOverrides}
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;
}

function createAppPropertiesXml(sheets) {
  const sheetNames = sheets.map((sheet) => `<vt:lpstr>${escapeXml(sheet.name)}</vt:lpstr>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>Cellroom Booking</Application>
  <HeadingPairs>
    <vt:vector size="2" baseType="variant">
      <vt:variant><vt:lpstr>Worksheets</vt:lpstr></vt:variant>
      <vt:variant><vt:i4>${sheets.length}</vt:i4></vt:variant>
    </vt:vector>
  </HeadingPairs>
  <TitlesOfParts>
    <vt:vector size="${sheets.length}" baseType="lpstr">${sheetNames}</vt:vector>
  </TitlesOfParts>
</Properties>`;
}

function createWorkbookXml(sheets) {
  const sheetXml = sheets
    .map((sheet) => `    <sheet name="${escapeXml(sheet.name)}" sheetId="${sheet.sheetIndex}" r:id="rId${sheet.sheetIndex}"/>`)
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
${sheetXml}
  </sheets>
  <calcPr calcId="124519" fullCalcOnLoad="1"/>
</workbook>`;
}

function createWorkbookRelationshipsXml(sheets) {
  const worksheetRels = sheets
    .map((sheet) => `  <Relationship Id="rId${sheet.sheetIndex}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${sheet.sheetIndex}.xml"/>`)
    .join("\n");
  const stylesRelId = sheets.length + 1;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${worksheetRels}
  <Relationship Id="rId${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;
}

function createStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
    <xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
  <cellStyles count="1">
    <cellStyle name="Normal" xfId="0" builtinId="0"/>
  </cellStyles>
</styleSheet>`;
}

function createWorksheetXml(sheet) {
  const rows = sheet.rows;
  const lastColumn = getColumnName(getMaxColumnCount(rows));
  const lastRow = Math.max(1, rows.length);
  const sheetData = rows
    .map((row, rowIndex) => {
      const rowNumber = rowIndex + 1;
      const cells = row
        .map((value, columnIndex) => {
          const cellRef = `${getColumnName(columnIndex + 1)}${rowNumber}`;
          return createCellXml(value, cellRef, rowNumber, sheet);
        })
        .join("");
      return `<row r="${rowNumber}">${cells}</row>`;
    })
    .join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <dimension ref="A1:${lastColumn}${lastRow}"/>
  <sheetViews><sheetView workbookViewId="0"/></sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  ${createColumnsXml(sheet, lastColumn)}
  <sheetData>${sheetData}</sheetData>
  ${createAutoFilterXml(sheet, lastColumn, lastRow)}
  ${sheet.chart ? `<drawing r:id="${sheet.drawingRelId}"/>` : ""}
</worksheet>`;
}

function getMaxColumnCount(rows) {
  return Math.max(1, ...rows.map((row) => row.length));
}

function createCellXml(value, cellRef, rowNumber, sheet) {
  const isHeaderCell = sheet.headerRows.includes(rowNumber);
  const cell = normalizeCell(value, isHeaderCell);
  const styleAttribute = cell.styleId ? ` s="${cell.styleId}"` : "";

  if (cell.type === "number") {
    return `<c r="${cellRef}"${styleAttribute}><v>${formatXlsxNumber(cell.value)}</v></c>`;
  }

  const spaceAttribute = /^\s|\s$/.test(cell.value) ? ' xml:space="preserve"' : "";
  return `<c r="${cellRef}"${styleAttribute} t="inlineStr"><is><t${spaceAttribute}>${escapeXml(cell.value)}</t></is></c>`;
}

function normalizeCell(value, isHeaderCell) {
  if (value && typeof value === "object" && !Array.isArray(value) && value.type === "number") {
    return {
      type: "number",
      value: Number.isFinite(value.value) ? value.value : 0,
      styleId: value.styleId || 0,
    };
  }

  if (typeof value === "number") {
    return {
      type: "number",
      value,
      styleId: 0,
    };
  }

  return {
    type: "string",
    value: String(value ?? ""),
    styleId: isHeaderCell ? XLSX_STYLE.HEADER : 0,
  };
}

function createColumnsXml(sheet, lastColumnName) {
  const lastColumnNumber = columnNameToNumber(lastColumnName);
  const widths = sheet.columnWidths || [];
  const columns = Array.from({ length: lastColumnNumber }, (_, index) => {
    const columnNumber = index + 1;
    const width = widths[index] || 14;
    return `    <col min="${columnNumber}" max="${columnNumber}" width="${width}" customWidth="1"/>`;
  }).join("\n");

  return `<cols>
${columns}
  </cols>`;
}

function createAutoFilterXml(sheet, lastColumn, lastRow) {
  if (sheet.autoFilter === false) {
    return "";
  }

  const autoFilterRow = sheet.autoFilterRow || 1;
  if (lastRow < autoFilterRow) {
    return "";
  }

  return `<autoFilter ref="A${autoFilterRow}:${lastColumn}${lastRow}"/>`;
}

function createWorksheetRelationshipsXml(sheet) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="${sheet.drawingRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${sheet.drawingId}.xml"/>
</Relationships>`;
}

function createDrawingXml(sheet) {
  const fromRow = Math.max(sheet.rows.length + 1, 11);
  const toRow = fromRow + 18;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <xdr:twoCellAnchor editAs="oneCell">
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:graphicFrame macro="">
      <xdr:nvGraphicFramePr>
        <xdr:cNvPr id="2" name="使用率柱状图"/>
        <xdr:cNvGraphicFramePr/>
      </xdr:nvGraphicFramePr>
      <xdr:xfrm>
        <a:off x="0" y="0"/>
        <a:ext cx="0" cy="0"/>
      </xdr:xfrm>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/>
        </a:graphicData>
      </a:graphic>
    </xdr:graphicFrame>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
</xdr:wsDr>`;
}

function createDrawingRelationshipsXml(sheet) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${sheet.chartId}.xml"/>
</Relationships>`;
}

function createChartXml(sheet) {
  const chart = sheet.chart;
  const categoryRange = createCellRangeFormula(sheet.name, chart.categoryColumn, chart.startRow, chart.endRow);
  const valueRange = createCellRangeFormula(sheet.name, chart.valueColumn, chart.startRow, chart.endRow);
  const categories = getChartCategoryValues(sheet, chart);
  const values = getChartNumberValues(sheet, chart);
  const categoryAxisId = 48650112;
  const valueAxisId = 48672768;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <c:date1904 val="0"/>
  <c:chart>
    <c:title>
      <c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(chart.title)}</a:t></a:r></a:p></c:rich></c:tx>
      <c:layout/>
    </c:title>
    <c:plotArea>
      <c:layout/>
      <c:barChart>
        <c:barDir val="col"/>
        <c:grouping val="clustered"/>
        <c:varyColors val="0"/>
        <c:ser>
          <c:idx val="0"/>
          <c:order val="0"/>
          <c:tx><c:v>${escapeXml(chart.seriesName)}</c:v></c:tx>
          <c:cat>
            <c:strRef>
              <c:f>${escapeXml(categoryRange)}</c:f>
              ${createStringCacheXml(categories)}
            </c:strRef>
          </c:cat>
          <c:val>
            <c:numRef>
              <c:f>${escapeXml(valueRange)}</c:f>
              ${createNumberCacheXml(values)}
            </c:numRef>
          </c:val>
        </c:ser>
        <c:dLbls>
          <c:showLegendKey val="0"/>
          <c:showVal val="0"/>
          <c:showCatName val="0"/>
          <c:showSerName val="0"/>
          <c:showPercent val="0"/>
          <c:showBubbleSize val="0"/>
        </c:dLbls>
        <c:axId val="${categoryAxisId}"/>
        <c:axId val="${valueAxisId}"/>
      </c:barChart>
      <c:catAx>
        <c:axId val="${categoryAxisId}"/>
        <c:scaling><c:orientation val="minMax"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="b"/>
        <c:tickLblPos val="nextTo"/>
        <c:crossAx val="${valueAxisId}"/>
        <c:crosses val="autoZero"/>
        <c:auto val="1"/>
        <c:lblAlgn val="ctr"/>
        <c:lblOffset val="100"/>
      </c:catAx>
      <c:valAx>
        <c:axId val="${valueAxisId}"/>
        <c:scaling><c:orientation val="minMax"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="l"/>
        <c:numFmt formatCode="0%" sourceLinked="0"/>
        <c:majorGridlines/>
        <c:tickLblPos val="nextTo"/>
        <c:crossAx val="${categoryAxisId}"/>
        <c:crosses val="autoZero"/>
      </c:valAx>
    </c:plotArea>
    <c:legend>
      <c:legendPos val="b"/>
      <c:layout/>
    </c:legend>
    <c:plotVisOnly val="1"/>
  </c:chart>
</c:chartSpace>`;
}

function getChartCategoryValues(sheet, chart) {
  return getChartRangeValues(sheet, chart.categoryColumn, chart.startRow, chart.endRow).map((value) => String(value ?? ""));
}

function getChartNumberValues(sheet, chart) {
  return getChartRangeValues(sheet, chart.valueColumn, chart.startRow, chart.endRow).map((value) => {
    const numberValue = Number(value);
    return Number.isFinite(numberValue) ? numberValue : 0;
  });
}

function getChartRangeValues(sheet, columnNumber, startRow, endRow) {
  const columnIndex = columnNumber - 1;
  const values = [];

  for (let rowNumber = startRow; rowNumber <= endRow; rowNumber += 1) {
    const cell = sheet.rows[rowNumber - 1]?.[columnIndex];
    values.push(getCellValue(cell));
  }

  return values;
}

function getCellValue(cell) {
  if (cell && typeof cell === "object" && !Array.isArray(cell) && Object.prototype.hasOwnProperty.call(cell, "value")) {
    return cell.value;
  }

  return cell;
}

function createCellRangeFormula(sheetName, columnNumber, startRow, endRow) {
  const columnName = getColumnName(columnNumber);
  return `${quoteSheetName(sheetName)}!$${columnName}$${startRow}:$${columnName}$${endRow}`;
}

function quoteSheetName(sheetName) {
  return `'${String(sheetName).replace(/'/g, "''")}'`;
}

function createStringCacheXml(values) {
  const points = values.map((value, index) => `<c:pt idx="${index}"><c:v>${escapeXml(value)}</c:v></c:pt>`).join("");
  return `<c:strCache><c:ptCount val="${values.length}"/>${points}</c:strCache>`;
}

function createNumberCacheXml(values) {
  const points = values.map((value, index) => `<c:pt idx="${index}"><c:v>${formatXlsxNumber(value)}</c:v></c:pt>`).join("");
  return `<c:numCache><c:formatCode>0.00%</c:formatCode><c:ptCount val="${values.length}"/>${points}</c:numCache>`;
}

function formatXlsxNumber(value) {
  if (!Number.isFinite(value)) {
    return "0";
  }

  return String(Math.round(value * 1000000000000) / 1000000000000);
}

function createStoredZip(files) {
  const textEncoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  files.forEach((file) => {
    const nameBytes = textEncoder.encode(file.name);
    const dataBytes = textEncoder.encode(file.content);
    const crc = crc32(dataBytes);
    const localHeader = createLocalFileHeader(nameBytes, dataBytes, crc);
    const centralHeader = createCentralDirectoryHeader(nameBytes, dataBytes, crc, offset);
    localParts.push(localHeader, dataBytes);
    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  });

  const centralDirectory = concatUint8Arrays(centralParts);
  const endRecord = createEndOfCentralDirectory(files.length, centralDirectory.length, offset);
  return concatUint8Arrays([...localParts, centralDirectory, endRecord]);
}

function createLocalFileHeader(nameBytes, dataBytes, crc) {
  const header = new Uint8Array(30 + nameBytes.length);
  const view = new DataView(header.buffer);
  writeUint32(view, 0, 0x04034b50);
  writeUint16(view, 4, 20);
  writeUint16(view, 6, 0x0800);
  writeUint16(view, 8, 0);
  writeUint16(view, 10, 0);
  writeUint16(view, 12, 33);
  writeUint32(view, 14, crc);
  writeUint32(view, 18, dataBytes.length);
  writeUint32(view, 22, dataBytes.length);
  writeUint16(view, 26, nameBytes.length);
  writeUint16(view, 28, 0);
  header.set(nameBytes, 30);
  return header;
}

function createCentralDirectoryHeader(nameBytes, dataBytes, crc, localOffset) {
  const header = new Uint8Array(46 + nameBytes.length);
  const view = new DataView(header.buffer);
  writeUint32(view, 0, 0x02014b50);
  writeUint16(view, 4, 20);
  writeUint16(view, 6, 20);
  writeUint16(view, 8, 0x0800);
  writeUint16(view, 10, 0);
  writeUint16(view, 12, 0);
  writeUint16(view, 14, 33);
  writeUint32(view, 16, crc);
  writeUint32(view, 20, dataBytes.length);
  writeUint32(view, 24, dataBytes.length);
  writeUint16(view, 28, nameBytes.length);
  writeUint16(view, 30, 0);
  writeUint16(view, 32, 0);
  writeUint16(view, 34, 0);
  writeUint16(view, 36, 0);
  writeUint32(view, 38, 0);
  writeUint32(view, 42, localOffset);
  header.set(nameBytes, 46);
  return header;
}

function createEndOfCentralDirectory(fileCount, centralSize, centralOffset) {
  const record = new Uint8Array(22);
  const view = new DataView(record.buffer);
  writeUint32(view, 0, 0x06054b50);
  writeUint16(view, 4, 0);
  writeUint16(view, 6, 0);
  writeUint16(view, 8, fileCount);
  writeUint16(view, 10, fileCount);
  writeUint32(view, 12, centralSize);
  writeUint32(view, 16, centralOffset);
  writeUint16(view, 20, 0);
  return record;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[index]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function concatUint8Arrays(parts) {
  const totalLength = parts.reduce((total, part) => total + part.length, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  parts.forEach((part) => {
    result.set(part, offset);
    offset += part.length;
  });
  return result;
}

function writeUint16(view, offset, value) {
  view.setUint16(offset, value, true);
}

function writeUint32(view, offset, value) {
  view.setUint32(offset, value >>> 0, true);
}

function getColumnName(number) {
  let name = "";
  let value = number;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function columnNameToNumber(name) {
  return String(name)
    .split("")
    .reduce((total, character) => total * 26 + character.charCodeAt(0) - 64, 0);
}

function sanitizeSheetName(value) {
  return String(value).replace(/[\[\]:*?/\\]/g, " ").slice(0, 31) || "预约记录";
}

function fromSupabaseRow(row) {
  return {
    id: row.id,
    benchId: row.bench_id,
    date: row.booking_date,
    start: trimTime(row.start_time),
    end: trimTime(row.end_time),
    person: row.person,
    createdAt: row.created_at,
  };
}

function toSupabaseRow(item) {
  return {
    bench_id: item.benchId,
    booking_date: item.date,
    start_time: item.start,
    end_time: item.end,
    person: item.person,
  };
}

function upsertBooking(nextBooking) {
  const index = bookings.findIndex((item) => item.id === nextBooking.id);
  if (index >= 0) {
    bookings = bookings.map((item) => (item.id === nextBooking.id ? nextBooking : item));
  } else {
    bookings = [...bookings, nextBooking];
  }
}

function mapDatabaseError(error) {
  if (error.code === "23P01" || String(error.message || "").includes("no_booking_overlap")) {
    return "这个时间段刚被别人预约或与已有预约冲突，请换一个时间。";
  }

  if (error.code === "23514") {
    return "预约数据不符合表规则；如果是 07:00 前或 23:00 后，请先在 Supabase 运行全天预约 SQL。";
  }

  if (error.code === "42501") {
    return "没有数据库写入权限，请检查 Supabase 的 RLS policy。";
  }

  return error.message || "数据库操作失败。";
}

function timeToMinutes(value) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function calculateEndTime(startTime, durationValue) {
  if (!startTime || !durationValue) {
    return "";
  }

  const duration = Number(durationValue);
  if (!Number.isFinite(duration)) {
    return "";
  }

  return minutesToTime(timeToMinutes(startTime) + duration);
}

function minutesToTime(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function trimTime(value) {
  return String(value).slice(0, 5);
}

function formatDate(value) {
  const [year, month, day] = value.split("-");
  return `${year}-${month}-${day}`;
}

function formatCreatedAt(value) {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

function setStorageState(text, state) {
  elements.scheduleGrid.dataset.connection = state;
  updateZoneAvailability();
  elements.storageState.textContent = text;
  elements.storageState.className = `storage-pill ${state}`;
  const notices = {
    local: "仅显示本机记录，无法确认共享时段是否空闲。联网后请刷新页面。",
    error: "共享同步中断，下面的预约可能不是最新的。请联网后刷新核对。",
    loading: "正在连接共享预约表…",
  };
  elements.sharingNotice.textContent = notices[state] || "";
}

function setBusy(isBusy) {
  elements.submitButton.disabled = isBusy;
}

function setExportBusy(isBusy) {
  elements.exportButton.disabled = isBusy;
  elements.exportCsvButton.disabled = isBusy;
  setButtonText(elements.exportButton, isBusy ? "导出中..." : "导出 Excel");
  setButtonText(elements.exportCsvButton, isBusy ? "导出中..." : "导出 CSV");
}

function setButtonText(button, text) {
  const label = button.querySelector("span") || button;
  label.textContent = text;
}

function showMessage(message, type) {
  elements.formMessage.textContent = message;
  elements.formMessage.className = `form-message ${type}`;
}

function showExportMessage(message, type) {
  elements.exportMessage.textContent = message;
  elements.exportMessage.className = `form-message ${type}`;
}

function clearMessage() {
  elements.formMessage.textContent = "";
  elements.formMessage.className = "form-message";
}

function clearExportMessage() {
  elements.exportMessage.textContent = "";
  elements.exportMessage.className = "form-message";
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function escapeXml(value) {
  return value.replace(/[<>&"']/g, (character) => {
    const entities = {
      "<": "&lt;",
      ">": "&gt;",
      "&": "&amp;",
      '"': "&quot;",
      "'": "&apos;",
    };
    return entities[character];
  });
}
