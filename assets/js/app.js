
// =====================================
// 1. PENGATURAN AWAL
// =====================================

const supabaseClient = window.supabaseClient;

let windChart = null;
let isDashboardPending = false;
const CONFIG_SCHEMA_VERSION = 2;
const SETTINGS_STORAGE_KEY = "windMonitorSettings";
const UNIT_STORAGE_KEY = "windMonitorUnit";

const LEGACY_DEVICE_DESCRIPTION = "Sensor anemometer berbasis ESP32 dengan mode Deep Sleep";

const DEFAULT_SETTINGS = {
    configVersion: CONFIG_SCHEMA_VERSION,
    deviceName: "ESP32 Wind Sensor",
    deviceLocation: "Lokasi Pengujian",
    deviceDescription: "Sensor anemometer berbasis ESP32 (sampling 5 menit, kirim rata-rata 30 menit)",
    offlineTimeoutMinutes: 40,
    alertThresholdMs: 8.0,
    defaultUnit: "ms",
    defaultChartPeriod: "10",
    autoRefreshMs: 60000,
    historyRowsPerPage: 50
};

function readSavedUnit() {
    try {
        return localStorage.getItem(UNIT_STORAGE_KEY) === "kmh" ? "kmh" : "ms";
    } catch {
        return "ms";
    }
}

function saveUnit(unit) {
    try {
        localStorage.setItem(UNIT_STORAGE_KEY, unit);
    } catch {
        // Abaikan jika localStorage tidak tersedia
    }
}

function sanitizeSettings(raw) {
    const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
    const timeout = Math.max(1, Math.min(1440, Math.round(Number(merged.offlineTimeoutMinutes) || DEFAULT_SETTINGS.offlineTimeoutMinutes)));
    const alertMs = Number(merged.alertThresholdMs);
    const rows = [20, 50, 100].includes(Number(merged.historyRowsPerPage))
        ? Number(merged.historyRowsPerPage)
        : DEFAULT_SETTINGS.historyRowsPerPage;
    const refresh = [0, 60000, 300000].includes(Number(merged.autoRefreshMs))
        ? Number(merged.autoRefreshMs)
        : DEFAULT_SETTINGS.autoRefreshMs;

    return {
        configVersion: CONFIG_SCHEMA_VERSION,
        deviceName: String(merged.deviceName || "").trim() || DEFAULT_SETTINGS.deviceName,
        deviceLocation: String(merged.deviceLocation || "").trim() || DEFAULT_SETTINGS.deviceLocation,
        deviceDescription: String(merged.deviceDescription || "").trim() || DEFAULT_SETTINGS.deviceDescription,
        offlineTimeoutMinutes: timeout,
        alertThresholdMs: Number.isFinite(alertMs) && alertMs >= 0 ? alertMs : DEFAULT_SETTINGS.alertThresholdMs,
        defaultUnit: merged.defaultUnit === "kmh" ? "kmh" : "ms",
        defaultChartPeriod: String(merged.defaultChartPeriod) === "60" ? "60" : "10",
        autoRefreshMs: refresh,
        historyRowsPerPage: rows
    };
}

function loadSettings() {
    try {
        const stored = localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (stored) {
            const parsed = JSON.parse(stored);
            // Migrasi otomatis pengaturan lama (siklus 5 menit / timeout 7 menit -> kirim 30 menit / timeout 40 menit)
            if (parsed && (!parsed.configVersion || Number(parsed.configVersion) < CONFIG_SCHEMA_VERSION)) {
                if (Number(parsed.offlineTimeoutMinutes) === 7) {
                    parsed.offlineTimeoutMinutes = DEFAULT_SETTINGS.offlineTimeoutMinutes;
                }
                if (String(parsed.deviceDescription || "").trim() === LEGACY_DEVICE_DESCRIPTION) {
                    parsed.deviceDescription = DEFAULT_SETTINGS.deviceDescription;
                }
                parsed.configVersion = CONFIG_SCHEMA_VERSION;
            }
            return sanitizeSettings(parsed);
        }
    } catch {
        // Abaikan jika JSON rusak atau localStorage tidak tersedia
    }
    return sanitizeSettings({ defaultUnit: readSavedUnit() });
}

function saveSettings(settings) {
    try {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
        // Abaikan jika localStorage tidak tersedia
    }
}

let appSettings = loadSettings();
let historyData = [];
let historyCurrentPage = 1;
let historyTotalCount = 0;
let historyPageSize = appSettings.historyRowsPerPage;
let historyFilters = { startDate: "", endDate: "" };
let analyticsChart = null;
let lastDeviceDataTime = null;
let lastDeviceSeqNo = null;
const dbSourceStatus = {
    dashboard: null,
    analytics: null,
    history: null,
    device: null
};
let lastDbSyncTime = null;
let dashboardRefreshTimer = null;
let deviceCheckTimer = null;
let analyticsRefreshTimer = null;
let settingsToastTimer = null;
let isAlertThresholdDirty = false;
let activeSectionId = "dashboard";
let hasLoadedHistory = false;
let hasLoadedAnalytics = false;

// ===================================
// KONFIGURASI MONITORING PERANGKAT
// ===================================

let currentUnit = appSettings.defaultUnit;
let lastDashboardSummary = null;
let lastDashboardRecent = [];
let lastAnalyticsSummary = null;
let lastAnalyticsPeriod = "day";
let lastAnalyticsRef = "";

const DEVICE_CONFIG = {
    // Interval sampling sensor lokal pada ESP32 (5 menit)
    samplingInterval: 300000,

    // Interval pengiriman rata-rata edge averaging ESP32 ke Supabase (30 menit)
    sendInterval: 1800000,

    // Batas waktu perangkat dianggap nonaktif (40 menit = kirim 30 menit + toleransi 10 menit)
    offlineThreshold: appSettings.offlineTimeoutMinutes * 60000,

    // Pembaruan tampilan waktu berlalu di browser
    statusDisplayInterval: 1000
};

let isDashboardLoading = false;
let isDeviceStatusLoading = false;


// =====================================
// 3. FORMAT WAKTU
// =====================================

function formatDateTime(dateString) {

    return new Date(dateString).toLocaleString(
        "id-ID",
        {
            timeZone: "Asia/Jakarta",
            day: "2-digit",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        }
    );
}
// =====================================
// 4. STATISTIK, GRAFIK, DAN TABEL DASHBOARD
// =====================================

function getUnitLabel() {
    return currentUnit === "kmh" ? "km/h" : "m/s";
}

function convertSpeed(value) {
    if (value === null || value === undefined || Number.isNaN(Number(value))) {
        return null;
    }
    const numeric = Number(value);
    return currentUnit === "kmh" ? numeric * 3.6 : numeric;
}

function formatSpeed(value, digits = 1) {
    const converted = convertSpeed(value);
    return converted === null ? "-" : converted.toFixed(digits);
}

function updateUnitToggleUI() {
    document.querySelectorAll(".unit-btn").forEach(btn => {
        const isActive = btn.dataset.unit === currentUnit;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", String(isActive));
    });

    const unitLabel = getUnitLabel();
    document.querySelectorAll(".speed-unit").forEach(el => {
        el.textContent = unitLabel;
    });

    const defaultUnitSelect = document.getElementById("settingDefaultUnit");
    if (defaultUnitSelect) {
        defaultUnitSelect.value = currentUnit;
    }

    const alertUnitLabel = document.getElementById("settingAlertUnit");
    if (alertUnitLabel) {
        alertUnitLabel.textContent = unitLabel;
    }
}

function syncAlertThresholdInput() {
    const thresholdInput = document.getElementById("settingAlertThreshold");
    if (!thresholdInput) return;

    const converted = currentUnit === "kmh"
        ? appSettings.alertThresholdMs * 3.6
        : appSettings.alertThresholdMs;
    thresholdInput.value = Number(converted.toFixed(2));
    isAlertThresholdDirty = false;
}

function setUnit(unit, options = {}) {
    const nextUnit = unit === "kmh" ? "kmh" : "ms";
    const force = Boolean(options.force);
    if (nextUnit === currentUnit && !force) return;

    currentUnit = nextUnit;
    appSettings.defaultUnit = currentUnit;
    saveUnit(currentUnit);
    if (options.persistSettings !== false) {
        saveSettings(appSettings);
    }
    updateUnitToggleUI();
    syncAlertThresholdInput();

    if (lastDashboardSummary) {
        updateStatistics(lastDashboardSummary);
        windChart = renderLineChart(
            windChart,
            "windChart",
            lastDashboardSummary.series,
            "#2563eb",
            "Waktu (WIB)"
        );
    }
    if (lastDashboardRecent.length > 0) {
        updateTable(lastDashboardRecent);
    }
    if (lastAnalyticsSummary) {
        renderAnalyticsSummary(lastAnalyticsSummary, lastAnalyticsPeriod, lastAnalyticsRef);
    }
    if (historyData.length > 0) {
        updateHistoryTable(historyData);
    }
}

function getBeaufortCategory(speed) {
    if (speed === null || speed === undefined || Number.isNaN(Number(speed))) {
        return { label: "Menunggu data", className: "beaufort-empty" };
    }

    const value = Number(speed);
    if (value < 0.5) {
        return { label: "Tenang", className: "beaufort-calm" };
    }
    if (value < 3.4) {
        return { label: "Sepoi Lemah", className: "beaufort-light" };
    }
    if (value < 8.0) {
        return { label: "Sedang", className: "beaufort-moderate" };
    }
    return { label: "Kencang", className: "beaufort-strong" };
}

function updateBeaufortBadge(speed) {
    const badge = document.getElementById("beaufortBadge");
    if (!badge) return;

    const category = getBeaufortCategory(speed);
    badge.textContent = category.label;
    badge.className = `beaufort-badge ${category.className}`;
}

function updateWindAlertBanner(speedMs) {
    const banner = document.getElementById("windAlertBanner");
    const text = document.getElementById("windAlertText");
    if (!banner || !text) return;

    if (speedMs === null || speedMs === undefined || Number.isNaN(Number(speedMs))) {
        banner.hidden = true;
        return;
    }

    const numericSpeedMs = Number(speedMs);
    if (numericSpeedMs >= appSettings.alertThresholdMs) {
        const unitLabel = getUnitLabel();
        const displaySpeed = formatSpeed(numericSpeedMs, 1);
        const displayThreshold = formatSpeed(appSettings.alertThresholdMs, 1);
        text.textContent = `Kecepatan angin saat ini ${displaySpeed} ${unitLabel} telah mencapai/melebihi ambang batas (${displayThreshold} ${unitLabel}).`;
        banner.hidden = false;
    } else {
        banner.hidden = true;
    }
}

function updateStatistics(summary) {
    ["current", "average", "maximum", "minimum"].forEach(name => {
        document.getElementById(`${name}Speed`).textContent = formatSpeed(summary[name]);
    });
    updateBeaufortBadge(summary.current);
    updateWindAlertBanner(summary.current);
}

function hexToRgba(hex, alpha) {
    const normalized = hex.replace("#", "");
    const r = parseInt(normalized.slice(0, 2), 16);
    const g = parseInt(normalized.slice(2, 4), 16);
    const b = parseInt(normalized.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function createVerticalGradient(context, color = "#2563eb") {
    const { ctx, chartArea } = context.chart;
    if (!chartArea) {
        return hexToRgba(color, 0);
    }

    const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
    gradient.addColorStop(0, hexToRgba(color, 0.35));
    gradient.addColorStop(0.55, hexToRgba(color, 0.14));
    gradient.addColorStop(1, hexToRgba(color, 0));
    return gradient;
}

// Membuat grafik sekali, selanjutnya hanya memperbarui datanya (tidak berkedip)
function renderLineChart(chart, canvasId, series, color, xTitle) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;

    if (typeof window.Chart !== "function") {
        const container = canvas.parentElement;
        if (container && !container.querySelector(".chart-fallback")) {
            canvas.hidden = true;
            const fallback = document.createElement("div");
            fallback.className = "chart-fallback";
            fallback.textContent = "Pustaka grafik (Chart.js) gagal dimuat. Pastikan file assets/js/chart.umd.min.js tersedia lalu muat ulang halaman.";
            container.appendChild(fallback);
        }
        return null;
    }

    const safeSeries = Array.isArray(series) ? series : [];
    const unitLabel = getUnitLabel();
    const datasetLabel = `Rata-rata Kecepatan Angin (${unitLabel})`;
    const yTitle = `Kecepatan Angin (${unitLabel})`;
    const labels = safeSeries.map(item => item?.label ?? "");
    const values = safeSeries.map(item => {
        const converted = convertSpeed(item?.average);
        return converted === null ? null : Number(converted.toFixed(2));
    });

    if (chart) {
        chart.data.labels = labels;
        chart.data.datasets[0].data = values;
        chart.data.datasets[0].label = datasetLabel;
        chart.options.scales.x.title.text = xTitle;
        chart.options.scales.y.title.text = yTitle;
        chart.update("none");
        return chart;
    }

    return new Chart(canvas, {
        type: "line",
        data: {
            labels,
            datasets: [{
                label: datasetLabel,
                data: values,
                borderColor: color,
                backgroundColor: context => createVerticalGradient(context, color),
                pointBackgroundColor: color,
                pointBorderColor: "#ffffff",
                pointBorderWidth: 1.5,
                pointRadius: 3,
                pointHoverRadius: 5,
                pointHoverBackgroundColor: color,
                pointHoverBorderColor: "#ffffff",
                pointHoverBorderWidth: 2,
                borderWidth: 2.5,
                tension: 0.35,
                fill: true
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: {
                mode: "index",
                intersect: false
            },
            plugins: {
                legend: {
                    display: true,
                    labels: {
                        color: "#475569",
                        boxWidth: 12,
                        boxHeight: 12,
                        usePointStyle: true
                    }
                },
                tooltip: {
                    backgroundColor: "rgba(15, 23, 42, 0.9)",
                    titleColor: "#f8fafc",
                    bodyColor: "#e2e8f0",
                    padding: 10,
                    cornerRadius: 8,
                    callbacks: {
                        label: context => `${context.dataset.label}: ${Number(context.parsed.y).toFixed(2)} ${getUnitLabel()}`
                    }
                }
            },
            scales: {
                y: {
                    beginAtZero: true,
                    border: { display: false },
                    grid: { color: "rgba(148, 163, 184, 0.18)" },
                    ticks: { color: "#64748b" },
                    title: { display: true, text: yTitle, color: "#475569" }
                },
                x: {
                    border: { display: false },
                    grid: { display: false },
                    ticks: { color: "#64748b" },
                    title: { display: true, text: xTitle, color: "#475569" }
                }
            }
        }
    });
}

// Data sudah berurutan dari yang terbaru
const DASHBOARD_RECENT_LIMIT = 10;

function detectOptionalColumns(rows) {
    const sample = Array.isArray(rows) ? rows : [];
    return {
        seqNo: sample.some(row => row && Object.prototype.hasOwnProperty.call(row, "seq_no")),
        receivedAt: sample.some(row => row && Object.prototype.hasOwnProperty.call(row, "received_at"))
    };
}

function syncTableHead(headId, optionalCols) {
    const thead = document.getElementById(headId);
    if (!thead) return;

    const headers = ["No.", "ID Perangkat", "Kecepatan Angin", "Waktu Rekam"];
    if (optionalCols.seqNo) headers.push("No. Urut (Seq)");
    if (optionalCols.receivedAt) headers.push("Waktu Diterima");

    const row = document.createElement("tr");
    headers.forEach(text => {
        const th = document.createElement("th");
        th.textContent = text;
        row.appendChild(th);
    });
    thead.innerHTML = "";
    thead.appendChild(row);
}

function setConnectionBadge(text, state = "neutral") {
    const label = document.getElementById("connectionLabel");
    if (!label) return;
    label.textContent = text;
    label.classList.remove("is-live", "is-error");
    if (state === "live") label.classList.add("is-live");
    if (state === "error") label.classList.add("is-error");
}

function updateTable(data) {
    const table = document.getElementById("measurementTable");
    const optionalCols = detectOptionalColumns(data);
    const colCount = 4 + (optionalCols.seqNo ? 1 : 0) + (optionalCols.receivedAt ? 1 : 0);
    syncTableHead("measurementTableHead", optionalCols);
    table.innerHTML = "";

    if (data.length === 0) {
        table.innerHTML = `<tr><td colspan="${colCount}">Belum ada data.</td></tr>`;
        return;
    }

    data.forEach((item, index) => {
        const row = document.createElement("tr");
        const values = [
            index + 1,
            item.device_id,
            `${formatSpeed(item.wind_speed)} ${getUnitLabel()}`,
            formatDateTime(item.recorded_at)
        ];
        if (optionalCols.seqNo) {
            values.push(item.seq_no ?? "-");
        }
        if (optionalCols.receivedAt) {
            values.push(item.received_at ? formatDateTime(item.received_at) : "-");
        }

        values.forEach(value => {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.appendChild(cell);
        });
        table.appendChild(row);
    });
}

async function loadDashboard() {
    // Mencegah permintaan bertumpuk
    if (isDashboardLoading) {
        isDashboardPending = true;
        return;
    }
    isDashboardLoading = true;

    try {
        if (!supabaseClient) {
            throw new Error("Pustaka Supabase tidak tersedia.");
        }

        const bucket = Number(document.getElementById("periodFilter").value);
        // select("*") membaca kolom inti (id, device_id, wind_speed, recorded_at) sekaligus kompatibel
        // otomatis jika kolom opsional seq_no / received_at sudah ditambahkan tanpa memicu error 400
        const [summary, recent] = await Promise.all([
            supabaseClient.rpc("get_dashboard_summary", { p_bucket: bucket }),
            supabaseClient
                .from("wind_measurements")
                .select("*")
                .order("recorded_at", { ascending: false })
                .order("id", { ascending: false })
                .limit(DASHBOARD_RECENT_LIMIT)
        ]);

        if (summary.error) throw summary.error;
        if (recent.error) throw recent.error;

        const safeSummary = summary.data && typeof summary.data === "object"
            ? { ...summary.data, series: Array.isArray(summary.data.series) ? summary.data.series : [] }
            : { current: null, average: null, maximum: null, minimum: null, series: [] };

        lastDashboardSummary = safeSummary;
        lastDashboardRecent = Array.isArray(recent.data) ? recent.data : [];

        updateStatistics(lastDashboardSummary);
        windChart = renderLineChart(windChart, "windChart", lastDashboardSummary.series, "#2563eb", "Waktu (WIB)");
        updateTable(lastDashboardRecent);
        recordDbSync("dashboard", true);

        if (typeof window.Chart === "function") {
            setConnectionBadge("PEMANTAUAN BERKALA", "live");
        } else {
            setConnectionBadge("GRAFIK GAGAL DIMUAT", "error");
        }
    } catch (error) {
        console.error("Gagal memuat dashboard:", error);
        recordDbSync("dashboard", false);
        setConnectionBadge(
            !supabaseClient ? "KONEKSI SUPABASE TIDAK TERSEDIA" : "GAGAL MEMUAT DATA",
            "error"
        );
    } finally {
        isDashboardLoading = false;
        if (isDashboardPending) {
            isDashboardPending = false;
            loadDashboard();
        }
    }
}


// =====================================
// 7. MENGAMBIL DATA HISTORY (PAGINATION)
// =====================================

function buildHistoryQuery(startDate, endDate, includeCount = false) {
    if (!supabaseClient) {
        throw new Error("Pustaka Supabase tidak tersedia.");
    }

    let query = supabaseClient
        .from("wind_measurements")
        .select(
            "*",
            includeCount ? { count: "exact" } : undefined
        )
        .order("recorded_at", { ascending: false })
        .order("id", { ascending: false });

    // Pertahankan aturan filter tanggal yang sudah digunakan sebelumnya.
    if (startDate) {
        const start = new Date(`${startDate}T00:00:00+07:00`);
        query = query.gte("recorded_at", start.toISOString());
    }

    if (endDate) {
        const end = new Date(`${endDate}T00:00:00+07:00`);
        end.setDate(end.getDate() + 1);
        query = query.lt("recorded_at", end.toISOString());
    }

    return query;
}

async function getHistoryData(startDate, endDate, page = 1) {
    try {
        if (!supabaseClient) {
            throw new Error("Pustaka Supabase tidak tersedia.");
        }

        const from = (page - 1) * historyPageSize;
        const to = from + historyPageSize - 1;

        const { data, error, count } = await buildHistoryQuery(
            startDate,
            endDate,
            true
        ).range(from, to);

        if (error) throw error;

        recordDbSync("history", true);
        return {
            data: data || [],
            count: count ?? 0
        };
    } catch (error) {
        console.error("Gagal mengambil data history:", error);
        recordDbSync("history", false);
        return null;
    }
}

// Mengambil seluruh data hanya ketika pengguna menekan Export CSV.
async function getAllHistoryDataForExport(startDate, endDate) {
    const pageSize = 1000;
    let allData = [];
    let from = 0;

    while (true) {
        const { data, error } = await buildHistoryQuery(
            startDate,
            endDate
        ).range(from, from + pageSize - 1);

        if (error) throw error;
        if (!data || data.length === 0) break;

        allData = allData.concat(data);
        if (data.length < pageSize) break;
        from += pageSize;
    }

    return allData;
}

// =====================================
// 8. MENAMPILKAN DATA HISTORY
// =====================================

function updateHistoryTable(data) {
    const table = document.getElementById("historyTable");
    const totalRecords = document.getElementById("totalRecords");
    const pageInfo = document.getElementById("historyPageInfo");
    const previousButton = document.getElementById("historyPreviousButton");
    const nextButton = document.getElementById("historyNextButton");

    const optionalCols = detectOptionalColumns(data);
    const colCount = 4 + (optionalCols.seqNo ? 1 : 0) + (optionalCols.receivedAt ? 1 : 0);
    syncTableHead("historyTableHead", optionalCols);

    table.innerHTML = "";
    totalRecords.textContent = historyTotalCount.toLocaleString("id-ID");

    const totalPages = Math.max(1, Math.ceil(historyTotalCount / historyPageSize));
    pageInfo.textContent = `Halaman ${historyCurrentPage} dari ${totalPages}`;
    previousButton.disabled = historyCurrentPage <= 1;
    nextButton.disabled = historyCurrentPage >= totalPages;

    if (data.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = colCount;
        cell.textContent = "Tidak ada data pada periode ini.";
        row.appendChild(cell);
        table.appendChild(row);
        return;
    }

    const rowOffset = (historyCurrentPage - 1) * historyPageSize;
    data.forEach((item, index) => {
        const row = document.createElement("tr");
        const values = [
            rowOffset + index + 1,
            item.device_id,
            `${formatSpeed(item.wind_speed)} ${getUnitLabel()}`,
            formatDateTime(item.recorded_at)
        ];
        if (optionalCols.seqNo) {
            values.push(item.seq_no ?? "-");
        }
        if (optionalCols.receivedAt) {
            values.push(item.received_at ? formatDateTime(item.received_at) : "-");
        }

        values.forEach(value => {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.appendChild(cell);
        });
        table.appendChild(row);
    });
}

// =====================================
// 9. MENJALANKAN FILTER HISTORY
// =====================================

async function filterHistory() {
    const startDate = document.getElementById("startDate").value;
    const endDate = document.getElementById("endDate").value;

    if (startDate && endDate && startDate > endDate) {
        alert("Tanggal mulai tidak boleh melebihi tanggal selesai.");
        return;
    }

    historyFilters = { startDate, endDate };
    historyCurrentPage = 1;
    await loadHistoryPage();
}

async function loadHistoryPage() {
    const table = document.getElementById("historyTable");
    table.innerHTML = '<tr><td colspan="4">Memuat data...</td></tr>';

    const result = await getHistoryData(
        historyFilters.startDate,
        historyFilters.endDate,
        historyCurrentPage
    );

    if (result === null) {
        table.innerHTML = '<tr><td colspan="4">Gagal memuat data. Periksa koneksi.</td></tr>';
        return;
    }

    historyData = result.data;
    historyTotalCount = result.count;

    // Jika jumlah halaman berubah, pastikan halaman aktif tetap valid.
    const totalPages = Math.max(1, Math.ceil(historyTotalCount / historyPageSize));
    if (historyCurrentPage > totalPages) {
        historyCurrentPage = totalPages;
        return loadHistoryPage();
    }

    updateHistoryTable(historyData);
}

// =====================================
// ANALYTICS (FILTER 3 MODE, dihitung di database)
// =====================================

let analyticsRequestId = 0;

function getCurrentWibDateParts() {
    const formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    });
    const date = formatter.format(new Date());
    return {
        date,
        month: date.slice(0, 7),
        year: date.slice(0, 4)
    };
}

function initAnalyticsControls() {
    const parts = getCurrentWibDateParts();
    const dateInput = document.getElementById("analyticsDate");
    const monthInput = document.getElementById("analyticsMonth");
    const yearInput = document.getElementById("analyticsYear");

    if (dateInput && !dateInput.value) dateInput.value = parts.date;
    if (monthInput && !monthInput.value) monthInput.value = parts.month;
    if (yearInput && !yearInput.value) yearInput.value = parts.year;

    syncAnalyticsFilterInputs();
}

function syncAnalyticsFilterInputs() {
    const period = document.getElementById("analyticsPeriod").value;
    document.getElementById("analyticsDateGroup").hidden = period !== "hour";
    document.getElementById("analyticsMonthGroup").hidden = period !== "day";
    document.getElementById("analyticsYearGroup").hidden = period !== "month";
}

function getAnalyticsRef(period) {
    const parts = getCurrentWibDateParts();

    if (period === "hour") {
        return document.getElementById("analyticsDate").value || parts.date;
    }

    if (period === "month") {
        const yearValue = document.getElementById("analyticsYear").value.trim();
        return /^\d{4}$/.test(yearValue) ? yearValue : parts.year;
    }

    return document.getElementById("analyticsMonth").value || parts.month;
}

function formatAnalyticsChartMeta(period, refValue) {
    if (period === "hour") {
        return {
            title: `Rata-rata Kecepatan Angin Per Jam (${refValue})`,
            xTitle: "Jam Pengukuran (WIB)"
        };
    }

    if (period === "month") {
        return {
            title: `Rata-rata Kecepatan Angin Per Bulan (Tahun ${refValue})`,
            xTitle: "Bulan Pengukuran"
        };
    }

    return {
        title: `Rata-rata Kecepatan Angin Per Hari (${refValue})`,
        xTitle: "Tanggal Pengukuran"
    };
}

function renderAnalyticsSummary(data, period, refValue) {
    document.getElementById("analyticsTotal").textContent = (data.total ?? 0).toLocaleString("id-ID");
    document.getElementById("analyticsAverage").textContent = formatSpeed(data.average, 2);
    document.getElementById("analyticsMaximum").textContent = formatSpeed(data.maximum, 2);
    document.getElementById("analyticsMinimum").textContent = formatSpeed(data.minimum, 2);

    const meta = formatAnalyticsChartMeta(period, refValue);
    document.getElementById("analyticsChartTitle").textContent = meta.title;

    analyticsChart = renderLineChart(
        analyticsChart,
        "analyticsChart",
        data.series || [],
        "#2563eb",
        meta.xTitle
    );
}

async function loadAnalytics() {
    const title = document.getElementById("analyticsChartTitle");
    if (!supabaseClient) {
        recordDbSync("analytics", false);
        title.textContent = "Koneksi Supabase tidak tersedia";
        return;
    }

    const period = document.getElementById("analyticsPeriod").value;
    const refValue = getAnalyticsRef(period);
    const requestId = ++analyticsRequestId;
    const { data, error } = await supabaseClient.rpc("get_analytics_summary", {
        p_period: period,
        p_ref: refValue
    });

    // Abaikan jawaban lama jika pilihan periode sudah berubah
    if (requestId !== analyticsRequestId) return;

    if (error) {
        console.error("Gagal mengambil data Analytics:", error);
        recordDbSync("analytics", false);
        title.textContent = "Gagal memuat data Analisis";
        return;
    }

    const safeData = data && typeof data === "object"
        ? { ...data, series: Array.isArray(data.series) ? data.series : [] }
        : { total: 0, average: null, maximum: null, minimum: null, series: [] };

    recordDbSync("analytics", true);
    lastAnalyticsSummary = safeData;
    lastAnalyticsPeriod = period;
    lastAnalyticsRef = refValue;
    renderAnalyticsSummary(safeData, period, refValue);
}

// =====================================
// 15. EXPORT DATA KE CSV
// =====================================

async function exportHistoryCSV() {
    const exportButton = document.getElementById("exportButton");
    const originalText = exportButton.textContent;

    exportButton.disabled = true;
    exportButton.textContent = "Menyiapkan CSV...";

    try {
        const allExportData = await getAllHistoryDataForExport(
            historyFilters.startDate,
            historyFilters.endDate
        );

        if (allExportData.length === 0) {
            alert("Tidak ada data untuk diekspor.");
            return;
        }

        const optionalCols = detectOptionalColumns(allExportData);
        const headers = ["No", "Device ID", "Wind Speed (m/s)", "Recorded At"];
        if (optionalCols.seqNo) headers.push("Seq No");
        if (optionalCols.receivedAt) headers.push("Received At");

        const rows = allExportData.map((item, index) => {
            const row = [
                index + 1,
                item.device_id,
                Number(item.wind_speed).toFixed(2),
                formatDateTime(item.recorded_at)
            ];
            if (optionalCols.seqNo) {
                row.push(item.seq_no ?? "");
            }
            if (optionalCols.receivedAt) {
                row.push(item.received_at ? formatDateTime(item.received_at) : "");
            }
            return row;
        });

        const csvContent = [headers, ...rows].map(row =>
            row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(",")
        ).join("\r\n");

        const blob = new Blob(["\uFEFF" + csvContent], {
            type: "text/csv;charset=utf-8;"
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "wind_measurement_history.csv";
        link.click();
        URL.revokeObjectURL(url);
    } catch (error) {
        console.error("Gagal mengekspor data:", error);
        alert("Gagal mengekspor data. Periksa koneksi Supabase.");
    } finally {
        exportButton.disabled = false;
        exportButton.textContent = originalText;
    }
}


// ===================================
// 17. MONITORING STATUS PERANGKAT ESP32
// ===================================


async function loadDeviceStatus() {

    // Mencegah pemeriksaan bertumpuk
    if (isDeviceStatusLoading) return;

    isDeviceStatusLoading = true;

    try {
        if (!supabaseClient) {
            throw new Error("Pustaka Supabase tidak tersedia.");
        }

        const { data, error } = await supabaseClient
            .from("wind_measurements")
            .select("*")
            .eq("device_id", "ESP32-001")
            .order("recorded_at", { ascending: false })
            .limit(1);

        if (error) throw error;

        if (data && data.length > 0) {
            const latestRow = data[0];
            lastDeviceDataTime = new Date(latestRow.received_at || latestRow.recorded_at);
            lastDeviceSeqNo = Object.prototype.hasOwnProperty.call(latestRow, "seq_no")
                ? latestRow.seq_no
                : null;
        } else {
            lastDeviceDataTime = null;
            lastDeviceSeqNo = null;
        }

        recordDbSync("device", true);
        updateDeviceStatus();

    } catch (error) {

        recordDbSync("device", false);
        console.error(
            "Gagal memeriksa status perangkat:",
            error
        );

    } finally {

        // Membuka kembali pengunci
        isDeviceStatusLoading = false;
    }
}



// ===================================
// MEMPERBARUI TAMPILAN STATUS
// ===================================

function formatElapsedTime(elapsedMs) {
    if (elapsedMs < 0) return "baru saja";

    const totalSeconds = Math.floor(elapsedMs / 1000);
    if (totalSeconds < 60) {
        return `${totalSeconds} detik lalu`;
    }

    const totalMinutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (totalMinutes < 60) {
        return `${totalMinutes} menit ${seconds} detik lalu`;
    }

    const totalHours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (totalHours < 24) {
        return `${totalHours} jam ${minutes} menit lalu`;
    }

    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    return `${days} hari ${hours} jam lalu`;
}

function updateDeviceStatus() {
    const statusElement = document.getElementById("deviceStatus");
    const timeElement = document.getElementById("lastDataReceived");
    const elapsedElement = document.getElementById("lastDataElapsed");
    const seqWrapper = document.getElementById("deviceSeqWrapper");
    const seqElement = document.getElementById("deviceLastSeqNo");

    if (seqWrapper && seqElement) {
        if (lastDeviceSeqNo !== null && lastDeviceSeqNo !== undefined) {
            seqWrapper.hidden = false;
            seqElement.textContent = String(lastDeviceSeqNo);
        } else {
            seqWrapper.hidden = true;
        }
    }

    if (!statusElement || !timeElement) return;

    if (!lastDeviceDataTime) {
        statusElement.textContent = "NONAKTIF";
        statusElement.className = "status-badge status-offline";
        statusElement.title = `Batas toleransi ${appSettings.offlineTimeoutMinutes} menit.`;
        timeElement.textContent = "Belum ada data";
        if (elapsedElement) elapsedElement.textContent = "Belum ada data masuk";
        return;
    }

    const currentTime = Date.now();
    const lastTime = lastDeviceDataTime.getTime();
    const elapsedTime = currentTime - lastTime;

    const isActiveOrSleeping = elapsedTime <= DEVICE_CONFIG.offlineThreshold;

    if (isActiveOrSleeping) {
        statusElement.textContent = "AKTIF / MODE TIDUR";
        statusElement.className = "status-badge status-sleep";
    } else {
        statusElement.textContent = "NONAKTIF";
        statusElement.className = "status-badge status-offline";
    }
    statusElement.title = `Toleransi ${appSettings.offlineTimeoutMinutes} menit (kirim tiap 30 menit, sampling 5 menit).`;

    timeElement.textContent = lastDeviceDataTime.toLocaleString(
        "id-ID",
        {
            timeZone: "Asia/Jakarta",
            dateStyle: "medium",
            timeStyle: "medium"
        }
    );

    if (elapsedElement) {
        elapsedElement.textContent = formatElapsedTime(elapsedTime);
    }
}


// ===================================
// 18. MENJALANKAN MONITORING PERANGKAT
// ===================================

function restartRefreshTimers(intervalMs) {
    [dashboardRefreshTimer, deviceCheckTimer, analyticsRefreshTimer].forEach(timer => {
        if (timer !== null) clearInterval(timer);
    });
    dashboardRefreshTimer = null;
    deviceCheckTimer = null;
    analyticsRefreshTimer = null;

    const safeInterval = Number(intervalMs);
    if (!Number.isFinite(safeInterval) || safeInterval <= 0) {
        return;
    }

    dashboardRefreshTimer = setInterval(() => {
        if (!document.hidden && activeSectionId === "dashboard") loadDashboard();
    }, safeInterval);

    deviceCheckTimer = setInterval(() => {
        if (!document.hidden) loadDeviceStatus();
    }, safeInterval);

    analyticsRefreshTimer = setInterval(() => {
        if (!document.hidden && activeSectionId === "analytics") loadAnalytics();
    }, safeInterval);
}

// Memperbarui tampilan status setiap 1 detik
setInterval(() => {
    updateDeviceStatus();
}, DEVICE_CONFIG.statusDisplayInterval);


// =====================================
// 19. NAVIGASI SIDEBAR (TAB)
// =====================================

const TAB_META = {
    dashboard: { title: "Beranda", subtitle: "Sistem Pemantauan Kecepatan Angin" },
    analytics: { title: "Analisis", subtitle: "Analisis statistik hasil pengukuran kecepatan angin" },
    history: { title: "Riwayat Data", subtitle: "Riwayat pengukuran kecepatan angin" },
    devices: { title: "Perangkat", subtitle: "Status koneksi perangkat pemantauan" },
    settings: { title: "Pengaturan", subtitle: "Konfigurasi perangkat, ambang batas, dan preferensi dasbor" }
};

const navigationLinks = document.querySelectorAll(".nav-link");
const tabSections = document.querySelectorAll(".tab-section");
const sectionTriggers = document.querySelectorAll("[data-section]");
const pageTitle = document.getElementById("pageTitle");
const pageSubtitle = document.getElementById("pageSubtitle");

function showSection(sectionId, updateHash = true) {
    const targetId = Object.prototype.hasOwnProperty.call(TAB_META, sectionId)
        ? sectionId
        : "dashboard";

    activeSectionId = targetId;

    tabSections.forEach(section => {
        section.classList.toggle("active", section.id === targetId);
    });

    navigationLinks.forEach(link => {
        const linkTarget = link.dataset.section || link.getAttribute("href")?.replace("#", "");
        link.classList.toggle("active", linkTarget === targetId);
    });

    if (pageTitle) pageTitle.textContent = TAB_META[targetId].title;
    if (pageSubtitle) pageSubtitle.textContent = TAB_META[targetId].subtitle;
    document.title = `WindMonitor | ${TAB_META[targetId].title}`;

    if (updateHash && window.location.hash !== `#${targetId}`) {
        window.history.pushState(null, "", `#${targetId}`);
    }

    // Lazy load Riwayat Data dan Analisis saat tab pertama kali dibuka
    if (targetId === "history" && !hasLoadedHistory) {
        hasLoadedHistory = true;
        filterHistory();
    }
    if (targetId === "analytics" && !hasLoadedAnalytics) {
        hasLoadedAnalytics = true;
        loadAnalytics();
    }

    // Sesuaikan ulang ukuran grafik dan gradasi saat tab menjadi terlihat
    requestAnimationFrame(() => {
        if (targetId === "dashboard" && windChart) {
            windChart.resize();
            windChart.update("none");
        }
        if (targetId === "analytics" && analyticsChart) {
            analyticsChart.resize();
            analyticsChart.update("none");
        }
    });
}

sectionTriggers.forEach(trigger => {
    trigger.addEventListener("click", event => {
        event.preventDefault();
        const targetId = trigger.dataset.section || trigger.getAttribute("href")?.replace("#", "");
        showSection(targetId);
        window.scrollTo({ top: 0, behavior: "smooth" });
    });
});

window.addEventListener("hashchange", () => {
    const hashId = window.location.hash.replace("#", "");
    showSection(hashId, false);
});


// =====================================
// 20. MENJALANKAN DASHBOARD
// =====================================
// (Dipicu setelah pengaturan awal diterapkan di bagian 23)

// =====================================
// 21. EVENT LISTENER DATA HISTORY
// =====================================

document.getElementById("filterButton")
    .addEventListener("click", filterHistory);

document.getElementById("resetButton")
    .addEventListener("click", function() {

        document.getElementById("startDate").value = "";
        document.getElementById("endDate").value = "";

        filterHistory();
    });

document.getElementById("exportButton")
    .addEventListener("click", exportHistoryCSV);

document.getElementById("historyPreviousButton")
    .addEventListener("click", () => {
        if (historyCurrentPage > 1) {
            historyCurrentPage--;
            loadHistoryPage();
        }
    });

document.getElementById("historyNextButton")
    .addEventListener("click", () => {
        const totalPages = Math.max(1, Math.ceil(historyTotalCount / historyPageSize));
        if (historyCurrentPage < totalPages) {
            historyCurrentPage++;
            loadHistoryPage();
        }
    });

// =====================================
// 22. EVENT LISTENER ANALYTICS & SATUAN
// =====================================

document.querySelectorAll(".unit-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        setUnit(btn.dataset.unit);
    });
});

document.getElementById("analyticsPeriod")
    .addEventListener("change", () => {
        syncAnalyticsFilterInputs();
        loadAnalytics();
    });

document.getElementById("analyticsDate")
    .addEventListener("change", loadAnalytics);

document.getElementById("analyticsMonth")
    .addEventListener("change", loadAnalytics);

document.getElementById("analyticsYear")
    .addEventListener("change", () => {
        const yearInput = document.getElementById("analyticsYear");
        if (/^\d{4}$/.test(yearInput.value.trim())) {
            loadAnalytics();
        }
    });

document.getElementById("periodFilter")
    .addEventListener("change", loadDashboard);

// =====================================
// 23. PENGATURAN SISTEM (SETTINGS)
// =====================================

function showSettingsToast(message) {
    const toast = document.getElementById("settingsToast");
    if (!toast) return;

    if (settingsToastTimer !== null) {
        clearTimeout(settingsToastTimer);
    }

    toast.textContent = message;
    toast.hidden = false;
    requestAnimationFrame(() => {
        toast.classList.add("show");
    });

    settingsToastTimer = setTimeout(() => {
        toast.classList.remove("show");
        setTimeout(() => {
            if (!toast.classList.contains("show")) {
                toast.hidden = true;
            }
        }, 220);
    }, 3000);
}

function updateDeviceMetaUI() {
    const nameEl = document.getElementById("deviceDisplayName");
    const locationEl = document.getElementById("deviceDisplayLocation");
    const descEl = document.getElementById("deviceDisplayDescription");

    if (nameEl) nameEl.textContent = appSettings.deviceName;
    if (locationEl) locationEl.textContent = appSettings.deviceLocation;
    if (descEl) descEl.textContent = appSettings.deviceDescription;
}

const SOURCE_LABELS = {
    dashboard: "Beranda",
    analytics: "Analisis",
    history: "Riwayat Data",
    device: "Perangkat"
};

function recordDbSync(source, success) {
    if (Object.prototype.hasOwnProperty.call(dbSourceStatus, source)) {
        dbSourceStatus[source] = Boolean(success);
    }
    if (success) {
        lastDbSyncTime = new Date();
    }
    updateSystemInfoUI();
}

function updateSystemInfoUI() {
    const statusEl = document.getElementById("settingDbStatus");
    const syncEl = document.getElementById("settingLastSync");
    const sidebarDot = document.getElementById("sidebarStatusDot");
    const sidebarText = document.getElementById("sidebarStatusText");

    const entries = Object.entries(dbSourceStatus).filter(([, state]) => state !== null);
    const failedLabels = entries
        .filter(([, state]) => state === false)
        .map(([source]) => SOURCE_LABELS[source] || source);

    if (statusEl) {
        if (entries.length === 0) {
            statusEl.textContent = "Memeriksa...";
            statusEl.className = "status-badge status-neutral";
            statusEl.removeAttribute("title");
        } else if (failedLabels.length === 0) {
            statusEl.textContent = "Terhubung";
            statusEl.className = "status-badge status-online";
            statusEl.title = "Semua sumber data Supabase berhasil dimuat.";
        } else if (failedLabels.length === entries.length) {
            statusEl.textContent = "Terputus";
            statusEl.className = "status-badge status-offline";
            statusEl.title = `Gagal memuat: ${failedLabels.join(", ")}`;
        } else {
            statusEl.textContent = "Sebagian Terhubung";
            statusEl.className = "status-badge status-partial";
            statusEl.title = `Gagal memuat: ${failedLabels.join(", ")}`;
        }
    }

    if (sidebarDot && sidebarText) {
        sidebarDot.classList.remove("dot-online", "dot-partial", "dot-offline");
        if (entries.length === 0) {
            sidebarText.textContent = "Memeriksa Koneksi...";
        } else if (failedLabels.length === 0) {
            sidebarDot.classList.add("dot-online");
            sidebarText.textContent = "Monitoring Aktif";
        } else if (failedLabels.length === entries.length) {
            sidebarDot.classList.add("dot-offline");
            sidebarText.textContent = "Koneksi Terputus";
        } else {
            sidebarDot.classList.add("dot-partial");
            sidebarText.textContent = "Sebagian Terhubung";
        }
    }

    if (syncEl) {
        syncEl.textContent = lastDbSyncTime
            ? formatDateTime(lastDbSyncTime.toISOString())
            : "Belum ada sinkronisasi";
    }
}

function populateSettingsForm() {
    document.getElementById("settingDeviceName").value = appSettings.deviceName;
    document.getElementById("settingDeviceLocation").value = appSettings.deviceLocation;
    document.getElementById("settingDeviceDescription").value = appSettings.deviceDescription;
    document.getElementById("settingOfflineTimeout").value = appSettings.offlineTimeoutMinutes;
    document.getElementById("settingDefaultUnit").value = appSettings.defaultUnit;
    document.getElementById("settingDefaultChartPeriod").value = appSettings.defaultChartPeriod;
    document.getElementById("settingAutoRefresh").value = String(appSettings.autoRefreshMs);
    document.getElementById("settingHistoryRows").value = String(appSettings.historyRowsPerPage);
    syncAlertThresholdInput();
    updateSystemInfoUI();
}

function applySettings(nextSettings, options = {}) {
    const previousRowsPerPage = historyPageSize;
    const previousChartPeriod = document.getElementById("periodFilter").value;

    appSettings = sanitizeSettings(nextSettings);
    saveSettings(appSettings);

    DEVICE_CONFIG.offlineThreshold = appSettings.offlineTimeoutMinutes * 60000;
    historyPageSize = appSettings.historyRowsPerPage;

    updateDeviceMetaUI();
    updateDeviceStatus();
    setUnit(appSettings.defaultUnit, { force: true, persistSettings: false });
    populateSettingsForm();
    restartRefreshTimers(appSettings.autoRefreshMs);

    if (options.applyChartPeriod) {
        const periodFilter = document.getElementById("periodFilter");
        if (periodFilter && periodFilter.value !== appSettings.defaultChartPeriod) {
            periodFilter.value = appSettings.defaultChartPeriod;
            if (!options.isInit && previousChartPeriod !== appSettings.defaultChartPeriod) {
                loadDashboard();
            }
        }
    }

    if (!options.isInit && previousRowsPerPage !== historyPageSize && hasLoadedHistory) {
        historyCurrentPage = 1;
        loadHistoryPage();
    }
}

document.getElementById("settingAlertThreshold").addEventListener("input", () => {
    isAlertThresholdDirty = true;
});

document.getElementById("saveSettingsButton").addEventListener("click", () => {
    let thresholdMs = appSettings.alertThresholdMs;
    if (isAlertThresholdDirty) {
        const rawThreshold = Number(document.getElementById("settingAlertThreshold").value);
        thresholdMs = Number.isFinite(rawThreshold) && rawThreshold >= 0
            ? (currentUnit === "kmh" ? rawThreshold / 3.6 : rawThreshold)
            : DEFAULT_SETTINGS.alertThresholdMs;
    }

    const rawTimeout = Math.round(Number(document.getElementById("settingOfflineTimeout").value));
    const timeoutMinutes = Number.isFinite(rawTimeout) && rawTimeout >= 1
        ? rawTimeout
        : DEFAULT_SETTINGS.offlineTimeoutMinutes;

    const nextSettings = {
        deviceName: document.getElementById("settingDeviceName").value,
        deviceLocation: document.getElementById("settingDeviceLocation").value,
        deviceDescription: document.getElementById("settingDeviceDescription").value,
        offlineTimeoutMinutes: timeoutMinutes,
        alertThresholdMs: thresholdMs,
        defaultUnit: document.getElementById("settingDefaultUnit").value,
        defaultChartPeriod: document.getElementById("settingDefaultChartPeriod").value,
        autoRefreshMs: Number(document.getElementById("settingAutoRefresh").value),
        historyRowsPerPage: Number(document.getElementById("settingHistoryRows").value)
    };

    applySettings(nextSettings, { applyChartPeriod: true });
    showSettingsToast("Pengaturan berhasil disimpan");
});

document.getElementById("resetSettingsButton").addEventListener("click", () => {
    if (!confirm("Kembalikan semua pengaturan ke nilai default?")) return;

    applySettings({ ...DEFAULT_SETTINGS }, { applyChartPeriod: true });
    showSettingsToast("Pengaturan dikembalikan ke default");
});

// Inisialisasi awal pengaturan, lalu hanya muat Beranda dan Status Perangkat
// (Riwayat Data & Analisis dimuat lazy saat tab tersebut pertama kali dibuka)
applySettings(appSettings, { applyChartPeriod: true, isInit: true });
initAnalyticsControls();
showSection(window.location.hash.replace("#", ""), false);
loadDeviceStatus();
loadDashboard();

